/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { groupByMap } from '../../../../base/common/collections.js';
import { IFileBeforeAfter } from './fileProgress.js';
import { PROTECTED_NOT_RECORDED } from './protectedRecord.js';

/*
 * CI-259 (ANYAG-1040): restore points of the files an AI Agent card changes. A real run changed 12 files over 600 steps
 * without one commit and broke its own working code with no way back.
 *
 * - Point 1 holds each file as it was before the run first changed it; one more point is kept whenever an item of the
 *   plan is finished (only when files changed since), and one before the agent goes back, so that this can be undone.
 * - Only copies of files are kept, in AnyAgent's own data folder (browser/restorePointRun.ts). Git is never written to.
 * - Files changed through commands are found as in CI-251 (what git and the files show around the command).
 * - AI-07: several tasks of a run may change files at the same time. They share one record; each file knows who changed it.
 *
 * This file holds the pure parts: the record of the points, its limits and the tool's texts.
 */

export const RESTORE_POINTS_TOOL = 'anyagent_restore_points';

export const RESTORE_LIMITS = {
	/** A larger file is not kept. */
	fileBytes: 2 * 1024 * 1024,
	/** The copies of one run together, without pictures: older points go first, then new copies are left out. */
	runBytes: 50 * 1024 * 1024,
	/** AI-36: the pictures of one run together: the oldest ones go first. They never cost a point of the work. */
	pictureBytes: 60 * 1024 * 1024,
	/** The copies of all runs together, without pictures: the runs used longest ago go first. */
	allBytes: 300 * 1024 * 1024,
	/** AI-36: the pictures of all runs together: those of the runs used longest ago go first. */
	allPictureBytes: 200 * 1024 * 1024,
	/** A run not used for this many days is removed. */
	days: 14,
	/** Ten tasks at the same time make many: the one from before an attempt must still be there when the attempt is rejected. */
	points: 100,
	/** Of these, the ones of kind 'saved', and their copies: with more of them their oldest goes before a point of the work. */
	saved: 20,
	savedBytes: 10 * 1024 * 1024,
	/** The agent gets a list of the newest ones, and of kind 'saved' only a few. */
	listed: 30,
	listedSaved: 5,
	files: 500,
	/** Characters of the comparison of one file the agent gets. */
	diffChars: 12000
} as const;

/** The tool of the AI Agent card (its runner adds it; Agent Central has no run whose files it could go back to). */
export const RESTORE_POINTS_TOOL_DEF = {
	name: RESTORE_POINTS_TOOL,
	description: 'Go back to earlier contents of the files you changed. A point is kept before your first change and after each finished item. Use it when your changes broke something that worked. It never touches git.',
	inputSchema: {
		type: 'object',
		properties: {
			action: { type: 'string', enum: ['list', 'compare', 'restore'], description: 'compare: what changed since a point. restore: put the files back (can be undone).' },
			point: { type: 'integer', description: 'Point number, for compare and restore.' },
			path: { type: 'string', description: 'One file. Default: all files you changed.' }
		},
		required: ['action']
	}
} as const;

/** What a file was at one moment: the hash of its content, null: it did not exist, NOT_KEPT: not known. */
export type RestoreContent = string | null;
export const NOT_KEPT = '-';

/**
 * job, test, saved: kept for the agent engine (AI-07), which says in the title what the point is; test: only for the time a
 * test runs; saved: what a test left, because somebody else may have saved one of the files just then.
 */
export type RestorePointKind = 'start' | 'item' | 'back' | 'job' | 'test' | 'saved';

/**
 * AI-07: files are as at point `before` for a while, only to try something out, and then again as at point `after`. It is
 * in the record as long as that lasts: when AnyAgent ends meanwhile, the next one brings the files back.
 */
export interface IRestoreTry {
	readonly before: number;
	readonly after: number;
	readonly files: readonly string[];
	/** Whose work is taken away for the try, for the user. None: a test runs once more. */
	readonly work?: string;
	/** AI-120: a try that may leave nothing. The files are as it left them at `before`, and go to what they were before it at `after`. */
	readonly isBack?: true;
}

/** Who else worked on a file, up to one moment. */
export interface IRestoreMarks {
	/** The newest point before a change by somebody else that the run then built on. */
	others?: number;
	/** AI-07: the newest point before a change that was found around a command which does not name the file: nobody can tell who wrote it. */
	unsure?: number;
	/** AI-07: the tasks that changed it, each with the newest point before its last change. */
	by?: Record<string, number>;
}

export interface IRestorePoint {
	readonly n: number;
	kind: RestorePointKind;
	/** item: "item 2 (Search box)"; back: "going back to point 1". */
	title: string;
	readonly at: string;
	/** The files that differ from the point before (path: content). Point 1: the files before the run changed them. */
	files: Record<string, RestoreContent>;
	/** AI-07: the marks that differ from the point before: going back takes away what happened after the point, no more. */
	marks?: Record<string, IRestoreMarks>;
}

export interface IRestoreFile extends IRestoreMarks {
	/** The content after the run touched it last (NOT_KEPT: not known). Anything else on disk is somebody else's change. */
	last: RestoreContent;
	/** Why a content of it could not be kept (the newest reason). */
	why?: string;
	/** Never copied (protected, may hold secrets). */
	never?: boolean;
	/** CI-264: in a protected location: its name is not saved either (known only while the run goes on). */
	protected?: boolean;
	/** It could be run (macOS, Linux) before the run deleted it. */
	program?: boolean;
}

export interface IRestoreIndex {
	readonly v: 1;
	readonly id: string;
	/** AI-07: the records this one is a copy of (the ticket was moved or copied): a point the job names with their id is in here too. */
	readonly was?: readonly string[];
	/** The card (aiAgentLiveRuns key). */
	readonly key: string;
	readonly startedAt: string;
	usedAt: string;
	files: Record<string, IRestoreFile>;
	points: IRestorePoint[];
	/** Files changed after RESTORE_LIMITS.files others. */
	more?: string[];
	/** What is being tried out now. */
	tries?: IRestoreTry[];
	/** CI-264: the marker, when files in protected locations were changed too. */
	leftOut?: string;
	/** The bytes of each kept content. */
	sizes: Record<string, number>;
	/** AI-36: the kept contents that are pictures: nothing can be compared or shown as text in them. */
	pictures?: string[];
}

export function newRestoreIndex(id: string, key: string, at: string): IRestoreIndex {
	return { v: 1, id, key, startedAt: at, usedAt: at, files: {}, points: [{ n: 1, kind: 'start', title: '', at, files: {} }], sizes: {} };
}

/** The record as it is saved: without the names of files in protected locations; the marker says that there were some. */
export function savedRestoreIndex(index: IRestoreIndex): IRestoreIndex {
	const files = Object.entries(index.files).filter(([, f]) => !f.protected);
	return files.length === Object.keys(index.files).length ? index : { ...index, files: Object.fromEntries(files), leftOut: PROTECTED_NOT_RECORDED };
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

const isTry = (t: unknown) => isRecord(t) && Number.isInteger(t.before) && Number.isInteger(t.after) && Array.isArray(t.files) && t.files.every(f => typeof f === 'string') && (t.work === undefined || typeof t.work === 'string');

/** A saved record (undefined: not one, or damaged). */
export function parseRestoreIndex(text: string): IRestoreIndex | undefined {
	try {
		const r = JSON.parse(text) as IRestoreIndex;
		const ok = isRecord(r) && r.v === 1 && typeof r.id === 'string' && typeof r.key === 'string' && isRecord(r.files) && isRecord(r.sizes) && (r.pictures === undefined || Array.isArray(r.pictures))
			&& (r.was === undefined || Array.isArray(r.was)) && (r.tries === undefined || (Array.isArray(r.tries) && r.tries.every(isTry))) && Array.isArray(r.points) && r.points[0]?.kind === 'start' && r.points.every(p => isRecord(p) && Number.isInteger(p.n) && isRecord(p.files) && (p.marks === undefined || isRecord(p.marks)))
			&& Object.values(r.files).every(f => isRecord(f) && (f.by === undefined || (isRecord(f.by) && Object.values(f.by).every(n => Number.isInteger(n)))));
		return ok ? r : undefined;
	} catch {
		return undefined;
	}
}

/** What each file of the run was at point `n` (a file first changed later: as before the run). */
export function contentsAt(index: IRestoreIndex, n: number): Map<string, RestoreContent> {
	const out = new Map<string, RestoreContent>();
	for (const p of index.points.filter(x => x.n <= n)) {
		for (const [path, content] of Object.entries(p.files)) {
			out.set(path, content);
		}
	}
	return out;
}

/** The marks of a file at point `n` (none: nobody else, or a record of the code before AI-07). */
export function marksAt(index: IRestoreIndex, n: number, path: string): IRestoreMarks {
	return index.points.findLast(p => p.n <= n && !!p.marks && Object.hasOwn(p.marks, path))?.marks![path] ?? {};
}

/** The newest point in which the file is not what `content` says: going back to it, or to an older one, loses this content. */
export function lastPointWithout(index: IRestoreIndex, path: string, content: RestoreContent): number | undefined {
	let then: RestoreContent | undefined;
	let last: number | undefined;
	for (const p of index.points) {
		then = Object.hasOwn(p.files, path) ? p.files[path] : then;
		last = then !== content ? p.n : last;
	}
	return last;
}

/** The tasks that changed the file after point `n`. */
export function changedSince(file: IRestoreFile, n: number): string[] {
	return Object.entries(file.by ?? {}).filter(([, point]) => point >= n).map(([task]) => task);
}

/** Takes a point out; the next one takes over what only it said. Never point 1 or the newest. */
export function dropPoint(index: IRestoreIndex, n: number): boolean {
	const i = index.points.findIndex(p => p.n === n);
	if (i <= 0 || i >= index.points.length - 1) {
		return false;
	}
	const next = index.points[i + 1];
	next.files = { ...index.points[i].files, ...next.files };
	if (index.points[i].marks) {
		next.marks = { ...index.points[i].marks, ...next.marks };
	}
	index.points.splice(i, 1);
	return true;
}

/** Forgets the sizes of contents no point uses any more; returns their hashes. */
export function unusedContents(index: IRestoreIndex): string[] {
	const used = new Set(index.points.flatMap(p => Object.values(p.files)));
	const gone = Object.keys(index.sizes).filter(h => !used.has(h));
	gone.forEach(h => delete index.sizes[h]);
	if (index.pictures) {
		index.pictures = index.pictures.filter(h => used.has(h));
	}
	return gone;
}

export function keptBytes(index: IRestoreIndex): number {
	return Object.values(index.sizes).reduce((a, b) => a + b, 0);
}

export function pictureBytes(index: IRestoreIndex): number {
	return (index.pictures ?? []).reduce((n, hash) => n + (index.sizes[hash] ?? 0), 0);
}

/**
 * Forgets a picture that is not one of `needed`, in every point that has it: the one that was kept first of those that only
 * tests made (new files, only in their points), else the one that was kept first of all. False: there is none.
 */
export function dropPicture(index: IRestoreIndex, needed: ReadonlySet<RestoreContent>): boolean {
	const others = new Set(index.points.flatMap(p => Object.entries(p.files).filter(([path]) => (p.kind !== 'test' && p.kind !== 'saved') || index.points[0].files[path] !== null).map(([, content]) => content)));
	const free = (index.pictures ?? []).filter(hash => !needed.has(hash));
	const old = free.find(hash => !others.has(hash)) ?? free[0];
	for (const p of old === undefined ? [] : index.points) {
		Object.entries(p.files).filter(([, content]) => content === old).forEach(([path]) => p.files[path] = NOT_KEPT);
	}
	return old !== undefined;
}

export function pointTitle(p: IRestorePoint): string {
	return p.kind === 'start' ? 'before your first change' : p.kind === 'item' ? `after ${p.title}` : p.kind === 'job' || p.kind === 'test' || p.kind === 'saved' ? p.title : `before ${p.title}`;
}

/** "a.ts, b.ts and 3 more" */
export function someNames(names: readonly string[], max = 4): string {
	return `${names.slice(0, max).join(', ')}${names.length > max ? ` and ${names.length - max} more` : ''}`;
}

const TOKEN_LIKE = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}\b|xox[abposr]-[A-Za-z0-9-]{10,}|GOCSPX-[A-Za-z0-9_-]{10,}|sk-(?=[A-Za-z_-]*\d)(?:proj-|ant-)?[A-Za-z0-9_-]{16,})/;

/** Whether a text holds a private key or something shaped like a real access token. */
export function holdsSecret(text: string): boolean {
	return TOKEN_LIKE.test(text);
}

/** A call of the tool that changes nothing. */
export function isRestoreLookup(tool: string, args: Readonly<Record<string, unknown>>): boolean {
	return tool === RESTORE_POINTS_TOOL && args.action !== 'restore';
}

/** A point that was kept. */
export interface IRestoreKept {
	/** For the timeline ("2, after item 1 (Search box): a.ts, b.ts"). */
	readonly line: string;
	/** For the agent. */
	readonly note: string;
}

/** What the coding tools tell the restore points while ONE call runs (ICodingToolContext.restore). */
export interface IRestoreWatch {
	/** The content a file has before the call (undefined: it does not exist), before anything changes. `program`: it can be run. */
	hold(path: string, bytes: Uint8Array | undefined, program?: boolean): void;
	/** Right before a file tool writes: the first content of the file is saved first. Never throws. */
	aboutToChange(path: string): Promise<void>;
	/** AI-07: before a command runs: which files it works on (`isNew`: it was not there before). What else changes while it runs may be somebody else's work. */
	names(isNamed: (path: string) => boolean): void;
	/** Runs the tool. `check`: the path check of an edit (for compare: of a read); a refusal stops the call. */
	runTool<R>(args: Readonly<Record<string, unknown>>, check: (path: string) => Promise<IRestorePathCheck<R>>): Promise<IRestoreToolRun | IRestoreRefused<R>>;
}

/** One call from its beginning to its end: calls that go on at the same time never see what another one holds. */
export interface IRestoreCall extends IRestoreWatch {
	/** The files the call changed (none: what was held is only forgotten). Never throws. */
	after(changed: readonly IFileBeforeAfter[]): Promise<void>;
}

/** A path the call may not use: the refusal of the caller. */
export interface IRestoreRefused<R> {
	readonly refused: R;
	readonly data?: undefined;
}
export type IRestorePathCheck<R> = { readonly real: string } | { readonly refused: R; readonly real?: undefined };

export interface IRestoreToolRun {
	readonly data: Record<string, unknown>;
	readonly error?: string;
	/** The files that were put back. */
	readonly files?: readonly IFileBeforeAfter[];
	/** For the timeline. */
	readonly wentBack?: string;
}

/** The reminder after a finished item, when the task asks for commits. */
export function commitReminder(names: readonly string[], perhaps: readonly IPerhapsOwn[] = []): string {
	const own = names.length ? `The task asks for commits, and this is not committed yet: ${someNames(names, 8)}. Commit now, the way the task says (only files that belong to your work).` : '';
	const [them, was] = perhaps.length > 1 ? ['them', 'These files'] : ['it', 'This file'];
	const lines = [...groupByMap([...perhaps], p => p.command.replace(/\s+/g, ' ').trim())].map(([command, files]) => `- ${someNames(files.map(f => f.path), 8)}, while this ran: ${command.length > 200 ? `${command.slice(0, 200)}...` : command}`);
	return [own, perhaps.length ? `${own ? '' : 'The task asks for commits. '}${was} changed while a command of yours ran that does not name ${them}, and ${perhaps.length > 1 ? 'they are' : 'it is'} not committed either:\n${lines.join('\n')}\nWhen your command wrote ${them}, ${perhaps.length > 1 ? 'they belong' : 'it belongs'} to your work: commit ${them} too. When somebody else did, leave ${them}.` : ''].filter(x => x).join('\n');
}

/** AI-43: a file that is perhaps the work of a command that ran when it changed (`command`). */
export interface IPerhapsOwn {
	readonly path: string;
	readonly command: string;
}
