/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { basename, dirname, join } from '../../../base/common/path.js';

/*
 * CI-199 (ANYAG-0865): where the code maps of a workspace are kept. Two things only, both in the workspace's own
 * `.agents` folder (the other files there are never touched):
 *
 *   <workspace>/.agents/memory/                        what the AI learned about the code: normal workspace memories
 *                                                      (type "project"; agentMemory.ts), shared by every copy of the code
 *   <workspace>/.agents/cache/code_map_<name>.json     ONE file per code folder the AI may use: the map (index), its
 *                                                      numbers and the readable summary. A cache: safe to delete.
 *
 * <name> is the code folder's own name ("shop"). When two different folders have the same name, the second gets the
 * name of its parent folder: "code_map_shop_from_copies.json" (then "_2", "_3"; never a hash). The file starts with
 * the folder it belongs to, so a name is found again by reading the first bytes of the file.
 * Cleaning: a map whose folder no longer exists, or that was not used for CODE_MAP_UNUSED_DAYS days (the file's
 * modified time; every use touches it), is removed the next time a map of that workspace is used.
 * When the workspace folder is a Git repository, `.agents/cache/.gitignore` (one line "*") keeps the cache out of Git.
 * Pure logic over a small file interface (IProjectFs): the shared process (Node files) and the tests run the same code.
 */

/** `.agents/cache` of a workspace. */
export const WORKSPACE_CACHE_SUBPATH = ['.agents', 'cache'] as const;
/** CI-198's folder (`.agents/projects`), moved into memory by CI-199 and removed. */
export const CI198_PROJECTS_SUBPATH = ['.agents', 'projects'] as const;
export const CODE_MAP_PREFIX = 'code_map_';
export const CODE_MAP_SUFFIX = '.json';
/** A map not used for this many days is removed (built again when it is needed). */
export const CODE_MAP_UNUSED_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export const CODE_MAP_ABOUT = 'AnyAgent: the map of one code folder (its files and their outlines) that the AI is given. A cache: safe to delete, AnyAgent builds it again.';

export interface IProjectFs {
	/** The text of a file; undefined when it is missing or a folder. */
	readText(path: string): Promise<string | undefined>;
	/** The first `bytes` bytes of a file as text; undefined when it is missing. */
	readHead(path: string, bytes: number): Promise<string | undefined>;
	/** Writes a file, making its folders. */
	writeText(path: string, text: string): Promise<void>;
	/** The entries of a folder ([] when it is missing). */
	list(dir: string): Promise<readonly { readonly name: string; readonly kind: 'file' | 'dir' | 'other' }[]>;
	exists(path: string): Promise<boolean>;
	/** Removes a file or a folder with everything in it (nothing when it is missing). */
	remove(path: string): Promise<void>;
	/** The modified time of a file (ms), undefined when it is missing. */
	mtime(path: string): Promise<number | undefined>;
	/** Sets the modified time of a file to now. */
	touch(path: string): Promise<void>;
}

/** Where the map of one code folder is kept. */
export interface ICodeMapPlace {
	readonly workspace: string;
	/** `<workspace>/.agents/cache` */
	readonly cacheDir: string;
	/** `<workspace>/.agents/cache/code_map_<name>.json` */
	readonly mapFile: string;
	/** `<name>` of the file. */
	readonly name: string;
	/** Map files removed now (folder gone, or not used for a long time). */
	readonly removed: readonly string[];
}

/** A file / folder name a person can read: the name itself, without characters file systems refuse. */
export function readableName(name: string): string {
	const clean = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 60).trim();
	return clean || 'folder';
}

/** `code_map_<name>.json`, `code_map_<name>_from_<parent>.json`, `code_map_<name>_from_<parent>_<n>.json`. */
export function codeMapFileName(name: string, parent?: string, n?: number): string {
	const from = parent ? `_from_${parent}` : '';
	return `${CODE_MAP_PREFIX}${name}${from}${n && n > 1 ? `_${n}` : ''}${CODE_MAP_SUFFIX}`;
}

/** The start of a map file: the folder it belongs to comes first, so the first bytes name it. */
export function codeMapFileStart(folder: string): string {
	return `{"about":${JSON.stringify(CODE_MAP_ABOUT)},"folder":${JSON.stringify(folder)}`;
}

/** The folder a map file belongs to, from the first bytes of the file. */
export function folderOfCodeMap(head: string | undefined): string | undefined {
	const m = /"folder"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(head ?? '');
	if (!m) {
		return undefined;
	}
	try {
		const v = JSON.parse(m[1]);
		return typeof v === 'string' && v ? v : undefined;
	} catch {
		return undefined;
	}
}

function clean(path: string): string {
	return path.replace(/[/\\]+$/, '') || path;
}

/**
 * The map file of `folder` in `workspace` (made as a small placeholder when there is none yet, so its name is taken):
 * the existing file of that folder, else the first free readable name. Removes the maps of folders that are gone or
 * that were not used for {@link CODE_MAP_UNUSED_DAYS} days, and touches this folder's map (it is in use).
 */
export async function placeCodeMap(fs: IProjectFs, workspace: string, folder: string, now: Date): Promise<ICodeMapPlace> {
	const ws = clean(workspace);
	const me = clean(folder);
	const cacheDir = join(ws, ...WORKSPACE_CACHE_SUBPATH);
	// a workspace that is a Git repository: the cache stays out of Git (the least invasive way: a .gitignore of its own)
	if (await fs.exists(join(ws, '.git')) && (await fs.readText(join(cacheDir, '.gitignore'))) === undefined) {
		await fs.writeText(join(cacheDir, '.gitignore'), '*\n');
	}
	const owners = new Map<string, string | undefined>();
	const removed: string[] = [];
	for (const e of await fs.list(cacheDir)) {
		if (e.kind !== 'file' || !e.name.startsWith(CODE_MAP_PREFIX) || !e.name.endsWith(CODE_MAP_SUFFIX)) {
			continue;
		}
		const file = join(cacheDir, e.name);
		const owner = folderOfCodeMap(await fs.readHead(file, 4096));
		if (owner && clean(owner) !== me) {
			const gone = !(await fs.exists(owner));
			const used = await fs.mtime(file);
			if (gone || (used !== undefined && now.getTime() - used > CODE_MAP_UNUSED_DAYS * DAY_MS)) {
				await fs.remove(file);
				removed.push(file);
				continue;
			}
		}
		owners.set(e.name, owner);
	}
	let name = [...owners].find(([, owner]) => owner && clean(owner) === me)?.[0];
	if (!name) {
		const base = readableName(basename(me));
		const parent = readableName(basename(dirname(me)));
		const free = (n: string) => !owners.has(n);
		name = free(codeMapFileName(base)) ? codeMapFileName(base) : undefined;
		for (let k = 1; !name; k++) {
			const candidate = codeMapFileName(base, parent, k);
			if (free(candidate)) {
				name = candidate;
			}
		}
		await fs.writeText(join(cacheDir, name), `${codeMapFileStart(me)}}\n`);
	} else {
		await fs.touch(join(cacheDir, name));
	}
	return { workspace: ws, cacheDir, mapFile: join(cacheDir, name), name: name.slice(CODE_MAP_PREFIX.length, -CODE_MAP_SUFFIX.length), removed };
}

/** CI-245: a path is a CI-199 map file: `<workspace>/.agents/cache/code_map_<name>.json` (and nothing else). */
export function isWorkspaceCodeMapFile(path: string): boolean {
	const name = basename(path);
	const cache = dirname(path);
	return name.startsWith(CODE_MAP_PREFIX) && name.endsWith(CODE_MAP_SUFFIX) && name.length > CODE_MAP_PREFIX.length + CODE_MAP_SUFFIX.length
		&& basename(cache) === WORKSPACE_CACHE_SUBPATH[1] && basename(dirname(cache)) === WORKSPACE_CACHE_SUBPATH[0];
}

/**
 * UI-181 (ANYAG-0896): the CI-199 map file of `folder` in `workspace` when there is one (nothing is made or removed):
 * it seeds the folder's own index once (folderIndexPlace.ts). CI-245: the shared process removes it as soon as the
 * folder index is saved, so it is read at most once.
 */
export async function findCodeMap(fs: IProjectFs, workspace: string, folder: string): Promise<string | undefined> {
	const cacheDir = join(clean(workspace), ...WORKSPACE_CACHE_SUBPATH);
	const me = clean(folder);
	for (const e of await fs.list(cacheDir)) {
		if (e.kind !== 'file' || !e.name.startsWith(CODE_MAP_PREFIX) || !e.name.endsWith(CODE_MAP_SUFFIX)) {
			continue;
		}
		const file = join(cacheDir, e.name);
		const head = await fs.readHead(file, 4096);
		const owner = folderOfCodeMap(head);
		if (owner && clean(owner) === me) {
			// CI-245: a placeholder (only the start and "}", no map in it) is given too: it seeds nothing, but it is
			// removed with the older maps once the folder index is saved
			return file;
		}
	}
	return undefined;
}
