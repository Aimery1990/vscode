/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { hashAsync } from '../../../../base/common/hash.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { FileSystemProviderCapabilities, IFileService } from '../../../../platform/files/common/files.js';
import { isLikelySecretPath, looksBinary, unifiedDiff } from '../common/codingTools.js';
import { IFileBeforeAfter } from '../common/fileProgress.js';
import { contentsAt, dropPoint, holdsSecret, IRestoreIndex, IRestoreKept, IRestorePathCheck, IRestorePoint, IRestoreRefused, IRestoreToolRun, IRestoreWatch, keptBytes, newRestoreIndex, NOT_KEPT, parseRestoreIndex, pointTitle, RESTORE_LIMITS, RestoreContent, RestorePointKind, savedRestoreIndex, someNames, unusedContents } from '../common/restorePoints.js';
import { TEXT_NOT_KNOWN } from './repoEvidence.js';

/*
 * CI-259: the restore points of one AI Agent run on disk (common/restorePoints.ts): `<root>/<id>/index.json` and one file
 * per content in `<root>/<id>/contents`, below AnyAgent's own user data folder, which the AI's tools never use. The
 * record is saved after every call that changed a file, so Stop, Continue and a restart lose nothing. A write that fails
 * is said once and never stops the run.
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
}

type Now = { readonly hash: RestoreContent; readonly bytes?: VSBuffer; readonly why?: string };

const NONE: Now = { hash: null };
const unknown = (why: string): Now => ({ hash: NOT_KEPT, why });
const errText = (err: unknown) => err instanceof Error ? err.message : String(err);
/** (null is an answer too: it did not exist) */
const at = (contents: ReadonlyMap<string, RestoreContent>, path: string): RestoreContent => contents.has(path) ? contents.get(path)! : NOT_KEPT;
const TOO_LARGE = `larger than ${RESTORE_LIMITS.fileBytes / 1024 / 1024} MB`;

export class RestorePointRun implements IRestoreWatch {
	/** The contents files had before the call that runs now. */
	private readonly held = new Map<string, VSBuffer | null>();
	private callStart = 0;
	private saveError: string | undefined;
	private toldSaveError = false;
	private cleaned = false;

	private constructor(private readonly host: IRestoreHost, private readonly index: IRestoreIndex) { }

	/** The points of the run `id` (Continue), else of a new run. Never throws. */
	static async open(host: IRestoreHost, key: string, id: string | undefined): Promise<RestorePointRun> {
		const at = new Date().toISOString();
		if (id && /^[A-Za-z0-9-]{8,64}$/.test(id)) {
			try {
				const folder = URI.joinPath(host.root, id);
				const index = parseRestoreIndex((await host.files.readFile(URI.joinPath(folder, 'index.json'))).value.toString());
				if (index?.key === key) {
					index.usedAt = at;
					return new RestorePointRun(host, index);
				}
				if (index) {
					// the ticket was moved or copied: this card goes on with its own copy
					const own: IRestoreIndex = { ...index, id: generateUuid(), key, usedAt: at };
					await host.files.copy(folder, URI.joinPath(host.root, own.id));
					const run = new RestorePointRun(host, own);
					await run.save();
					return run;
				}
			} catch { /* gone (cleaned up) or damaged: new points from here */ }
		}
		return new RestorePointRun(host, newRestoreIndex(generateUuid(), key, at));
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

	begin(): void {
		this.held.clear();
		this.callStart = Date.now();
	}

	hold(path: string, bytes: Uint8Array | undefined): void {
		if (!this.held.has(path)) {
			this.held.set(path, bytes ? VSBuffer.wrap(bytes) : null);
		}
	}

	async aboutToChange(path: string): Promise<void> {
		try {
			const known = Object.hasOwn(this.index.files, path);
			const held = this.held.get(path);
			if (!known && held !== undefined) {
				const before = await this.look(path, held);
				if (await this.track(path, before)) {
					const entry = this.index.files[path];
					entry.last = entry.never ? NOT_KEPT : before.hash;
					await this.save();
				}
			}
		} catch (err) {
			this.saveError ??= errText(err);
		}
	}

	/** After a call: the files it changed (none: only forgets what was held). Never throws. */
	async after(changed: readonly IFileBeforeAfter[]): Promise<void> {
		try {
			for (const f of changed) {
				const known = this.index.files[f.path];
				const before = this.held.has(f.path) ? await this.look(f.path, this.held.get(f.path)!) : await this.fromText(f);
				if (known) {
					if (!known.never && known.last !== NOT_KEPT && before.hash !== NOT_KEPT && before.hash !== known.last) {
						known.others = this.newest.n;
					}
				} else if (!await this.track(f.path, before)) {
					continue;
				}
				const entry = this.index.files[f.path];
				entry.last = entry.never ? NOT_KEPT : (await this.now(f.path)).hash;
			}
			if (changed.length) {
				await this.save();
			}
		} catch (err) {
			this.saveError ??= errText(err);
		} finally {
			this.held.clear();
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
			// room: the oldest points go (never point 1, the newest, or the one being made)
			while (keptBytes(this.index) + size > RESTORE_LIMITS.runBytes && dropPoint(this.index, this.index.points[1]?.n ?? 0)) {
				await this.removeUnused();
			}
			if (keptBytes(this.index) + size > RESTORE_LIMITS.runBytes) {
				why = `the copies of this run reached ${RESTORE_LIMITS.runBytes / 1024 / 1024} MB`;
			} else {
				try {
					await this.host.files.writeFile(this.contentFile(content.hash), content.bytes!);
					this.index.sizes[content.hash] = size;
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
		const file = URI.joinPath(this.host.root, this.index.id, 'index.json');
		const atomic = this.host.files.hasCapability(file, FileSystemProviderCapabilities.FileAtomicWrite);
		try {
			await this.host.files.writeFile(file, VSBuffer.fromString(JSON.stringify(savedRestoreIndex(this.index))), atomic ? { atomic: { postfix: '.tmp' } } : undefined);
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
		if (looksBinary(bytes.buffer)) {
			return unknown('binary');
		}
		if (holdsSecret(bytes.toString())) {
			return unknown('may hold secrets');
		}
		return { hash: await hashAsync(bytes), bytes };
	}

	/** The content on disk. */
	private async now(path: string): Promise<Now> {
		const uri = URI.file(path);
		if (!(await this.host.files.exists(uri))) {
			return NONE;
		}
		const stat = await this.host.files.stat(uri);
		if (stat.isDirectory) {
			return unknown('a folder is there now');
		}
		if (stat.size > RESTORE_LIMITS.fileBytes) {
			return unknown(TOO_LARGE);
		}
		return this.look(path, (await this.host.files.readFile(uri)).value);
	}

	/** The content before a command, from what git had (only when that is surely the text of the file). */
	private async fromText(f: IFileBeforeAfter): Promise<Now> {
		if (f.before === undefined) {
			// new for git may only mean that it was ignored before: a file older than the call was there already
			const born = await this.host.files.stat(URI.file(f.path)).then(s => s.ctime, () => undefined);
			return born !== undefined && born < this.callStart - 1000 ? unknown('its content before the command is not known') : NONE;
		}
		if (TEXT_NOT_KNOWN.some(t => f.before!.startsWith(t)) || f.before.includes('\uFFFD') || f.before.startsWith('version https://git-lfs')) {
			return unknown('its content before the command is not known');
		}
		// git may store other line ends than the file has
		const crlf = !f.before.includes('\r\n') && !!f.after?.includes('\r\n') && !/(^|[^\r])\n/.test(f.after);
		return this.look(f.path, VSBuffer.fromString(crlf ? f.before.replace(/\n/g, '\r\n') : f.before));
	}

	// ----- points -----

	/** Keeps a point after a finished item; undefined: nothing changed since the last one. Never throws. */
	async keep(title: string): Promise<IRestoreKept | undefined> {
		try {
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
		} catch (err) {
			this.saveError ??= errText(err);
			return undefined;
		}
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
			const now = await this.now(path).catch(err => unknown(`could not be read: ${errText(err)}`));
			if (now.hash !== before.get(path)) {
				changed.push([path, now]);
			}
		}
		if (!changed.length) {
			return undefined;
		}
		this.index.points.push(point);
		for (const [path, now] of changed) {
			await this.put(point, path, now);
		}
		while (this.index.points.length > RESTORE_LIMITS.points && dropPoint(this.index, this.index.points[1].n)) { /* the oldest go */ }
		await this.removeUnused();
		return point;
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

	// ----- the tool -----

	async runTool<R>(args: Readonly<Record<string, unknown>>, check: (path: string) => Promise<IRestorePathCheck<R>>): Promise<IRestoreToolRun | IRestoreRefused<R>> {
		const action = String(args.action ?? '').trim();
		if (action === 'list') {
			return { data: this.list() };
		}
		if (action !== 'compare' && action !== 'restore') {
			return fail('action must be list, compare or restore.');
		}
		const point = this.index.points.find(p => p.n === Number(args.point));
		if (!point) {
			return fail(`There is no restore point ${args.point ?? '(point is missing)'}. Points: ${this.index.points.map(p => p.n).join(', ')}.`);
		}
		const raw = typeof args.path === 'string' ? args.path.trim() : '';
		const paths: string[] = [];
		for (const path of raw ? [raw] : Object.entries(this.index.files).filter(([, f]) => !f.never).map(([p]) => p)) {
			const r = await check(path);
			if (r.real === undefined) {
				return { refused: r.refused };
			}
			if (!this.index.files[r.real]) {
				return fail(`No restore point has "${raw || path}": it is not a file AnyAgent saw this run change.`);
			}
			paths.push(r.real);
		}
		if (!paths.length) {
			return fail('This run changed no file that could be kept.');
		}
		return action === 'compare' ? this.compare(point, paths, !!raw) : this.restore(point, paths);
	}

	private list(): Record<string, unknown> {
		const left = Object.entries(this.index.files).filter(([, f]) => f.why).map(([p]) => this.named(p));
		const used = this.paths.length > 0;
		return {
			success: true,
			points: used ? this.index.points.map(p => `${p.n}: ${pointTitle(p)}${p.kind === 'start' ? '' : ` (${this.names(Object.keys(p.files))})`}`) : [],
			...(used ? { files_you_changed: this.paths.map(p => this.host.shown(p)) } : { note: 'You changed no file yet.' }),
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
			const text = old === null ? undefined : (await this.content(old))?.toString();
			if (old !== null && text === undefined) {
				lines.push(`${name}: cannot be compared (its copy is gone)`);
				continue;
			}
			const d = unifiedDiff(name, text, now.bytes?.toString());
			lines.push(one ? (d.diff.length > RESTORE_LIMITS.diffChars ? `${d.diff.slice(0, RESTORE_LIMITS.diffChars)}\n[cut: +${d.added} -${d.removed} in all]` : d.diff)
				: `${name}: ${old === null ? 'created since' : now.hash === null ? 'deleted since' : 'changed since'} (+${d.added} -${d.removed})`);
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

	private async restore(point: IRestorePoint, paths: readonly string[]): Promise<IRestoreToolRun> {
		const n = point.n;
		const then = contentsAt(this.index, n);
		const left: string[] = [];
		const todo: { path: string; to: RestoreContent; bytes?: VSBuffer; now: Now }[] = [];
		for (const path of paths) {
			const to = at(then, path);
			const now = await this.now(path);
			if (to !== NOT_KEPT && to === now.hash) {
				continue;
			}
			const last = this.index.files[path].last;
			const bytes = to !== null && to !== NOT_KEPT ? await this.content(to) : undefined;
			const why = to === NOT_KEPT || (to !== null && !bytes) ? `its content at point ${n} was not kept${this.index.files[path].why ? ` (${this.index.files[path].why})` : ''}`
				: now.hash === NOT_KEPT || last === NOT_KEPT ? `its content now cannot be kept first (${now.why ?? this.index.files[path].why ?? 'not known'})`
					: now.hash !== last ? 'somebody else changed it after your last change, so it was not overwritten. Read it and edit it instead' : undefined;
			if (why) {
				left.push(`${this.host.shown(path)}: ${why}`);
			} else {
				todo.push({ path, to, bytes, now });
			}
		}
		if (!todo.length) {
			return left.length ? fail(`Nothing was put back. ${left.join('; ')}.`) : { data: { success: true, note: `The files are already as at point ${n}.` } };
		}
		// going back can be undone: the state now is kept first, or nothing is changed
		let undo: number;
		try {
			undo = (await this.addPoint('back', `going back to point ${n}`))?.n ?? this.newest.n;
			await this.save();
		} catch (err) {
			return fail(`Nothing was put back: the files as they are now could not be kept first. Original error: ${errText(err)}`);
		}
		const kept = contentsAt(this.index, undo);
		const done: IFileBeforeAfter[] = [];
		const mixed: string[] = [];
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
					await this.host.files.del(URI.file(path), { recursive: false, useTrash: false });
				} else {
					await this.host.files.writeFile(URI.file(path), bytes!);
				}
				const entry = this.index.files[path];
				entry.last = to;
				if (entry.others !== undefined && entry.others >= n) {
					mixed.push(name);
				}
				done.push({ path, ...(now.bytes ? { before: now.bytes.toString() } : {}), ...(bytes ? { after: bytes.toString() } : {}) });
			} catch (err) {
				left.push(`${name}: could not be written. Original error: ${errText(err)}`);
			}
		}
		await this.save().catch(() => undefined);
		if (!done.length) {
			return fail(`Nothing was put back. ${left.join('; ')}.`);
		}
		const names = done.map(f => `${this.host.shown(f.path)}${f.after === undefined ? ' (removed: it did not exist)' : ''}`);
		return {
			data: {
				success: true, put_back: names, ...(left.length ? { not_put_back: left } : {}),
				...(mixed.length ? { note: `Changes somebody else made to ${someNames(mixed)} after point ${n} are gone from the file too; they are in point ${undo}.` } : {}),
				undo: `restore point ${undo}`
			},
			files: done,
			wentBack: `${n}, ${pointTitle(point)}: ${this.shortNames(done.map(f => f.path))}${left.length ? `; ${left.length} not put back` : ''} (undo: point ${undo})`
		};
	}
}

function fail(error: string): IRestoreToolRun {
	return { data: { success: false, error }, error };
}

/** Removes the runs not used for RESTORE_LIMITS.days, then the ones used longest ago while all are over the size limit. */
export async function cleanRestorePoints(files: IFileService, root: URI, keepId: string, now = Date.now()): Promise<void> {
	const day = 24 * 60 * 60 * 1000;
	const runs: { folder: URI; used: number; bytes: number }[] = [];
	for (const c of (await files.resolve(root)).children ?? []) {
		if (!c.isDirectory || c.name === keepId) {
			continue;
		}
		let used = 0;
		let bytes = 0;
		try {
			const index = parseRestoreIndex((await files.readFile(URI.joinPath(c.resource, 'index.json'))).value.toString());
			used = Date.parse(index?.usedAt ?? '') || 0;
			bytes = index ? keptBytes(index) : 0;
		} catch {
			// a run that is just starting has no record yet
			used = (await files.stat(c.resource).catch(() => undefined))?.mtime ?? now;
		}
		runs.push({ folder: c.resource, used, bytes });
	}
	let all = runs.reduce((n, r) => n + r.bytes, 0);
	for (const r of runs.sort((a, b) => a.used - b.used)) {
		// (a run used within the last day may still be going on in another window)
		if (now - r.used > RESTORE_LIMITS.days * day || (all > RESTORE_LIMITS.allBytes && now - r.used > day)) {
			await files.del(r.folder, { recursive: true, useTrash: false });
			all -= r.bytes;
		}
	}
}
