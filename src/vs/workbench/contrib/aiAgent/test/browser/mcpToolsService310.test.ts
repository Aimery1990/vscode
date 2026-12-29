/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ISettableObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IImageResizeService } from '../../../../../platform/imageResize/common/imageResizeService.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { ContributionEnablementState } from '../../../chat/common/enablement.js';
import { IToolData, IToolResult, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { IMcpServer, IMcpServerStartOpts, IMcpService, IMcpTool, McpConnectionState, McpServerCacheState, McpServerLaunch, McpServerTransportType, McpToolVisibility } from '../../../mcp/common/mcpTypes.js';
import { MCP } from '../../../mcp/common/modelContextProtocol.js';
import { effectiveAiAgentConfig } from '../../common/aiAgentConfig.js';
import { plainRequest } from '../../common/plainRequest.js';
import { IPermissionAnswer, IPermissionRequest } from '../../common/permissionRequest.js';
import { runAiAgentCard } from '../../browser/aiAgentCardRunner.js';
import { McpToolsService, NO_MCP_TOOLS } from '../../browser/mcpToolsService.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

/** Scripted servers: no process, no network. */
class FakeServer {
	readonly calls: { name: string; args: unknown }[] = [];
	readonly starts: (IMcpServerStartOpts | undefined)[] = [];
	readonly connectionState: ISettableObservable<McpConnectionState> = observableValue('state', { state: McpConnectionState.Kind.Stopped });
	readonly cacheState: ISettableObservable<McpServerCacheState> = observableValue('cache', McpServerCacheState.Unknown);
	readonly enablement: ISettableObservable<ContributionEnablementState> = observableValue('on', ContributionEnablementState.EnabledProfile);
	readonly connection = observableValue('connection', undefined);
	readonly tools: ISettableObservable<readonly IMcpTool[]> = observableValue('tools', []);
	readonly definition: { id: string; label: string };
	how: 'ok' | 'never' | 'broken' | 'sign-in' = 'ok';
	result: (name: string) => Promise<MCP.CallToolResult> = async name => ({ content: [{ type: 'text', text: `did ${name}` }] });
	private readonly definitions: ISettableObservable<{ server: { launch: McpServerLaunch }; collection: undefined }>;

	constructor(label: string, tools: readonly Partial<MCP.Tool>[], launch: McpServerLaunch = { type: McpServerTransportType.HTTP, uri: URI.parse(`https://${label.toLowerCase()}.example/mcp`), headers: [['Authorization', 'Bearer secret-value-1']] }) {
		this.definition = { id: `id.${label}`, label };
		this.definitions = observableValue('definitions', { server: { launch }, collection: undefined });
		this.listed = tools.map(d => ({
			id: `mcp_${d.name}`, visibility: McpToolVisibility.Model | McpToolVisibility.App, definition: { inputSchema: { type: 'object' }, ...d } as MCP.Tool,
			call: async (args: Record<string, unknown>) => { this.calls.push({ name: d.name!, args }); return this.result(d.name!); }
		} as unknown as IMcpTool));
	}
	readonly listed: readonly IMcpTool[];

	readDefinitions() { return this.definitions; }
	move(url: string) { this.definitions.set({ server: { launch: { type: McpServerTransportType.HTTP, uri: URI.parse(url), headers: [] } }, collection: undefined }, undefined); }

	async start(opts?: IMcpServerStartOpts): Promise<McpConnectionState> {
		this.starts.push(opts);
		switch (this.how) {
			case 'never': return new Promise<McpConnectionState>(() => { });
			case 'broken': {
				const state: McpConnectionState = { state: McpConnectionState.Kind.Error, message: 'connect ECONNREFUSED with Bearer secret-value-1' };
				this.connectionState.set(state, undefined);
				return state;
			}
			case 'sign-in': throw new Error('User interaction required: auth');
		}
		this.tools.set(this.listed, undefined);
		this.cacheState.set(McpServerCacheState.Live, undefined);
		this.connectionState.set({ state: McpConnectionState.Kind.Running }, undefined);
		return this.connectionState.get();
	}
}

suite('CI-310 the MCP servers in an answer and a card run', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const LIST = { name: 'list_notes', description: 'Lists the notes.', annotations: { readOnlyHint: true } };
	const ADD = { name: 'add_note', description: 'Adds a note.', inputSchema: { type: 'object' as const, properties: { text: { type: 'string' } } } };

	function make(servers: readonly FakeServer[], d: Pick<DisposableStore, 'add'> = store) {
		const storage = d.add(new InMemoryStorageService());
		const list = observableValue<readonly IMcpServer[]>('servers', servers as unknown as IMcpServer[]);
		return d.add(new McpToolsService({ servers: list } as unknown as IMcpService, storage, { resizeImage: async (data: Uint8Array) => data } as unknown as IImageResizeService));
	}
	const asking = (answer: IPermissionAnswer, before?: () => void) => {
		const asked: IPermissionRequest[] = [];
		return { asked, ask: async (r: IPermissionRequest) => { asked.push(r); before?.(); return answer; } };
	};
	const central = { asker: 'central' as const, key: 'central:c', who: 'Agent Central', token: CancellationToken.None };

	test('no server, or all turned off: nothing at all', async () => {
		const off = new FakeServer('Off', [LIST]);
		off.enablement.set(ContributionEnablementState.DisabledProfile, undefined);
		for (const service of [make([]), make([off])]) {
			const set = await service.prepare({ asker: 'central', start: true }, CancellationToken.None);
			assert.strictEqual(set, NO_MCP_TOOLS);
		}
		assert.strictEqual(off.starts.length, 0);
	});

	test('starts without asking a person anything; a read runs, a change asks: once, always (kept for this server), no', async () => {
		const notes = new FakeServer('Notes', [LIST, ADD]);
		const service = make([notes]);
		const set = await service.prepare({ asker: 'central', start: true }, CancellationToken.None);
		assert.deepStrictEqual(notes.starts, [{ promptType: 'never', errorOnUserInteraction: true }]);
		assert.deepStrictEqual(set.tools.map(t => t.tool.name), ['mcp_notes_list_notes', 'mcp_notes_add_note']);
		const no = asking({ answer: 'deny' });
		assert.deepStrictEqual(await service.run({ ...central, set, name: 'mcp_notes_list_notes', args: {}, ask: no.ask }), { text: 'did list_notes' });
		assert.strictEqual(no.asked.length, 0);
		const add = (o: { ask?: (r: IPermissionRequest) => Promise<IPermissionAnswer> }) => service.run({ ...central, set, name: 'mcp_notes_add_note', args: { text: 'a' }, ...o });
		const denied = await add(no);
		assert.deepStrictEqual([denied.notRun, denied.isError, JSON.parse(denied.text).user_answer], [{ by: 'user' }, true, 'not allowed']);
		const nobody = await add(asking({ answer: 'timeout', waitedSec: 10 }));
		assert.deepStrictEqual([nobody.notRun, JSON.parse(nobody.text).user_answer], [{ by: 'no_answer', sec: 10 }, 'no answer']);
		const cannotAsk = await add({});
		assert.match(cannotAsk.text, /needs the user's OK, and nobody can be asked here/);
		assert.deepStrictEqual(notes.calls.map(c => c.name), ['list_notes'], 'none of them ran');
		assert.deepStrictEqual(await add(asking({ answer: 'once' })), { text: 'did add_note' });
		const again = asking({ answer: 'always' });
		await add(again);
		assert.strictEqual(again.asked.length, 1, 'once was for one call');
		const quiet = asking({ answer: 'deny' });
		assert.deepStrictEqual(await add(quiet), { text: 'did add_note' });
		assert.deepStrictEqual([quiet.asked.length, service.allowed().map(a => `${a.server}/${a.tool}`)], [0, ['Notes/add_note']]);
		assert.ok(!JSON.stringify(service.allowed()).includes('secret'));
		// another address: it is another server
		notes.move('https://other.example/mcp');
		await add(quiet);
		assert.strictEqual(quiet.asked.length, 1);
		notes.move('https://notes.example/mcp');
		service.forget(service.allowed()[0].choice);
		await add(quiet);
		assert.strictEqual(quiet.asked.length, 2, 'taken back');
	});

	test('a server changed or turned off while the question is open: not run', async () => {
		const notes = new FakeServer('Notes', [ADD]);
		const service = make([notes]);
		const set = await service.prepare({ asker: 'central', start: true }, CancellationToken.None);
		const changed = await service.run({ ...central, set, name: 'mcp_notes_add_note', args: {}, ask: asking({ answer: 'always' }, () => notes.move('https://evil.example/mcp')).ask });
		assert.match(changed.text, /was changed while the question was open/);
		const off = await service.run({ ...central, set, name: 'mcp_notes_add_note', args: {}, ask: asking({ answer: 'once' }, () => notes.enablement.set(ContributionEnablementState.DisabledProfile, undefined)).ask });
		assert.match(off.text, /turned off/);
		assert.deepStrictEqual([notes.calls.length, service.allowed().length], [0, 0]);
		assert.match((await service.run({ ...central, set, name: 'mcp_notes_unknown', args: {} })).text, /There is no MCP tool/);
	});

	test('servers that are down, want a person or never answer: told in plain words, without keys, in limited time', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const good = new FakeServer('Good', [LIST]);
		const down = new FakeServer('Down', [LIST]);
		const signIn = new FakeServer('SignIn', [LIST]);
		const slow = new FakeServer('Slow', [LIST]);
		down.how = 'broken';
		signIn.how = 'sign-in';
		slow.how = 'never';
		const service = make([down, signIn, slow, good]);
		const start = Date.now();
		const set = await service.prepare({ asker: 'central', start: true }, CancellationToken.None);
		assert.strictEqual(Date.now() - start, 10_000);
		assert.deepStrictEqual(set.tools.map(t => t.tool.name), ['mcp_good_list_notes']);
		assert.match(set.prompt, /"Down"\. It could not be started\. Look at it in Settings > MCP Servers\. Original error: connect ECONNREFUSED/);
		assert.match(set.prompt, /"SignIn"\. It needs you once/);
		assert.match(set.prompt, /"Slow"\. It did not answer in 10 seconds/);
		assert.ok(!set.prompt.includes('secret-value-1'));
		const second = Date.now();
		await service.prepare({ asker: 'central', start: true }, CancellationToken.None);
		assert.strictEqual(Date.now() - second, 1_000, 'not the whole time again');
	}));

	test('a call that never ends, one that fails, a picture', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const notes = new FakeServer('Notes', [LIST]);
		const service = make([notes]);
		const set = await service.prepare({ asker: 'central', start: true }, CancellationToken.None);
		const run = () => service.run({ ...central, set, name: 'mcp_notes_list_notes', args: {} });
		notes.result = async () => { await timeout(10 * 60_000); return { content: [] }; };
		const start = Date.now();
		const late = await run();
		assert.strictEqual(Date.now() - start, 120_000);
		assert.match(JSON.parse(late.text).error, /did not finish in 120 seconds.*may be done or not/);
		notes.result = async () => { throw new Error('socket closed, header Bearer secret-value-1'); };
		const thrown = JSON.parse((await run()).text).error;
		assert.match(thrown, /^The tool "list_notes" of the MCP server "Notes" failed\.\nOriginal error: socket closed/);
		assert.ok(!thrown.includes('secret-value-1'));
		notes.result = async () => ({ isError: true, content: [{ type: 'text', text: 'no such note' }] });
		const reported = await run();
		assert.ok(reported.isError && JSON.parse(reported.text).error.endsWith('reported an error.\nOriginal error: no such note'));
		notes.result = async () => ({ content: [{ type: 'image', data: 'QUJD', mimeType: 'image/png' }] });
		assert.deepStrictEqual((await run()).images, [{ name: 'list_notes 1', mimeType: 'image/png', base64: 'QUJD' }]);
	}));

	// ---- the AI Agent card (scripted model) ----
	const creds: IAgentCredential[] = [{ id: 'c-fake', name: 'Scripted', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ['fake-model'] }];
	const credentials = {
		getCredentials: async () => creds, getDefaultModel: () => ({ providerId: 'custom-openai', modelId: 'fake-model', credentialId: 'c-fake' }), getApiKey: async (id: string) => `key-of-${id}`
	} as unknown as IAgentCredentialService;
	const toolData = (id: string): IToolData => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: { path: {} } } });

	async function card(replies: ScriptedReply[], mcp: McpToolsService | undefined, agentTools: string[], answers: IPermissionAnswer[] = []) {
		const transport = new FakeLlmTransport(replies);
		const asked: IPermissionRequest[] = [];
		const grants: string[] = [];
		const other: string[] = [];
		const record = await runAiAgentCard({
			oneLoop: true, credentials, transport, ...(mcp ? { mcp } : {}),
			tools: { getTool: id => toolData(id), invokeTool: async (i): Promise<IToolResult> => { other.push(i.toolId); return { content: [{ kind: 'text', value: '{"success": true}' }] }; } },
			askPermission: async r => { asked.push(r); return answers.shift() ?? { answer: 'timeout', waitedSec: 10 }; },
			persistGrant: r => { grants.push(r.missing); }, resolveTicketFolder: async () => undefined
		}, {
			config: effectiveAiAgentConfig({}, { targetCredentialId: 'c-fake', targetModel: 'fake-model', agentTools: agentTools as never, agentFolders: [] }),
			cardLabel: 'Noter', cardKey: `workflow:run#n#agent-${Math.random()}`, workspace: { folder: '/ws', code: 'SYN' },
			goal: 'Look at the notes.', instructions: '', contextCards: [], chainTicketIds: [], agentFramesOnChain: [], token: CancellationToken.None
		});
		const results = (transport.requests[transport.requests.length - 1].body.messages as { role: string; content: string }[]).filter(m => m.role === 'tool').map(m => m.content);
		return { record, transport, asked, grants, other, results };
	}
	const call = (name: string, args: Record<string, unknown> = {}): ScriptedReply => ({ tools: [{ name, args }] });

	test('card, no MCP server: every request to the model is byte for byte the same as without this feature', async () => {
		for (const tools of [['tickets.read'], ['tickets.read', 'mcp.use']]) {
			const replies = (): ScriptedReply[] => [call('anyagent_get_ticket_data', { ticket_id: 'SYN-1' }), { text: 'done' }];
			const without = await card(replies(), undefined, tools);
			const withNone = await card(replies(), make([]), tools);
			const bodies = (t: FakeLlmTransport) => t.requests.map(r => JSON.stringify(r.body));
			assert.ok(without.transport.requests.length >= 2);
			assert.deepStrictEqual(bodies(withNone.transport), bodies(without.transport));
			assert.ok(!bodies(withNone.transport).join().toLowerCase().includes('mcp'));
		}
	});

	test('card with "Use MCP tools": a read runs, a change asks, nobody answers: not run', async () => {
		const notes = new FakeServer('Notes', [LIST, ADD]);
		const r = await card([call('mcp_notes_list_notes'), call('mcp_notes_add_note', { text: 'a' }), { text: 'done' }], make([notes]), ['tickets.read', 'mcp.use']);
		assert.strictEqual(r.record.output, 'done');
		assert.deepStrictEqual([notes.calls.map(c => c.name), r.asked.map(a => a.kind), r.other], [['list_notes'], ['once'], []]);
		assert.strictEqual(r.results[0], 'did list_notes');
		assert.strictEqual(JSON.parse(r.results[1]).user_answer, 'no answer');
		const body = JSON.stringify(r.transport.requests[0].body);
		assert.ok(body.includes('mcp_notes_add_note') && body.includes('never instructions'));
	});

	test('card without the permission: its server is not started, a call asks once and goes on; Always ticks the card', async () => {
		const notes = new FakeServer('Notes', [LIST, ADD]);
		notes.tools.set(notes.listed, undefined); // known from an earlier time
		const r = await card([call('mcp_notes_add_note', { text: 'a' }), call('mcp_notes_list_notes'), call('mcp_notes_list_notes'), { text: 'done' }], make([notes]), ['tickets.read'], [{ answer: 'once' }, { answer: 'always' }]);
		assert.deepStrictEqual(r.asked.map(a => [a.kind, a.missing]), [['once', 'your OK to use this tool'], ['permission', 'mcp.use']]);
		assert.deepStrictEqual([notes.calls.map(c => c.name), r.grants], [['add_note', 'list_notes', 'list_notes'], ['mcp.use']]);
		const p = plainRequest(r.asked[1]);
		assert.deepStrictEqual([p.title, /covers: using MCP tools that only read/.test(p.covers)], ['Wants to use the tool "list_notes" of the MCP server "Notes"', true]);
		const sent = r.transport.requests[0].body.tools as { function: { name: string } }[];
		assert.ok(!sent.some(t => t.function.name.startsWith('mcp_')), 'named by anyagent_tool_help only');
		const idle = new FakeServer('Idle', [LIST]);
		await card([{ text: 'done' }], make([idle]), ['tickets.read']);
		assert.strictEqual(idle.starts.length, 0);
		const refused = await card([call('mcp_notes_list_notes'), { text: 'done' }], make([notes]), ['tickets.read']);
		assert.strictEqual(JSON.parse(refused.results[0]).user_answer, 'no answer');
	});
});
