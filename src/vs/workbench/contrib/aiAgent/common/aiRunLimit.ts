/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IGitLockLeft } from '../../../../platform/git/common/localGitService.js';
import { IBlockedAction, isInOrAt, IWriteLimit, IWriteRule, mayWrite, runsLater } from '../../../../platform/git/common/writeLimit.js';
import { IGitRecords } from './gitRecords.js';
import { IAskingRun, IPermissionRequest, PermissionAsker } from './permissionRequest.js';

/*
 * CI-276 (ANYAG-1093): what an AI run may change. The limit belongs to the RUN (an AI Agent card, Agent Central, an answer
 * to AnyAgent Web): every program the run starts is held to it by the system (platform/git/common/writeLimit.ts), also the
 * programs of the tickets, workflows and components it runs (carried by their call chain), and an AI Agent inside it never
 * gets more than its caller. What the system stops is asked for (Allow once / Always allow / Don't allow) and the program
 * runs again. This file has the pure parts; browser/aiRunLimit.ts runs and asks. macOS only: elsewhere the system does not
 * stop anything, so nothing is asked either (the file tools obey "Read only" everywhere).
 */

/** One program (or one shell line) the run starts. */
export interface ILimitedRun {
	/** What it is, as a request says it: "Run the command: npm test", "Run the Python script "Build" of ticket DEMO-0007". */
	readonly action: string;
	/** Its whole text, for the details of a request. */
	readonly text: string;
	readonly cwd?: string;
	/** The tool of the call (default: the ticket / component run). */
	readonly tool?: string;
	readonly args?: Readonly<Record<string, unknown>>;
	readonly why?: string;
	/** Files and folders AnyAgent made for this program itself. */
	readonly own?: readonly string[];
	/** Files and folders the user already allowed for it in another request. */
	readonly approved?: readonly string[];
	/** CI-268: folders and places it may read because the user opened them. */
	readonly mayRead?: readonly string[];
	/** Before it runs again. */
	readonly again?: () => Promise<void> | void;
	/** The step was stopped (while a request waits). */
	readonly stopped?: () => boolean;
}

/** What a program's result says about the limit. */
export interface ILimitedResult {
	readonly exitCode: number;
	readonly stdout: string;
	readonly stderr: string;
	readonly blocked?: readonly IBlockedAction[];
	readonly limitFailed?: string;
	/** CI-281: git locks a stopped command left (removed by AnyAgent, or still there). */
	readonly gitLocks?: readonly IGitLockLeft[];
	/** Nobody looked at its words yet (a step of a Python that goes on running): the files its error names count too. */
	readonly readWords?: boolean;
}

export interface ILimitedEnd<T> {
	readonly result: T;
	/** What the AI is told: what was stopped, what the user said, what to do. */
	readonly note?: string;
	/** The user did not allow it (or could not be asked). */
	readonly denied?: boolean;
	/** How long requests waited for the user (ms). */
	readonly waitedMs: number;
}

/** What the user allowed for one program. */
export interface ILimitGrants {
	readonly folders: readonly string[];
	/** Exactly these (also Git hooks and settings). */
	readonly places: readonly string[];
	readonly unlimited: boolean;
	/** CI-281: git locks that are still there (the program can fail because of them when it runs again). */
	readonly locksLeft?: readonly IGitLockLeft[];
}

export const NO_GRANTS: ILimitGrants = { folders: [], places: [], unlimited: false };

export interface IAiRunLimit {
	/** The limit now, for a run inside this one. */
	writeLimit(): IWriteLimit;
	/** The same with folders the user allowed for one call. */
	plus(folders: readonly string[] | undefined): IAiRunLimit;
	/** The same; what the user does not allow is also written to `notes` (a run can go well without it). */
	noting(notes: string[]): IAiRunLimit;
	/** Folders the user always allows (also when the AI that started this run may not change them). */
	allow(folders: readonly string[]): void;
	/** Whether a file (its real path) may be changed (the file tools; what a command names). */
	mayChange(realPath: string): Promise<boolean>;
	/** Runs a program inside the limit; what the system stopped is asked for, and it runs again. */
	run<T extends ILimitedResult>(run: ILimitedRun, start: (limit: IWriteLimit | undefined) => Promise<T>): Promise<ILimitedEnd<T>>;
	/** The parts of `run`, for a program in the background: its limit, and what to ask once it ended. */
	limitFor(run: ILimitedRun, grants: ILimitGrants): Promise<IWriteLimit | undefined>;
	/** `last`: nobody is asked any more. */
	settle(run: ILimitedRun, result: ILimitedResult, grants: ILimitGrants, last?: boolean): Promise<{ readonly again?: ILimitGrants; readonly note?: string; readonly denied?: boolean }>;
	/** Asks before a program runs for files it names (real paths). Undefined: allowed; else the result of the call. */
	askFirst(run: ILimitedRun, paths: readonly string[]): Promise<IAskingRun | { readonly approved: readonly string[] }>;
}

/** The rules of a folder list: `readOnly` are those that may only be read. */
export function writeRulesOf(allowed: readonly string[], readOnly: readonly string[] | undefined): IWriteRule[] {
	const key = (f: string) => f.replace(/[\\/]+$/, '') || f;
	const closed = new Set((readOnly ?? []).map(key));
	return [...new Set(allowed.map(key))].map(path => ({ path, write: !closed.has(path) }));
}

/** Programs whose whole job is outside a limit (another app, a job of the system, its settings, another user). */
const OUTSIDE_PROGRAMS = /^(open|osascript|launchctl|defaults|sudo|su|crontab|at|batch|login|newgrp)$/;

/** Written by the way by many programs (also the caches macOS keeps for each user, and the locks of windows in its own temp folder); nothing is missing when it is not. */
const BY_THE_WAY = /(^|\/)(__pycache__(\/|$)|[^/]+\.pyc(\.\d+)?$|\.DS_Store$|\.(zsh|bash|python|node_repl|sqlite|psql|irb)_history(\.[^/]*)?$|\.zcompdump[^/]*$|\.zsh_sessions(\/|$)|\.bash_sessions(\/|$)|\.lesshst|\.viminfo|\.CFUserTextEncoding$)|^(\/private)?\/var\/folders\/[^/]+\/[^/]+\/(C\/|T\/\.[^/]+$)/;

export interface IOutsideNeeds {
	/** Files that lie outside the folders the run may change. */
	readonly files: readonly string[];
	/** Git hooks and settings in a folder the run may change. */
	readonly git: readonly string[];
	/** AnyAgent's own data: never. */
	readonly never: readonly string[];
	/** What it wanted to do outside the limit altogether, in words. */
	readonly outside: readonly string[];
	/** The words of the system when the limit could not be put on. */
	readonly failed?: string;
}

const OUTSIDE_WORDS: Readonly<Record<string, string>> = {
	app: 'open or control another app', job: 'start a job of the system', preferences: 'change settings of this computer', program: 'run a program as another user', other: 'do something outside its folders'
};

/** What of a result is worth a request. */
export function outsideNeeds(result: ILimitedResult, limit: IWriteLimit | undefined, home: string | undefined): IOutsideNeeds {
	const files = new Set<string>();
	const git = new Set<string>();
	const never = new Set<string>();
	const outside = new Set<string>();
	// a program that went well did not need what it keeps for itself in the home folder
	const quiet = (p: string) => BY_THE_WAY.test(p) || (!!home && (isInOrAt(p, `${home}/Library`) || (result.exitCode === 0 && p.startsWith(`${home}/.`))));
	for (const b of result.blocked ?? []) {
		if (b.kind === 'read') {
			// (CI-268: nobody is asked; limitHint tells the AI)
			continue;
		}
		if (b.kind !== 'write' || !b.path) {
			const program = b.kind === 'program' ? b.path?.replace(/^.*\//, '') ?? '' : b.program;
			if (OUTSIDE_PROGRAMS.test(program)) {
				outside.add(`${OUTSIDE_WORDS[b.kind] ?? OUTSIDE_WORDS.other} (${program})`);
			}
			continue;
		}
		const p = b.path;
		if (limit?.never?.some(n => isInOrAt(p, n))) {
			never.add(p);
		} else if (runsLater(p) && limit && mayWrite(limit.rules, p)) {
			git.add(p);
		} else if (!quiet(p)) {
			files.add(p);
		}
	}
	return { files: [...files], git: [...git], never: [...never], outside: result.exitCode === 0 ? [] : [...outside], ...(result.limitFailed ? { failed: result.limitFailed } : {}) };
}

/** The exact places for Git hooks and settings: git writes `config` through `config.lock`. */
export function gitPlaces(paths: readonly string[]): string[] {
	const out = new Set<string>();
	for (const p of paths) {
		const hooks = /^(.*\/hooks)(\/|$)/i.exec(p);
		if (hooks) {
			out.add(hooks[1]);
		} else {
			const file = p.replace(/\.lock$/i, '');
			out.add(file);
			out.add(`${file}.lock`);
		}
	}
	return [...out];
}

/** Folders that are never offered whole: the exact file is, for this one time. */
export function tooWide(folder: string, home: string | undefined): boolean {
	const f = folder.replace(/\/+$/, '') || '/';
	return f.split('/').filter(Boolean).length < 2 || f === home || (!!home && isInOrAt(home, f)) || f === '/private/etc' || f === '/private/var' || /^\/(System|Library|Applications|usr|bin|sbin|etc|opt|dev|cores)(\/|$)/.test(f) || /^\/private\/(etc|var\/(db|root|log|at))(\/|$)/.test(f) || (!!home && f === `${home}/Library`);
}

/** What the request of a stopped program is about (IPermissionRequest.limit). */
export interface ILimitRequest {
	/** The files (or what it wanted to do). */
	readonly paths: readonly string[];
	readonly what: 'files' | 'git' | 'records' | 'outside' | 'failed';
	/** CI-281 'records': the repository whose records git wants to change, and what it does, in everyday words. */
	readonly records?: IGitRecords & {
		readonly words: string;
		/** The files it adds, and why it is asked: short sentences for people. */
		readonly about: readonly string[];
	};
	/** CI-281: what happened to the git lock of the stopped command. */
	readonly locks?: string;
	/** It ran until it was stopped; false: it did not run yet. */
	readonly ran: boolean;
	/** The program, as the request names it. */
	readonly action: string;
	/** 'failed': the words of the system. */
	readonly error?: string;
}

/** What happens on Allow with a program that was stopped (only it runs again, not the run of the AI). */
export function runsAgainWords(tool: string | undefined): string {
	const it = tool === 'anyagent_run_command' ? 'command' : 'program';
	return `AnyAgent stopped this ${it}. If you allow it, AnyAgent runs only this ${it} again. Work that is already done stays.`;
}

/** CI-281: why a repository is asked for. `inside`: the folders in it that may be changed; `readOnly`: it is in a folder that may not. */
export function repositoryPlaceWords(asker: PermissionAsker, top: string, inside: readonly string[], readOnly: boolean): string {
	if (readOnly) {
		return 'This repository is in a folder that is set to "Read only".';
	}
	const parts = inside.slice(0, 3).map(f => `"${f.slice(top.length + 1)}"`);
	return `This repository is not one of ${asker === 'central' ? 'Agent Central\'s' : 'this card\'s'} folders.${parts.length ? ` Only ${parts.join(', ')} in it ${parts.length > 1 ? 'are' : 'is'}.` : ''}`;
}

const lower = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
const listed = (paths: readonly string[], most = 5) => `${paths.slice(0, most).join(', ')}${paths.length > most ? ` and ${paths.length - most} more` : ''}`;

/** The request for what the system stopped. `folders`: the folders to allow; none: exactly these places, this one time. */
export function buildLimitRequest(o: {
	readonly id: string; readonly key: string; readonly asker: PermissionAsker; readonly who: string;
	readonly run: ILimitedRun; readonly what: ILimitRequest['what']; readonly paths: readonly string[]; readonly folders?: readonly string[]; readonly ran: boolean; readonly failed?: string; readonly records?: ILimitRequest['records']; readonly locks?: string;
}): IPermissionRequest {
	const { run, paths } = o;
	const cut = run.action.length > 260 ? `${run.action.slice(0, 257)}...` : run.action;
	const again = (o.ran ? ` ${runsAgainWords(run.tool)}` : '') + (o.locks ? ` ${o.locks}` : '');
	const base = {
		id: o.id, key: o.key, asker: o.asker, who: o.who, action: cut, tool: run.tool ?? 'anyagent_run_component',
		args: JSON.stringify(run.args ?? { run: run.text, ...(run.cwd ? { in: run.cwd } : {}) }, undefined, 2),
		offerAll: false, limit: { paths, what: o.what, ran: o.ran, action: cut, ...(o.failed ? { error: o.failed.slice(0, 400) } : {}), ...(o.records ? { records: o.records } : {}), ...(o.locks ? { locks: o.locks } : {}) } satisfies ILimitRequest,
		...(run.cwd ? { place: { cwd: run.cwd } } : {}), ...(run.why?.trim() ? { why: run.why.trim().slice(0, 400) } : {})
	};
	if (o.what === 'files' && o.folders?.length) {
		const folders = o.folders;
		return {
			...base, kind: 'folder', missing: folders[0], ...(folders.length > 1 ? { folders } : {}), heading: 'Outside the folders it may change',
			sentence: `${o.who} wants to ${lower(cut)}. This changes ${listed(paths)}, which is outside the folders it may change.${again}`,
			alwaysLabel: `Always allow changes in ${folders.join(', ')}`,
			alwaysTitle: `From now on ${o.asker === 'central' ? 'Agent Central' : 'this AI Agent'} may change files in ${folders.join(', ')}. The folder is in its folder list as "Can change".`
		};
	}
	const once = { ...base, kind: 'once' as const, missing: 'your OK', alwaysLabel: '', alwaysTitle: '' };
	switch (o.what) {
		case 'files':
			return { ...once, label: `your OK to change ${listed(paths)}`, heading: 'Outside the folders it may change', sentence: `${o.who} wants to ${lower(cut)}. This changes ${listed(paths)}, which is outside the folders it may change.${again}` };
		case 'git':
			return { ...once, label: 'your OK to change git hooks or settings', heading: 'Git hooks and settings', sentence: `${o.who} wants to ${lower(cut)}. This changes ${listed(paths)}. What is written there can start programs later by itself, so it needs your OK each time.${again}` };
		case 'records': {
			// (no Always allow: it would open the whole records of the project, also for programs that are not git)
			const { words, repository, about } = o.records!;
			return {
				...once, action: `${words.charAt(0).toUpperCase()}${words.slice(1)} in ${repository}`, label: `your OK to ${words} in ${repository}`, heading: 'Outside the folders it may change',
				sentence: `${o.who} wants to ${words} in ${repository}. ${about.join(' ')}${again}`,
				details: { summary: 'The files git wanted to change', text: paths.join('\n') }
			};
		}
		case 'outside':
			return { ...once, label: 'your OK to run it without the folder limit', heading: 'Leaves its folders', onceLabel: 'Allow once', sentence: `${o.who} wants to ${lower(cut)}. It wants to ${paths.join(' and to ')}, which cannot be kept to its folders. If you allow it, this one program runs without the folder limit and can change any of your files.${o.ran ? ` ${runsAgainWords(run.tool)}` : ''}` };
		case 'failed':
			return { ...once, label: 'your OK to run it without the folder limit', heading: 'The folder limit does not work', sentence: `${o.who} wants to ${lower(cut)}. AnyAgent could not limit it to its folders, so it did not run. If you allow it, this one program runs without the limit and can change any of your files.\nOriginal error: ${o.failed ?? ''}` };
	}
}

const GO_ON = 'Go on with the rest of the task without it. Do not try it another way and do not run it again. At the end, say what you could not do because of it.';

/** Why a program did not get a place: `nobody`: nobody can be asked; `no_answer` (CI-284): the user was asked and did not answer in time. */
export type LimitDenied = 'deny' | 'cancelled' | 'nobody' | 'no_answer' | 'before';

/** What the AI reads after a "no", or when nobody can be asked. */
export function limitDeniedNote(what: string, reason: LimitDenied, ran: boolean): string {
	const start = ran ? `AnyAgent stopped it: it wanted to ${what}, and that is outside the folders this run may change.` : `Not run: it wants to ${what}, and that is outside the folders this run may change.`;
	const said = reason === 'deny' ? ' The user did not allow it.' : reason === 'before' ? ' The user did not allow this before in this run.' : reason === 'cancelled' ? ' The run stopped while it waited for the user.' : reason === 'no_answer' ? ' The user was asked and nobody answered in time; the user did not say no.' : ' Nobody could be asked.';
	return `${start}${said}${ran ? ' What it did before that stays done.' : ''} ${GO_ON}`;
}

export function changeWords(paths: readonly string[]): string {
	return `change ${listed(paths)}`;
}

/**
 * CI-285: a program that could not start its own sandbox inside the limit, by its words (Electron and Chrome crash then).
 * Also when the command as a whole says 0: the words were "> log; echo $?" or came from one of several programs.
 */
export function ownSandboxHint(text: string, exitCode: number): string | undefined {
	return /sandbox(?:_apply|_init| initialization failed)[^\n]{0,120}operation not permitted|^Failed to initialize sandbox/im.test(text) || (exitCode !== 0 && /sandbox_apply|sandbox_init|sandbox initialization failed|Failed to initialize sandbox|sandbox-exec: /i.test(text))
		? 'A program in it could not start a sandbox of its own: AnyAgent already limits what it can change, and there cannot be two. Start it without its own sandbox (Electron and Chrome: --no-sandbox); AnyAgent\'s limit still holds it. ANYAGENT_INSIDE_LIMIT=1 is set for every program inside the limit, so a script can check it.'
		: undefined;
}

/** CI-268: what the system did not let a program read, when the program failed or said so (many look around by the way). */
function readsStopped(result: ILimitedResult): string | undefined {
	const paths = [...new Set((result.blocked ?? []).flatMap(b => b.kind === 'read' && b.path ? [b.path] : []))];
	if (!paths.length || (result.exitCode === 0 && !/operation not permitted|\bEPERM\b|PermissionError/i.test(`${result.stderr}\n${result.stdout}`))) {
		return undefined;
	}
	const secret = paths.filter(p => /\/\.ssh(\/|$)|\/Library\//.test(p));
	const whole = paths.filter(p => !secret.includes(p));
	return [
		whole.length ? `AnyAgent stopped it from listing or copying the whole folder ${listed(whole)}: the home folder and what lies above it stay closed as a whole. Name the folder or file you need in it, by its full path.` : '',
		secret.length ? `AnyAgent stopped it from reading ${listed(secret)}: this place is protected. Go on without it.` : ''
	].filter(Boolean).join(' ');
}

/** A hint when a program failed because of the limit without a place to ask for. */
export function limitHint(result: ILimitedResult, needs: IOutsideNeeds): string | undefined {
	const out: string[] = [];
	const text = `${result.stderr}\n${result.stdout}`;
	if (needs.never.length) {
		out.push(`AnyAgent stopped it from changing ${listed(needs.never)}: this is AnyAgent's own data, which programs of an AI never change.`);
	}
	const reads = readsStopped(result);
	if (reads) {
		out.push(reads);
	}
	const sandbox = ownSandboxHint(text, result.exitCode);
	if (sandbox) {
		out.push(sandbox);
	} else if (!reads && result.exitCode !== 0 && !needs.files.length && !needs.git.length && !needs.never.length && !needs.outside.length && /operation not permitted|\bEPERM\b/i.test(text)) {
		out.push('"Operation not permitted" can come from AnyAgent: programs of this run can only change files in the folders it may change and in the temporary folder. AnyAgent could not see which file it was.');
	}
	return out.length ? out.join(' ') : undefined;
}

/** A program of a component whose run an AI started: the limit of that AI, and the program as a request names it. */
export interface ILimitedStart {
	readonly limit: IAiRunLimit;
	readonly action: string;
	/** The run folder of a workflow run: AnyAgent made it for the files of its programs. */
	readonly approved?: readonly string[];
}

/** Undefined: no AI started the run, so its programs have no limit. */
export function limitedStart(limit: IAiRunLimit | undefined, action: string, approved?: readonly string[]): ILimitedStart | undefined {
	return limit ? { limit, action, ...(approved?.length ? { approved } : {}) } : undefined;
}

/** The error of a failed step with what the limit stopped. */
export function withLimitNote(error: string | undefined, note: string | undefined): string | undefined {
	return note ? [error, note].filter(Boolean).join('\n') : error;
}

/** The result of a tool (JSON) with what was stopped in it: a ticket can succeed although a program in it was held back. */
export function withStoppedNotes(text: string, notes: readonly string[]): string {
	const left = [...new Set(notes)].filter(n => !text.includes(JSON.stringify(n).slice(1, -1)));
	if (!left.length) {
		return text;
	}
	try {
		const v: unknown = JSON.parse(text);
		if (v && typeof v === 'object' && !Array.isArray(v)) {
			return JSON.stringify({ ...v, folder_limit: left.join('\n') }, undefined, 2);
		}
	} catch { /* no JSON */ }
	return `${text}\nfolder_limit: ${left.join('\n')}`;
}

/** Runs a tool that runs others with `limit`; the AI reads what was stopped in them. */
export async function runNoting<T extends { content?: readonly { readonly kind: string; readonly value?: unknown }[] }>(limit: IAiRunLimit | undefined, run: (limit: IAiRunLimit | undefined) => Promise<T>): Promise<T> {
	const notes: string[] = [];
	const result = await run(limit?.noting(notes));
	const first = notes.length ? result.content?.findIndex(c => c.kind === 'text') ?? -1 : -1;
	return first < 0 ? result : { ...result, content: result.content!.map((c, i) => i === first ? { ...c, value: withStoppedNotes(String(c.value ?? ''), notes) } : c) };
}

/** Limits of what runs now, where no object carries them (the tools of the registry, a run that starts others by itself). */
export class LimitsByKey {
	private readonly limits = new Map<string, IAiRunLimit>();

	constructor(private readonly most = 500) { }

	/** No limit: forgets an older one. */
	set(key: string, limit: IAiRunLimit | undefined): void {
		this.limits.delete(key);
		if (limit) {
			this.limits.set(key, limit);
			if (this.limits.size > this.most) {
				this.limits.delete(this.limits.keys().next().value!);
			}
		}
	}

	get(key: string): IAiRunLimit | undefined {
		return this.limits.get(key);
	}

	/** `run` with a limit for `key`. */
	async during<T>(key: string, limit: IAiRunLimit | undefined, run: () => Promise<T>): Promise<T> {
		this.set(key, limit);
		try {
			return await run();
		} finally {
			this.set(key, undefined);
		}
	}
}

/** By the id of a tool call of an AI. */
export const limitsOfToolCalls = new LimitsByKey();
/** By the id of a run (its record in the run history), from its start until what waits for it has been started. */
export const limitsOfTicketRuns = new LimitsByKey();
