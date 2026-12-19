/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-192 / CI-198: the project notes file (one Markdown file per code project, a "## " heading per note).
 * CI-199 (ANYAG-0865): notes are no longer kept in such files; what the AI learns about code is a workspace memory. This
 * reader is kept for moving the notes of CI-198's `.agents/projects/<project>/notes/notes.md` into memory.
 */

export const PROJECT_NOTES_FILE = 'notes.md';

export interface IProjectNote {
	readonly id: string;
	readonly title: string;
	readonly text: string;
	/** YYYY-MM-DD ('' for a note a person wrote by hand). */
	readonly saved: string;
}

/** The notes of a notes file (a "## " heading starts a note; the comment line under it holds its id and date). */
export function parseProjectNotes(content: string): IProjectNote[] {
	const notes: { id: string; title: string; lines: string[]; saved: string }[] = [];
	let cur: { id: string; title: string; lines: string[]; saved: string } | undefined;
	for (const line of content.split(/\r?\n/)) {
		const h = /^##\s+(.+?)\s*$/.exec(line);
		if (h) {
			cur = { id: '', title: h[1], lines: [], saved: '' };
			notes.push(cur);
			continue;
		}
		if (!cur) {
			continue;
		}
		const meta = /^<!--\s*note\s+([A-Za-z0-9_-]+)(?:,\s*saved\s+(\d{4}-\d{2}-\d{2}))?\s*-->\s*$/.exec(line);
		if (meta && !cur.id && cur.lines.every(l => !l.trim())) {
			cur.id = meta[1];
			cur.saved = meta[2] ?? '';
			continue;
		}
		cur.lines.push(line);
	}
	// notes a person added by hand (or a second note with an id already used) get the next free id
	const used = new Set<string>();
	const taken = new Set(notes.map(n => n.id).filter(Boolean));
	let next = 1;
	return notes.map(n => {
		let id = n.id;
		if (!id || used.has(id)) {
			while (taken.has(`n${next}`) || used.has(`n${next}`)) {
				next++;
			}
			id = `n${next}`;
		}
		used.add(id);
		return { id, title: n.title, text: n.lines.join('\n').trim(), saved: n.saved };
	});
}
