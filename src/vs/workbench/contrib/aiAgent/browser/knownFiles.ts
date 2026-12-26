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
}

type Lines = readonly (readonly [from: number, to: number])[];

interface IKnown {
	/** Undefined: it is not there. */
	readonly stamp: string | undefined;
	/** The lines it has not seen yet; empty: it knows all of it. */
	readonly unseen: Lines;
	/** The contents it knew, this one too: the stamp of each, and the lines it had not seen. */
	readonly contents: Map<string, Lines>;
}

const MAX_FILES = 2000;
const MAX_CONTENTS = 50;

export class KnownFiles {
	private readonly files = new Map<string, IKnown>();

	private set(path: string, stamp: string | undefined, unseen: Lines): void {
		const contents = this.files.get(path)?.contents ?? new Map<string, Lines>();
		if (stamp !== undefined) {
			contents.delete(stamp);
			contents.set(stamp, unseen);
			if (contents.size > MAX_CONTENTS) {
				contents.delete(contents.keys().next().value!);
			}
		}
		this.files.delete(path);
		this.files.set(path, { stamp, unseen, contents });
		if (this.files.size > MAX_FILES) {
			this.files.delete(this.files.keys().next().value!);
		}
	}

	/** It read these lines. Lines of an earlier content do not count any more: what was changed may be in any of them. */
	read(path: string, now: IFileNow, lines: ILinesRead): void {
		const open = this.files.get(path)?.contents.get(now.stamp) ?? [[1, lines.total] as const];
		const unseen = now.huge ? [] : open.flatMap(([a, b]): (readonly [number, number])[] => [[a, Math.min(b, lines.from - 1)], [Math.max(a, lines.to + 1), b]]).filter(([a, b]) => a <= b);
		this.set(path, now.stamp, unseen);
	}

	/** It wrote all of it. */
	wrote(path: string, stamp: string): void {
		this.set(path, stamp, []);
	}

	/** It changed a part. `same`: how many lines at the start are as before. A change of somebody else it has not seen stays one. */
	edited(path: string, before: string, after: string, same: number, total: number): void {
		const known = this.files.get(path);
		if (known?.stamp === before) {
			// (the lines below have other numbers now: what was not seen may be any of them)
			const above = known.unseen.map(([a, b]) => [a, Math.min(b, same)] as const);
			this.set(path, after, known.unseen.length ? [...above, [same + 1, total] as const].filter(([a, b]) => a <= b) : []);
		}
	}

	/** It deleted the file, or was told that it is not there. */
	gone(path: string): void {
		this.set(path, undefined, []);
	}

	/** AnyAgent put the file back to an earlier content (`stamp` undefined: deleted it). It goes on with one it knew; one with a change of somebody else has to be read. */
	wentBack(path: string, stamp: string | undefined): void {
		const unseen = stamp === undefined ? [] : this.files.get(path)?.contents.get(stamp);
		if (unseen && this.files.has(path)) {
			this.set(path, stamp, unseen);
		}
	}

	/**
	 * Why it has to read the file before it replaces all of it (`text`: the stamp of what it writes) or deletes it (`text`
	 * undefined); undefined: it may. `mayBeBlind`: a file it never read may be replaced.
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
		if (known && known.stamp !== now.stamp) {
			return `${not}: "${name}" is not as you last read or wrote it. Somebody else, another program or one of your own commands changed it. ${text === undefined
				? 'Read it again, and delete it only when nothing of that change is needed.'
				: `Read all of it again and keep what was changed, then write it. To change only a part use ${EDIT_FILE_TOOL}.`}`;
		}
		if (text === undefined) {
			return undefined;
		}
		if (!known) {
			return mayBeBlind ? undefined : `${not}: "${name}" exists and you have not read it with ${READ_FILE_TOOL}. Read all of it first, so that nothing in it is lost, then write it. To change only a part use ${EDIT_FILE_TOOL}.`;
		}
		const open = known.unseen.map(([a, b]) => a === b ? `${a}` : `${a}-${b}`);
		return open.length ? `${not}: you have not read lines ${open.slice(0, 5).join(', ')}${open.length > 5 ? ' and more' : ''} of "${name}", and they would be lost. Read them too, then write the file. To change only a part use ${EDIT_FILE_TOOL}.` : undefined;
	}
}
