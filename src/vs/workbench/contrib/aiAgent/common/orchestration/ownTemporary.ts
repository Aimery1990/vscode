/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { escapeRegExpCharacters } from '../../../../../base/common/strings.js';
import { URI } from '../../../../../base/common/uri.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../../../platform/files/common/files.js';
import { inFolder, isTemporaryFolder } from './builtProgram.js';
import { temporaryNamed } from './lookCalls.js';

/*
 * AI-104: what the commands of the check put into the temporary folders of the computer: a copy of the old files, scripts,
 * results. When the run ends it is deleted. (Seen in a real run: 3 copies of a whole project stayed there, 1.2 GB.)
 *
 * Only what is certainly its own is deleted. That is what was not there right before one of its commands and was there
 * right after it, under a name the command says. The dates of a file do not show it: one that was unpacked has the dates
 * of the packed one, also the date of its making. In doubt it stays, and the record says so.
 *
 * All of it goes through the file service, and no command does it: a check may not run one that deletes folders.
 */

/** What is at a place now. */
export interface IPlaceNow {
	/** A link to another place. Nothing here ever goes to that other place. */
	readonly isLink: boolean;
	readonly isFolder: boolean;
	/** When it was made, as the disk says it: another one at the same place has another time. (Of a link: 0.) */
	readonly born: number;
	readonly changed: number;
}

export interface ITemporaryPlaces {
	/** Undefined: nothing is there. Throws when that cannot be said. */
	at(path: string): Promise<IPlaceNow | undefined>;
	/** The names in a folder. */
	namesIn(folder: string): Promise<readonly string[]>;
	move(from: string, to: string): Promise<void>;
	/** With everything in it; of a link only the link. */
	remove(path: string): Promise<void>;
}

export function temporaryPlaces(files: Pick<IFileService, 'stat' | 'resolve' | 'move' | 'del'>): ITemporaryPlaces {
	return {
		at: async path => {
			try {
				const { isSymbolicLink, isDirectory, ctime = 0, mtime = 0 } = await files.stat(URI.file(path));
				return { isLink: isSymbolicLink, isFolder: isDirectory, born: isSymbolicLink ? 0 : ctime, changed: isSymbolicLink ? 0 : mtime };
			} catch (err) {
				if (toFileOperationResult(err) === FileOperationResult.FILE_NOT_FOUND) {
					return undefined;
				}
				throw err;
			}
		},
		namesIn: async folder => ((await files.resolve(URI.file(folder))).children ?? []).map(c => c.name),
		move: async (from, to) => { await files.move(URI.file(from), URI.file(to), false); },
		remove: path => files.del(URI.file(path), { recursive: true, useTrash: false })
	};
}

export interface ILeftThere {
	readonly path: string;
	readonly why: string;
}

export interface IEndOfRun {
	/** What the user wrote, and the answer: what they name stays. */
	readonly request: string;
	readonly answer: string;
	/** The folders of the card. */
	readonly folders: readonly string[];
	/** Which of these a program has open now (their numbers in the list). Undefined: that could not be seen. */
	open(paths: readonly string[]): Promise<ReadonlySet<number> | undefined>;
}

const plain = (path: string) => path.replace(/^\/private(?=\/(?:tmp|var)\/)/, '');
const isIn = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);
const isSame = (a: IPlaceNow | undefined, b: IPlaceNow | undefined) => !!a && !!b && a.isLink === b.isLink && a.isFolder === b.isFolder && a.born === b.born;

/** The folders on the way to it and it itself, from the one right in the temporary folder. */
export function wayTo(path: string): readonly string[] {
	const root = /^(?:\/(?:var\/)?tmp|\/var\/folders\/[^/]+\/[^/]+\/T)(?=\/)/.exec(path)?.[0];
	const parts = root === undefined ? [] : path.slice(root.length + 1).split('/');
	return parts.map((_, i) => `${root}/${parts.slice(0, i + 1).join('/')}`);
}

/** "mktemp -d /tmp/old-XXXX": the names it can give. */
const FREE_LETTERS = /X{3,}$/;
const givenBy = (pattern: string) => new RegExp(`^${escapeRegExpCharacters(pattern.replace(FREE_LETTERS, ''))}[A-Za-z0-9]{${FREE_LETTERS.exec(pattern)![0].length}}$`);
const parentOf = (path: string) => path.slice(0, path.lastIndexOf('/'));

/** It does more than write files there: git goes on knowing the folder, or what is seen in it lies somewhere else. */
const NOT_ONLY_FILES = /\bworktree\s+add\b|(?:^|[;&|(]|\bsudo\s)\s*(?:hdiutil|mount\w*|sshfs)\s/m;

/** The time the clock of the disk may be behind. */
const SAME_MOMENT = 2000;

const saidIn = (text: string, path: string) => new RegExp(`${escapeRegExpCharacters(path)}(?![\\w-])`).test(text.replaceAll('/private/', '/'));

interface IBefore {
	readonly at: ReadonlyMap<string, IPlaceNow | undefined>;
	readonly names: ReadonlyMap<string, ReadonlySet<string>>;
}

export class OwnTemporary {
	/** All runs that go on now in this window: what one of them uses is not deleted by another one. */
	private static readonly running = new Set<OwnTemporary>();

	private readonly own = new Map<string, IPlaceNow>();
	private readonly notOnlyFiles = new Set<string>();
	private readonly madeBy = new Map<string, readonly string[]>();
	private readonly named = new Set<string>();
	private lastAt = 0;
	private isOver = false;
	private moved = 0;

	constructor(private readonly places: ITemporaryPlaces | undefined, private readonly isInWork: (path: string) => boolean) { }

	/** The places the commands of the check named that were not there before. */
	get made(): readonly string[] {
		return [...this.madeBy.values()].flat();
	}

	/** Every call of the run, the worker's too, when it begins and when it is over. */
	called(text: string): void {
		if (!this.isOver) {
			OwnTemporary.running.add(this);
		}
		this.lastAt = Date.now();
		const paths = temporaryNamed(text);
		for (const path of paths) {
			this.named.add(path);
			if (NOT_ONLY_FILES.test(text)) {
				this.notOnlyFiles.add(path);
			}
		}
	}

	/** Runs a command of the check, and notes what it puts there. */
	async around<T>(command: string, run: () => Promise<T>): Promise<T> {
		const { places } = this;
		this.called(command);
		const before = await (places && this.lookBefore(places, command));
		try {
			return await run();
		} finally {
			this.called(command);
			if (places && before) {
				await this.lookAfter(places, before);
			}
		}
	}

	private async lookBefore(places: ITemporaryPlaces, command: string): Promise<IBefore> {
		const named = temporaryNamed(command).filter(p => !this.isInWork(p));
		const at = new Map<string, IPlaceNow | undefined>();
		for (const path of new Set(named.flatMap(wayTo))) {
			try {
				at.set(path, await places.at(path));
			} catch { /* nobody can say whether it is there: then it is not the check's */ }
		}
		if (!this.madeBy.has(command)) {
			const made = named.filter(p => at.has(p) && !at.get(p));
			this.madeBy.set(command, made.filter(p => !made.some(m => p !== m && isIn(p, m))));
		}
		const names = new Map<string, ReadonlySet<string>>();
		for (const pattern of /\bmktemp\b/.test(command) ? named.filter(p => FREE_LETTERS.test(p)) : []) {
			try {
				names.set(pattern, new Set(await places.namesIn(parentOf(pattern))));
			} catch { /* the same */ }
		}
		return { at, names };
	}

	private async lookAfter(places: ITemporaryPlaces, before: IBefore): Promise<void> {
		const at = new Map(before.at);
		for (const [pattern, had] of before.names) {
			const [folder, isGiven] = [parentOf(pattern), givenBy(pattern)];
			const names = await places.namesIn(folder).catch(() => []);
			names.map(n => `${folder}/${n}`).filter((p, i) => isGiven.test(p) && !had.has(names[i])).forEach(p => at.set(p, undefined));
		}
		for (const [path, was] of at) {
			const now = await places.at(path).catch(() => undefined);
			if (now && (!was || isSame(was, this.own.get(path)))) {
				this.own.set(path, now);
			} else {
				this.own.delete(path);
			}
		}
	}

	/** AI-85: a command that copies the work into a folder of its own must not find the old copy there when it runs again. */
	async makeRoom(command: string): Promise<void> {
		for (const path of this.places ? this.madeBy.get(command) ?? [] : []) {
			try {
				const now = await this.places!.at(path);
				if (!now) {
					continue;
				}
				const aside = `${path}.before-${Date.now().toString(36)}-${++this.moved}`;
				await this.places!.move(path, aside);
				if (isSame(now, this.own.get(path))) {
					this.own.set(aside, now);
				}
				if (this.notOnlyFiles.has(path)) {
					this.notOnlyFiles.add(aside);
				}
				this.own.delete(path);
			} catch { /* it stays, and the command says what that means for it */ }
		}
	}

	/** The run is over: deletes what is certainly its own. */
	async clear(end: IEndOfRun): Promise<{ readonly gone: readonly string[]; readonly left: readonly ILeftThere[] }> {
		this.isOver = true;
		OwnTemporary.running.delete(this);
		const { places, own } = this;
		const gone: string[] = [];
		const left: ILeftThere[] = [];
		const sure: string[] = [];
		for (const path of places ? [...own.keys()].filter(p => !wayTo(p).slice(0, -1).some(f => own.has(f))) : []) {
			const why = await this.whyLeft(places!, path, end).catch(() => 'it could not be looked at');
			if (why === undefined) {
				sure.push(path);
			} else if (why) {
				left.push({ path, why });
			}
		}
		const open = sure.length ? await end.open(sure).catch(() => undefined) : undefined;
		for (const [i, path] of sure.entries()) {
			if (!open || open.has(i)) {
				left.push({ path, why: open ? 'a program has it open' : 'nobody could see whether a program has it open' });
				continue;
			}
			// (right before it goes: it is still the same one)
			const why = await this.whyLeft(places!, path, end).catch(() => 'it could not be looked at');
			if (why !== undefined) {
				left.push(...why ? [{ path, why }] : []);
				continue;
			}
			await places!.remove(path).catch(() => undefined);
			if (await places!.at(path).catch(() => true)) {
				left.push({ path, why: 'it could not be deleted' });
			} else {
				gone.push(path);
			}
		}
		return { gone, left };
	}

	/** Undefined: it is certainly only the check's. '': it is not there any more. */
	private async whyLeft(places: ITemporaryPlaces, path: string, { request, answer, folders }: IEndOfRun): Promise<string | undefined> {
		const now = await places.at(path);
		if (!now) {
			return '';
		}
		const way = wayTo(path);
		if (!isSame(now, this.own.get(path))) {
			return 'something else has made it anew';
		}
		for (const folder of way.slice(0, -1)) {
			if ((await places.at(folder))?.isLink !== false) {
				return 'a link leads there';
			}
		}
		if (!way.length || folders.map(plain).some(f => isIn(f, path) || !isTemporaryFolder(f) && !!inFolder(path, [f]))) {
			return 'the card works there';
		}
		if (way.some(p => saidIn(request, p))) {
			return 'the request names it';
		}
		if (way.some(p => saidIn(answer, p))) {
			return 'the answer names it';
		}
		if ([...OwnTemporary.running].some(r => r !== this && [...r.named].some(n => isIn(n, path) || isIn(path, n) || FREE_LETTERS.test(n) && givenBy(n).test(path)))) {
			return 'another run names it';
		}
		if ([...this.notOnlyFiles].some(p => isIn(p, path) || isIn(path, p))) {
			return 'git or the system still knows it';
		}
		return now.changed > this.lastAt + SAME_MOMENT ? 'something else has written there' : undefined;
	}
}

const quoted = (t: string) => `'${t.replaceAll(`'`, `'\\''`)}'`;
/** Prints the numbers of those that a program has open, and at the end that it could be seen at all. */
export const openCommand = (paths: readonly string[]): string => `all=$(lsof -w -n -P -Fn 2>/dev/null); [ -n "$all" ] && { ${paths.map((p, i) => `printf '%s\\n' "$all" | grep -qF ${quoted(p)} && echo ${i}`).join('; ')}; echo looked; }`;
export function openIn(printed: string): ReadonlySet<number> | undefined {
	const lines = printed.trim().split('\n').map(l => l.trim());
	return lines.includes('looked') ? new Set(lines.filter(l => /^\d+$/.test(l)).map(Number)) : undefined;
}
