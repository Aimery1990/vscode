/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { env as processEnv } from '../../../../base/common/process.js';
import { join } from '../../../../base/common/path.js';
import { parseProjectNotes } from '../../../../platform/projectMap/common/projectNotes.js';
import { OUTLINE_LANGUAGES } from '../../../../platform/projectMap/common/projectOutline.js';
import { CI198_PROJECTS_SUBPATH, IProjectFs } from '../../../../platform/projectMap/common/workspaceCodeMaps.js';
import { findSecretInMemory, IMemoryWriteRequest, MemoryFolderStore, normalizeMemoryName, secretRefusal } from '../../centeredChat/common/agentMemory.js';
import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';

/*
 * CI-192 (ANYAG-0848): the project map for the AI. An AI that works on a project folder gets, up front and without
 * asking: a short PROJECT OVERVIEW of every folder it may use (what the project is, its folders, guide files, build /
 * test commands, and the notes earlier runs saved), and tools to look into the map (a folder's files with outlines,
 * where a symbol is defined, a file's outline) instead of searching text line by line. The map itself is built with no
 * model call (platform/projectMap). ONE implementation for the AI Agent card and Agent Central (browser/
 * projectMapService.ts runs the tools); this file holds the pure parts: the tool definitions, the guidance text, the
 * budget of the overview, and (CI-199) what the AI learns about code as workspace memories.
 * UI-181 (ANYAG-0896): the map ("index" for people) of a code folder is one file in the folder itself,
 * `<folder>/.anyagent/index/code_index.json` (platform/projectMap/common/folderIndexPlace.ts); before, CI-199 kept it in the workspace,
 * `.agents/cache/code_map_<name>.json`
 * (platform/projectMap/common/workspaceCodeMaps.ts); a note the AI saves about code is a normal Workspace memory of type
 * "project" (`.agents/memory/code-<folder>-<title>.md`), so every copy of the code in the workspace shares it and the
 * AI gets it through the normal memory list (no second copy in the overview).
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
		description: 'Shows a part of the project map AnyAgent keeps for an allowed folder (one index file inside the folder itself: <folder>/.anyagent/index/code_index.json, shared by every workspace; what the AI learns about the code is kept in the workspace memory): the folders and files under path with file counts, languages and line counts, and (with_symbols) each file\'s outline: classes, functions, methods with their line ranges. Reads no file contents. Long results come in pages.',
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
		description: `Saves a short fact about how the code in an allowed folder works (where things are, how to build and test, traps) as a Workspace memory of type "project" in the workspace this run belongs to (<workspace>/.agents/memory/code-<folder name>-<title>.md, listed in MEMORY.md). Every run in this workspace gets it in its memory list, for every copy of the code. With name: replaces that memory; with name and delete: true: removes it. Title at most ${PROJECT_NOTE_LIMITS.titleChars} characters, text at most ${PROJECT_NOTE_LIMITS.textChars}. Passwords, keys and tokens are refused. Without a workspace (no ticket, nothing open in Agent Central), or with "Use memory" turned off, nothing is saved.`,
		use: 'Save (or replace / delete by name) a short fact about how the code works, as a Workspace memory for later runs.',
		inputSchema: {
			type: 'object',
			properties: {
				title: { type: 'string', description: 'What the fact is about, in a few words (it becomes the memory\'s description and part of its name).' },
				text: { type: 'string', description: 'The fact: what a later run needs (paths, commands, how parts connect). No secrets.' },
				folder: { type: 'string', description: FOLDER_DESC },
				name: { type: 'string', description: 'The name of an existing memory (e.g. "code-shop-build-and-test") to replace or delete.' },
				delete: { type: 'boolean', description: 'true with name: remove that memory.' }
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
		lines.push(`Before your final answer, and when you are told to wrap up, save what you learned about how the project works that a later run would need with ${SAVE_PROJECT_NOTE_TOOL} (it becomes a Workspace memory of type "project"): short, one topic per note, no secrets; update the matching memory (name) instead of adding a second one.`);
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

// ---------------------------------------------------------------------------------------------------------------------
// CI-199: what the AI learns about code is a Workspace memory of type "project"
// ---------------------------------------------------------------------------------------------------------------------

/** The memory name of a fact about the code folder `folderName`: `code-<folder>-<title>` (at most 60 characters). */
export function projectNoteMemoryName(folderName: string, title: string): string {
	return normalizeMemoryName(`code-${folderName}-${title}`);
}

/** The memory text: which code folder(s) it is about, then the fact. */
export function projectNoteMemoryBody(folders: readonly string[], text: string): string {
	return `Code folder: ${folders.join(', ')}\n\n${text.trim()}`;
}

export type ProjectNoteRequest = { readonly ok: true; readonly request: IMemoryWriteRequest } | { readonly ok: false; readonly error: string };

/**
 * The memory write of anyagent_save_project_note: add (a new name from the folder and the title), replace (name given)
 * or delete (name and delete). Long texts are refused; the secret check is the memory store's own.
 */
export function projectNoteWrite(args: { readonly title?: unknown; readonly text?: unknown; readonly name?: unknown; readonly id?: unknown; readonly delete?: unknown }, folder: string, folderName: string, source: string): ProjectNoteRequest {
	const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : typeof args.id === 'string' ? args.id.trim() : '';
	if (args.delete === true || args.delete === 'true') {
		return name ? { ok: true, request: { action: 'delete', name } } : { ok: false, error: 'To delete a project note give the name of its memory.' };
	}
	const title = (typeof args.title === 'string' ? args.title : '').replace(/\s+/g, ' ').replace(/^#+\s*/, '').trim();
	const text = (typeof args.text === 'string' ? args.text : '').replace(/\r\n/g, '\n').trim();
	if (!text || (!title && !name)) {
		return { ok: false, error: 'A project note needs a "title" and a "text".' };
	}
	if (title.length > PROJECT_NOTE_LIMITS.titleChars || text.length > PROJECT_NOTE_LIMITS.textChars) {
		return { ok: false, error: `Not saved: the note is too long (title ${title.length} of at most ${PROJECT_NOTE_LIMITS.titleChars} characters, text ${text.length} of at most ${PROJECT_NOTE_LIMITS.textChars}). Keep one topic per note.` };
	}
	const secret = findSecretInMemory(`${title}\n${text}`);
	if (secret) {
		return { ok: false, error: secretRefusal(secret) };
	}
	return {
		ok: true,
		request: {
			action: name ? 'update' : 'add',
			name: name || projectNoteMemoryName(folderName, title),
			...(title ? { description: title } : {}),
			type: 'project',
			body: projectNoteMemoryBody([folder], maskSecretsInTextForWeb(text)),
			source,
			trustedParts: [folder]
		}
	};
}

export interface ICi198Migration {
	/** Notes written as Workspace memories now. */
	readonly added: readonly string[];
	/** Notes that were memories already (same name and text): not added twice. */
	readonly already: number;
	/** Why `.agents/projects` was kept (a note could not be written); undefined: it was removed (or was not there). */
	readonly kept?: string;
	readonly removed: boolean;
}

/**
 * CI-199: CI-198 kept what the AI learned about code in `<workspace>/.agents/projects/<project>/notes/notes.md` (and maps
 * there). Each note becomes a Workspace memory of type "project" (a memory with the same name and text is not added
 * twice; another memory with the same name gets "-2"); the maps are dropped (they are rebuilt in `.agents/cache`).
 * `.agents/projects` (only that folder) is removed once every note is a memory, so running it again changes nothing.
 */
export async function migrateCi198Projects(fs: IProjectFs, workspace: string, store: MemoryFolderStore): Promise<ICi198Migration> {
	const projectsDir = join(workspace, ...CI198_PROJECTS_SUBPATH);
	if (!(await fs.exists(projectsDir))) {
		return { added: [], already: 0, removed: false };
	}
	const added: string[] = [];
	let already = 0;
	let kept: string | undefined;
	for (const e of await fs.list(projectsDir)) {
		if (e.kind !== 'dir') {
			continue;
		}
		const dir = join(projectsDir, e.name);
		const notes = parseProjectNotes((await fs.readText(join(dir, 'notes', 'notes.md'))) ?? '');
		let folders: string[] = [];
		try {
			const record = JSON.parse((await fs.readText(join(dir, 'project.json'))) ?? '{}') as { copies?: { folder?: unknown }[] };
			folders = (record.copies ?? []).map(c => c?.folder).filter((f): f is string => typeof f === 'string' && !!f);
		} catch {
			folders = [];
		}
		for (const n of notes) {
			const body = projectNoteMemoryBody(folders.length ? folders : [e.name], n.text);
			const base = projectNoteMemoryName(e.name, n.title);
			let name = base;
			let same = false;
			for (let k = 2; ; k++) {
				const existing = await store.read(name);
				if (!existing) {
					break;
				}
				if (existing.body.trim() === body.trim()) {
					same = true;
					break;
				}
				name = normalizeMemoryName(`${base.slice(0, 56)}-${k}`);
			}
			if (same) {
				already++;
				continue;
			}
			const r = await store.write({ action: 'add', name, description: n.title, type: 'project', body, source: `Moved from the project notes of "${e.name}" (.agents/projects, CI-198)`, trustedParts: folders });
			if (r.ok) {
				added.push(name);
			} else {
				kept = `the note "${n.title}" of ${e.name} could not be saved as a memory: ${r.error}`;
			}
		}
	}
	if (kept) {
		// the maps are caches either way
		for (const e of await fs.list(projectsDir)) {
			if (e.kind === 'dir') {
				await fs.remove(join(projectsDir, e.name, 'maps'));
			}
		}
		return { added, already, kept, removed: false };
	}
	await fs.remove(projectsDir);
	return { added, already, removed: true };
}

/** What the settings show for a folder's map (browser/projectMapService.ts gives it). */
export interface IProjectMapStatus {
	/** ready: a map exists; none: not built yet; unavailable: maps cannot be built here (not the desktop app, or turned off). */
	readonly state: 'ready' | 'none' | 'unavailable';
	readonly files: number;
	readonly outlined: number;
	readonly builtAt: number;
	/** Why the map is not there (state unavailable, or a failed build). */
	readonly problem?: string;
	/** AI-39: the computer's folder for temporary files: no map is made of it by itself. */
	readonly temporary?: boolean;
}

/** The project map as the settings of an AI Agent card use it (status line, Rebuild map, Open map, where it is kept). */
export interface IProjectMapFormHost {
	status(folder: string, build?: boolean): Promise<IProjectMapStatus>;
	rebuild(folder: string): Promise<IProjectMapStatus>;
	/** Opens the readable map; returns a plain sentence when it cannot. */
	openMap(folder: string): Promise<string | undefined>;
	/** CI-199: where the map file is kept and where learned facts go (the plain sentence of the settings). */
	place(folder: string): Promise<IProjectMapPlaceInfo>;
	/** CI-199: shows the map file in Finder / Explorer; returns a plain sentence when it cannot. */
	revealPlace(folder: string): Promise<string | undefined>;
}

/** CI-199: where a folder's map is kept and where what the AI learns goes, as the settings show it. */
export interface IProjectMapPlaceInfo {
	/** UI-181: the index file: `<folder>/.anyagent/index/code_index.json` (or in AnyAgent's own data folder). */
	readonly mapFile?: string;
	/** UI-181: true when the index is inside the folder itself. */
	readonly inFolder?: boolean;
	/** UI-181: the folder named in "Saved in ...": `<folder>/.anyagent`, or the data folder that holds the index. */
	readonly savedIn?: string;
	/** `<workspace>/.agents/memory` (where learned facts go; undefined: no workspace) */
	readonly memoryFolder?: string;
	/** Why there is no index file (not the desktop app, turned off). */
	readonly problem?: string;
}

/** UI-181: the line under a folder's index in "Details": where it is saved ('' when it is not on disk). */
export function projectPlaceLine(p: IProjectMapPlaceInfo): string {
	return p.mapFile ? `Saved in ${p.savedIn ?? p.mapFile}` : '';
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

/**
 * UI-181 (ANYAG-0896): the one plain sentence inside the collapsed "Details" of "Folders the agent may use" (the map is
 * explained there, not shown on each folder row).
 */
export const PROJECT_MAP_EXPLAINED = 'The AI keeps an index of the files in each folder and what is in them, so it finds things faster. It is made and kept up to date by itself when the agent runs.';

/**
 * UI-181: the status line inside "Details": the map's numbers, or that it is made the first time the agent runs (the
 * panel never builds a map just to show this line; a run builds it, or Rebuild map).
 */
export function projectMapPanelLine(s: IProjectMapStatus, now: number): string {
	if (s.state === 'ready') {
		return projectMapStatusLine(s, now);
	}
	if (s.temporary) {
		return 'Index: none, because this is the computer\'s folder for temporary files. The agent can still use the files in it.';
	}
	return s.state === 'unavailable' ? 'Index: not available here' : 'Index: not made yet. It is made the first time the agent runs.';
}

/** The line of the card settings, e.g. "Index: 17,604 files, 9,812 with outlines, updated 2 min ago" (UI-181: "Index", not "Project map"). */
export function projectMapStatusLine(s: { readonly files: number; readonly outlined: number; readonly builtAt: number } | undefined, now: number): string {
	return s ? `Index: ${s.files.toLocaleString('en-US')} ${s.files === 1 ? 'file' : 'files'}, ${s.outlined.toLocaleString('en-US')} with outlines, updated ${agoWords(s.builtAt, now)}` : 'Index: not made yet';
}
