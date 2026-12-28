/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { StringSHA1 } from '../../../../base/common/hash.js';
import { IPath, posix, win32 } from '../../../../base/common/path.js';
import { isWindows } from '../../../../base/common/platform.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IProjectMapStats } from '../../../../platform/projectMap/common/projectMapIndex.js';
import { ICleanMapRequest, IMapProtection, IProjectMapNodeService, IProjectMapRequest } from '../../../../platform/projectMap/common/projectMapService.js';
import { findCodeMap, IProjectFs } from '../../../../platform/projectMap/common/workspaceCodeMaps.js';
import { IFolderIndexPlace } from '../../../../platform/projectMap/common/folderIndexPlace.js';
import { IPathRefAnswer, IPathRefQuery, IReferenceAnswer, IReferenceQuery, RefState } from '../../../../platform/projectMap/common/projectReferences.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { ITextModelService } from '../../../../editor/common/services/resolverService.js';
import { IAgentMemoryService, MemoryFolderStore, WORKSPACE_MEMORY_SUBPATH } from '../../centeredChat/common/agentMemory.js';
import { fileServiceMemoryAccess } from '../../centeredChat/browser/agentMemoryService.js';
import { FOLDER_INDEX_DIR } from '../../../../platform/projectMap/common/projectIgnore.js';
import { formatOutline, outlineOf } from '../../../../platform/projectMap/common/projectOutline.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { CENTRAL_CODING_FOLDERS_SETTING } from '../common/agentCentralSettings.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { hasCurrentAnyAgentAccount } from '../../customModules/common/anyagentAccountData.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import { IAgentPermissionsService } from './agentPermissionsService.js';
import { permissionRefusal, refusalResultFor } from '../common/aiAgentAccessRefusal.js';
import { permissionById } from '../common/aiAgentToolGroups.js';
import { ICodingToolContext, IPathRefusal, IResolvedPath, LIST_FILES_TOOL, looksBinary, SEARCH_FILES_TOOL, SECRET_PATH_PATTERNS } from '../common/codingTools.js';
import {
	FILE_OUTLINE_TOOL, FIND_SYMBOL_TOOL, ICi198Migration, IProjectMapFormHost, IProjectMapPlaceInfo, IProjectMapStatus, migrateCi198Projects, OVERVIEW_MAX_FOLDERS, overviewBudgetPerFolder,
	PROJECT_MAP_TOOL, projectMapEnabled, projectMapToolDef, projectNoteWrite, SAVE_PROJECT_NOTE_TOOL
} from '../common/projectMapTools.js';

/*
 * CI-192 (ANYAG-0848): the project map for the AI Agent card and Agent Central (common/projectMapTools.ts): the
 * overview of a run's folders for its system prompt, the four map tools, the project notes, and what the settings show
 * ("Project map: ... files", Rebuild map, Open map, Open notes). The maps are built and kept by the shared process
 * (platform/projectMap); this service says which folder, where its map is kept and which files are secret.
 * CI-198 / CI-199 (ANYAG-0865): the map is kept in the AnyAgent workspace the run belongs to (the ticket's workspace;
 * Agent Central: the workspace it is focused on), one file per code folder: `<workspace>/.agents/cache/code_map_<name>.json`
 * (platform/projectMap/common/workspaceCodeMaps.ts). What the AI learns about the code (anyagent_save_project_note) is a
 * Workspace memory of type "project" in `<workspace>/.agents/memory/`. Without a workspace (or signed out) a map lives
 * only in memory and nothing is saved. CI-198's `.agents/projects/` is moved into memory once (migrateWorkspaces).
 */

export const IProjectMapService = createDecorator<IProjectMapService>('anyagentProjectMapService');

/** CI-199: the scheme of the read-only "Open map" document (the summary is made from the map file when opened). */
export const CODE_MAP_SUMMARY_SCHEME = 'anyagent-code-map';

/** CI-199: the file service as workspaceCodeMaps.ts / the CI-198 migration need it. */
export function fileServiceProjectFs(files: IFileService): IProjectFs {
	return {
		readText: async path => { try { return (await files.readFile(URI.file(path))).value.toString(); } catch { return undefined; } },
		readHead: async (path, bytes) => { try { return (await files.readFile(URI.file(path), { length: bytes })).value.toString(); } catch { return undefined; } },
		writeText: async (path, text) => { await files.writeFile(URI.file(path), VSBuffer.fromString(text)); },
		list: async dir => { try { return ((await files.resolve(URI.file(dir))).children ?? []).map(c => ({ name: c.name, kind: c.isDirectory ? 'dir' as const : c.isFile ? 'file' as const : 'other' as const })); } catch { return []; } },
		exists: path => files.exists(URI.file(path)),
		remove: async path => { if (await files.exists(URI.file(path))) { await files.del(URI.file(path), { recursive: true, useTrash: false }); } },
		mtime: async path => { try { return (await files.resolve(URI.file(path), { resolveMetadata: true })).mtime; } catch { return undefined; } },
		touch: async () => { /* the shared process touches the map files */ }
	};
}

/** How long a found place (project folder of a copy) is used before it is looked up again. */
const PLACE_TTL_MS = 30000;

/** The workspace a run belongs to: the "workspaceFolder" of its context. */
type WorkspaceArg = string | undefined;

/**
 * AI-39 (ANYAG-1182): the start of a run waits this long at most for the overviews of all its folders together. A folder
 * that is not ready by then is told from its older map, or without one; its map is made beside the run.
 */
const OVERVIEW_WAIT_MS = 5000;

/** AI-39: how long the map tools and a reference check wait for a folder's map (without it they say less, never something wrong). */
const MAP_WAIT_MS = 10000;

/** AI-39: how long the files a request names are looked for at the start of a run (IReferenceQuery.before). */
const BEFORE_WAIT_MS = 3000;

/** What the shared process may take on top of that: it can be busy with other folders. */
const GRACE_MS = 3000;

export type PathResolver = (raw: unknown, what: string) => Promise<IResolvedPath | IPathRefusal>;

/** CI-250: whether the map files a tool may read name nothing protected any more. */
export interface IMapsChecked {
	/** Every map file that was found is clean. */
	readonly clean: boolean;
	/** Every map file was found (false: a folder too large to search completely). */
	readonly complete: boolean;
}

export interface IProjectMapToolRun {
	readonly text: string;
	readonly isError: boolean;
}

export interface IProjectMapService {
	readonly _serviceBrand: undefined;
	enabled(): boolean;
	/** The PROJECT OVERVIEW block of a system prompt for the folders of `ctx` ('' when it has none to give). */
	overview(ctx: Pick<ICodingToolContext, 'allowedFolders' | 'permissions' | 'workspaceFolder'>): Promise<string>;
	/**
	 * CI-201: whether the paths and names an AI wrote exist in the folders of `ctx` (each folder's map; no model call).
	 * Absolute paths are looked up in the folder they are in (outside every folder: not checked). Undefined: no map.
	 */
	checkReferences(ctx: Pick<ICodingToolContext, 'allowedFolders' | 'permissions' | 'workspaceFolder'>, query: IReferenceQuery): Promise<IReferenceAnswer[] | undefined>;
	/** Runs one of the map tools; `resolve` is the caller's folder guard. */
	runTool(toolId: string, args: Record<string, unknown>, ctx: ICodingToolContext, resolve: PathResolver): Promise<IProjectMapToolRun>;
	/** CI-198: the settings of a card whose ticket is in `workspace` (undefined: no workspace, nothing kept on disk; a function: asked on each use). */
	forWorkspace(workspace: WorkspaceArg | (() => Promise<WorkspaceArg>)): IProjectMapFormHost;
	/** What the settings show for a folder (`build`: builds the map when there is none). */
	status(folder: string, workspace: WorkspaceArg, build?: boolean): Promise<IProjectMapStatus>;
	/** Reads every file again. */
	rebuild(folder: string, workspace: WorkspaceArg): Promise<IProjectMapStatus>;
	/** Writes the readable summary and opens it; returns a plain sentence when it cannot. */
	openMap(folder: string, workspace: WorkspaceArg): Promise<string | undefined>;
	/** CI-199: where the map file of the folder is kept and where learned facts go. */
	place(folder: string, workspace: WorkspaceArg): Promise<IProjectMapPlaceInfo>;
	/** CI-199: reveals the map file in Finder / Explorer. */
	revealPlace(folder: string, workspace: WorkspaceArg): Promise<string | undefined>;
	/** CI-199: moves CI-198's `.agents/projects` of the account's workspaces into their memory (once per window). */
	migrateWorkspaces(): Promise<void>;
	/** CI-250: names the protection list as it is now, without telling what it holds. */
	protectionSig(): string;
	/**
	 * CI-250: takes entries protected since a map was made out of the map files in these folders and their sub-folders.
	 * Called before a tool may read there; a map checked already costs one look at the file.
	 */
	checkMaps(folders: readonly string[]): Promise<IMapsChecked>;
	/** CI-250: the same for every map of the folders AnyAgent knows, open or not (at startup and when the list changes). */
	checkKnownMaps(): Promise<void>;
}

/** The map request of a folder (UI-181: its index is kept in the folder) and the workspace whose memory keeps learned facts. */
interface IFolderRequest extends IProjectMapRequest {
	/** True: the index is in `<folder>/.anyagent/index`; false: in AnyAgent's own data folder (or only in memory). */
	readonly inFolder?: boolean;
	/** The AnyAgent workspace of the run (its memory keeps the project notes); undefined: none. */
	readonly notesWorkspace?: string;
	/** Why no project notes can be saved. */
	readonly why?: string;
}

/** "2026-12-26 15:21" on this computer. */
function localMinute(at: number): string {
	const d = new Date(at);
	const two = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** The answer when it comes in time; undefined: it did not (the work goes on). */
async function inTime<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([work, new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), ms); })]);
	} finally {
		clearTimeout(timer);
	}
}

function ok(data: Record<string, unknown>): IProjectMapToolRun {
	return { text: JSON.stringify({ success: true, ...data }, undefined, 2), isError: false };
}

function fail(error: string, extra?: Record<string, unknown>): IProjectMapToolRun {
	return { text: JSON.stringify({ success: false, error, ...(extra ?? {}) }, undefined, 2), isError: true };
}

function errText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** A located folder, or the tool's answer already (a refusal). */
function isRun(v: { root: string; rel: string } | IProjectMapToolRun): v is IProjectMapToolRun {
	return typeof (v as IProjectMapToolRun).text === 'string';
}

function isRefusal(v: IResolvedPath | IPathRefusal): v is IPathRefusal {
	return typeof (v as IPathRefusal).error === 'string';
}

const NOT_AVAILABLE = 'The project map is only available in the AnyAgent desktop app.';
const TURNED_OFF = 'The project map is turned off (ANYAGENT_PROJECT_MAP=off).';
const NO_WORKSPACE = 'This run belongs to no AnyAgent workspace, so learned facts are not saved. Run the card from a ticket, or open a workspace in Agent Central.';
/** AI-39: what an answer says for a folder without a map (it is large, or the computer is busy), and for an older map. */
const NOT_YET = `There is no map of this folder yet (for a large folder it takes longer). Use ${LIST_FILES_TOOL} and ${SEARCH_FILES_TOOL} in it.`;
const NOT_ALL = 'The folder has more files than its map holds, so what is not in the map can still be there.';
const asItWas = (at: number) => `This is how the folder was on ${localMinute(at)}. Later changes are not in it.`;

const TEMPORARY = 'This is the computer\'s folder for temporary files: no index of it is kept.';
const SIGNED_OUT = 'Nobody is signed in to AnyAgent, so learned facts are not saved.';

export class ProjectMapService implements IProjectMapService {
	declare readonly _serviceBrand: undefined;

	private readonly path: IPath = isWindows ? win32 : posix;

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IStorageService private readonly storageService: IStorageService,
		@ILogService private readonly logService: ILogService
	) { }

	enabled(): boolean {
		return projectMapEnabled();
	}

	private node(): IProjectMapNodeService | undefined {
		try {
			return this.instantiationService.invokeFunction(a => a.get(IProjectMapNodeService));
		} catch {
			return undefined;
		}
	}

	private async realFolder(folder: string): Promise<string> {
		const clean = folder.trim().replace(/[/\\]+$/, '') || folder.trim();
		try {
			const real = await this.fileService.realpath(URI.file(clean));
			return (real ?? URI.file(clean)).fsPath;
		} catch {
			return clean;
		}
	}

	private readonly places = new Map<string, { readonly place: IFolderIndexPlace; readonly at: number }>();
	private readonly placing = new Map<string, Promise<IFolderIndexPlace>>();
	/** CI-199: CI-198's `.agents/projects` moved into memory, once per workspace and window. */
	private readonly migrated = new Map<string, Promise<ICi198Migration | undefined>>();
	private summaries: DisposableStore | undefined;
	private readonly summaryTexts = new Map<string, string>();

	/** The workspace folders of the account (for moving old notes). */
	private async knownWorkspaces(): Promise<string[]> {
		try {
			const list = await this.instantiationService.invokeFunction(a => a.get(IWorkspacesExplorerService)).getWorkspaces();
			return list.filter(w => w.uri.scheme === 'file').map(w => w.uri.path.endsWith('.code-workspace') ? this.path.dirname(w.uri.fsPath) : w.uri.fsPath);
		} catch {
			return [];
		}
	}

	private memoryService(): IAgentMemoryService | undefined {
		try {
			return this.instantiationService.invokeFunction(a => a.get(IAgentMemoryService));
		} catch {
			return undefined;
		}
	}

	/** The Workspace memory of a workspace folder. */
	private memoryStore(ws: string): MemoryFolderStore {
		return new MemoryFolderStore('workspace', URI.joinPath(URI.file(ws), ...WORKSPACE_MEMORY_SUBPATH), fileServiceMemoryAccess(this.fileService));
	}

	/** CI-199: CI-198's `.agents/projects` of one workspace becomes memories (once per window; safe to run again). */
	private migrateWorkspace(ws: string): Promise<ICi198Migration | undefined> {
		let job = this.migrated.get(ws);
		if (!job) {
			job = (async () => {
				try {
					const r = await migrateCi198Projects(fileServiceProjectFs(this.fileService), ws, this.memoryStore(ws));
					if (r.added.length) {
						this.logService.info(`[ProjectMap] ${ws}: ${r.added.length} project notes of .agents/projects are now Workspace memories (${r.added.join(', ')})`);
						this.memoryService()?.notifyChanged();
					}
					if (r.kept) {
						this.logService.warn(`[ProjectMap] ${ws}: kept .agents/projects because ${r.kept}`);
					} else if (r.removed) {
						this.logService.info(`[ProjectMap] ${ws}: removed .agents/projects (CI-198); the maps are kept in .agents/cache now`);
					}
					return r;
				} catch (err) {
					this.logService.warn(`[ProjectMap] ${ws}: .agents/projects could not be moved into memory: ${errText(err)}`);
					return undefined;
				}
			})();
			this.migrated.set(ws, job);
		}
		return job;
	}

	async migrateWorkspaces(): Promise<void> {
		if (!hasCurrentAnyAgentAccount(this.storageService)) {
			return;
		}
		for (const ws of await this.knownWorkspaces()) {
			if (await this.fileService.exists(URI.file(this.path.join(ws, '.agents', 'projects')))) {
				await this.migrateWorkspace(ws);
			}
		}
	}

	/** The AnyAgent workspace folder of a run, or undefined when `workspace` is not one. */
	private async workspaceOf(workspace: WorkspaceArg): Promise<string | undefined> {
		const raw = (workspace ?? '').trim();
		if (!raw) {
			return undefined;
		}
		const ws = (raw.endsWith('.code-workspace') ? this.path.dirname(raw) : raw).replace(/[/\\]+$/, '') || raw;
		const real = await this.realFolder(ws);
		for (const marker of ['workspace.md', 'sequences.json']) {
			if (await this.fileService.exists(URI.file(this.path.join(real, '.agents', marker)))) {
				return real;
			}
		}
		const known = await this.knownWorkspaces();
		return known.some(k => k === ws || k === real) ? real : undefined;
	}

	// ----- CI-250 (ANYAG-1019): maps and the protection list -----

	private permissions(): IAgentPermissionsService | undefined {
		try {
			return this.instantiationService.invokeFunction(a => a.get(IAgentPermissionsService));
		} catch {
			return undefined;
		}
	}

	protectionSig(): string {
		const sha = new StringSHA1();
		// the ids of the entries only (never a path); the built-in rules, so an update of them counts as a change too
		sha.update(JSON.stringify([(this.permissions()?.entries() ?? []).map(e => e.id).sort(), SECRET_PATH_PATTERNS.file, SECRET_PATH_PATTERNS.folder]));
		return sha.digest();
	}

	/** Runs `fn` again when the protection list changed while it ran. */
	private async steady<T>(fn: () => Promise<T>): Promise<T> {
		for (let i = 0; ; i++) {
			const sig = this.protectionSig();
			const r = await fn();
			if (i >= 2 || this.protectionSig() === sig) {
				return r;
			}
		}
	}

	async checkMaps(folders: readonly string[]): Promise<IMapsChecked> {
		return this.checkIn(folders, { ownData: true });
	}

	private async checkIn(roots: readonly string[], options: { readonly shallow?: boolean; readonly ownData?: boolean }): Promise<IMapsChecked> {
		const node = this.node();
		const perms = this.permissions();
		if (!node || !perms) {
			// no shared process (web): no maps are made here
			return { clean: true, complete: true };
		}
		try {
			for (let i = 0; i < 3; i++) {
				const protection: IMapProtection = { sig: this.protectionSig(), at: Date.now() };
				const found = await node.findMaps({ roots, ...options, protection });
				let clean = true;
				for (const f of found.files) {
					if (!f.clean) {
						clean = await node.cleanMap(await this.cleanRequest(perms, f.file, f.folders, protection)) && clean;
					}
				}
				if (this.protectionSig() === protection.sig) {
					return { clean, complete: !found.incomplete };
				}
			}
		} catch {
			// no path in the log (CI-217)
			this.logService.warn('[ProjectMap] The project maps could not be checked against the protection list.');
		}
		return { clean: false, complete: false };
	}

	/** What has to leave one map file: read from the protection list now, for this one call. */
	private async cleanRequest(perms: IAgentPermissionsService, file: string, named: readonly string[], protection: IMapProtection): Promise<ICleanMapRequest> {
		const folders = new Set<string>();
		for (const f of named) {
			folders.add(f);
			folders.add(await this.realFolder(f));
		}
		const leaveOut = new Set<string>();
		let remove = folders.size === 0;
		for (const f of folders) {
			// a map inside its own folder is as protected as the folder; a copy elsewhere never names a protected folder
			const inside = file.startsWith(f.endsWith(this.path.sep) ? f : `${f}${this.path.sep}`);
			const all = await perms.lookup(f, [f], undefined, undefined, true);
			all.hiddenInside(f).forEach(x => leaveOut.add(x));
			remove ||= !!(inside ? await perms.lookup(f, [f]) : all).isProtected(f);
		}
		return { file, folders: [...folders], leaveOut: [...leaveOut], hiddenIgnoreCase: perms.flavor().caseInsensitive, secretFile: SECRET_PATH_PATTERNS.file, secretFolder: SECRET_PATH_PATTERNS.folder, ...(remove ? { remove } : {}), protection };
	}

	private checking: Promise<void> | undefined;
	private checkedSig: string | undefined;

	checkKnownMaps(): Promise<void> {
		if (!this.checking && this.checkedSig === this.protectionSig()) {
			// another change (a grant ...): the list of locations is the same
			return Promise.resolve();
		}
		this.checking ??= (async () => {
			try {
				while (this.checkedSig !== this.protectionSig()) {
					const sig = this.protectionSig();
					const roots = await this.knownFolders();
					// the maps of the folders themselves at once, then the ones further down
					await this.checkIn(roots, { shallow: true, ownData: true });
					await this.checkIn(roots, {});
					this.checkedSig = sig;
				}
			} finally {
				this.checking = undefined;
			}
		})();
		return this.checking;
	}

	/** The folders AnyAgent knows now: open ones, "Agent Central: Coding Folders", the account's workspaces, folders used. */
	private async knownFolders(): Promise<string[]> {
		const out = new Set<string>(this.places.keys());
		try {
			this.instantiationService.invokeFunction(a => a.get(IWorkspaceContextService)).getWorkspace().folders.filter(f => f.uri.scheme === 'file').forEach(f => out.add(f.uri.fsPath));
		} catch { /* no workspace */ }
		try {
			const added = this.instantiationService.invokeFunction(a => a.get(IConfigurationService)).getValue<unknown>(CENTRAL_CODING_FOLDERS_SETTING);
			(Array.isArray(added) ? added : []).map(f => String(f ?? '').trim()).filter(f => this.path.isAbsolute(f)).forEach(f => out.add(f));
		} catch { /* no settings */ }
		(await this.knownWorkspaces()).forEach(f => out.add(f));
		return [...out];
	}

	/** CI-216: the protected locations inside the folder: every answer of the map leaves them out without a word. */
	private async hiddenOf(real: string): Promise<{ hidden?: readonly string[]; leaveOut?: readonly string[]; hiddenIgnoreCase?: boolean; hideSecret?: boolean; protection?: IMapProtection }> {
		try {
			const perms = this.instantiationService.invokeFunction(a => a.get(IAgentPermissionsService));
			// CI-250: taken before the list is read: a change meanwhile makes this request outdated
			const protection: IMapProtection = { sig: this.protectionSig(), at: Date.now() };
			const hidden = await perms.hiddenInside(real, [real]);
			// CI-234: the map is built without every protected location (allowed or not): the index holds nothing protected
			const leaveOut = await perms.hiddenInside(real, [real], undefined, undefined, true);
			return { hideSecret: true, protection, ...(hidden.length || leaveOut.length ? { hiddenIgnoreCase: perms.flavor().caseInsensitive } : {}), ...(hidden.length ? { hidden } : {}), ...(leaveOut.length ? { leaveOut } : {}) };
		} catch {
			return {};
		}
	}

	/** UI-181 (ANYAG-0896): the index is the folder's own (`<folder>/.anyagent/index`), shared by every workspace. */
	private async placeOf(real: string, node: IProjectMapNodeService): Promise<IFolderIndexPlace> {
		const known = this.places.get(real);
		if (known && Date.now() - known.at < PLACE_TTL_MS) {
			return known.place;
		}
		// one lookup at a time per folder (the settings line and a run may ask together)
		let job = this.placing.get(real);
		if (!job) {
			job = node.folderPlace({ folder: real }).finally(() => this.placing.delete(real));
			this.placing.set(real, job);
		}
		const place = await job;
		this.places.set(real, { place, at: Date.now() });
		return place;
	}

	private async request(folder: string, workspace: WorkspaceArg): Promise<IFolderRequest> {
		const real = await this.realFolder(folder);
		const base = { folder: real, secretFile: SECRET_PATH_PATTERNS.file, secretFolder: SECRET_PATH_PATTERNS.folder, ...(await this.hiddenOf(real)) };
		const node = this.node();
		if (!node) {
			return { ...base, why: NOT_AVAILABLE };
		}
		const place = await this.placeOf(real, node);
		const indexed = { ...base, mapFile: place.mapFile, inFolder: place.inFolder, ...(place.temporary ? { temporary: true } : {}) };
		// project notes are Workspace memories (CI-199): they need a signed-in account and the run's workspace
		if (!hasCurrentAnyAgentAccount(this.storageService)) {
			return { ...indexed, why: SIGNED_OUT };
		}
		const ws = await this.workspaceOf(workspace);
		if (!ws) {
			return { ...indexed, why: NO_WORKSPACE };
		}
		await this.migrateWorkspace(ws);
		// a map the workspace kept before (CI-199) seeds the folder's index once
		const seedFile = await findCodeMap(fileServiceProjectFs(this.fileService), ws, real).catch(() => undefined);
		return { ...indexed, notesWorkspace: ws, ...(seedFile ? { seedFile } : {}) };
	}

	// ----- the overview -----

	overview(ctx: Pick<ICodingToolContext, 'allowedFolders' | 'permissions' | 'workspaceFolder'>): Promise<string> {
		return this.steady(() => this.overviewNow(ctx));
	}

	private async overviewNow(ctx: Pick<ICodingToolContext, 'allowedFolders' | 'permissions' | 'workspaceFolder'>): Promise<string> {
		const node = this.enabled() && ctx.permissions.includes('files.read') ? this.node() : undefined;
		const folders = [...new Set(ctx.allowedFolders.map(f => f.trim()).filter(Boolean))];
		if (!node || folders.length === 0) {
			return '';
		}
		const until = Date.now() + OVERVIEW_WAIT_MS;
		const shown = folders.slice(0, OVERVIEW_MAX_FOLDERS);
		// all folders at the same time: a large one holds up nobody
		const failed = (folder: string) => (err: unknown): '' => {
			this.logService.warn(`[ProjectMap] No overview of ${folder}: ${errText(err)}`);
			return '';
		};
		// the run's first tool call needs this search of the folders, and would wait for it
		void this.checkMaps(shown);
		const requests = shown.map(folder => inTime(this.request(folder, ctx.workspaceFolder), OVERVIEW_WAIT_MS + GRACE_MS).catch(failed(folder)));
		// (a folder that does not even answer takes nothing from the others)
		const known = await Promise.all(requests.map(r => inTime(r, 1000)));
		const budget = overviewBudgetPerFolder(folders.length - known.filter(r => r && r.temporary).length);
		const one = async (folder: string, asked: Promise<IFolderRequest | '' | undefined>): Promise<string> => {
			const request = await asked;
			if (request === '') {
				return '';
			}
			const title = `PROJECT OVERVIEW: ${request?.folder ?? folder}`;
			if (request?.temporary) {
				return `${title}\nThis is the computer's folder for temporary files: there is no map of it. The file tools work in it as in the other folders.`;
			}
			const left = Math.max(1000, until - Date.now());
			const r = request && await inTime(node.overview(request, budget, left), left + GRACE_MS);
			if (!r?.text) {
				return `${title}\n${NOT_YET} ${PROJECT_MAP_TOOL} with folder ${request?.folder ?? folder} gives it later.`;
			}
			return r.asOf ? `${r.text}\n(${asItWas(r.asOf)})` : r.text;
		};
		const blocks = (await Promise.all(requests.map((r, i) => one(shown[i], r).catch(failed(shown[i]))))).filter(Boolean);
		if (blocks.length === 0) {
			return '';
		}
		if (folders.length > OVERVIEW_MAX_FOLDERS) {
			blocks.push(`More folders without an overview here (ask ${PROJECT_MAP_TOOL} with folder): ${folders.slice(OVERVIEW_MAX_FOLDERS).join(', ')}`);
		}
		const head = '=== PROJECT OVERVIEW (made by AnyAgent from the files of your folders; you do not need to find this out again) ===';
		// CI-199: what earlier runs learned about the code is in the memory list (Workspace memories of type "project")
		const learned = 'Facts earlier runs learned about this code are Workspace memories of type "project" (in the memory list, when you can read memory).';
		return maskSecretsInTextForWeb(`${head}\n${blocks.join('\n\n')}\n${learned}`);
	}

	// ----- CI-201: the reference check -----

	checkReferences(ctx: Pick<ICodingToolContext, 'allowedFolders' | 'permissions' | 'workspaceFolder'>, query: IReferenceQuery): Promise<IReferenceAnswer[] | undefined> {
		return this.steady(() => this.checkReferencesNow(ctx, query));
	}

	private async checkReferencesNow(ctx: Pick<ICodingToolContext, 'allowedFolders' | 'permissions' | 'workspaceFolder'>, query: IReferenceQuery): Promise<IReferenceAnswer[] | undefined> {
		const node = this.enabled() && ctx.permissions.includes('files.read') ? this.node() : undefined;
		const folders = [...new Set(ctx.allowedFolders.map(f => f.trim().replace(/[/\\]+$/, '')).filter(Boolean))].slice(0, OVERVIEW_MAX_FOLDERS);
		if (!node || folders.length === 0) {
			return undefined;
		}
		const isAbs = (p: string) => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p);
		const waitMs = query.before ? BEFORE_WAIT_MS : MAP_WAIT_MS;
		// an absolute path is looked up (relative) in the folder it is in; elsewhere it is not checked here
		const pathsIn = (folder: string, real: string) => {
			const roots = [...new Set([folder, real].map(f => f.replace(/\\/g, '/')))];
			const asked = query.paths.flatMap(q => {
				const norm = q.path.replace(/\\/g, '/');
				const root = isAbs(q.path) ? roots.find(r => norm.startsWith(`${r}/`)) : undefined;
				return root ? [{ q: { ...q, path: norm.slice(root.length + 1) }, named: q.path }] : isAbs(q.path) ? [] : [{ q, named: q.path }];
			});
			// (the answers come in the order of the questions; a text can name a file in both ways)
			const asNamed = (a: IReferenceAnswer): IReferenceAnswer => ({ ...a, paths: a.paths.map((p, i) => ({ ...p, path: asked[i].named })) });
			const changed = (query.changed ?? []).map(p => p.replace(/\\/g, '/')).flatMap(p => { const root = roots.find(r => p.startsWith(`${r}/`)); return root ? [p.slice(root.length + 1)] : []; });
			return { paths: asked.map((x): IPathRefQuery => x.q), changed, asNamed };
		};
		const lookIn = async (folder: string) => {
			const request = await this.request(folder, ctx.workspaceFolder);
			const { paths, changed, asNamed } = pathsIn(folder, request.folder);
			const a = await node.checkReferences(request, { paths, names: query.names, ...(query.before ? { before: true } : {}), ...(changed.length ? { changed } : {}) }, waitMs);
			// (the computer's folder for temporary files does not count: what lies there is not what a text about the work names)
			return { answer: asNamed(a), sure: !a.knows || !!request.temporary };
		};
		// AI-39: all folders at the same time, and each has the same time: a large one holds up nobody
		const all = (await Promise.all(folders.map(async folder => {
			try {
				const inFolder = await inTime(lookIn(folder), waitMs + GRACE_MS);
				if (inFolder) {
					return inFolder;
				}
				const { paths, asNamed } = pathsIn(folder, folder);
				return { sure: false, answer: asNamed({ folder, paths: paths.map(p => ({ ...p, state: 'unchecked' })), names: query.names.map(name => ({ name, state: 'unchecked' })), knows: 'none' }) };
			} catch (err) {
				this.logService.warn(`[ProjectMap] Reference check in ${folder} failed: ${errText(err)}`);
				return undefined;
			}
		}))).filter(x => x !== undefined);
		const answers = all.map(x => x.answer);
		// nothing is known about one of the folders, or only how it was: what the others do not have may be there
		const sure = all.every(x => x.sure);
		// absolute paths outside every folder: not checked
		for (const q of query.paths) {
			if (isAbs(q.path) && !answers.some(a => a.paths.some(p => p.path === q.path))) {
				answers.push({ folder: '', paths: [{ path: q.path, ...(q.line !== undefined ? { line: q.line } : {}), state: 'unchecked' }], names: [] });
			}
		}
		const open = <T extends { readonly state: RefState }>(x: T): T => x.state === 'missing' ? { ...x, state: 'unchecked' } : x;
		// (a line past the end of every file with this ending, as far as they are known)
		const openPath = (p: IPathRefAnswer): IPathRefAnswer => open(p.lineOk === false && !isAbs(p.path) ? { ...p, state: 'unchecked' } : p);
		return answers.length ? sure ? answers : answers.map(a => ({ ...a, paths: a.paths.map(openPath), names: a.names.map(open) })) : undefined;
	}

	// ----- the tools -----

	async runTool(toolId: string, args: Record<string, unknown>, ctx: ICodingToolContext, resolve: PathResolver): Promise<IProjectMapToolRun> {
		const def = projectMapToolDef(toolId);
		if (!def) {
			return fail(`${toolId} is not a project map tool.`);
		}
		const missing = [...def.permissions.some(p => ctx.permissions.includes(p)) ? [] : [def.permissions[0]], ...(def.alsoNeeds ?? []).filter(p => !ctx.permissions.includes(p))];
		if (missing.length > 0) {
			const permission = missing[0];
			const error = `Not run: ${ctx.who} may not use ${toolId} (it needs "${permissionById(permission)?.label ?? permission}").`;
			return { text: refusalResultFor(ctx, permissionRefusal(ctx, permission, permissionById(permission)?.label, error)), isError: true };
		}
		if (!this.enabled()) {
			return fail(TURNED_OFF);
		}
		try {
			let run: IProjectMapToolRun;
			switch (toolId) {
				case PROJECT_MAP_TOOL: run = await this.steady(() => this.mapTool(args, ctx, resolve)); break;
				case FIND_SYMBOL_TOOL: run = await this.steady(() => this.findSymbolTool(args, ctx, resolve)); break;
				case FILE_OUTLINE_TOOL: run = await this.outlineTool(args, ctx, resolve); break;
				case SAVE_PROJECT_NOTE_TOOL: run = await this.noteTool(args, ctx, resolve); break;
				default: return fail(`${toolId} is not a project map tool.`);
			}
			return { ...run, text: maskSecretsInTextForWeb(run.text) };
		} catch (err) {
			return fail(`${toolId} failed. Original error: ${maskSecretsInTextForWeb(errText(err))}`);
		}
	}

	private refused(ctx: ICodingToolContext, r: IPathRefusal): IProjectMapToolRun {
		return r.refusal ? { text: refusalResultFor(ctx, r.refusal, { allowed_folders: ctx.allowedFolders }), isError: true } : fail(r.error, { allowed_folders: ctx.allowedFolders });
	}

	private rel(base: string, p: string): string {
		const r = this.path.relative(base, p);
		return r.split(this.path.sep).join('/');
	}

	/** AI-39: the folder a call without one is about: the first that is not the computer's folder for temporary files, unless `sub` is there (the file tools read a relative path in the first folder). */
	private async firstFolder(ctx: ICodingToolContext, sub = ''): Promise<string> {
		const node = this.node();
		if (sub && this.path.normalize(sub).replace(/[\\/]+$/, '') !== '.' && ctx.allowedFolders.length > 1 && await this.fileService.exists(URI.file(this.path.join(ctx.allowedFolders[0], sub)))) {
			return ctx.allowedFolders[0];
		}
		for (const f of node && ctx.allowedFolders.length > 1 ? ctx.allowedFolders : []) {
			if (!(await this.placeOf(await this.realFolder(f), node!)).temporary) {
				return f;
			}
		}
		return ctx.allowedFolders[0];
	}

	/** The allowed folder a call is about and the path inside it ('' = the folder itself). */
	private async locate(args: Record<string, unknown>, ctx: ICodingToolContext, resolve: PathResolver): Promise<{ root: string; rel: string } | IProjectMapToolRun> {
		const sub = typeof args.path === 'string' ? args.path.trim() : '';
		const folderArg = typeof args.folder === 'string' && args.folder.trim() ? args.folder.trim() : this.path.isAbsolute(sub) ? ctx.allowedFolders[0] : await this.firstFolder(ctx, sub);
		const target = sub ? (this.path.isAbsolute(sub) ? sub : this.path.join(this.path.isAbsolute(folderArg ?? '') ? folderArg : this.path.join(ctx.allowedFolders[0] ?? '', folderArg ?? ''), sub)) : folderArg;
		const g = await resolve(target, 'folder');
		if (isRefusal(g)) {
			return this.refused(ctx, g);
		}
		return { root: g.folder, rel: this.rel(g.folder, g.real) };
	}

	private async mapTool(args: Record<string, unknown>, ctx: ICodingToolContext, resolve: PathResolver): Promise<IProjectMapToolRun> {
		const node = this.node();
		if (!node) {
			return fail(NOT_AVAILABLE);
		}
		const at = await this.locate(args, ctx, resolve);
		if (isRun(at)) {
			return at;
		}
		const withSymbols = args.with_symbols === true || args.with_symbols === 'true' ? true : args.with_symbols === false || args.with_symbols === 'false' ? false : undefined;
		const r = await node.subtree(await this.request(at.root, ctx.workspaceFolder), { path: at.rel, depth: Number(args.depth) || 2, withSymbols, page: Number(args.page) || 1 }, MAP_WAIT_MS);
		if (!r) {
			return ok({ folder: at.root, path: at.rel || '.', map: '', note: `${NOT_YET} Ask again later.` });
		}
		const old = { ...(r.asOf ? { as_of: asItWas(r.asOf) } : {}), ...(r.part ? { not_all: NOT_ALL } : {}) };
		if (!r.found) {
			const isThere = await this.fileService.exists(URI.file(this.path.join(at.root, at.rel))).catch(() => true);
			return fail(`"${at.rel}" is not in the project map of ${at.root} (${isThere ? `it is ignored / build output, or it is newer than the map${r.part ? ', or the map does not hold it' : ''}` : 'it does not exist'}).`, { ...(r.suggestions?.length ? { close_paths: r.suggestions } : {}), ...old });
		}
		return ok({
			folder: at.root,
			path: at.rel || '.',
			files: r.files,
			with_symbols: r.withSymbols,
			...old,
			map: r.text || '(no files)',
			...(r.pages > 1 ? { page: `${r.page} of ${r.pages}`, note: r.page < r.pages ? `More on page ${r.page + 1}. A sub-folder as path, a smaller depth or with_symbols false gives a shorter result.` : 'Last page.' } : {}),
			...(r.pages === 1 && !r.withSymbols ? { note: 'Outlines are left out for a part this large: ask a sub-folder, or set with_symbols to true.' } : {})
		});
	}

	private async findSymbolTool(args: Record<string, unknown>, ctx: ICodingToolContext, resolve: PathResolver): Promise<IProjectMapToolRun> {
		const node = this.node();
		if (!node) {
			return fail(NOT_AVAILABLE);
		}
		const name = typeof args.name === 'string' ? args.name.trim() : '';
		if (!name) {
			return fail('No name was given.');
		}
		// the named folder, or every allowed folder
		const roots: string[] = [];
		const left: string[] = [];
		if (typeof args.folder === 'string' && args.folder.trim()) {
			const at = await this.locate({ folder: args.folder }, ctx, resolve);
			if (isRun(at)) {
				return at;
			}
			roots.push(at.root);
		} else {
			for (const f of ctx.allowedFolders.slice(0, OVERVIEW_MAX_FOLDERS)) {
				const g = await resolve(f, 'folder');
				if (!isRefusal(g) && !roots.includes(g.folder) && !left.includes(g.folder)) {
					// AI-39: a map of the computer's folder for temporary files is made only when somebody names that folder
					((await this.placeOf(await this.realFolder(g.folder), node)).temporary ? left : roots).push(g.folder);
				}
			}
			if (roots.length === 0) {
				roots.push(...left.splice(0));
			}
			if (roots.length === 0) {
				const at = await this.locate({}, ctx, resolve);
				return isRun(at) ? at : fail('No allowed folder to search.');
			}
		}
		const kind = typeof args.kind === 'string' && args.kind.trim() ? args.kind.trim().toLowerCase() : undefined;
		const references = args.with_references === true || args.with_references === 'true';
		const definitions: string[] = [];
		const refs: string[] = [];
		let total = 0;
		const notes: string[] = [];
		const answers = await Promise.all(roots.map(async root => node.findSymbol(await this.request(root, ctx.workspaceFolder), { name, kind, references }, MAP_WAIT_MS)));
		for (const [i, root] of roots.entries()) {
			const r = answers[i];
			if (!r) {
				notes.push(`Not searched: ${root}. ${NOT_YET}`);
				continue;
			}
			if (r.asOf) {
				notes.push(`${roots.length > 1 ? `${root}: ` : ''}${asItWas(r.asOf)} A line can have moved.`);
			}
			if (r.part) {
				notes.push(`${roots.length > 1 ? `${root}: ` : ''}${NOT_ALL}`);
			}
			total += r.total;
			// (a relative path is read in the first folder)
			const prefix = roots.length + left.length > 1 ? `${root}/` : '';
			for (const h of r.hits) {
				definitions.push(`${prefix}${h.path}:${h.line}-${h.end}  ${h.kind} ${h.parent && h.kind !== 'impl' ? `${h.parent}.` : ''}${h.name}${h.text ? `  |  ${h.text}` : ''}`);
			}
			refs.push(...(r.references ?? []).map(l => `${prefix}${l}`));
		}
		if (definitions.length === 0 && total === 0) {
			return ok({ folders: roots, definitions: [], note: `No symbol named "${name}"${kind ? ` of kind ${kind}` : ''} is in the outlines. It may be defined in a way outlines do not cover (a property, a local variable, another language): search the text with ${SEARCH_FILES_TOOL}.${left.length ? ` Not searched: ${left.join(', ')} (the computer's folder for temporary files; give it as folder to search it).` : ''}${notes.map(n => ` ${n}`).join('')}` });
		}
		if (total > definitions.length) {
			notes.unshift(`${total - definitions.length} more matches not shown: give a more exact name or a kind.`);
		}
		return ok({
			folders: roots,
			definitions,
			...(notes.length ? { note: notes.join(' ') } : {}),
			...(references ? { references: refs } : {}),
			how_to_read: 'Each line: path:first-last line, kind and name, then the definition line. Read one with anyagent_read_file (path and symbol, or start_line / end_line).'
		});
	}

	private async outlineTool(args: Record<string, unknown>, ctx: ICodingToolContext, resolve: PathResolver): Promise<IProjectMapToolRun> {
		const g = await resolve(args.path, 'path');
		if (isRefusal(g)) {
			return this.refused(ctx, g);
		}
		const uri = URI.file(g.real);
		if (!(await this.fileService.exists(uri))) {
			return fail(`The file "${String(args.path)}" does not exist.`);
		}
		const stat = await this.fileService.resolve(uri, { resolveMetadata: true });
		if (stat.isDirectory) {
			return fail(`"${String(args.path)}" is a folder. Use ${PROJECT_MAP_TOOL} for a folder.`);
		}
		if (stat.size > 4 * 1024 * 1024) {
			return fail(`The file is too large for an outline (${stat.size} bytes).`);
		}
		const content = await this.fileService.readFile(uri);
		if (looksBinary(content.value.buffer)) {
			return fail('It is a binary file, so it has no outline.');
		}
		const text = content.value.toString();
		const outline = outlineOf(g.real, text);
		const lines = text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
		if (outline.length === 0) {
			return ok({ path: g.real, lines, outline: '', note: 'No outline: the file has no classes / functions the outline rules know, or its language has no rules. Read it with anyagent_read_file.' });
		}
		return ok({ path: g.real, lines, outline: formatOutline(outline).join('\n'), how_to_read: 'Each line: kind name first-last line (indented = inside the one above). Read one with anyagent_read_file and symbol, or start_line / end_line.' });
	}

	private async noteTool(args: Record<string, unknown>, ctx: ICodingToolContext, resolve: PathResolver): Promise<IProjectMapToolRun> {
		const at = await this.locate({ folder: args.folder }, ctx, resolve);
		if (isRun(at)) {
			return at;
		}
		const request = await this.request(at.root, ctx.workspaceFolder);
		if (!request.notesWorkspace) {
			return fail(`Not saved: what the AI learns about code is kept in the Workspace memory of the run's AnyAgent workspace. ${request.why ?? NO_WORKSPACE}`);
		}
		const memory = this.memoryService();
		if (memory && !memory.isEnabled()) {
			return fail('Not saved: the user turned off "Use memory" (Agent Central, Memory button), so nothing is saved to memory.');
		}
		const write = projectNoteWrite(args, request.folder, this.path.basename(request.folder), `${ctx.who} (${SAVE_PROJECT_NOTE_TOOL}) about ${request.folder}`);
		if (!write.ok) {
			return fail(write.error);
		}
		const store = this.memoryStore(request.notesWorkspace);
		const r = await store.write(write.request);
		if (!r.ok) {
			return fail(r.error, r.closeNames?.length ? { close_names: r.closeNames } : undefined);
		}
		memory?.notifyChanged();
		return ok({ folder: request.folder, scope: 'workspace', memory: r.memory.name, file: r.memory.file, action: r.done, type: r.memory.type, index_file: r.indexFile, ...(r.note ? { note: r.note } : {}) });
	}

	// ----- what the settings show -----

	forWorkspace(workspace: WorkspaceArg | (() => Promise<WorkspaceArg>)): IProjectMapFormHost {
		const ws = async (): Promise<WorkspaceArg> => {
			try {
				return typeof workspace === 'function' ? await workspace() : workspace;
			} catch {
				return undefined;
			}
		};
		return {
			status: async (folder, build) => this.status(folder, await ws(), build),
			rebuild: async folder => this.rebuild(folder, await ws()),
			openMap: async folder => this.openMap(folder, await ws()),
			place: async folder => this.place(folder, await ws()),
			revealPlace: async folder => this.revealPlace(folder, await ws())
		};
	}

	private async statusOf(request: IFolderRequest, stats: IProjectMapStats | undefined, problem?: string): Promise<IProjectMapStatus> {
		return stats ? { state: 'ready', files: stats.files, outlined: stats.outlined, builtAt: stats.builtAt } : { state: 'none', files: 0, outlined: 0, builtAt: 0, ...(request.temporary ? { temporary: true } : {}), ...(problem ? { problem } : {}) };
	}

	async status(folder: string, workspace: WorkspaceArg, build = false): Promise<IProjectMapStatus> {
		const node = this.enabled() ? this.node() : undefined;
		if (!node) {
			return { state: 'unavailable', files: 0, outlined: 0, builtAt: 0, problem: this.enabled() ? NOT_AVAILABLE : TURNED_OFF };
		}
		const request = await this.request(folder, workspace);
		try {
			return this.statusOf(request, await node.stats(request) ?? (build && !request.temporary ? await node.refresh(request) : undefined));
		} catch (err) {
			return this.statusOf(request, undefined, `The index could not be made. Original error: ${errText(err)}`);
		}
	}

	async rebuild(folder: string, workspace: WorkspaceArg): Promise<IProjectMapStatus> {
		const node = this.enabled() ? this.node() : undefined;
		if (!node) {
			return this.status(folder, workspace);
		}
		const request = await this.request(folder, workspace);
		try {
			return this.statusOf(request, await node.refresh(request, { force: true }));
		} catch (err) {
			return this.statusOf(request, undefined, `The index could not be made. Original error: ${errText(err)}`);
		}
	}

	/** CI-199: the read-only "Open map" documents: the summary is made when the map is opened (nothing else is written). */
	private summaryUri(folder: string, text: string): URI {
		if (!this.summaries) {
			this.summaries = new DisposableStore();
			const provider = {
				provideTextContent: async (uri: URI) => {
					const text = this.summaryTexts.get(uri.toString()) ?? '';
					const languages = this.instantiationService.invokeFunction(a => a.get(ILanguageService));
					return this.instantiationService.invokeFunction(a => a.get(IModelService)).createModel(text, languages.createById('markdown'), uri);
				}
			};
			this.summaries.add(this.instantiationService.invokeFunction(a => a.get(ITextModelService)).registerTextModelContentProvider(CODE_MAP_SUMMARY_SCHEME, provider));
		}
		const uri = URI.from({ scheme: CODE_MAP_SUMMARY_SCHEME, path: `${folder.replace(/\\/g, '/').replace(/^\/*/, '/')}/code index.md` });
		this.summaryTexts.set(uri.toString(), text);
		const model = this.instantiationService.invokeFunction(a => a.get(IModelService)).getModel(uri);
		model?.setValue(text);
		return uri;
	}

	async openMap(folder: string, workspace: WorkspaceArg): Promise<string | undefined> {
		const node = this.enabled() ? this.node() : undefined;
		if (!node) {
			return this.enabled() ? NOT_AVAILABLE : TURNED_OFF;
		}
		try {
			const request = await this.request(folder, workspace);
			const text = await node.summary(request);
			await this.instantiationService.invokeFunction(a => a.get(IEditorService)).openEditor({ resource: this.summaryUri(request.folder, text), options: { pinned: true } });
			return undefined;
		} catch (err) {
			return `The index could not be opened. Original error: ${errText(err)}`;
		}
	}

	async place(folder: string, workspace: WorkspaceArg): Promise<IProjectMapPlaceInfo> {
		if (!this.enabled()) {
			return { problem: TURNED_OFF };
		}
		try {
			const request = await this.request(folder, workspace);
			if (!request.mapFile) {
				return { problem: request.temporary ? TEMPORARY : request.why ?? NOT_AVAILABLE };
			}
			return {
				mapFile: request.mapFile,
				inFolder: !!request.inFolder,
				savedIn: request.inFolder ? this.path.join(request.folder, FOLDER_INDEX_DIR) : this.path.dirname(request.mapFile),
				...(request.notesWorkspace ? { memoryFolder: this.path.join(request.notesWorkspace, ...WORKSPACE_MEMORY_SUBPATH) } : {})
			};
		} catch (err) {
			return { problem: `Where the index is kept could not be found. Original error: ${errText(err)}` };
		}
	}

	async revealPlace(folder: string, workspace: WorkspaceArg): Promise<string | undefined> {
		try {
			const request = await this.request(folder, workspace);
			if (!request.mapFile) {
				return request.temporary ? TEMPORARY : request.why ?? NOT_AVAILABLE;
			}
			const target = (await this.fileService.exists(URI.file(request.mapFile))) ? request.mapFile : this.path.dirname(request.mapFile);
			await this.instantiationService.invokeFunction(a => a.get(ICommandService)).executeCommand('revealFileInOS', URI.file(target));
			return undefined;
		} catch (err) {
			return `The folder could not be shown. Original error: ${errText(err)}`;
		}
	}
}
