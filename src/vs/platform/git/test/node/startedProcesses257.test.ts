/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ChildProcess, spawn } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import * as os from 'os';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IGitExecResult } from '../../common/localGitService.js';
import { LocalGitService } from '../../node/localGitService.js';
import { envValue, IProcessDetails, IProcessInfo, IProcessReader, parsePsList, ProcReader } from '../../node/processSnapshot.js';
import { STARTED_BY_ENV, StartedProcesses } from '../../node/startedProcesses.js';

const settle = (ms: number) => new Promise(r => setTimeout(r, ms));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** CI-257 with real processes: small scripts that end by themselves after 60 s at the latest. */
suite('CI-257 processes a command leaves running', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let dir: string;
	let service: LocalGitService;
	let n = 0;
	const others: ChildProcess[] = [];

	setup(function () {
		if (process.platform !== 'darwin' && process.platform !== 'linux') { this.skip(); }
		dir = mkdtempSync(join(os.tmpdir(), 'ci257-'));
		service = new LocalGitService(new NullLogService());
		// a "test app": writes its pid, then lives for 60 s; "stubborn" ignores the polite request
		writeFileSync(join(dir, 'app.js'), `const fs=require('fs');const [,,name,how]=process.argv;fs.writeFileSync(__dirname+'/'+name+'.pid',String(process.pid));if(how==='stubborn'){process.on('SIGTERM',()=>{});}else{process.on('SIGTERM',()=>{fs.writeFileSync(__dirname+'/'+name+'.bye','1');process.exit(0);});}setTimeout(()=>process.exit(0),60000);`);
		// a "harness": starts the app in its own process group and prints until it is stopped
		writeFileSync(join(dir, 'harness.js'), `const cp=require('child_process');const fs=require('fs');const [,,name,how,after]=process.argv;const c=cp.spawn(process.execPath,[__dirname+'/app.js',name,how||'polite'],{detached:true,stdio:'ignore'});c.unref();const t=setInterval(()=>{if(fs.existsSync(__dirname+'/'+name+'.pid')){console.log('line');if(after==='end'){clearInterval(t);process.exit(0);}}},30);`);
	});

	teardown(() => {
		others.splice(0).forEach(p => p.kill('SIGKILL'));
		if (dir) { rmSync(dir, { recursive: true, force: true }); }
	});

	const node = () => `ELECTRON_RUN_AS_NODE=1 '${process.execPath}'`;
	const run = (script: string, runId?: string, timeoutMs = 20000): Promise<IGitExecResult> => service.execShell(`op-${n++}`, { shell: 'sh', platformShell: true, script, cwd: dir, timeoutMs, follow: runId ? { runId } : {} });
	const pidOf = (name: string) => Number(readFileSync(join(dir, `${name}.pid`), 'utf8'));
	const said = (name: string) => { try { return readFileSync(join(dir, `${name}.bye`), 'utf8') === '1'; } catch { return false; } };

	test('harness | head -1: the app that lost its parent is reported, and closed politely when the run ends', async function () {
		this.timeout(30000);
		const r = await run(`${node()} harness.js a 2>/dev/null | head -1`, 'run-a');
		assert.strictEqual(r.stdout.trim(), 'line');
		const pid = pidOf('a');
		assert.deepStrictEqual(r.stillRunning?.map(p => p.pid), [pid]);
		assert.match(r.stillRunning![0].command, /app\.js a/);
		assert.ok(Math.abs(Date.now() - r.stillRunning![0].startedAt) < 20000);
		assert.ok(alive(pid));
		const end = await service.endCommandRun('run-a');
		assert.deepStrictEqual(end.closed.map(p => [p.pid, !!p.forced]), [[pid, false]]);
		assert.deepStrictEqual(end.stillRunning, []);
		assert.ok(!alive(pid) && said('a'));
		// after the end nothing of this run starts any more
		assert.strictEqual((await run('echo late', 'run-a')).cancelled, true);
	});

	test('double fork out of the group; one that ignores the request is ended by force', async function () {
		this.timeout(30000);
		const r = await run(`(${node()} harness.js b stubborn end >/dev/null &) ; while [ ! -f b.pid ]; do sleep 0.05; done; sleep 0.3`, 'run-b');
		const pid = pidOf('b');
		assert.deepStrictEqual(r.stillRunning?.map(p => p.pid), [pid]);
		const end = await service.endCommandRun('run-b');
		assert.deepStrictEqual(end.closed.map(p => [p.pid, !!p.forced]), [[pid, true]]);
		assert.ok(!alive(pid));
	});

	test('a server started on purpose works for the next commands and is reported once; it is closed with the run', async function () {
		this.timeout(30000);
		writeFileSync(join(dir, 'server.js'), `const h=require('http').createServer((q,s)=>s.end('hello-257'));h.listen(0,'127.0.0.1',()=>require('fs').writeFileSync(__dirname+'/port',String(h.address().port)));setTimeout(()=>process.exit(0),60000);`);
		const first = await run(`${node()} server.js > server.log 2>&1 & while [ ! -f port ]; do sleep 0.05; done`, 'run-c');
		assert.strictEqual(first.stillRunning?.length, 1);
		const second = await run('curl -s --max-time 5 "http://127.0.0.1:$(cat port)/"', 'run-c');
		assert.strictEqual(second.stdout, 'hello-257');
		assert.strictEqual(second.stillRunning, undefined);
		const third = await run('sleep 0.1; curl -s --max-time 5 "http://127.0.0.1:$(cat port)/"', 'run-c');
		assert.strictEqual(third.stdout, 'hello-257');
		// the end of another run does not touch it
		assert.deepStrictEqual(await service.endCommandRun('run-other'), { closed: [], stillRunning: [] });
		assert.ok(alive(first.stillRunning![0].pid));
		const end = await service.endCommandRun('run-c');
		assert.deepStrictEqual(end.closed.map(p => p.pid), [first.stillRunning![0].pid]);
	});

	test('programs of the system (their environment is hidden) are found through the process group', async function () {
		this.timeout(30000);
		const r = await run('sleep 58.7 >/dev/null 2>&1 & sleep 0.1', 'run-d');
		assert.deepStrictEqual(r.stillRunning?.map(p => p.name), ['sleep']);
		const end = await service.endCommandRun('run-d');
		assert.deepStrictEqual(end.closed.map(p => p.pid), r.stillRunning!.map(p => p.pid));
	});

	test('time limit and Stop of one command close what it started outside its group; the rest of the run goes on', async function () {
		this.timeout(40000);
		const server = await run('sleep 58.8 >/dev/null 2>&1 & sleep 0.1', 'run-e');
		const timed = await run(`${node()} harness.js e1`, 'run-e', 2000);
		assert.strictEqual(timed.timedOut, true);
		assert.deepStrictEqual(timed.closedProcesses?.map(p => p.pid), [pidOf('e1')]);
		assert.strictEqual(timed.stillRunning, undefined);
		assert.ok(!alive(pidOf('e1')));
		const op = `op-${n}`;
		const stopped = run(`${node()} harness.js e2`, 'run-e');
		for (let i = 0; i < 100 && !(() => { try { return pidOf('e2'); } catch { return 0; } })(); i++) { await settle(50); }
		await service.cancel(op);
		const r = await stopped;
		assert.strictEqual(r.cancelled, true);
		assert.deepStrictEqual(r.closedProcesses?.map(p => p.pid), [pidOf('e2')]);
		assert.ok(alive(server.stillRunning![0].pid));
		await service.endCommandRun('run-e');
		assert.ok(!alive(server.stillRunning![0].pid));
	});

	test('a stopped command answers although a process outside its group holds its output', async function () {
		this.timeout(30000);
		writeFileSync(join(dir, 'hold.js'), `const c=require('child_process').spawn(process.execPath,[__dirname+'/app.js','h','polite'],{detached:true,stdio:['ignore','inherit','inherit']});c.unref();setTimeout(()=>process.exit(0),500);`);
		const started = Date.now();
		const r = await run(`${node()} hold.js`, 'run-h', 2500);
		assert.strictEqual(r.timedOut, true);
		assert.ok(Date.now() - started < 9000);
		assert.ok(!alive(pidOf('h')));
		await service.endCommandRun('run-h');
	});

	test('the end of a run stops its running command too', async function () {
		this.timeout(30000);
		const going = run(`${node()} harness.js g`, 'run-g');
		await settle(1200);
		await service.endCommandRun('run-g');
		assert.strictEqual((await going).cancelled, true);
		assert.ok(!alive(pidOf('g')));
	});

	test('programs started by others are never touched, also with the same command line', async function () {
		this.timeout(30000);
		const foreign = spawn(process.execPath, [join(dir, 'app.js'), 'foreign'], { detached: true, stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
		others.push(foreign);
		const r = await run(`${node()} harness.js f polite end`, 'run-f');
		others.push(spawn('/bin/sleep', ['59.3'], { stdio: 'ignore' }));
		assert.deepStrictEqual(r.stillRunning?.map(p => p.pid), [pidOf('f')]);
		const end = await service.endCommandRun('run-f');
		assert.deepStrictEqual(end.closed.map(p => p.pid), [pidOf('f')]);
		assert.ok(others.every(p => alive(p.pid!)));
	});

	test('without a run (Agent Central) it is reported and stays; without "follow" (Shell card) nothing changes', async function () {
		this.timeout(30000);
		const r = await run(`${node()} harness.js s polite end`);
		const pid = pidOf('s');
		assert.deepStrictEqual(r.stillRunning?.map(p => p.pid), [pid]);
		await settle(500);
		assert.ok(alive(pid));
		process.kill(pid, 'SIGKILL');
		const plain = await service.execShell('op-plain', { shell: 'sh', platformShell: true, script: `echo "[$${STARTED_BY_ENV}]"; ${node()} harness.js p polite end`, cwd: dir });
		assert.ok(plain.stdout.startsWith('[]'));
		assert.strictEqual(plain.stillRunning, undefined);
		assert.ok(alive(pidOf('p')));
		process.kill(pidOf('p'), 'SIGKILL');
	});
});

/** CI-257: the rules, with a made-up process list. */
suite('CI-257 which processes count', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	type P = IProcessInfo & IProcessDetails;
	const p = (pid: number, ppid: number, o: Partial<P> = {}): P => ({ pid, ppid, pgid: pid, uid: 501, start: `s${pid}`, startedAt: Date.now(), exe: `/usr/local/bin/prog${pid}`, command: `prog${pid}`, ...o });

	/** AnyAgent is 100 (its main process 90); the command's shell is 200. */
	function world(platform: NodeJS.Platform = 'darwin') {
		const table = new Map<number, P>();
		const signals: string[] = [];
		const put = (...list: P[]) => list.forEach(x => table.set(x.pid, x));
		put(p(1, 0, { uid: 0 }), p(90, 1, { startedAt: Date.now() - 9e6 }), p(100, 90, { startedAt: Date.now() - 9e6 }), p(110, 90));
		const reader: IProcessReader = {
			list: async () => [...table.values()],
			details: async pids => new Map(pids.filter(x => table.has(x)).map(x => [x, table.get(x)!]))
		};
		const started = new StartedProcesses(reader, { uid: 501, pid: 100, platform, graceMs: 200, settleMs: 0, home: '/Users/me', env: { XPC_SERVICE_NAME: 'application.anyagent.1' }, signal: (pid, s) => { signals.push(`${pid} ${s}`); table.delete(pid); } });
		const command = (script = 'x') => {
			const f = started.follow('r', 'c', script);
			put(p(200, 100));
			f.started(200);
			return { f, end: async () => { table.delete(200); f.exited(); return f.ended(); } };
		};
		return { table, put, signals, started, command };
	}
	const mark = `A=1 ${STARTED_BY_ENV}=r/c; XPC_SERVICE_NAME=application.anyagent.1`;

	test('a reused pid (same number, another start time) is never signalled', async () => {
		const w = world();
		const c = w.command();
		w.put(p(300, 1, { env: mark }));
		assert.deepStrictEqual((await c.end()).stillRunning.map(x => x.pid), [300]);
		w.put(p(300, 1, { start: 'another', env: 'A=1' }));
		assert.deepStrictEqual(await w.started.endRun('r'), { closed: [], stillRunning: [] });
		assert.deepStrictEqual(w.signals, []);
	});

	test('a program that got the number of the ended shell as its group is not the command\'s', async () => {
		const w = world();
		const c = w.command();
		assert.deepStrictEqual((await c.end()).stillRunning, []);
		w.put(p(200, 1, { start: 'later', startedAt: Date.now() + 5000 }), p(201, 200, { pgid: 200, startedAt: Date.now() + 5000 }));
		await w.started.endRun('r');
		assert.deepStrictEqual(w.signals, []);
	});

	test('AnyAgent, its helpers and terminals, other users and marks of other runs are not touched', async () => {
		const w = world();
		w.put(p(90, 1, { env: mark }), p(100, 90, { env: mark }), p(111, 110, { env: `${STARTED_BY_ENV}=r2/c;` }), p(112, 1, { uid: 0, env: mark }), p(113, 1, { command: `grep ${STARTED_BY_ENV}=r/c;`, env: 'A=1' }), p(114, 1));
		const c = w.command();
		w.put(p(300, 1, { env: `${STARTED_BY_ENV}=outer/1;r/c;` }));
		assert.deepStrictEqual((await c.end()).stillRunning.map(x => x.pid), [300]);
		assert.deepStrictEqual((await w.started.endRun('r')).closed.map(x => x.pid), [300]);
		assert.deepStrictEqual(w.signals, ['300 SIGTERM']);
	});

	test('apps opened with open, installed apps and shared background programs stay open, with their children', async () => {
		const w = world();
		const c = w.command();
		w.put(
			p(300, 1, { exe: '/Users/me/dev/My.app/Contents/MacOS/My', env: `${STARTED_BY_ENV}=r/c; XPC_SERVICE_NAME=application.my.7` }), p(301, 300),
			p(310, 1, { exe: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', command: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', pgid: 200 }), p(311, 310, { pgid: 200 }),
			p(320, 1, { exe: '/opt/homebrew/bin/tmux', command: 'tmux new -d', env: mark }), p(321, 320, { env: mark }),
			p(330, 1, { exe: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', command: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless --user-data-dir=/tmp/x', pgid: 200 }),
			p(340, 1, { exe: '/Applications/Xcode.app/Contents/Developer/Python.app/Contents/MacOS/Python', command: 'Python -m http.server', pgid: 200 })
		);
		const left = (await c.end()).stillRunning;
		assert.deepStrictEqual(left.map(x => [x.pid, x.kept, x.children]), [[300, 'app', 1], [310, 'app', 1], [320, 'shared', 1], [330, undefined, undefined], [340, undefined, undefined]]);
		const end = await w.started.endRun('r');
		assert.deepStrictEqual(end.closed.map(x => x.pid), [330, 340]);
		assert.deepStrictEqual(end.stillRunning.map(x => x.pid), [300, 310, 320]);
		assert.deepStrictEqual(w.signals.sort(), ['330 SIGTERM', '340 SIGTERM']);
	});

	test('Linux: what xdg-open started stays open', async () => {
		const w = world('linux');
		const c = w.command('xdg-open report.html');
		w.put(p(300, 1, { sid: 200, pgid: 250 }));
		assert.deepStrictEqual((await c.end()).stillRunning.map(x => x.kept), ['app']);
		await w.started.endRun('r');
		assert.deepStrictEqual(w.signals, []);
	});

	test('no signal when the processes cannot be read', async () => {
		const signals: number[] = [];
		const s = new StartedProcesses({ list: async () => { throw new Error('no ps'); }, details: async () => new Map() }, { signal: pid => { signals.push(pid); }, settleMs: 0 });
		const f = s.follow('r', 'c', 'x');
		f.started(200);
		f.exited();
		assert.deepStrictEqual(await f.ended(), { stillRunning: [], closed: [] });
		assert.deepStrictEqual(await s.endRun('r'), { closed: [], stillRunning: [] });
		assert.deepStrictEqual(signals, []);
	});

	test('ps output and /proc are read', async function () {
		const list = parsePsList('  501     1   501   501 S    2048   1:02.50 Wed Dec  3 09:05:07 2026     /Applications/My App.app/Contents/MacOS/My App\n  502     1   501   501 Z    0   0:00.00 Wed Dec  3 09:05:07 2026     (node)\n');
		assert.deepStrictEqual(list, [{ pid: 501, ppid: 1, pgid: 501, uid: 501, start: 'Wed Dec 3 09:05:07 2026', startedAt: Date.UTC(2026, 11, 3, 9, 5, 7), exe: '/Applications/My App.app/Contents/MacOS/My App', rss: 2048 * 1024, cpuMs: 62500 }]);
		assert.strictEqual(envValue(`A=1\0${STARTED_BY_ENV}=r/c;\0B=2`, STARTED_BY_ENV), 'r/c;');
		if (process.platform === 'win32') { this.skip(); }
		const root = mkdtempSync(join(os.tmpdir(), 'ci257proc-'));
		try {
			writeFileSync(join(root, 'stat'), 'cpu 1 2\nbtime 1000\n');
			for (const [pid, state] of [['77', 'S'], ['78', 'Z']]) {
				mkdirSync(join(root, pid));
				writeFileSync(join(root, pid, 'stat'), `${pid} (a (b) c) ${state} 1 70 60 0 -1 0 0 0 0 0 30 20 0 0 20 0 1 0 250 0 5\n`);
				writeFileSync(join(root, pid, 'cmdline'), 'node\0server.js\0');
				writeFileSync(join(root, pid, 'environ'), `X=1\0${STARTED_BY_ENV}=r/c;\0`);
				symlinkSync('/usr/bin/node', join(root, pid, 'exe'));
			}
			const reader = new ProcReader(root);
			assert.deepStrictEqual((await reader.list()).map(x => ({ ...x, uid: 0 })), [{ pid: 77, ppid: 1, pgid: 70, sid: 60, uid: 0, start: '250', startedAt: 1002500, exe: '/usr/bin/node', rss: 5 * 4096, cpuMs: 500 }]);
			assert.deepStrictEqual((await reader.details([77, 99])).get(77), { command: 'node server.js', env: `X=1\0${STARTED_BY_ENV}=r/c;\0` });
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
