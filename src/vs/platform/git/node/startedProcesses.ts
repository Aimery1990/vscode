/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import * as os from 'os';
import { IClosedProcess, ICommandRunEnd, ICommandUse, IComputerStop, IProgramNews, IProgramUse, IRunningProgram, IStartedProcess } from '../common/localGitService.js';
import { envValue, IProcessInfo, IProcessReader } from './processSnapshot.js';
import { CommandUsage, computerReader, diskDanger, IComputerReader, IDiskState, IUsedProcess, IWatchLimits, memoryLow, WATCH_LIMITS } from './resourceWatch.js';

/*
 * CI-257 (ANYAG-1038): which processes the commands of a run started, also those that left the command's process group
 * or lost their parent (a test app whose harness died), and closing them.
 *
 * A process counts as started by a command only with a proof:
 * - the environment it was started with holds the command's own mark (STARTED_BY_ENV), or
 * - it is in the command's process group (or session), as long as that group is known to have lived on, or
 * - it was seen as a child (at any depth) of a process that is proven.
 * A proven process is remembered with its pid AND start time, and both are read again right before any signal.
 * Never touched: AnyAgent (this process and all its parents), apps opened with `open` (the system starts them; they
 * inherit the mark, but have a service name of their own), apps of /Applications, shared background programs (tmux,
 * gpg-agent ...). Not seen: a program whose environment the system hides (macOS: /bin/sh, /bin/sleep ...) that left the
 * group and whose parent was gone before one of the looks during the command. It is left alone.
 *
 * CI-263 (ANYAG-1044): the same looks (one `ps` for all commands together: every 3 s, every second when memory gets low,
 * every 10 s when only leftovers run) tell how much memory and CPU these programs use; what endangers the computer is
 * stopped (the rules: resourceWatch.ts).
 */

/** The mark in a command's environment: "<run>/<command>;" (a run inside a run adds its own behind it). */
export const STARTED_BY_ENV = 'ANYAGENT_STARTED_BY';

/** How long a process has to end by itself after it was asked to. */
const CLOSE_GRACE_MS = 3000;
/** After a command ended, processes that are just ending get this long before they count as left behind. */
const SETTLE_MS = 300;
/** The first look at the programs of a command. */
const FIRST_LOOK_MS = 1000;
/** A list of all processes this new serves the next look too (several runs at once). */
const SHARED_LIST_MS = 300;
/** After something was stopped, its memory gets this long to come back before anything else is stopped. */
const STOP_PAUSE_MS = 5000;
/** The slow way to read memory (IComputerReader.allMemory) is used at most this often. */
const ALL_MEMORY_EVERY_MS = 10000;

/** Programs that serve the whole login session, whoever started them first. */
const SHARED_PROGRAMS = new Set(['tmux', 'screen', 'gpg-agent', 'keyboxd', 'dirmngr', 'scdaemon', 'ssh-agent', 'watchman', 'adb']);

interface IKnown {
	readonly info: IProcessInfo;
	readonly command: string;
	readonly commandId: string;
	readonly kept?: 'app' | 'shared';
}

interface ICommandState {
	rootPid?: number;
	/** When the command's shell ended. */
	exitedAt?: number;
	running: boolean;
	readonly opensApps: boolean;
	readonly usage: CommandUsage;
	/** AI-60: its programs at the last look, also those nothing more could be read of. */
	seen: ReadonlySet<string>;
	/** CI-263: the command's own process (often the program itself: a shell is replaced by its last command). */
	root?: { readonly key: string; readonly exe: string; readonly command: string };
	readonly disks: Map<string, IDiskState>;
	/** Stops the command while it runs. */
	readonly stop?: () => void;
	stopped?: IComputerStop;
}

interface IRunState {
	readonly id: string;
	readonly startedAt: number;
	readonly commands: Map<string, ICommandState>;
	known: Map<string, IKnown>;
	queue: Promise<unknown>;
	ended?: boolean;
	/** CI-263: leftovers that were stopped, not told yet. */
	stoppedEarlier: IComputerStop[];
}

/** One command that is being followed. */
export interface IFollowedCommand {
	/** Environment the command gets (its mark). */
	readonly env: Readonly<Record<string, string>>;
	/** The command's shell was started. */
	started(pid: number): void;
	/** The command's shell ended (its output may still be open). */
	exited(): void;
	/** Looks at the tree once more, before the command is killed (at most 500 ms). */
	beforeKill(): Promise<void>;
	/** The command was killed: closes what it started outside its process group. */
	killed(): void;
	/** AI-60: see ICommandOutputSoFar.idle. */
	idle(): readonly IProgramUse[] | undefined;
	/** The command ended: what it left running, or (after a kill) what was closed; CI-263: what it used and why it was stopped. */
	ended(): Promise<{ readonly stillRunning: IStartedProcess[]; readonly closed: IClosedProcess[]; readonly use?: ICommandUse; readonly stoppedFor?: IComputerStop }>;
}

export interface IStartedProcessesOptions {
	readonly signal?: (pid: number, signal: NodeJS.Signals) => void;
	readonly graceMs?: number;
	readonly settleMs?: number;
	readonly onError?: (message: string) => void;
	readonly uid?: number;
	readonly pid?: number;
	readonly platform?: NodeJS.Platform;
	readonly env?: Readonly<Record<string, string | undefined>>;
	readonly home?: string;
	/** CI-263 */
	readonly computer?: IComputerReader;
	readonly limits?: Partial<IWatchLimits>;
}

const keyOf = (p: IProcessInfo) => `${p.pid}|${p.start}`;
/** The app a program belongs to: its (outermost) .app folder, else the folder it is in. */
const appOf = (exe: string) => /^.*?\.app(?=\/)/.exec(exe)?.[0] ?? exe.replace(/\/[^/]*$/, '');
const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const baseName = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path;

export class StartedProcesses {
	private readonly runs = new Map<string, IRunState>();
	private readonly signal: (pid: number, signal: NodeJS.Signals) => void;
	private readonly platform: NodeJS.Platform;
	private readonly env: Readonly<Record<string, string | undefined>>;
	private readonly computer: IComputerReader;
	private readonly limits: IWatchLimits;
	private timer: { readonly handle: ReturnType<typeof setTimeout>; readonly at: number } | undefined;
	private looking = false;
	private lastList: { readonly at: number; readonly list: Promise<IProcessInfo[]> } | undefined;
	private computerBytes = os.totalmem();
	private dangerLooks = 0;
	private noStopBefore = 0;
	private lastAllMemory = 0;

	constructor(private readonly reader: IProcessReader, private readonly options: IStartedProcessesOptions = {}) {
		this.signal = options.signal ?? ((pid, s) => { process.kill(pid, s); });
		this.platform = options.platform ?? process.platform;
		this.env = options.env ?? process.env;
		this.computer = options.computer ?? computerReader();
		this.limits = { ...WATCH_LIMITS, ...options.limits };
	}

	/** Follows one command of run `runId`. `stop`: stops it when it endangers the computer (`cwd`: a disk it writes to). */
	follow(runId: string, commandId: string, script: string, o: { readonly cwd?: string; readonly stop?: () => void } = {}): IFollowedCommand {
		let run = this.runs.get(runId);
		if (!run) {
			run = { id: runId, startedAt: Date.now(), commands: new Map(), known: new Map(), queue: Promise.resolve(), stoppedEarlier: [] };
			this.runs.set(runId, run);
		}
		const r = run;
		// Linux: xdg-open starts the user's browser or viewer as its own child: such a command's leftovers are not closed
		const state: ICommandState = { running: true, usage: new CommandUsage(), seen: new Set(), disks: new Map(), ...(o.stop ? { stop: o.stop } : {}), opensApps: this.platform === 'linux' && /(?:^|[\s;&|(/])(?:xdg-open|gio\s+(?:open|launch)|gnome-open|kde-open5?|exo-open|sensible-browser|x-www-browser)\b/.test(script) };
		r.commands.set(commandId, state);
		let closing: Promise<IClosedProcess[]> | undefined;
		const close = () => closing ??= this.close(r, k => k.commandId === commandId);
		return {
			env: { [STARTED_BY_ENV]: `${this.env[STARTED_BY_ENV] ?? ''}${runId}/${commandId};` },
			started: pid => {
				state.rootPid = pid;
				for (const path of o.cwd ? [o.cwd, os.tmpdir()] : []) {
					this.computer.disk(path).then(d => { if (d) { state.disks.set(path, d); } }, () => undefined);
				}
				this.lookIn(FIRST_LOOK_MS);
			},
			exited: () => { state.exitedAt ??= Date.now(); },
			beforeKill: () => Promise.race([this.refresh(r, true).then(() => undefined), wait(500)]),
			killed: () => { close().catch(() => undefined); },
			idle: () => state.running && state.exitedAt === undefined ? state.usage.idle(this.computerBytes, this.limits.idleMs) : undefined,
			ended: async () => {
				const mine = () => [...r.known.values()].filter(k => k.commandId === commandId);
				let closed: IClosedProcess[] = [];
				try {
					await this.refresh(r, true);
					state.running = false;
					if (closing) {
						closed = await closing;
						// started while the first ones were being closed
						closed = [...closed, ...await this.close(r, k => k.commandId === commandId)];
					} else if (mine().length) {
						await wait(this.options.settleMs ?? SETTLE_MS);
						await this.refresh(r, true);
					}
				} finally {
					state.running = false;
				}
				if (!mine().length) {
					r.commands.delete(commandId);
				} else {
					this.lookIn(this.limits.leftoverMs);
				}
				const use = state.usage.use(this.computerBytes);
				state.usage.told(use?.programs ?? []);
				return { stillRunning: this.describe(mine()), closed, ...(use ? { use } : {}), ...(state.stopped ? { stoppedFor: state.stopped } : {}) };
			}
		};
	}

	/** CI-263: see ILocalGitService.programNews. */
	news(runId: string): IProgramNews | undefined {
		const run = this.runs.get(runId);
		const stopped = run?.stoppedEarlier.splice(0) ?? [];
		const heavy = [...run?.commands.values() ?? []].filter(c => !c.stopped).flatMap(c => {
			const programs = c.usage.news(this.computerBytes);
			c.usage.told(programs);
			return programs;
		});
		return stopped.length || heavy.length ? { stopped, heavy, computerBytes: this.computerBytes } : undefined;
	}

	/** CI-263: the next look at the latest in `ms`. */
	private lookIn(ms: number): void {
		const at = Date.now() + ms;
		if (this.looking || (this.timer && this.timer.at <= at)) {
			return; // (a look that is going on plans the next one itself)
		}
		clearTimeout(this.timer?.handle);
		const handle = setTimeout(() => {
			this.timer = undefined;
			this.look().catch(err => this.options.onError?.(`Could not look at the processes: ${err instanceof Error ? err.message : String(err)}`));
		}, ms);
		(handle as Partial<NodeJS.Timeout>).unref?.(); // (never keeps the process alive)
		this.timer = { handle, at };
	}

	/** Runs with a command or a leftover that is watched. */
	private active(): IRunState[] {
		return [...this.runs.values()].filter(r => !r.ended && ([...r.commands.values()].some(c => c.running && c.rootPid !== undefined) || [...r.known.values()].some(k => !k.kept)));
	}

	private async look(): Promise<void> {
		this.looking = true;
		let close = false;
		try {
			await Promise.all(this.active().map(r => this.refresh(r, false)));
			close = await this.check(this.active());
		} finally {
			this.looking = false;
			const left = this.active();
			if (left.length) {
				const running = left.some(r => [...r.commands.values()].some(c => c.running));
				this.lookIn(close ? this.limits.closeMs : running ? this.limits.everyMs : this.limits.leftoverMs);
			}
		}
	}

	/** CI-263: stops what endangers this computer; true: it gets close, so the next look comes soon. */
	private async check(runs: readonly IRunState[]): Promise<boolean> {
		const memory = await this.computer.memory().catch(() => undefined);
		let close = false;
		if (memory && runs.length) {
			this.computerBytes = memory.total;
			const sizes = runs.map(run => {
				const commands = [...run.commands].filter(([, c]) => !c.stopped);
				return { run, commands, used: commands.reduce((n, [, c]) => n + c.usage.usedBytes, 0), growth: commands.reduce((n, [, c]) => n + (c.usage.growthPerSec ?? 0), 0) };
			});
			let worst = sizes.reduce((best, s) => s.used > best.used ? s : best);
			const low = memoryLow(memory, worst.growth, this.limits);
			const part = memory.total * this.limits.part;
			let slow = false;
			if (low && worst.used < part && worst.used >= part / 4 && this.computer.allMemory && Date.now() - this.lastAllMemory > ALL_MEMORY_EVERY_MS) {
				// the system may have compressed much of it already: RSS does not count that
				this.lastAllMemory = Date.now();
				const all = await this.computer.allMemory().catch(() => new Map<number, number>());
				worst = { ...worst, used: Math.max(worst.used, worst.commands.flatMap(([, c]) => c.usage.pids).reduce((n, pid) => n + (all.get(pid) ?? 0), 0)) };
				slow = true;
			}
			const danger = low && worst.used >= part;
			// (the slow look took a while and is not repeated soon: it counts twice)
			this.dangerLooks = danger ? this.dangerLooks + (slow ? 2 : 1) : 0;
			close = low || memory.available < memory.total / 4;
			if (this.dangerLooks >= 2 && Date.now() >= this.noStopBefore) {
				this.dangerLooks = 0;
				this.noStopBefore = Date.now() + STOP_PAUSE_MS;
				const [commandId, c] = worst.commands.reduce((best, x) => x[1].usage.usedBytes > best[1].usage.usedBytes ? x : best);
				const growth = c.usage.growthPerSec;
				this.stop(worst.run, commandId, c, { why: 'memory', usedBytes: worst.commands.length === 1 ? worst.used : c.usage.usedBytes, ...(growth !== undefined ? { growthPerSec: Math.round(growth) } : {}), computerBytes: memory.total, availableBytes: memory.available, programs: c.usage.programs(memory.total, true) });
			}
		}
		for (const run of runs) {
			for (const [commandId, c] of run.commands) {
				for (const [path, before] of c.disks) {
					const now = c.running && !c.stopped ? await this.computer.disk(path).catch(() => undefined) : undefined;
					if (now && diskDanger(before, now) && c.running && !c.stopped) {
						this.stop(run, commandId, c, { why: 'disk', usedBytes: c.usage.usedBytes, computerBytes: this.computerBytes, availableBytes: memory?.available ?? 0, diskBefore: before.free, diskFree: now.free, programs: c.usage.programs(this.computerBytes, true) });
					}
				}
			}
		}
		return close;
	}

	private stop(run: IRunState, commandId: string, c: ICommandState, why: IComputerStop): void {
		c.stopped = why;
		this.options.onError?.(`Stopped ${c.running ? 'a command' : 'what a command left running'}, because the ${why.why} of this computer was nearly used up: ${why.programs.map(p => `${p.name} (${p.pid}, ${Math.round(p.bytes / 1048576)} MB)`).join(', ')}.`);
		if (c.running && c.stop) {
			c.stop();
		} else {
			run.stoppedEarlier.push(why);
			this.close(run, k => k.commandId === commandId).catch(() => undefined);
		}
	}

	private listNow(deep: boolean): Promise<IProcessInfo[]> {
		if (!deep && this.lastList && Date.now() - this.lastList.at < SHARED_LIST_MS) {
			return this.lastList.list;
		}
		const list = this.reader.list();
		this.lastList = { at: Date.now(), list };
		return list;
	}

	/** Forgets a run without closing anything (Agent Central: what its commands start stays open). */
	forget(runId: string): void {
		this.runs.delete(runId);
	}

	/** The run is over: closes what its commands left running. */
	async endRun(runId: string): Promise<ICommandRunEnd> {
		const run = this.runs.get(runId);
		if (!run || run.ended) {
			return { closed: [], stillRunning: [] };
		}
		run.ended = true;
		try {
			const news = this.news(runId);
			const closed = await this.close(run, () => true);
			return { closed, stillRunning: this.describe([...run.known.values()]), ...(news ? { news } : {}) };
		} finally {
			this.runs.delete(runId);
		}
	}

	/** CI-265: the programs that run now and whose they are, for run `runId`. Rejects when they cannot be read. */
	async programs(runId: string): Promise<IRunningProgram[]> {
		const run = this.runs.get(runId);
		if (run && !await this.refresh(run, true)) {
			throw new Error('The running programs could not be read.');
		}
		const list = await this.reader.list();
		const details = await this.reader.details(list.map(p => p.pid));
		// a command line that could not be read just now ("(zsh)"): once more
		const unread = list.filter(p => /^\(.*\)$/.test(details.get(p.pid)?.command ?? '()')).map(p => p.pid);
		if (unread.length) {
			await wait(100);
			(await this.reader.details(unread)).forEach((d, pid) => details.set(pid, d));
		}
		const byPid = new Map(list.map(p => [p.pid, p]));
		const self = this.options.pid ?? process.pid;
		const mine = run ? this.ownKeys(run, byPid) : new Set<string>();
		const above = new Set<number>([0, 1, self]);
		for (let p = byPid.get(byPid.get(self)?.ppid ?? 0); p && !above.has(p.pid); p = byPid.get(p.ppid)) {
			above.add(p.pid);
		}
		// the same app, or another AnyAgent (the installed one while a development build runs)
		const home = appOf(byPid.get(self)?.exe ?? process.execPath);
		const bundle = /\/([^/]+\.app)$/.exec(home)?.[1];
		const isApp = (p: IProcessInfo) => appOf(p.exe) === home || (!!bundle && bundle !== 'Electron.app' && appOf(p.exe).endsWith(`/${bundle}`));
		const partOfAnyAgent = (p: IProcessInfo): boolean => {
			const parent = byPid.get(p.ppid);
			// also what it started itself: the shell of a terminal, a language server (not what a person runs in that terminal)
			return above.has(p.pid) || isApp(p) || (!!parent && isApp(parent));
		};
		const isHelper = (p: IProcessInfo): boolean => {
			const parent = byPid.get(p.ppid);
			return !!parent && appOf(parent.exe) === appOf(p.exe) && /\s--type=/.test(details.get(p.pid)?.command ?? '');
		};
		return list.map((p): IRunningProgram => ({
			pid: p.pid, ppid: p.ppid, pgid: p.pgid, start: p.start, name: baseName(p.exe), command: details.get(p.pid)?.command ?? p.exe, ...(isHelper(p) ? { helper: true } : {}),
			of: !above.has(p.pid) && mine.has(keyOf(p)) ? 'run' : partOfAnyAgent(p) ? 'anyagent' : 'other'
		}));
	}

	/** Programs that are proven to be the run's, for closing them on purpose. */
	private ownKeys(run: IRunState, byPid: ReadonlyMap<number, IProcessInfo>): Set<string> {
		// an app the system opened for the run is the run's (it holds its mark); an installed app or a shared program is not
		const mine = new Set([...run.known.values()].filter(k => !k.kept || (k.kept === 'app' && this.platform === 'darwin' && !this.isInstalledApp(k.info))).map(k => keyOf(k.info)));
		for (const c of run.commands.values()) {
			const root = c.exitedAt === undefined && c.rootPid !== undefined ? byPid.get(c.rootPid) : undefined;
			if (root) {
				mine.add(keyOf(root));
			}
		}
		return mine;
	}

	/** CI-265: see ILocalGitService.closePrograms. */
	async closeByNumber(runId: string, programs: readonly { readonly pid: number; readonly start: string }[], signal: string): Promise<number[]> {
		const run = this.runs.get(runId);
		if (!run || !/^SIG[A-Z]+$/.test(signal) || !await this.refresh(run, true)) {
			return [];
		}
		const now = async () => new Map((await this.reader.list()).map(p => [p.pid, p]));
		const byPid = await now();
		const mine = this.ownKeys(run, byPid);
		const asked = programs.filter(p => byPid.get(p.pid)?.start === p.start && mine.has(keyOf(byPid.get(p.pid)!)));
		for (const p of asked) {
			try {
				this.signal(p.pid, signal as NodeJS.Signals);
			} catch { /* it ended just now */ }
		}
		const gone = async () => { const list = await now(); return asked.filter(p => list.get(p.pid)?.start !== p.start).map(p => p.pid); };
		let ended = await gone();
		for (let i = 0; i < 10 && ended.length < asked.length; i++) {
			await wait(200);
			ended = await gone();
		}
		return ended;
	}

	private isInstalledApp(p: IProcessInfo): boolean {
		return ['/Applications/', '/System/Applications/', `${this.options.home ?? os.homedir()}/Applications/`].some(f => p.exe.startsWith(f));
	}

	/** Reads the processes again; `deep`: also the marks of processes without a known parent. False: could not be read. */
	private refresh(run: IRunState, deep: boolean): Promise<boolean> {
		const next = run.queue.then(async () => {
			try {
				await this.refreshNow(run, deep);
				return true;
			} catch (err) {
				this.options.onError?.(`Could not read the processes: ${err instanceof Error ? err.message : String(err)}`);
				return false;
			}
		});
		run.queue = next;
		return next;
	}

	private async refreshNow(run: IRunState, deep: boolean): Promise<void> {
		const list = await this.listNow(deep);
		const uid = this.options.uid ?? process.getuid?.();
		const byPid = new Map(list.map(p => [p.pid, p]));
		// AnyAgent itself and everything above it is never one of them
		const own = new Set<number>();
		for (let p = byPid.get(this.options.pid ?? process.pid); p && !own.has(p.pid); p = byPid.get(p.ppid)) {
			own.add(p.pid);
		}
		own.add(this.options.pid ?? process.pid).add(0).add(1);
		const proven = new Map<number, { commandId: string; kept?: 'app' | 'shared' }>();
		const roots = new Set<number>();
		for (const k of run.known.values()) {
			if (byPid.get(k.info.pid)?.start === k.info.start) {
				proven.set(k.info.pid, k);
			}
		}
		for (const [commandId, c] of run.commands) {
			const pid = c.rootPid;
			if (pid === undefined) {
				continue;
			}
			const inGroup = (p: IProcessInfo) => p.pgid === pid || p.sid === pid;
			// the shell's number can be given to another program after it ended: only what started before that counts, or
			// while a known member of the group lives (then the number is still taken)
			const before = (p: IProcessInfo) => c.exitedAt === undefined || p.startedAt <= c.exitedAt;
			const root = byPid.get(pid);
			if (root && c.exitedAt === undefined && !own.has(pid)) {
				roots.add(pid);
				proven.set(pid, { commandId });
			}
			const lives = [...run.known.values()].some(k => k.commandId === commandId && inGroup(k.info) && proven.has(k.info.pid));
			list.filter(p => inGroup(p) && (lives || before(p)) && !own.has(p.pid) && !proven.has(p.pid)).forEach(p => proven.set(p.pid, { commandId }));
		}
		const children = new Map<number, IProcessInfo[]>();
		for (const p of list) {
			children.set(p.ppid, [...(children.get(p.ppid) ?? []), p]);
		}
		const addChildren = () => {
			const todo = [...proven.keys()];
			for (let pid = todo.pop(); pid !== undefined; pid = todo.pop()) {
				for (const c of children.get(pid) ?? []) {
					const from = proven.get(pid)!;
					if (!own.has(c.pid) && (!proven.has(c.pid) || (from.kept && !proven.get(c.pid)!.kept))) {
						proven.set(c.pid, { commandId: from.commandId, ...(from.kept ? { kept: from.kept } : {}) });
						todo.push(c.pid);
					}
				}
			}
		};
		addChildren();
		const mark = `${run.id}/`;
		const unknown = deep ? list.filter(p => p.uid === uid && !own.has(p.pid) && !proven.has(p.pid) && p.startedAt >= run.startedAt - 2000) : [];
		const fresh = [...proven.keys()].map(pid => byPid.get(pid)!).filter(p => !roots.has(p.pid) && !run.known.has(keyOf(p)));
		// CI-263: what the command's own process is now
		const newRoots = [...run.commands.values()].flatMap(c => {
			const p = c.rootPid !== undefined && roots.has(c.rootPid) ? byPid.get(c.rootPid)! : undefined;
			return p && (c.root?.key !== keyOf(p) || c.root.exe !== p.exe) ? [{ c, p }] : [];
		});
		const details = await this.reader.details([...unknown, ...fresh, ...newRoots.map(x => x.p)].map(p => p.pid));
		newRoots.forEach(({ c, p }) => { c.root = { key: keyOf(p), exe: p.exe, command: details.get(p.pid)?.command ?? baseName(p.exe) }; });
		for (const p of unknown) {
			const env = details.get(p.pid)?.env;
			const mine = envValue(env, STARTED_BY_ENV)?.split(';').find(m => m.startsWith(mark));
			if (mine) {
				proven.set(p.pid, { commandId: mine.slice(mark.length), ...(this.openedByTheSystem(env) ? { kept: 'app' as const } : {}) });
			}
		}
		for (const [pid, v] of proven) {
			const p = byPid.get(pid)!;
			if (!v.kept && !roots.has(pid) && !run.known.has(keyOf(p))) {
				const kept = this.keep(p, details.get(pid)?.command ?? '', run.commands.get(v.commandId));
				if (kept) {
					proven.set(pid, { ...v, kept });
				}
			}
		}
		addChildren();
		const missing = [...proven.keys()].filter(pid => !details.has(pid) && !roots.has(pid) && !run.known.has(keyOf(byPid.get(pid)!)));
		for (const [pid, d] of await this.reader.details(missing)) {
			details.set(pid, d);
		}
		const known = new Map<string, IKnown>();
		for (const [pid, v] of proven) {
			const info = byPid.get(pid)!;
			if (roots.has(pid) || (uid !== undefined && info.uid !== uid)) {
				continue;
			}
			const command = details.get(pid)?.command ?? run.known.get(keyOf(info))?.command;
			if (command === undefined) {
				continue; // it ended between the two looks
			}
			known.set(keyOf(info), { info, command, commandId: v.commandId, ...(v.kept ? { kept: v.kept } : {}) });
		}
		run.known = known;
		for (const [commandId, c] of run.commands) {
			const used = [...known.values()].filter(k => k.commandId === commandId && !k.kept).map((k): IUsedProcess => ({ key: keyOf(k.info), info: k.info, name: baseName(k.info.exe), command: k.command }));
			if (c.root && c.rootPid !== undefined && roots.has(c.rootPid)) {
				used.push({ key: c.root.key, info: byPid.get(c.rootPid)!, name: baseName(c.root.exe), command: c.root.command });
			}
			const all = [...proven].filter(([, v]) => v.commandId === commandId && !v.kept).map(([pid]) => byPid.get(pid)!);
			// (a loop that waits starts a "sleep" each time)
			const begins = all.some(p => (!c.seen.has(keyOf(p)) && baseName(p.exe) !== 'sleep') || (uid !== undefined && p.uid !== uid));
			c.seen = new Set(all.map(keyOf));
			c.usage.look(Date.now(), used, c.exitedAt === undefined, begins);
		}
	}

	/** An app the system started for `open` (macOS) / a desktop launcher (Linux): it has a launch name of its own. */
	private openedByTheSystem(env: string | undefined): boolean {
		return ['XPC_SERVICE_NAME', 'GIO_LAUNCHED_DESKTOP_FILE'].some(name => {
			const v = envValue(env, name);
			return v !== undefined && v !== '0' && v !== this.env[name]?.split(/\s/)[0];
		});
	}

	/** Why a started process is left open although it is the command's: when in doubt it is the user's. */
	private keep(p: IProcessInfo, command: string, state: ICommandState | undefined): 'app' | 'shared' | undefined {
		const name = baseName(p.exe).toLowerCase();
		if (SHARED_PROGRAMS.has(name) || /^(?:ssh: .*\[mux\]|tmux: server)/.test(command) || (name === 'git' && /fsmonitor--daemon|credential-cache--daemon/.test(command))) {
			return 'shared';
		}
		const installed = this.isInstalledApp(p) && /^[^.]*(?:\.(?!app\/)[^.]*)*\.app\/Contents\/MacOS\/[^/]+$/.test(p.exe);
		if (installed && !/\s--(?:headless|user-data-dir|remote-debugging-port|remote-debugging-pipe|enable-automation)\b/.test(command)) {
			return 'app';
		}
		return state?.opensApps ? 'app' : undefined;
	}

	/** Asks the processes to end (the topmost ones first), and ends by force what is still there after the grace time. */
	private async close(run: IRunState, which: (k: IKnown) => boolean): Promise<IClosedProcess[]> {
		const asked = new Map<string, IKnown>();
		const forced = new Set<string>();
		const seen = new Map<string, IKnown>();
		const grace = this.options.graceMs ?? CLOSE_GRACE_MS;
		const started = Date.now();
		for (let step = 0; ; step++) {
			if (!await this.refresh(run, true)) {
				break; // nothing is signalled that was not just seen
			}
			const live = [...run.known.entries()].filter(([, k]) => !k.kept && which(k));
			if (!live.length || Date.now() - started > grace * 2 + 1000) {
				break;
			}
			live.forEach(([key, k]) => seen.set(key, k));
			const force = Date.now() - started >= grace;
			const pids = new Set(live.map(([, k]) => k.info.pid));
			for (const [key, k] of live) {
				if (force ? forced.has(key) : asked.has(key) || pids.has(k.info.ppid)) {
					continue; // a child is asked only when its parent is gone: most programs end their own children
				}
				try {
					this.signal(k.info.pid, force ? 'SIGKILL' : 'SIGTERM');
				} catch { /* it ended just now */ }
				asked.set(key, k);
				if (force) {
					forced.add(key);
				}
			}
			await wait(step < 3 ? 100 : 300);
		}
		const gone = [...seen.entries()].filter(([key]) => !run.known.has(key));
		return group(gone.map(([, k]) => k)).map(g => ({ ...g.process, ...(gone.some(([key, k]) => forced.has(key) && (k === g.top || g.members.includes(k))) ? { forced: true } : {}) }));
	}

	private describe(list: readonly IKnown[]): IStartedProcess[] {
		return group(list).map(g => g.process);
	}
}

/** The topmost processes, each with the number of its children (an app and its helpers are one entry). */
function group(list: readonly IKnown[]): { readonly top: IKnown; readonly members: IKnown[]; readonly process: IStartedProcess }[] {
	const byPid = new Map(list.map(k => [k.info.pid, k]));
	const topOf = (k: IKnown): IKnown => {
		const seen = new Set<IKnown>();
		for (let up = byPid.get(k.info.ppid); up && !seen.has(up); up = byPid.get(k.info.ppid)) {
			seen.add(up);
			k = up;
		}
		return k;
	};
	const groups = new Map<IKnown, IKnown[]>();
	for (const k of list) {
		const top = topOf(k);
		groups.set(top, [...(groups.get(top) ?? []), ...(top === k ? [] : [k])]);
	}
	return [...groups].map(([top, members]) => ({
		top, members,
		process: { pid: top.info.pid, name: baseName(top.info.exe), command: top.command.slice(0, 2000), startedAt: top.info.startedAt, ...(members.length ? { children: members.length } : {}), ...(top.kept ? { kept: top.kept } : {}) }
	})).sort((a, b) => a.process.startedAt - b.process.startedAt || a.process.pid - b.process.pid);
}
