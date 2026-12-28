/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IGitExecResult, ILocalGitService, IShellExecRequest } from '../../../../../platform/git/common/localGitService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IAnyAgentIdentityChange, IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';
import { ICodingToolContext, PROJECT_MAP_WRITE_REFUSED } from '../../common/codingTools.js';
import { buildProtectedRequest, shortRequestSentence } from '../../common/permissionRequest.js';
import { builtInPlainName } from '../../common/agentProtection.js';
import { grepRegex } from '../../common/leftOutCheck.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { CodingToolsService } from '../../browser/codingToolsService.js';

/*
 * CI-234 (ANYAG-0987): a request names the built-in protected location it is about (the user's own stay unnamed until
 * the PIN); everyday read-only commands ask or say "left out" only when a protected item would really be in their
 * result; the project map index is read like any project file and only AnyAgent writes it.
 */
suite('CI-234 named protected locations, no false asks, the project map index', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => resetCurrentAnyAgentAccountForTests());
	const outputFor: (script: string) => string = () => 'ok\n';

	async function setup(s: Pick<DisposableStore, 'add'>) {
		setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa');
		const files = s.add(new FileService(new NullLogService()));
		s.add(files.registerProvider(Schemas.file, s.add(new InMemoryFileSystemProvider())));
		const write = (path: string, text: string) => files.writeFile(URI.file(path), VSBuffer.fromString(text));
		// the reader code folder of the report: .npmrc files (root, build/, remote/, extensions/) and the project map index
		await write('/r/.git/HEAD', 'ref: refs/heads/main\n');
		await write('/r/package.json', '{"name":"r"}\n');
		await write('/r/.npmrc', 'registry=https://example.invalid/\n');
		await write('/r/build/.npmrc', 'registry=https://example.invalid/\n');
		await write('/r/build/gulpfile.js', 'gulp\n');
		await write('/r/remote/.npmrc', 'x\n');
		await write('/r/extensions/.npmrc', 'x\n');
		await write('/r/extensions/media-preview/media/pdf.min.js', 'pdfjs\n');
		await write('/r/.anyagent/index/code_index.json', '{"files":[]}\n');
		await write('/r/src/vs/a.ts', 'export const pdfjs = 1;\n');
		await write('/r/Vault/plan.txt', 'MARK-PRIV-234 registry\n');
		await write('/home/u/Library/Keychains/login.keychain-db', 'x');
		const storage = s.add(new TestStorageService());
		const secrets = new TestSecretStorageService();
		const config = new TestConfigurationService();
		const identity = s.add(new Emitter<IAnyAgentIdentityChange>());
		const ran: IShellExecRequest[] = [];
		const inst = s.add(new TestInstantiationService());
		inst.stub(IFileService, files);
		inst.stub(ILogService, new NullLogService());
		inst.stub(IStorageService, storage);
		inst.stub(ISecretStorageService, secrets);
		inst.stub(IConfigurationService, config);
		inst.stub(IPathService, { userHome: (o?: { preferLocal: boolean }) => o?.preferLocal ? URI.file('/home/u') : Promise.resolve(URI.file('/home/u')) } as unknown as IPathService);
		inst.stub(IAnyAgentIdentityService, { identityState: 'resolving', identity: undefined, onDidChangeIdentity: identity.event } as unknown as IAnyAgentIdentityService);
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		inst.stub(ILocalGitService, {
			execShell: async (_id: string, req: IShellExecRequest): Promise<IGitExecResult> => { ran.push(req); return { exitCode: 0, stdout: outputFor(req.script), stderr: '', durationMs: 1, timedOut: false }; },
			cancel: async () => { }
		} as unknown as ILocalGitService);
		const svc = s.add(inst.createInstance(AgentPermissionsService));
		inst.stub(IAgentPermissionsService, svc);
		const coding = inst.createInstance(CodingToolsService);
		return { files, write, storage, secrets, config, identity, ran, svc, coding };
	}

	const ctx = (o: Partial<ICodingToolContext> = {}): ICodingToolContext => ({ allowedFolders: ['/r'], permissions: ['files.read', 'files.create', 'files.change', 'files.delete', 'commands.run'], commandsConsent: true, who: 'this AI Agent', whereToAdd: 'w', ...o });

	test('the request and the notification name a built-in location; a location the user added is not named', () => {
		const command = 'cd /Users/x/repos/any_agent_wt/reader && grep -rn "pdf.min.js\\|pdfjs\\|pdf.worker" src/vs --include="*.ts" | head -10; echo ---; ls build | head -40 && ls extensions/media-preview/media';
		const base = { id: 'n1', key: 'k', asker: 'card' as const, who: 'AI Agent "Reader"', tool: 'anyagent_run_command', args: { command }, neutralFolder: '' };
		const npm = buildProtectedRequest({ ...base, hit: { entry: 'builtin:credentials', path: '/r/build/.npmrc', holds: true } });
		assert.match(npm.sentence, /holds a protected location: an npm settings file \(\.npmrc\)\./, npm.sentence);
		const note = shortRequestSentence(npm);
		assert.ok(note.startsWith('AI Agent "Reader" needs your OK for a protected location, an npm settings file (.npmrc), to run the command: '), note);
		assert.ok(note.length < 230, `one short sentence: ${note.length}`);
		const env = buildProtectedRequest({ ...base, hit: { entry: 'builtin:env', path: '/r/.env.local' } });
		assert.match(env.sentence, /This is a protected location: a \.env file \(\.env\.local\)\./);
		assert.match(shortRequestSentence(buildProtectedRequest({ ...base, hit: { entry: 'builtin:ssh', path: '/home/u/.ssh/id_rsa' } })), /the SSH keys folder \(\.ssh\)/);
		const own = buildProtectedRequest({ ...base, hit: { entry: 'e-user-1', path: '/r/Vault' } });
		assert.match(own.sentence, /one of the folders or files you protected/);
		const ownNote = shortRequestSentence(own);
		assert.match(ownNote, /needs your OK for a protected location, one of the folders or files you protected, to run the command/);
		assert.ok(!/Vault/.test(own.sentence) && !/Vault/.test(ownNote), 'the user\'s location is not named before the PIN');
		assert.strictEqual(builtInPlainName('builtin:keys', '/r/certs/server.pem'), 'a key or certificate file (server.pem)');
		assert.strictEqual(builtInPlainName('builtin:cloud', '/home/u/.aws/credentials'), 'a cloud or tool keys folder (.aws)');
		assert.strictEqual(builtInPlainName('builtin:anyagent', '/home/u/.anyagent/memory'), 'AnyAgent\'s own data folder (~/.anyagent)');
	});

	test('grep patterns are read as grep reads them (basic, extended, fixed)', () => {
		const bre = grepRegex('pdf.min.js\\|pdfjs\\|pdf.worker', 'basic', {})!;
		assert.ok(bre.test('x pdfjs y') && bre.test('pdf.worker.min.js') && !bre.test('registry=x'));
		assert.ok(grepRegex('a|b', 'basic', {})!.test('a|b') && !grepRegex('a|b', 'basic', {})!.test('a'), 'in basic grep | is a plain character');
		assert.ok(grepRegex('reg(istry)+', 'extended', { ignoreCase: true })!.test('REGISTRY=1'));
		assert.ok(grepRegex('a.b', 'fixed', {})!.test('a.b') && !grepRegex('a.b', 'fixed', {})!.test('axb'));
		assert.ok(grepRegex('[[:digit:]]+', 'extended', {})!.test('x9'));
	});

	test('the command of the report and everyday reads run without asking; real reads of protected items still ask', async function () {
		this.timeout(30000);
		const { coding, ran, svc } = await setup(store);
		await svc.addEntry('/r/Vault');
		const run = (command: string, c: ICodingToolContext = ctx()) => coding.run('anyagent_run_command', { command }, c, CancellationToken.None);
		// the command of the report (the reader run, 2026-12-23), with the folder shortened to /r
		const report = 'cd /r && grep -rn "pdf.min.js\\|pdfjs\\|pdf.worker" src/vs --include="*.ts" | head -10; echo ---; grep -n "getMediaFileExtensions\\|MEDIA_PLAYER_ALL_EXTENSIONS" src/vs/mediaPlayer*.ts 2>/dev/null | head; ls src/vs/ | head -50';
		for (const c of [report, 'cd /r && ls build | head', 'cd /r && ls src/vs | head', 'cd /r && ls build extensions | head', 'cd /r && ls -R src | head', 'cd /r && ls extensions/media-preview/media 2>/dev/null | head',
			'cd /r && cat build/gulpfile.js 2>/dev/null | head', 'cd /r && grep -rn pdf src/vs | head -3; echo ---; git log --oneline -3 | head', 'cd /r && find src -name "*.ts" | head', 'cd /r && tree build | head']) {
			const r = await run(c);
			assert.deepStrictEqual([r.isError, r.ask?.kind], [false, undefined], `${c}: ${r.text}`);
		}
		assert.ok(ran.some(x => x.script.includes('ls src/vs/ | head -50')), 'the report command ran');
		for (const c of ['cd /r && cat .npmrc', 'cd /r && cat build/.npmrc | head', 'cd /r && ls -a build | head', 'cd /r && ls -A | head', 'cd /r && head -3 Vault/plan.txt']) {
			const r = await run(c);
			assert.strictEqual(r.ask?.kind, 'protected', `${c}: ${r.text}`);
		}
	});

	test('"left out" only when a protected item would really be in the result (the 10 s card and the step note)', async function () {
		this.timeout(30000);
		const { coding, svc } = await setup(store);
		await svc.addEntry('/r/Vault');
		const waiting = ctx({ protectedWaitMs: 10_000, workspaceCode: 'DEMOW' });
		const run = (command: string, c: ICodingToolContext = waiting) => coding.run('anyagent_run_command', { command }, c, CancellationToken.None);
		for (const c of ['grep -rn pdf src/vs', 'grep -rn pdfjs .', 'grep -rn zzz-none .', 'rg pdfjs', 'find . -name "*.ts"', 'ls build', 'ls src extensions', 'tree build', 'grep -rn registry . --include="*.ts"']) {
			const r = await run(c);
			assert.strictEqual(r.ask, undefined, `${c}: nothing protected would be in it: ${JSON.stringify(r.ask)}`);
			assert.strictEqual(r.leftOut, undefined, `${c}: no note`);
		}
		for (const c of ['grep -rn registry .', 'find . -name "*rc"', 'ls -la build', 'grep -rn MARK-PRIV .', 'ls', 'tree -L 2']) {
			const r = await run(c);
			assert.strictEqual(r.ask?.kind, 'wait', `${c}: a protected item would be in it`);
			const after = await run(c, { ...waiting, protectedWaitDone: true });
			assert.ok(after.leftOut?.length, `${c}: the step note`);
		}
		const s1 = await coding.run('anyagent_search_files', { query: 'pdfjs' }, ctx(), CancellationToken.None);
		assert.strictEqual(s1.leftOut, undefined, 'search_files: nothing protected matches');
		const s2 = await coding.run('anyagent_search_files', { query: 'registry' }, ctx(), CancellationToken.None);
		assert.ok(s2.leftOut?.includes('builtin:credentials'), 'search_files: .npmrc matches');
		const l1 = await coding.run('anyagent_list_files', { folder: 'build', glob: '*.js' }, ctx(), CancellationToken.None);
		assert.strictEqual(l1.leftOut, undefined, 'list_files with a glob that .npmrc does not match');
	});

	test('the project map index is read like any project file; only AnyAgent writes it (no PIN asked)', async function () {
		this.timeout(30000);
		const { coding, files } = await setup(store);
		const run = (command: string) => coding.run('anyagent_run_command', { command }, ctx(), CancellationToken.None);
		for (const c of ['cd /r && cat .anyagent/index/code_index.json', 'cd /r && grep -rn files .anyagent/index', 'cd /r && ls -la .anyagent/index', 'cd /r && ls -a .anyagent | head']) {
			const r = await run(c);
			assert.deepStrictEqual([r.isError, r.ask?.kind], [false, undefined], `${c}: ${r.text}`);
		}
		const read = await coding.run('anyagent_read_file', { path: '/r/.anyagent/index/code_index.json' }, ctx(), CancellationToken.None);
		assert.deepStrictEqual([read.isError, read.ask], [false, undefined], read.text);
		for (const c of ['cd /r && rm .anyagent/index/code_index.json', 'cd /r && echo x > .anyagent/index/code_index.json', 'rm -rf /r/.anyagent', 'cd /r && mv .anyagent/index/code_index.json /r/x.json']) {
			const r = await run(c);
			assert.strictEqual(r.ask, undefined, `${c}: no PIN asked`);
			assert.ok(r.isError && r.text.includes(PROJECT_MAP_WRITE_REFUSED), `${c}: ${r.text}`);
		}
		for (const [tool, args] of [['anyagent_write_file', { path: '/r/.anyagent/index/code_index.json', content: '{}' }], ['anyagent_edit_file', { path: '/r/.anyagent/index/code_index.json', old_text: 'files', new_text: 'x' }], ['anyagent_delete_file', { path: '/r/.anyagent/index/code_index.json' }]] as const) {
			const r = await coding.run(tool, args, ctx(), CancellationToken.None);
			assert.ok(r.isError && r.text.includes(PROJECT_MAP_WRITE_REFUSED) && !r.ask, `${tool}: ${r.text}`);
		}
		assert.strictEqual((await files.readFile(URI.file('/r/.anyagent/index/code_index.json'))).value.toString(), '{"files":[]}\n', 'unchanged');
	});
});
