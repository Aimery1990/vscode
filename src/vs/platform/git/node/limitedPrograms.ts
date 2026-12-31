/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import { basename, dirname, join, resolve } from '../../../base/common/path.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { IGitExecResult, IGitLockLeft } from '../common/localGitService.js';
import { blockedPathsInOutput, closedListsOf, IBlockedAction, IGitLockStep, INSIDE_LIMIT_ENV, runsLater, IResolvedWriteLimit, isInOrAt, IWriteLimit, mayWrite, readLockReport, readReport, tagOfReport, TOOL_CACHE_FOLDERS, USER_CACHE_FOLDERS, writeLimitProfile } from '../common/writeLimit.js';

/*
 * CI-276 (ANYAG-1093): puts the write limit of an AI run (common/writeLimit.ts) on a program, macOS only: the program is
 * started through `sandbox-exec`, which holds it and everything it starts to the profile. What the system stopped is read
 * from the system's own reports in the log (each command has its own tag), not from the words of the program.
 */

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
const TAG_PREFIX = 'ANYAGENT_LIMIT_';

/** The real path (the system's: names as they are on the disk, upper and lower case too); of what does not exist yet: that of its nearest folder that does. */
async function realOf(path: string): Promise<string> {
	let rest: string[] = [];
	for (let cur = resolve(path); ; cur = dirname(cur)) {
		try {
			return join(await fs.realpath(cur), ...rest);
		} catch {
			if (dirname(cur) === cur) {
				return resolve(path);
			}
			rest = [basename(cur), ...rest];
		}
	}
}

/**
 * The real path of a folder that may be changed; undefined when a link on the way lies where the AI's programs can write:
 * they could have put it there to open another place.
 */
async function realOfChangeable(path: string, openTo: (link: string) => boolean): Promise<string | undefined> {
	let real = '/';
	for (const part of resolve(path).split('/').filter(Boolean)) {
		const next = join(real, part);
		let isLink = false;
		try {
			isLink = (await fs.lstat(next)).isSymbolicLink();
		} catch { /* not there yet */ }
		if (isLink && openTo(next)) {
			return undefined;
		}
		real = isLink ? await realOf(next) : next;
	}
	return realOf(real);
}

/**
 * For a folder that is a git worktree or a submodule: what a commit in it needs in the repository it belongs to. Only when
 * that repository names this folder too: a `.git` file alone can be written by anyone.
 */
export async function gitPlacesOf(folder: string): Promise<{ readonly allow: string[]; readonly deny: string[] } | undefined> {
	try {
		const link = join(folder, '.git');
		if (!(await fs.lstat(link)).isFile()) {
			return undefined;
		}
		const at = /^gitdir:\s*(.+?)\s*$/m.exec(await fs.readFile(link, 'utf8'))?.[1];
		if (!at) {
			return undefined;
		}
		const own = await fs.realpath(resolve(folder, at));
		const closedIn = (dir: string) => ['hooks', 'config', 'config.lock', 'config.worktree', 'config.worktree.lock', 'commondir', 'gitdir'].map(n => join(dir, n));
		const common = await fs.readFile(join(own, 'commondir'), 'utf8').then(t => fs.realpath(resolve(own, t.trim())), () => undefined);
		if (!common) {
			const tree = /^\s*worktree\s*=\s*"?(.+?)"?\s*$/m.exec(await fs.readFile(join(own, 'config'), 'utf8'))?.[1];
			return tree && await fs.realpath(resolve(own, tree)) === folder ? { allow: [own], deny: closedIn(own) } : undefined;
		}
		const back = (await fs.readFile(join(own, 'gitdir'), 'utf8')).trim();
		if (dirname(await fs.realpath(resolve(own, back))) !== folder || own !== join(common, 'worktrees', basename(own))) {
			return undefined;
		}
		return {
			allow: [own, ...['objects', 'refs', 'logs', 'packed-refs', 'packed-refs.lock', 'packed-refs.new', 'gc.pid', 'gc.pid.lock', 'gc.log', 'gc.log.lock'].map(n => join(common, n))],
			deny: [...closedIn(own), ...closedIn(common)]
		};
	} catch {
		return undefined;
	}
}

/** CI-281: a git lock a limited program made and did not take away, and when (ms). */
export interface IGitLockMade extends IGitLockStep {
	readonly at: number;
}

/** How far the time on the file may be from that of the system's report about making it. */
const SAME_MOMENT_MS = 250;

function isRunning(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code !== 'ESRCH';
	}
}

/** Whether a program has the file open; undefined: cannot be told. */
function isOpen(path: string): Promise<boolean | undefined> {
	return new Promise(done => cp.execFile('/usr/sbin/lsof', ['-t', '--', path], { timeout: 5000 }, (err, out, stderr) => {
		done(out.trim() ? true : err && err.code === 1 && !err.killed && !stderr.trim() ? false : undefined);
	}));
}

/**
 * CI-281: takes away the lock a stopped git command left, so the next one can run. Only when it is certainly its own: the
 * system reported that this command made it, the file is from that very moment, the git that made it has ended, and no
 * program has it open. True: it is gone; false: it stays.
 */
export async function removeOwnLock(lock: IGitLockMade): Promise<boolean> {
	try {
		const same = async () => {
			const s = await fs.lstat(lock.path);
			return s.isFile() && Math.abs(s.birthtimeMs - lock.at) <= SAME_MOMENT_MS && await fs.realpath(lock.path) === lock.path ? s.ino : undefined;
		};
		const before = await same();
		if (before === undefined || isRunning(lock.pid) || await isOpen(lock.path) !== false || await same() !== before) {
			return false;
		}
		await fs.unlink(lock.path);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === 'ENOENT';
	}
}

async function madeSince(path: string, since: number): Promise<boolean> {
	return fs.lstat(path).then(s => s.birthtimeMs >= since, () => false);
}

/** The `index.lock` of the repository a folder is in (it may not exist). */
async function indexLockOf(folder: string): Promise<string | undefined> {
	for (let dir = await realOf(folder); ; dir = dirname(dir)) {
		const git = join(dir, '.git');
		try {
			if ((await fs.lstat(git)).isDirectory()) {
				return join(git, 'index.lock');
			}
			const at = /^gitdir:\s*(.+?)\s*$/m.exec(await fs.readFile(git, 'utf8'))?.[1];
			return at ? join(await realOf(resolve(dir, at)), 'index.lock') : undefined;
		} catch {
			if (dirname(dir) === dir) {
				return undefined;
			}
		}
	}
}

export interface ILimitPlaces {
	readonly home: string;
	readonly temp: readonly string[];
	/** DARWIN_USER_CACHE_DIR. */
	readonly userCache?: string;
}

function userCacheFolder(): Promise<string | undefined> {
	return new Promise(done => cp.execFile('/usr/bin/getconf', ['DARWIN_USER_CACHE_DIR'], { timeout: 5000 }, (err, out) => done(err || !out.trim().startsWith('/') ? undefined : out.trim())));
}

/** The programs of ssh that may read `.ssh`, so a push still works. Not scp and sftp: they would send a key as a file, and for the connection they start ssh. */
const SSH_FOLDERS = ['/usr/bin', '/opt/homebrew/bin', '/usr/local/bin'];
const SSH_PROGRAMS = ['ssh', 'ssh-add', 'ssh-keygen'];

/** The limit with real paths, for a program that starts in `cwd`. */
export async function resolveWriteLimit(limit: IWriteLimit, cwd: string | undefined, places: ILimitPlaces): Promise<IResolvedWriteLimit> {
	const all = (paths: readonly string[]) => Promise.all(paths.map(realOf));
	const temp = [...new Set(await all(places.temp))].filter(t => t !== '/' && !isInOrAt(places.home, t));
	const closed = await Promise.all(limit.rules.filter(r => !r.write).map(async r => ({ path: await realOf(r.path), write: false })));
	const listed = await Promise.all(limit.rules.filter(r => r.write).map(async r => ({ given: r.path, real: await realOf(r.path) })));
	const rules = [...closed];
	for (const r of listed) {
		const openTo = (link: string) => temp.some(t => isInOrAt(link, t)) || (mayWrite([...closed, ...listed.filter(o => o !== r).map(o => ({ path: o.real, write: true }))], link));
		const real = await realOfChangeable(r.given, openTo);
		if (real) {
			rules.push({ path: real, write: true });
		}
	}
	const folders = new Set(rules.filter(r => r.write).map(r => r.path));
	if (cwd) {
		for (let dir = await realOf(cwd); mayWrite(rules, dir); dir = dirname(dir)) {
			folders.add(dir);
			if (dirname(dir) === dir) {
				break;
			}
		}
	}
	const git = (await Promise.all([...folders].map(gitPlacesOf))).filter(g => !!g);
	const closedReads = [...new Set(await all(limit.closedReads ?? []))];
	const ssh = closedReads.length ? [...new Set((await Promise.all(SSH_FOLDERS.flatMap(d => SSH_PROGRAMS.map(n => fs.realpath(join(d, n)).catch(() => undefined))))).filter(p => p !== undefined))] : [];
	return {
		closedLists: closedListsOf(await realOf(places.home), [...rules.map(r => r.path), ...await all([...limit.readable ?? [], ...limit.places ?? []])]),
		closedReads, ssh,
		temp, rules,
		caches: await all([...TOOL_CACHE_FOLDERS.map(c => join(places.home, c)), ...(places.userCache ? USER_CACHE_FOLDERS.map(c => join(places.userCache!, c)) : [])]),
		gitAllow: [...new Set(git.flatMap(g => g!.allow))],
		gitDeny: [...new Set(git.flatMap(g => g!.deny))],
		places: await all(limit.places ?? []),
		own: await all(limit.own ?? []),
		never: [...new Set(await all(limit.never ?? []))]
	};
}

/** The system's reports about limited programs, read from its log while some run. */
export class LimitReports {
	private process: cp.ChildProcess | undefined;
	private ready: Promise<boolean> | undefined;
	private readonly found = new Map<string, Map<string, IBlockedAction>>();
	/** CI-281: by tag and path, the git locks a program made and did not take away yet. */
	private readonly locks = new Map<string, Map<string, IGitLockMade>>();
	private readonly waiting = new Map<string, () => void>();
	private users = 0;
	private awakeAt = 0;
	private idle: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly onError: (message: string) => void, private readonly idleMs = 60_000) { }

	/** Before a program starts; false: the reports cannot be read. */
	async begin(tag: string): Promise<boolean> {
		this.users++;
		clearTimeout(this.idle);
		this.found.set(tag, new Map());
		this.locks.set(tag, new Map());
		this.ready ??= this.start();
		const ready = await this.ready;
		if (ready) {
			await this.wake();
		}
		return ready;
	}

	/**
	 * For moments the system loses its reports about programs that are not its own (node, python; never seen for those of
	 * macOS). So one of ours goes first, again until its report comes; after 1.5 seconds the program starts all the same.
	 * (Measured, a program every 4 seconds: 14 of 72 reports lost without the repeats, 0 of 108 with them.)
	 */
	private async wake(): Promise<void> {
		for (const until = Date.now() + 1500; Date.now() - this.awakeAt > 1000 && Date.now() < until;) {
			if (await this.mark(250, process.execPath, ['-e', `try { require('fs').writeFileSync(process.argv[1], ''); } catch { }`])) {
				this.awakeAt = Date.now();
			}
		}
	}

	/** While it runs: what the system stopped since the last look. */
	async take(tag: string): Promise<IBlockedAction[]> {
		if (await this.ready) {
			await this.mark(1500);
		}
		const found = this.found.get(tag);
		const now = [...found?.values() ?? []];
		found?.clear();
		// (what it does next)
		await this.wake();
		return now;
	}

	/** After it ended: what the system stopped, and the git locks it left. */
	async end(tag: string): Promise<{ readonly blocked: IBlockedAction[]; readonly locks: IGitLockMade[] }> {
		if (await this.ready) {
			// the reports come in order: what was stopped before this mark is here when the mark is
			await this.mark(1500);
		}
		const found = { blocked: [...this.found.get(tag)?.values() ?? []], locks: [...this.locks.get(tag)?.values() ?? []] };
		this.found.delete(tag);
		this.locks.delete(tag);
		if (--this.users === 0) {
			this.idle = setTimeout(() => this.stop(), this.idleMs);
		}
		return found;
	}

	stop(): void {
		this.process?.kill();
		this.process?.stdin?.destroy();
		this.process = undefined;
		this.ready = undefined;
	}

	private async start(): Promise<boolean> {
		try {
			// it ends with this process, also when that is killed: then its input closes
			const p = cp.spawn('/bin/sh', ['-c', 'exec 3<&0; (read -r _ <&3; kill $$) >/dev/null 2>&1 & exec /usr/bin/log "$@" 3<&- </dev/null', 'sh', 'stream', '--style', 'ndjson', '--timeout', '6h', '--predicate', `processID == 0 AND eventMessage CONTAINS "${TAG_PREFIX}"`], { stdio: 'pipe' });
			p.stdin.on('error', () => { /* it ended */ });
			this.process = p;
			let rest = '';
			let errors = '';
			p.stdout.setEncoding('utf8');
			p.stdout.on('data', (text: string) => {
				const lines = (rest + text).split('\n');
				rest = lines.pop() ?? '';
				lines.forEach(l => this.line(l));
			});
			p.stderr.on('data', (d: Buffer) => { errors = `${errors}${d}`.slice(-500); });
			p.on('error', err => { errors = err.message; });
			p.on('close', () => {
				p.stdin.destroy();
				if (this.process === p) {
					this.process = undefined;
					this.ready = undefined;
				}
			});
			for (let i = 0; i < 25 && this.process === p; i++) {
				if (await this.mark(120)) {
					return true;
				}
			}
			this.onError(`The system's reports about limited programs cannot be read. ${errors}`);
		} catch (err) {
			this.onError(`The system's reports about limited programs cannot be read. ${err instanceof Error ? err.message : String(err)}`);
		}
		return false;
	}

	private line(line: string): void {
		if (!line.startsWith('{')) {
			return;
		}
		let message: unknown;
		let at: unknown;
		try {
			({ eventMessage: message, timestamp: at } = JSON.parse(line));
		} catch {
			return;
		}
		const tag = typeof message === 'string' ? tagOfReport(message, TAG_PREFIX) : undefined;
		if (!tag) {
			return;
		}
		this.waiting.get(tag)?.();
		const lock = readLockReport(message as string);
		if (lock) {
			const locks = this.locks.get(tag);
			if (lock.made) {
				// "2026-12-25 10:11:12.123456-0500"
				locks?.set(lock.path, { ...lock, at: Date.parse(String(at).replace(' ', 'T').replace(/(\.\d{3})\d*/, '$1').replace(/([+-]\d\d)(\d\d)$/, '$1:$2')) });
			} else {
				locks?.delete(lock.path);
			}
			return;
		}
		const found = this.found.get(tag);
		const action = found && readReport(message as string);
		if (action && found.size < 500) {
			found.set(`${action.kind} ${action.path ?? ''}`, action);
		}
	}

	/** Has the system stop something harmless and waits for its report. */
	private mark(waitMs: number, program = '/usr/bin/touch', args: readonly string[] = []): Promise<boolean> {
		const tag = `${TAG_PREFIX}mark_${generateUuid()}`;
		return new Promise<boolean>(done => {
			const finish = (seen: boolean) => {
				clearTimeout(timer);
				this.waiting.delete(tag);
				done(seen);
			};
			const timer = setTimeout(() => finish(false), waitMs);
			this.waiting.set(tag, () => finish(true));
			cp.spawn(SANDBOX_EXEC, ['-p', `(version 1)(allow default)(deny file-write* (with message "${tag}"))`, program, ...args, join(os.tmpdir(), '.anyagent_limit_mark')], { stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }).on('error', () => finish(false));
		});
	}
}

/** One program with its limit. */
export interface ILimitedProgram {
	readonly env: Readonly<Record<string, string>>;
	/** The program and its arguments, inside the limit; `error`: the limit cannot be put on, so it must not run. */
	wrap(executable: string, args: readonly string[]): Promise<{ readonly executable: string; readonly args: readonly string[]; readonly error?: undefined } | { readonly error: string }>;
	/** While it runs: what the system stopped since the last look. */
	stoppedSoFar(): Promise<readonly IBlockedAction[]>;
	/** Its result with what the system stopped. */
	ended(result: IGitExecResult): Promise<IGitExecResult>;
}

export class LimitedPrograms {
	private readonly reports: LimitReports;
	/** Profiles the system accepted (without their tag). */
	private readonly checked = new Set<string>();
	private userCache: Promise<string | undefined> | undefined;

	constructor(onError: (message: string) => void, private readonly places: ILimitPlaces = { home: os.homedir(), temp: [os.tmpdir(), '/tmp'] }, private readonly sandboxExec = SANDBOX_EXEC) {
		this.reports = new LimitReports(onError);
	}

	dispose(): void {
		this.reports.stop();
	}

	limit(limit: IWriteLimit, cwd: string | undefined): ILimitedProgram {
		const tag = `${TAG_PREFIX}${generateUuid()}`;
		let resolved: IResolvedWriteLimit | undefined;
		let reporting: Promise<boolean> | undefined;
		let started = 0;
		return {
			// (git status and the like do not refresh the index of a repository on the way)
			env: { [INSIDE_LIMIT_ENV]: '1', GIT_OPTIONAL_LOCKS: '0' },
			wrap: async (executable, args) => {
				try {
					const userCache = this.places.userCache ?? await (this.userCache ??= userCacheFolder());
					resolved = await resolveWriteLimit(limit, cwd, { ...this.places, ...(userCache ? { userCache } : {}) });
					const error = await this.check(writeLimitProfile(resolved, 'check'));
					if (error) {
						return { error };
					}
					reporting = this.reports.begin(tag);
					await reporting;
					started = Date.now();
					return { executable: this.sandboxExec, args: ['-p', writeLimitProfile(resolved, tag), executable, ...args] };
				} catch (err) {
					return { error: err instanceof Error ? err.message : String(err) };
				}
			},
			stoppedSoFar: async () => reporting && await reporting ? this.reports.take(tag) : [],
			ended: async result => {
				if (!reporting || !resolved) {
					return result;
				}
				await reporting;
				const { blocked: reported, locks } = await this.reports.end(tag);
				const r = resolved;
				const closed = [...r.gitDeny, ...r.never];
				const open = [...r.temp, ...r.caches, ...r.gitAllow, ...r.places, ...r.own];
				const mayBe = (p: string) => (mayWrite(r.rules, p) || open.some(o => isInOrAt(p, o))) && !closed.some(c => isInOrAt(p, c)) && !runsLater(p);
				const said: IBlockedAction[] = [];
				for (const b of blockedPathsInOutput(`${result.stderr}\n${result.stdout}`, p => resolve(cwd ?? '/', p), () => false)) {
					const real = await realOf(b.path!);
					if (r.closedLists?.includes(real) || r.closedReads?.some(c => isInOrAt(real, c))) {
						// (its words do not say whether it read or wrote; without a report it was reading: that is what is closed here)
						if (!reported.some(x => x.path === real)) {
							said.push({ ...b, kind: 'read', path: real });
						}
						continue;
					}
					if (!mayBe(real) && !reported.some(x => x.path && (isInOrAt(x.path, real) || isInOrAt(real, x.path) || x.path === `${real}.lock`))) {
						said.push({ ...b, path: real });
					}
				}
				const blocked = [...reported, ...said];
				const gitLocks: IGitLockLeft[] = [];
				if (blocked.length) {
					for (const l of locks) {
						if (await fs.lstat(l.path).then(() => true, () => false)) {
							gitLocks.push({ path: l.path, removed: await removeOwnLock(l) });
						}
					}
					// a new lock the system said nothing about: maybe of this command, maybe of another program
					const own = cwd ? await indexLockOf(cwd) : undefined;
					if (own && !gitLocks.some(l => l.path === own) && await madeSince(own, started)) {
						gitLocks.push({ path: own, removed: false });
					}
				}
				// (it accepted this profile before, and does not now)
				const refused = [64, 65, 71].includes(result.exitCode) && /^sandbox-exec: (?!execvp)/.test(result.stderr) ? result.stderr.trim() : undefined;
				return { ...result, ...(blocked.length ? { blocked } : {}), ...(gitLocks.length ? { gitLocks } : {}), ...(refused ? { exitCode: -1, limitFailed: refused, error: refused } : {}) };
			}
		};
	}

	/** Undefined: the system puts this profile on; else its words. */
	private async check(profile: string): Promise<string | undefined> {
		if (this.checked.has(profile)) {
			return undefined;
		}
		const error = await new Promise<string | undefined>(done => {
			cp.execFile(this.sandboxExec, ['-p', profile, '/usr/bin/true'], { timeout: 10_000 }, (err, _out, stderr) => done(err ? stderr.trim().split('\n')[0] || err.message : undefined));
		});
		if (!error) {
			if (this.checked.size > 200) {
				this.checked.clear();
			}
			this.checked.add(profile);
		}
		return error;
	}
}
