/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import { ICommandUse, IProgramUse } from '../common/localGitService.js';
import { IProcessInfo } from './processSnapshot.js';

/*
 * CI-263 (ANYAG-1044): how much memory and CPU the programs of a command use, and when that endangers this computer.
 *
 * Memory: programs are stopped only when BOTH are true at two looks in a row:
 * - this computer is running out: what the system still has available is under 6 % of the memory, or would be within 20 s
 *   at the pace these programs grow (at most 10 % more), or macOS itself reports critical memory pressure;
 * - these programs are a main reason: together they hold at least 20 % of the memory.
 * A big build on a computer with enough memory is never stopped, however much it takes; neither is a small command on a
 * computer that other programs filled.
 * Disk: free space under 1 % of the disk (at least 200 MB, at most 2 GB) AND at least half of that was lost while the
 * command ran: a command on a disk that was full before is not stopped.
 * AI-122: also under 10 GB when at least 5 GB were lost while the command ran.
 * CPU never stops anything. A program is only named (`heavy`) when it holds more than a quarter of the memory or kept two or
 * more cores busy for over a minute.
 * AI-60: the other way round, a command whose programs together use almost no CPU for a minute is `idle`: it may wait for
 * something that never comes. Who runs it decides what that means.
 */

export interface IWatchLimits {
	/** Shares of the computer's memory. */
	readonly low: number;
	readonly part: number;
	readonly maxReserve: number;
	/** How far ahead the growth is counted. */
	readonly aheadSec: number;
	/** ms between two looks: normally, when it gets close, and when only leftovers of earlier commands run. */
	readonly everyMs: number;
	readonly closeMs: number;
	readonly leftoverMs: number;
	/** AI-60: for so long the programs of a command use almost no CPU before it counts as idle. */
	readonly idleMs: number;
}

export const WATCH_LIMITS: IWatchLimits = { low: 0.06, part: 0.2, maxReserve: 0.1, aheadSec: 20, everyMs: 3000, closeMs: 1000, leftoverMs: 10000, idleMs: 60000 };

export interface IMemoryState {
	readonly total: number;
	readonly available: number;
	/** The system itself says that memory is nearly gone. */
	readonly critical?: boolean;
}

export interface IDiskState {
	readonly size: number;
	readonly free: number;
}

export interface IComputerReader {
	memory(): Promise<IMemoryState | undefined>;
	disk(path: string): Promise<IDiskState | undefined>;
	/** macOS: all memory of processes, also what the system compressed (RSS leaves it out). Slow: only asked in need. */
	allMemory?(): Promise<Map<number, number>>;
}

export function memoryDanger(m: IMemoryState, used: number, growthPerSec: number, l: IWatchLimits = WATCH_LIMITS): boolean {
	return used >= m.total * l.part && memoryLow(m, growthPerSec, l);
}

/** The computer is running out of memory, whoever uses it. */
export function memoryLow(m: IMemoryState, growthPerSec: number, l: IWatchLimits = WATCH_LIMITS): boolean {
	return !!m.critical || m.available < m.total * l.low + Math.min(m.total * l.maxReserve, Math.max(0, growthPerSec) * l.aheadSec);
}

const MB = 1024 * 1024;
const GB = 1024 * MB;
/** AI-122: a big disk is stopped at earlier when much went at once: a copy of the whole disk takes 1 GB a second. */
const DISK_LOW = 10 * GB;
const DISK_LOST = 5 * GB;

export function diskLine(size: number): number {
	return Math.min(2048 * MB, Math.max(200 * MB, size / 100));
}

export function diskDanger(before: IDiskState, now: IDiskState): boolean {
	const line = diskLine(now.size);
	const lost = before.free - now.free;
	return now.free < line && lost >= Math.min(line, before.free) / 2 || now.free < DISK_LOW && lost >= DISK_LOST;
}

function run(file: string, args: string[], timeout: number): Promise<string> {
	return new Promise((resolve, reject) => cp.execFile(file, args, { env: { LC_ALL: 'C' }, encoding: 'utf8', timeout, maxBuffer: 4 * MB }, (err, out) => err ? reject(err) : resolve(out)));
}

/** "1936K", "402M+", "7.8G" of top. */
function topSize(text: string): number {
	const m = /^([\d.]+)([BKMGT]?)/.exec(text);
	return m ? Number(m[1]) * 1024 ** Math.max(0, 'BKMGT'.indexOf(m[2] || 'B')) : 0;
}

export class ComputerReader implements IComputerReader {
	async memory(): Promise<IMemoryState | undefined> {
		if (process.platform === 'darwin') {
			// the share the system counts as available, and its own verdict (1 normal, 2 warning, 4 critical)
			const [level, pressure] = (await run('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_level', 'kern.memorystatus_vm_pressure_level'], 2000)).trim().split(/\s+/).map(Number);
			return Number.isFinite(level) ? { total: os.totalmem(), available: os.totalmem() * level / 100, critical: pressure === 4 } : undefined;
		}
		const text = await fs.readFile('/proc/meminfo', 'utf8');
		const kb = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text)?.[1]) * 1024;
		return kb('MemTotal') && Number.isFinite(kb('MemAvailable')) ? { total: kb('MemTotal'), available: kb('MemAvailable') } : undefined;
	}

	async disk(path: string): Promise<IDiskState | undefined> {
		const s = await fs.statfs(path);
		return s.blocks ? { size: s.blocks * s.bsize, free: s.bavail * s.bsize } : undefined;
	}

	async allMemory(): Promise<Map<number, number>> {
		if (process.platform !== 'darwin') {
			return new Map();
		}
		const out = await run('/usr/bin/top', ['-l', '1', '-stats', 'pid,mem'], 4000);
		return new Map([...out.matchAll(/^(\d+)\S*\s+([\d.]+[BKMGT]?)/gm)].map(m => [Number(m[1]), topSize(m[2])]));
	}
}

/** The reader of this computer. In a development build tests can set small numbers instead of the real memory. */
export function computerReader(): IComputerReader {
	const real = new ComputerReader();
	const test = process.env['VSCODE_DEV'] ? /^(\d+)\/(\d+)$/.exec(process.env['ANYAGENT_TEST_MEMORY_MB'] ?? '') : null;
	return test ? { memory: async () => ({ total: Number(test[1]) * MB, available: Number(test[2]) * MB }), disk: p => real.disk(p) } : real;
}

/** A program of a command at a look. */
export interface IUsedProcess {
	readonly key: string;
	readonly info: IProcessInfo;
	readonly name: string;
	readonly command: string;
}

interface ISample {
	readonly at: number;
	readonly rss: number;
	readonly cpuMs: number;
}

interface ITracked {
	process: IUsedProcess;
	readonly samples: ISample[];
	peak: number;
	/** The time it keeps cores busy now, and the longest one. */
	busyFrom?: ISample;
	busy?: { readonly ms: number; readonly percent: number };
	gone?: boolean;
}

/** The time growth and CPU are taken over. */
const GROWTH_MS = 20000;
const GROWTH_MIN_MS = 5000;
const CPU_MS = 30000;
const SAMPLE_EVERY_MS = 500;
/** Programs of one command that are remembered after they ended (a build starts thousands): the biggest. */
const MAX_ENDED = 30;
const MAX_PROGRAMS = 3;
const BUSY_PERCENT = 200;
const HEAVY_BUSY_MS = 60000;
const HEAVY_PART = 1 / 4;
/** AI-60: 100 is one core. */
const IDLE_PERCENT = 3;
/** Between two looks at the most: after a longer gap (the computer slept) nobody knows what was in it. */
const IDLE_GAP_MS = 20000;
const MAX_LOOKS = 200;
const LONG_SLEEP_SEC = 30;

const since = <T extends { readonly at: number }>(list: readonly T[], at: number): T | undefined => list.find(s => s.at >= at);

function growth(samples: readonly { readonly at: number; readonly rss: number }[]): number | undefined {
	const last = samples.at(-1);
	const first = last && since(samples, last.at - GROWTH_MS);
	return first && last.at - first.at >= GROWTH_MIN_MS ? (last.rss - first.rss) * 1000 / (last.at - first.at) : undefined;
}

/** The seconds of a "sleep 230" (0: it is another program). */
function sleepSec(command: string): number {
	const m = /^(?:\S*\/)?sleep\s+(\d+(?:\.\d+)?)([smhd]?)\s*$/.exec(command);
	return m ? Number(m[1]) * ({ m: 60, h: 3600, d: 86400 }[m[2]] ?? 1) : 0;
}

/** What the programs of one command use. */
export class CommandUsage {
	private readonly tracked = new Map<string, ITracked>();
	private total: { readonly at: number; readonly rss: number }[] = [];
	/** AI-60: the CPU time of all programs that were seen, added up. */
	private cpu: { readonly at: number; readonly ms: number }[] = [];
	private cpuMs = 0;
	private readonly named = new Map<number, number>();

	/**
	 * `running`: the command still runs (a program that is missing now ended before it). `begins`: programs came that were not
	 * there at the last look: what they use, and what others used that ended in between, nobody counted, so it is not idle.
	 */
	look(at: number, processes: readonly IUsedProcess[], running: boolean, begins = false): void {
		const last = this.total.at(-1);
		const now = new Set(processes.map(p => p.key));
		const pids = new Set(processes.map(p => p.info.pid));
		for (const [key, t] of this.tracked) {
			if (!now.has(key)) {
				t.gone ??= running && pids.has(t.process.info.ppid);
			}
		}
		const tooSoon = !!last && at - last.at < SAMPLE_EVERY_MS;
		for (const p of processes) {
			let t = this.tracked.get(p.key);
			if (!t) {
				this.tracked.set(p.key, t = { process: p, samples: [], peak: 0 });
			} else if (tooSoon) {
				continue;
			}
			t.process = p;
			const rss = p.info.rss ?? 0;
			t.peak = Math.max(t.peak, rss);
			const sample: ISample = { at, rss, cpuMs: p.info.cpuMs ?? 0 };
			const previous = t.samples.at(-1);
			// (one that is new did all of it since the last look, or it was not known before: then it does not look idle)
			this.cpuMs += Math.max(0, sample.cpuMs - (previous?.cpuMs ?? 0));
			if (previous && (sample.cpuMs - previous.cpuMs) * 100 >= BUSY_PERCENT * (at - previous.at)) {
				t.busyFrom ??= previous;
				const ms = at - t.busyFrom.at;
				if (ms > (t.busy?.ms ?? 0)) {
					t.busy = { ms, percent: (sample.cpuMs - t.busyFrom.cpuMs) * 100 / ms };
				}
			} else {
				t.busyFrom = undefined;
			}
			t.samples.push(sample);
			if (t.samples[0].at < at - 2 * CPU_MS) {
				t.samples.shift();
			}
		}
		if (!tooSoon) {
			const rss = processes.reduce((n, p) => n + (p.info.rss ?? 0), 0);
			this.total = [...this.total.filter(s => s.at >= at - 2 * GROWTH_MS), { at, rss }];
			this.cpu = [...at - (this.cpu.at(-1)?.at ?? at) > IDLE_GAP_MS ? [] : this.cpu.slice(-MAX_LOOKS), { at, ms: this.cpuMs }];
		}
		if (begins) {
			this.cpu = [{ at, ms: this.cpuMs }];
		}
		const ended = [...this.tracked].filter(([key]) => !now.has(key)).sort((a, b) => b[1].peak - a[1].peak);
		ended.slice(MAX_ENDED).forEach(([key]) => this.tracked.delete(key));
	}

	get usedBytes(): number {
		return this.total.at(-1)?.rss ?? 0;
	}

	get pids(): number[] {
		return [...this.tracked.values()].filter(t => t.gone === undefined).map(t => t.process.info.pid);
	}

	get growthPerSec(): number | undefined {
		return growth(this.total);
	}

	/** AI-60: the programs that run now, when all of them together used almost no CPU for `idleMs` (and none only sleeps on purpose). */
	idle(computerBytes: number, idleMs: number): readonly IProgramUse[] | undefined {
		const last = this.cpu.at(-1);
		const first = this.cpu.findLastIndex(s => s.at <= (last?.at ?? 0) - idleMs);
		if (!last || first < 0) {
			return undefined;
		}
		this.cpu.splice(0, first);
		const from = this.cpu[0];
		const now = new Set(this.pids);
		const sleeps = [...this.tracked.values()].some(t => now.has(t.process.info.pid) && sleepSec(t.process.command) >= LONG_SLEEP_SEC);
		return sleeps || (last.ms - from.ms) * 100 >= IDLE_PERCENT * (last.at - from.at) ? undefined : this.programs(computerBytes, true);
	}

	/** The programs with the most memory or CPU. `now`: only those that run at the last look. */
	programs(computerBytes: number, now = false): IProgramUse[] {
		const pids = new Set(now ? this.pids : []);
		const all = this.all(computerBytes).filter(p => !now || pids.has(p.pid));
		const top = (by: (p: IProgramUse) => number) => all.reduce<IProgramUse | undefined>((best, p) => !best || by(p) > by(best) ? p : best, undefined);
		const byMemory = [...all].sort((a, b) => b.peakBytes - a.peakBytes);
		return [...new Set([byMemory[0], top(p => p.busySeconds ?? 0), top(p => p.cpuPercent), ...byMemory])].filter(p => !!p).slice(0, MAX_PROGRAMS);
	}

	private all(computerBytes: number): IProgramUse[] {
		return [...this.tracked.values()].map((t): IProgramUse => {
			const last = t.samples.at(-1)!;
			const age = Math.max(1, last.at - t.process.info.startedAt);
			const ever = last.cpuMs * 100 / age;
			const from = since(t.samples, last.at - CPU_MS)!;
			const lately = last.at - from.at >= 2000 ? (last.cpuMs - from.cpuMs) * 100 / (last.at - from.at) : ever;
			const perSec = growth(t.samples);
			return {
				pid: t.process.info.pid, name: t.process.name, command: t.process.command.slice(0, 2000), peakBytes: t.peak, bytes: last.rss,
				...(perSec !== undefined ? { growthPerSec: Math.round(perSec) } : {}),
				cpuPercent: Math.round(lately), ...(t.busy ? { busySeconds: Math.round(t.busy.ms / 1000), busyPercent: Math.round(t.busy.percent) } : {}),
				...(t.peak > computerBytes * HEAVY_PART || (t.busy?.ms ?? 0) > HEAVY_BUSY_MS ? { heavy: true } : {}),
				seconds: Math.round(age / 1000), ...(t.gone ? { gone: true } : {})
			};
		});
	}

	/** Programs that run now, are heavy, and were not named yet (again when the memory doubled). */
	news(computerBytes: number): IProgramUse[] {
		const now = new Set(this.pids);
		return this.all(computerBytes).filter(p => p.heavy && now.has(p.pid) && !(this.named.get(p.pid)! * 2 > p.peakBytes));
	}

	/** They are told now. */
	told(programs: readonly IProgramUse[]): void {
		programs.filter(p => p.heavy).forEach(p => this.named.set(p.pid, p.peakBytes));
	}

	/** Undefined: nothing was seen of it (it was over before the first look). */
	use(computerBytes: number): ICommandUse | undefined {
		return this.tracked.size ? { computerBytes, programs: this.programs(computerBytes) } : undefined;
	}
}
