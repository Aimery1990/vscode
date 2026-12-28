/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../instantiation/common/instantiation.js';
import { IProjectMapStats, ISubtreeRequest, ISubtreeResult, ISymbolHit } from './projectMapIndex.js';
import { ICodeMapPlace } from './workspaceCodeMaps.js';
import { IFolderIndexPlace } from './folderIndexPlace.js';
import { IReferenceAnswer, IReferenceQuery } from './projectReferences.js';

/*
 * CI-192 (ANYAG-0848): builds and keeps the project maps (projectMapIndex.ts). It runs in the shared process, where
 * Node's file system is at hand, so a folder of many thousand files is mapped without holding up a window. A map is
 * kept in memory and, when `mapFile` is given, on disk. Every call first brings the map up to date when it is older
 * than `maxAgeMs`.
 * CI-199 (ANYAG-0865): one file per code folder, `<workspace>/.agents/cache/code_map_<name>.json` (workspaceCodeMaps.ts),
 * holding the map, its numbers and the readable summary; `place` finds (or reserves) it for a folder in a workspace.
 */

export const IProjectMapNodeService = createDecorator<IProjectMapNodeService>('anyagentProjectMapNodeService');

/** The name of the channel the windows reach the service by. */
export const PROJECT_MAP_CHANNEL = 'anyagentProjectMap';

/** A map older than this is brought up to date before it is used. */
export const PROJECT_MAP_MAX_AGE_MS = 20000;

export interface IProjectMapRequest {
	/** The folder to map (native path). */
	readonly folder: string;
	/** CI-199: the map file (`<workspace>/.agents/cache/code_map_<name>.json`); undefined: only in memory. */
	readonly mapFile?: string;
	/** UI-181: an older map of the folder (e.g. CI-199's `<workspace>/.agents/cache/code_map_<name>.json`) that seeds the index once when `mapFile` has none yet. */
	readonly seedFile?: string;
	/** Regular expression sources (case-insensitive): a file name / a folder name that likely holds secrets (never read). */
	readonly secretFile: string;
	readonly secretFolder: string;
	/**
	 * CI-216: paths inside the folder ('/'-separated, relative) left out of every answer (the user's protected locations):
	 * the map is the same for everyone, the answers skip these without a word.
	 */
	readonly hidden?: readonly string[];
	/**
	 * CI-234: every protected location the user added inside the folder ('/'-separated, relative), allowed or not:
	 * the map is built without them, so the index file (`<folder>/.anyagent/index`) holds nothing protected.
	 */
	readonly leaveOut?: readonly string[];
	/** CI-216: compare `hidden` (and `leaveOut`) without case (macOS, Windows). */
	readonly hiddenIgnoreCase?: boolean;
	/**
	 * CI-250: which protection list `leaveOut` was made from (`sig`: the ids of its entries, never a path) and when it was
	 * read. A map built from an older list than the newest one known for the folder is neither kept nor saved.
	 */
	readonly protection?: IMapProtection;
	/** CI-217: leave the files that likely hold secrets (.env, keys ...: protected locations) out of every answer too. */
	readonly hideSecret?: boolean;
	/** AI-39: IFolderIndexPlace.temporary: a reference is looked up at its own place only, no map is built for it. */
	readonly temporary?: boolean;
}

/** CI-250: names a state of the protection list without telling what it holds. */
export interface IMapProtection {
	readonly sig: string;
	readonly at: number;
}

/** CI-250: a map file on disk and the folders its entries are relative to (the one it names, and the one it lies in). */
export interface IFoundMapFile {
	readonly file: string;
	readonly folders: readonly string[];
	/** True: checked against this protection list already and not changed since. */
	readonly clean: boolean;
}

export interface IFindMapsRequest {
	/** Folders searched for maps (in them and in their sub-folders). */
	readonly roots: readonly string[];
	/** Only the folders themselves, not their sub-folders (quick). */
	readonly shallow?: boolean;
	/** Also the maps in AnyAgent's own data folder (folders that cannot be written to). */
	readonly ownData?: boolean;
	readonly protection: IMapProtection;
}

export interface IFindMapsResult {
	readonly files: readonly IFoundMapFile[];
	/** Roots too large to search completely: a map in them may not be in `files`. */
	readonly incomplete: boolean;
}

export interface ICleanMapRequest {
	readonly file: string;
	readonly folders: readonly string[];
	/** Protected locations inside `folders` ('/'-separated, relative). */
	readonly leaveOut: readonly string[];
	readonly hiddenIgnoreCase?: boolean;
	readonly secretFile: string;
	readonly secretFolder: string;
	/** The mapped folder itself is protected: the map file is deleted (it is a cache). */
	readonly remove?: boolean;
	readonly protection: IMapProtection;
}

export interface ISymbolSearchResult {
	readonly hits: readonly (ISymbolHit & { readonly text?: string })[];
	readonly total: number;
	/** Lines elsewhere that use the name ("path:line: text"), when asked for. */
	readonly references?: readonly string[];
}

/** AI-39: an answer somebody waits for. */
export interface IMapAge {
	/** The map could not be brought up to date in time: the answer says how the folder was then. */
	readonly asOf?: number;
	/** The folder has more files than the map holds. */
	readonly part?: true;
}

export interface IProjectOverviewAnswer extends IMapAge {
	/** '' when the first map of the folder was not ready in time. */
	readonly text: string;
	readonly stats?: IProjectMapStats;
}

export interface IProjectMapNodeService {
	readonly _serviceBrand: undefined;
	/** Brings the map up to date (`force`: reads every file again) and returns its numbers. */
	refresh(request: IProjectMapRequest, options?: { readonly force?: boolean; readonly maxAgeMs?: number }): Promise<IProjectMapStats>;
	/** The numbers of the map that exists (memory or disk), without building one. */
	stats(request: IProjectMapRequest): Promise<IProjectMapStats | undefined>;
	/**
	 * The project overview for a system prompt (at most `budgetChars`). AI-39: with `waitMs` it comes after that time at the
	 * latest: from the map that is there, or empty. The map is brought up to date beside it.
	 */
	overview(request: IProjectMapRequest, budgetChars: number, waitMs?: number): Promise<IProjectOverviewAnswer>;
	/** AI-39: with `waitMs` as `overview`; undefined: the first map of the folder was not ready in time. */
	subtree(request: IProjectMapRequest, query: ISubtreeRequest, waitMs?: number): Promise<(ISubtreeResult & IMapAge) | undefined>;
	findSymbol(request: IProjectMapRequest, query: { readonly name: string; readonly kind?: string; readonly references?: boolean }, waitMs?: number): Promise<(ISymbolSearchResult & IMapAge) | undefined>;
	/** CI-199: the readable summary of the map (Markdown; the "Open map" button shows it). */
	summary(request: IProjectMapRequest): Promise<string>;
	/** CI-199: the map file of `folder` in `workspace` (reserved when missing; see workspaceCodeMaps.ts). */
	place(request: IProjectPlaceRequest): Promise<ICodeMapPlace>;
	/**
	 * UI-181 (ANYAG-0896): the index file of `folder`: `<folder>/.anyagent/index/code_index.json` (made, and kept out of
	 * Git through `.git/info/exclude`), or in AnyAgent's own data folder when the folder cannot be written to.
	 */
	folderPlace(request: { readonly folder: string }): Promise<IFolderIndexPlace>;
	/**
	 * CI-201: whether the paths and names an AI wrote exist in the folder (map + a bounded text search; no model). AI-39:
	 * with `waitMs` a map that is not up to date by then is not waited for (IReferenceAnswer.knows).
	 */
	checkReferences(request: IProjectMapRequest, query: IReferenceQuery, waitMs?: number): Promise<IReferenceAnswer>;
	/** CI-250: the map files in some folders, and which of them still have to be checked against the protection list. */
	findMaps(request: IFindMapsRequest): Promise<IFindMapsResult>;
	/** CI-250: takes the protected entries out of one map file (no rebuild). False: it could not be done. */
	cleanMap(request: ICleanMapRequest): Promise<boolean>;
}

export interface IProjectPlaceRequest {
	/** The copy of the code (native path, real path). */
	readonly folder: string;
	/** The AnyAgent workspace folder that keeps the map. */
	readonly workspace: string;
}
