/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../instantiation/common/instantiation.js';
import { IProjectMapStats, ISubtreeRequest, ISubtreeResult, ISymbolHit } from './projectMapIndex.js';
import { ILegacyMigration, IProjectPlace } from './workspaceProjects.js';

/*
 * CI-192 (ANYAG-0848): builds and keeps the project maps (projectMapIndex.ts). It runs in the shared process, where
 * Node's file system is at hand, so a folder of many thousand files is mapped without holding up a window. A map is
 * kept in memory and, when `cacheDir` is given, on disk: index.json (the map), meta.json (its numbers) and map.md (the
 * readable summary). Every call first brings the map up to date when it is older than `maxAgeMs`.
 * CI-198 (ANYAG-0861): the cacheDir is `<workspace>/.agents/projects/<project>/maps/<copy>/` (workspaceProjects.ts):
 * `place` finds it (and the project notes) for a folder in a workspace; `migrateLegacy` moves the notes of the old
 * account-level `project_maps` folders into the workspaces.
 */

export const IProjectMapNodeService = createDecorator<IProjectMapNodeService>('anyagentProjectMapNodeService');

/** The name of the channel the windows reach the service by. */
export const PROJECT_MAP_CHANNEL = 'anyagentProjectMap';

export const PROJECT_MAP_INDEX_FILE = 'index.json';
export const PROJECT_MAP_META_FILE = 'meta.json';
export const PROJECT_MAP_SUMMARY_FILE = 'map.md';

/** A map older than this is brought up to date before it is used. */
export const PROJECT_MAP_MAX_AGE_MS = 20000;

export interface IProjectMapRequest {
	/** The folder to map (native path). */
	readonly folder: string;
	/** Where the map is kept on disk (CI-198: maps/<copy>/ of the project in the workspace); undefined: only in memory. */
	readonly cacheDir?: string;
	/** Regular expression sources (case-insensitive): a file name / a folder name that likely holds secrets (never read). */
	readonly secretFile: string;
	readonly secretFolder: string;
}

export interface ISymbolSearchResult {
	readonly hits: readonly (ISymbolHit & { readonly text?: string })[];
	readonly total: number;
	/** Lines elsewhere that use the name ("path:line: text"), when asked for. */
	readonly references?: readonly string[];
}

export interface IProjectMapNodeService {
	readonly _serviceBrand: undefined;
	/** Brings the map up to date (`force`: reads every file again) and returns its numbers. */
	refresh(request: IProjectMapRequest, options?: { readonly force?: boolean; readonly maxAgeMs?: number }): Promise<IProjectMapStats>;
	/** The numbers of the map that exists (memory or disk), without building one. */
	stats(request: IProjectMapRequest): Promise<IProjectMapStats | undefined>;
	/** The project overview for a system prompt (at most `budgetChars`). */
	overview(request: IProjectMapRequest, budgetChars: number): Promise<{ readonly text: string; readonly stats: IProjectMapStats }>;
	subtree(request: IProjectMapRequest, query: ISubtreeRequest): Promise<ISubtreeResult>;
	findSymbol(request: IProjectMapRequest, query: { readonly name: string; readonly kind?: string; readonly references?: boolean }): Promise<ISymbolSearchResult>;
	/** Writes the readable summary (map.md) and returns its path (undefined without a cacheDir). */
	writeSummary(request: IProjectMapRequest): Promise<string | undefined>;
	/** CI-198: where the map and the notes of `folder` are kept in `workspace` (made when missing; see workspaceProjects.ts). */
	place(request: IProjectPlaceRequest): Promise<IProjectPlace>;
	/** CI-198: moves the notes of the old account-level project_maps folder into the workspaces and removes it. */
	migrateLegacy(request: ILegacyMigrationRequest): Promise<ILegacyMigration>;
}

export interface IProjectPlaceRequest {
	/** The copy of the code (native path, real path). */
	readonly folder: string;
	/** The AnyAgent workspace folder that keeps the project's data. */
	readonly workspace: string;
	/** The old account-level project_maps folder: notes kept there for this project are moved in now. */
	readonly legacyDir?: string;
}

export interface ILegacyMigrationRequest {
	/** The old account-level project_maps folder. */
	readonly legacyDir: string;
	/** The account's workspace folders: an old folder inside one of them goes to it. */
	readonly workspaces: readonly string[];
}
