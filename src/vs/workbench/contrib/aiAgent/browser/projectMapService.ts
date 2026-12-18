/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { IPath, posix, win32 } from '../../../../base/common/path.js';
import { isWindows } from '../../../../base/common/platform.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IProjectMapStats } from '../../../../platform/projectMap/common/projectMapIndex.js';
import { IProjectMapNodeService, IProjectMapRequest } from '../../../../platform/projectMap/common/projectMapService.js';
import { formatOutline, outlineOf } from '../../../../platform/projectMap/common/projectOutline.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { hasCurrentAnyAgentAccount, sha256Hex } from '../../customModules/common/anyagentAccountData.js';
import { getAnyAgentGlobalFolders } from '../../customModules/common/anyagentGlobalPaths.js';
import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import { permissionRefusal, refusalResultFor } from '../common/aiAgentAccessRefusal.js';
import { permissionById } from '../common/aiAgentToolGroups.js';
import { ICodingToolContext, IPathRefusal, IResolvedPath, looksBinary, SECRET_PATH_PATTERNS } from '../common/codingTools.js';
import {
	changeProjectNotes, FILE_OUTLINE_TOOL, FIND_SYMBOL_TOOL, formatProjectNotes, IProjectMapFormHost, IProjectMapStatus, IProjectNote, notesBudget, notesOverviewBlock, OVERVIEW_MAX_FOLDERS, overviewBudgetPerFolder, parseProjectNotes,
	PROJECT_MAP_TOOL, PROJECT_NOTES_FILE, projectMapEnabled, projectMapFolderName, projectMapToolDef, SAVE_PROJECT_NOTE_TOOL
} from '../common/projectMapTools.js';

/*
 * CI-192 (ANYAG-0848): the project map for the AI Agent card and Agent Central (common/projectMapTools.ts): the
 * overview of a run's folders for its system prompt, the four map tools, the project notes, and what the settings show
 * ("Project map: ... files", Rebuild map, Open map, Open notes). The maps are built and kept by the shared process
 * (platform/projectMap); this service says which folder, where its map is kept (the signed-in account's own folder,
 * `project_maps/<name>-<hash>/`) and which files are secret. Signed out, a map lives only in memory and there are no
 * notes (nothing is stored for "signed out").
 */

export const IProjectMapService = createDecorator<IProjectMapService>('anyagentProjectMapService');

/** The subfolder of the account's AnyAgent folder that holds one folder per mapped project. */
export const PROJECT_MAPS_SUBFOLDER = 'project_maps';

/** A build that takes longer than this does not hold up the start of a run (the overview then says so). */
const OVERVIEW_WAIT_MS = 90000;

export type PathResolver = (raw: unknown, what: string) => Promise<IResolvedPath | IPathRefusal>;

export interface IProjectMapToolRun {
	readonly text: string;
	readonly isError: boolean;
}

export interface IProjectMapService extends IProjectMapFormHost {
	readonly _serviceBrand: undefined;
	enabled(): boolean;
	/** The PROJECT OVERVIEW block of a system prompt for the folders of `ctx` ('' when it has none to give). */
	overview(ctx: Pick<ICodingToolContext, 'allowedFolders' | 'permissions'>): Promise<string>;
	/** Runs one of the map tools; `resolve` is the caller's folder guard. */
	runTool(toolId: string, args: Record<string, unknown>, ctx: ICodingToolContext, resolve: PathResolver): Promise<IProjectMapToolRun>;
	/** What the settings show for a folder (`build`: builds the map when there is none). */
	status(folder: string, build?: boolean): Promise<IProjectMapStatus>;
	/** Reads every file again. */
	rebuild(folder: string): Promise<IProjectMapStatus>;
	/** Writes the readable summary and opens it; returns a plain sentence when it cannot. */
	openMap(folder: string): Promise<string | undefined>;
	/** Opens the notes file of the folder (created when missing); returns a plain sentence when it cannot. */
	openNotes(folder: string): Promise<string | undefined>;
	notes(folder: string): Promise<IProjectNote[]>;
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

	/** Where the map and the notes of a folder are kept; undefined while nobody is signed in. */
	private async cacheDir(realFolder: string): Promise<string | undefined> {
		if (!hasCurrentAnyAgentAccount(this.storageService)) {
			return undefined;
		}
		try {
			const home = await this.instantiationService.invokeFunction(a => a.get(IPathService)).userHome({ preferLocal: true });
			return this.path.join(getAnyAgentGlobalFolders(this.storageService, home).root.fsPath, PROJECT_MAPS_SUBFOLDER, projectMapFolderName(realFolder, sha256Hex));
		} catch {
			return undefined;
		}
	}

	private async request(folder: string): Promise<IProjectMapRequest> {
		const real = await this.realFolder(folder);
		return { folder: real, cacheDir: await this.cacheDir(real), secretFile: SECRET_PATH_PATTERNS.file, secretFolder: SECRET_PATH_PATTERNS.folder };
	}

	// ----- notes -----

	private async readNotes(cacheDir: string | undefined): Promise<IProjectNote[]> {
		if (!cacheDir) {
			return [];
		}
		try {
			return parseProjectNotes((await this.fileService.readFile(URI.file(this.path.join(cacheDir, PROJECT_NOTES_FILE)))).value.toString());
		} catch {
			return [];
		}
	}

	async notes(folder: string): Promise<IProjectNote[]> {
		return this.readNotes((await this.request(folder)).cacheDir);
	}

	// ----- the overview -----

	async overview(ctx: Pick<ICodingToolContext, 'allowedFolders' | 'permissions'>): Promise<string> {
		const node = this.enabled() && ctx.permissions.includes('files.read') ? this.node() : undefined;
		const folders = [...new Set(ctx.allowedFolders.map(f => f.trim()).filter(Boolean))];
		if (!node || folders.length === 0) {
			return '';
		}
		const budget = overviewBudgetPerFolder(folders.length);
		const blocks: string[] = [];
		const one = async (folder: string): Promise<string> => {
			const request = await this.request(folder);
			const notes = notesOverviewBlock(await this.readNotes(request.cacheDir), notesBudget(budget));
			let timer: ReturnType<typeof setTimeout> | undefined;
			const late = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), OVERVIEW_WAIT_MS); });
			try {
				const r = await Promise.race([node.overview(request, budget - (notes ? notes.length + 1 : 0)), late]);
				const text = r ? r.text : `PROJECT OVERVIEW: ${request.folder}\nThe map of this folder is still being built (it is large). Ask ${PROJECT_MAP_TOOL} in a moment.`;
				return notes ? `${text}\n${notes}` : text;
			} finally {
				clearTimeout(timer);
			}
		};
		for (const folder of folders.slice(0, OVERVIEW_MAX_FOLDERS)) {
			try {
				blocks.push(await one(folder));
			} catch (err) {
				this.logService.warn(`[ProjectMap] No overview of ${folder}: ${errText(err)}`);
			}
		}
		if (blocks.length === 0) {
			return '';
		}
		if (folders.length > OVERVIEW_MAX_FOLDERS) {
			blocks.push(`More folders without an overview here (ask ${PROJECT_MAP_TOOL} with folder): ${folders.slice(OVERVIEW_MAX_FOLDERS).join(', ')}`);
		}
		const head = '=== PROJECT OVERVIEW (made by AnyAgent from the files of your folders; you do not need to find this out again) ===';
		return maskSecretsInTextForWeb(`${head}\n${blocks.join('\n\n')}`);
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
				case PROJECT_MAP_TOOL: run = await this.mapTool(args, ctx, resolve); break;
				case FIND_SYMBOL_TOOL: run = await this.findSymbolTool(args, ctx, resolve); break;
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

	/** The allowed folder a call is about and the path inside it ('' = the folder itself). */
	private async locate(args: Record<string, unknown>, ctx: ICodingToolContext, resolve: PathResolver): Promise<{ root: string; rel: string } | IProjectMapToolRun> {
		const folderArg = typeof args.folder === 'string' && args.folder.trim() ? args.folder.trim() : ctx.allowedFolders[0];
		const sub = typeof args.path === 'string' ? args.path.trim() : '';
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
		const r = await node.subtree(await this.request(at.root), { path: at.rel, depth: Number(args.depth) || 2, withSymbols, page: Number(args.page) || 1 });
		if (!r.found) {
			return fail(`"${at.rel}" is not in the project map of ${at.root} (it does not exist, or it is ignored / build output).`, r.suggestions?.length ? { close_paths: r.suggestions } : undefined);
		}
		return ok({
			folder: at.root,
			path: at.rel || '.',
			files: r.files,
			with_symbols: r.withSymbols,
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
		if (typeof args.folder === 'string' && args.folder.trim()) {
			const at = await this.locate({ folder: args.folder }, ctx, resolve);
			if (isRun(at)) {
				return at;
			}
			roots.push(at.root);
		} else {
			for (const f of ctx.allowedFolders.slice(0, OVERVIEW_MAX_FOLDERS)) {
				const g = await resolve(f, 'folder');
				if (!isRefusal(g) && !roots.includes(g.folder)) {
					roots.push(g.folder);
				}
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
		for (const root of roots) {
			const r = await node.findSymbol(await this.request(root), { name, kind, references });
			total += r.total;
			const prefix = roots.length > 1 ? `${root}/` : '';
			for (const h of r.hits) {
				definitions.push(`${prefix}${h.path}:${h.line}-${h.end}  ${h.kind} ${h.parent && h.kind !== 'impl' ? `${h.parent}.` : ''}${h.name}${h.text ? `  |  ${h.text}` : ''}`);
			}
			refs.push(...(r.references ?? []).map(l => `${prefix}${l}`));
		}
		if (definitions.length === 0) {
			return ok({ folders: roots, definitions: [], note: `No symbol named "${name}"${kind ? ` of kind ${kind}` : ''} is in the outlines. It may be defined in a way outlines do not cover (a property, a local variable, another language): search the text with anyagent_search_files.` });
		}
		return ok({
			folders: roots,
			definitions,
			...(total > definitions.length ? { note: `${total - definitions.length} more matches not shown: give a more exact name or a kind.` } : {}),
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
		const request = await this.request(at.root);
		if (!request.cacheDir) {
			return fail('Project notes are kept for a signed-in AnyAgent account, and nobody is signed in.');
		}
		const before = await this.readNotes(request.cacheDir);
		const change = changeProjectNotes(before, args, new Date().toISOString().slice(0, 10));
		if (!change.ok) {
			return fail(change.error);
		}
		await this.fileService.writeFile(URI.file(this.path.join(request.cacheDir, PROJECT_NOTES_FILE)), VSBuffer.fromString(formatProjectNotes(request.folder, change.notes)));
		return ok({ folder: request.folder, action: change.action, id: change.note.id, title: change.note.title, notes_in_folder: change.notes.length });
	}

	// ----- what the settings show -----

	private async statusOf(request: IProjectMapRequest, stats: IProjectMapStats | undefined, problem?: string): Promise<IProjectMapStatus> {
		const notes = (await this.readNotes(request.cacheDir)).length;
		return stats ? { state: 'ready', files: stats.files, outlined: stats.outlined, builtAt: stats.builtAt, notes } : { state: 'none', files: 0, outlined: 0, builtAt: 0, notes, ...(problem ? { problem } : {}) };
	}

	async status(folder: string, build = false): Promise<IProjectMapStatus> {
		const node = this.enabled() ? this.node() : undefined;
		if (!node) {
			return { state: 'unavailable', files: 0, outlined: 0, builtAt: 0, notes: 0, problem: this.enabled() ? NOT_AVAILABLE : TURNED_OFF };
		}
		const request = await this.request(folder);
		try {
			return this.statusOf(request, await node.stats(request) ?? (build ? await node.refresh(request) : undefined));
		} catch (err) {
			return this.statusOf(request, undefined, `The map could not be built. Original error: ${errText(err)}`);
		}
	}

	async rebuild(folder: string): Promise<IProjectMapStatus> {
		const node = this.enabled() ? this.node() : undefined;
		if (!node) {
			return this.status(folder);
		}
		const request = await this.request(folder);
		try {
			return this.statusOf(request, await node.refresh(request, { force: true }));
		} catch (err) {
			return this.statusOf(request, undefined, `The map could not be built. Original error: ${errText(err)}`);
		}
	}

	private async open(path: string): Promise<void> {
		await this.instantiationService.invokeFunction(a => a.get(IEditorService)).openEditor({ resource: URI.file(path), options: { pinned: true } });
	}

	async openMap(folder: string): Promise<string | undefined> {
		const node = this.enabled() ? this.node() : undefined;
		if (!node) {
			return this.enabled() ? NOT_AVAILABLE : TURNED_OFF;
		}
		try {
			const path = await node.writeSummary(await this.request(folder));
			if (!path) {
				return 'The map is kept for a signed-in AnyAgent account. Sign in to open it as a file.';
			}
			await this.open(path);
			return undefined;
		} catch (err) {
			return `The map could not be opened. Original error: ${errText(err)}`;
		}
	}

	async openNotes(folder: string): Promise<string | undefined> {
		try {
			const request = await this.request(folder);
			if (!request.cacheDir) {
				return 'Project notes are kept for a signed-in AnyAgent account. Sign in to use them.';
			}
			const uri = URI.file(this.path.join(request.cacheDir, PROJECT_NOTES_FILE));
			if (!(await this.fileService.exists(uri))) {
				await this.fileService.writeFile(uri, VSBuffer.fromString(formatProjectNotes(request.folder, [])));
			}
			await this.open(uri.fsPath);
			return undefined;
		} catch (err) {
			return `The notes could not be opened. Original error: ${errText(err)}`;
		}
	}
}
