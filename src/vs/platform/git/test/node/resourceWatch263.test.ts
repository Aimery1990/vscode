/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import * as os from 'os';
import { timeout } from '../../../../base/common/async.js';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IGitExecResult } from '../../common/localGitService.js';
import { LocalGitService } from '../../node/localGitService.js';
import { IProcessInfo, processReader } from '../../node/processSnapshot.js';
import { CommandUsage, ComputerReader, diskDanger, IComputerReader, IUsedProcess, memoryDanger, memoryLow } from '../../node/resourceWatch.js';
import { StartedProcesses } from '../../node/startedProcesses.js';

const GB = 1024 ** 3;
const MB = 1024 ** 2;

suite('CI-263 what endangers the computer', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('memory: only when the computer runs out AND these programs are a main reason', () => {
		const danger = (total: number, available: number, used: number, perSec = 0, critical = false) => memoryDanger({ total: total * GB, available: available * GB, critical }, used * GB, perSec * GB);
		// big builds with enough memory go on, however much they take
		assert.deepStrictEqual([danger(64, 10, 40), danger(24, 8, 12, 0.1), danger(16, 3, 9), danger(24, 17, 6, 0.1)], [false, false, false, false]);
		// nearly gone
		assert.deepStrictEqual([danger(24, 1.2, 9), danger(16, 0.9, 4)], [true, true]);
		// the growth of the incident (100 MB per second) counts 20 s ahead, at most 10 % of the memory
		assert.deepStrictEqual([danger(24, 3, 9), danger(24, 3, 9, 0.1), danger(24, 5, 9, 3)], [false, true, false]);
		// the system says so itself; a small command on a computer others filled is left alone
		assert.deepStrictEqual([danger(24, 4, 9, 0, true), danger(24, 0.5, 2, 0, true)], [true, false]);
		assert.strictEqual(memoryLow({ total: 24 * GB, available: 0.5 * GB }, 0), true);
	});

	test('disk: nearly full AND much of it lost while the command ran', () => {
		const danger = (size: number, before: number, now: number) => diskDanger({ size: size * GB, free: before * GB }, { size: size * GB, free: now * GB });
		assert.deepStrictEqual([danger(1000, 60, 1.5), danger(1000, 60, 3), danger(1000, 1.8, 1.7), danger(1000, 1.8, 0.8), danger(10, 5, 0.1), danger(10, 5, 0.3)], [true, true, false, true, true, false]);
		// AI-122: under 10 GB, and 5 GB or more went since it began
		assert.deepStrictEqual([danger(1000, 60, 9), danger(1000, 60, 11), danger(1000, 9, 6), danger(1000, 12, 7), danger(1000, 9.5, 9)], [true, false, false, true, false]);
	});

	const program = (pid: number, ppid: number, rssMb: number, cpuSec: number, startedAt = 0): IUsedProcess => {
		const info: IProcessInfo = { pid, ppid, pgid: 1, uid: 1, start: 's', startedAt, exe: `/x/p${pid}`, rss: rssMb * MB, cpuMs: cpuSec * 1000 };
		return { key: `${pid}|s`, info, name: `p${pid}`, command: `p${pid} --x` };
	};

	test('the incident: growth, cores, how long, and that it ended while the command went on', () => {
		const u = new CommandUsage();
		for (let s = 1; s <= 76; s += 3) {
			u.look(s * 1000, [program(10, 1, 50, 0.1), program(11, 10, 100 * s, 6.8 * s)], true);
		}
		assert.strictEqual(Math.round(u.growthPerSec! / MB), 100);
		assert.deepStrictEqual(u.news(24 * GB).map(p => p.pid), [11]);
		u.look(79000, [program(10, 1, 50, 0.1)], true);
		const top = u.programs(24 * GB)[0];
		assert.deepStrictEqual([top.pid, Math.round(top.peakBytes / MB), Math.round(top.growthPerSec! / MB), top.cpuPercent, top.busySeconds, top.busyPercent, top.seconds, top.gone, top.heavy], [11, 7600, 100, 680, 75, 680, 76, true, true]);
		assert.deepStrictEqual([u.news(24 * GB), u.programs(24 * GB, true).map(p => p.pid)], [[], [10]]);
	});

	test('heavy: a quarter of the memory or several cores for over a minute; named once, again when it doubled', () => {
		const at = (mb: number, cores: number, seconds: number) => {
			const u = new CommandUsage();
			for (let s = 0; s <= seconds; s += 3) { u.look(s * 1000, [program(10, 1, mb, cores * s)], true); }
			return u;
		};
		assert.deepStrictEqual([at(5000, 0, 9), at(7000, 0, 9), at(10, 4, 57), at(10, 4, 63), at(10, 1.5, 90)].map(u => u.news(24 * GB).length), [0, 1, 0, 1, 0]);
		const u = at(7000, 0, 9);
		u.told(u.news(24 * GB));
		u.look(12000, [program(10, 1, 9000, 0)], true);
		assert.strictEqual(u.news(24 * GB).length, 0);
		u.look(15000, [program(10, 1, 14000, 0)], true);
		assert.strictEqual(u.news(24 * GB).length, 1);
	});

	test('AI-60: idle: all programs of the command together use almost no CPU for a minute', () => {
		const looks = (cpu: (sec: number) => number, o: { readonly to?: number; readonly gapAt?: number; readonly also?: (sec: number) => IUsedProcess[]; readonly begins?: (sec: number) => boolean } = {}) => {
			const u = new CommandUsage();
			for (let s = 0; s <= (o.to ?? 63); s += 3) { u.look((s + (o.gapAt !== undefined && s >= o.gapAt ? 3600 : 0)) * 1000, [program(10, 1, 100, cpu(s)), ...o.also?.(s) ?? []], true, o.begins?.(s)); }
			return u.idle(24 * GB, 60_000)?.map(p => p.pid);
		};
		assert.deepStrictEqual({
			waits: looks(() => 2),
			aLittle: looks(s => 2 + s * 0.01),
			works: looks(s => s * 0.05),
			workedJustBefore: looks(s => s < 30 ? s : 30),
			tooShort: looks(() => 2, { to: 57 }),
			afterWork: looks(s => s < 30 ? s : 30, { to: 93 }),
			// the computer slept: nobody knows
			gap: looks(() => 2, { gapAt: 30 }),
			// a program that came and was gone before more was known of it
			begins: looks(() => 2, { begins: s => s === 30 }),
			beganLongAgo: looks(() => 2, { begins: s => s === 0 }),
			// many short programs, one after the other
			short: looks(() => 2, { also: s => [program(100 + s, 10, 5, 0.2)] }),
			sleeps: looks(() => 2, { also: () => [{ ...program(11, 10, 1, 0), command: 'sleep 230' }] }),
			sleepsShort: looks(() => 2, { also: () => [{ ...program(11, 10, 1, 0), command: '/bin/sleep 1' }] })
		}, { waits: [10], aLittle: [10], works: undefined, workedJustBefore: undefined, tooShort: undefined, afterWork: [10], gap: undefined, begins: undefined, beganLongAgo: [10], short: undefined, sleeps: undefined, sleepsShort: [10, 11] });
	});

	test('this computer can be read', async function () {
		if (process.platform !== 'darwin' && process.platform !== 'linux') { this.skip(); }
		this.timeout(10000);
		const c = new ComputerReader();
		const m = (await c.memory())!;
		assert.ok(m.total === os.totalmem() && m.available > 0 && m.available <= m.total, JSON.stringify(m));
		const d = (await c.disk(os.tmpdir()))!;
		assert.ok(d.free > 0 && d.free <= d.size);
		const me = (await processReader()!.list()).find(p => p.pid === process.pid)!;
		assert.ok(me.rss! > 10 * MB && me.cpuMs! > 0, JSON.stringify(me));
		if (process.platform === 'darwin') {
			assert.ok((await c.allMemory()).get(process.pid)! > 5 * MB);
		}
	});
});

/** With real programs that take at most 200 MB for a few seconds; the computer's memory and disk are made up. */
suite('CI-263 watching real programs', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let dir: string;
	setup(function () {
		if (process.platform !== 'darwin' && process.platform !== 'linux') { this.skip(); }
		dir = mkdtempSync(join(os.tmpdir(), 'ci263-'));
		// takes 20 MB every 100 ms up to the given size, then waits (30 s at most)
		writeFileSync(join(dir, 'take.js'), `const max=Number(process.argv[2]);const all=[];const t=setInterval(()=>{if(all.length*20>=max){clearInterval(t);return;}all.push(Buffer.alloc(20*1024*1024,1));},100);setTimeout(()=>process.exit(0),30000);`);
	});
	teardown(() => { if (dir) { rmSync(dir, { recursive: true, force: true }); } });

	const node = () => `ELECTRON_RUN_AS_NODE=1 '${process.execPath}'`;
	const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
	function make(computer: IComputerReader, idleMs = 60000) {
		const service = new LocalGitService(new NullLogService());
		(service as unknown as { _started: StartedProcesses })._started = new StartedProcesses(processReader()!, { computer, limits: { everyMs: 300, closeMs: 200, leftoverMs: 300, idleMs } });
		let n = 0;
		const run = (script: string, timeoutMs = 20000): Promise<IGitExecResult> => service.execShell(`op${n++}`, { shell: 'sh', platformShell: true, script, cwd: dir, timeoutMs, follow: { runId: 'r' } });
		return { service, run };
	}
	const disk = async () => ({ size: 1000 * GB, free: 500 * GB });

	test('memory nearly gone: the command that holds much of it is stopped, a small one next to it is not', async function () {
		this.timeout(30000);
		const t = make({ memory: async () => ({ total: 600 * MB, available: 20 * MB }), disk });
		const small = t.run('sleep 6; echo fine');
		const r = await t.run(`${node()} take.js 180; echo after`);
		assert.deepStrictEqual([r.stoppedFor?.why, r.cancelled, r.timedOut, r.stdout], ['memory', undefined, false, '']);
		assert.ok(r.durationMs < 6000 && r.stoppedFor!.usedBytes >= 120 * MB && r.stoppedFor!.programs[0].peakBytes >= 100 * MB, JSON.stringify(r.stoppedFor));
		const s = await small;
		assert.deepStrictEqual([s.stdout, s.stoppedFor], ['fine\n', undefined]);
		await t.service.endCommandRun('r');
	});

	test('AI-60: a program that waits is idle, one that works is not; the end of the run closes both and what they started', async function () {
		this.timeout(30000);
		writeFileSync(join(dir, 'wait.js'), `const c=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore',detached:true});require('fs').writeFileSync('child.txt',String(c.pid));setTimeout(()=>{},60000)`);
		writeFileSync(join(dir, 'work.js'), `const end=Date.now()+60000;(function go(){const t=Date.now()+40;while(Date.now()<t){}if(Date.now()<end){setTimeout(go,60);}})()`);
		const t = make({ memory: async () => ({ total: 600 * MB, available: 300 * MB }), disk }, 3000);
		const waits = t.run(`${node()} wait.js > out.txt 2>&1`);
		const works = t.run(`${node()} work.js > out2.txt 2>&1`);
		const idle = async (id: string) => (await t.service.commandOutput(id))?.idle?.map(p => p.command);
		await timeout(1500);
		assert.deepStrictEqual([await idle('op0'), await idle('op1')], [undefined, undefined], 'not yet a while');
		await timeout(5500);
		const now = [await idle('op0'), await idle('op1')];
		assert.ok(now[0]?.some(c => /wait\.js/.test(c)), JSON.stringify(now));
		assert.strictEqual(now[1], undefined);
		const child = Number(readFileSync(join(dir, 'child.txt'), 'utf8'));
		assert.ok(alive(child));
		await t.service.endCommandRun('r');
		assert.deepStrictEqual([(await waits).cancelled, (await works).cancelled, alive(child), await t.service.commandOutput('op0')], [true, true, false, undefined]);
	});

	test('AI-60: many short programs, one after the other, are work; a loop that only sleeps is not', async function () {
		this.timeout(30000);
		const t = make({ memory: async () => ({ total: 600 * MB, available: 300 * MB }), disk }, 3000);
		writeFileSync(join(dir, 'x.js'), 'let n = 0;');
		const short = t.run(`while :; do ${node()} --check x.js || exit 1; done`);
		const waits = t.run('while :; do test -f never && exit; sleep 1; done');
		await timeout(8000);
		const idle = async (id: string) => (await t.service.commandOutput(id))?.idle?.length;
		const now = [await idle('op0'), await idle('op1')];
		await t.service.endCommandRun('r');
		assert.deepStrictEqual([(await short).cancelled, (await waits).cancelled, now[0], !!now[1]], [true, true, undefined, true]);
	});

	test('the same program with enough memory: not stopped, its use is measured', async function () {
		this.timeout(30000);
		const t = make({ memory: async () => ({ total: 600 * MB, available: 300 * MB }), disk });
		const r = await t.run(`${node()} take.js 180`, 4000);
		assert.deepStrictEqual([r.timedOut, r.stoppedFor], [true, undefined]);
		assert.ok(r.use!.programs[0].heavy && r.use!.programs[0].peakBytes > 180 * MB && r.use!.computerBytes === 600 * MB, JSON.stringify(r.use));
		await t.service.endCommandRun('r');
	});

	test('a program left in the background: named once as heavy, then stopped when memory runs out; others stay', async function () {
		this.timeout(30000);
		let available = 300 * MB;
		const t = make({ memory: async () => ({ total: 600 * MB, available }), disk });
		const left = (await t.run(`${node()} take.js 180 >/dev/null 2>&1 & sleep 0.2`)).stillRunning![0].pid;
		const small = (await t.run('sleep 25 >/dev/null 2>&1 & sleep 0.2')).stillRunning![0].pid;
		const until = async <T>(f: () => Promise<T | undefined>) => { for (let i = 0; i < 80; i++) { const v = await f(); if (v) { return v; } await new Promise(r => setTimeout(r, 100)); } return undefined; };
		const heavy = await until(() => t.service.programNews('r'));
		assert.deepStrictEqual([heavy?.heavy.map(p => p.pid), heavy?.stopped], [[left], []]);
		assert.strictEqual(await t.service.programNews('r'), undefined);
		available = 10 * MB;
		const news = await until(() => t.service.programNews('r'));
		assert.deepStrictEqual([news?.stopped.length, news?.stopped[0].programs[0].pid], [1, left]);
		assert.ok(await until(async () => !alive(left)) && alive(small));
		await t.service.endCommandRun('r');
	});

	test('free disk space lost while a command runs: it is stopped; full before: it is not', async function () {
		this.timeout(30000);
		let free = 50 * GB;
		const t = make({ memory: async () => ({ total: 64 * GB, available: 40 * GB }), disk: async () => ({ size: 1000 * GB, free }) });
		const going = t.run('sleep 20');
		setTimeout(() => { free = GB; }, 1500);
		const r = await going;
		assert.deepStrictEqual([r.stoppedFor?.why, r.stoppedFor?.diskBefore, r.stoppedFor?.diskFree], ['disk', 50 * GB, GB]);
		assert.strictEqual((await t.run('sleep 2; echo ok')).stdout, 'ok\n');
	});

	test('a crash signal and the exit code of one behind it', async function () {
		this.timeout(20000);
		const t = make({ memory: async () => undefined, disk });
		assert.strictEqual((await t.run('kill -KILL $$')).signal, 'SIGKILL');
		const r = await t.run('sh -c \'kill -ABRT $$\'; exit $?');
		assert.deepStrictEqual([r.exitCode, r.signal], [134, undefined]);
	});
});
