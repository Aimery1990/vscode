/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/** A file before and after a call (undefined: it did not exist / it was deleted). */
export interface IFileBeforeAfter {
	readonly path: string;
	readonly before?: string;
	readonly after?: string;
}

/** At most this many files the run read or changed are compared around a command (the newest). */
export const WATCHED_FILES_MAX = 100;

/** Two hashes and the length: the contents themselves are not kept. */
function contentKey(text: string | undefined): string {
	if (text === undefined) {
		return 'none';
	}
	let h1 = 0x811c9dc5;
	let h2 = 0;
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ c, 0x01000193);
		h2 = (Math.imul(h2, 31) + c) | 0;
	}
	return `${text.length}|${h1}|${h2}`;
}

/**
 * CI-247: whether a run really moves, decided from the files only (never from the model's words): a change counts when it
 * gives a file a content it did not have before in this run. The same content written again, or a file changed back and
 * forth between two contents, does not count.
 */
export class FileProgress {
	private readonly had = new Map<string, Set<string>>();

	/** Takes the file changes of one successful call; true when one of them is new. */
	changed(files: readonly IFileBeforeAfter[]): boolean {
		let real = false;
		for (const f of files) {
			let had = this.had.get(f.path);
			if (!had) {
				this.had.set(f.path, had = new Set());
			}
			had.add(contentKey(f.before));
			const after = contentKey(f.after);
			real = real || !had.has(after);
			had.add(after);
		}
		return real;
	}
}
