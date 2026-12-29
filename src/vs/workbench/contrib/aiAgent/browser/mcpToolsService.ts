/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { decodeBase64, encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { timeout } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IImageResizeService } from '../../../../platform/imageResize/common/imageResizeService.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { isContributionEnabled } from '../../chat/common/enablement.js';
import { IMcpServer, IMcpService, IMcpTool, McpConnectionState, McpServerCacheState, McpServerLaunch, McpServerTransportType, McpToolVisibility } from '../../mcp/common/mcpTypes.js';
import { startServerAndWaitForLiveTools } from '../../mcp/common/mcpTypesUtils.js';
import { maskSecrets } from '../../customModules/common/browserCredentials.js';
import type { IAgentImage } from '../common/agentLoop.js';
import {
	IMcpAgentTool, IMcpAllowed, IMcpServerPlace, IMcpServerProblem, IMcpToolSource, mcpAgentTools, mcpCallArguments, mcpCallRequest, mcpCallRule, mcpChoiceKey, mcpErrorText, mcpFacts, mcpGroupsAtStart,
	mcpPromptBlock, mcpSecretsOf, readMcpAllowed, readMcpResult
} from '../common/mcpTools.js';
import type { INotRun } from '../common/notRun.js';
import { IPermissionAnswer, IPermissionRequest, isAllowAnswer, PermissionAsker, refusedRun } from '../common/permissionRequest.js';
import { maskToolText } from './runLogProtection.js';

export const IMcpToolsService = createDecorator<IMcpToolsService>('anyagentMcpToolsService');

/** An answer or a card run waits at most this long for the servers to start (all at the same time). */
const START_WAIT_MS = 10_000;
/** ... and this long for one that was still starting the last time. */
const STILL_STARTING_WAIT_MS = 1_000;
/** One call of a tool ends after this. */
const CALL_LIMIT_MS = 120_000;

/** The MCP tools of one answer or card run. */
export interface IMcpToolSet {
	readonly tools: readonly IMcpAgentTool[];
	/** The paragraph for the system prompt; '' when there is no MCP server. */
	readonly prompt: string;
	/** The tool groups to send from the start (`earlier`: those the chat had before). */
	groupsAtStart(earlier?: readonly string[]): string[];
	find(name: string): IMcpAgentTool | undefined;
}

export const NO_MCP_TOOLS: IMcpToolSet = { tools: [], prompt: '', groupsAtStart: () => [], find: () => undefined };

export interface IMcpToolRun {
	readonly text: string;
	readonly isError?: boolean;
	readonly images?: readonly IAgentImage[];
	readonly notRun?: INotRun;
}

export interface IMcpCall {
	readonly set: IMcpToolSet;
	readonly name: string;
	readonly args: Record<string, unknown>;
	readonly token: CancellationToken;
	readonly asker: PermissionAsker;
	/** The chat or the card, and its name in a request. */
	readonly key: string;
	readonly who: string;
	/** The AI's reason for the call. */
	readonly why?: string;
	/** Shows the request and waits; undefined: nobody can be asked, so nothing that needs an OK runs. */
	readonly ask?: (request: IPermissionRequest) => Promise<IPermissionAnswer>;
	/** A card without "Use MCP tools": the request for it (a tool that asks anyway asks once for both), and what "Always allow" of it stores. */
	readonly unticked?: { request(): IPermissionRequest; allowed(request: IPermissionRequest): Promise<void> };
}

/**
 * CI-310: Agent Central and the AI Agent card use the tools of the MCP servers the user added. Which tools, what the AI
 * reads about them and which calls ask is in mcpTools.ts; here the servers are started and the calls made. A server that
 * needs a person (it is not trusted yet, or wants a sign-in) is never started from here: the AI is told, and nothing pops up.
 */
export interface IMcpToolsService {
	readonly _serviceBrand: undefined;
	/** Starts the servers that are turned on (`start` false: only what is known of them already) and gives their tools. Never throws, and never waits longer than its limit. */
	prepare(o: { readonly asker: PermissionAsker; readonly start: boolean }, token: CancellationToken): Promise<IMcpToolSet>;
	/** One call, with the question to the user when it needs one. Never throws. */
	run(call: IMcpCall): Promise<IMcpToolRun>;
	/** The tools the user allowed for always, the newest first. */
	readonly onDidChangeAllowed: Event<void>;
	allowed(): readonly IMcpAllowed[];
	/** Stores "Always allow" of a request of an MCP tool. */
	allowAlways(request: IPermissionRequest): void;
	/** Takes an "Always allow" back: the tool asks again. */
	forget(choice: string): void;
}

const ALLOWED_KEY = 'anyagent.mcp.alwaysAllowedTools';

export class McpToolsService extends Disposable implements IMcpToolsService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeAllowed = this._register(new Emitter<void>());
	readonly onDidChangeAllowed = this._onDidChangeAllowed.event;

	/** The servers that did not start in time the last time. */
	private readonly slow = new WeakSet<IMcpServer>();

	constructor(
		@IMcpService private readonly mcpService: IMcpService,
		@IStorageService private readonly storageService: IStorageService,
		@IImageResizeService private readonly imageResizeService: IImageResizeService,
	) {
		super();
	}

	async prepare(o: { readonly asker: PermissionAsker; readonly start: boolean }, token: CancellationToken): Promise<IMcpToolSet> {
		const servers = this.mcpService.servers.get().filter(s => isContributionEnabled(s.enablement.get()));
		if (!servers.length) {
			return NO_MCP_TOOLS;
		}
		const problems: IMcpServerProblem[] = [];
		const ready = await Promise.all(servers.map(async server => {
			const text = o.start ? await this.startProblem(server, this.slow.has(server) ? STILL_STARTING_WAIT_MS : START_WAIT_MS, token) : undefined;
			if (text) {
				problems.push({ server: server.definition.label, text });
			}
			return !text;
		}));
		const sources = servers.filter((_, i) => ready[i]).flatMap(server => this.toolsOf(server).map(tool => sourceOf(server, tool)));
		const { tools, leftOut } = mcpAgentTools(sources);
		return {
			tools,
			prompt: mcpPromptBlock({ tools, leftOut, problems, asker: o.asker }),
			groupsAtStart: earlier => mcpGroupsAtStart(tools, earlier),
			find: name => tools.find(t => t.tool.name === name)
		};
	}

	private toolsOf(server: IMcpServer): readonly IMcpTool[] {
		return server.tools.get().filter(t => (t.visibility & McpToolVisibility.Model) !== 0);
	}

	/** Starts a server without asking anything. Undefined: it runs and its tools are known; else what is wrong. */
	private async startProblem(server: IMcpServer, waitMs: number, token: CancellationToken): Promise<string | undefined> {
		if (server.connectionState.get().state === McpConnectionState.Kind.Running && server.cacheState.get() === McpServerCacheState.Live) {
			return undefined;
		}
		const cts = new CancellationTokenSource(token);
		try {
			const started = startServerAndWaitForLiveTools(server, { promptType: 'never', errorOnUserInteraction: true }, cts.token)
				.then(ok => ({ ok, error: undefined as string | undefined }), err => ({ ok: false, error: err instanceof Error ? err.message : String(err) }));
			const r = await Promise.race([started, ended(waitMs, cts.token)]);
			if (r === 'late') {
				this.slow.add(server);
				return `It did not answer in ${Math.round(waitMs / 1000)} seconds. It goes on starting and can be ready for the next message.`;
			}
			if (r === 'stopped') {
				return 'The run was stopped while it was starting.';
			}
			this.slow.delete(server);
			if (r.ok) {
				return undefined;
			}
			const state = server.connectionState.get();
			const original = state.state === McpConnectionState.Kind.Error ? state.message : undefined;
			const needsPerson = /^User interaction required: (?!start)/.test(r.error ?? '') || (state.state === McpConnectionState.Kind.Stopped && (state.reason === 'needs-user-interaction' || !r.error));
			return this.masked(server, needsPerson && !original
				? 'It needs you once: start it or sign in to it in Settings > MCP Servers.'
				: mcpErrorText('It could not be started. Look at it in Settings > MCP Servers.', original ?? r.error));
		} finally {
			cts.dispose(true);
		}
	}

	async run(call: IMcpCall): Promise<IMcpToolRun> {
		const tool = call.set.find(call.name);
		if (!tool) {
			return failed(`There is no MCP tool "${call.name}" here. Its server may be turned off or not available now.`);
		}
		const args = mcpCallArguments(tool, call.args);
		if (typeof args === 'string') {
			return failed(args);
		}
		const { server: name, name: toolName, serverId } = tool.source;
		const now = () => {
			const server = this.mcpService.servers.get().find(s => s.definition.id === serverId && isContributionEnabled(s.enablement.get()));
			const live = server && this.toolsOf(server).find(t => t.definition.name === toolName);
			return server && live ? { server, live, source: sourceOf(server, live) } : undefined;
		};
		const gone = failed(`The MCP server "${name}" no longer has the tool "${toolName}", or it was turned off.`);
		const before = now();
		if (!before) {
			return gone;
		}
		// (the choice belongs to the server as it is now, not as it was when the answer began)
		const rule = mcpCallRule(before.source, choice => this.allowed().some(a => a.choice === choice));
		if (rule !== 'run' || call.unticked) {
			const request = rule === 'run' ? { ...call.unticked!.request(), mcp: { ...mcpFacts(before.source), reads: true } } : mcpCallRequest(before.source, { id: generateUuid(), key: call.key, asker: call.asker, who: call.who, tool: call.name, args, why: call.why, rule, unticked: !!call.unticked });
			if (!call.ask) {
				return { ...failed(`Not run: the tool "${toolName}" of the MCP server "${name}" needs the user's OK, and nobody can be asked here.`), notRun: { by: 'setting' } };
			}
			const a = await call.ask(request);
			if (!isAllowAnswer(a) || call.token.isCancellationRequested) {
				const r = refusedRun(request, isAllowAnswer(a) ? { answer: 'cancelled' } : a);
				return { text: r.text, isError: true, ...(r.notRun ? { notRun: r.notRun } : {}) };
			}
			const after = now();
			if (!after) {
				return gone;
			}
			if (mcpChoiceKey(after.source) !== mcpChoiceKey(before.source)) {
				return failed(`Not run: the MCP server "${name}" was changed while the question was open. Make the call again when it is still needed.`);
			}
			if (a.answer === 'always') {
				if (rule === 'run') {
					await call.unticked!.allowed(request);
				} else {
					this.allowAlways(request);
				}
			}
		}
		const problem = await this.startProblem(before.server, START_WAIT_MS, call.token);
		if (problem) {
			return failed(`Not run: the MCP server "${name}" is not available. ${problem}`);
		}
		const live = now();
		return live ? this.callTool(live.server, live.live, name, args, call.token) : gone;
	}

	private async callTool(server: IMcpServer, tool: IMcpTool, name: string, args: Record<string, unknown>, token: CancellationToken): Promise<IMcpToolRun> {
		const what = `The tool "${tool.definition.name}" of the MCP server "${name}"`;
		const cts = new CancellationTokenSource(token);
		try {
			const called = tool.call(args, undefined, cts.token);
			called.catch(() => { /* told below, or nobody waits for it any more */ });
			const r = await Promise.race([called, ended(CALL_LIMIT_MS, cts.token)]);
			if (r === 'late') {
				return failed(`${what} did not finish in ${CALL_LIMIT_MS / 1000} seconds, so AnyAgent stopped waiting. What it was asked to do may be done or not: check it before you call it again.`);
			}
			if (r === 'stopped') {
				return failed(`${what} was stopped with the run. What it was asked to do may be done or not.`);
			}
			const { text, images } = readMcpResult(r);
			const plain = this.masked(server, text);
			if (r.isError) {
				return failed(this.masked(server, `${what} reported an error.\nOriginal error: ${text}`));
			}
			const pictures = await Promise.all(images.map(async (i, n): Promise<IAgentImage> => ({ name: `${tool.definition.name} ${n + 1}`, ...await this.smaller(i) })));
			return { text: plain, ...(pictures.length ? { images: pictures } : {}) };
		} catch (err) {
			return failed(this.masked(server, mcpErrorText(`${what} failed.`, err instanceof Error ? err.message : String(err))));
		} finally {
			// (a call nobody waits for is cancelled at the server)
			cts.dispose(true);
		}
	}

	private async smaller(image: { readonly mimeType: string; readonly base64: string }): Promise<{ mimeType: string; base64: string }> {
		try {
			return { mimeType: image.mimeType, base64: encodeBase64(VSBuffer.wrap(await this.imageResizeService.resizeImage(decodeBase64(image.base64).buffer, image.mimeType))) };
		} catch {
			return { ...image };
		}
	}

	/** Without the keys of the server's own settings, and what looks like one. */
	private masked(server: IMcpServer, text: string): string {
		const launches = [server.readDefinitions().get().server?.launch, server.connection.get()?.launchDefinition].filter((l): l is McpServerLaunch => !!l);
		const secrets = launches.flatMap(l => l.type === McpServerTransportType.HTTP ? mcpSecretsOf({ headers: l.headers, uri: l.uri.toString(true) }) : mcpSecretsOf({ env: l.env, args: l.args }));
		return maskToolText(maskSecrets(text, secrets.sort((a, b) => b.length - a.length)));
	}

	allowed(): readonly IMcpAllowed[] {
		return readMcpAllowed(this.storageService.get(ALLOWED_KEY, StorageScope.APPLICATION));
	}

	allowAlways(request: IPermissionRequest): void {
		const m = request.mcp;
		if (m && !m.reads && request.alwaysLabel) {
			this.store([{ choice: m.choice, server: m.server, tool: m.tool, at: new Date().toISOString() }, ...this.allowed().filter(a => a.choice !== m.choice)]);
		}
	}

	forget(choice: string): void {
		this.store(this.allowed().filter(a => a.choice !== choice));
	}

	private store(list: readonly IMcpAllowed[]): void {
		this.storageService.store(ALLOWED_KEY, JSON.stringify(list), StorageScope.APPLICATION, StorageTarget.MACHINE);
		this._onDidChangeAllowed.fire();
	}
}

function failed(text: string): IMcpToolRun {
	return { text: JSON.stringify({ success: false, error: text }, undefined, 2), isError: true };
}

/** 'late' after `ms`, 'stopped' when the token is cancelled first. */
async function ended(ms: number, token: CancellationToken): Promise<'late' | 'stopped'> {
	try {
		await timeout(ms, token);
		return 'late';
	} catch {
		return 'stopped';
	}
}

function placeOf(server: IMcpServer): IMcpServerPlace {
	const launch = server.readDefinitions().get().server?.launch;
	if (!launch) {
		return { kind: 'program', parts: [server.definition.id] };
	}
	return launch.type === McpServerTransportType.HTTP ? { kind: 'web', parts: [launch.uri.toString(true)] }
		: { kind: 'program', parts: [launch.command, ...launch.args], around: JSON.stringify([launch.cwd ?? '', launch.envFile ?? '', Object.entries(launch.env).sort(([a], [b]) => a < b ? -1 : 1)]) };
}

function sourceOf(server: IMcpServer, tool: IMcpTool): IMcpToolSource {
	const d = tool.definition;
	return {
		serverId: server.definition.id, server: server.definition.label, place: placeOf(server), name: d.name,
		...(d.annotations?.title ?? d.title ? { title: d.annotations?.title ?? d.title } : {}),
		...(d.description ? { description: d.description } : {}),
		inputSchema: d.inputSchema,
		...(d.annotations?.readOnlyHint === true ? { readOnly: true } : {}),
		...(d.annotations?.destructiveHint === true ? { destructive: true } : {})
	};
}
