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
import { IAiRunLimit } from '../../common/aiRunLimit.js';
import { ICodingToolContext } from '../../common/codingTools.js';
import { classifyCommand } from '../../common/commandKind.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { CodingToolsService } from '../../browser/codingToolsService.js';

import { writeTargetsOf } from '../../browser/ownWrites.js';

/*
 * CI-267 (ANYAG-1054): what a run wrote itself it may read again without a request, anywhere; not what was there before,
 * what another run wrote, a link, a secret file or a protected location.
 */
suite('CI-267 a run reads what it wrote itself without a request', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => resetCurrentAnyAgentAccountForTests());

	/** what the stub shell does for a script */
	let doing: (script: string, write: (path: string, text: string) => Promise<unknown>) => Promise<Partial<IGitExecResult> | void> = async () => { };
	/** Called when a program that still runs is stopped. */
	let onCancel = () => { };

	async function setup() {
		setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa');
		doing = async () => { };
		const files = store.add(new FileService(new NullLogService()));
		store.add(files.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		const write = (path: string, text: string) => files.writeFile(URI.file(path), VSBuffer.fromString(text));
		await write('/p/a.txt', 'a\n');
		await write('/tmp/foreign.txt', 'FOREIGN\n');
		await write('/home/u/Downloads/bill.txt', 'BILL\n');
		await write('/home/u/vault/x.txt', 'VAULT\n');
		const ran: string[] = [];
		const inst = store.add(new TestInstantiationService());
		inst.stub(IFileService, files);
		inst.stub(ILogService, new NullLogService());
		inst.stub(IStorageService, store.add(new TestStorageService()));
		inst.stub(ISecretStorageService, new TestSecretStorageService());
		inst.stub(IConfigurationService, new TestConfigurationService());
		inst.stub(IPathService, { userHome: (o?: { preferLocal: boolean }) => o?.preferLocal ? URI.file('/home/u') : Promise.resolve(URI.file('/home/u')) } as unknown as IPathService);
		inst.stub(IAnyAgentIdentityService, { identityState: 'resolving', identity: undefined, onDidChangeIdentity: store.add(new Emitter<IAnyAgentIdentityChange>()).event } as unknown as IAnyAgentIdentityService);
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		inst.stub(ILocalGitService, {
			execShell: async (_id: string, req: IShellExecRequest): Promise<IGitExecResult> => { ran.push(req.script); return { exitCode: 0, stdout: '', stderr: '', durationMs: 1, timedOut: false, ...await doing(req.script, write) }; },
			cancel: async () => onCancel(), commandOutput: async () => undefined, runningPrograms: async () => [], endCommandRun: async () => ({ closed: [], stillRunning: [] })
		} as unknown as ILocalGitService);
		const svc = store.add(inst.createInstance(AgentPermissionsService));
		inst.stub(IAgentPermissionsService, svc);
		const coding = inst.createInstance(CodingToolsService);
		const ctx = (o: Partial<ICodingToolContext> = {}): ICodingToolContext => ({ allowedFolders: ['/p'], permissions: ['files.read', 'files.create', 'files.change', 'commands.run'], commandsConsent: true, commandRunId: 'run-1', who: 'this AI Agent', whereToAdd: 'w', ...o });
		const call = async (tool: string, args: Record<string, unknown>, c = ctx()) => { const r = await coding.run(`anyagent_${tool}`, args, c, CancellationToken.None); return { ...r, data: JSON.parse(r.text) }; };
		const command = (text: string, c = ctx(), cwd?: string) => call('run_command', { command: text, ...(cwd ? { cwd } : {}) }, c);
		return { files, write, svc, coding, ctx, call, command, ran };
	}

	const targets = (command: string) => writeTargetsOf(command, classifyCommand(command), (base, p) => [...base, p].reduce((a, b) => b.startsWith('/') ? b : `${a}/${b}`, '/p'), p => /[$`*?]/.test(p) ? undefined : p).map(t => `${t.writes ? 'writes' : 'names'}:${t.path}`);

	test('the paths a command may write', () => {
		assert.deepStrictEqual(targets('npm test > /tmp/x.txt 2>&1; tail -5 /tmp/x.txt'), ['writes:/tmp/x.txt']);
		assert.deepStrictEqual(targets('cd /tmp && echo a > b.txt'), ['writes:/tmp/b.txt']);
		assert.deepStrictEqual(targets('node gen.js --out=/tmp/o.json'), ['names:/tmp/o.json']);
		assert.deepStrictEqual(targets('touch /tmp/a && cat /tmp/other'), ['names:/tmp/a']);
		assert.deepStrictEqual(targets('ln -s /home/u/x /tmp/l && ln /home/u/x /tmp/h'), []);
		assert.deepStrictEqual(targets('sed -i s/a/b/ /tmp/a'), ['writes:/tmp/a']);
		assert.deepStrictEqual(targets('sed -i "" s/a/b/ /tmp/a'), ['writes:/tmp/a']);
		assert.deepStrictEqual(targets('make && cat /tmp/foreign.txt'), []);
	});

	test('the cause: written with "> /tmp/x.txt" without a request, then read by command, read, list, search', async () => {
		const t = await setup();
		doing = async (_s, write) => { await write('/tmp/x.txt', 'RESULT-267\n'); };
		const made = await t.command('npm test > /tmp/x.txt 2>&1');
		assert.deepStrictEqual([made.isError, made.ask], [false, undefined]);
		assert.match(made.data.tip, /No need to send output to a temporary file/);
		doing = async () => { };
		for (const r of [await t.command('cat /tmp/x.txt'), await t.command('tail -5 /tmp/x.txt | grep R'), await t.call('read_file', { path: '/tmp/x.txt' }), await t.call('search_files', { folder: '/tmp/x.txt', query: 'RESULT' })]) {
			assert.strictEqual(r.ask, undefined, r.text);
		}
		assert.match((await t.call('read_file', { path: '/tmp/x.txt' })).text, /RESULT-267/);
		// also without "Read files": it wrote it
		assert.strictEqual((await t.call('read_file', { path: '/tmp/x.txt' }, t.ctx({ permissions: ['commands.run'] }))).isError, false);
		assert.strictEqual((await t.call('read_file', { path: '/p/a.txt' }, t.ctx({ permissions: ['commands.run'] }))).isError, true);
		assert.strictEqual((await t.command('npm test > /tmp/x.txt')).data.tip, undefined, 'said once');
		// another run, another file, and the folder around it ask as before
		assert.strictEqual((await t.command('cat /tmp/x.txt', t.ctx({ commandRunId: 'run-2' }))).ask?.kind, 'outside');
		for (const c of ['cat /tmp/foreign.txt', 'cat /tmp/x.txt /tmp/foreign.txt', 'ls /tmp', 'cat /home/u/Downloads/bill.txt']) {
			assert.strictEqual((await t.command(c)).ask?.kind, 'outside', c);
		}
		assert.strictEqual((await t.call('edit_file', { path: '/tmp/x.txt', old_text: 'R', new_text: 'X' })).isError, true, 'reading only');
	});

	test('anywhere, not only in the temp folder; folders it made; programs that write; files that were there', async () => {
		const t = await setup();
		doing = async (_s, write) => { await write('/home/u/out/sub/r.txt', 'r'); };
		await t.command('mkdir -p /home/u/out/sub && node gen.js /home/u/out/sub/r.txt');
		assert.strictEqual((await t.command('ls -la /home/u/out && cat /home/u/out/sub/r.txt')).ask, undefined);
		assert.strictEqual((await t.call('list_files', { folder: '/home/u/out' })).isError, false);
		assert.strictEqual((await t.command('ls', t.ctx(), '/home/u/out')).ask, undefined, 'works in it');
		assert.strictEqual((await t.command('npm test', t.ctx(), '/home/u/out')).isError, false);
		assert.strictEqual((await t.command('npm test', t.ctx({ commandsConsent: false }), '/home/u/out')).ask?.kind, 'high', 'no project of its own');
		assert.strictEqual((await t.command('ls /home/u')).ask?.kind, 'outside');
		// a file that was there: only named, or only touched, does not count
		doing = async () => { };
		await t.command('node check.js /home/u/Downloads/bill.txt; touch /home/u/Downloads/bill.txt');
		assert.strictEqual((await t.command('cat /home/u/Downloads/bill.txt')).ask?.kind, 'outside');
		// a redirection that never ran
		doing = async () => ({ exitCode: -1, error: 'no shell' });
		await t.command('echo a > /tmp/never.txt');
		await t.write('/tmp/never.txt', 'of somebody else');
		assert.strictEqual((await t.command('cat /tmp/never.txt')).ask?.kind, 'outside');
	});

	test('replaced by somebody else, a secret name and a protected location keep asking', async () => {
		const t = await setup();
		doing = async (_s, write) => { await write('/tmp/y.txt', 'y'); await write('/tmp/.env', 'A=1'); await write('/home/u/vault/new.txt', 'n'); };
		await t.command('node gen.js /tmp/y.txt /tmp/y2');
		assert.strictEqual((await t.command('cat /tmp/y.txt')).ask, undefined);
		await t.files.del(URI.file('/tmp/y.txt'));
		await new Promise(r => setTimeout(r, 5));
		await t.write('/tmp/y.txt', 'other');
		assert.strictEqual((await t.command('cat /tmp/y.txt')).ask?.kind, 'outside');
		await t.command('node gen.js > /tmp/.env');
		assert.strictEqual((await t.command('cat /tmp/.env')).ask?.kind, 'protected');
		assert.strictEqual((await t.call('read_file', { path: '/tmp/.env' })).ask?.kind, 'protected');
	});

	test('what the user allowed once with the file tools; Agent Central: by chat; attaching it; Continue', async () => {
		const t = await setup();
		const once = t.ctx({ allowedFolders: ['/p', '/home/u/notes'] });
		assert.strictEqual((await t.call('write_file', { path: '/home/u/notes/n.md', content: 'N' }, once)).isError, false);
		assert.strictEqual((await t.call('read_file', { path: '/home/u/notes/n.md' })).isError, false);
		assert.strictEqual(await t.coding.checkAttachments('anyagent_create_ticket', { attachments: ['/home/u/notes/n.md'] }, t.ctx()), undefined);
		assert.strictEqual((await t.coding.checkAttachments('anyagent_create_ticket', { attachments: ['/tmp/foreign.txt'] }, t.ctx()))?.isError, true);
		const chat = (id: string) => t.ctx({ commandRunId: undefined, chatId: id });
		doing = async (_s, write) => { await write('/tmp/c.txt', 'c'); };
		await t.command('echo c > /tmp/c.txt', chat('one'));
		assert.strictEqual((await t.command('cat /tmp/c.txt', chat('one'))).ask, undefined);
		assert.strictEqual((await t.command('cat /tmp/c.txt', chat('two'))).ask?.kind, 'outside');
		// Continue in the same window
		const first = await t.coding.restorePoints('card', undefined, () => t.ctx({ commandRunId: 'r1' }));
		await t.command('echo c > /tmp/c.txt', t.ctx({ commandRunId: 'r1' }));
		await t.coding.endCommandRun('r1');
		await t.coding.restorePoints('other card', first.id, () => t.ctx({ commandRunId: 'r3' }));
		assert.strictEqual((await t.command('cat /tmp/c.txt', t.ctx({ commandRunId: 'r3' }))).ask?.kind, 'outside');
		await t.coding.restorePoints('card', first.id, () => t.ctx({ commandRunId: 'r2' }));
		assert.strictEqual((await t.command('cat /tmp/c.txt', t.ctx({ commandRunId: 'r2' }))).ask, undefined);
	});

	test('stopped at its time limit: a redirect does not hide the output', async () => {
		const t = await setup();
		doing = async (_s, write) => { await write('/tmp/long.txt', `${'x'.repeat(99)}\n`.repeat(200) + 'case 7 failed token=sk-verysecretvalue267abcdef\n'); return { timedOut: true, exitCode: 124 }; };
		const r = await t.command('npm test > /tmp/long.txt 2>&1');
		const shown = r.data.output_in_files['/tmp/long.txt'] as string;
		assert.ok(shown.startsWith('… [only its end] …') && /case 7 failed/.test(shown) && !/sk-very/.test(shown) && shown.length < 7000, shown);
		assert.match(r.data.advice, /^Its output went to the file in output_in_files\./);
	});

	test('AI-31: nobody is asked for a command in the background that is being stopped, and it does not start again', async function () {
		// (a command in the background is waited for a second and a half before the call ends)
		this.timeout(10_000);
		const t = await setup();
		const asked: (boolean | undefined)[] = [];
		let ran = 0;
		const limit: IAiRunLimit = {
			plus: () => limit, noting: () => limit, allow: () => { }, writeLimit: () => ({ rules: [] }), mayChange: async () => true, limitFor: async () => undefined, askFirst: async () => ({ approved: [] }),
			settle: async (_run, _result, _grants, last) => { asked.push(last); return last ? {} : { again: { folders: ['/other'], places: [], unlimited: false } }; },
			run: async (_run, start) => ({ result: await start(undefined), waitedMs: 0 })
		};
		doing = async () => {
			if (++ran === 2) {
				return { stdout: 'done' };
			}
			if (ran === 3) {
				await new Promise<void>(end => onCancel = end);
			}
			return { exitCode: 1, stderr: 'not permitted', blocked: [{ kind: 'write', path: '/other/x.txt', program: 'node' }] };
		};
		const look = async (args: Record<string, unknown>) => {
			const started = await t.call('run_command', { command: 'node look.js', background: true }, t.ctx({ limit }));
			return started.data.exit_code === undefined ? await t.call('run_command', { background_id: started.data.background_id, ...args }, t.ctx({ limit })) : started;
		};
		assert.strictEqual((await look({ wait_sec: 1 })).data.exit_code, 0, 'looked at: allowed, it runs again');
		const stopped = await look({ stop: true });
		assert.deepStrictEqual([asked, ran, stopped.data.exit_code], [[false, true], 3, 1]);
		assert.match(stopped.data.folder_limit, /^It wanted to change \/other\/x\.txt, and that is outside the folders this run may change\. The user was not asked, for it was to be stopped\.$/);
	});

	test('CI-285: a crash of a program that has its own sandbox is explained, also when only log files tell of it and the exit code is 0', async () => {
		const t = await setup();
		const limit: IAiRunLimit = {
			plus: () => limit, noting: () => limit, allow: () => { }, writeLimit: () => ({ rules: [] }), mayChange: async () => true, limitFor: async () => undefined, askFirst: async () => ({ approved: [] }), settle: async () => ({}),
			run: async (_run, start) => ({ result: await start(undefined), waitedMs: 0 })
		};
		const crash = `${'x'.repeat(99)}\n`.repeat(200) + '[1:ERROR] GPU process exited: exit_code=6\nsandbox initialization failed: Operation not permitted\nFailed to initialize sandbox.[1:FATAL] Goodbye.\nEXIT=133\n';
		const command = './app-a > /tmp/a.log 2>&1; ./app-b > /tmp/b.log 2>&1; ./app-c > /tmp/c.log 2>&1; ./app-d > /tmp/d.log 2>&1; echo ALLDONE';
		doing = async (_s, write) => { for (const n of ['a', 'b', 'c']) { await write(`/tmp/${n}.log`, 'fine\n'); } await write('/tmp/d.log', crash); return { stdout: 'ALLDONE\n' }; };
		const inFile = await t.command(command, t.ctx({ limit }));
		assert.match(inFile.data.folder_limit, /could not start a sandbox of its own[\s\S]*--no-sandbox[\s\S]*ANYAGENT_INSIDE_LIMIT=1/);
		assert.ok(!/AnyAgent Test|test\.sh|Reader/.test(inFile.data.folder_limit), 'nothing about one project');
		const background = await t.call('run_command', { command, background: true }, t.ctx({ limit }));
		const later = background.data.exit_code === undefined ? await t.call('run_command', { background_id: background.data.background_id, wait_sec: 1 }, t.ctx({ limit })) : background;
		assert.match(later.data.folder_limit, /--no-sandbox/);
		doing = async () => ({ stdout: 'sandbox initialization failed: Operation not permitted\n' });
		assert.match((await t.command('./app; echo EXIT=$?', t.ctx({ limit }))).data.folder_limit, /--no-sandbox/);
		// a text that only speaks of a sandbox, and a program without the limit
		doing = async () => ({ stdout: 'docs: sandbox_init is called first\n' });
		assert.strictEqual((await t.command('./app', t.ctx({ limit }))).data.folder_limit, undefined);
		doing = async () => ({ stdout: crash });
		assert.strictEqual((await t.command('./app')).data.folder_limit, undefined);
	});
});
