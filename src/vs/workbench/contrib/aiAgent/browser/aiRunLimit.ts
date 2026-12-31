/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { generateUuid } from '../../../../base/common/uuid.js';
import { posix } from '../../../../base/common/path.js';
import { blockedPathsInOutput, closedListsOf, IBlockedAction, isInOrAt, IWriteLimit, mayWrite, mergeWriteLimits, runsLater, withAllowedFolders } from '../../../../platform/git/common/writeLimit.js';
import { outermostFolders } from '../common/aiAgentAccessRefusal.js';
import { gitFilesWords, gitRecordsOf, gitWords, IGitRecords, lockWords } from '../common/gitRecords.js';
import { buildLimitRequest, changeWords, gitPlaces, IAiRunLimit, ILimitedEnd, LimitDenied, ILimitedResult, ILimitedRun, ILimitGrants, limitDeniedNote, limitHint, NO_GRANTS, outsideNeeds, repositoryPlaceWords, tooWide, writeRulesOf } from '../common/aiRunLimit.js';
import { IProtectedPathHit } from '../common/codingTools.js';
import { buildProtectedRequest, IAskingRun, IPermissionAnswer, IPermissionRequest, isAllowAnswer, PermissionAsker, refusedRun } from '../common/permissionRequest.js';

/*
 * CI-276 (ANYAG-1093): the limit of one AI run (common/aiRunLimit.ts says what it is): runs programs inside it, asks the
 * user for what the system stopped, and runs them again with it. One request at a time.
 */

/** Requests of one program at most (each names everything found so far). */
const MAX_REQUESTS = 8;

/** What a run (or a chat) remembers. */
export interface ILimitMemory {
	/** Folders the user always allows (also stored in the settings of the AI). */
	readonly always: string[];
	/** Folders and files the user did not allow: not asked again. */
	readonly denied: string[];
}

export interface IAiRunLimitHost {
	readonly asker: PermissionAsker;
	/** The card (aiAgentLiveRuns key) or the chat. */
	readonly key: string;
	/** 'AI Agent "Builder"' / 'Agent Central'. */
	readonly who: string;
	/** Its folders now. */
	folders(): { readonly allowed: readonly string[]; readonly readOnly?: readonly string[] };
	/** The limit of the AI that started this run. */
	readonly outer?: IAiRunLimit;
	readonly memory: ILimitMemory;
	/** Shows the request and waits. Undefined: nobody can be asked. `stopped`: ends the wait. */
	ask?(request: IPermissionRequest, stopped?: () => boolean): Promise<IPermissionAnswer>;
	/** Stores "Always allow". */
	persist?(request: IPermissionRequest, answer: IPermissionAnswer): Promise<void>;
}

/** What the window knows (codingToolsService.ts). */
export interface IAiRunLimitDeps {
	readonly home?: string;
	/** Whether the file system takes a.txt and A.TXT for one file. */
	readonly ignoreCase: boolean;
	/** The system holds programs to the limit (macOS). Else they run as before, and only the file tools obey "Read only". */
	readonly enforced: boolean;
	/** AnyAgent's own data. */
	readonly never: readonly string[];
	/** CI-268: protected places that programs cannot read now. */
	closedReads?(): readonly string[];
	/** CI-268: folders it may read besides its own. */
	readable?(): readonly string[];
	realpath(path: string): Promise<string | undefined>;
	/** The project a folder lies in, else the folder. */
	suggestFolder(folder: string): Promise<string>;
	/** The protected location a file is in. */
	protectedHit(path: string): Promise<IProtectedPathHit | undefined>;
	/** The identity check of a protected location. */
	confirm(request: IPermissionRequest, answer: IPermissionAnswer): Promise<boolean>;
	readonly protectedWaitMs?: number;
}

export class AiRunLimit implements IAiRunLimit {
	constructor(
		private readonly host: IAiRunLimitHost,
		private readonly deps: IAiRunLimitDeps,
		private readonly extra: readonly string[] = [],
		/** Requests wait for each other; how long they waited for the user. */
		private readonly turn: { last: Promise<unknown>; waited: number } = { last: Promise.resolve(), waited: 0 },
		private readonly notes?: string[]
	) { }

	plus(folders: readonly string[] | undefined): IAiRunLimit {
		return folders?.length ? new AiRunLimit(this.host, this.deps, [...this.extra, ...folders], this.turn, this.notes) : this;
	}

	noting(notes: string[]): IAiRunLimit {
		return new AiRunLimit(this.host, this.deps, this.extra, this.turn, notes);
	}

	allow(folders: readonly string[]): void {
		this.host.memory.always.push(...folders);
	}

	writeLimit(): IWriteLimit {
		const f = this.host.folders();
		const own: IWriteLimit = { rules: writeRulesOf(f.allowed, f.readOnly), never: this.deps.never, ...(this.deps.closedReads ? { closedReads: this.deps.closedReads() } : {}) };
		const outer = this.host.outer?.writeLimit();
		return withAllowedFolders(outer ? mergeWriteLimits(outer, own) : own, [...(outer ? this.host.memory.always : []), ...this.extra]);
	}

	async mayChange(realPath: string): Promise<boolean> {
		const key = (p: string) => this.deps.ignoreCase ? p.replace(/\\/g, '/').toLowerCase() : p;
		return mayWrite((await this.withRealPaths(this.writeLimit())).rules.map(r => ({ ...r, path: key(r.path) })), key(realPath));
	}

	/** To compare with what the system names: real paths. (A program gets the paths as listed: the shared process looks at the links.) */
	private async withRealPaths(limit: IWriteLimit): Promise<IWriteLimit> {
		const real = async (p: string) => (await this.deps.realpath(p)) ?? p;
		return { ...limit, rules: await Promise.all(limit.rules.map(async r => ({ ...r, path: await real(r.path) }))), never: await Promise.all((limit.never ?? []).map(real)) };
	}

	async limitFor(run: ILimitedRun, grants: ILimitGrants): Promise<IWriteLimit | undefined> {
		if (grants.unlimited || !this.deps.enforced) {
			return undefined;
		}
		const approved = run.approved ?? [];
		const limit = withAllowedFolders(this.writeLimit(), [...grants.folders, ...approved.filter(p => !runsLater(p))]);
		const places = [...grants.places, ...approved.filter(runsLater)];
		const mayRead = [...run.mayRead ?? [], ...this.deps.readable?.() ?? []];
		const closedReads = limit.closedReads?.filter(c => !mayRead.some(m => isInOrAt(m, c)));
		return { ...limit, ...(closedReads ? { closedReads } : {}), ...(mayRead.length ? { readable: mayRead } : {}), ...(places.length ? { places } : {}), ...(run.own?.length ? { own: run.own } : {}) };
	}

	async run<T extends ILimitedResult>(run: ILimitedRun, start: (limit: IWriteLimit | undefined) => Promise<T>): Promise<ILimitedEnd<T>> {
		let grants = NO_GRANTS;
		const before = this.turn.waited;
		for (let i = 0; ; i++) {
			const result = await start(await this.limitFor(run, grants));
			const end = await this.settle(run, result, grants, i >= MAX_REQUESTS);
			if (!end.again) {
				return { result, waitedMs: this.turn.waited - before, ...(end.note ? { note: end.note } : {}), ...(end.denied ? { denied: true } : {}) };
			}
			grants = end.again;
			await run.again?.();
		}
	}

	async settle(run: ILimitedRun, result: ILimitedResult, grants: ILimitGrants, last = false): Promise<{ readonly again?: ILimitGrants; readonly note?: string; readonly denied?: boolean }> {
		const end = await this.settleOnce(run, result, grants, last);
		if (end.denied && end.note) {
			this.notes?.push(end.note);
		}
		return end;
	}

	private async settleOnce(run: ILimitedRun, ended: ILimitedResult, grants: ILimitGrants, last: boolean): Promise<{ readonly again?: ILimitGrants; readonly note?: string; readonly denied?: boolean }> {
		const result = ended.readWords && !ended.blocked?.length ? { ...ended, blocked: await this.namedInWords(run, ended, grants) } : ended;
		if (!this.deps.enforced) {
			return {};
		}
		if (grants.unlimited || (!result.blocked?.length && !result.limitFailed && result.exitCode === 0)) {
			return allowedNote(result.exitCode === 0 ? { ...grants, locksLeft: [] } : grants);
		}
		const locks = result.gitLocks?.length ? lockWords(result.gitLocks) : undefined;
		const next: ILimitGrants = { ...grants, locksLeft: [...grants.locksLeft ?? [], ...(result.gitLocks ?? []).filter(l => !l.removed && !grants.locksLeft?.some(o => o.path === l.path))] };
		const limit = await this.limitFor(run, grants);
		const real = limit && await this.withRealPaths(limit);
		const needs = outsideNeeds(result, real, this.deps.home);
		const hint = limitHint(result, needs);
		if (last || (!needs.files.length && !needs.git.length && !needs.outside.length && !needs.failed)) {
			const note = [allowedNote(next).note, result.gitLocks?.some(l => l.removed) ? lockWords(result.gitLocks.filter(l => l.removed)) : '', hint].filter(Boolean).join(' ');
			return note ? { note } : {};
		}
		const ran = !needs.failed;
		const denied = (what: string, reason: LimitDenied) => ({ denied: true, note: [limitDeniedNote(what, reason, ran), locks, hint].filter(Boolean).join(' ') });
		if (needs.failed) {
			const a = await this.ask(buildLimitRequest({ ...this.base(run), what: 'failed', paths: [], ran: false, failed: needs.failed }), run);
			return isAllowAnswer(a) ? { again: { ...next, unlimited: true } }
				: { denied: true, note: `Not run: AnyAgent could not limit this program to the folders this run may change${a.answer === 'deny' ? ', and the user did not allow it to run without the limit' : ''}. ${GO_ON_SHORT} Original error: ${needs.failed}` };
		}
		if (needs.files.length) {
			// (which of them git itself wanted: a guess, read from the words of the program, counts when the line runs git)
			const gitText = /\bgit\b/.test(run.text);
			const byGit = needs.files.filter(f => result.blocked?.some(b => b.path === f && (/^git(-|$)/.test(b.program) || (b.guessed && gitText))));
			const r = await this.askFiles(run, needs.files, true, byGit, locks);
			if (r.no) {
				return denied(r.words ?? changeWords(r.paths), r.no);
			}
			return { again: { ...next, folders: [...grants.folders, ...r.folders], places: [...grants.places, ...r.places] } };
		}
		if (needs.git.length) {
			const places = gitPlaces(needs.git);
			if (places.every(p => grants.places.includes(p))) {
				return hint ? { note: hint } : {};
			}
			if (this.wasDenied(places)) {
				return denied(changeWords(needs.git), 'before');
			}
			const a = await this.ask(buildLimitRequest({ ...this.base(run), what: 'git', paths: needs.git, ran, ...(locks ? { locks } : {}) }), run, places);
			if (!isAllowAnswer(a)) {
				return denied(changeWords(needs.git), whyNot(a));
			}
			return { again: { ...next, places: [...grants.places, ...places] } };
		}
		if (this.wasDenied(needs.outside)) {
			return denied(needs.outside.join(' and to '), 'before');
		}
		const a = await this.ask(buildLimitRequest({ ...this.base(run), what: 'outside', paths: needs.outside, ran, ...(locks ? { locks } : {}) }), run, needs.outside);
		if (!isAllowAnswer(a)) {
			return denied(needs.outside.join(' and to '), whyNot(a));
		}
		return { again: { ...next, unlimited: true } };
	}

	/** The system's reports are sometimes lost: the files outside that the error of a step names. */
	private async namedInWords(run: ILimitedRun, result: ILimitedResult, grants: ILimitGrants): Promise<IBlockedAction[]> {
		const limit = await this.limitFor(run, grants);
		const out: IBlockedAction[] = [];
		if (this.deps.enforced && limit) {
			const { rules } = await this.withRealPaths(limit);
			const notRead = this.deps.home ? closedListsOf(this.deps.home, [...rules.map(r => r.path), ...limit.readable ?? []]) : [];
			for (const b of blockedPathsInOutput(result.stderr, p => posix.resolve(run.cwd ?? '/', p), p => isInOrAt(p, '/tmp') || isInOrAt(p, '/private/tmp'))) {
				const folder = await this.deps.realpath(posix.dirname(b.path!));
				const path = await this.deps.realpath(b.path!) ?? (folder ? posix.join(folder, posix.basename(b.path!)) : b.path!);
				if (notRead.includes(path) || limit.closedReads?.some(c => isInOrAt(path, c))) {
					out.push({ ...b, kind: 'read', path });
					continue;
				}
				if ((!mayWrite(rules, path) || runsLater(path)) && ![...limit.places ?? [], ...limit.own ?? []].some(p => isInOrAt(path, p))) {
					out.push({ ...b, path });
				}
			}
		}
		return out;
	}

	async askFirst(run: ILimitedRun, paths: readonly string[]): Promise<IAskingRun | { readonly approved: readonly string[] }> {
		const r = await this.askFiles(run, paths, false);
		if (r.no) {
			const text = JSON.stringify({ success: false, error: limitDeniedNote(changeWords(r.paths), r.no, false), user_answer: r.no === 'deny' || r.no === 'before' ? 'not allowed' : 'no answer' }, undefined, 2);
			const refused = r.request && r.answer ? refusedRun(r.request, r.answer) : undefined;
			return { text, isError: true, ...(refused?.notRun ? { notRun: refused.notRun } : {}) };
		}
		return { approved: [...r.folders, ...r.places] };
	}

	private base(run: ILimitedRun) {
		return { id: generateUuid(), key: this.host.key, asker: this.host.asker, who: this.host.who, run };
	}

	/** The folders (or exact files) to allow for files outside, after the user's answer. `byGit`: those git itself wanted. */
	private async askFiles(run: ILimitedRun, files: readonly string[], ran: boolean, byGit: readonly string[] = [], locks?: string): Promise<{ readonly words?: string; readonly folders: readonly string[]; readonly places: readonly string[]; readonly paths: readonly string[]; readonly no?: LimitDenied; readonly request?: IPermissionRequest; readonly answer?: IPermissionAnswer }> {
		const told = locks ? { locks } : {};
		// CI-281: the records of a repository, by their folder
		const records = new Map<string, { readonly of: IGitRecords; readonly files: string[] }>();
		for (const f of byGit) {
			const of = await gitRecordsOf(f, async p => !!(await this.deps.realpath(p)));
			if (of) {
				records.set(of.folder, { of, files: [...records.get(of.folder)?.files ?? [], f] });
			}
		}
		const denied = files.filter(f => this.wasDenied([f]));
		if (denied.length) {
			const known = [...records.values()].find(r => denied.every(f => r.files.includes(f) && !runsLater(f)));
			if (known) {
				return { folders: [], places: [], paths: denied, no: 'before', words: recordWords(run, known.of) };
			}
			return { folders: [], places: [], paths: denied, no: 'before' };
		}
		// protected locations first: each needs the identity check
		const places: string[] = [];
		let rest: string[] = [];
		for (const f of files) {
			const hit = places.some(p => isInOrAt(f, p)) ? undefined : await this.deps.protectedHit(f);
			if (!hit) {
				rest.push(f);
				continue;
			}
			const request: IPermissionRequest = {
				...buildProtectedRequest({
					...this.base(run), tool: run.tool ?? 'anyagent_run_component', args: run.args ?? { run: run.text }, hit: { ...hit, access: 'change' }, neutralFolder: '',
					...(this.deps.protectedWaitMs !== undefined ? { waitMs: this.deps.protectedWaitMs } : {}), ...(run.why ? { why: run.why } : {})
				}), limit: { paths: [f], what: 'files', ran, action: run.action, ...told }
			};
			let a = await this.ask(request, run);
			if (isAllowAnswer(a) && !(await this.deps.confirm(request, a))) {
				a = { answer: 'deny' };
			}
			if (!isAllowAnswer(a)) {
				this.remember(a, [f]);
				return { folders: [], places: [], paths: [f], no: whyNot(a), request, answer: a };
			}
			places.push(f, ...gitPlaces([f]));
		}
		if (!rest.length) {
			return { folders: [], places, paths: files };
		}
		const opened: string[] = [];
		for (const r of records.values()) {
			// (only git's records themselves; hooks and settings in them stay closed, unless they are what git wants)
			const inside = r.files.filter(f => rest.includes(f));
			const plain = inside.filter(f => !runsLater(f));
			const hooks = inside.filter(runsLater);
			if (plain.length) {
				const request = buildLimitRequest({ ...this.base(run), what: 'records', paths: plain, ran, records: { ...r.of, words: gitWords(run.text), about: [gitFilesWords(run.text), await this.repositoryPlace(r.of.top)].filter(Boolean) }, ...told });
				const a = await this.ask(request, run, [r.of.folder]);
				if (!isAllowAnswer(a)) {
					return { folders: [], places: [], paths: plain, no: whyNot(a), request, answer: a, words: recordWords(run, r.of) };
				}
				opened.push(r.of.folder);
			}
			if (hooks.length) {
				const exactly = gitPlaces(hooks);
				const request = buildLimitRequest({ ...this.base(run), what: 'git', paths: hooks, ran, ...told });
				const a = await this.ask(request, run, exactly);
				if (!isAllowAnswer(a)) {
					return { folders: [], places: [], paths: hooks, no: whyNot(a), request, answer: a };
				}
				places.push(...exactly);
			}
			rest = rest.filter(f => !inside.includes(f));
		}
		const folders: string[] = [];
		const exact: string[] = [];
		for (const f of rest) {
			const folder = await this.folderFor(f);
			if (folder) {
				folders.push(folder);
			} else {
				exact.push(...gitPlaces([f]));
			}
		}
		const outer = outermostFolders(folders);
		if (outer.length) {
			const request = buildLimitRequest({ ...this.base(run), what: 'files', paths: rest.filter(f => outer.some(o => isInOrAt(f, o))), folders: outer, ran, ...told });
			const a = await this.ask(request, run, outer);
			if (!isAllowAnswer(a)) {
				return { folders: [], places: [], paths: request.limit!.paths, no: whyNot(a), request, answer: a };
			}
		}
		if (exact.length) {
			const named = rest.filter(f => !outer.some(o => isInOrAt(f, o)));
			const request = buildLimitRequest({ ...this.base(run), what: 'files', paths: named, ran, ...told });
			const a = await this.ask(request, run, named);
			if (!isAllowAnswer(a)) {
				return { folders: [], places: [], paths: named, no: whyNot(a), request, answer: a };
			}
		}
		return { folders: [...opened, ...outer], places: [...places, ...exact], paths: files };
	}

	/** CI-281: why a repository is asked for, by the folders of the card. */
	private async repositoryPlace(top: string): Promise<string> {
		const { rules } = await this.withRealPaths(this.writeLimit());
		const inside = rules.filter(r => r.write && r.path !== top && isInOrAt(r.path, top)).map(r => r.path);
		return repositoryPlaceWords(this.host.asker, top, outermostFolders(inside), rules.some(r => !r.write && isInOrAt(top, r.path)));
	}

	/** The folder to offer for a file: its project; in a folder that may be changed: the "Read only" folder it is in. Undefined: too wide. */
	private async folderFor(file: string): Promise<string | undefined> {
		const parent = file.slice(0, Math.max(1, file.lastIndexOf('/')));
		const project = await this.deps.suggestFolder(parent);
		const folder = (await this.deps.realpath(project)) ?? project;
		const closed = (await this.withRealPaths(this.writeLimit())).rules.filter(r => !r.write && isInOrAt(file, r.path)).sort((a, b) => b.path.length - a.path.length)[0];
		if (closed && (closed.path.length > folder.length || !isInOrAt(file, folder))) {
			return closed.path;
		}
		return !tooWide(folder, this.deps.home) && isInOrAt(file, folder) ? folder : !tooWide(parent, this.deps.home) ? parent : undefined;
	}

	private wasDenied(what: readonly string[]): boolean {
		return what.length > 0 && what.every(w => this.host.memory.denied.some(d => isInOrAt(w, d)));
	}

	private remember(a: IPermissionAnswer, what: readonly string[]): void {
		if (a.answer === 'deny') {
			this.host.memory.denied.push(...what);
		}
	}

	/** `what` it is about: a "no" and an "Always allow" count also for the requests that wait for their turn. */
	private async ask(request: IPermissionRequest, run: ILimitedRun, what: readonly string[] = []): Promise<IPermissionAnswer> {
		const ask = this.host.ask;
		if (!ask) {
			return { answer: 'timeout', waitedSec: 0 };
		}
		const allowed = async () => (request.kind === 'folder' || request.limit?.what === 'records') && (await Promise.all(what.map(f => this.mayChange(f)))).every(may => may);
		const before = await allowed();
		const turn = this.turn.last.then(async () => {
			if (run.stopped?.()) {
				return { answer: 'cancelled' } satisfies IPermissionAnswer;
			}
			if (!before && await allowed()) {
				// "Always allow" of the request before it
				return { answer: 'once' } satisfies IPermissionAnswer;
			}
			if (this.wasDenied(what)) {
				return { answer: 'deny' } satisfies IPermissionAnswer;
			}
			const from = Date.now();
			try {
				const a = await ask.call(this.host, request, run.stopped);
				this.remember(a, what);
				if (request.kind === 'folder' && (a.answer === 'always' || a.answer === 'all')) {
					// (before the next request has its turn: it can be about the same folder)
					this.allow(what);
					await this.host.persist?.(request, a);
				}
				return a;
			} finally {
				this.turn.waited += Date.now() - from;
			}
		});
		this.turn.last = turn.catch(() => undefined);
		return turn;
	}
}

const GO_ON_SHORT = 'Go on with the rest of the task without it, and say so at the end.';

function whyNot(a: IPermissionAnswer): LimitDenied {
	return a.answer === 'deny' ? 'deny' : a.answer === 'cancelled' ? 'cancelled' : a.waitedSec ? 'no_answer' : 'nobody';
}

function recordWords(run: ILimitedRun, of: IGitRecords): string {
	return `${gitWords(run.text)} in ${of.repository}`;
}

/** What the AI should know of what the user allowed, and of a git lock that is still there. */
function allowedNote(grants: ILimitGrants): { readonly note?: string } {
	const note = [allowedWords(grants), grants.locksLeft?.length ? lockWords(grants.locksLeft) : ''].filter(Boolean).join(' ');
	return note ? { note } : {};
}

function allowedWords(grants: ILimitGrants): string {
	const what = [...grants.folders, ...grants.places.filter(p => !p.endsWith('.lock'))];
	return grants.unlimited ? 'The user allowed it to run without the folder limit this one time.'
		: what.length ? `The user allowed it to ${changeWords(what)}, so this one command ran again.` : '';
}
