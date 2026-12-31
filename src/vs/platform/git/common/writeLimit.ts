/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-276 (ANYAG-1093): where the programs an AI run starts may write. On macOS the operating system holds every such
 * program (and what it starts) to it with `sandbox-exec`; this file has the pure parts: the limit, merging two limits,
 * the profile text and reading the system's reports of what it stopped. node/limitedPrograms.ts puts it on.
 *
 * Not `platform/sandbox` / `@vscode/sandbox-runtime`: they forbid reading the home folder and send the network through
 * proxies, need ripgrep, have one configuration per window, and wrap a shell command line as text. AnyAgent needs a limit
 * per run, merged with the limit of the AI that started it, for programs started from an argv array.
 */

/** A folder (or file) and all in it: may be changed, or not. The rule of the innermost folder counts. */
export interface IWriteRule {
	readonly path: string;
	readonly write: boolean;
}

export interface IWriteLimit {
	/** What no rule names may not be changed (the temporary folders and tool caches always may). */
	readonly rules: readonly IWriteRule[];
	/** Exactly these files or folders, allowed by the user for this program (also Git hooks and settings). */
	readonly places?: readonly string[];
	/** Files AnyAgent itself made for this program (they may lie among its own temporary files). */
	readonly own?: readonly string[];
	/** Never, whatever else says: AnyAgent's own data and settings. */
	readonly never?: readonly string[];
	/** CI-268: folders the user opened for reading (those of `rules` are open too): they can be listed, whatever they are. */
	readonly readable?: readonly string[];
	/** CI-268: places that cannot be read, except by the programs of ssh in `.ssh`. */
	readonly closedReads?: readonly string[];
}

/** Something the system stopped. `write`, `read`: `path` is the file or folder; the others name what was tried. */
export interface IBlockedAction {
	readonly kind: 'write' | 'read' | 'app' | 'job' | 'preferences' | 'program' | 'other';
	readonly path?: string;
	/** The program that tried it. */
	readonly program: string;
	/** Read from the output of the program, not from the system's report. */
	readonly guessed?: boolean;
}

/** Set for every limited program: "you are inside the limit". */
export const INSIDE_LIMIT_ENV = 'ANYAGENT_INSIDE_LIMIT';

/** Below the home folder: caches of package managers and compilers. The only place where they are listed. */
export const TOOL_CACHE_FOLDERS: readonly string[] = [
	'.npm', '.cache', '.node-gyp', '.cargo/registry', '.cargo/git', '.gradle/caches', '.m2/repository', 'go/pkg/mod', 'Library/pnpm/store',
	'Library/Caches/pip', 'Library/Caches/node-gyp', 'Library/Caches/Yarn', 'Library/Caches/pnpm', 'Library/Caches/electron', 'Library/Caches/go-build', 'Library/Caches/com.apple.python'
];
/** Below the cache folder macOS gives each user (DARWIN_USER_CACHE_DIR): compiled modules of clang. */
export const USER_CACHE_FOLDERS: readonly string[] = ['clang'];

/** Programs that run as another user (the system never starts them inside a limit). */
const OTHER_USER_PROGRAMS = ['/usr/bin/sudo', '/usr/bin/su', '/usr/bin/login', '/usr/bin/crontab', '/usr/bin/at', '/usr/bin/batch', '/usr/bin/newgrp'];
/** Those that only show what runs. */
const HARMLESS_OTHER_USER_PROGRAMS = ['/bin/ps', '/usr/bin/top'];

/** AnyAgent's own files directly in a temporary folder: scripts and requests of other runs. */
const OWN_TEMP_NAMES = '(\\.anyagent_|anyagent_wf_kernel_|anyagent-output-)';

/** `.git/hooks`, `.git/config` (also of submodules and worktrees), in any case: programs named there run later by themselves. */
const GIT_RUNS_LATER = '/\\.[gG][iI][tT]/(.+/)?([hH][oO][oO][kK][sS](/|$)|[cC][oO][nN][fF][iI][gG](\\.[wW][oO][rR][kK][tT][rR][eE][eE])?(\\.[lL][oO][cC][kK])?$)';
/**
 * A `.git` itself and the folders of its submodules: renamed, their hooks could be changed under another name.
 * One expression each: with optional groups in one, macOS also takes files deep in `.git/modules`, and no commit worked there.
 */
const GIT_ITSELF = ['/\\.[gG][iI][tT]$', '/\\.[gG][iI][tT]/modules$', '/\\.[gG][iI][tT]/modules/[^/.]+$'];

/** Git hooks and settings: what is named there runs later by itself. */
export function runsLater(path: string): boolean {
	return new RegExp(GIT_RUNS_LATER).test(path);
}

/** The lock a git command holds while it changes the index of a repository, submodule or worktree. */
const GIT_INDEX_LOCK = '/\\.[gG][iI][tT]/(.+/)?index\\.lock$';

/** The disk of the user's files under its other name: all that is in /Users is there too. */
const DATA_DISK = '/System/Volumes/Data';

/**
 * CI-268: the folders whose list of contents stays closed: the home folder, the one above it, and both under their other
 * name. A program that cannot list a folder cannot copy it whole; what is in it can still be read by its own path.
 * "/" is not one of them: no program starts then. `open`: a folder the user opened, with everything in it.
 */
export function closedListsOf(home: string, open: readonly string[]): string[] {
	const usual = (p: string) => isInOrAt(p, DATA_DISK) ? p.slice(DATA_DISK.length) || '/' : p;
	const above = home.slice(0, home.lastIndexOf('/'));
	return [home, ...(above ? [above] : []), DATA_DISK, `${DATA_DISK}${home}`, ...(above ? [`${DATA_DISK}${above}`] : [])]
		.filter(p => !open.some(o => isInOrAt(p, o) || isInOrAt(usual(p), usual(o))));
}

/** Whether `path` is `folder` or in it. */
export function isInOrAt(path: string, folder: string): boolean {
	return path === folder || path.startsWith(folder.endsWith('/') ? folder : `${folder}/`);
}

function withoutEnd(path: string): string {
	return path.length > 1 ? path.replace(/\/+$/, '') || '/' : path;
}

/** Whether the rules allow changing `path` (the innermost rule; of two with the same path the later one). */
export function mayWrite(rules: readonly IWriteRule[], path: string): boolean {
	let best: IWriteRule | undefined;
	for (const r of rules) {
		if (isInOrAt(path, withoutEnd(r.path)) && (!best || withoutEnd(r.path).length >= withoutEnd(best.path).length)) {
			best = r;
		}
	}
	return !!best?.write;
}

/** What both limits allow: an AI inside another one never gets more than its caller. What the user allowed by hand is kept from `inner`. */
export function mergeWriteLimits(outer: IWriteLimit, inner: IWriteLimit): IWriteLimit {
	const paths = [...new Set([...outer.rules, ...inner.rules].map(r => withoutEnd(r.path)))];
	return {
		...inner,
		rules: paths.map(path => ({ path, write: mayWrite(outer.rules, path) && mayWrite(inner.rules, path) })),
		never: [...new Set([...(outer.never ?? []), ...(inner.never ?? [])])],
		...(outer.closedReads || inner.closedReads ? { closedReads: [...new Set([...(outer.closedReads ?? []), ...(inner.closedReads ?? [])])] } : {})
	};
}

/** The limit with folders the user allowed (a "Read only" of the same folder no longer counts). */
export function withAllowedFolders(limit: IWriteLimit, folders: readonly string[]): IWriteLimit {
	return folders.length ? { ...limit, rules: [...limit.rules.filter(r => !folders.includes(withoutEnd(r.path))), ...folders.map(path => ({ path, write: true }))] } : limit;
}

/** A limit with real paths (no links), ready for the profile. */
export interface IResolvedWriteLimit {
	/** The temporary folders and the tool caches. */
	readonly temp: readonly string[];
	readonly caches: readonly string[];
	readonly rules: readonly IWriteRule[];
	/** What a commit needs in the repositories of the worktrees, and what of it stays closed. */
	readonly gitAllow: readonly string[];
	readonly gitDeny: readonly string[];
	readonly places: readonly string[];
	readonly own: readonly string[];
	readonly never: readonly string[];
	/** CI-268: folders that cannot be listed, places that cannot be read, and the programs of ssh. */
	readonly closedLists?: readonly string[];
	readonly closedReads?: readonly string[];
	readonly ssh?: readonly string[];
}

function depth(path: string): number {
	return path.split('/').filter(Boolean).length;
}

function escapeRegex(text: string): string {
	return text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
}

/** The profile for `sandbox-exec -p`. `tag` is in every report of the system about these programs. */
export function writeLimitProfile(limit: IResolvedWriteLimit, tag: string): string {
	for (const p of [...limit.temp, ...limit.caches, ...limit.rules.map(r => r.path), ...limit.gitAllow, ...limit.gitDeny, ...limit.places, ...limit.own, ...limit.never, ...limit.closedLists ?? [], ...limit.closedReads ?? [], ...limit.ssh ?? []]) {
		if (!p.startsWith('/') || /[\u0000-\u001f]/.test(p)) {
			throw new Error(`This path cannot be used in a limit: ${JSON.stringify(p)}`);
		}
	}
	const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
	const sub = (p: string) => `(subpath ${q(p)})`;
	const lit = (p: string) => `(literal ${q(p)})`;
	const msg = `(with message ${q(tag)})`;
	const out: string[] = ['(version 1)', '(allow default)'];
	// CI-281: a git lock made or taken away where that is allowed is reported too (so one that is left can be told from others)
	const lock = `(regex ${q(GIT_INDEX_LOCK)})`;
	const allow = (filters: readonly string[]) => {
		if (filters.length) {
			out.push(`(allow file-write* ${filters.join(' ')})`, `(allow file-write-create file-write-unlink (require-all (require-any ${filters.join(' ')}) ${lock}) (with report) ${msg})`);
		}
	};
	const deny = (filters: readonly string[], op = 'file-write*') => { if (filters.length) { out.push(`(deny ${op} ${filters.join(' ')} ${msg})`); } };

	out.push(`(deny file-write* ${msg})`);
	allow([...['/dev/null', '/dev/zero', '/dev/tty', '/dev/ptmx', '/dev/stdout', '/dev/stderr', '/dev/dtracehelper', '/dev/random', '/dev/urandom'].map(lit), sub('/dev/fd'), `(regex ${q('^/dev/ttys[0-9]+$')})`]);
	allow([...limit.temp, ...limit.caches].map(sub));
	deny(limit.temp.map(t => `(regex ${q(`^${escapeRegex(t === '/' ? '' : t)}/${OWN_TEMP_NAMES}`)})`));

	const rules = [...limit.rules].sort((a, b) => depth(a.path) - depth(b.path));
	for (const r of rules) {
		if (r.write) {
			allow([sub(r.path)]);
		} else {
			deny([sub(r.path)]);
		}
	}
	// a closed place is not reached by renaming a folder it lies in
	const open = [...limit.temp, ...limit.caches, ...rules.filter(r => r.write).map(r => r.path), ...limit.gitAllow];
	const above = (closed: readonly string[]) => {
		const found = new Set<string>();
		for (const c of closed) {
			for (let dir = c.slice(0, c.lastIndexOf('/')); dir; dir = dir.slice(0, dir.lastIndexOf('/'))) {
				if (open.some(o => isInOrAt(dir, o))) {
					found.add(dir);
				}
			}
		}
		return [...found];
	};
	deny(above(rules.filter(r => !r.write).map(r => r.path)).map(lit), 'file-write-unlink');

	allow(limit.gitAllow.map(sub));
	const changeable = [...rules.filter(r => r.write).map(r => r.path), ...limit.gitAllow];
	for (const c of new Set(changeable)) {
		deny([`(require-all ${sub(c)} (regex ${q(GIT_RUNS_LATER)}))`]);
		deny(GIT_ITSELF.map(r => `(require-all ${sub(c)} (regex ${q(r)}))`), 'file-write-unlink');
	}
	deny(limit.gitDeny.map(sub));

	allow([...limit.places, ...limit.own].map(sub));
	deny(limit.never.map(sub));
	deny(above(limit.never).map(lit), 'file-write-unlink');

	deny((limit.closedLists ?? []).map(lit), 'file-read-data');
	for (const place of limit.closedReads ?? []) {
		deny([sub(place)], 'file-read-data');
		if (place.endsWith('/.ssh') && limit.ssh?.length) {
			out.push(`(allow file-read-data (require-all ${sub(place)} (require-any ${limit.ssh.map(p => `(process-path ${q(p)})`).join(' ')})))`);
		}
	}

	// asking a program outside the limit to do it
	out.push(`(deny lsopen ${msg})`, `(deny appleevent-send ${msg})`, `(deny job-creation ${msg})`, `(deny user-preference-write ${msg})`, `(deny file-mount ${msg})`);
	// (a tmux that already runs, and the sockets AnyAgent listens on)
	out.push(`(deny network-outbound (remote unix-socket ${[`(regex ${q('^/private/tmp/tmux-[0-9]+/')})`, ...limit.never.map(sub)].join(' ')}) ${msg})`);
	deny(OTHER_USER_PROGRAMS.map(lit), 'process-exec*');
	out.push(`(allow process-exec* ${HARMLESS_OTHER_USER_PROGRAMS.map(lit).join(' ')} (with no-sandbox))`);
	return out.join('\n');
}

const REPORT = /^(?:\d+ duplicate reports? for )?Sandbox: (.+?)\((\d+)\) deny\(\d+\) (\S+)(?: ([\s\S]*))?$/;

const LOCK_REPORT = /^Sandbox: (.+?)\((\d+)\) allow file-write-(create|unlink) (\/[\s\S]*\/index\.lock)$/;

/** CI-281: a git command made this lock, or took it away (also by renaming it to the index). */
export interface IGitLockStep {
	readonly made: boolean;
	readonly path: string;
	readonly program: string;
	readonly pid: number;
}

/** What one of the system's reports says about a git lock (undefined: it is about something else). */
export function readLockReport(message: string): IGitLockStep | undefined {
	const at = message.lastIndexOf('\n');
	const m = LOCK_REPORT.exec(at < 0 ? message : message.slice(0, at));
	return m && /^git(-|$)/.test(m[1]) ? { made: m[3] === 'create', path: m[4], program: m[1], pid: Number(m[2]) } : undefined;
}

/** The tag of one of the system's reports. */
export function tagOfReport(message: string, prefix: string): string | undefined {
	const at = message.lastIndexOf(`\n${prefix}`);
	return at < 0 ? undefined : message.slice(at + 1).trim();
}

/** What one of the system's reports says was stopped (undefined: nothing that matters). */
export function readReport(message: string): IBlockedAction | undefined {
	const at = message.lastIndexOf('\n');
	const m = REPORT.exec(at < 0 ? message : message.slice(0, at));
	if (!m) {
		return undefined;
	}
	const program = m[1];
	const op = m[3];
	const what = (m[4] ?? '').trim();
	if (op.startsWith('forbidden-link-priv')) {
		// "<source> <new name>": a hard link to a file that may not be changed
		const next = what.indexOf(' /');
		return { kind: 'write', path: next > 0 ? what.slice(0, next) : what, program };
	}
	if (op.startsWith('file-write') || op === 'file-link' || op === 'file-mount') {
		return what.startsWith('/dev/') ? undefined : { kind: 'write', path: what, program };
	}
	if (op.startsWith('file-read')) {
		return { kind: 'read', path: what, program };
	}
	if (op.startsWith('process-exec')) {
		return { kind: 'program', path: what, program };
	}
	return { kind: op === 'lsopen' || op === 'appleevent-send' ? 'app' : op === 'job-creation' ? 'job' : op === 'user-preference-write' ? 'preferences' : 'other', ...(what ? { path: what } : {}), program };
}

/**
 * The paths an output says it could not change. Besides the system's reports, which are sometimes lost (seen for programs
 * that ran for the first time in a while). `resolve`: the whole path of a relative one; `allowed`: the limit allows it.
 */
export function blockedPathsInOutput(output: string, resolve: (path: string) => string, allowed: (path: string) => boolean): IBlockedAction[] {
	const found = new Set<string>();
	for (const line of output.split('\n').slice(-2000)) {
		if (line.length > 4000 || !/operation not permitted|\bEPERM\b/i.test(line)) {
			continue;
		}
		// rm: a/b: Operation not permitted | Unable to create '/a/b': ... | EPERM: operation not permitted, open 'a' | operation not permitted: a
		const quoted = [...line.matchAll(/'([^']+)'|"([^"]+)"/g)].map(m => m[1] ?? m[2]);
		const named = quoted.length ? quoted : [/(?:^|[:\s])([^\s:]*[^\s:'"]): operation not permitted/i.exec(line)?.[1], /operation not permitted: ([^'"]+)$/i.exec(line)?.[1]].filter(p => !!p) as string[];
		for (const p of named) {
			const path = /^[^$`*]*[/.][^$`*]*$/.test(p) || quoted.length ? resolve(p.trim()) : undefined;
			if (path?.startsWith('/') && !path.startsWith('/dev/') && !allowed(path)) {
				found.add(path);
			}
		}
	}
	return [...found].slice(0, 20).map(path => ({ kind: 'write' as const, path, program: '', guessed: true }));
}
