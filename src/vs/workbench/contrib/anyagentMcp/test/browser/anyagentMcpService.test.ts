/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Event } from '../../../../../base/common/event.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileOperationError, FileOperationResult, IFileContent, IFileService } from '../../../../../platform/files/common/files.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IInstallableMcpServer } from '../../../../../platform/mcp/common/mcpManagement.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { IWorkspace, IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IAuthenticationQueryService, IMcpServerQuery } from '../../../../services/authentication/common/authenticationQuery.js';
import { IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { IWorkbenchLocalMcpServer, IWorkbenchMcpManagementService, LocalMcpServerScope } from '../../../../services/mcp/common/mcpWorkbenchManagementService.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { ContributionEnablementState, IEnablementModel } from '../../../chat/common/enablement.js';
import { IMcpRegistry } from '../../../mcp/common/mcpRegistryTypes.js';
import { IMcpServer, IMcpServerConnection, IMcpServerStartOpts, IMcpService, McpCollectionDefinition, McpConnectionState, McpServerCacheState, McpServerDefinition, McpServerLaunch, McpServerTransportType, UserInteractionRequiredError } from '../../../mcp/common/mcpTypes.js';
import { AnyAgentMcpService } from '../../browser/anyagentMcpServiceImpl.js';

const KEY = 'sk-test0123456789abcdefXYZ';

/** A server of the bundled client that does what the test says. */
class FakeServer extends mock<IMcpServer>() {
	override readonly definition: { id: string; label: string };
	override readonly enablement = observableValue<ContributionEnablementState>(this, ContributionEnablementState.EnabledProfile);
	override readonly connection = observableValue<IMcpServerConnection | undefined>(this, undefined);
	override readonly connectionState = observableValue<McpConnectionState>(this, { state: McpConnectionState.Kind.Stopped });
	override readonly cacheState = observableValue<McpServerCacheState>(this, McpServerCacheState.Live);
	override readonly tools = observableValue<[]>(this, []);
	readonly starts: IMcpServerStartOpts[] = [];

	constructor(readonly name: string, override readonly collection: { id: string; label: string; order: number }, private readonly _launch: McpServerLaunch, private readonly _onStart: (options: IMcpServerStartOpts) => McpConnectionState) {
		super();
		this.definition = { id: `${collection.id}.${name}`, label: name };
	}

	override readDefinitions() {
		const server: McpServerDefinition = { id: this.definition.id, label: this.name, launch: this._launch, cacheNonce: '' };
		return observableValue<{ server: McpServerDefinition | undefined; collection: McpCollectionDefinition | undefined }>(this, { server, collection: undefined });
	}

	override async start(options: IMcpServerStartOpts = {}): Promise<McpConnectionState> {
		this.starts.push(options);
		const state = this._onStart(options);
		this.connectionState.set(state, undefined);
		return state;
	}

	override async stop(): Promise<void> {
		this.connectionState.set({ state: McpConnectionState.Kind.Stopped }, undefined);
	}
}

const USER = { id: 'mcp.config.usrlocal', label: 'User', order: 0 };
const FOLDER = { id: 'workspace-dot-mcp.0', label: 'demo/.mcp.json', order: 1 };
const http = (url: string): McpServerLaunch => ({ type: McpServerTransportType.HTTP, uri: URI.parse(url), headers: [] });

suite('AnyAgent MCP - service', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function create(servers: FakeServer[], files: Record<string, string> = {}) {
		const all = observableValue<readonly IMcpServer[]>('servers', servers);
		const installed: IInstallableMcpServer[] = [];
		const secrets: [string, string][] = [];
		const service = store.add(new AnyAgentMcpService(
			new class extends mock<IMcpService>() {
				override readonly servers = all;
				override readonly enablementModel = new class extends mock<IEnablementModel>() {
					override setEnabled(id: string, state: ContributionEnablementState) { servers.find(s => s.definition.id === id)?.enablement.set(state, undefined); }
				};
			},
			new class extends mock<IMcpRegistry>() {
				override readonly onDidChangeInputs = Event.None;
				override async getSavedInputs() { return {}; }
				override async setSecretInput(id: string, _target: number, value: string) { secrets.push([id, value]); }
			},
			new class extends mock<IWorkbenchMcpManagementService>() {
				override async getInstalled() { return []; }
				override async install(server: IInstallableMcpServer | URI): Promise<IWorkbenchLocalMcpServer> {
					assert.ok(!URI.isUri(server));
					installed.push(server);
					const added = new FakeServer(server.name, USER, http('https://a.example'), () => ({ state: McpConnectionState.Kind.Error, message: `500 for Bearer ${KEY}` }));
					servers.push(added);
					all.set([...servers], undefined);
					return { name: server.name, config: server.config, mcpResource: URI.file('/mcp.json'), source: 'local', id: server.name, scope: LocalMcpServerScope.User };
				}
			},
			new class extends mock<IAuthenticationService>() { override readonly onDidChangeSessions = Event.None; },
			new class extends mock<IAuthenticationQueryService>() {
				override readonly onDidChangeAccess = Event.None;
				override readonly onDidChangePreferences = Event.None;
				override mcpServer() { return new class extends mock<IMcpServerQuery>() { override getAllAccountPreferences() { return new Map<string, string>(); } }; }
			},
			new class extends mock<IWorkspaceContextService>() { override getWorkspace(): IWorkspace { return { id: 'w', folders: [] }; } },
			new class extends mock<IFileService>() {
				override async readFile(resource: URI): Promise<IFileContent> {
					const text = files[resource.path];
					if (text === undefined) { throw new FileOperationError('missing', FileOperationResult.FILE_NOT_FOUND); }
					return { value: VSBuffer.fromString(text) } as Partial<IFileContent> as IFileContent;
				}
			},
			new class extends mock<IPathService>() { override userHome(): never { return URI.file('/home/u') as never; } },
			new NullLogService(),
			new class extends mock<IQuickInputService>() { },
			new class extends mock<ISecretStorageService>() { },
		));
		return { service, installed, secrets };
	}

	test('a quiet start remembers what the user has to do and never asks', async () => {
		const refuse = (reason: string) => (): McpConnectionState => { throw new UserInteractionRequiredError(reason); };
		const servers = [
			new FakeServer('a-sign-in', USER, http('https://a.example'), refuse('auth')),
			new FakeServer('b-key', USER, http('https://a.example'), refuse('variables')),
			new FakeServer('c-trust', FOLDER, http('https://a.example'), refuse('serverTrust')),
			new FakeServer('d-no', FOLDER, http('https://a.example'), () => ({ state: McpConnectionState.Kind.Stopped })),
			new FakeServer('e-401', USER, http('https://a.example'), () => ({ state: McpConnectionState.Kind.Error, message: '401 status' })),
			new FakeServer('f-off', USER, http('https://a.example'), () => ({ state: McpConnectionState.Kind.Running })),
		];
		servers[5].enablement.set(ContributionEnablementState.DisabledProfile, undefined);
		const { service } = create(servers);
		await service.startEnabled();
		assert.deepStrictEqual(service.servers.get().map(s => [s.name, s.state]), [
			['a-sign-in', 'needsSignIn'], ['b-key', 'needsValue'], ['c-trust', 'needsTrust'], ['d-no', 'needsTrust'], ['e-401', 'needsSignIn'], ['f-off', 'off'],
		]);
		assert.ok(servers.every(s => s.starts.every(o => o.errorOnUserInteraction && !o.autoTrustChanges)));
		assert.strictEqual(servers[5].starts.length, 0);
	});

	test('a refused registration and a missing client ID keep their own reason', async () => {
		const failed = (message: string) => (): McpConnectionState => ({ state: McpConnectionState.Kind.Error, code: 'REGISTRATION_FAILED', message: `Registration to https://a.example/register failed: ${message}` });
		const { service } = create([
			new FakeServer('a-401', USER, http('https://a.example'), failed('401 Unauthorized: no')),
			new FakeServer('b-id', USER, http('https://a.example'), () => ({ state: McpConnectionState.Kind.Stopped, reason: 'needs-client-id' })),
			new FakeServer('c-id-quiet', USER, http('https://a.example'), () => { throw new UserInteractionRequiredError('auth-client-id'); }),
		]);
		await service.startEnabled();
		const [refused, needsId, needsIdQuiet] = service.servers.get();
		assert.deepStrictEqual([refused.state, refused.isRegistrationFailed, refused.originalError], ['failed', true, 'Registration to https://a.example/register failed: 401 Unauthorized: no']);
		assert.match(refused.problem ?? '', /refused Any Agent/);
		for (const server of [needsId, needsIdQuiet]) {
			assert.deepStrictEqual([server.state, server.isRegistrationFailed, /client ID/.test(server.problem ?? '')], ['needsSignIn', undefined, true]);
		}
	});

	test('running without an answer of the server is not connected yet', () => {
		const server = new FakeServer('a', USER, http('https://a.example'), () => ({ state: McpConnectionState.Kind.Running }));
		server.connectionState.set({ state: McpConnectionState.Kind.Running }, undefined);
		assert.strictEqual(create([server]).service.get('a')?.state, 'starting');
	});

	test('typed commands: add keeps the key in secure storage and out of every text', async () => {
		const { service, installed, secrets } = create([]);
		const text = await service.runMcpCommand(`claude mcp add x https://a.example/mcp --header "Authorization: Bearer ${KEY}"`);
		assert.deepStrictEqual(secrets.map(([, value]) => value), [`Bearer ${KEY}`]);
		assert.ok(!JSON.stringify(installed).includes(KEY));
		assert.ok(text.startsWith('Added "x".') && text.includes('Original error: 500') && !text.includes(KEY), text);
	});

	test('typed commands: list, get, disable, unknown, help, import', async () => {
		const server = new FakeServer('docs', USER, http('https://a.example/mcp?api_key=secret99'), () => ({ state: McpConnectionState.Kind.Error, message: 'ECONNREFUSED' }));
		const { service } = create([server], { '/home/u/.claude.json': `{"mcpServers":{"w":{"command":"tool","env":{"API_KEY":"${KEY}"}}}}` });
		assert.strictEqual(await service.runMcpCommand('/mcp list'), 'docs: https://a.example/mcp?api_key=•••• - Failed');
		assert.match(await service.runMcpCommand('/mcp get docs'), /could not be reached[^]*Original error: ECONNREFUSED/);
		assert.strictEqual(await service.runMcpCommand('/mcp disable docs'), '"docs" is off.');
		assert.strictEqual(service.get('docs')?.state, 'off');
		assert.match(await service.runMcpCommand('/mcp remove nope'), /no server named "nope"/);
		assert.match(await service.runMcpCommand('/mcp help'), /\/mcp add-json/);
		const found = await service.runMcpCommand('/mcp import');
		assert.ok(found.includes('w: tool') && found.includes('Nothing was added yet') && !found.includes(KEY), found);
	});

	test('turned on again while it still stops: starts after the stop', async () => {
		const stopped = new DeferredPromise<void>();
		const server = new class extends FakeServer {
			override async stop() { await stopped.p; await super.stop(); }
		}('a', USER, http('https://a.example'), () => ({ state: McpConnectionState.Kind.Error, message: 'started' }));
		const { service } = create([server]);
		const off = service.disable(server.definition.id);
		const on = service.enable(server.definition.id);
		await Promise.resolve();
		assert.strictEqual(server.starts.length, 0);
		stopped.complete();
		await Promise.all([off, on]);
		assert.deepStrictEqual([server.starts.length, service.get('a')?.state], [1, 'failed']);
	});

	test('the same address is the same server, whatever was read from it before', () => {
		const a = http('https://a.example/x y'), b = http('https://a.example/x y');
		assert.ok(a.type === McpServerTransportType.HTTP);
		a.uri.toString();
		assert.strictEqual(McpServerLaunch.equals(a, b), true);
		assert.strictEqual(McpServerLaunch.equals(a, http('https://b.example/')), false);
	});
});
