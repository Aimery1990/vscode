/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { ICommandRunEnd, IGitExecResult, ILocalGitService, IShellExecRequest, IStartedProcess } from '../../../../../platform/git/common/localGitService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IAnyAgentIdentityChange, IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { ICodingToolContext } from '../../common/codingTools.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { CodingToolsService } from '../../browser/codingToolsService.js';
import { commandProcessesNote, runProcessesNote, shortProcessLabel } from '../../common/startedProcessesText.js';

/*
 * CI-257 (ANYAG-1038): a command's result names what the command left running (masked), the end of a run says what was
 * closed. The processes themselves: platform/git/test/node/startedProcesses257.test.ts.
 */
suite('CI-257 processes left by commands', () => {
	const s = ensureNoDisposablesAreLeakedInTestSuite();
	const at = new Date(2026, 11, 23, 23, 55, 29).getTime();
	const proc = (pid: number, name: string, command: string, o: Partial<IStartedProcess> = {}): IStartedProcess => ({ pid, name, command, startedAt: at, ...o });
	const label = (p: IStartedProcess) => shortProcessLabel(p);

	test('the words', () => {
		assert.strictEqual(shortProcessLabel(proc(1, 'node', '/usr/local/bin/node /a/b/server.mjs --dir=/x/y/z --port 3000')), 'node server.mjs --dir=z --port 3000');
		assert.strictEqual(shortProcessLabel(proc(1, 'My App', '/x/My App.app/Contents/MacOS/My App /y/app one')), 'My App app one');
		assert.strictEqual(shortProcessLabel(proc(1, 'Python', 'python3 -m http.server')), 'Python -m http.server');
		assert.strictEqual(shortProcessLabel(proc(1, 'node', 'node a.js --token=••••')), 'node a.js --token=…');
		assert.strictEqual(shortProcessLabel(proc(1, 'node', `node ${'x'.repeat(200)}`)).length, 60);
		assert.strictEqual(commandProcessesNote({}, label, true), undefined);
		assert.strictEqual(
			commandProcessesNote({ stillRunning: [proc(12, 'node', 'node server.mjs'), proc(13, 'Electron', '/e/Electron /app', { children: 3 })] }, label, true),
			'This command left 2 processes running: pid 12 (node server.mjs) since 23:55:29; pid 13 (Electron app, +3 child processes) since 23:55:29. Stop with: kill 12 13. Keep it only if a later step needs it; what still runs is closed when this run ends.');
		assert.match(commandProcessesNote({ stillRunning: [proc(12, 'node', 'node a.js')] }, label, false)!, /It stays open until it is stopped\.$/);
		assert.strictEqual(commandProcessesNote({ stillRunning: [proc(14, 'My', 'My', { kept: 'app' })], closedProcesses: [proc(15, 'node', 'node b.js')] }, label, true),
			'Closed with the command: pid 15 (node b.js). Left open, never closed by AnyAgent (an app or a shared background program): pid 14 (My).');
		assert.ok(commandProcessesNote({ stillRunning: Array.from({ length: 40 }, (_, i) => proc(100 + i, 'node', `node ${'y'.repeat(90)}`)) }, label, true)!.length < 700);
		assert.strictEqual(runProcessesNote({ closed: [], stillRunning: [] }, label), undefined);
		assert.strictEqual(runProcessesNote({ closed: [{ ...proc(12, 'node', 'node a.js'), forced: true }], stillRunning: [proc(14, 'tmux', 'tmux', { kept: 'shared' })] }, label),
			'Closed 1 process the commands of this run left running: pid 12 (node a.js) (1 by force). Left open, because it may be yours (an app or a shared background program): pid 14 (tmux).');
	});

	async function setupCoding(answer: Partial<IGitExecResult>, end: ICommandRunEnd) {
		const files = s.add(new FileService(new NullLogService()));
		s.add(files.registerProvider(Schemas.file, s.add(new InMemoryFileSystemProvider())));
		await files.writeFile(URI.file('/p/src/a.ts'), VSBuffer.fromString('x'));
		const ran: IShellExecRequest[] = [];
		const ended: string[] = [];
		const inst = s.add(new TestInstantiationService());
		inst.stub(IFileService, files);
		inst.stub(ILogService, new NullLogService());
		inst.stub(IStorageService, s.add(new TestStorageService()));
		inst.stub(ISecretStorageService, new TestSecretStorageService());
		inst.stub(IConfigurationService, new TestConfigurationService());
		inst.stub(IPathService, { userHome: (o?: { preferLocal: boolean }) => o?.preferLocal ? URI.file('/home/u') : Promise.resolve(URI.file('/home/u')) } as unknown as IPathService);
		inst.stub(IAnyAgentIdentityService, { identityState: 'signedIn', identity: undefined, onDidChangeIdentity: s.add(new Emitter<IAnyAgentIdentityChange>()).event } as unknown as IAnyAgentIdentityService);
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		inst.stub(ILocalGitService, {
			execShell: async (_id: string, req: IShellExecRequest): Promise<IGitExecResult> => { ran.push(req); return { exitCode: 0, stdout: 'ok\n', stderr: '', durationMs: 1, timedOut: false, ...answer }; },
			cancel: async () => { },
			endCommandRun: async (id: string) => { ended.push(id); return end; }
		} as unknown as ILocalGitService);
		inst.stub(IAgentPermissionsService, s.add(inst.createInstance(AgentPermissionsService)));
		const coding = inst.createInstance(CodingToolsService);
		const ctx: ICodingToolContext = { allowedFolders: ['/p'], permissions: ['files.read', 'commands.run'], commandsConsent: true, who: 'this AI Agent', whereToAdd: 'x', protectedWaitMs: 0 };
		const run = async (c: ICodingToolContext) => JSON.parse((await coding.run('anyagent_run_command', { command: 'node harness.js' }, c, CancellationToken.None)).text);
		return { coding, ctx, run, ran, ended };
	}

	test('result and end of a run; secrets and protected paths of a command line are not shown', async () => {
		const left = [proc(12, 'node', 'node server.js --api-key=sk-verysecretvalue257abc'), proc(13, 'node', 'node tool.js --env-file /p/.env')];
		const t = await setupCoding({ stillRunning: left }, { closed: left, stillRunning: [] });
		assert.strictEqual(await t.coding.endCommandRun('never-ran'), undefined);
		assert.strictEqual(t.coding.endAllCommandRuns(), undefined);
		const r = await t.run({ ...t.ctx, commandRunId: 'run-1' });
		assert.deepStrictEqual(t.ran.map(x => x.follow), [{ runId: 'run-1' }]);
		assert.match(r.processes, /This command left 2 processes running: pid 12 \(node server\.js --api-key=/);
		assert.match(r.processes, /pid 13 \(node\) since/);
		const said = await t.coding.endCommandRun('run-1');
		assert.match(said!, /^Closed 2 processes the commands of this run left running: pid 12 \(node server\.js/);
		assert.ok(!/verysecret|\.env/.test(r.processes + said));
		assert.deepStrictEqual(t.ended, ['run-1']);
		assert.strictEqual(await t.coding.endCommandRun('run-1'), undefined);
	});

	test('Agent Central: followed without a run, nothing is closed at the end; a closing window ends the runs', async () => {
		const t = await setupCoding({}, { closed: [], stillRunning: [] });
		const r = await t.run(t.ctx);
		assert.ok(t.ran[0].follow?.keepId && !t.ran[0].follow.runId);
		assert.strictEqual(r.processes, undefined);
		assert.strictEqual(t.coding.endAllCommandRuns(), undefined);
		await t.run({ ...t.ctx, commandRunId: 'run-2' });
		await t.coding.endAllCommandRuns();
		assert.deepStrictEqual(t.ended, ['run-2']);
	});
});
