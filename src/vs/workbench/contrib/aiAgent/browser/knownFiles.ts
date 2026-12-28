/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { EDIT_FILE_TOOL, READ_FILE_TOOL } from '../common/codingTools.js';

/*
 * AI-07: what one conversation knows of the files on the disk. An agent that replaces a whole file writes it from what it
 * read; when the user, another card or a command changed the file meanwhile, that change would be gone without a word. So
 * the file tools ask here first: the agent has seen all of the file, and it is still the same. Nobody can tell who changed
 * it (it may have been a command of the agent itself), so the agent is only asked to read it again: no failure, no stop.
 */

/** What is on the disk now. */
export interface IFileNow {
	/** The same for the same content. */
	readonly stamp: string;
	readonly empty: boolean;
	/** Too large to be read page by page, or not text: whoever looked at it knows it as well as it can. */
	readonly huge?: boolean;
}

/** The lines a read showed, and how many the file has. */
export interface ILinesRead {
	readonly from: number;
	readonly to: number;
	readonly total: number;
	/** A line was too long to be shown to its end. */
	readonly cut?: boolean;
}

type Lines = readonly (readonly [from: number, to: number])[];

interface ISeen {
	/** The lines it has not seen yet; empty: it knows all of it. */
	readonly unseen: Lines;
	/** Of a very long line it saw only the start. */
	readonly cut: boolean;
}

interface IKnown extends ISeen {
	/** CI-297: the lines it was shown with the numbers they have now. */
	readonly numbered: Lines;
	/** Undefined: it is not there. */
	readonly stamp: string | undefined;
	/** The contents it knew, this one too: the stamp of each, and what it had seen of it. */
	readonly contents: Map<string, ISeen>;
}

const ALL: ISeen = { unseen: [], cut: false };

const MAX_FILES = 2000;
const MAX_CONTENTS = 50;

/** The newest is last, and the oldest goes when there are more than `max`. */
function putLast<T>(map: Map<string, T>, key: string, value: T, max: number): void {
	map.delete(key);
	map.set(key, value);
	if (map.size > max) {
		map.delete(map.keys().next().value!);
	}
}

export class KnownFiles {
	private readonly files = new Map<string, IKnown>();
	/** What it was last told to look at first: the content that was there then, whether it was about to replace it, and whether it knows that a line was cut. */
	private readonly told = new Map<string, { readonly stamp: string; readonly toWrite: boolean; readonly cut: boolean }>();

	private set(path: string, stamp: string | undefined, seen: ISeen, numbered: Lines = []): void {
		const contents = this.files.get(path)?.contents ?? new Map<string, ISeen>();
		if (stamp !== undefined) {
			putLast(contents, stamp, seen, MAX_CONTENTS);
		}
		putLast(this.files, path, { stamp, unseen: seen.unseen, cut: seen.cut, contents, numbered }, MAX_FILES);
	}

	/** It read these lines. Lines of an earlier content do not count any more: what was changed may be in any of them. */
	read(path: string, now: IFileNow, lines: ILinesRead): void {
		const known = this.files.get(path);
		const before = known?.contents.get(now.stamp) ?? { unseen: [[1, lines.total] as const], cut: false };
		const unseen = now.huge ? [] : before.unseen.flatMap(([a, b]): (readonly [number, number])[] => [[a, Math.min(b, lines.from - 1)], [Math.max(a, lines.to + 1), b]]).filter(([a, b]) => a <= b);
		this.set(path, now.stamp, { unseen, cut: before.cut || !!lines.cut }, [...known?.stamp === now.stamp ? known.numbered : [], [lines.from, lines.to]]);
	}

	/** It wrote all of it. */
	wrote(path: string, stamp: string): void {
		this.set(path, stamp, ALL);
	}

	/** It changed a part. `same`: how many lines at the start are as before; `moved`: the lines below have other numbers now. A change of somebody else it has not seen stays one. */
	edited(path: string, before: string, after: string, same: number, total: number, moved = true): void {
		const known = this.files.get(path);
		if (known?.stamp === before) {
			// (the lines below have other numbers now: what was not seen may be any of them)
			const above = known.unseen.map(([a, b]) => [a, Math.min(b, same)] as const);
			this.set(path, after, { unseen: known.unseen.length ? [...above, [same + 1, total] as const].filter(([a, b]) => a <= b) : [], cut: known.cut },
				moved ? known.numbered.map(([a, b]) => [a, Math.min(b, same)] as const).filter(([a, b]) => a <= b) : known.numbered);
		}
	}

	/** CI-297: whether it was shown these lines as they are now, with these numbers. */
	knowsLines(path: string, stamp: string, from: number, to: number): boolean {
		const known = this.files.get(path);
		let next = from;
		for (const [a, b] of known?.stamp === stamp ? [...known.numbered].sort((x, y) => x[0] - y[0]) : []) {
			next = a <= next ? Math.max(next, b + 1) : next;
		}
		return next > to;
	}

	/** It deleted the file, or was told that it is not there. */
	gone(path: string): void {
		this.set(path, undefined, ALL);
	}

	/** AnyAgent put the file back to an earlier content (`stamp` undefined: deleted it). It goes on with one it knew; one with a change of somebody else has to be read. */
	wentBack(path: string, stamp: string | undefined): void {
		const seen = stamp === undefined ? ALL : this.files.get(path)?.contents.get(stamp);
		if (seen && this.files.has(path)) {
			this.set(path, stamp, seen);
		}
	}

	/**
	 * Why it has to read the file before it replaces all of it (`text`: the stamp of what it writes) or deletes it (`text`
	 * undefined); undefined: it may. `mayBeBlind`: it may not be able to read it: a file it never read may be replaced, and
	 * one that somebody changed when it was told so. So there is always a way on.
	 */
	readFirst(path: string, name: string, now: IFileNow | undefined, text: string | undefined, mayBeBlind: boolean): string | undefined {
		const known = this.files.get(path);
		const not = text === undefined ? 'Not deleted' : 'Not written';
		if (!now) {
			if (text === undefined || !known?.stamp) {
				return undefined;
			}
			this.gone(path); // (said once: the same call again makes it)
			return `${not}: "${name}" was deleted or moved since you last read or wrote it. Is it still needed? Then send this call again: it makes the file anew.`;
		}
		if (now.empty || now.stamp === text) {
			return undefined;
		}
		const told = this.told.get(path);
		const toldOfThis = told?.stamp === now.stamp ? told : undefined;
		const tell = (why: string, cut = false) => {
			putLast(this.told, path, { stamp: now.stamp, toWrite: text !== undefined || !!toldOfThis?.toWrite, cut: cut || !!toldOfThis?.cut }, MAX_FILES);
			return `${not}: ${why}`;
		};
		if (known && known.stamp !== now.stamp) {
			return toldOfThis && mayBeBlind ? undefined : tell(`"${name}" is not as you last read or wrote it. Somebody else, another program or one of your own commands changed it. ${text === undefined
				? 'Read it again, and delete it only when nothing of that change is needed.'
				: `Read all of it again and keep what was changed, then write it. To change only a part use ${EDIT_FILE_TOOL}.`}${mayBeBlind ? ' If you cannot read it and nothing of that change is needed, send this call again.' : ''}`);
		}
		if (text === undefined) {
			// (after "read it first", deleting it and writing it anew would lose the same)
			return toldOfThis?.toWrite && !mayBeBlind && (!known || known.unseen.length) ? tell(`you have not read all of "${name}" yet. Read it first, and delete it only when nothing in it is needed.`) : undefined;
		}
		if (!known) {
			return mayBeBlind ? undefined : tell(`"${name}" exists and you have not read it with ${READ_FILE_TOOL}. Read all of it first, so that nothing in it is lost, then write it. To change only a part use ${EDIT_FILE_TOOL}.`);
		}
		if (known.unseen.length && !(toldOfThis && mayBeBlind)) {
			const open = known.unseen.map(([a, b]) => a === b ? `${a}` : `${a}-${b}`);
			return tell(`you have not read lines ${open.slice(0, 5).join(', ')}${open.length > 5 ? ' and more' : ''} of "${name}", and they would be lost. Read them too, then write the file. To change only a part use ${EDIT_FILE_TOOL}.`);
		}
		// (no read shows the rest of it: said once)
		return known.cut && !toldOfThis?.cut ? tell(`"${name}" has a very long line, and you saw only its start ("[line cut: ...]"). The rest of it would be lost. To change only a part use ${EDIT_FILE_TOOL}. If nothing of the rest is needed, send this call again.`, true) : undefined;
	}
}
