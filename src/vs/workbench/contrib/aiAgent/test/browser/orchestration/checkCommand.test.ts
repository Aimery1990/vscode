/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { isWindows } from '../../../../../../base/common/platform.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IGitExecResult, ILocalGitService, IRunningProgram, IShellExecRequest } from '../../../../../../platform/git/common/localGitService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { ISecretStorageService } from '../../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../../../services/path/common/pathService.js';
import { TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { IAnyAgentIdentityChange, IAnyAgentIdentityService } from '../../../../accountManagement/common/anyagentIdentity.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../../customModules/common/anyagentAccountData.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../../browser/agentPermissionsService.js';
import { AiRunLimit } from '../../../browser/aiRunLimit.js';
import { CodingToolsService, ICodingToolRun, ISilentCommand, IToldWhenSilent } from '../../../browser/codingToolsService.js';
import { forgetPrograms, programsHere } from '../../../browser/orchestration/cardJob.js';
import { checkRunner, mayRunCommands, withItsOwnFiles } from '../../../browser/orchestration/checkCommand.js';
import { ISilentCheck } from '../../../browser/orchestration/jobHost.js';
import { jobKnowledge } from '../../../browser/orchestration/jobKnowledge.js';
import { ICodingToolContext } from '../../../common/codingTools.js';
import { tellingWhereItFails } from '../../../common/failedCommand.js';
import { IPermissionRequest } from '../../../common/permissionRequest.js';

type Shell = (req: IShellExecRequest) => Partial<IGitExecResult> | Promise<Partial<IGitExecResult>>;

/** The command tool is the real one; only the shell and git behind it are played. */
suite('AI-07 the command of a test case', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => {
		resetCurrentAnyAgentAccountForTests();
		forgetPrograms();
	});

	async function setup(shell: Shell = () => ({})) {
		setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa');
		const files = store.add(new FileService(new NullLogService()));
		// the programs write without the window: it knows nothing of it
		const disk = store.add(new FileService(new NullLogService()));
		const provider = store.add(new InMemoryFileSystemProvider());
		[files, disk].forEach(f => store.add(f.registerProvider(Schemas.file, provider)));
		const write = (path: string, text: string, on = files) => on.writeFile(URI.file(path), VSBuffer.fromString(text));
		await write('/p/src/a.ts', 'export const a = 1;\n');
		await write('/other/o.txt', 'OTHER\n');
		await write('/home/u/x.txt', 'x');
		const ran: IShellExecRequest[] = [];
		const programs: IRunningProgram[] = [];
		const git = { answer: undefined as ((args: readonly string[]) => string) | undefined };
		const played = { shell };
		const inst = store.add(new TestInstantiationService());
		inst.stub(IFileService, files);
		inst.stub(ILogService, new NullLogService());
		inst.stub(IStorageService, store.add(new TestStorageService()));
		inst.stub(ISecretStorageService, new TestSecretStorageService());
		inst.stub(IConfigurationService, new TestConfigurationService());
		inst.stub(IPathService, { userHome: (o?: { preferLocal: boolean }) => o?.preferLocal ? URI.file('/home/u') : Promise.resolve(URI.file('/home/u')) } as unknown as IPathService);
		inst.stub(IAnyAgentIdentityService, { identityState: 'signedIn', identity: undefined, onDidChangeIdentity: store.add(new Emitter<IAnyAgentIdentityChange>()).event } as unknown as IAnyAgentIdentityService);
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		inst.stub(ILocalGitService, {
			execShell: async (_id: string, req: IShellExecRequest): Promise<IGitExecResult> => {
				ran.push(req);
				return { exitCode: 0, stdout: '', stderr: '', durationMs: 5, timedOut: false, ...await played.shell(req) };
			},
			exec: async (_id: string, args: readonly string[]): Promise<IGitExecResult> => ({ exitCode: git.answer ? 0 : 128, stdout: git.answer?.(args) ?? '', stderr: '', durationMs: 1, timedOut: false }),
			createCommandOutputFolder: async () => { await files.createFolder(URI.file('/tmp/anyagent-output-1')); return '/tmp/anyagent-output-1'; },
			cancel: async () => { },
			commandOutput: async () => undefined,
			runningPrograms: async () => programs
		} as unknown as ILocalGitService);
		const permissions = store.add(inst.createInstance(AgentPermissionsService));
		inst.stub(IAgentPermissionsService, permissions);
		const coding = inst.createInstance(CodingToolsService);
		/** Requests of the limit: none may ever come. */
		const asked: IPermissionRequest[] = [];
		const limit = new AiRunLimit({
			asker: 'card', key: 'k', who: 'this AI Agent', folders: () => ({ allowed: ['/p'] }), memory: { always: [], denied: [] },
			ask: async r => { asked.push(r); return { answer: 'once' }; }
		}, {
			home: '/home/u', ignoreCase: true, enforced: true, never: ['/home/u/.anyagent'], realpath: async p => p, suggestFolder: async f => f, protectedHit: async () => undefined, confirm: async () => true
		});
		/** A card with "Run commands" ticked: consent for every command. */
		const card = (o: Partial<ICodingToolContext> = {}): ICodingToolContext => ({ allowedFolders: ['/p'], permissions: ['files.read', 'commands.run'], commandsConsent: true, commandRunId: 'run1', limit, who: 'this AI Agent', whereToAdd: 'the card', ...o });
		const check = (command: string, o: Partial<ICodingToolContext> = {}, seconds = 60) => checkRunner({ run: coding.run.bind(coding), context: () => card(o) })(command, seconds, CancellationToken.None);
		return { files, disk, write, ran, programs, git, played, permissions, coding, asked, card, check };
	}

	const passed = { exitCode: 0, output: 'ok', changed: [], ms: 5 };
	const fake = (r: Partial<ICodingToolRun> & { readonly data?: object }): ICodingToolRun => ({ text: JSON.stringify(r.data ?? {}), isError: false, command: { command: 'x', cwd: '/p', exitCode: 0, status: 'succeeded' }, ...r });

	test('it runs in the first folder of the run, with the time it was given; exit code 0', async () => {
		const { check, ran } = await setup(() => ({ stdout: 'ok\n' }));
		assert.deepStrictEqual(await check('node test.js', { allowedFolders: ['/p', '/other'] }, 45), passed);
		assert.deepStrictEqual(ran.map(r => [r.script, r.cwd, r.timeoutMs]), [['node test.js', '/p', 45_000]]);
	});

	test('an error of its own is a failed test, with the end of what it printed', async () => {
		const { check, played } = await setup(() => ({ exitCode: 1, stdout: 'running\n', stderr: 'AssertionError: 3 !== 4\n    at test.js:7' }));
		const r = await check('node test.js');
		assert.deepStrictEqual([r.exitCode, r.notRun, r.timedOut], [1, undefined, undefined]);
		assert.strictEqual(r.output, '--- stderr ---\nAssertionError: 3 !== 4\n    at test.js:7\n--- stdout ---\nrunning');
		// a long one: both ends are in the last 1,500 characters, and the file with all of it is named
		played.shell = () => ({ exitCode: 1, stdout: `START${'x'.repeat(9000)}\n2 failed, 40 passed`, stderr: `${'warning '.repeat(300)}\nnpm error code 1` });
		const long = await check('npm test');
		assert.ok(long.output.length < 7000, String(long.output.length));
		assert.ok(!long.output.includes('START'));
		assert.match(long.output.slice(-1500), /2 failed, 40 passed\n--- stderr ---\n\[\.\.\.\] [^]*npm error code 1\n\(All of the output: \/tmp\/anyagent-output-1\/\d+\.log\)$/);
	});

	test('the time was not enough: timed out, with what it printed until then', async () => {
		const { check } = await setup(() => ({ exitCode: 124, timedOut: true, durationMs: 60_000, stdout: 'test 1 ok' }));
		const r = await check('npm test');
		assert.deepStrictEqual([r.timedOut, r.notRun, r.output, r.ms], [true, undefined, 'test 1 ok', 60_000]);
	});

	test('AnyAgent knows that such a command takes longer: it gets the time it needs', async () => {
		const { check, coding, card, ran, played } = await setup(() => ({ durationMs: 100_000, stdout: 'ok' }));
		await coding.run('anyagent_run_command', { command: 'npm test', timeout_sec: 300 }, card(), CancellationToken.None);
		assert.deepStrictEqual((await check('npm test')).notRun, undefined);
		assert.deepStrictEqual(ran.map(r => r.timeoutMs), [300_000, 180_000]);
		// a tool that never lets it run: asked three times, not for ever
		let tries = 0;
		const never = await checkRunner({ context: () => card(), run: async () => { tries++; return { isError: true, text: JSON.stringify({ error: 'Not started: the time limit is too short. Call it again with timeout_sec 99.' }) }; } })('npm test', 60, CancellationToken.None);
		assert.deepStrictEqual([tries, never.notRun], [3, 'The time limit is too short. Call it again with timeout_sec 99.']);
		// it takes longer than any command may: it is run all the same, and stopped at the limit
		played.shell = () => ({ durationMs: 1_790_000, timedOut: true, exitCode: 124 });
		await coding.run('anyagent_run_command', { command: 'npm run all', timeout_sec: 1800 }, card(), CancellationToken.None);
		assert.strictEqual((await check('npm run all')).timedOut, true);
		assert.strictEqual(ran.at(-1)!.timeoutMs, 1_800_000);
	});

	test('AI-43: a test that hangs gets more time by itself, but not more each time; what is told is the time it really had', async () => {
		const { coding, card, ran, played } = await setup();
		played.shell = req => ({ durationMs: req.timeoutMs, timedOut: true, exitCode: 124 });
		const check = checkRunner({ run: coding.run.bind(coding), context: () => card() });
		const got: (number | undefined)[] = [];
		for (const sec of [120, 300, 120, 120]) {
			got.push((await check('npm test', sec, CancellationToken.None)).stoppedAfter);
		}
		assert.deepStrictEqual([got, ran.map(r => r.timeoutMs! / 1000)], [[120, 300, 300, 120], [120, 300, 300, 120]]);
	});

	test('a test runs in bash, and news for the agent waits for a call of the agent', async () => {
		const built = new DeferredPromise<Partial<IGitExecResult>>();
		const { check, coding, card, ran, files } = await setup(req => req.script.includes('npm run build') ? built.p : { stdout: 'ok' });
		await files.writeFile(URI.file('/p/b.md'), VSBuffer.fromString('B'));
		const run = async (args: Record<string, unknown>) => JSON.parse((await coding.run('anyagent_run_command', args, card(), CancellationToken.None)).text);
		const started = await run({ command: 'npm run build', background: true });
		assert.deepStrictEqual([typeof started.background_id, started.background_ended], ['string', undefined]);
		await built.complete({ stdout: 'built' });
		await timeout(0);
		assert.strictEqual((await check('test -f a.ts')).output, 'ok');
		await jobKnowledge({ request: 'Read b.md', files: { run: coding.run.bind(coding), context: () => card() } }).gather(CancellationToken.None);
		assert.deepStrictEqual([ran.length, ran[1].shell], [2, 'bash']);
		const next = await run({ command: 'git status' });
		assert.ok(next.background_ended?.startsWith(started.background_id), 'the agent is told with its next call');
	});

	test('the files it changed: those that are the work, not what tools keep for themselves', async () => {
		const { check, files, disk, write, git, ran } = await setup(async () => {
			await write('/p/src/a.ts', 'export const a = 2;\n', disk);
			await write('/p/seen.txt', 'new', disk);
			for (const f of ['tests/__pycache__/a.cpython-312.pyc', '.pytest_cache/v/x', 'coverage/index.html', 'coverage/sorter.js', '.coverage', 'out.tsbuildinfo', 'coverage/plan.ts']) {
				await write(`/p/${f}`, 'x', disk);
			}
			return { stdout: 'ok' };
		});
		// without git only what is watched can be seen
		assert.deepStrictEqual((await check('npm test', { watchedFiles: ['/p/seen.txt'] })).changed, ['/p/seen.txt']);
		await files.del(URI.file('/p/seen.txt'));
		await write('/p/src/a.ts', 'export const a = 1;\n');
		await write('/p/.git/HEAD', 'ref: refs/heads/main\n');
		const h = '1'.repeat(40);
		git.answer = args => {
			const first = ran.length < 2;
			const now = ['src/a.ts', 'seen.txt', 'tests/__pycache__/a.cpython-312.pyc', '.pytest_cache/v/x', 'coverage/index.html', 'coverage/sorter.js', '.coverage', 'out.tsbuildinfo', 'coverage/plan.ts'];
			return args.includes('status') ? [`# branch.oid ${h}`, ...(first ? [] : now.map(f => f === 'src/a.ts' ? `1 .M N... 100644 100644 100644 ${h} ${h} ${f}` : `? ${f}`)), ''].join('\0') : args[0] === 'show' ? 'export const a = 1;\n' : '';
		};
		for (const f of ['tests', '.pytest_cache', 'coverage', '.coverage', 'out.tsbuildinfo']) {
			await files.del(URI.file(`/p/${f}`), { recursive: true });
		}
		assert.deepStrictEqual((await check('npm test')).changed.slice().sort(), ['/p/coverage/plan.ts', '/p/seen.txt', '/p/src/a.ts']);
	});

	test('AI-49: a file that git ignores and that is gone after it is no change of the work: it is told by itself', async () => {
		let isGone = false;
		const { check, files, disk, write, git } = await setup(async () => {
			isGone = true;
			for (const f of ['old.db', 'local', 'tmp/run', 'x.pyc']) {
				await disk.del(URI.file(`/p/${f}`), { recursive: true });
			}
			return { stdout: 'ok' };
		});
		await write('/p/.git/HEAD', 'ref: refs/heads/main\n');
		for (const f of ['old.db', 'local/notes.txt', 'tmp/run', 'x.pyc', 'kept.db']) {
			await write(`/p/${f}`, 'x');
		}
		const h = '1'.repeat(40);
		git.answer = args => args.includes('status') ? `# branch.oid ${h}\0` : args.includes('--ignored') ? [...(isGone ? [] : ['old.db', 'local/', 'tmp/run', 'x.pyc']), 'kept.db', ''].join('\0') : '';
		const r = await check('npm test');
		assert.deepStrictEqual([r.exitCode, r.changed, r.own, r.built, r.gone], [0, [], undefined, undefined, ['/p/old.db', '/p/local']]);
		assert.ok(await files.exists(URI.file('/p/kept.db')));
	});

	test('AI-34: a log it was told to write and temporary files are its own; what else it writes is a change of the work', async () => {
		const { check, write, disk, files } = await setup(async () => {
			for (const f of ['/tmp/run.log', '/tmp/seen.json', '/p/check.log', '/p/server.log', '/p/report.json', '/p/tests/a.test.ts']) {
				await write(f, 'new', disk);
			}
			return { stdout: 'ok' };
		});
		const seen = ['/tmp/seen.json', '/p/server.log', '/p/tests/a.test.ts'];
		const command = 'node t.js > /tmp/run.log && node t.js > check.log && node t.js > report.json';
		const r = await check(command, { watchedFiles: seen, allowedFolders: ['/p', '/tmp'] });
		assert.deepStrictEqual([r.changed.slice().sort(), r.own?.slice().sort(), r.built, r.build], [['/p/report.json', '/p/server.log', '/p/tests/a.test.ts'], ['/p/check.log', '/tmp/run.log', '/tmp/seen.json'], undefined, undefined]);
		// a project in the temporary folder: its files are the work
		await files.createFolder(URI.file('/tmp/shop'));
		const shop = await check('node t.js', { allowedFolders: ['/tmp/shop'], watchedFiles: ['/tmp/shop/a.ts'] });
		assert.deepStrictEqual([shop.changed, shop.own], [[], undefined]);
	});

	test('AI-34: what the build in it made and git ignores is no change of the work; what git knows, and what lies elsewhere, is', async () => {
		const { check, played, write, disk, ran, files } = await setup();
		const made = ['/p/out/a.js', '/p/out/data.json', '/p/dist/kept.js', '/p/src/b.js', '/p/.env.build', '/other/out/x.js'];
		const git = { answer: { exitCode: 0, stdout: '/p/out/a.js\n/p/out/data.json\n' } as Partial<IGitExecResult>, failed: false };
		played.shell = async req => {
			if (req.script.includes('check-ignore')) {
				return git.answer;
			}
			await Promise.all(made.map(f => write(f, `built ${ran.length}`, disk)));
			return git.failed ? { exitCode: 1, stderr: 'It failed at: npm run build' } : { stdout: 'built' };
		};
		const all = async (command: string) => {
			for (const f of made) {
				await write(f, 'old');
			}
			ran.length = 0;
			const r = await check(command, { watchedFiles: made, allowedFolders: ['/p', '/other/src'] });
			return [r.built, r.build, ran.filter(x => x.script.includes('check-ignore')).map(x => [x.cwd, x.script.split(' -- ')[1]].join(' '))];
		};
		// (each folder of build output is asked for where it lies; a file beside the code only when the command builds)
		assert.deepStrictEqual(await all('npm run build && node out/a.js'), [['/p/out/a.js', '/p/out/data.json'], 'done', ['/p /p/out/a.js /p/out/data.json /p/dist/kept.js', '/p/src /p/src/b.js']]);
		assert.deepStrictEqual((await all('npm test'))[0], ['/p/out/a.js', '/p/out/data.json'], 'the test command of a project may build first');
		git.failed = true;
		assert.deepStrictEqual((await all('npm run build && node out/a.js')).slice(0, 2), [['/p/out/a.js', '/p/out/data.json'], 'half']);
		git.failed = false;
		// no repository: only a folder of build output, and only when the command builds
		git.answer = { exitCode: 128, stderr: 'fatal: not a git repository (or any of the parent directories): .git' };
		assert.deepStrictEqual([(await all('npm run build'))[0], (await all('npm test'))[0]], [['/p/out/a.js', '/p/out/data.json', '/p/dist/kept.js'], undefined]);
		// git gives no answer: nothing is taken for the output of a build
		git.answer = { exitCode: 128, stderr: 'fatal: Pathspec is in submodule' };
		assert.deepStrictEqual((await all('npm run build'))[0], undefined);
		await files.del(URI.file('/p/out'), { recursive: true });
	});

	test('AI-34: a repository inside the project is asked itself: the outer one only says that it does not list the file', async () => {
		const { check, played, write, disk, ran } = await setup();
		const files = ['/p/libs/in/tmp/kept[1].json', '/p/libs/in/tmp/repo/new.json', '/p/tmp/new.json', '/p/libs/in/logs/run.log'];
		const knows: Record<string, string> = { '/p': '', '/p/libs/in': 'tmp/kept[1].json\n', '/p/libs/in/logs': 'run.log\n' };
		played.shell = async req => {
			if (req.script.includes('ls-files')) {
				return { exitCode: 0, stdout: knows[req.cwd ?? ''] ?? '' };
			}
			await Promise.all(files.map(f => write(f, 'new', disk)));
			return { stdout: 'ok' };
		};
		const r = await check('node t.js > libs/in/logs/run.log', { watchedFiles: files, allowedFolders: ['/p'] });
		assert.deepStrictEqual([r.changed.slice().sort(), r.own?.slice().sort()], [['/p/libs/in/logs/run.log', '/p/libs/in/tmp/kept[1].json'], ['/p/libs/in/tmp/repo/new.json', '/p/tmp/new.json']]);
		assert.deepStrictEqual(ran.filter(x => x.script.includes('ls-files')).map(x => x.cwd).sort(), ['/p', '/p/libs/in', '/p/libs/in/logs']);
	});

	test('AI-34: what git knows is part of the project, also in a folder called "tmp" and with the name of a log', async () => {
		const { check, played, write, disk, ran } = await setup();
		const files = ['/p/tmp/kept.json', '/p/tmp/new.json', '/p/check.log', '/tmp/run.log'];
		let git: Partial<IGitExecResult> = { exitCode: 0, stdout: 'tmp/kept.json\n' };
		played.shell = async req => {
			if (req.script.includes('ls-files')) {
				return git;
			}
			await Promise.all(files.map(f => write(f, 'new', disk)));
			return { stdout: 'ok' };
		};
		const all = async () => {
			for (const f of files) {
				await write(f, 'old');
			}
			ran.length = 0;
			const r = await check('node t.js > /tmp/run.log && node t.js > check.log', { watchedFiles: files, allowedFolders: ['/p', '/tmp'] });
			return [r.changed, r.own?.slice().sort()];
		};
		assert.deepStrictEqual(await all(), [['/p/tmp/kept.json'], ['/p/check.log', '/p/tmp/new.json', '/tmp/run.log']]);
		assert.deepStrictEqual(ran.filter(x => x.script.includes('ls-files')).map(x => x.cwd), ['/p'], 'nobody asks about the temporary folder itself');
		assert.ok(ran.some(x => x.script.startsWith('git --literal-pathspecs ')), 'a name with [ ] or * is that name, not a pattern');
		git = { exitCode: 0, stdout: 'check.log\n' };
		assert.deepStrictEqual((await all())[0], ['/p/check.log']);
		git = { exitCode: 128, stderr: 'fatal: not a git repository (or any of the parent directories): .git' };
		assert.deepStrictEqual((await all())[0], []);
		git = { exitCode: 128, stderr: 'fatal: something else' };
		assert.deepStrictEqual([(await all())[0]?.length, (await all())[1]], [3, ['/tmp/run.log']], 'git gives no answer: a change of the work');
	});

	test('AI-34: stopped in the middle of a build', async () => {
		const { check } = await setup(() => ({ exitCode: 124, timedOut: true }));
		assert.deepStrictEqual([(await check('npm run build && node t.js')).build, (await check('node t.js')).build], ['half', undefined]);
	});

	test('AI-34: a log that the test names is its own, also when a command in the background ran beside it', () => {
		const file = (path: string) => ({ path, after: 'x' });
		const r = withItsOwnFiles({ ...fake({}), beside: ['bg1'], command: { command: 'node t.js > /tmp/run.log', cwd: '/p', exitCode: 0, status: 'succeeded' }, commandFiles: ['/tmp/run.log', '/tmp/server.log', '/p/a.ts'].map(file) }, { sure: () => [] }, ['/p']);
		assert.deepStrictEqual([r.commandFiles?.map(f => f.path), r.besideFiles], [['/tmp/run.log'], ['/tmp/server.log', '/p/a.ts']]);
	});

	test('a commit counts as a change', async () => {
		const { card } = await setup();
		const r = await checkRunner({
			context: () => card(),
			run: async () => fake({ data: { stdout: 'ok', duration_ms: 5 }, commandFiles: [{ path: '/p/mine.ts', before: 'x' }], commits: [{ id: '1a2b3c4', title: 'x' }] })
		})('npm test', 60, CancellationToken.None);
		assert.deepStrictEqual(r.changed, ['/p/mine.ts', '/p/.git']);
	});

	test('what would have to ask is not run, and says why; nobody is asked', async () => {
		const { check, permissions, ran, asked, write } = await setup();
		await write('/p/private/plan.txt', 'SECRET');
		await permissions.addEntry('/p/private');
		const why = async (command: string, o: Partial<ICodingToolContext> = {}) => {
			const r = await check(command, o);
			assert.deepStrictEqual([r.exitCode, r.output, r.changed], [-1, '', []], command);
			return r.notRun;
		};
		assert.strictEqual(await why('npm test', { permissions: ['files.read'], commandsConsent: false }), 'This run may not do it: "Run commands" is not allowed.');
		assert.strictEqual(await why('grep x src/a.ts', { permissions: [], commandsConsent: false }), 'This run may not do it: "Read files" is not allowed.');
		// high risk: also on a card where every command is allowed
		assert.strictEqual(await why('node t.js; rm -rf out'), 'A test may not do this: it deletes folders with everything in them (rm -r).');
		assert.strictEqual(await why('git push'), 'A test may not do this: it sends commits to another computer (git push).');
		assert.strictEqual(await why('curl -X POST http://localhost:3000/a -d x'), 'A test may not do this: it sends data to a web server (curl).');
		// outside its folders
		assert.strictEqual(await why('cat /other/o.txt'), 'It uses /other, which is not in the folders of this run.');
		assert.strictEqual(await why('node a.js > /other/x.txt'), 'It wants to change /other/x.txt, outside the folders this run may change.');
		assert.strictEqual(await why('node a.js > /other/x.txt', { commandsConsent: false }), 'It would need the user\'s OK: it changes things outside this project.');
		assert.match((await why('node a.js', { allowedFolders: ['/gone'] }))!, /does not exist/);
		assert.ok(await why('node a.js', { allowedFolders: [] }));
		// a protected location is not named as one, a file with secrets is
		assert.strictEqual(await why('cat private/plan.txt'), 'It uses /p/private, which is not in the folders of this run.');
		assert.ok(!/protect/i.test((await why('tar cf x.tar private'))!));
		assert.match((await why('cat /home/u/Library/Keychains/login.keychain-db'))!, /secrets/);
		assert.strictEqual(await why('   '), 'No command was given.');
		assert.deepStrictEqual([ran.length, asked.length], [0, 0]);
	});

	test('the system stops a write outside: it is not the fault of the work', async () => {
		const outside = [{ kind: 'write' as const, path: '/home/u/x.txt', program: 'node' }];
		const { check, ran, asked, played } = await setup(() => ({ exitCode: 1, stderr: 'Error: EPERM: operation not permitted, open \'/home/u/x.txt\'', blocked: outside }));
		const r = await check('node test.js');
		assert.strictEqual(r.notRun, 'AnyAgent stopped it: it wanted to change /home/u/x.txt, outside the folders this run may change.');
		assert.match(r.output, /EPERM/);
		assert.deepStrictEqual(ran[0].limit?.rules, [{ path: '/p', write: true }], 'it ran inside the limit of the run');
		// stopped, but it failed with other words: a failed test, and the output says what was stopped
		played.shell = () => ({ exitCode: 1, stderr: 'AssertionError: 1 !== 2', blocked: outside });
		const own = await check('node test.js');
		assert.deepStrictEqual([own.exitCode, own.notRun], [1, undefined]);
		assert.match(own.output, /AssertionError: 1 !== 2\nAnyAgent stopped it: it wanted to change \/home\/u\/x\.txt/);
		// it passed without it
		played.shell = () => ({ stdout: 'ok', blocked: outside });
		assert.deepStrictEqual(await check('node test.js'), passed);
		// the words of the system without a report which file it was
		played.shell = () => ({ exitCode: 1, stderr: 'PermissionError: [Errno 1] Operation not permitted' });
		assert.match((await check('python3 t.py')).notRun!, /can come from AnyAgent/);
		// a browser that wants a sandbox of its own
		played.shell = () => ({ exitCode: 1, stderr: 'sandbox initialization failed: Operation not permitted' });
		assert.match((await check('npx playwright test')).notRun!, /--no-sandbox/);
		played.shell = () => ({ exitCode: -1, limitFailed: 'sandbox-exec: bad profile' });
		assert.strictEqual((await check('node test.js')).notRun, 'AnyAgent could not hold it to the folders of this run. Original error: sandbox-exec: bad profile');
		assert.strictEqual(asked.length, 0);
		assert.strictEqual(ran.length, 6, 'each ran once');
	});

	test('the look at which programs there are asks nobody either, also where the limit cannot be put on', async () => {
		const { coding, card, asked, ran, played } = await setup(() => ({ stdout: 'v24.1.0\nPython 3.14.0\ngit version 2.50.1\n', stderr: 'bash: line 1: jq: command not found' }));
		const programs = () => { forgetPrograms(); return programsHere({ run: coding.run.bind(coding), context: () => card() }); };
		assert.strictEqual(await programs(), 'node 24.1.0, python3 3.14.0, git 2.50.1');
		played.shell = () => ({ exitCode: -1, limitFailed: 'sandbox-exec: sandbox_apply: Operation not permitted' });
		assert.deepStrictEqual([await programs(), asked, ran.length], [undefined, [], 2]);
	});

	test('a program that is not there: not run; one that the project itself calls, or a file: a failed test', async () => {
		const { check, played } = await setup();
		const of = async (command: string, exitCode: number, stderr: string) => {
			played.shell = () => ({ exitCode, stderr });
			return (await check(command)).notRun;
		};
		for (const [command, code, said] of [
			['pytest -q', 127, 'zsh:1: command not found: pytest'],
			['cd src && pytest -q', 127, 'bash: line 1: pytest: command not found'],
			['pytest -q', 127, '/bin/sh: 1: pytest: not found'],
			['PYTHONPATH=. pytest -q', 127, 'zsh:1: command not found: pytest'],
			['D=$(mktemp -d); cp a.py $D && (cd $D; pytest)', 127, 'zsh:1: command not found: pytest'],
			['bash -c "pytest -q"', 127, 'bash: line 1: pytest: command not found'],
			['env X=1 pytest', 127, 'env: pytest: No such file or directory'],
			['timeout 20 pytest -q', 127, 'timeout: failed to run command \u2018pytest\u2019: No such file or directory'],
			['pytest | grep passed', 1, 'zsh:1: command not found: pytest'],
			['pytest', 1, '\'pytest\' is not recognized as an internal or external command,\noperable program or batch file.'],
		] as const) {
			assert.strictEqual(await of(command, code, said), 'The program "pytest" was not found on this computer.', command);
		}
		assert.strictEqual(await of('timeout 20 pytest', 127, 'zsh:1: command not found: timeout'), 'The program "timeout" was not found on this computer.');
		assert.strictEqual(await of('python3 -m pytest -q', 1, '/usr/bin/python3: No module named pytest'), 'The Python program "pytest" was not found on this computer.');
		// the work can be what is missing
		assert.strictEqual(await of('npm test', 127, 'sh: vitest: command not found'), undefined);
		assert.strictEqual(await of('npm run vitest', 127, 'sh: vitest: command not found'), undefined);
		assert.strictEqual(await of('./run.sh', 127, 'env: node: No such file or directory'), undefined);
		assert.strictEqual(await of('./bin/tool --help', 127, 'zsh:1: no such file or directory: ./bin/tool'), undefined);
		assert.strictEqual(await of('./bin/tool --help', 126, 'zsh:1: permission denied: ./bin/tool'), undefined);
		assert.strictEqual(await of('python3 -m app.cli', 1, 'python3: No module named app.cli'), undefined);
		assert.strictEqual(await of('python3 t.py', 1, 'ModuleNotFoundError: No module named \'pytest\''), undefined);
		// (its words alone do not make it so)
		played.shell = () => ({ stdout: 'zsh: command not found: pytest' });
		assert.strictEqual((await check('pytest; true')).notRun, undefined);
	});

	test('stopped or not started: not run', async () => {
		const { check, played } = await setup(() => ({ exitCode: 143, cancelled: true, stdout: 'half' }));
		assert.deepStrictEqual([(await check('npm test')).notRun, (await check('npm test')).output], ['It was stopped by the user (Stop).', 'half']);
		played.shell = () => ({ exitCode: 137, stoppedFor: { why: 'memory', usedBytes: 9e9, computerBytes: 16e9, availableBytes: 1e8, programs: [] } });
		assert.match((await check('npm test')).notRun!, /^It was stopped by AnyAgent: this computer's memory was nearly used up\.$/);
		played.shell = () => ({ exitCode: -1, error: 'spawn zsh EAGAIN' });
		assert.strictEqual((await check('npm test')).notRun, 'It could not be started. Original error: spawn zsh EAGAIN');
		played.shell = () => { throw new Error('the shared process is gone'); };
		assert.match((await check('npm test')).notRun!, /the shared process is gone/);
	});

	test('a server the test left running is closed: it would answer the next test with the old code', async () => {
		const startedAt = Date.now();
		const { check, ran, programs, played } = await setup();
		played.shell = req => req.script.startsWith('kill') ? {} : { stdout: 'ok', stillRunning: [{ pid: 4711, name: 'node', command: 'node server.js', startedAt }, { pid: 4712, name: 'node', command: 'node other.js', startedAt }] };
		programs.push(...[4711, 4712].map(pid => ({ pid, ppid: 1, pgid: pid, start: 's', name: 'node', command: 'node server.js', of: 'run' as const })));
		assert.deepStrictEqual(await check('node server.js & sleep 1; curl -s localhost:3000'), { ...passed, leftRunning: true });
		assert.deepStrictEqual(ran.map(r => r.script), ['node server.js & sleep 1; curl -s localhost:3000', 'kill 4711 4712; sleep 1'].map(tellingWhereItFails));
	});

	(isWindows ? test.skip : test)('the shell of a test says where it failed; the command of an agent runs as it is written', async () => {
		const { check, coding, card, ran } = await setup(() => ({ exitCode: 1, stderr: 'It failed at: [ "$a" = 3 ]\n  with its values: [ "  3" = 3 ]\n' }));
		const command = 'a=$(wc -l < x.txt); [ "$a" = 3 ]';
		assert.strictEqual((await check(command)).output, 'It failed at: [ "$a" = 3 ]\n  with its values: [ "  3" = 3 ]');
		await coding.run('anyagent_run_command', { command }, card(), CancellationToken.None);
		assert.deepStrictEqual(ran.map(r => r.script), [tellingWhereItFails(command), command]);
		assert.ok(ran[0].script.endsWith(`\n${command}`));
	});

	test('it has the rights of the run and nothing that was allowed for one call', async () => {
		const { card } = await setup();
		const seen: ICodingToolContext[] = [];
		const context = card({ changeOnce: ['/other'], approvedCommands: ['npm test'], approvedProtected: ['e1'], protectedWaitMs: 10_000, watchedFiles: ['/p/a'], keepEnvNames: ['A'] });
		const runner = checkRunner({ context: () => context, run: async (_tool, _args, ctx) => { seen.push(ctx); return fake({}); } });
		await runner('npm test', 60, CancellationToken.None);
		const ctx = seen[0];
		assert.deepStrictEqual([ctx.changeOnce, ctx.approvedCommands, ctx.approvedProtected, ctx.protectedWaitMs], [undefined, undefined, undefined, 0]);
		assert.deepStrictEqual([ctx.allowedFolders, ctx.permissions, ctx.commandRunId, ctx.watchedFiles, ctx.keepEnvNames], [context.allowedFolders, context.permissions, 'run1', ['/p/a'], ['A']]);
		// the limit gives nothing away, whatever is asked of it
		const limit = ctx.limit!.plus(['/other']).noting([]);
		limit.allow(['/other']);
		assert.strictEqual(await limit.mayChange('/other/x'), false);
		assert.deepStrictEqual(limit.writeLimit().rules, [{ path: '/p', write: true }]);
		assert.deepStrictEqual(await limit.settle({ action: 'x', text: 'x' }, { exitCode: 1, stdout: '', stderr: '', blocked: [{ kind: 'write', path: '/other/x', program: 'node' }] }, { folders: [], places: [], unlimited: false }), {});
	});

	test('a tool that throws, or a result nobody can read', async () => {
		const { card } = await setup();
		const of = (run: () => Promise<ICodingToolRun>) => checkRunner({ context: () => card(), run })('npm test', 60, CancellationToken.None);
		assert.strictEqual((await of(async () => { throw new Error('gone'); })).notRun, 'It could not be run. Original error: gone');
		assert.strictEqual((await of(async () => ({ text: '', isError: true }))).notRun, 'The command tool gave no reason.');
		assert.strictEqual((await of(async () => ({ text: 'no json', isError: true }))).notRun, 'No json');
		assert.strictEqual((await of(async () => ({ text: '{"success":true}', isError: false }))).notRun, '{"success":true}');
		const odd = await of(async () => ({ ...fake({}), text: '[1' }));
		assert.deepStrictEqual([odd.exitCode, odd.output, odd.changed, odd.notRun], [0, '', [], undefined]);
		const failed = await of(async () => ({ ...fake({ command: { command: 'x', cwd: '/p', exitCode: 2, status: 'failed with exit code 2' } }), text: JSON.stringify({ stdout: 5, stderr: null, duration_ms: 'x' }) }));
		assert.deepStrictEqual([failed.exitCode, failed.output, failed.notRun], [2, '', undefined]);
	});

	test('AI-107: who waits for it is told in plain text what it printed so far; stopped by that word is as stopped at the time limit, but not remembered as one', async () => {
		const told: ISilentCheck[] = [];
		const SO: ISilentCommand = { ms: 130_000, nextMs: 240_000, why: 'Nothing new for 2 min.', stdout: 'one\n', stderr: 'two\n', files: { '/tmp/out.txt': 'three\n' } };
		let says = false;
		const check = checkRunner({
			context: () => ({ allowedFolders: ['/p'], permissions: ['commands.run'], who: 'w', whereToAdd: 'x' }),
			run: async (_tool, args, ctx) => {
				const goesOn = await (ctx as Partial<IToldWhenSilent>).whenSilent?.(SO) ?? true;
				const status = goesOn ? 'succeeded' : 'stopped by the user (Stop)';
				return { isError: false, text: JSON.stringify({ stdout: 'one\n', duration_ms: 131_400, timeout: args.timeout_sec }), command: { command: 'node x.js', cwd: '/p', exitCode: goesOn ? 0 : 143, status } };
			}
		});
		const stopped = await check('node x.js', 900, CancellationToken.None, async so => { told.push(so); return says; });
		assert.deepStrictEqual(told, [{ ms: 130_000, limitSec: 900, nextMs: 240_000, why: 'Nothing new for 2 min.', output: '--- stdout ---\none\n--- stderr ---\ntwo\n--- in /tmp/out.txt ---\nthree' }]);
		assert.deepStrictEqual([stopped.timedOut, stopped.isStopped, stopped.stoppedAfter, stopped.output, stopped.notRun], [true, true, 131, 'one', undefined]);
		says = true;
		const ended = await check('node x.js', 900, CancellationToken.None, async () => says);
		assert.deepStrictEqual([ended.timedOut, ended.isStopped, ended.exitCode], [undefined, undefined, 0]);
		assert.deepStrictEqual((await check('node x.js', 900, CancellationToken.None)).exitCode, 0);
	});

	test('whether the run may run commands at all', async () => {
		const { permissions } = await setup();
		const ctx = (o: Partial<ICodingToolContext>): ICodingToolContext => ({ allowedFolders: ['/p'], permissions: ['files.read'], who: 'x', whereToAdd: 'x', ...o });
		assert.strictEqual(mayRunCommands(ctx({}), permissions), false);
		assert.strictEqual(mayRunCommands(ctx({ permissions: ['commands.run'] }), permissions), true);
		await permissions.addProjectGrant('/p', 'change');
		assert.strictEqual(mayRunCommands(ctx({}), permissions), true, 'always allowed in the project');
		assert.strictEqual(mayRunCommands(ctx({ allowedFolders: ['/other'] }), permissions), false);
		assert.strictEqual(mayRunCommands(ctx({ allowedFolders: [] }), permissions), false);
	});
});
