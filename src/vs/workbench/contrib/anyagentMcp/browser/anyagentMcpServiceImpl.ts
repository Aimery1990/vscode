/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { raceTimeout, Sequencer } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { derived, IObservable, IReader, observableSignalFromEvent, observableValue, waitForState } from '../../../../base/common/observable.js';
import { DEFAULT_AUTH_FLOW_PORT } from '../../../../base/common/oauth.js';
import { isMacintosh, isWindows } from '../../../../base/common/platform.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { McpNameCommand, parseMcpCommandText } from '../../../../platform/anyagentMcp/common/anyagentMcpCommand.js';
import { importPath, IMPORT_SOURCES, IMcpImportSource, readImportFile } from '../../../../platform/anyagentMcp/common/anyagentMcpFormats.js';
import { maskSecrets, takeOutSecrets } from '../../../../platform/anyagentMcp/common/anyagentMcpSecrets.js';
import { changeProjectFile, describeImport, describeList, describeServer, describeTarget, explainError, explainRegistrationError, helpText, projectProblem, scopeSentence, stateLabel, toolCount, toUserConfig } from '../../../../platform/anyagentMcp/common/anyagentMcpText.js';
import { AnyAgentMcpScope, AnyAgentMcpState, IAnyAgentMcpServerInfo, IMcpServerSpec } from '../../../../platform/anyagentMcp/common/anyagentMcpTypes.js';
import { ConfigurationTarget } from '../../../../platform/configuration/common/configuration.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { McpServerType } from '../../../../platform/mcp/common/mcpPlatformTypes.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { StorageScope } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IAccountQuery, IAuthenticationQueryService } from '../../../services/authentication/common/authenticationQuery.js';
import { IAuthenticationService } from '../../../services/authentication/common/authentication.js';
import { IWorkbenchMcpManagementService, LocalMcpServerScope, USER_CONFIG_ID } from '../../../services/mcp/common/mcpWorkbenchManagementService.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { ContributionEnablementState, isContributionEnabled } from '../../chat/common/enablement.js';
import { IMcpRegistry } from '../../mcp/common/mcpRegistryTypes.js';
import { IMcpServer, IMcpServerStartOpts, IMcpService, mcpOAuthClientSecretStorageKey, McpConnectionState, McpServerCacheState, McpServerTransportType, UserInteractionRequiredError } from '../../mcp/common/mcpTypes.js';
import { IAnyAgentMcpResult, IAnyAgentMcpService } from '../common/anyagentMcpService.js';

const USER_COLLECTION = `mcp.config.${USER_CONFIG_ID}`;
const PROJECT_COLLECTION_PREFIX = 'workspace-dot-mcp.';
const PROJECT_FILE = '.mcp.json';

/** A server that does not answer must not keep the user waiting. The start itself goes on. */
const START_LIMIT_MS = 60_000;
const TOOLS_LIMIT_MS = 10_000;
/** `mcp list` shows what is known after this time. */
const LIST_LIMIT_MS = 10_000;
/** A saved server shows up after the bundled client read its file again. */
const APPEAR_LIMIT_MS = 10_000;

/** Why the last start did not end in a connection. */
interface IStartProblem {
	readonly state: AnyAgentMcpState.NeedsSignIn | AnyAgentMcpState.NeedsTrust | AnyAgentMcpState.NeedsValue | AnyAgentMcpState.Failed;
	readonly raw?: string;
	/** What is missing for the sign-in, or who failed: see `McpConnectionState`. */
	readonly reason?: 'needs-client-id' | 'registration-failed';
}

interface IShownState {
	readonly state: AnyAgentMcpState;
	readonly problem?: string;
	readonly raw?: string;
	readonly isRegistrationFailed?: boolean;
}

export class AnyAgentMcpService extends Disposable implements IAnyAgentMcpService {
	declare readonly _serviceBrand: undefined;

	private readonly _problems = observableValue<ReadonlyMap<string, IStartProblem>>(this, new Map());
	/** Changes of the saved servers and keys, one after the other. */
	private readonly _changes = new Sequencer();
	/** Stops that are not finished: a start in that moment would be ended by them. */
	private readonly _stopping = new Map<string, Promise<void>>();
	/** Values that are certainly secret, to hide them in raw errors of servers that repeat them. */
	private _savedSecrets: readonly string[] = [];

	readonly servers: IObservable<readonly IAnyAgentMcpServerInfo[]>;

	constructor(
		@IMcpService private readonly _mcpService: IMcpService,
		@IMcpRegistry private readonly _registry: IMcpRegistry,
		@IWorkbenchMcpManagementService private readonly _management: IWorkbenchMcpManagementService,
		@IAuthenticationService private readonly _authentication: IAuthenticationService,
		@IAuthenticationQueryService private readonly _authenticationQuery: IAuthenticationQueryService,
		@IWorkspaceContextService private readonly _workspace: IWorkspaceContextService,
		@IFileService private readonly _files: IFileService,
		@IPathService private readonly _paths: IPathService,
		@ILogService private readonly _log: ILogService,
		@IQuickInputService private readonly _quickInput: IQuickInputService,
		@ISecretStorageService private readonly _secretStorage: ISecretStorageService,
	) {
		super();
		const accountsChanged = observableSignalFromEvent(this, Event.any<unknown>(this._authentication.onDidChangeSessions, this._authenticationQuery.onDidChangeAccess, this._authenticationQuery.onDidChangePreferences));
		this.servers = derived(this, reader => {
			accountsChanged.read(reader);
			return this._mcpService.servers.read(reader)
				.map(server => this._describe(server, reader))
				.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
		});
		this._register(this._registry.onDidChangeInputs(() => this._readSavedSecrets()));
		this._readSavedSecrets();
		this._changes.queue(() => this._deleteOrphanedKeys()).catch(error => this._log.warn('[anyagent mcp] old keys were not checked', toErrorMessage(error)));
	}

	/** Deletes keys of servers that were removed outside the app (terminal, by hand). Only keys this service saved. */
	private async _deleteOrphanedKeys(): Promise<void> {
		const used = JSON.stringify((await this._management.getInstalled()).map(s => s.config));
		for (const input of Object.keys(await this._registry.getSavedInputs(StorageScope.PROFILE))) {
			if (input.startsWith('${input:mcp-') && !used.includes(input)) {
				await this._registry.clearSavedInputs(StorageScope.PROFILE, input);
			}
		}
	}

	private _readSavedSecrets(): void {
		Promise.all([this._registry.getSavedInputs(StorageScope.PROFILE), this._registry.getSavedInputs(StorageScope.WORKSPACE)]).then(maps => {
			this._savedSecrets = maps.flatMap(map => Object.values(map)).flatMap(v => typeof v.value === 'string' ? [v.value, v.value.replace(/^\w+\s+/, '')] : []);
		}, () => { /* the patterns still hide what looks like a key */ });
	}

	// ---- What the user sees -------------------------------------------------------------------------------------

	private _scopeOf(server: IMcpServer): IAnyAgentMcpServerInfo['scope'] {
		return server.collection.id === USER_COLLECTION ? 'user' : server.collection.id.startsWith(PROJECT_COLLECTION_PREFIX) ? 'project' : 'other';
	}

	private _describe(server: IMcpServer, reader: IReader | undefined): IAnyAgentMcpServerInfo {
		const definition = server.readDefinitions().read(reader).server;
		const launch = definition?.launch;
		const scope = this._scopeOf(server);
		const transport = launch?.type === McpServerTransportType.HTTP ? 'http' : 'stdio';
		const headerNames = launch?.type === McpServerTransportType.HTTP ? launch.headers.map(([name]) => name) : [];
		const { state, problem, raw, isRegistrationFailed } = this._stateOf(server, transport, headerNames, reader);
		return {
			id: server.definition.id,
			name: server.definition.label,
			scope,
			source: scope === 'user' ? localize('anyagentMcp.userSource', "your MCP servers (only for you)")
				: scope === 'project' ? localize('anyagentMcp.projectSource', "{0} (for everyone who opens this folder)", server.collection.label)
					: server.collection.label,
			transport,
			target: launch ? describeTarget(launch.type === McpServerTransportType.HTTP
				? { transport: 'http', url: launch.uri.toString(true) }
				: { transport: 'stdio', command: launch.command, args: launch.args }) : '',
			headerNames,
			envNames: launch?.type === McpServerTransportType.Stdio ? Object.keys(launch.env) : [],
			state,
			isRegistrationFailed,
			problem,
			originalError: raw === undefined ? undefined : maskSecrets(raw, this._savedSecrets),
			tools: server.tools.read(reader).map(tool => ({ name: tool.definition.name, description: tool.definition.description ?? '' })),
			account: this._accounts(server)[0]?.accountName,
		};
	}

	private _stateOf(server: IMcpServer, transport: 'stdio' | 'http', headerNames: readonly string[], reader: IReader | undefined): IShownState {
		if (!isContributionEnabled(server.enablement.read(reader))) {
			return { state: AnyAgentMcpState.Off };
		}
		const connection = server.connectionState.read(reader);
		const last = this._problems.read(reader).get(server.definition.id);
		switch (connection.state) {
			case McpConnectionState.Kind.Running:
				// "Running" is only the process or the address. Connected means that the server answered the greeting of MCP.
				return { state: server.connection.read(reader)?.handler.read(reader) ? AnyAgentMcpState.Connected : AnyAgentMcpState.Starting };
			case McpConnectionState.Kind.Starting: return { state: AnyAgentMcpState.Starting };
			case McpConnectionState.Kind.Error: {
				if (connection.code === 'REGISTRATION_FAILED') {
					return this._problemOf({ state: AnyAgentMcpState.Failed, raw: connection.message, reason: 'registration-failed' }, transport);
				}
				const hasOwnKey = headerNames.some(h => h.toLowerCase() === 'authorization');
				if (transport === 'http' && !hasOwnKey && /\b401\b/.test(connection.message)) {
					return this._problemOf({ state: AnyAgentMcpState.NeedsSignIn }, transport);
				}
				return this._problemOf({ state: AnyAgentMcpState.Failed, raw: connection.message }, transport);
			}
			case McpConnectionState.Kind.Stopped:
				if (connection.reason) {
					return this._problemOf({ state: AnyAgentMcpState.NeedsSignIn, reason: connection.reason === 'needs-client-id' ? connection.reason : undefined }, transport);
				}
				return last ? this._problemOf(last, transport) : { state: AnyAgentMcpState.NotStarted };
		}
	}

	private _problemOf(problem: IStartProblem, transport: 'stdio' | 'http'): IShownState {
		if (problem.reason === 'registration-failed') {
			return { state: problem.state, problem: explainRegistrationError(problem.raw ?? ''), raw: problem.raw, isRegistrationFailed: true };
		}
		switch (problem.state) {
			case AnyAgentMcpState.NeedsSignIn:
				if (problem.reason === 'needs-client-id') {
					return { state: problem.state, problem: localize('anyagentMcp.clientIdFirst', "This server needs a client ID or a key from its provider. Click Sign in to enter a client ID, or add the server again with the key in its headers.") };
				}
				return { state: problem.state, problem: localize('anyagentMcp.signInFirst', "Sign in to use the tools of this server.") };
			case AnyAgentMcpState.NeedsTrust:
				return { state: problem.state, problem: localize('anyagentMcp.trustFirst', "This server came with the folder. It starts only after you allow it.") };
			case AnyAgentMcpState.NeedsValue:
				return { state: problem.state, problem: localize('anyagentMcp.valueFirst', "This server needs a key or another value from you. AnyAgent asks for it when you start the server.") };
			case AnyAgentMcpState.Failed:
				return { state: problem.state, problem: explainError(problem.raw ?? '', transport), raw: problem.raw };
		}
	}

	private _accounts(server: IMcpServer): IAccountQuery[] {
		const id = server.definition.id;
		return [...this._authenticationQuery.mcpServer(id).getAllAccountPreferences()]
			.map(([providerId, account]) => this._authenticationQuery.provider(providerId).account(account))
			.filter(account => account.mcpServer(id).isAccessAllowed());
	}

	get(nameOrId: string, scope?: AnyAgentMcpScope): IAnyAgentMcpServerInfo | undefined {
		const all = this.servers.get().filter(s => !scope || s.scope === scope);
		const named = all.filter(s => s.name === nameOrId);
		return all.find(s => s.id === nameOrId) ?? named.find(s => s.scope === 'project' && s.state !== AnyAgentMcpState.Off) ?? named.find(s => s.state !== AnyAgentMcpState.Off) ?? named[0];
	}

	private _find(id: string): IMcpServer | undefined {
		return this._mcpService.servers.get().find(s => s.definition.id === id);
	}

	private _notFound(): IAnyAgentMcpResult {
		return { ok: false, message: localize('anyagentMcp.gone', "This server does not exist any more.") };
	}

	// ---- Add and remove -----------------------------------------------------------------------------------------

	async add(servers: readonly IMcpServerSpec[], scope: AnyAgentMcpScope): Promise<IAnyAgentMcpResult> {
		const messages: string[] = [];
		let ok = servers.length > 0;
		for (const spec of servers) {
			try {
				const result = await this._addOne(spec, scope);
				ok &&= result.ok;
				messages.push(result.message + (result.originalError ? ` ${localize('anyagentMcp.originalError', "Original error: {0}", result.originalError)}` : ''));
			} catch (error) {
				ok = false;
				const known = takeOutSecrets(spec).secrets.map(s => s.value);
				messages.push(localize('anyagentMcp.addFailed', "\"{0}\" could not be added. Original error: {1}", spec.name, maskSecrets(toErrorMessage(error), known)));
			}
		}
		return { ok, message: messages.join('\n') };
	}

	private async _addOne(spec: IMcpServerSpec, scope: AnyAgentMcpScope): Promise<IAnyAgentMcpResult> {
		const taken = takeOutSecrets(spec);
		const isSaved = scope === 'user'
			? (await this._management.getInstalled()).some(s => s.scope === LocalMcpServerScope.User && s.name === spec.name)
			: !!this.get(spec.name, 'project');
		if (isSaved) {
			return { ok: false, message: localize('anyagentMcp.exists', "There is already a server named \"{0}\". Remove it first, or use another name.", spec.name) };
		}

		let id: string;
		let file = '';
		if (scope === 'project') {
			const folder = this._workspace.getWorkspace().folders.at(0);
			const problem = projectProblem(taken) ?? (folder ? undefined : localize('anyagentMcp.noFolder', "Open a folder first: a server for everyone who opens the folder is saved in that folder."));
			if (problem || !folder) {
				return { ok: false, message: problem! };
			}
			await this._changeProjectFile(folder.uri, spec.name, taken.spec);
			id = `${PROJECT_COLLECTION_PREFIX}${folder.index}.${spec.name}`;
			file = `${folder.name}/${PROJECT_FILE}`;
		} else {
			// The keys first: a server that starts early already finds them.
			await this._changes.queue(async () => {
				for (const secret of taken.secrets) {
					await this._registry.setSecretInput(secret.inputId, ConfigurationTarget.USER_LOCAL, secret.value, secret.label);
				}
				await this._management.install({ name: spec.name, config: toUserConfig(taken.spec), inputs: [...taken.inputs] });
			});
			id = `${USER_COLLECTION}.${spec.name}`;
		}

		const added = scope === 'project' ? scopeSentence(spec.name, scope, file) : localize('anyagentMcp.added', "Added \"{0}\".", spec.name);
		const keySaved = taken.secrets.length ? [localize('anyagentMcp.keySaved', "Its key is kept in the secure storage of this computer.")] : [];
		const server = await this._waitForServer(id);
		if (!server) {
			return { ok: true, message: [added, localize('anyagentMcp.notLoadedYet', "It is not loaded yet. Look at the list again in a moment."), ...keySaved].join(' ') };
		}
		// The user added it just now, which is the approval for exactly this definition.
		this._setEnabled(server, true);
		await this._start(server, { errorOnUserInteraction: true, promptType: 'all-untrusted', autoTrustChanges: true });
		const result = this._result(server);
		return { ok: true, message: [added, result.message, ...keySaved].join(' '), originalError: result.originalError };
	}

	private async _waitForServer(id: string): Promise<IMcpServer | undefined> {
		const found = this._mcpService.servers.map(servers => servers.find(s => s.definition.id === id));
		return raceTimeout(waitForState(found, s => !!s).then(s => s ?? undefined), APPEAR_LIMIT_MS);
	}

	private _changeProjectFile(folder: URI, name: string, spec: IMcpServerSpec | undefined): Promise<void> {
		return this._changes.queue(async () => {
			const file = joinPath(folder, PROJECT_FILE);
			let contents: string | undefined;
			try {
				contents = (await this._files.readFile(file)).value.toString();
			} catch (error) {
				if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
					throw error;
				}
			}
			await this._files.writeFile(file, VSBuffer.fromString(changeProjectFile(contents, name, spec)));
		});
	}

	async remove(id: string): Promise<IAnyAgentMcpResult> {
		const server = this._find(id);
		if (!server) {
			return this._notFound();
		}
		const name = server.definition.label;
		const scope = this._scopeOf(server);
		if (scope === 'other') {
			return { ok: false, message: localize('anyagentMcp.removeOther', "\"{0}\" comes from {1}. Remove it there, or turn it off here.", name, server.collection.label) };
		}
		try {
			await this._forgetAccounts(server);
			await this._stop(server);
			if (scope === 'project') {
				const index = Number(server.collection.id.slice(PROJECT_COLLECTION_PREFIX.length));
				const folder = this._workspace.getWorkspace().folders.find(f => f.index === index);
				if (!folder) {
					return this._notFound();
				}
				await this._changeProjectFile(folder.uri, name, undefined);
			} else {
				const installed = (await this._management.getInstalled()).find(s => s.scope === LocalMcpServerScope.User && s.name === name);
				if (!installed) {
					return this._notFound();
				}
				await this._management.uninstall(installed);
				if (installed.config.type === McpServerType.REMOTE && installed.config.oauth?.clientId) {
					await this._secretStorage.delete(mcpOAuthClientSecretStorageKey(URI.parse(installed.config.url).toString(true), installed.config.oauth.clientId));
				}
				for (const [input] of JSON.stringify(installed.config).matchAll(/\$\{input:[^}"\\]+\}/g)) {
					await this._registry.clearSavedInputs(StorageScope.PROFILE, input);
				}
			}
			this._mcpService.enablementModel.remove(id);
			this._setProblem(id, undefined);
			await raceTimeout(waitForState(this._mcpService.servers, servers => !servers.some(s => s.definition.id === id)), APPEAR_LIMIT_MS);
			return { ok: true, message: localize('anyagentMcp.removed', "Removed \"{0}\" with its saved keys and its sign-in.", name) };
		} catch (error) {
			return { ok: false, message: localize('anyagentMcp.removeFailed', "\"{0}\" could not be removed.", name), originalError: maskSecrets(toErrorMessage(error), this._savedSecrets) };
		}
	}

	// ---- On, off, start, stop -----------------------------------------------------------------------------------

	private _setEnabled(server: IMcpServer, on: boolean): void {
		// The id of a folder's server is the same in every folder, so its switch belongs to this folder only.
		const state = this._scopeOf(server) === 'project'
			? on ? ContributionEnablementState.EnabledWorkspace : ContributionEnablementState.DisabledWorkspace
			: on ? ContributionEnablementState.EnabledProfile : ContributionEnablementState.DisabledProfile;
		if (isContributionEnabled(server.enablement.get()) !== on) {
			this._mcpService.enablementModel.setEnabled(server.definition.id, state);
		}
	}

	async enable(id: string): Promise<IAnyAgentMcpResult> {
		const server = this._find(id);
		if (!server) {
			return this._notFound();
		}
		this._setEnabled(server, true);
		await this._start(server, { errorOnUserInteraction: true, promptType: 'all-untrusted' });
		return { ...this._result(server), ok: true };
	}

	async disable(id: string): Promise<IAnyAgentMcpResult> {
		const server = this._find(id);
		if (!server) {
			return this._notFound();
		}
		this._setEnabled(server, false);
		await this._stop(server);
		this._setProblem(id, undefined);
		return { ok: true, message: localize('anyagentMcp.turnedOff', "\"{0}\" is off.", server.definition.label) };
	}

	async start(id: string): Promise<IAnyAgentMcpResult> {
		const server = this._find(id);
		if (!server) {
			return this._notFound();
		}
		this._setEnabled(server, true);
		// Quiet first: when nothing has to be asked, no dialog and no extra error window appears.
		await this._start(server, { errorOnUserInteraction: true, promptType: 'all-untrusted' });
		const state = this._describe(server, undefined).state;
		if (state === AnyAgentMcpState.NeedsSignIn || state === AnyAgentMcpState.NeedsTrust || state === AnyAgentMcpState.NeedsValue) {
			await this._start(server, { promptType: 'all-untrusted' });
		}
		return this._result(server);
	}

	async stop(id: string): Promise<IAnyAgentMcpResult> {
		const server = this._find(id);
		if (!server) {
			return this._notFound();
		}
		await this._stop(server);
		this._setProblem(id, undefined);
		return { ok: true, message: localize('anyagentMcp.stopped', "\"{0}\" is stopped.", server.definition.label) };
	}

	async startEnabled(token: CancellationToken = CancellationToken.None): Promise<void> {
		const waiting = this._mcpService.servers.get().filter(s => this._describe(s, undefined).state === AnyAgentMcpState.NotStarted);
		await Promise.all(waiting.map(server => token.isCancellationRequested ? undefined : this._start(server, { errorOnUserInteraction: true, promptType: 'all-untrusted' })));
	}

	private async _stop(server: IMcpServer): Promise<void> {
		const id = server.definition.id;
		const stopping = server.stop();
		this._stopping.set(id, stopping);
		try {
			await stopping;
		} finally {
			if (this._stopping.get(id) === stopping) {
				this._stopping.delete(id);
			}
		}
	}

	/** One start. A quiet start (`errorOnUserInteraction`) remembers what the user has to do instead of asking. */
	private async _start(server: IMcpServer, options: IMcpServerStartOpts): Promise<void> {
		const id = server.definition.id;
		await this._stopping.get(id)?.catch(() => { /* reported where the stop was asked for */ });
		this._setProblem(id, undefined);
		const isQuiet = !!options.errorOnUserInteraction;
		const run = async () => {
			try {
				const state = await server.start(options);
				if (state.state === McpConnectionState.Kind.Running) {
					// The tools are read right after the connection: a result that says "0 tools" would be wrong.
					// A sign-in that ends without a connection ends the wait too.
					const isSettled = derived(reader => server.cacheState.read(reader) === McpServerCacheState.Live || !McpConnectionState.isRunning(server.connectionState.read(reader)));
					await raceTimeout(waitForState(isSettled, settled => settled), TOOLS_LIMIT_MS);
				}
				if (state.state === McpConnectionState.Kind.Stopped && this._find(id)) {
					// No connection and no error: the user said no, or was not asked.
					const collection = this._scopeOf(server);
					this._setProblem(id, state.reason ? { state: AnyAgentMcpState.NeedsSignIn, reason: state.reason === 'needs-client-id' ? state.reason : undefined }
						: collection === 'project' ? { state: AnyAgentMcpState.NeedsTrust } : undefined);
				}
			} catch (error) {
				this._setProblem(id, this._toProblem(error));
			}
		};
		await (isQuiet ? raceTimeout(run(), START_LIMIT_MS) : run());
	}

	private _toProblem(error: unknown): IStartProblem | undefined {
		if (error instanceof Error && UserInteractionRequiredError.is(error)) {
			const reason = error instanceof UserInteractionRequiredError ? error.reason : error.message;
			if (/auth/i.test(reason)) {
				return { state: AnyAgentMcpState.NeedsSignIn, reason: /client-id/.test(reason) ? 'needs-client-id' : undefined };
			}
			if (/trust/i.test(reason)) {
				return { state: AnyAgentMcpState.NeedsTrust };
			}
			if (/variables/i.test(reason)) {
				return { state: AnyAgentMcpState.NeedsValue };
			}
			return undefined; // the connection state has the error itself
		}
		const raw = toErrorMessage(error);
		return /cancell?ed/i.test(raw) ? undefined : { state: AnyAgentMcpState.Failed, raw };
	}

	private _setProblem(id: string, problem: IStartProblem | undefined): void {
		const next = new Map(this._problems.get());
		if (problem) { next.set(id, problem); } else { next.delete(id); }
		this._problems.set(next, undefined);
	}

	/** What a server is like now, as a sentence. */
	private _result(server: IMcpServer): IAnyAgentMcpResult {
		const info = this._describe(server, undefined);
		switch (info.state) {
			case AnyAgentMcpState.Connected:
				return { ok: true, message: localize('anyagentMcp.isConnected', "\"{0}\" is connected: {1}.", info.name, toolCount(info.tools.length)) };
			case AnyAgentMcpState.Starting:
				return { ok: false, message: localize('anyagentMcp.isStarting', "\"{0}\" is still starting.", info.name) };
			default:
				return { ok: false, message: `${localize('anyagentMcp.isState', "\"{0}\": {1}.", info.name, stateLabel(info.state))}${info.problem ? ` ${info.problem}` : ''}`, originalError: info.originalError };
		}
	}

	// ---- Sign in and out ----------------------------------------------------------------------------------------

	async signIn(id: string): Promise<IAnyAgentMcpResult> {
		const server = this._find(id);
		if (!server) {
			return this._notFound();
		}
		if (this._describe(server, undefined).transport !== 'http') {
			return { ok: false, message: localize('anyagentMcp.noSignInLocal', "\"{0}\" runs on this computer and has no sign-in here.", server.definition.label) };
		}
		return this.start(id);
	}

	async enterClientId(id: string): Promise<IAnyAgentMcpResult> {
		const server = this._find(id);
		const launch = server?.readDefinitions().get().server?.launch;
		const installed = (await this._management.getInstalled()).find(s => s.scope === LocalMcpServerScope.User && s.name === server?.definition.label);
		if (!server || this._scopeOf(server) !== 'user' || launch?.type !== McpServerTransportType.HTTP || installed?.config.type !== McpServerType.REMOTE) {
			return this._notFound();
		}
		const title = localize('anyagentMcp.clientIdTitle', "Client ID for \"{0}\"", server.definition.label);
		const clientId = (await this._quickInput.input({
			title,
			prompt: localize('anyagentMcp.clientIdPrompt', "The client ID that the provider of this server gave you. The redirect address to give the provider is {0}.", `http://127.0.0.1:${DEFAULT_AUTH_FLOW_PORT}/`),
			ignoreFocusLost: true,
			validateInput: async value => value.trim() ? undefined : localize('anyagentMcp.clientIdEmpty', "Type the client ID, or press Escape."),
		}))?.trim();
		const secret = clientId ? await this._quickInput.input({
			title,
			prompt: localize('anyagentMcp.clientSecretPrompt', "The client secret, only if the provider gave you one. It is kept in the secure storage of this computer."),
			password: true,
			ignoreFocusLost: true,
		}) : undefined;
		if (!clientId || secret === undefined) {
			return { ok: true, message: '' }; // the user pressed Escape: nothing is changed
		}
		const { config } = installed;
		await this._changes.queue(async () => {
			const key = mcpOAuthClientSecretStorageKey(launch.uri.toString(true), clientId);
			await (secret.trim() ? this._secretStorage.set(key, secret.trim()) : this._secretStorage.delete(key));
			await this._management.install({ name: installed.name, config: { ...config, oauth: { ...config.oauth, clientId } } });
		});
		// The bundled client reads its file again before the new value is used.
		await raceTimeout(waitForState(server.readDefinitions(), ({ server: saved }) => saved?.launch.type === McpServerTransportType.HTTP && saved.launch.oauth?.clientId === clientId), APPEAR_LIMIT_MS);
		return this.start(id);
	}

	async signOut(id: string): Promise<IAnyAgentMcpResult> {
		const server = this._find(id);
		if (!server) {
			return this._notFound();
		}
		const name = server.definition.label;
		try {
			await this._stop(server);
			if (!await this._forgetAccounts(server)) {
				return { ok: false, message: localize('anyagentMcp.notSignedIn', "You are not signed in to \"{0}\".", name) };
			}
			this._setProblem(id, { state: AnyAgentMcpState.NeedsSignIn });
			return { ok: true, message: localize('anyagentMcp.signedOut', "You are signed out of \"{0}\".", name) };
		} catch (error) {
			return { ok: false, message: localize('anyagentMcp.signOutFailed', "Signing out of \"{0}\" did not work.", name), originalError: maskSecrets(toErrorMessage(error), this._savedSecrets) };
		}
	}

	/** Takes the permission away and deletes the sign-in, unless something else uses the same account. */
	private async _forgetAccounts(server: IMcpServer): Promise<boolean> {
		const accounts = this._accounts(server);
		for (const account of accounts) {
			const isShared = account.entities().getEntityCount().total > 1;
			account.mcpServer(server.definition.id).setAccessAllowed(false, server.definition.label);
			if (isShared) {
				continue;
			}
			const known = (await this._authentication.getAccounts(account.providerId)).find(a => a.label === account.accountName);
			for (const session of known ? await this._authentication.getSessions(account.providerId, undefined, { account: known }) : []) {
				await this._authentication.removeSession(account.providerId, session.id);
			}
		}
		return accounts.length > 0;
	}

	// ---- Import -------------------------------------------------------------------------------------------------

	async findImports(): Promise<readonly IMcpImportSource[]> {
		const home = await this._paths.userHome({ preferLocal: true });
		const platform = isMacintosh ? 'mac' : isWindows ? 'windows' : 'linux';
		return Promise.all(IMPORT_SOURCES.map(async ({ id, label }): Promise<IMcpImportSource> => {
			const file = joinPath(home, ...importPath(id, platform));
			try {
				return readImportFile(id, file.fsPath, (await this._files.readFile(file)).value.toString());
			} catch (error) {
				const isMissing = toFileOperationResult(error) === FileOperationResult.FILE_NOT_FOUND;
				return { id, label, path: file.fsPath, items: [], problems: isMissing ? [] : [localize('anyagentMcp.importUnreadable', "The file {0} could not be opened. Original error: {1}", file.fsPath, toErrorMessage(error))] };
			}
		}));
	}

	// ---- Typed commands -----------------------------------------------------------------------------------------

	async runMcpCommand(text: string): Promise<string> {
		const prefix = /^\s*\//.test(text) ? '/mcp' : 'mcp';
		const command = parseMcpCommandText(text);
		try {
			switch (command.kind) {
				case 'error': return command.message;
				case 'help': return helpText(prefix);
				case 'list':
					await raceTimeout(this.startEnabled(), LIST_LIMIT_MS);
					return describeList(this.servers.get());
				case 'add':
					return [(await this.add(command.servers, command.scope)).message, ...command.notes].join('\n');
				case 'import': {
					const sources = await this.findImports();
					const items = sources.filter(s => s.id === command.source).flatMap(s => s.items).filter(i => command.all || command.names.includes(i.spec.name));
					if (!command.source || (!command.all && !command.names.length)) {
						return describeImport(sources.filter(s => !command.source || s.id === command.source), prefix);
					}
					const missing = command.names.filter(n => !items.some(i => i.spec.name === n));
					const messages = missing.map(n => localize('anyagentMcp.importMissing', "\"{0}\" was not found there.", n));
					if (items.length) {
						messages.unshift((await this.add(items.map(i => i.spec), command.scope)).message);
					}
					return messages.join('\n') || localize('anyagentMcp.importNothing', "There is nothing to import.");
				}
				default: return await this._runNameCommand(command.kind, command.name, command.scope);
			}
		} catch (error) {
			this._log.error('[anyagent mcp] command failed', maskSecrets(toErrorMessage(error), this._savedSecrets));
			return localize('anyagentMcp.commandFailed', "The command did not work. Original error: {0}", maskSecrets(toErrorMessage(error), this._savedSecrets));
		}
	}

	private async _runNameCommand(kind: McpNameCommand, name: string, scope: AnyAgentMcpScope | undefined): Promise<string> {
		const server = this.get(name, scope);
		if (!server) {
			return localize('anyagentMcp.noSuchServer', "There is no server named \"{0}\". Type \"mcp list\" to see the names.", name.slice(0, 100));
		}
		const say = async (result: Promise<IAnyAgentMcpResult>) => {
			const { message, originalError } = await result;
			return message + (originalError ? `\n${localize('anyagentMcp.originalError', "Original error: {0}", originalError)}` : '');
		};
		switch (kind) {
			case 'get': return describeServer(server);
			case 'remove': return say(this.remove(server.id));
			case 'enable': return say(this.enable(server.id));
			case 'disable': return say(this.disable(server.id));
			case 'start': return say(this.start(server.id));
			case 'stop': return say(this.stop(server.id));
			case 'login': return say(this.signIn(server.id));
			case 'logout': return say(this.signOut(server.id));
		}
	}
}
