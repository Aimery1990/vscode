/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-192 / CI-198 (ANYAG-0861): the project notes file: one Markdown file per code project, a "## " heading per note.
 * The AI saves notes with anyagent_save_project_note; a person can edit the file. Pure text functions, used by the
 * windows (the tool) and by the shared process (moving old notes into a workspace).
 */

export const PROJECT_NOTES_FILE = 'notes.md';

export interface IProjectNote {
	readonly id: string;
	readonly title: string;
	readonly text: string;
	/** YYYY-MM-DD ('' for a note a person wrote by hand). */
	readonly saved: string;
}

function notesHeader(project: string): string {
	return `# Project notes: ${project}\n\nShort notes about how this project works. The AI saves them (anyagent_save_project_note) and gets them at the start of every run on this project, in every copy of it (sandbox copies and git worktrees share these notes). You can edit this file: one note per "## " heading. Do not put passwords or keys here.\n`;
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

/** The notes file of a project (`project`: its name, for the heading). */
export function formatProjectNotes(project: string, notes: readonly IProjectNote[]): string {
	return `${notesHeader(project)}${notes.map(n => `\n## ${n.title}\n<!-- note ${n.id}${n.saved ? `, saved ${n.saved}` : ''} -->\n${n.text}\n`).join('')}`;
}

/**
 * CI-198: the notes of `target` with the notes of `source` added (a note with the same title and text is not added
 * twice, so merging again changes nothing; a clashing id gets the next free one). `added` counts the new notes.
 */
export function mergeProjectNotes(target: readonly IProjectNote[], source: readonly IProjectNote[]): { readonly notes: IProjectNote[]; readonly added: number } {
	const out = [...target];
	let added = 0;
	for (const n of source) {
		if (out.some(o => o.title === n.title && o.text === n.text)) {
			continue;
		}
		let id = n.id;
		if (!id || out.some(o => o.id === id)) {
			let k = out.length + 1;
			while (out.some(o => o.id === `n${k}`)) {
				k++;
			}
			id = `n${k}`;
		}
		out.push({ ...n, id });
		added++;
	}
	return { notes: out, added };
}
