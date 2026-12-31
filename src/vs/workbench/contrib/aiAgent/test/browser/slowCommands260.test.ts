/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { ICommandOutputSoFar, IGitExecResult, ILocalGitService, IProgramUse, IRunningProgram, IShellExecRequest } from '../../../../../platform/git/common/localGitService.js';
import { IWriteLimit } from '../../../../../platform/git/common/writeLimit.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IAnyAgentIdentityChange, IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { IAiRunLimit, ILimitedRun } from '../../common/aiRunLimit.js';
import { backgroundIdOf, ICodingToolContext } from '../../common/codingTools.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { CodingToolsService, ISilentCommand } from '../../browser/codingToolsService.js';
import { classifyCommand } from '../../common/commandKind.js';
import { CommandTimes, leadingSleep, newOutput, slowParts, timeLimitAdvice, wholeLines, withoutLeadingSleep } from '../../common/slowCommands.js';
import { whatWasDone } from '../../common/aiAgentProgress.js';

/*
 * CI-260 (ANYAG-1041): slow commands: in the background (look, wait, stop), the output kept in a file of the run, what a
 * stopped command got done, and a time limit that is likely too short. The real processes: platform/git/test/node.
 */
suite('CI-260 slow commands', () => {
	const s = ensureNoDisposablesAreLeakedInTestSuite();
	const partsOf = (command: string) => slowParts(classifyCommand(command, false).segments);

	test('what a command line runs that takes time', () => {
		assert.deepStrictEqual(partsOf('cd /p && npm run compile 2>&1 | tail -20'), ['npm run compile']);
		assert.deepStrictEqual(partsOf('npm run compile && node --no-warnings /p/x/harness.mjs dark | grep PASS'), ['node harness.mjs', 'npm run compile']);
		assert.deepStrictEqual(partsOf('npm test -- --grep a'), ['npm test']);
		assert.deepStrictEqual(partsOf('ls -la | head'), []);
	});

	test('how long similar commands took: said when the limit is likely too short', () => {
		const t = new CommandTimes();
		const both = ['node harness.mjs', 'npm run compile'];
		assert.strictEqual(t.tooShort(both, 240), undefined, 'nothing known');
		t.add(['npm run compile'], 100_000, 'passed');
		t.add(['node harness.mjs'], 180_000, 'stopped');
		assert.strictEqual(t.tooShort(['npm run compile'], 240), undefined);
		const said = t.tooShort(both, 240)!;
		assert.match(said, /^Not started: the time limit of 240 s is likely too short\. In this run node harness\.mjs: more than 180 s \(it was stopped at its limit\); npm run compile: 100 s\. Use timeout_sec 420, background: true/);
		assert.strictEqual(t.tooShort(both, 420), undefined);
		// the same limit that was not enough before
		assert.ok(t.tooShort(['node harness.mjs'], 180));
		// a quick failure says nothing about the time; a faster success does
		t.add(['npm run compile'], 2_000, 'failed');
		assert.strictEqual(t.estimate(['npm run compile'])!.ms, 100_000);
		t.add(['npm run compile'], 20_000, 'passed');
		assert.strictEqual(t.estimate(['npm run compile'])!.ms, 20_000);
		t.add(both, 150_000, 'passed');
		assert.strictEqual(t.estimate(both)!.ms, 150_000, 'the closest one, not the sum');
		assert.strictEqual(t.tooShort(['tsc'], 1), undefined);
	});

	test('the words', () => {
		assert.match(timeLimitAdvice({ durationMs: 60_000 }), /^It printed nothing\./);
		assert.match(timeLimitAdvice({ durationMs: 60_000, lastOutputMs: 59_000 }), /^It was still printing\. The output so far is kept\./);
		assert.match(timeLimitAdvice({ durationMs: 60_000, lastOutputMs: 10_000 }), /^Its last output came 50 s before the end/);
		assert.strictEqual(wholeLines('a\nb\nhalf'), 'a\nb\n');
		assert.strictEqual(wholeLines('half'), '');
		assert.deepStrictEqual(newOutput('a\n', 'a\nb\n', 100), { text: 'b\n', cut: false });
		assert.ok(newOutput('a\n', `a\n${'x'.repeat(50)}END`, 10).text.endsWith('\nxxxxxxxEND'));
		assert.match(whatWasDone([{ kind: 'tool', tool: 'anyagent_run_command', args: '{"command":"npm test","background":true}' }, { kind: 'tool', tool: 'anyagent_run_command', args: '{"background_id":"bg1"}' }] as Parameters<typeof whatWasDone>[0], []), /Ran 1 command, for example: npm test\./);
	});

	interface IRunning { readonly req: IShellExecRequest; readonly end: (r?: Partial<IGitExecResult>) => void; so: Partial<ICommandOutputSoFar> }

	async function setup() {
		const files = s.add(new FileService(new NullLogService()));
		s.add(files.registerProvider(Schemas.file, s.add(new InMemoryFileSystemProvider())));
		await files.writeFile(URI.file('/p/src/a.ts'), VSBuffer.fromString('const x = 1;\n'));
		await files.writeFile(URI.file('/p/.env'), VSBuffer.fromString('A=1'));
		const running = new Map<string, IRunning>();
		const list: IRunning[] = [];
		const programs: IRunningProgram[] = [];
		let folders = 0;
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
			execShell: (id: string, req: IShellExecRequest): Promise<IGitExecResult> => {
				const done = new DeferredPromise<IGitExecResult>();
				const started = Date.now();
				const r: IRunning = { req, so: {}, end: x => { running.delete(id); void done.complete({ exitCode: 0, stdout: r.so.stdout ?? '', stderr: r.so.stderr ?? '', durationMs: Date.now() - started, timedOut: false, ...x }); } };
				running.set(id, r);
				list.push(r);
				return done.p;
			},
			commandOutput: async (id: string) => running.has(id) ? { stdout: '', stderr: '', durationMs: 5000, lastOutputMs: 3000, ...running.get(id)!.so } : undefined,
			createCommandOutputFolder: async () => { const f = `/tmp/anyagent-output-00000${++folders}`; await files.createFolder(URI.file(f)); return f; },
			cancel: async (id: string) => { running.get(id)?.end({ cancelled: true, exitCode: 128 }); },
			runningPrograms: async () => programs,
			endCommandRun: async () => ({ closed: [], stillRunning: [] })
		} as unknown as ILocalGitService);
		inst.stub(IAgentPermissionsService, s.add(inst.createInstance(AgentPermissionsService)));
		const coding = inst.createInstance(CodingToolsService);
		const ctx: ICodingToolContext = { allowedFolders: ['/p'], permissions: ['files.read', 'files.change', 'commands.run'], commandsConsent: true, who: 'this AI Agent', whereToAdd: 'x', protectedWaitMs: 0, commandRunId: 'run-1' };
		const call = async (args: Record<string, unknown>, c = ctx, tool = 'anyagent_run_command', token = CancellationToken.None) => { const r = await coding.run(tool, args, c, token); return { ...r, data: JSON.parse(r.text) }; };
		const until = async (n: number) => { for (let i = 0; i < 200 && list.length < n; i++) { await new Promise(r => setTimeout(r, 5)); } return list[n - 1]; };
		return { coding, ctx, call, until, files, list, programs };
	}

	test('AI-122: a copy of the whole disk through an empty variable does not start; a check gets OLDPWD', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const t = await setup();
		const no = await t.call({ command: 'cp -R "$AI122_NOPE/." /tmp/copy' });
		assert.deepStrictEqual([no.isError, no.notRun, t.list.length], [true, { by: 'rule' }, 0]);
		assert.match(no.text, /\$AI122_NOPE has no value in this command/);
		const all = await t.call({ command: 'cp -R /. /tmp/copy' });
		assert.deepStrictEqual([all.isError, all.notRun, t.list.length], [true, { by: 'rule' }, 0]);
		const check: ICodingToolContext = { ...t.ctx, shell: 'bash' };
		const scripts: string[] = [];
		for (const command of ['cp "$OLDPWD/src/a.ts" src/b.ts', 'node build.js']) {
			const run = t.call({ command }, check);
			const p = await t.until(scripts.length + 1);
			scripts.push(p.req.script);
			p.end();
			await run;
		}
		assert.deepStrictEqual([scripts[0].startsWith('OLDPWD=$PWD; '), scripts[1].includes('OLDPWD')], [true, false]);
	}));

	test('start, look, wait, end: only what is new is given, filtered and masked; the whole output is in the file', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const t = await setup();
		const starting = t.call({ command: 'node build.js', background: true });
		const p = await t.until(1);
		p.so = { stdout: 'one\ntoken=sk-verysecretvalue260abcdef\n.env:1:A=1\n.en' };
		const a = await starting;
		assert.deepStrictEqual([a.isError, a.command, p.req.timeoutMs, p.req.follow], [false, undefined, 1800_000, { runId: 'run-1' }]);
		assert.deepStrictEqual([a.data.background_id, a.data.status, a.data.stdout, a.data.last_output_sec_ago], ['bg1', 'running in the background', 'one\ntoken=\u2022\u2022\u2022\u2022\n', 2]);
		assert.match(a.data.next, /stopped when this run ends/);
		p.so = { stdout: `${p.so.stdout}v:2:B\ntwo\n` };
		const b = await t.call({ background_id: 'bg1', wait_sec: 1 });
		assert.strictEqual(b.data.stdout, 'two\n');
		// waits until it ends
		const waiting = t.call({ background_id: 'bg1', wait_sec: 600 });
		setTimeout(() => { p.so = { stdout: `${p.so.stdout}three\n` }; p.end({ exitCode: 1 }); }, 5000);
		const c = await waiting;
		assert.deepStrictEqual([c.data.stdout, c.data.exit_code, c.data.success, c.data.background_id], ['three\n', 1, false, 'bg1']);
		assert.deepStrictEqual(c.command, { command: 'node build.js', cwd: '/p', exitCode: 1, status: 'failed with exit code 1' });
		assert.strictEqual((await t.call({ background_id: 'bg1' })).command, undefined, 'counted once');
		// the file: read, search, a read-only command; not by another run, not changed
		const file = c.data.output_file;
		assert.strictEqual(file, '/tmp/anyagent-output-000001/1.log');
		const read = await t.call({ path: file }, t.ctx, 'anyagent_read_file');
		assert.ok(/one/.test(read.data.content) && /three/.test(read.data.content) && !/sk-very|A=1|2:B/.test(read.data.content), read.data.content);
		assert.strictEqual((await t.call({ folder: '/tmp/anyagent-output-000001', query: 'three' }, t.ctx, 'anyagent_search_files')).data.total_matches, 1);
		assert.strictEqual((await t.call({ path: file }, { ...t.ctx, commandRunId: 'run-2' }, 'anyagent_read_file')).isError, true);
		assert.strictEqual((await t.call({ path: file, old_text: 'one', new_text: 'x' }, t.ctx, 'anyagent_edit_file')).isError, true);
		assert.match((await t.call({ background_id: 'bg1' }, { ...t.ctx, commandRunId: 'run-2' })).data.error, /No command "bg1" runs in the background/);
	}));

	test('stop; the end of the run; what the agent changed itself; told once when it ended', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const t = await setup();
		const watching = { ...t.ctx, watchedFiles: ['/p/src/a.ts'] };
		let starting = t.call({ command: 'node test.js', background: true }, watching);
		const one = await t.until(1);
		await starting;
		await t.call({ path: 'src/a.ts', old_text: 'x = 1', new_text: 'x = 2' }, t.ctx, 'anyagent_edit_file');
		one.end();
		await new Promise(r => setTimeout(r, 50));
		const list = await t.call({ folder: '/p' }, t.ctx, 'anyagent_list_files');
		assert.strictEqual(list.data.background_ended, 'bg1 (exit code 0): see it with background_id.');
		assert.strictEqual((await t.call({ folder: '/p' }, t.ctx, 'anyagent_list_files')).data.background_ended, undefined);
		const r = await t.call({ background_id: 'bg1' });
		assert.deepStrictEqual([r.commandFiles, r.data.changed_meanwhile], [undefined, 'While it ran you changed src/a.ts: it may have used the older version.']);
		starting = t.call({ command: 'node serve.js', background: true });
		await t.until(2);
		await starting;
		const stopped = await t.call({ background_id: 'bg2', stop: true });
		assert.strictEqual(stopped.data.status, 'stopped as you asked');
		starting = t.call({ command: 'node forever.js --token=sk-verysecretvalue260abcdef', background: true });
		await t.until(3);
		await starting;
		assert.strictEqual(await t.coding.endCommandRun('run-1'), 'Stopped 1 command still running in the background: node forever.js --token=\u2022\u2022\u2022\u2022.');
		assert.strictEqual(await t.coding.endCommandRun('run-1'), undefined);
		assert.match((await t.call({ background_id: 'bg3' })).data.error, /No command/);
	}));

	test('a waited look ends with Stop; Agent Central: its commands stop when the window closes; at most 5 at once', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const t = await setup();
		const { commandRunId: _, ...central } = t.ctx;
		for (let i = 1; i <= 5; i++) {
			const starting = t.call({ command: `node a${i}.js`, background: true }, central);
			await t.until(i);
			assert.match((await starting).data.next, /when this window closes/);
		}
		assert.match((await t.call({ command: 'node a6.js', background: true }, central)).data.error, /^Not started: 5 commands already run/);
		const cts = s.add(new CancellationTokenSource());
		setTimeout(() => cts.cancel(), 1000);
		const before = Date.now();
		assert.strictEqual((await t.call({ background_id: 'bg1', wait_sec: 900 }, central, 'anyagent_run_command', cts.token)).data.status, 'running in the background');
		assert.ok(Date.now() - before < 5000);
		await t.coding.endAllCommandRuns();
		assert.strictEqual(t.coding.endAllCommandRuns(), undefined);
	}));

	test('CI-275: the wait at the start of a line', () => {
		for (const [line, sec, rest] of [
			['sleep 230; echo "=="; cat /tmp/o.txt', 230, 'sleep 0; echo "=="; cat /tmp/o.txt'],
			['sleep 105 && tail -5 o.txt', 105, 'sleep 0 && tail -5 o.txt'],
			['  sleep 2m\ntail o.txt', 120, '  sleep 0\ntail o.txt'],
			['sleep 90', 90, 'sleep 0'],
			['sleep 12.5s;ls', 12.5, 'sleep 0;ls'],
			['sleep 5; curl localhost:3000', undefined, undefined],
			['node a.js; sleep 230; cat o.txt', undefined, undefined],
			['sleep $N; ls', undefined, undefined],
			['sleep 60 | cat', undefined, undefined],
			['sleepy 60; ls', undefined, undefined]
		] as [string, number | undefined, string | undefined][]) {
			assert.strictEqual(leadingSleep(line), sec, line);
			if (rest !== undefined) {
				assert.strictEqual(withoutLeadingSleep(line), rest);
			}
		}
	});

	test('CI-275: "sleep 230" ends when the command in the background ends; no wait when it had ended; else as long as asked', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
		const t = await setup();
		const start = async (command: string) => { const n = t.list.length + 1; const starting = t.call({ command, background: true }); const p = await t.until(n); await starting; return p; };
		const timed = async (args: Record<string, unknown>, token?: CancellationToken) => {
			const from = Date.now();
			const n = t.list.length + 1;
			const going = t.call(args, t.ctx, 'anyagent_run_command', token);
			let over = false;
			going.finally(() => over = true);
			while (t.list.length < n && !over) { await new Promise(r => setTimeout(r, 100)); }
			const sec = Math.round((Date.now() - from) / 1000);
			t.list[n - 1]?.end({ stdout: 'the rest\n' });
			return { sec, script: t.list[n - 1]?.req.script, r: await going };
		};
		// it ends after 31 s
		const first = await start('node check.mjs');
		setTimeout(() => first.end(), 31_000);
		const a = await timed({ command: 'sleep 230; cat o.txt', timeout_sec: 260 });
		assert.deepStrictEqual([a.sec, a.script, a.r.data.stdout, a.r.data.command], [31, 'sleep 0; cat o.txt', 'the rest\n', 'sleep 230; cat o.txt']);
		assert.strictEqual(a.r.data.waited, '31 s instead of 230 s: bg1 ended with exit code 0. A wait with background_id and wait_sec ends with the command too.');
		await t.call({ background_id: 'bg1' });
		// it ended before the call, and the agent was not told
		const second = await start('node check.mjs dark');
		second.end({ exitCode: 1 });
		await new Promise(r => setTimeout(r, 50));
		const b = await timed({ command: 'sleep 300; tail -6 o.txt', timeout_sec: 330 });
		assert.deepStrictEqual([b.sec, b.script], [0, 'sleep 0; tail -6 o.txt']);
		assert.match(b.r.data.waited, /^0 s instead of 300 s: bg2 ended with exit code 1 before this call\./);
		assert.match(b.r.data.background_ended, /^bg2 \(exit code 1\)/);
		// nothing in the background: the shell sleeps
		const c = await timed({ command: 'sleep 60; ls' });
		assert.deepStrictEqual([c.sec, c.script, c.r.data.waited], [0, 'sleep 60; ls', undefined]);
		// it still runs: as long as asked, but not longer than the time limit of the call
		const third = await start('node serve.js');
		const d = await timed({ command: 'sleep 45; curl localhost:3000' });
		assert.deepStrictEqual([d.sec, d.r.data.waited], [45, '45 s: bg3 still runs.']);
		const e = await timed({ command: 'sleep 235; curl localhost:3000', timeout_sec: 120 });
		assert.deepStrictEqual([e.sec, e.r.data.waited], [120, '120 s: bg3 still runs.']);
		// Stop ends the wait, and the line does not run
		const cts = s.add(new CancellationTokenSource());
		setTimeout(() => cts.cancel(), 3000);
		const before = t.list.length;
		const f = await timed({ command: 'sleep 200; ls', timeout_sec: 230 }, cts.token);
		assert.deepStrictEqual([f.sec, f.r.isError, f.r.data.error, t.list.length], [3, true, 'Stopped before it ran.', before]);
		third.end();
	}));

	test('CI-275: the same for a program the agent started with "&"', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
		const t = await setup();
		const program = (pid: number, ppid: number, of: IRunningProgram['of'] = 'run'): IRunningProgram => ({ pid, ppid, pgid: pid, start: 'a', name: 'node', command: `node check${pid}.mjs`, of });
		const other = program(90, 1, 'other');
		t.programs.push(program(50, 1), program(51, 50), other);
		// a program below it that ends is not its end
		setTimeout(() => t.programs.splice(0, 3, program(50, 1), other), 10_000);
		setTimeout(() => t.programs.splice(0, 2, other), 41_000);
		const from = Date.now();
		const going = t.call({ command: 'sleep 105; cat o.txt' });
		const p = await (async () => { while (!t.list.length) { await new Promise(r => setTimeout(r, 100)); } return t.list[0]; })();
		const sec = Math.round((Date.now() - from) / 1000);
		p.end({ stdout: 'x\n' });
		const r = await going;
		assert.ok(sec >= 41 && sec <= 44, String(sec));
		assert.match(r.data.waited, /^4[1-4] s instead of 105 s: pid 50 \(node check50\.mjs\) ended\./);
	}));

	test('the same checks as any command; a time limit keeps the output and says how far it came; a short limit is said once', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const t = await setup();
		const refused = await t.call({ command: 'git push', background: true }, { ...t.ctx, commandsConsent: false });
		assert.deepStrictEqual([refused.ask?.kind, t.list.length], ['high', 0]);
		const going = t.call({ command: 'npm run compile && node harness.mjs', timeout_sec: 240 });
		const p = await t.until(1);
		p.so = { stdout: `${'line of output\n'.repeat(100)}case 7 passed\n`, lastOutputMs: 200_000 };
		p.end({ timedOut: true, exitCode: 124, durationMs: 240_000, lastOutputMs: 200_000, stdout: p.so.stdout });
		const r = await going;
		assert.ok(r.data.stdout.endsWith('case 7 passed\n') && r.data.output_file, r.text);
		assert.match(r.data.advice, /^Its last output came 40 s before the end/);
		const again = await t.call({ command: 'npm run compile && node harness.mjs light', timeout_sec: 240 });
		assert.deepStrictEqual([again.isError, t.list.length], [true, 1]);
		assert.match(again.data.error, /likely too short.*timeout_sec 360/);
		// sent again it runs
		const forced = t.call({ command: 'npm run compile && node harness.mjs light', timeout_sec: 240 });
		(await t.until(2)).end({ stdout: 'ok\n' });
		const short = await forced;
		assert.deepStrictEqual([short.data.stdout, short.data.output_file], ['ok\n', undefined], 'short output needs no file');
		// what was allowed for one call only is not kept in a file
		const once = t.call({ command: 'node big.js' }, { ...t.ctx, approvedProtected: ['x'] });
		(await t.until(3)).end({ stdout: 'y'.repeat(5000) });
		assert.strictEqual((await once).data.output_file, 'Protected content, not recorded.', 'CI-264: it is in no file, and the result says so');
	}));

	// AI-60: a command that may hang

	const program = (pid: number, command: string): IProgramUse => ({ pid, name: 'node', command, peakBytes: 1, bytes: 1, cpuPercent: 0, seconds: 60 });
	/** A command that prints at these seconds, writes nothing else, and is idle (or not) all the time. */
	const goesOn = (p: IRunning, from: number, idle: boolean, printsAt: readonly number[] = []) => {
		Object.defineProperties(p.so, {
			durationMs: { get: () => Date.now() - from, enumerable: true, configurable: true },
			lastOutputMs: { get: () => { const last = printsAt.filter(s => s * 1000 <= Date.now() - from).at(-1); return last === undefined ? undefined : last * 1000; }, enumerable: true, configurable: true },
			stdout: { get: () => printsAt.filter(s => s * 1000 <= Date.now() - from).map(s => `line ${s}\n`).join(''), enumerable: true, configurable: true },
			idle: { get: () => idle ? [program(50, 'node check.mjs --token=sk-verysecretvalue260abcdef')] : undefined, enumerable: true, configurable: true }
		});
	};
	const seconds = (from: number) => Math.round((Date.now() - from) / 1000);

	test('AI-60: silent for a minute and idle: the call returns, the command goes on in the background; said again after 2 and 4 minutes, or when it was silent anew', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 100_000 }, async () => {
		const t = await setup();
		const from = Date.now();
		const going = t.call({ command: 'node check.mjs > /p/out.txt; echo over', timeout_sec: 1500 });
		const p = await t.until(1);
		goesOn(p, from, true, [10, 400]);
		const a = await going;
		assert.deepStrictEqual([seconds(from), a.isError, a.command, a.data.background_id, a.data.status, a.data.stdout, a.data.time_limit_sec], [70, false, undefined, 'bg1', 'running in the background', 'line 10\n', 1500]);
		assert.strictEqual(a.data.may_hang, 'Nothing new for 60 s, neither printed nor in a file its output goes to, and its programs use almost no CPU: pid 50 (node check.mjs --token=\u2026). It may wait for something that never comes.');
		assert.match(a.data.next, /^It is not stopped: it goes on in the background.*background_id "bg1" with stop: true.*wait_sec \(you are told again after 2 min of silence\)\.$/);
		assert.strictEqual(backgroundIdOf({ command: 'x' }, a.text), 'bg1');
		// a wait ends by the same rule
		const b = await t.call({ background_id: 'bg1', wait_sec: 900 });
		assert.deepStrictEqual([seconds(from), b.data.may_hang.slice(0, 21)], [130, 'Nothing new for 2 min']);
		assert.match(b.data.next, /^See what it waits for.*after 4 min/);
		await t.call({ background_id: 'bg1', wait_sec: 900 });
		assert.strictEqual(seconds(from), 250);
		// a file its output goes to counts, and so does what it prints: then the minute begins anew
		const file = setTimeout(() => t.files.writeFile(URI.file('/p/out.txt'), VSBuffer.fromString('a\ntoken=sk-verysecretvalue260abcdef\n')), 100_000);
		const c = await t.call({ background_id: 'bg1', wait_sec: 900 });
		clearTimeout(file);
		assert.ok(seconds(from) >= 460 && seconds(from) <= 466, String(seconds(from)));
		assert.deepStrictEqual([c.data.stdout, c.data.output_in_files], ['line 400\n', { '/p/out.txt': 'a\ntoken=\u2022\u2022\u2022\u2022\n' }]);
		// its end is told like that of any command in the background
		setTimeout(() => p.end({ stdout: 'line 10\nline 400\nover\n' }), 5000);
		const d = await t.call({ background_id: 'bg1', wait_sec: 900 });
		assert.deepStrictEqual([d.command, d.data.stdout, d.data.may_hang], [{ command: 'node check.mjs > /p/out.txt; echo over', cwd: '/p', exitCode: 0, status: 'succeeded' }, 'over\n', undefined]);
	}));

	test('AI-60: a silent command that works, or of which nothing is known, is waited for; output in a file counts; a short look is only a look', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 100_000 }, async () => {
		const t = await setup();
		const works = t.call({ command: 'node build.mjs', timeout_sec: 900 });
		const p = await t.until(1);
		goesOn(p, Date.now(), false);
		setTimeout(() => p.end({ stdout: 'built\n' }), 600_000);
		assert.deepStrictEqual([(await works).data.stdout, (await works).data.background_id], ['built\n', undefined]);
		// it writes into its file every 50 s
		const from = Date.now();
		const writes = t.call({ command: 'node log.mjs > /p/log.txt', timeout_sec: 900 });
		const q = await t.until(2);
		goesOn(q, from, true);
		for (let at = 50_000; at < 400_000; at += 50_000) {
			setTimeout(() => t.files.writeFile(URI.file('/p/log.txt'), VSBuffer.fromString(`at ${seconds(from)}\n`)), at);
		}
		setTimeout(() => q.end(), 400_000);
		assert.deepStrictEqual([(await writes).data.exit_code, seconds(from)], [0, 400]);
		// one that was started in the background is looked at, not blamed
		const began = Date.now();
		const starting = t.call({ command: 'node serve.mjs', background: true });
		goesOn(await t.until(3), began, true);
		assert.strictEqual((await starting).data.may_hang, undefined);
		const look = await t.call({ background_id: 'bg1' });
		assert.deepStrictEqual([look.data.may_hang, /^Go on with other work/.test(look.data.next)], [undefined, true]);
		assert.strictEqual((await t.call({ background_id: 'bg1', stop: true })).data.status, 'stopped as you asked');
	}));

	test('AI-60: a test of the engine is not stopped for its silence: only its time limit counts', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 100_000 }, async () => {
		const t = await setup();
		const from = Date.now();
		const going = t.call({ command: 'node check.mjs', timeout_sec: 300 }, { ...t.ctx, byProgram: true, watchedFiles: [] });
		const p = await t.until(1);
		goesOn(p, from, true);
		setTimeout(() => p.end({ stdout: 'ok\n' }), 250_000);
		const r = await going;
		assert.deepStrictEqual([seconds(from), r.data.status, r.data.stdout, r.data.background_id], [250, 'succeeded', 'ok\n', undefined]);
	}));

	test('AI-107: a test of the engine that somebody waits for: told after two minutes, then four, with the output so far; the end has all of it; stopped only when that one says so', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 100_000 }, async () => {
		const t = await setup();
		const told: (readonly [number, ISilentCommand])[] = [];
		let from = Date.now();
		const ctx = (goesOn: (n: number) => Promise<boolean>) => ({ ...t.ctx, byProgram: true as const, watchedFiles: [], whenSilent: (so: ISilentCommand) => { told.push([seconds(from), so]); return goesOn(told.length); } });
		const going = t.call({ command: 'node check.mjs > /p/out.txt; echo over', timeout_sec: 900 }, ctx(async () => true));
		const p = await t.until(1);
		goesOn(p, from, true, [10]);
		await t.files.writeFile(URI.file('/p/out.txt'), VSBuffer.fromString('a\ntoken=sk-verysecretvalue260abcdef\n'));
		setTimeout(() => p.end({ stdout: 'line 10\nover\n' }), 600_000);
		const r = await going;
		assert.deepStrictEqual([seconds(from), r.data.status, r.data.stdout, r.data.background_id], [600, 'succeeded', 'line 10\nover\n', undefined]);
		assert.deepStrictEqual(told.map(([at, so]) => [at, so.stdout, so.nextMs]), [[130, 'line 10\n', 240_000], [250, 'line 10\n', 480_000], [490, 'line 10\n', 960_000]]);
		assert.deepStrictEqual(told[0][1].files, { '/p/out.txt': 'a\ntoken=\u2022\u2022\u2022\u2022\n' });
		assert.match(told[0][1].why, /^Nothing new for 2 min, neither printed nor in a file its output goes to, and its programs use almost no CPU: pid 50 \(node check\.mjs --token=\u2026\)\./);

		// no: it is stopped, and what it printed is there
		told.length = 0;
		from = Date.now();
		const stopped = t.call({ command: 'node other.mjs', timeout_sec: 900 }, ctx(async n => n < 2));
		goesOn(await t.until(2), from, true, [10]);
		const s = await stopped;
		assert.deepStrictEqual([seconds(from), s.data.status, s.data.stdout], [250, 'stopped by the user (Stop)', 'line 10\n']);

		// it ends while the one who was told still thinks; and one that works is never told of
		told.length = 0;
		from = Date.now();
		const ends = t.call({ command: 'node third.mjs', timeout_sec: 900 }, ctx(() => new Promise(() => { })));
		const q = await t.until(3);
		goesOn(q, from, true);
		setTimeout(() => q.end({ stdout: 'ok\n' }), 150_000);
		assert.deepStrictEqual([(await ends).data.stdout, seconds(from), told.length], ['ok\n', 150, 1]);
		const works = t.call({ command: 'node fourth.mjs', timeout_sec: 900 }, ctx(async () => false));
		const w = await t.until(4);
		goesOn(w, Date.now(), false);
		setTimeout(() => w.end({ stdout: 'ok\n' }), 500_000);
		assert.deepStrictEqual([(await works).data.stdout, told.length], ['ok\n', 1]);
	}));

	test('AI-60: a file that "tee" writes counts as output; what goes through a pipe or into a file only the shell knows is said to be out of sight', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 100_000 }, async () => {
		const t = await setup();
		const from = Date.now();
		const writes = t.call({ command: 'node e2e.mjs 2>&1 | tee /p/e2e.log | tail -30', timeout_sec: 900 });
		const p = await t.until(1);
		goesOn(p, from, true);
		for (let at = 50_000; at < 300_000; at += 50_000) {
			setTimeout(() => t.files.writeFile(URI.file('/p/e2e.log'), VSBuffer.fromString(`at ${seconds(from)}\n`)), at);
		}
		setTimeout(() => p.end(), 300_000);
		assert.deepStrictEqual([(await writes).data.exit_code, seconds(from)], [0, 300]);
		for (const [n, command] of [[2, 'node all.mjs | tail -30'], [3, 'LOG=/p/e.log; node other.mjs > "$LOG" 2>&1']] as const) {
			const going = t.call({ command });
			goesOn(await t.until(n), Date.now(), true);
			assert.match((await going).data.may_hang, /^Nothing new was seen for 60 s \(what goes through a pipe, or into a file that only the shell knows, may not be seen before its end\), and /);
		}
		await t.coding.endCommandRun('run-1');
	}));

	test('AI-60: a command like one that may hang is not started beside it (said once); the end of the card stops it; one the agent stops asks nobody', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 100_000 }, async () => {
		const t = await setup();
		const asked: boolean[] = [];
		const limit = { plus: () => limit, mayChange: async () => true, run: async (r: ILimitedRun, start: (l?: IWriteLimit) => Promise<IGitExecResult>) => { const result = await start(); asked.push(!r.stopped!()); return { result }; }, settle: async (_r: ILimitedRun, _x: IGitExecResult, _g: unknown, last?: boolean) => { assert.strictEqual(last, true, 'it was asked for already'); return {}; } } as unknown as IAiRunLimit;
		const ctx = { ...t.ctx, limit };
		const hang = async (command: string) => { const n = t.list.length + 1; const going = t.call({ command }, ctx); goesOn(await t.until(n), Date.now(), true); return (await going).data; };
		assert.strictEqual((await hang('cd /p && node check.mjs dark > /p/a.txt')).background_id, 'bg1');
		const again = await t.call({ command: 'node check.mjs light > /p/b.txt' }, ctx);
		assert.deepStrictEqual([again.isError, t.list.length], [true, 1]);
		assert.match(again.data.error, /^Not started: bg1 still runs and may hang.*node check\.mjs dark/);
		// it prints again: it does not hang any more, so the other one starts
		assert.strictEqual((await hang('cd /p && node page.mjs dark')).background_id, 'bg2');
		goesOn(t.list[1], Date.now(), false);
		const beside = t.call({ command: 'node page.mjs light' }, ctx);
		(await t.until(3)).end({ stdout: 'light\n' });
		assert.strictEqual((await beside).data.stdout, 'light\n');
		t.list[1].end();
		await t.call({ background_id: 'bg2' }, ctx);
		// another program is, and so is the same call again
		assert.strictEqual((await hang('node other.mjs')).background_id, 'bg3');
		assert.strictEqual((await hang('node check.mjs light > /p/b.txt')).background_id, 'bg4');
		const stopped = await t.call({ background_id: 'bg1', stop: true }, ctx);
		assert.deepStrictEqual([stopped.data.status, asked], ['stopped as you asked', [true, true, false]]);
		assert.match((await t.coding.endCommandRun('run-1'))!, /^Stopped 2 commands still running in the background: node other\.mjs; node check\.mjs light/);
		assert.deepStrictEqual(asked, [true, true, false, false, false], 'nobody is asked for what the end of the card stops');
		// Stop of the card while it waits
		const cts = s.add(new CancellationTokenSource());
		const going = t.call({ command: 'node late.mjs' }, ctx, 'anyagent_run_command', cts.token);
		goesOn(await t.until(6), Date.now(), true);
		setTimeout(() => cts.cancel(), 30_000);
		assert.strictEqual((await going).data.status, 'stopped by the user (Stop)');
	}));
});
