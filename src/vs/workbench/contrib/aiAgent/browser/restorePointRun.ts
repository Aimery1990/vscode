/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { hashAsync } from '../../../../base/common/hash.js';
import { isLinux } from '../../../../base/common/platform.js';
import { dirname, isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { FileOperationResult, FileSystemProviderCapabilities, IFileService, toFileOperationResult } from '../../../../platform/files/common/files.js';
import { isLikelySecretPath, looksBinary, unifiedDiff } from '../common/codingTools.js';
import { IFileBeforeAfter } from '../common/fileProgress.js';
import { pictureTypeOf } from '../common/pictures.js';
import { changedSince, contentsAt, dropPicture, dropPoint, holdsSecret, IRestoreCall, IRestoreIndex, IRestoreKept, IRestoreMarks, IRestorePathCheck, IRestorePoint, IRestoreRefused, IRestoreToolRun, IRestoreTry, keptBytes, lastPointWithout, marksAt, newRestoreIndex, NOT_KEPT, parseRestoreIndex, pictureBytes, pointTitle, RESTORE_LIMITS, RestoreContent, RestorePointKind, savedRestoreIndex, someNames, unusedContents } from '../common/restorePoints.js';
import { ITemporaryPlaces, temporaryPlaces } from '../common/orchestration/ownTemporary.js';
import { IJobPoints } from './orchestration/jobHost.js';
import { LARGE_FILE_TEXT, LFS_POINTER, NOT_KNOWN_BEFORE, TEXT_NOT_KNOWN } from '../common/repoEvidence.js';

/*
 * CI-259: the restore points of one AI Agent run on disk (common/restorePoints.ts): `<root>/<id>/index.json` and one file
 * per content in `<root>/<id>/contents`, below AnyAgent's own user data folder, which the AI's tools never use. The
 * record is saved after every call that changed a file, so Stop, Continue and a restart lose nothing. A write that fails
 * is said once and never stops the run.
 *
 * AI-07: several calls of a run go on at the same time. What a file was before a call belongs to that call (`begin`); the
 * record belongs to the run, and everything that reads or changes it runs one after the other.
 *
 * The engine puts files back by itself (`forJob`), and nobody is asked. So it never takes away what somebody else may have
 * written, never goes through a link, and never changes what the run may not change now without asking.
 */

export interface IRestoreHost {
	readonly files: IFileService;
	/** Where all runs keep their points. */
	readonly root: URI;
	/** Whether a file is in a protected location (also one the user allowed the AI to use). */
	isProtected(path: string): Promise<boolean>;
	/** The path as the user and the agent see it. */
	shown(path: string): string;
	/** Of `paths`, the ones git lists as not committed (not in a repository: none). */
	notCommitted(paths: readonly string[]): Promise<string[]>;
	/** Whether the run may change this file now without asking. What the user allowed for one call was for that call. */
	mayChange(path: string): Promise<boolean>;
	/** Makes a file a program again (macOS, Linux). False: it could not be done. */
	makeProgram(path: string): Promise<boolean>;
	/** AI-07: these files went back to an earlier content (`bytes` undefined: deleted). */
	wentBack?(files: readonly { readonly path: string; readonly bytes?: VSBuffer }[]): Promise<void>;
	/** Waits until nobody else in any window tries something out in this record; the caller has it until it calls the result. A window that is gone holds nothing. */
	hold?(id: string): Promise<() => void>;
}

/** One call, from `begin` to `after`. */
interface ICall {
	/** The task it works for, when several are worked on at the same time. */
	readonly task: string | undefined;
	readonly began: number;
	/** The files a file tool writes in this call: another call may write the same one meanwhile, and it is still the work of the run. */
	readonly writes: Set<string>;
	/** A command: whether it works on the file. */
	isNamed?: (path: string) => boolean;
	/**
	 * What files were before the call, and what the run had left in them at that moment. `left` undefined: nobody can tell,
	 * because another call was changing the file just then, or the run had not changed it yet.
	 */
	readonly held: Map<string, { readonly bytes: VSBuffer | null; readonly left: RestoreContent | undefined; readonly program?: boolean }>;
}

/** The path that means every file the run changed, also what only changed while a command ran. (A new one of those stays: nobody has a copy of it.) */
const ALL_FILES = '*';

/** What going back did: the files put back, the ones left as they are with the reason, the ones somebody else's change is gone from too. */
interface IWentBack {
	readonly done: readonly IFileBeforeAfter[];
	readonly left: readonly string[];
	/** So many more files are left than `left` has lines. */
	readonly more?: number;
	readonly mixed: readonly string[];
	/** AI-43: the ones that changed while a command ran that does not name them, put back all the same. */
	readonly guessed: readonly string[];
	/** The point with the files as they were before. */
	readonly undo?: number;
	/** Why nothing was tried at all. */
	readonly failed?: string;
}

type Now = { readonly hash: RestoreContent; readonly bytes?: VSBuffer; readonly picture?: boolean; readonly why?: string };

const NONE: Now = { hash: null };
const unknown = (why: string): Now => ({ hash: NOT_KEPT, why });
const errText = (err: unknown) => err instanceof Error ? err.message : String(err);
/** (null is an answer too: it did not exist) */
const at = (contents: ReadonlyMap<string, RestoreContent>, path: string): RestoreContent => contents.has(path) ? contents.get(path)! : NOT_KEPT;
const LINK = 'a link leads to another place there now';
const TOO_LARGE = `larger than ${RESTORE_LIMITS.fileBytes / 1024 / 1024} MB`;
/** Texts that stand for a content that is not known (they start like TEXT_NOT_KNOWN). Two different ones, or a file would look unchanged. */
const notKnownThen = (why: string) => `${NOT_KNOWN_BEFORE} is not known: ${why}`;
const notKnownNow = (why: string) => `${LARGE_FILE_TEXT}, or one whose content is not read: ${why}]`;
const PICTURE = 'a picture';
/** The text of a content that is kept (`noText`: what stands for a picture). */
const textOf = (bytes: VSBuffer | undefined, noText: (why: string) => string) => bytes && pictureTypeOf(bytes.buffer) ? noText(PICTURE) : bytes?.toString();

export class RestorePointRun {
	/** Everything that reads or changes the record. (A method that is queued must not wait for another queued one.) */
	private readonly order = new Sequencer();
	/** The call that changes a file right now (the newest one), from before it writes until its `after`. */
	private readonly writing = new Map<string, ICall>();
	/** The calls that go on now. */
	private readonly calls = new Set<ICall>();
	/** The points a test needs until it is over, and how often. */
	private readonly inUse = new Map<number, number>();
	private saveError: string | undefined;
	private toldSaveError = false;
	private cleaned = false;
	/** Nobody else ends what is being tried out here (IRestoreHost.hold), and how many tries go on. */
	private holding: { readonly over: Promise<(() => void) | undefined>; tries: number } | undefined;
	/** Files are as they were before AnyAgent ended in the middle of a try: what the user is told. */
	private back: string | undefined;

	private constructor(private readonly host: IRestoreHost, private readonly index: IRestoreIndex) { }

	/** The points of the run `id` (Continue), else of a new run. Never throws. */
	static async open(host: IRestoreHost, key: string, id: string | undefined): Promise<RestorePointRun> {
		const at = new Date().toISOString();
		if (id && /^[A-Za-z0-9-]{8,64}$/.test(id)) {
			const back = await RestorePointRun.endTriesOf(host, id);
			try {
				const folder = URI.joinPath(host.root, id);
				const index = parseRestoreIndex((await host.files.readFile(URI.joinPath(folder, 'index.json'))).value.toString());
				if (index?.key === key) {
					index.usedAt = at;
					const run = new RestorePointRun(host, index);
					run.back = back?.text;
					return run;
				}
				if (index) {
					// the ticket was moved or copied: this card goes on with its own copy
					const own: IRestoreIndex = { ...index, id: generateUuid(), was: [...index.was ?? [], index.id], key, usedAt: at };
					await host.files.copy(folder, URI.joinPath(host.root, own.id));
					const run = new RestorePointRun(host, own);
					run.back = back?.text;
					await run.save();
					return run;
				}
			} catch { /* gone (cleaned up) or damaged: new points from here */ }
		}
		return new RestorePointRun(host, newRestoreIndex(generateUuid(), key, at));
	}

	/** The run before ended in the middle of a try (IRestoreTry): what came back, for the user. */
	get broughtBack(): string | undefined {
		return this.back;
	}

	/** Brings back what a run left open when AnyAgent ended (IRestoreTry), once no window works on it. Undefined: nothing was open. Never throws. */
	static async endTriesOf(host: IRestoreHost, id: string): Promise<IBroughtBack | undefined> {
		const read = async () => parseRestoreIndex((await host.files.readFile(URI.joinPath(host.root, id, 'index.json'))).value.toString());
		let over: (() => void) | undefined;
		try {
			if (!(await read())?.tries?.length) {
				return undefined;
			}
			over = await host.hold?.(id);
			const index = await read();
			const back = index?.tries?.length ? await new RestorePointRun(host, index).endTries() : undefined;
			return back && { key: index!.key, ...back };
		} catch {
			return undefined;
		} finally {
			over?.();
		}
	}

	/** What Continue needs to find the points again (known from the start: the saved progress may be older than the first change). */
	get id(): string {
		return this.index.id;
	}

	/** The files this run changed. */
	get paths(): string[] {
		return Object.keys(this.index.files);
	}

	/** A write that failed, said once. */
	takeProblem(): string | undefined {
		if (!this.saveError || this.toldSaveError) {
			return undefined;
		}
		this.toldSaveError = true;
		return `Restore points of the changed files could not be saved; the run goes on without them.\n\nOriginal error: ${this.saveError}`;
	}

	// ----- while calls run -----

	/** What one call uses until its `after` (ICodingToolContext.restore). `task`: the task it works for, when several are worked on at the same time. */
	begin(task?: string): IRestoreCall {
		const call: ICall = { task, began: Date.now(), writes: new Set(), held: new Map() };
		this.calls.add(call);
		return {
			hold: (path, bytes, program) => {
				if (!call.held.has(path)) {
					call.held.set(path, { bytes: bytes ? VSBuffer.wrap(bytes) : null, left: this.writing.has(path) ? undefined : this.index.files[path]?.last, program });
				}
			},
			aboutToChange: async path => {
				this.writing.set(path, call);
				call.writes.add(path);
				await this.inOrder(() => this.keepFirst(call, path));
			},
			names: isNamed => { call.isNamed = isNamed; },
			after: async changed => {
				await this.inOrder(() => this.ended(call, changed));
			},
			runTool: (args, check) => this.runTool(args, check, task)
		};
	}

	/** Another task may have written these files as well (its command ran at the same time): nobody takes them back alone. Never throws. */
	async mayBeOf(task: string, paths: readonly string[]): Promise<void> {
		await this.inOrder(async () => {
			paths.filter(p => Object.hasOwn(this.index.files, p)).forEach(p => this.mark(p, task));
			await this.save();
		});
	}

	/** Never throws: a copy that cannot be made or saved does not stop the run. */
	private async inOrder<T>(work: () => Promise<T>): Promise<T | undefined> {
		try {
			return await this.order.queue(work);
		} catch (err) {
			this.saveError ??= errText(err);
			return undefined;
		}
	}

	private async keepFirst(call: ICall, path: string): Promise<void> {
		const held = call.held.get(path);
		if (held && !Object.hasOwn(this.index.files, path)) {
			const before = await this.look(path, held.bytes);
			if (await this.track(path, before)) {
				const entry = this.index.files[path];
				entry.last = entry.never ? NOT_KEPT : before.hash;
				await this.save();
			}
		}
	}

	private async ended(call: ICall, changed: readonly IFileBeforeAfter[]): Promise<void> {
		try {
			for (const f of changed) {
				const known = this.index.files[f.path];
				const held = call.held.get(f.path);
				// (a file that got another name has the age of the old one)
				const moved = f.before === undefined && f.after !== undefined && changed.some(o => o.after === undefined && o.before === f.after);
				const before = held ? await this.look(f.path, held.bytes) : moved ? NONE : await this.fromText(f, call.began);
				if (known) {
					const left = held ? held.left : known.last;
					// (held and not to be kept: surely another content than the one the run left)
					const others = left !== undefined && left !== NOT_KEPT && (held || before.hash !== NOT_KEPT) && before.hash !== left ? lastPointWithout(this.index, f.path, before.hash) : undefined;
					if (others !== undefined) {
						known.others = Math.max(others, known.others ?? 0);
					}
				} else if (!await this.track(f.path, before)) {
					continue;
				}
				const entry = this.index.files[f.path];
				// what a file tool wrote is known: anything else that is there by now is somebody else's
				const wrote = this.writing.get(f.path) === call;
				entry.last = entry.never ? NOT_KEPT : (wrote ? await this.look(f.path, f.after === undefined ? null : VSBuffer.fromString(f.after)) : await this.now(f.path)).hash;
				if (f.after === undefined && (held?.program ?? f.program)) {
					entry.program = true;
				}
				if (!wrote && !call.writes.has(f.path) && !call.isNamed?.(f.path) && (before.hash === NOT_KEPT || before.hash !== entry.last)) {
					// (somebody may have saved it while the command ran)
					entry.unsure = Math.max(lastPointWithout(this.index, f.path, entry.last) ?? 0, entry.unsure ?? 0);
				}
				this.mark(f.path, call.task);
			}
			if (changed.length) {
				await this.save();
			}
		} finally {
			call.held.clear();
			this.calls.delete(call);
			for (const [path, by] of this.writing) {
				if (by === call) {
					this.writing.delete(path);
				}
			}
		}
	}

	/** Notes that the task made the file what it is now. */
	private mark(path: string, task: string | undefined): void {
		const entry = this.index.files[path];
		if (task) {
			entry.by = { ...entry.by, [task]: Math.max(lastPointWithout(this.index, path, entry.last) ?? 0, entry.by?.[task] ?? 0) };
		}
	}

	private get newest(): IRestorePoint {
		return this.index.points[this.index.points.length - 1];
	}

	/** A file the run changes for the first time: its content goes into point 1. False: too many files. */
	private async track(path: string, before: Now): Promise<boolean> {
		if (this.paths.length >= RESTORE_LIMITS.files) {
			if (!await this.host.isProtected(path)) {
				this.index.more = [...new Set([...this.index.more ?? [], path])].slice(0, 100);
			}
			return false;
		}
		const hidden = await this.host.isProtected(path);
		const never = hidden || isLikelySecretPath(path);
		this.index.files[path] = { last: NOT_KEPT, ...(never ? { never, why: 'protected, or may hold secrets' } : {}), ...(hidden ? { protected: true } : {}) };
		if (never) {
			return true;
		}
		await this.put(this.index.points[0], path, before);
		return true;
	}

	/** Keeps a content in a point; one that cannot be kept is noted with the reason. */
	private async put(point: IRestorePoint, path: string, content: Now): Promise<void> {
		const entry = this.index.files[path];
		let why = content.why;
		if (content.hash !== null && content.hash !== NOT_KEPT && !Object.hasOwn(this.index.sizes, content.hash)) {
			const size = content.bytes!.byteLength;
			// room: the oldest points go (never point 1, the newest, or the one being made); for a picture older pictures
			const [most, used, makeRoom] = content.picture ? [RESTORE_LIMITS.pictureBytes, () => pictureBytes(this.index), () => dropPicture(this.index, this.neededNow(point))]
				: [RESTORE_LIMITS.runBytes, () => keptBytes(this.index) - pictureBytes(this.index), () => this.dropOne()];
			while (used() + size > most && makeRoom()) {
				await this.removeUnused();
			}
			if (used() + size > most) {
				why = `the ${content.picture ? 'pictures' : 'copies'} of this run reached ${most / 1024 / 1024} MB`;
			} else {
				try {
					await this.host.files.writeFile(this.contentFile(content.hash), content.bytes!);
					this.index.sizes[content.hash] = size;
					if (content.picture) {
						(this.index.pictures ??= []).push(content.hash);
					}
				} catch (err) {
					this.saveError ??= errText(err);
					why = 'it could not be saved';
				}
			}
		}
		point.files[path] = why ? NOT_KEPT : content.hash;
		if (why) {
			entry.why = why;
		}
	}

	/** What the files are at the points a test or a try needs now, at the newest one and at the one that is being made. */
	private neededNow(point: IRestorePoint): ReadonlySet<RestoreContent> {
		const tries = (this.index.tries ?? []).flatMap(t => [t.before, t.after]);
		return new Set([...this.inUse.keys(), ...tries, this.newest.n, point.n].flatMap(n => [...contentsAt(this.index, n).values()]));
	}

	private contentFile(hash: string): URI {
		return URI.joinPath(this.host.root, this.index.id, 'contents', hash);
	}

	private async removeUnused(): Promise<void> {
		for (const hash of unusedContents(this.index)) {
			await this.host.files.del(this.contentFile(hash)).catch(() => undefined);
		}
	}

	private async save(): Promise<void> {
		this.index.usedAt = new Date().toISOString();
		try {
			await writeIndex(this.host.files, URI.joinPath(this.host.root, this.index.id), this.index);
		} catch (err) {
			this.saveError ??= errText(err);
			throw err;
		}
		if (!this.cleaned) {
			this.cleaned = true;
			void cleanRestorePoints(this.host.files, this.host.root, this.index.id).catch(() => undefined);
		}
	}

	// ----- contents -----

	private async look(path: string, bytes: VSBuffer | null): Promise<Now> {
		if (bytes === null) {
			return NONE;
		}
		if (isLikelySecretPath(path)) {
			return unknown('may hold secrets');
		}
		if (bytes.byteLength > RESTORE_LIMITS.fileBytes) {
			return unknown(TOO_LARGE);
		}
		if (pictureTypeOf(bytes.buffer)) {
			return { hash: await hashAsync(bytes), bytes, picture: true };
		}
		if (looksBinary(bytes.buffer)) {
			return unknown('binary');
		}
		if (holdsSecret(bytes.toString())) {
			return unknown('may hold secrets');
		}
		return { hash: await hashAsync(bytes), bytes };
	}

	/**
	 * Whether a link leads away from this path (the paths of the record are real ones): something put it there since, and
	 * what is read or written there is not the file of the run.
	 */
	private async leadsAway(uri: URI): Promise<boolean> {
		for (let at = uri; ; at = dirname(at)) {
			// (not there: the nearest folder above that is there; undefined: a file system without links)
			const real = await this.host.files.realpath(at).catch(() => null);
			if (real !== null || isEqual(at, dirname(at))) {
				const key = (u: URI) => (isLinux ? u.path : u.path.toLowerCase()).normalize('NFC');
				return !!real && key(real) !== key(at);
			}
		}
	}

	/** The content on disk. Another call may work on the file: an atomic read waits for a write that goes on, and the file can be gone at any moment. */
	private async now(path: string): Promise<Now> {
		const uri = URI.file(path);
		try {
			const stat = await this.host.files.stat(uri);
			if (stat.isSymbolicLink || await this.leadsAway(uri)) {
				return unknown(LINK);
			}
			if (stat.isDirectory) {
				return unknown('a folder is there now');
			}
			if (stat.size > RESTORE_LIMITS.fileBytes) {
				return unknown(TOO_LARGE);
			}
			return await this.look(path, (await this.host.files.readFile(uri, { atomic: true })).value);
		} catch (err) {
			const result = toFileOperationResult(err);
			if (result !== FileOperationResult.FILE_NOT_FOUND && result !== FileOperationResult.FILE_NOT_DIRECTORY) {
				return unknown(`could not be read: ${errText(err)}`);
			}
			return await this.leadsAway(dirname(uri)) ? unknown(LINK) : NONE;
		}
	}

	/** The content before a call that did not hold it, from its text (only when that is surely the text of the file). */
	private async fromText(f: IFileBeforeAfter, began: number): Promise<Now> {
		if (f.before === undefined) {
			// new for git may only mean that it was ignored before: a file older than the call was there already
			const born = await this.host.files.stat(URI.file(f.path)).then(s => s.ctime, () => undefined);
			return born !== undefined && born < began - 1000 ? unknown('its content before the command is not known') : NONE;
		}
		if (f.before.startsWith(LARGE_FILE_TEXT)) {
			return unknown(TOO_LARGE);
		}
		if (TEXT_NOT_KNOWN.some(t => f.before!.startsWith(t)) || f.before.includes('\uFFFD') || f.before.startsWith(LFS_POINTER)) {
			return unknown('its content before the command is not known');
		}
		return this.look(f.path, VSBuffer.fromString(f.before));
	}

	// ----- points -----

	/** Keeps a point after a finished item; undefined: nothing changed since the last one. Never throws. */
	keep(title: string): Promise<IRestoreKept | undefined> {
		return this.inOrder(async () => {
			const point = await this.addPoint('item', title);
			if (!point) {
				return undefined;
			}
			await this.save();
			const names = Object.keys(point.files);
			const kept = names.filter(p => point.files[p] !== NOT_KEPT);
			const left = names.filter(p => point.files[p] === NOT_KEPT);
			if (!kept.length) {
				return undefined;
			}
			const notKept = left.length ? `; not kept: ${left.slice(0, 4).map(p => this.named(p)).join(', ')}${left.length > 4 ? ` and ${left.length - 4} more` : ''}` : '';
			return { line: `${point.n}, ${pointTitle(point)}: ${this.shortNames(kept)}${notKept}`, note: `Restore point ${point.n} kept (${pointTitle(point)})${notKept}.` };
		});
	}

	private names(paths: readonly string[]): string {
		return someNames(paths.map(p => this.host.shown(p)));
	}

	/** For the timeline: of a file outside the first folder only the end of its path. */
	private shortNames(paths: readonly string[]): string {
		return someNames(paths.map(p => {
			const name = this.host.shown(p);
			const parts = name.split(/[\\/]/);
			return name === p && parts.length > 4 ? `.../${parts.slice(-2).join('/')}` : name;
		}));
	}

	private named(path: string): string {
		const why = this.index.files[path]?.why;
		return `${this.host.shown(path)}${why ? ` (${why})` : ''}`;
	}

	/** A new point with the files as they are now; undefined: the same as the newest one. */
	private async addPoint(kind: RestorePointKind, title: string): Promise<IRestorePoint | undefined> {
		const before = contentsAt(this.index, this.newest.n);
		const point: IRestorePoint = { n: this.newest.n + 1, kind, title, at: new Date().toISOString(), files: {} };
		const changed: [string, Now][] = [];
		for (const [path, entry] of Object.entries(this.index.files)) {
			if (entry.never) {
				continue;
			}
			const now = await this.now(path);
			if (now.hash !== before.get(path)) {
				changed.push([path, now]);
			}
		}
		if (!changed.length) {
			return undefined;
		}
		const marks = new Map(this.marksNow());
		for (const [path, now] of changed) {
			const { last } = this.index.files[path];
			if (last !== NOT_KEPT && last !== now.hash && !this.writing.has(path)) {
				// (not what the run left: whoever goes back to this point has the work of somebody else in the file, or of a command that still runs)
				const old = marks.get(path) ?? marksAt(this.index, this.newest.n, path);
				marks.set(path, { ...old, [this.calls.size ? 'unsure' : 'others']: this.newest.n });
			}
		}
		if (marks.size) {
			point.marks = Object.fromEntries(marks);
		}
		this.index.points.push(point);
		for (const [path, now] of changed) {
			await this.put(point, path, now);
		}
		while (this.index.points.length > RESTORE_LIMITS.points && this.dropOne()) { /* one after the other */ }
		await this.removeUnused();
		return point;
	}

	/** The marks of the files that are not the same as at the newest point. */
	private marksNow(): [string, IRestoreMarks][] {
		const of = ({ others, unsure, by }: IRestoreMarks): IRestoreMarks => ({ ...(others !== undefined ? { others } : {}), ...(unsure !== undefined ? { unsure } : {}), ...(by ? { by } : {}) });
		return Object.entries(this.index.files).filter(([, entry]) => !entry.never).map(([path, entry]): [string, IRestoreMarks] => [path, of(entry)])
			.filter(([path, marks]) => JSON.stringify(marks) !== JSON.stringify(marksAt(this.index, this.newest.n, path)));
	}

	/** Too many points: the oldest one goes, first those that were only for a test. Never one that a test needs now. */
	private dropOne(): boolean {
		const old = this.index.points.slice(1, -1).filter(p => !this.inUse.has(p.n));
		const saved = old.filter(p => p.kind === 'saved');
		// (pictures have their own limit)
		const bytes = [...new Set(saved.flatMap(p => Object.values(p.files)))].reduce((n, hash) => n + (this.index.pictures?.includes(hash ?? '') ? 0 : this.index.sizes[hash ?? ''] ?? 0), 0);
		const point = old.find(p => p.kind === 'test') ?? (saved.length > RESTORE_LIMITS.saved || bytes > RESTORE_LIMITS.savedBytes ? saved[0] : old[0]);
		return !!point && dropPoint(this.index, point.n);
	}

	/** The files of this run that are not committed (as shown). */
	async notCommitted(): Promise<string[]> {
		const paths = Object.entries(this.index.files).filter(([, f]) => !f.never).map(([p]) => p);
		try {
			return paths.length ? (await this.host.notCommitted(paths)).map(p => this.host.shown(p)) : [];
		} catch {
			return [];
		}
	}

	// ----- the agent engine (AI-07) -----

	/** IJobHost.places */
	get temporary(): ITemporaryPlaces {
		return temporaryPlaces(this.host.files);
	}

	/** IJobHost.points. `wentBack` gets the files that were put back: the list of changes on the card has to follow. */
	forJob(wentBack: (files: readonly IFileBeforeAfter[]) => void | Promise<void>): IJobPoints {
		return {
			keep: (title, forTest) => this.inOrder(async () => {
				const point = await this.addPoint(forTest ? 'test' : 'job', title);
				const { kind, title: old } = this.newest;
				const again = !point && !forTest && (kind === 'test' || kind === 'back' || kind === 'saved');
				if (again) {
					// (nothing changed since: that one is needed for longer now)
					Object.assign(this.newest, { kind: 'job', title: kind === 'saved' ? `${title}; ${old}` : title });
				}
				const { n } = this.newest;
				if (forTest) {
					this.inUse.set(n, (this.inUse.get(n) ?? 0) + 1);
				}
				if (point || again) {
					await this.save();
				}
				return `${this.index.id}/${n}`;
			}),
			release: (ref, keepAs, files) => this.inOrder(async () => {
				const { point } = this.pointNamed(ref);
				if (!point) {
					return undefined;
				}
				const left = (this.inUse.get(point.n) ?? 0) - 1;
				if (left > 0) {
					this.inUse.set(point.n, left);
				} else {
					this.inUse.delete(point.n);
				}
				if (!keepAs || point.kind !== 'test') {
					return point.n;
				}
				const older = files?.length ? this.olderWithSame(point, files) : undefined;
				if (older) {
					return older.n;
				}
				Object.assign(point, { kind: 'saved', title: keepAs });
				await this.save();
				return point.n;
			}),
			tryOut: (before, after, paths, work, isBack) => this.tryOut(before, after, paths, work, isBack),
			contentOf: (point, path) => this.order.queue(() => this.contentOf(point, path)),
			since: (point, paths) => this.order.queue(() => this.since(point, paths)),
			putBack: async (point, paths, proven) => {
				const { done, said } = await this.order.queue(() => this.putBack(point, paths, !!proven));
				if (done.length) {
					await wentBack(done);
				}
				return said;
			}
		};
	}

	/** An older point that has these files with the same contents, and is not one of the next to go: one of the newest, or the first one. */
	private olderWithSame(point: IRestorePoint, files: readonly string[]): IRestorePoint | undefined {
		const now = contentsAt(this.index, point.n);
		const { points } = this.index;
		return points.findLast((p, i) => {
			const stays = p.n < point.n && p.kind !== 'test' && (i === 0 || i >= points.length - RESTORE_LIMITS.saved);
			const then = stays ? contentsAt(this.index, p.n) : undefined;
			return !!then && files.every(f => at(now, f) !== NOT_KEPT && at(now, f) === at(then, f));
		});
	}

	/** IJobPoints.tryOut */
	private async tryOut(before: string, after: string, paths: readonly string[], work?: string, isBack?: true): Promise<() => Promise<void>> {
		const [from, to] = [before, after].map(ref => this.pointNamed(ref).point);
		const files = [...new Set(paths)].filter(p => Object.hasOwn(this.index.files, p) && !this.index.files[p].never);
		if (!from || !to || !files.length) {
			return async () => { };
		}
		// (the work of a task may be tried without it, and a test in it once more: one hold for both)
		const holding = this.holding ??= { over: this.host.hold?.(this.index.id) ?? Promise.resolve(undefined), tries: 0 };
		holding.tries++;
		await holding.over;
		const now: IRestoreTry = { before: from.n, after: to.n, files, ...(work ? { work } : {}), ...(isBack ? { isBack } : {}) };
		const set = (tries: IRestoreTry[]) => this.inOrder(async () => {
			this.index.tries = tries.length ? tries : undefined;
			await this.save();
		});
		await set([...this.index.tries ?? [], now]);
		let isOver = false;
		return async () => {
			if (isOver) {
				return;
			}
			isOver = true;
			await set((this.index.tries ?? []).filter(t => t !== now));
			if (!--holding.tries) {
				this.holding = undefined;
				(await holding.over)?.();
			}
		};
	}

	/** Brings back what was being tried out when AnyAgent ended: only the files that are still as at the beginning of the try. What the user is told. */
	private endTries(): Promise<Pick<IBroughtBack, 'text' | 'files'> | undefined> {
		return this.order.queue(async () => {
			const back: string[] = [];
			const said: string[] = [];
			// (going back makes points too)
			this.index.tries?.forEach(t => [t.after, ...(t.isBack ? [t.before] : [])].forEach(n => this.inUse.set(n, 1)));
			// (a test may be tried out while the work of a task is: what was first taken away comes back first. Of one test the newest text does)
			const tries = this.index.tries ?? [];
			const first = (t: IRestoreTry) => tries.findIndex(o => o.before === t.before && o.work === t.work);
			// (what a try left goes before all: it may have run on the files from before the work)
			for (const t of [...tries].reverse().sort((a, b) => Number(!!b.isBack) - Number(!!a.isBack) || (a.isBack ? 0 : first(a) - first(b)))) {
				const point = this.pointOf(t.after);
				if (!point) {
					continue;
				}
				const [from, to] = [t.before, t.after].map(n => contentsAt(this.index, n));
				const still: string[] = [];
				const changed: string[] = [];
				const there: string[] = [];
				for (const path of t.files) {
					const now = await this.now(path);
					if (now.hash !== at(to, path)) {
						(now.hash !== NOT_KEPT && now.hash === at(from, path) ? still : changed).push(path);
					} else if (t.isBack && at(from, path) !== at(to, path)) {
						there.push(path);
					}
				}
				if (still.length || changed.length || there.length) {
					// (the one the user is told of)
					const copy = t.isBack ? this.pointOf(t.before) ?? point : point;
					Object.assign(copy, { kind: copy.kind === 'test' ? 'saved' : copy.kind });
					const r = await this.goBack(point, still, { tool: false, proven: true, again: true });
					said.push(this.afterTry(t, [...r.done.map(f => f.path), ...there], changed.filter(p => !back.includes(p)), changed.filter(p => back.includes(p)), r.failed ? [r.failed] : r.left));
					back.push(...r.done.map(f => f.path));
				}
			}
			this.index.tries = undefined;
			await this.save();
			return said.length ? { text: said.join(' '), files: back } : undefined;
		});
	}

	/** What the user reads: these files are as they were again, somebody changed those since, `other`: they are as the work left them, and had another text while a test ran. */
	private afterTry(t: IRestoreTry, back: readonly string[], since: readonly string[], other: readonly string[], left: readonly string[]): string {
		const [names, one] = [(paths: readonly string[]) => this.names(paths), (paths: readonly string[]) => paths.length === 1];
		if (t.isBack) {
			return [
				'AnyAgent was closed or stopped working while the finished work was tried out.',
				back.length ? `${names(back)} ${one(back) ? 'was' : 'were'} changed meanwhile, and ${one(back) ? 'is' : 'are'} again as before that try.` : '',
				since.length ? `${names(since)} ${one(since) ? 'was' : 'were'} changed once more after that, so ${one(since) ? 'it stays as it is' : 'they stay as they are'} now.` : '',
				left.length ? `Not brought back: ${left.slice(0, 10).join('; ')}.` : '',
				`Should somebody else have saved ${one([...back, ...since]) ? 'it' : 'one of them'} just then: a copy is in restore point ${t.before}.`
			].filter(x => x).join(' ');
		}
		return [
			`AnyAgent was closed or stopped working while ${t.work ? `${t.work} was taken away for a try` : 'a test was tried out, and for that time some files were as before the test'}.`,
			back.length ? t.work ? `It is there again: ${names(back)}.` : `As ${one(back) ? 'it was' : 'they were'} just before that again: ${names(back)}. Nobody can tell whether the test wrote that or somebody saved it, so look whether you want it.` : '',
			since.length ? `${names(since)} ${one(since) ? 'was changed since, so it stays as it is' : 'were changed since, so they stay as they are'} now.` : '',
			other.length ? `${names(other)} had another text while the test ran.` : '',
			left.length ? `Not brought back: ${left.slice(0, 10).join('; ')}.` : '',
			`A copy from just before that is in restore point ${t.after}.`
		].filter(x => x).join(' ');
	}

	private pointOf(n: unknown): IRestorePoint | undefined {
		return this.index.points.find(p => p.n === Number(n));
	}

	/** The point a job names (`<record>/<number>`). Continue may have found no record any more, and the points of the new one have the same numbers. */
	private pointNamed(ref: string): { readonly n: string; readonly point: IRestorePoint | undefined } {
		const [id, n = ''] = ref.split('/');
		return { n, point: id === this.index.id || this.index.was?.includes(id) ? this.pointOf(n) : undefined };
	}

	/** In a protected location now, or when the run changed it (when nobody can tell: yes). */
	private async hidden(path: string): Promise<boolean> {
		return !!this.index.files[path]?.protected || this.host.isProtected(path).catch(() => true);
	}

	/** IJobPoints.contentOf */
	private async contentOf(ref: string, path: string): Promise<VSBuffer | undefined> {
		const { point } = this.pointNamed(ref);
		const hash = point && !await this.hidden(path) ? at(contentsAt(this.index, point.n), path) : null;
		return hash === null || hash === NOT_KEPT ? undefined : this.content(hash);
	}

	private async since(ref: string, paths: readonly string[]): Promise<IFileBeforeAfter[]> {
		const { n, point } = this.pointNamed(ref);
		const then = point && contentsAt(this.index, point.n);
		const out: IFileBeforeAfter[] = [];
		for (const path of new Set(paths)) {
			const hidden = await this.hidden(path) ? 'it is in a protected location' : undefined;
			const old = then && !hidden ? at(then, path) : NOT_KEPT;
			const now = hidden ? unknown(hidden) : await this.now(path);
			if (old !== NOT_KEPT && old === now.hash) {
				continue;
			}
			let before: string | undefined;
			if (old === NOT_KEPT) {
				before = notKnownThen(hidden ?? (point ? this.index.files[path]?.why ?? 'no copy of it was kept' : `restore point ${n} is not there any more`));
			} else if (old !== null) {
				before = textOf(await this.content(old), notKnownThen) ?? notKnownThen('its copy is gone');
			}
			const after = now.hash === NOT_KEPT ? notKnownNow(now.why!) : textOf(now.bytes, notKnownNow);
			out.push({ path, ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) });
		}
		return out;
	}

	private async putBack(ref: string, paths: readonly string[], proven: boolean): Promise<{ readonly done: readonly IFileBeforeAfter[]; readonly said?: string }> {
		const { n, point } = this.pointNamed(ref);
		if (!point) {
			return { done: [], said: `Nothing was put back: restore point ${n} is not there any more (the oldest ones go at ${RESTORE_LIMITS.points} points or ${RESTORE_LIMITS.runBytes / 1024 / 1024} MB).` };
		}
		const own: string[] = [];
		const strange: string[] = [];
		let hidden = 0;
		for (const path of new Set(paths)) {
			if (await this.hidden(path)) {
				hidden++;
			} else if (!this.index.files[path]) {
				strange.push(`${this.host.shown(path)}: no copy of it was kept`);
			} else {
				own.push(path);
			}
		}
		const r = await this.goBack(point, own, { tool: false, proven });
		// (what is said is saved with the job: a file in a protected location is not named)
		const left = [...r.left, ...strange, ...(hidden ? [`${hidden} ${hidden === 1 ? 'file' : 'files'} in protected locations (never copied)`] : [])];
		const said = [
			r.failed ?? '',
			left.length ? `Not put back: ${left.slice(0, 10).join('; ')}${left.length > 10 ? `; and ${left.length - 10} more` : ''}.` : ''
		].filter(Boolean).join(' ');
		return { done: r.done, ...(said ? { said } : {}) };
	}

	// ----- the tool -----

	private async runTool<R>(args: Readonly<Record<string, unknown>>, check: (path: string) => Promise<IRestorePathCheck<R>>, task: string | undefined): Promise<IRestoreToolRun | IRestoreRefused<R>> {
		const action = String(args.action ?? '').trim();
		if (action === 'list') {
			return this.order.queue(async () => ({ data: this.list(task) }));
		}
		if (action !== 'compare' && action !== 'restore') {
			return fail('action must be list, compare or restore.');
		}
		const point = this.pointOf(args.point);
		const noPoint = () => fail(`There is no restore point ${args.point ?? '(point is missing)'}. Points: ${this.index.points.map(p => p.n).join(', ')}.`);
		if (!point) {
			return noPoint();
		}
		const asked = typeof args.path === 'string' ? args.path.trim() : '';
		// (AI-43: the answer names this word: all files, also those perhaps somebody else wrote)
		const every = asked === ALL_FILES && action === 'restore', raw = every ? '' : asked;
		const paths: string[] = [];
		for (const path of raw ? [raw] : this.changedBy(task).filter(p => !this.index.files[p].never)) {
			const r = await check(path);
			if (r.real === undefined) {
				return { refused: r.refused };
			}
			if (raw && !this.index.files[r.real]) {
				return fail(`No restore point has "${raw}": it is not a file AnyAgent saw this run change.`);
			}
			// (AI-36: a link can lead away from one of all the files by now. That is said of this one, and the others go back)
			paths.push(raw ? r.real : path);
		}
		if (!paths.length) {
			return fail('This run changed no file that could be kept.');
		}
		// (another task may have kept points while the paths were checked, and this one went)
		return this.order.queue(async () => !this.index.points.includes(point) ? noPoint() : action === 'compare' ? this.compare(point, paths, !!raw) : this.restore(point, paths, task, raw ? 'one' : every ? 'all' : undefined));
	}

	/** The files a task changed; without a task: all of the run. */
	private changedBy(task: string | undefined): string[] {
		return this.paths.filter(p => !task || Object.hasOwn(this.index.files[p].by ?? {}, task));
	}

	private list(task: string | undefined): Record<string, unknown> {
		const paths = this.changedBy(task);
		const left = paths.filter(p => this.index.files[p].why).map(p => this.named(p));
		const used = paths.length > 0;
		const unsure = paths.filter(p => this.index.files[p].unsure !== undefined && this.index.files[p].last !== null);
		const points = this.index.points.filter(p => p.kind !== 'test');
		// (tests keep points for the user too: they must not push the points of the work out of the list)
		const saved = points.slice(1).filter(p => p.kind === 'saved').slice(-RESTORE_LIMITS.listedSaved);
		const work = points.slice(1).filter(p => p.kind !== 'saved').slice(1 + saved.length - RESTORE_LIMITS.listed);
		const shown = [points[0], ...[...work, ...saved].sort((a, b) => a.n - b.n)];
		return {
			success: true,
			points: used ? shown.map(p => `${p.n}: ${pointTitle(p)}${p.kind === 'start' ? '' : ` (${this.names(Object.keys(p.files))})`}`) : [],
			...(used ? { files_you_changed: paths.filter(p => !unsure.includes(p)).map(p => this.host.shown(p)) } : { note: 'You changed no file yet.' }),
			...(unsure.length ? { changed_while_a_command_ran: `${someNames(unsure.map(p => this.host.shown(p)), 12)}: the command does not name ${unsure.length > 1 ? 'them' : 'it'}, so perhaps somebody else wrote that` } : {}),
			...(left.length ? { some_contents_not_kept: left } : {}),
			...(this.index.leftOut ? { files_of_earlier_rounds: this.index.leftOut } : {}),
			...(this.index.more?.length ? { too_many_files: `only the first ${RESTORE_LIMITS.files} are kept, not: ${this.names(this.index.more)}` } : {})
		};
	}

	private async compare(point: IRestorePoint, paths: readonly string[], one: boolean): Promise<IRestoreToolRun> {
		const then = contentsAt(this.index, point.n);
		const lines: string[] = [];
		for (const path of paths) {
			const old = at(then, path);
			const now = await this.now(path);
			const name = this.host.shown(path);
			if (old === NOT_KEPT || now.hash === NOT_KEPT) {
				lines.push(`${name}: cannot be compared (${(old === NOT_KEPT ? this.index.files[path].why : now.why) ?? 'its content was not kept'})`);
				continue;
			}
			if (old === now.hash) {
				if (one) {
					lines.push(`${name}: the same as at point ${point.n}`);
				}
				continue;
			}
			const copy = old === null ? undefined : await this.content(old);
			if (old !== null && copy === undefined) {
				lines.push(`${name}: cannot be compared (its copy is gone)`);
				continue;
			}
			const how = old === null ? 'created since' : now.hash === null ? 'deleted since' : 'changed since';
			if ([copy, now.bytes].some(b => b && pictureTypeOf(b.buffer))) {
				lines.push(`${name}: ${how} (${PICTURE})`);
				continue;
			}
			const d = unifiedDiff(name, copy?.toString(), now.bytes?.toString());
			lines.push(one ? (d.diff.length > RESTORE_LIMITS.diffChars ? `${d.diff.slice(0, RESTORE_LIMITS.diffChars)}\n[cut: +${d.added} -${d.removed} in all]` : d.diff)
				: `${name}: ${how} (+${d.added} -${d.removed})`);
		}
		return { data: { success: true, since: `point ${point.n}, ${pointTitle(point)}`, changes: lines.length ? lines.join('\n') : 'Nothing changed since.' } };
	}

	private async content(hash: string): Promise<VSBuffer | undefined> {
		try {
			const bytes = (await this.host.files.readFile(this.contentFile(hash))).value;
			return await hashAsync(bytes) === hash ? bytes : undefined;
		} catch {
			return undefined;
		}
	}

	private async restore(point: IRestorePoint, paths: readonly string[], task: string | undefined, named: 'one' | 'all' | undefined): Promise<IRestoreToolRun> {
		const n = point.n;
		const { done, left, more = 0, mixed, guessed, undo, failed } = await this.goBack(point, paths, { tool: true, task, named });
		if (!done.length) {
			return failed ? fail(failed) : left.length ? fail(`Nothing was put back. ${left.join('; ')}.`) : { data: { success: true, note: `The files are already as at point ${n}.` } };
		}
		const names = done.map(f => `${this.host.shown(f.path)}${f.after === undefined ? ' (removed: it did not exist)' : ''}`);
		return {
			data: {
				success: true, put_back: names, ...(left.length ? { not_put_back: left } : {}),
				...(mixed.length || guessed.length ? { note: [...(mixed.length ? [this.mixedNote(mixed, n, undo)] : []), ...(guessed.length ? [this.guessedNote(guessed, undo)] : [])].join(' ') } : {}),
				undo: `restore point ${undo}`
			},
			files: done,
			wentBack: `${n}, ${pointTitle(point)}: ${this.shortNames(done.map(f => f.path))}${left.length ? `; ${left.length + more} not put back` : ''} (undo: point ${undo})`
		};
	}

	private mixedNote(names: readonly string[], n: number, undo: number | undefined): string {
		return `Changes somebody else made to ${someNames(names)} after point ${n} are gone from the file too; they are in point ${undo}.`;
	}

	private guessedNote(names: readonly string[], undo: number | undefined): string {
		return `${someNames(names)} changed while a command ran that does not name ${names.length > 1 ? 'them' : 'it'}: perhaps somebody else wrote that. What ${names.length > 1 ? 'they were' : 'it was'} right before you went back is in point ${undo}.`;
	}

	/**
	 * Puts files back to a point, for the tool (`tool`: its words are for the agent) and for the engine. What somebody else
	 * changed after the run's last change is left as it is. So is a file that another task than `task` changed after the
	 * point: its work would be gone (nobody said for which task: a file that more than one changed). And what only changed
	 * while a command ran, unless the file was asked for by its name or with ALL_FILES (`named`): then it is said that it may be
	 * somebody's work. A new file of that kind is only taken away by its name.
	 *
	 * The engine goes back without being asked: it also leaves what somebody else changed, or may have changed, at any time
	 * after the point (`proven`: that these changes are a test's own was tried out), and what the run may not change now.
	 */
	private async goBack(point: IRestorePoint, paths: readonly string[], { tool, task, named, proven, again }: { readonly tool: boolean; readonly task?: string; readonly named?: 'one' | 'all'; readonly proven?: boolean; /** It took them away itself a moment before AnyAgent ended (the record may not say that yet). */ readonly again?: boolean }): Promise<IWentBack> {
		const n = point.n;
		const leave = tool ? 'so it was not overwritten. Read it and edit it instead' : 'so it was left as it is';
		const then = contentsAt(this.index, n);
		const left: string[] = [];
		const notMine: string[] = [];
		const guessed: string[] = [];
		const todo: { path: string; to: RestoreContent; bytes?: VSBuffer; now: Now }[] = [];
		for (const path of paths) {
			const to = at(then, path);
			const now = await this.now(path);
			if (to !== NOT_KEPT && to === now.hash) {
				continue;
			}
			const entry = this.index.files[path];
			const bytes = to !== null && to !== NOT_KEPT ? await this.content(to) : undefined;
			const tasks = changedSince(entry, n);
			// (a file that is gone holds nobody's work)
			const unsure = !proven && now.hash !== null && (entry.unsure ?? 0) >= n;
			const why = to === NOT_KEPT || (to !== null && !bytes) ? `its content at point ${n} was not kept${entry.why ? ` (${entry.why})` : ''}`
				: again ? undefined : now.hash === NOT_KEPT || entry.last === NOT_KEPT ? `its content now cannot be kept first (${now.why ?? entry.why ?? 'not known'})`
					: now.hash !== entry.last ? `somebody else changed it after ${tool ? 'your last change' : 'the last change of this run'}, ${leave}`
						: (task ? tasks.some(t => t !== task) : tasks.length > 1) ? `another task changed it too after point ${n}, ${leave}`
							: tool ? undefined
								: (entry.others ?? 0) >= n ? `somebody else changed it too after point ${n}, ${leave}`
									: unsure ? `it changed while a command ran, and nobody can tell who wrote that, ${leave}`
										: await this.host.mayChange(path) ? undefined : `this run may not change it without asking, ${leave}`;
			if (why) {
				left.push(`${this.host.shown(path)}: ${why}`);
			} else if (tool && unsure && named !== 'one' && (!named || to === null)) {
				notMine.push(this.host.shown(path));
			} else {
				todo.push({ path, to, bytes, now });
			}
		}
		if (notMine.length) {
			const [them, are] = notMine.length > 1 ? ['them', 'they are'] : ['it', 'it is'];
			left.push(`${someNames(notMine, 12)}: changed while a command ran that does not name ${them}. Perhaps somebody else wrote that, so ${are} left as ${are}. When you know that your command wrote ${them}, restore ${notMine.length > 1 ? `one by its path${named ? '' : `, or all that were there before with the path "${ALL_FILES}"`}` : 'it by its path'}`);
		}
		const done: IFileBeforeAfter[] = [];
		const mixed: string[] = [];
		if (!todo.length) {
			return { done, left, mixed, guessed };
		}
		// going back can be undone: the state now is kept first, or nothing is changed
		let undo: number;
		try {
			// (what a test did is nothing to go back to)
			undo = (await this.addPoint(proven ? 'test' : 'back', `going back to point ${n}`))?.n ?? this.newest.n;
			await this.save();
		} catch (err) {
			return { done, left, mixed, guessed, failed: `Nothing was put back: the files as they are now could not be kept first. Original error: ${errText(err)}` };
		}
		const kept = contentsAt(this.index, undo);
		for (const { path, to, bytes, now } of todo) {
			const name = this.host.shown(path);
			if (kept.get(path) !== now.hash) {
				left.push(`${name}: its content now could not be kept first (${this.index.files[path].why ?? 'it changed meanwhile'})`);
				continue;
			}
			try {
				if ((await this.now(path)).hash !== now.hash) {
					left.push(`${name}: somebody else is changing it, so it was not overwritten`);
					continue;
				}
				if (to === null) {
					// (it may come back, and then it has to be a program again)
					this.index.files[path].program ||= (await this.host.files.stat(URI.file(path))).executable || undefined;
					await this.host.files.del(URI.file(path), { recursive: false, useTrash: false });
				} else {
					await this.host.files.writeFile(URI.file(path), bytes!);
				}
				const entry = this.index.files[path];
				entry.last = to;
				if (entry.others !== undefined && entry.others >= n) {
					mixed.push(name);
				} else if ((entry.unsure ?? 0) >= n && now.hash !== null && !proven) {
					guessed.push(name);
				}
				// (what anybody changed after the point is gone from it)
				const { others, unsure, by } = marksAt(this.index, n, path);
				Object.assign(entry, { others, unsure, by });
				this.mark(path, task);
				if (now.hash === null && entry.program && !await this.host.makeProgram(path)) {
					left.push(`${name}: it is back, but it cannot be run as a program now`);
				}
				const [was, is] = [textOf(now.bytes, notKnownThen), textOf(bytes, notKnownNow)];
				done.push({ path, ...(was !== undefined ? { before: was } : {}), ...(is !== undefined ? { after: is } : {}) });
			} catch (err) {
				left.push(`${name}: could not be written. Original error: ${errText(err)}`);
			}
		}
		await this.save().catch(() => undefined);
		await this.host.wentBack?.(todo.filter(f => done.some(d => d.path === f.path)));
		// (they are one line of `left`)
		return { done, left, more: Math.max(0, notMine.length - 1), mixed, guessed, undo };
	}
}

/** What came back after AnyAgent had ended in the middle of a try: for which card (its key), and what the user is told. */
export interface IBroughtBack {
	readonly key: string;
	readonly text: string;
	/** The files that are again as they were. */
	readonly files: readonly string[];
}

/** All runs that were trying something out when their window ended (IRestoreTry). `tell` at once: another one may wait for a window that still works on it. Never throws. */
export async function endInterruptedTries(host: IRestoreHost, tell: (back: IBroughtBack) => void): Promise<void> {
	const runs = await host.files.resolve(host.root).then(s => s.children ?? [], () => []);
	await Promise.all(runs.filter(c => c.isDirectory).map(async c => {
		const back = await RestorePointRun.endTriesOf(host, c.name);
		if (back) {
			tell(back);
		}
	}));
}

function fail(error: string): IRestoreToolRun {
	return { data: { success: false, error }, error };
}

async function writeIndex(files: IFileService, folder: URI, index: IRestoreIndex): Promise<void> {
	const file = URI.joinPath(folder, 'index.json');
	const atomic = files.hasCapability(file, FileSystemProviderCapabilities.FileAtomicWrite);
	await files.writeFile(file, VSBuffer.fromString(JSON.stringify(savedRestoreIndex(index))), atomic ? { atomic: { postfix: '.tmp' } } : undefined);
}

/** Removes the runs not used for RESTORE_LIMITS.days, then the ones used longest ago while all are over the size limit. */
export async function cleanRestorePoints(files: IFileService, root: URI, keepId: string, now = Date.now()): Promise<void> {
	const day = 24 * 60 * 60 * 1000;
	const runs: { folder: URI; used: number; bytes: number; index?: IRestoreIndex }[] = [];
	for (const c of (await files.resolve(root)).children ?? []) {
		if (!c.isDirectory || c.name === keepId) {
			continue;
		}
		let used = 0;
		let bytes = 0;
		let index: IRestoreIndex | undefined;
		try {
			index = parseRestoreIndex((await files.readFile(URI.joinPath(c.resource, 'index.json'))).value.toString());
			if (index?.tries?.length) {
				// (AnyAgent ended in the middle of a test: what is only here goes back first)
				continue;
			}
			used = Date.parse(index?.usedAt ?? '') || 0;
			bytes = index ? keptBytes(index) - pictureBytes(index) : 0;
		} catch {
			// a run that is just starting has no record yet
			used = (await files.stat(c.resource).catch(() => undefined))?.mtime ?? now;
		}
		runs.push({ folder: c.resource, used, bytes, index });
	}
	let all = runs.reduce((n, r) => n + r.bytes, 0);
	let pictures = runs.reduce((n, r) => n + (r.index ? pictureBytes(r.index) : 0), 0);
	for (const r of runs.sort((a, b) => a.used - b.used)) {
		// (a run used within the last day may still be going on in another window)
		if (now - r.used > RESTORE_LIMITS.days * day || (all > RESTORE_LIMITS.allBytes && now - r.used > day)) {
			await files.del(r.folder, { recursive: true, useTrash: false });
			all -= r.bytes;
			pictures -= r.index ? pictureBytes(r.index) : 0;
		} else if (r.index?.pictures?.length && pictures > RESTORE_LIMITS.allPictureBytes && now - r.used > day) {
			// (only the pictures: the texts of the run stay as long as before)
			pictures -= pictureBytes(r.index);
			while (dropPicture(r.index, new Set())) {
				for (const hash of unusedContents(r.index)) {
					await files.del(URI.joinPath(r.folder, 'contents', hash)).catch(() => undefined);
				}
			}
			await writeIndex(files, r.folder, r.index);
		}
	}
}
