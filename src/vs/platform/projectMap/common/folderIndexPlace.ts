/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { basename, isAbsolute, join, relative } from '../../../base/common/path.js';
import { FOLDER_INDEX_DIR } from './projectIgnore.js';
import { IProjectFs, readableName } from './workspaceCodeMaps.js';

/*
 * UI-181 (ANYAG-0896): where the index (the "project map") of a code folder is kept: INSIDE the folder itself, in one
 * hidden place, so every workspace, card and Agent Central chat that uses the folder shares one index and nobody builds
 * it twice:
 *
 *   <folder>/.anyagent/index/code_index.json     the index, its numbers (written to a temp file, then renamed)
 *
 * When the folder is (inside) a Git repository, `/<path>/.anyagent/index/` is added to the repository's own
 * `.git/info/exclude` (local to this computer, never a .gitignore, never committed), so it never shows in `git status`.
 * The index builder never indexes `.anyagent` (projectIgnore.ts FOLDER_INDEX_DIR).
 * When the folder cannot be written to, the index is kept in AnyAgent's own data folder instead, one file per folder
 * path: `~/.anyagent/folder_indexes/<name>_<hash of the path>.json`.
 * What the AI learns about the code (project notes) stays a Workspace memory (CI-199); only the index lives here.
 */

/** `<folder>/.anyagent/index` */
export const FOLDER_INDEX_SUBPATH = [FOLDER_INDEX_DIR, 'index'] as const;
export const FOLDER_INDEX_FILE = 'code_index.json';
/** The folder of AnyAgent's own data that keeps the indexes of folders that cannot be written to. */
export const FALLBACK_INDEX_FOLDER = 'folder_indexes';

/** Where the index of one folder is kept. */
export interface IFolderIndexPlace {
	/** The index file; undefined: none is kept (`temporary`). */
	readonly mapFile?: string;
	/** True: inside the folder (`<folder>/.anyagent/index`); false: in AnyAgent's own data folder. */
	readonly inFolder: boolean;
	/** The Git exclude file the index folder was added to (undefined: not a Git repository, or already there). */
	readonly gitExcluded?: string;
	/**
	 * AI-39: the folder is the computer's own place for temporary files (/tmp ...), where every program leaves its files: no
	 * index is made of it by itself. A folder inside it is a folder like any other: a project can lie there.
	 */
	readonly temporary?: true;
}

/** `<folder>/.anyagent/index/code_index.json` */
export function folderIndexFile(folder: string): string {
	return join(folder, ...FOLDER_INDEX_SUBPATH, FOLDER_INDEX_FILE);
}

/** `<dataDir>/folder_indexes/<name>_<hash>.json` (the hash names the full folder path). */
export function fallbackIndexFile(dataDir: string, folder: string, pathHash: string): string {
	return join(dataDir, FALLBACK_INDEX_FOLDER, `${readableName(basename(folder))}_${pathHash.slice(0, 12)}.json`);
}

/** The line of `.git/info/exclude` for the index folder of `folder` in the repository at `repoRoot`. */
export function gitExcludeLine(repoRoot: string, folder: string): string {
	const rel = relative(repoRoot, folder).split(/[\\/]+/).filter(Boolean).join('/');
	return `/${rel ? `${rel}/` : ''}${FOLDER_INDEX_SUBPATH.join('/')}/`;
}

/** The Git repository `folder` is in: its root and the folder that holds `info/exclude` (the common git folder). */
export async function gitRepoOf(fs: IProjectFs, folder: string): Promise<{ readonly root: string; readonly gitDir: string } | undefined> {
	let dir = folder;
	for (let i = 0; i < 64; i++) {
		const dotGit = join(dir, '.git');
		if (await fs.exists(dotGit)) {
			const asFile = await fs.readText(dotGit);
			if (asFile === undefined) {
				return { root: dir, gitDir: dotGit };
			}
			// a worktree or submodule: ".git" is a file naming the real git folder; info/exclude is in its common folder
			const m = /^gitdir:\s*(.+)$/m.exec(asFile);
			if (!m) {
				return undefined;
			}
			const named = m[1].trim();
			const gitDir = isAbsolute(named) ? named : join(dir, named);
			const common = ((await fs.readText(join(gitDir, 'commondir'))) ?? '').trim();
			return { root: dir, gitDir: common ? (isAbsolute(common) ? common : join(gitDir, common)) : gitDir };
		}
		const parent = join(dir, '..');
		if (parent === dir) {
			return undefined;
		}
		dir = parent;
	}
	return undefined;
}

/**
 * Adds the index folder of `folder` to its Git repository's `info/exclude` (when it is in one and the line is not there
 * yet). Returns the exclude file when a line was added.
 */
export async function excludeIndexFromGit(fs: IProjectFs, folder: string): Promise<string | undefined> {
	const repo = await gitRepoOf(fs, folder);
	if (!repo) {
		return undefined;
	}
	const file = join(repo.gitDir, 'info', 'exclude');
	const line = gitExcludeLine(repo.root, folder);
	const text = (await fs.readText(file)) ?? '';
	if (text.split(/\r?\n/).some(l => l.trim() === line)) {
		return undefined;
	}
	await fs.writeText(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}# AnyAgent: the index of a folder (kept on this computer only)\n${line}\n`);
	return file;
}
