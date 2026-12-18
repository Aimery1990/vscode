/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { env as processEnv } from '../../../../base/common/process.js';
import { OUTLINE_LANGUAGES } from '../../../../platform/projectMap/common/projectOutline.js';
import { findSecretInMemory } from '../../centeredChat/common/agentMemory.js';
import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';

/*
 * CI-192 (ANYAG-0848): the project map for the AI. An AI that works on a project folder gets, up front and without
 * asking: a short PROJECT OVERVIEW of every folder it may use (what the project is, its folders, guide files, build /
 * test commands, and the notes earlier runs saved), and tools to look into the map (a folder's files with outlines,
 * where a symbol is defined, a file's outline) instead of searching text line by line. The map itself is built with no
 * model call (platform/projectMap). ONE implementation for the AI Agent card and Agent Central (browser/
 * projectMapService.ts runs the tools); this file holds the pure parts: the tool definitions, the guidance text, the
 * budget of the overview and the project notes file.
 */

export const PROJECT_MAP_TOOL = 'anyagent_project_map';
export const FIND_SYMBOL_TOOL = 'anyagent_find_symbol';
export const FILE_OUTLINE_TOOL = 'anyagent_file_outline';
export const SAVE_PROJECT_NOTE_TOOL = 'anyagent_save_project_note';

/** Test / power-user switch: ANYAGENT_PROJECT_MAP=off turns the project map off (no overview, no map tools). */
export const PROJECT_MAP_ENV = 'ANYAGENT_PROJECT_MAP';

export function projectMapEnabled(): boolean {
	return String(processEnv[PROJECT_MAP_ENV] ?? '').trim().toLowerCase() !== 'off';
}

export interface IProjectMapToolDef {
	readonly id: string;
	readonly displayName: string;
	/** The card permission that gives it (Agent Central: by its settings). */
	readonly permissions: readonly ('files.read' | 'memory.change')[];
	/** Permissions needed besides (all of them). */
	readonly alsoNeeds?: readonly ('files.read' | 'memory.change')[];
	readonly description: string;
	readonly use: string;
	readonly inputSchema: object;
	readonly changes: boolean;
}

const FOLDER_DESC = 'One of the allowed folders (absolute path), or a folder inside one. Default: the first allowed folder.';

export const PROJECT_NOTE_LIMITS = { titleChars: 120, textChars: 2000, overviewNoteChars: 500 } as const;

export const PROJECT_MAP_TOOL_DEFS: readonly IProjectMapToolDef[] = [
	{
		id: PROJECT_MAP_TOOL, displayName: 'Project Map', permissions: ['files.read'], changes: false,
		description: 'Shows a part of the project map AnyAgent keeps for an allowed folder: the folders and files under path with file counts, languages and line counts, and (with_symbols) each file\'s outline: classes, functions, methods with their line ranges. Reads no file contents. Long results come in pages.',
		use: 'See what is in a folder of the project: files, sizes, and each file\'s classes / functions with line ranges.',
		inputSchema: {
			type: 'object',
			properties: {
				folder: { type: 'string', description: FOLDER_DESC },
				path: { type: 'string', description: 'A folder or file inside the project, relative to folder (e.g. "src/net"). Default: the whole folder.' },
				depth: { type: 'number', description: 'Folder levels to show below path (1 = only its own files and folders). Default 2.' },
				with_symbols: { type: 'boolean', description: 'true: list each file\'s outline. Default: true when the part has at most 60 files.' },
				page: { type: 'number', description: 'Page of a long result (1 = first).' }
			}
		}
	},
	{
		id: FIND_SYMBOL_TOOL, displayName: 'Find Symbol', permissions: ['files.read'], changes: false,
		description: `Finds where a class, interface, function, method, type or constant is defined, from the project map (outlines of ${OUTLINE_LANGUAGES.join(', ')} files). Returns path, first-last line, kind and the definition line, best matches first (exact name, then names that start with or contain it). name may be "Class.method". with_references adds a few lines elsewhere that use the name.`,
		use: 'Find where a class / function / method is defined (path and line range), without searching text.',
		inputSchema: {
			type: 'object',
			properties: {
				name: { type: 'string', description: 'The symbol name, e.g. "parseOrder" or "OrderService.submit".' },
				kind: { type: 'string', description: 'Only this kind: class, interface, function, method, type, enum, struct, trait, const, namespace, macro or heading.' },
				folder: { type: 'string', description: FOLDER_DESC },
				with_references: { type: 'boolean', description: 'true: also up to 12 lines elsewhere that use the name.' }
			},
			required: ['name']
		}
	},
	{
		id: FILE_OUTLINE_TOOL, displayName: 'File Outline', permissions: ['files.read'], changes: false,
		description: 'Returns the outline of one file, read now: its classes, functions, methods (or Markdown headings) as "kind name first-last line", so you can read exactly the part you need with anyagent_read_file (symbol or start_line / end_line).',
		use: 'List the classes, functions and methods of one file with their line ranges.',
		inputSchema: {
			type: 'object',
			properties: { path: { type: 'string', description: 'The file. Absolute path, or a path relative to the first allowed folder.' } },
			required: ['path']
		}
	},
	{
		id: SAVE_PROJECT_NOTE_TOOL, displayName: 'Save Project Note', permissions: ['memory.change'], alsoNeeds: ['files.read'], changes: true,
		description: `Saves a short note about how the project in an allowed folder works (where things are, how to build and test, traps) to the project notes of that folder. Later runs in that folder get the notes at their start. With id: replaces that note; with id and delete: true: removes it. Title at most ${PROJECT_NOTE_LIMITS.titleChars} characters, text at most ${PROJECT_NOTE_LIMITS.textChars}. Passwords, keys and tokens are refused.`,
		use: 'Save (or update / delete by id) a short note about how the project works, for later runs.',
		inputSchema: {
			type: 'object',
			properties: {
				title: { type: 'string', description: 'What the note is about, in a few words.' },
				text: { type: 'string', description: 'The note: facts a later run needs (paths, commands, how parts connect). No secrets.' },
				folder: { type: 'string', description: FOLDER_DESC },
				id: { type: 'string', description: 'The id of an existing note (e.g. "n3") to replace or delete.' },
				delete: { type: 'boolean', description: 'true with id: remove that note.' }
			}
		}
	}
];

export const PROJECT_MAP_TOOL_IDS: readonly string[] = PROJECT_MAP_TOOL_DEFS.map(t => t.id);

export function isProjectMapTool(id: string): boolean {
	return PROJECT_MAP_TOOL_IDS.includes(id);
}

export function projectMapToolDef(id: string): IProjectMapToolDef | undefined {
	return PROJECT_MAP_TOOL_DEFS.find(t => t.id === id);
}

/** How an AI works with the project map (a part of the file and command guidance of both system prompts). */
export function projectMapGuidance(permissions: readonly string[]): string {
	const lines = [
		'PROJECT MAP: AnyAgent has already mapped these folders; the PROJECT OVERVIEW below is its summary. Start from it.',
		`To find code, first use ${FIND_SYMBOL_TOOL} (where something is defined), ${FILE_OUTLINE_TOOL} (what a file holds) and ${PROJECT_MAP_TOOL} (what a folder holds); search text only for what they cannot answer.`,
		'Read a whole function, class or file in one call (anyagent_read_file with symbol, or the line range from an outline), not a few dozen lines at a time, and ask for independent reads in the same step.'
	];
	if (permissions.includes('memory.change')) {
		lines.push(`Before your final answer, and when you are told to wrap up, save what you learned about how the project works that a later run would need with ${SAVE_PROJECT_NOTE_TOOL}: short, one topic per note, no secrets.`);
	}
	return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------------
// The budget of the overview
// ---------------------------------------------------------------------------------------------------------------------

/** Characters of all project overviews of one system prompt (about 6,000 tokens). */
export const OVERVIEW_TOTAL_CHARS = 24000;
/** Folders that get a full overview; further folders get one line. */
export const OVERVIEW_MAX_FOLDERS = 8;

/** The characters each folder's overview may use (the same for every folder). */
export function overviewBudgetPerFolder(folders: number): number {
	const n = Math.max(1, Math.min(OVERVIEW_MAX_FOLDERS, folders));
	return Math.floor(OVERVIEW_TOTAL_CHARS / n);
}

/** Characters of a folder's budget that its project notes may use. */
export function notesBudget(folderBudget: number): number {
	return Math.min(4000, Math.floor(folderBudget * 0.25));
}

// ---------------------------------------------------------------------------------------------------------------------
// Project notes (a Markdown file per folder, kept next to the map)
// ---------------------------------------------------------------------------------------------------------------------

export const PROJECT_NOTES_FILE = 'notes.md';

export interface IProjectNote {
	readonly id: string;
	readonly title: string;
	readonly text: string;
	/** YYYY-MM-DD ('' for a note a person wrote by hand). */
	readonly saved: string;
}

function notesHeader(folder: string): string {
	return `# Project notes: ${folder}\n\nShort notes about how this project works. The AI saves them (${SAVE_PROJECT_NOTE_TOOL}) and gets them at the start of every run in this folder. You can edit this file: one note per "## " heading. Do not put passwords or keys here.\n`;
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
	// notes a person added by hand get the next free id
	const used = new Set(notes.map(n => n.id).filter(Boolean));
	let next = 1;
	return notes.map(n => {
		let id = n.id;
		if (!id) {
			while (used.has(`n${next}`)) {
				next++;
			}
			id = `n${next}`;
			used.add(id);
		}
		return { id, title: n.title, text: n.lines.join('\n').trim(), saved: n.saved };
	});
}

export function formatProjectNotes(folder: string, notes: readonly IProjectNote[]): string {
	return `${notesHeader(folder)}${notes.map(n => `\n## ${n.title}\n<!-- note ${n.id}${n.saved ? `, saved ${n.saved}` : ''} -->\n${n.text}\n`).join('')}`;
}

export type NoteChange =
	| { readonly ok: true; readonly notes: IProjectNote[]; readonly action: 'added' | 'updated' | 'deleted'; readonly note: IProjectNote }
	| { readonly ok: false; readonly error: string };

/** Adds a note, or replaces / removes the one with `id`. Refuses text that looks like a secret; masks what slips through. */
export function changeProjectNotes(notes: readonly IProjectNote[], args: { readonly title?: unknown; readonly text?: unknown; readonly id?: unknown; readonly delete?: unknown }, today: string): NoteChange {
	const id = typeof args.id === 'string' ? args.id.trim() : '';
	const existing = id ? notes.find(n => n.id === id) : undefined;
	if (id && !existing) {
		return { ok: false, error: `There is no project note with id "${id}". The notes of this folder: ${notes.length ? notes.map(n => `${n.id} "${n.title}"`).join(', ') : 'none yet'}.` };
	}
	if (args.delete === true || args.delete === 'true') {
		if (!existing) {
			return { ok: false, error: 'To delete a project note give its id.' };
		}
		return { ok: true, notes: notes.filter(n => n.id !== id), action: 'deleted', note: existing };
	}
	const title = (typeof args.title === 'string' ? args.title : existing?.title ?? '').replace(/\s+/g, ' ').replace(/^#+\s*/, '').trim();
	const text = (typeof args.text === 'string' ? args.text : existing?.text ?? '').replace(/\r\n/g, '\n').trim();
	if (!title || !text) {
		return { ok: false, error: 'A project note needs a "title" and a "text".' };
	}
	if (title.length > PROJECT_NOTE_LIMITS.titleChars || text.length > PROJECT_NOTE_LIMITS.textChars) {
		return { ok: false, error: `Not saved: the note is too long (title ${title.length} of at most ${PROJECT_NOTE_LIMITS.titleChars} characters, text ${text.length} of at most ${PROJECT_NOTE_LIMITS.textChars}). Keep one topic per note.` };
	}
	const secret = findSecretInMemory(`${title}\n${text}`);
	if (secret) {
		return { ok: false, error: `Not saved: the note looks like it contains ${secret}. Passwords, API keys and tokens are never kept in project notes.` };
	}
	// a heading inside the text would start another note
	const safe = maskSecretsInTextForWeb(text).split('\n').map(l => /^##\s/.test(l) ? `#${l}` : l).join('\n');
	if (existing) {
		const note: IProjectNote = { id: existing.id, title, text: safe, saved: today };
		return { ok: true, notes: notes.map(n => n.id === id ? note : n), action: 'updated', note };
	}
	let k = notes.length + 1;
	while (notes.some(n => n.id === `n${k}`)) {
		k++;
	}
	const note: IProjectNote = { id: `n${k}`, title, text: safe, saved: today };
	return { ok: true, notes: [...notes, note], action: 'added', note };
}

/**
 * The notes block of a folder's overview, newest first, at most `budget` characters. Notes that do not fit are named
 * by title only; nothing when there are no notes.
 */
export function notesOverviewBlock(notes: readonly IProjectNote[], budget: number, notesPath?: string): string {
	if (notes.length === 0) {
		return '';
	}
	const ordered = notes.map((n, i) => ({ n, i })).sort((a, b) => (a.n.saved < b.n.saved ? 1 : a.n.saved > b.n.saved ? -1 : b.i - a.i)).map(x => x.n);
	const head = `Project notes from earlier runs (${notes.length}; trust them, but check a fact before you rely on it):`;
	const lines: string[] = [head];
	let used = head.length;
	let left = 0;
	for (const n of ordered) {
		const body = maskSecretsInTextForWeb(n.text).replace(/\s*\n\s*/g, ' ');
		const line = `- [${n.id}${n.saved ? ` ${n.saved}` : ''}] ${n.title}: ${body.length > PROJECT_NOTE_LIMITS.overviewNoteChars ? `${body.slice(0, PROJECT_NOTE_LIMITS.overviewNoteChars - 3)}...` : body}`;
		if (used + line.length + 1 > budget - 90) {
			left++;
			continue;
		}
		lines.push(line);
		used += line.length + 1;
	}
	if (left > 0) {
		lines.push(`- (${left} more notes${notesPath ? ' are kept by AnyAgent and' : ''} did not fit here)`);
	}
	return lines.join('\n');
}

/** What the settings show for a folder's map (browser/projectMapService.ts gives it). */
export interface IProjectMapStatus {
	/** ready: a map exists; none: not built yet; unavailable: maps cannot be built here (not the desktop app, or turned off). */
	readonly state: 'ready' | 'none' | 'unavailable';
	readonly files: number;
	readonly outlined: number;
	readonly builtAt: number;
	readonly notes: number;
	/** Why the map is not there (state unavailable, or a failed build). */
	readonly problem?: string;
}

/** The project map as the settings of an AI Agent card use it (status line, Rebuild map, Open map, Open notes). */
export interface IProjectMapFormHost {
	status(folder: string, build?: boolean): Promise<IProjectMapStatus>;
	rebuild(folder: string): Promise<IProjectMapStatus>;
	/** Opens the readable map; returns a plain sentence when it cannot. */
	openMap(folder: string): Promise<string | undefined>;
	openNotes(folder: string): Promise<string | undefined>;
}

/** The name of a folder's map folder: a readable part and a hash of the full path. */
export function projectMapFolderName(folder: string, hash: (text: string) => string): string {
	const clean = folder.replace(/[/\\]+$/, '');
	const base = clean.slice(Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\')) + 1).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 40) || 'folder';
	return `${base}-${hash(`anyagent-project-map:v1:${clean}`).slice(0, 16)}`;
}

/** "2 min ago", "3 hours ago", "just now" for the settings line. */
export function agoWords(then: number, now: number): string {
	const s = Math.max(0, Math.round((now - then) / 1000));
	if (s < 45) {
		return 'just now';
	}
	const m = Math.round(s / 60);
	if (m < 60) {
		return `${m} min ago`;
	}
	const h = Math.round(m / 60);
	if (h < 48) {
		return `${h} ${h === 1 ? 'hour' : 'hours'} ago`;
	}
	return `${Math.round(h / 24)} days ago`;
}

/** The line of the card settings, e.g. "Project map: 17,604 files, 9,812 with outlines, updated 2 min ago". */
export function projectMapStatusLine(s: { readonly files: number; readonly outlined: number; readonly builtAt: number } | undefined, now: number): string {
	return s ? `Project map: ${s.files.toLocaleString('en-US')} ${s.files === 1 ? 'file' : 'files'}, ${s.outlined.toLocaleString('en-US')} with outlines, updated ${agoWords(s.builtAt, now)}` : 'Project map: not built yet';
}
