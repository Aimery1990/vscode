/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { basename, dirname, isAbsolute, join, normalize, relative, sep } from '../../../base/common/path.js';
import { formatProjectNotes, mergeProjectNotes, parseProjectNotes, PROJECT_NOTES_FILE } from './projectNotes.js';

/*
 * CI-198 (ANYAG-0861): what the AI keeps about the code projects of a workspace lives INSIDE that workspace, next to its
 * memory, with names a person can read:
 *
 *   <workspace>/.agents/memory/                         workspace memory (agentMemory.ts)
 *   <workspace>/.agents/projects/<project name>/
 *       project.json                                    which project this is (its Git repository) and its copies
 *       notes/notes.md                                  project notes, shared by every copy of the project
 *       maps/<copy folder name>/                        the map of one copy (map.md, index.json, meta.json): a cache
 *
 * A project is a Git repository (a folder inside a repository: that part of it), so the git worktrees of one repository,
 * and clones / copies with the same remote, are one project with one set of notes; a folder outside Git is its own
 * project. No hashes or codes in any name: on a real name clash the parent folder's name is added ("app-shop").
 * Removing the workspace folder removes all of it. Pure logic over a small file interface (IProjectFs), so the shared
 * process (Node files) and the tests (files in memory) run the same code.
 */

/** `.agents/projects` of a workspace. */
export const WORKSPACE_PROJECTS_SUBPATH = ['.agents', 'projects'] as const;
export const PROJECT_RECORD_FILE = 'project.json';
export const PROJECT_NOTES_FOLDER = 'notes';
export const PROJECT_MAPS_FOLDER = 'maps';
/** Before CI-198: `<AnyAgent folder>/accounts/<account>/project_maps/<folder>-<hash>/` (map + notes.md). */
export const LEGACY_PROJECT_MAPS_FOLDER = 'project_maps';

export interface IProjectFs {
	/** The text of a file; undefined when it is missing or a folder. */
	readText(path: string): Promise<string | undefined>;
	/** Writes a file, making its folders. */
	writeText(path: string, text: string): Promise<void>;
	/** The entries of a folder ([] when it is missing). */
	list(dir: string): Promise<readonly { readonly name: string; readonly kind: 'file' | 'dir' | 'other' }[]>;
	exists(path: string): Promise<boolean>;
	/** Removes a file or a folder with everything in it (nothing when it is missing). */
	remove(path: string): Promise<void>;
}

export interface IProjectIdentity {
	readonly kind: 'git' | 'folder';
	/** Two folders whose keys share one are the same project. */
	readonly keys: readonly string[];
	/** The readable name: the repository's name (a folder inside a repository, or outside Git: the folder's name). */
	readonly name: string;
	/** The top folder of the git checkout the folder is in. */
	readonly checkout?: string;
}

export interface IProjectCopy {
	/** The name of its map folder (maps/<label>/): the copy's folder name. */
	readonly label: string;
	readonly folder: string;
	/** ISO time the AI last used this copy. */
	readonly lastUsed: string;
}

interface IProjectRecord {
	readonly about: string;
	readonly name: string;
	readonly kind: 'git' | 'folder';
	readonly keys: readonly string[];
	readonly copies: readonly IProjectCopy[];
}

/** Where the data of one copy of a project is kept. */
export interface IProjectPlace {
	readonly workspace: string;
	/** `<workspace>/.agents/projects` */
	readonly projectsDir: string;
	/** `<workspace>/.agents/projects/<name>` */
	readonly projectDir: string;
	readonly name: string;
	readonly kind: 'git' | 'folder';
	readonly copyLabel: string;
	/** `<projectDir>/maps/<copyLabel>` */
	readonly mapDir: string;
	/** `<projectDir>/notes/notes.md` */
	readonly notesFile: string;
	readonly copies: readonly IProjectCopy[];
	/** Copies dropped now because their folder no longer exists (their maps were removed). */
	readonly removedCopies: readonly string[];
}

const RECORD_ABOUT = 'AnyAgent keeps what the AI learns about this code project here. notes/ is shared by every copy of the project (git worktrees, sandbox copies); maps/ holds one map per copy, a cache that AnyAgent builds again when it is deleted.';

const PROJECTS_README = `# Code projects (kept by AnyAgent)

What the AI learns about each code project it worked on in this workspace. One folder per project:

1. notes/notes.md: the project notes the AI saved (how the project is built and tested, where things are). Shared by every copy of the project (git worktrees, sandbox copies). You can edit it.
2. maps/<copy folder name>/: the project map of one copy of the code (map.md is the readable summary). A cache: safe to delete, AnyAgent builds it again.
3. project.json: which project this is (its Git repository) and the folders (copies) used, with when each was last used.

Removing the workspace folder removes all of this.
`;

const PROJECTS_GITIGNORE = '# AnyAgent: the project maps are rebuildable caches (they can be large); the notes are kept.\n*/maps/\n';

/** A file / folder name a person can read: the name itself, without characters file systems refuse. */
export function readableName(name: string): string {
	const clean = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 60).trim();
	return clean || 'project';
}

/** `git@github.com:Owner/Repo.git`, `https://user:pw@github.com/Owner/Repo` -> `github.com/owner/repo` (never a password). */
export function normalizeRemote(url: string): string {
	let u = url.trim();
	const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(u);
	if (scheme) {
		u = u.slice(scheme[0].length);
	}
	u = u.replace(/^[^@/]+@/, '');
	if (!scheme) {
		const scp = /^([^/:]+):(?!\/)(.+)$/.exec(u);
		if (scp) {
			u = `${scp[1]}/${scp[2]}`;
		}
	}
	return u.replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
}

/** The URL of remote "origin" (else the first remote) of a git config file. */
export function remoteOfGitConfig(config: string): string | undefined {
	let section: string | undefined;
	const urls = new Map<string, string>();
	for (const line of config.split(/\r?\n/)) {
		const s = /^\s*\[\s*remote\s+"([^"]+)"\s*\]/.exec(line);
		if (s) {
			section = s[1];
			continue;
		}
		if (/^\s*\[/.test(line)) {
			section = undefined;
			continue;
		}
		const url = /^\s*url\s*=\s*(.+?)\s*$/.exec(line);
		if (section && url && !urls.has(section)) {
			urls.set(section, url[1]);
		}
	}
	const url = urls.get('origin') ?? urls.values().next().value;
	return url ? normalizeRemote(url) : undefined;
}

/** Which project a folder belongs to (read from its .git files only; no git program is run). */
export async function identifyProject(fs: IProjectFs, folder: string): Promise<IProjectIdentity> {
	const clean = normalize(folder).replace(/[/\\]+$/, '') || folder;
	let dir = clean;
	for (let i = 0; i < 64; i++) {
		const dotGit = join(dir, '.git');
		if (await fs.exists(dotGit)) {
			const asFile = await fs.readText(dotGit);
			let gitDir = dotGit;
			if (asFile !== undefined) {
				// a worktree or submodule: ".git" is a file naming the real git folder
				const m = /^gitdir:\s*(.+?)\s*$/m.exec(asFile);
				if (!m) {
					break;
				}
				gitDir = normalize(isAbsolute(m[1]) ? m[1] : join(dir, m[1]));
			}
			const common = ((await fs.readText(join(gitDir, 'commondir'))) ?? '').trim();
			const commonDir = normalize(common ? (isAbsolute(common) ? common : join(gitDir, common)) : gitDir).replace(/[/\\]+$/, '');
			const remote = remoteOfGitConfig((await fs.readText(join(commonDir, 'config'))) ?? '');
			const inRepo = relative(dir, clean).split(sep).filter(Boolean).join('/');
			const base = [...(remote ? [`git-remote:${remote}`] : []), `git-dir:${commonDir}`];
			const repoName = basename(commonDir) === '.git' ? basename(dirname(commonDir)) : basename(commonDir).replace(/\.git$/i, '');
			return {
				kind: 'git',
				keys: inRepo ? base.map(k => `${k}#${inRepo}`) : base,
				name: readableName(inRepo ? basename(clean) : (repoName || basename(dir))),
				checkout: dir
			};
		}
		const parent = dirname(dir);
		if (!parent || parent === dir) {
			break;
		}
		dir = parent;
	}
	return { kind: 'folder', keys: [`folder:${clean}`], name: readableName(basename(clean)) };
}

function parseRecord(text: string | undefined): IProjectRecord | undefined {
	if (!text) {
		return undefined;
	}
	try {
		const r = JSON.parse(text) as Partial<IProjectRecord>;
		if (!r || typeof r !== 'object' || !Array.isArray(r.keys)) {
			return undefined;
		}
		const copies = Array.isArray(r.copies) ? r.copies.filter(c => c && typeof c.folder === 'string' && typeof c.label === 'string') : [];
		return { about: RECORD_ABOUT, name: String(r.name ?? ''), kind: r.kind === 'folder' ? 'folder' : 'git', keys: r.keys.filter(k => typeof k === 'string'), copies };
	} catch {
		return undefined;
	}
}

/** `base`, else `base-<parent folder name>`, else `base-2`, `base-3` ... (never a hash). */
function freeName(base: string, parentName: string | undefined, taken: (name: string) => boolean): string {
	if (!taken(base)) {
		return base;
	}
	const withParent = parentName ? readableName(`${base}-${parentName}`) : undefined;
	if (withParent && !taken(withParent)) {
		return withParent;
	}
	for (let k = 2; ; k++) {
		if (!taken(`${base}-${k}`)) {
			return `${base}-${k}`;
		}
	}
}

/** The `.agents/projects` folder of a workspace, with its README and .gitignore (written once). */
export async function ensureProjectsFolder(fs: IProjectFs, workspace: string): Promise<string> {
	const projectsDir = join(workspace, ...WORKSPACE_PROJECTS_SUBPATH);
	if ((await fs.readText(join(projectsDir, 'README.md'))) === undefined) {
		await fs.writeText(join(projectsDir, 'README.md'), PROJECTS_README);
	}
	if ((await fs.readText(join(projectsDir, '.gitignore'))) === undefined) {
		await fs.writeText(join(projectsDir, '.gitignore'), PROJECTS_GITIGNORE);
	}
	return projectsDir;
}

/**
 * The place of `folder` (one copy of a project) in `workspace`: finds the project by its identity (or makes its
 * folder), records the copy and when it was used, and drops copies whose folder is gone (with their maps) and map
 * folders no copy owns.
 */
export async function placeProject(fs: IProjectFs, workspace: string, folder: string, identity: IProjectIdentity, now: Date): Promise<IProjectPlace> {
	const projectsDir = await ensureProjectsFolder(fs, workspace);
	const dirs = (await fs.list(projectsDir)).filter(e => e.kind === 'dir').map(e => e.name);
	const records = new Map<string, IProjectRecord>();
	for (const d of dirs) {
		const r = parseRecord(await fs.readText(join(projectsDir, d, PROJECT_RECORD_FILE)));
		if (r) {
			records.set(d, r);
		}
	}
	let name: string | undefined;
	for (const [d, r] of records) {
		if (r.keys.some(k => identity.keys.includes(k))) {
			name = d;
			break;
		}
	}
	if (!name) {
		for (const [d, r] of records) {
			if (r.copies.some(c => c.folder === folder)) {
				name = d;
				break;
			}
		}
	}
	const record = name ? records.get(name)! : undefined;
	if (!name) {
		const parentOf = identity.checkout ?? folder;
		name = freeName(identity.name, readableName(basename(dirname(parentOf))), n => dirs.includes(n));
	}
	const projectDir = join(projectsDir, name);
	const mapsDir = join(projectDir, PROJECT_MAPS_FOLDER);
	// the copies: this one (found by its folder, or added with its folder's name) and the others that still exist
	const removedCopies: string[] = [];
	const copies: IProjectCopy[] = [];
	for (const c of record?.copies ?? []) {
		if (c.folder !== folder && !(await fs.exists(c.folder))) {
			removedCopies.push(c.folder);
			await fs.remove(join(mapsDir, c.label));
			continue;
		}
		copies.push(c);
	}
	let mine = copies.find(c => c.folder === folder);
	if (!mine) {
		const label = freeName(readableName(basename(folder)), readableName(basename(dirname(folder))), l => copies.some(c => c.label === l));
		mine = { label, folder, lastUsed: now.toISOString() };
		copies.push(mine);
	}
	const copyLabel = mine.label;
	const updated = copies.map(c => c.folder === folder ? { ...c, lastUsed: now.toISOString() } : c);
	// map folders that belong to no copy (left by hand, or by a copy dropped above)
	for (const e of await fs.list(mapsDir)) {
		if (e.kind === 'dir' && !updated.some(c => c.label === e.name)) {
			await fs.remove(join(mapsDir, e.name));
		}
	}
	const keys = [...new Set([...(record?.keys ?? []), ...identity.keys])];
	const out: IProjectRecord = { about: RECORD_ABOUT, name, kind: record?.kind ?? identity.kind, keys, copies: updated };
	await fs.writeText(join(projectDir, PROJECT_RECORD_FILE), `${JSON.stringify(out, undefined, 2)}\n`);
	return {
		workspace, projectsDir, projectDir, name, kind: out.kind, copyLabel,
		mapDir: join(mapsDir, copyLabel),
		notesFile: join(projectDir, PROJECT_NOTES_FOLDER, PROJECT_NOTES_FILE),
		copies: updated,
		removedCopies
	};
}

export interface ILegacyMigration {
	/** Old folders whose notes were moved into a workspace project. */
	readonly moved: readonly { readonly from: string; readonly folder: string; readonly to: string; readonly notes: number }[];
	/** Old folders removed without notes (maps are caches: built again in the workspace). */
	readonly removed: readonly string[];
	/** Old folders with notes no workspace could be found for: kept until a workspace uses that folder. */
	readonly kept: readonly { readonly dir: string; readonly folder?: string }[];
}

/**
 * CI-198: moves the notes of the old account-level project_maps folders into workspace projects and removes the old
 * folders (their maps are rebuilt). `workspaceOf` names the workspace an old folder's notes belong to (undefined:
 * not known, the notes are kept where they are); `placeOf` gives the project place there. Only touches folders inside
 * `legacyDir`, and removes an old folder only after its notes are in the workspace, so running it again is safe.
 */
export async function migrateLegacyProjectMaps(fs: IProjectFs, legacyDir: string, workspaceOf: (folder: string) => Promise<string | undefined>, placeOf: (folder: string, workspace: string) => Promise<IProjectPlace>): Promise<ILegacyMigration> {
	const moved: { from: string; folder: string; to: string; notes: number }[] = [];
	const removed: string[] = [];
	const kept: { dir: string; folder?: string }[] = [];
	for (const e of await fs.list(legacyDir)) {
		if (e.kind !== 'dir') {
			continue;
		}
		const dir = join(legacyDir, e.name);
		const notesText = await fs.readText(join(dir, PROJECT_NOTES_FILE));
		const notes = notesText ? parseProjectNotes(notesText) : [];
		if (notes.length === 0) {
			await fs.remove(dir);
			removed.push(dir);
			continue;
		}
		let folder: string | undefined;
		try {
			const meta = JSON.parse((await fs.readText(join(dir, 'meta.json'))) ?? '{}') as { folder?: unknown };
			folder = typeof meta.folder === 'string' && meta.folder ? meta.folder : undefined;
		} catch {
			folder = undefined;
		}
		folder ??= /^# Project notes:\s*(.+?)\s*$/m.exec(notesText ?? '')?.[1];
		const workspace = folder ? await workspaceOf(folder) : undefined;
		if (!folder || !workspace) {
			kept.push({ dir, folder });
			continue;
		}
		const place = await placeOf(folder, workspace);
		const before = parseProjectNotes((await fs.readText(place.notesFile)) ?? '');
		const merged = mergeProjectNotes(before, notes);
		if (merged.added > 0) {
			await fs.writeText(place.notesFile, formatProjectNotes(place.name, merged.notes));
		}
		// the old folder goes only when every one of its notes is in the workspace now
		const after = parseProjectNotes((await fs.readText(place.notesFile)) ?? '');
		if (notes.every(n => after.some(a => a.title === n.title && a.text === n.text))) {
			await fs.remove(dir);
			moved.push({ from: dir, folder, to: place.notesFile, notes: merged.added });
		} else {
			kept.push({ dir, folder });
		}
	}
	if ((await fs.exists(legacyDir)) && (await fs.list(legacyDir)).length === 0) {
		await fs.remove(legacyDir);
	}
	return { moved, removed, kept };
}

/** The workspace (of `workspaces`) a folder lies in, or undefined. */
export function workspaceContaining(folder: string, workspaces: readonly string[]): string | undefined {
	const f = folder.replace(/[/\\]+$/, '');
	return workspaces.map(w => w.replace(/[/\\]+$/, '')).filter(w => f === w || f.startsWith(`${w}/`) || f.startsWith(`${w}\\`)).sort((a, b) => b.length - a.length)[0];
}
