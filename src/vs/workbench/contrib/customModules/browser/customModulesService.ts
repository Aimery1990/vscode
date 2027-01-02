/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { dirname } from '../../../../base/common/resources.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { INativeEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import {
	ICustomModule,
	ICompositeComponent,
	DEFAULT_STATUS_DEFINITIONS,
	getDefaultCustomModuleIconId,
	getDefaultCustomModuleColor
} from '../../entityPersistence/common/entityPersistence.js';
import { parseTemplateYaml, stringifyYaml } from '../common/templateYaml.js';
import { clashesWithBuiltInTicketType, getTemplateNameClashError, getTemplateNameClashMessage, isBuiltInTicketTypeName } from '../common/templateNameClash.js';
import { ICustomModulesChange, ICustomModulesService } from '../common/customModules.js';
import { CustomModuleSchemaEditorInput } from './customModuleSchemaEditorInput.js';
import { getAnyAgentGlobalFolders } from '../common/anyagentGlobalPaths.js';
import { recordDeletedGlobalTemplates } from '../common/deletedTemplates.js';
import { globalTemplateHistoryDir, ITemplateSavePlan, prepareTemplateSave, savedVersionHashOf, setTemplateSource, templateContentHash, templateHistoryDir, templateSourceOf } from '../common/templateVersions.js';
import { templateVersionOf } from '../common/templateSnapshot.js';
import { assertAnyAgentWriteAllowed, isAnyAgentWriteAllowed } from '../../accountManagement/common/anyagentIdentity.js';
import { isBuiltInCanvasTypeId, WORKFLOW_BUILT_IN_DESCRIPTION, getBuiltInCategoryMessage, getBuiltInTemplateDeleteMessage, isBuiltInTemplateCategory, isBuiltInTemplateId, isRetiredTemplateId, materializeBuiltInTemplates } from '../common/builtInTemplates.js';
import { EntityDetailEditorInput } from '../../workspacesExplorer/browser/entityDetailEditorInput.js';
import { accountStorageKey } from '../common/anyagentAccountData.js';
import { categoriesFromTemplates, storedCategories } from '../common/templateCategories.js';

/** Moved to `common/templateYaml.ts` (CI-84); re-exported for existing callers. */
export { stringifyYaml };

/** Plain JSON-like record used when sanitizing data before it is written to YAML. */
interface IPersistedRecord {
	[key: string]: unknown;
}

/** Editor panes (e.g. the entity detail editor) that can live-refresh a previewed module. */
interface IPreviewModuleRefreshable {
	refreshPreviewModule(mod: ICustomModule): Promise<void>;
}

function isPreviewModuleRefreshable(pane: unknown): pane is IPreviewModuleRefreshable {
	return !!pane && typeof (pane as Partial<IPreviewModuleRefreshable>).refreshPreviewModule === 'function';
}

export class CustomModulesService extends Disposable implements ICustomModulesService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeModules = this._register(new Emitter<ICustomModulesChange | void>());
	readonly onDidChangeModules: Event<ICustomModulesChange | void> = this._onDidChangeModules.event;

	private readonly defaultSystemModules: ICustomModule[] = [
		{ id: 'job', name: 'Job', icon: 'rocket', color: '#10b981', storageScope: 'global', description: 'System pre-configured Job module.' },
		{ id: 'project', name: 'Project', icon: 'project', color: '#6366f1', storageScope: 'global', description: 'System pre-configured Project module.' },
		{ id: 'task', name: 'Task', icon: 'checklist', color: '#3b82f6', storageScope: 'global', description: 'System pre-configured Task module.' },
		{ id: 'note', name: 'Note', icon: 'book', color: '#f59e0b', storageScope: 'global', description: 'System pre-configured Note module.' },
		{ id: 'workflow', name: 'Workflow', icon: 'github-action', color: '#8b5cf6', storageScope: 'global', description: 'System pre-configured Workflow module.' },
		{ id: 'case', name: 'Case', icon: 'beaker', color: '#ec4899', storageScope: 'global', description: 'System pre-configured Case module.' },
		{ id: 'issue', name: 'Issue', icon: 'bug', color: '#ef4444', storageScope: 'global', description: 'System pre-configured Issue module.' }
	];

	/** CI-112: per global template folder, the run that wrote the missing built-in templates (kept once it succeeded). */
	private readonly _builtInMaterialization = new Map<string, Promise<boolean>>();

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IStorageService private readonly storageService: IStorageService,
		@INativeEnvironmentService private readonly environmentService: INativeEnvironmentService,
		@INotificationService private readonly notificationService: INotificationService,
		@IWorkspacesExplorerService private readonly workspacesExplorerService: IWorkspacesExplorerService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IEditorService private readonly editorService: IEditorService,
		@IQuickInputService private readonly quickInputService: IQuickInputService
	) {
		super();
	}

	getSystemModules(): ICustomModule[] {
		return JSON.parse(JSON.stringify(this.defaultSystemModules));
	}

	public getGlobalEntityTypeDir(): URI {
		return getAnyAgentGlobalFolders(this.storageService, this.environmentService.userHome).entityType;
	}

	public getGlobalEntityComponentDir(): URI {
		return getAnyAgentGlobalFolders(this.storageService, this.environmentService.userHome).entityComponent;
	}

	/**
	 * CI-112: every built-in ticket type has a template in the global folder. A missing one is written (never over an
	 * existing file) the first time templates are read after the account is confirmed; a failed write is retried later.
	 */
	private async _ensureBuiltInTemplates(globalDir: URI): Promise<void> {
		if (!isAnyAgentWriteAllowed()) {
			return;
		}
		const key = globalDir.toString();
		let run = this._builtInMaterialization.get(key);
		if (!run) {
			run = (async () => {
				try {
					const result = await materializeBuiltInTemplates(this.fileService, globalDir);
					if (result.failed.length > 0) {
						console.warn(`[CustomModules] Could not write the built-in templates: ${result.failed.join(', ')}`);
					}
					return result.failed.length === 0;
				} catch (e) {
					console.warn('[CustomModules] Could not write the built-in templates:', e);
					return false;
				}
			})();
			this._builtInMaterialization.set(key, run);
		}
		if (!await run && this._builtInMaterialization.get(key) === run) {
			this._builtInMaterialization.delete(key);
		}
	}

	private async _resolveTargetWorkspaceUri(workspaceUri?: URI): Promise<URI | undefined> {
		if (workspaceUri) {
			return workspaceUri;
		}
		try {
			const workspaces = await this.workspacesExplorerService.getWorkspaces();
			const current = workspaces.find(w => w.isCurrent) || workspaces[0];
			return current?.uri;
		} catch {
			return undefined;
		}
	}

	private async _ensureDirExists(dirUri: URI): Promise<void> {
		const parts: URI[] = [];
		let curr = dirUri;
		while (curr.path && curr.path !== '/') {
			parts.push(curr);
			const parent = dirname(curr);
			if (parent.path === curr.path) { break; }
			curr = parent;
		}
		parts.reverse();
		for (const p of parts) {
			try {
				if (!await this.fileService.exists(p)) {
					await this.fileService.createFolder(p);
				}
			} catch (e) {
				console.error(`Failed to create directory part: ${p.toString()}`, e);
			}
		}
	}

	/**
	 * Reads and parses a YAML file. The parsed content is untrusted: callers must validate
	 * the shape (e.g. `mod && mod.id`) before relying on it.
	 */
	private async _readYamlFile<T>(uri: URI): Promise<T | null> {
		try {
			const content = await this.fileService.readFile(uri);
			return parseTemplateYaml(content.value.toString()) as T | null;
		} catch (e) {
			console.error(`Error reading YAML from ${uri.toString()}:`, e);
			return null;
		}
	}

	/** Writes the YAML file; a failure is shown as a notification and returned (CI-136: callers may report it). */
	private async _writeYamlFile(uri: URI, data: unknown): Promise<unknown | undefined> {
		try {
			const parentDir = dirname(uri);
			await this._ensureDirExists(parentDir);
			const yamlContent = stringifyYaml(data);
			await this.fileService.writeFile(uri, VSBuffer.fromString(yamlContent));
			return undefined;
		} catch (e) {
			console.error('Error writing YAML file:', e);
			this.notificationService.error(`Failed to write custom module YAML file: ${e}`);
			return e ?? new Error('unknown error');
		}
	}

	private _ensureUniqueFieldIds(mod: ICustomModule): void {
		if (!mod || !Array.isArray(mod.fields)) {
			return;
		}
		mod.fields = mod.fields.filter(f => f && typeof f === 'object' && !Array.isArray(f));
		const usedIds = new Set<string>();
		for (let idx = 0; idx < mod.fields.length; idx++) {
			const f = mod.fields[idx];
			if (!f || typeof f !== 'object') {
				continue;
			}
			const rawId = (f.id || '').trim();
			const rawIdLower = rawId.toLowerCase();
			if (rawId && !usedIds.has(rawIdLower)) {
				usedIds.add(rawIdLower);
				continue;
			}
			const baseSlug = ((f.label || f.type || `field_${idx + 1}`).toLowerCase().replace(/[^a-z0-9_-]/g, '_').replace(/^_+|_+$/g, '')) || `field_${idx + 1}`;
			let candidateId = baseSlug;
			let suffix = 2;
			while (usedIds.has(candidateId.toLowerCase())) {
				candidateId = `${baseSlug}_${suffix}`;
				suffix++;
			}
			f.id = candidateId;
			usedIds.add(candidateId.toLowerCase());
		}
	}

	private _sanitizeModuleForPersistence(mod: ICustomModule): IPersistedRecord {
		if (!mod || typeof mod !== 'object') {
			return mod;
		}
		const clone: IPersistedRecord = JSON.parse(JSON.stringify(mod));
		if (Array.isArray(clone.fields)) {
			const fields = clone.fields.filter((f: unknown): f is IPersistedRecord => !!f && typeof f === 'object' && !Array.isArray(f));
			clone.fields = fields;
			for (const f of fields) {
				delete f.lastSentPrompt;
				delete f.lastExecutionLog;
				delete f.lastExecutionOutput;
				delete f.lastExecutionStatus;
				delete f.lastExecutionDurationMs;
				delete f.lastStartedAt;
				delete f.lastExecutedAt;
				delete f.lastExecutionExitCode;
				delete f.lastAiAgentRun;
				delete f.lastPromptTurns;
				delete f.lastPromptCheck;
				delete f.pythonOutput;
				delete f.pythonResult;
				delete f.pythonStructuredData;
				delete f.structuredData;
				delete f.debugPromptOutput;
				delete f.debugSqlOutput;
				delete f.debugOutput;
				if (f.type === 'table' && f.tableDbEngine !== 'none' && f.tableDbPath && String(f.tableDbPath).trim()) {
					f.tableRows = [];
				}
			}
		}
		return clone;
	}

	private _stripModuleTransientMeta(mod: ICustomModule): IPersistedRecord {
		if (!mod || typeof mod !== 'object') {
			return mod;
		}
		const clone = this._sanitizeModuleForPersistence(mod);
		delete clone.updatedAt;
		delete clone.storageScope;
		// CI-84 / CI-87: the version and its hash are bookkeeping (set on save), not content
		delete clone.version;
		delete clone.versionHash;
		return clone;
	}

	/**
	 * The templates of a workspace. CI-84: a workspace's own copy of a template wins over the global one (new tickets,
	 * the template list); `preferGlobal` (the template designer and the AI template tools, which edit the global
	 * template) returns the global template instead when there is one. Every module carries where it was loaded
	 * from ({@link templateSourceOf}), so saving it writes back to the same file.
	 */
	async getCustomModules(workspaceUri?: URI, options?: { preferGlobal?: boolean }): Promise<ICustomModule[]> {
		const targetUri = await this._resolveTargetWorkspaceUri(workspaceUri);
		const workspaceIds = new Set<string>();
		const modulesMap = new Map<string, ICustomModule>();
		const pendingMigrations: { resource: URI; mod: ICustomModule }[] = [];

		try {
			const globalDir = this.getGlobalEntityTypeDir();
			await this._ensureBuiltInTemplates(globalDir);
			if (await this.fileService.exists(globalDir)) {
				const stat = await this.fileService.resolve(globalDir, { resolveMetadata: true });
				if (stat.children) {
					const sortedChildren = [...stat.children].sort((a, b) => a.name.localeCompare(b.name));
					for (const child of sortedChildren) {
						if (!child.isDirectory && (child.name.endsWith('.yaml') || child.name.endsWith('.yml'))) {
							try {
								const mod = await this._readYamlFile<ICustomModule>(child.resource);
								// CI-151: a leftover template of a retired type (e.g. the old "AI Agent") is not listed
								if (mod && mod.id && !isRetiredTemplateId(mod.id)) {
									if (typeof mod.description !== 'string') {
										mod.description = '';
									}
									if (typeof mod.prompt !== 'string') {
										mod.prompt = '';
									}
									this._ensureUniqueFieldIds(mod);
									mod.storageScope = 'global';
									if (typeof mod.updatedAt !== 'number' || !Number.isFinite(mod.updatedAt)) {
										mod.updatedAt = (typeof child.mtime === 'number' && child.mtime > 0) ? child.mtime : 0;
									}
									if (!mod.icon || !mod.color) {
										pendingMigrations.push({ resource: child.resource, mod });
									}
									setTemplateSource(mod, { kind: 'global', uri: child.resource });
									modulesMap.set(mod.id.toLowerCase(), mod);
								}
							} catch (fileErr) {
								console.error(`Error loading global module ${child.name}:`, fileErr);
							}
						}
					}
				}
			}
		} catch (e) {
			console.error('Error listing global entity types:', e);
		}

		// UI-158: skip a target without a file system provider (the template preview's virtual URI has no folders)
		if (targetUri && this.fileService.hasProvider(targetUri)) {
			const localDir = URI.joinPath(targetUri, '.agents', 'entity_type');
			const localDirPlural = URI.joinPath(targetUri, '.agents', 'entity_types');
			const parentLocalDir = URI.joinPath(dirname(targetUri), '.agents', 'entity_type');
			const checkDirs = [localDir, localDirPlural, parentLocalDir];

			for (const dir of checkDirs) {
				try {
					if (await this.fileService.exists(dir)) {
						const stat = await this.fileService.resolve(dir, { resolveMetadata: true });
						if (stat.children) {
							const sortedChildren = [...stat.children].sort((a, b) => a.name.localeCompare(b.name));
							for (const child of sortedChildren) {
								if (!child.isDirectory && (child.name.endsWith('.yaml') || child.name.endsWith('.yml'))) {
									try {
										const mod = await this._readYamlFile<ICustomModule>(child.resource);
										if (mod && mod.id && !isRetiredTemplateId(mod.id)) {
											const idLower = mod.id.toLowerCase();
											// CI-84: the first workspace copy found wins over the global template (unless preferGlobal)
											if (!workspaceIds.has(idLower) && (!modulesMap.has(idLower) || !options?.preferGlobal)) {
												workspaceIds.add(idLower);
												if (typeof mod.description !== 'string') {
													mod.description = '';
												}
												if (typeof mod.prompt !== 'string') {
													mod.prompt = '';
												}
												this._ensureUniqueFieldIds(mod);
												mod.storageScope = 'global';
												if (typeof mod.updatedAt !== 'number' || !Number.isFinite(mod.updatedAt)) {
													mod.updatedAt = (typeof child.mtime === 'number' && child.mtime > 0) ? child.mtime : 0;
												}
												if (!mod.icon || !mod.color) {
													pendingMigrations.push({ resource: child.resource, mod });
												}
												setTemplateSource(mod, { kind: 'workspace', uri: child.resource });
												modulesMap.set(idLower, mod);
											}
										}
									} catch (fileErr) {
										console.error(`Error loading local module ${child.name}:`, fileErr);
									}
								}
							}
						}
					}
				} catch (e) {
					console.error('Error listing local entity types:', e);
				}
			}
		}

		// One-time migration: ensure every loaded module has a permanently persisted icon and color in its YAML file
		if (pendingMigrations.length > 0) {
			const usedColors = new Set<string>();
			for (const m of modulesMap.values()) {
				if (m.icon && m.color) {
					usedColors.add(m.color.toLowerCase());
				}
			}
			for (const { resource, mod } of pendingMigrations) {
				const hadIcon = Boolean(mod.icon && String(mod.icon).trim());
				if (!hadIcon) {
					mod.icon = getDefaultCustomModuleIconId(mod.id);
				}
				const rawColor = (mod.color || '').trim();
				const isUnassignedLegacyDefault = !hadIcon && rawColor.toLowerCase() === '#38bdf8' && mod.id.toLowerCase() !== 'agent';
				if (!rawColor || isUnassignedLegacyDefault) {
					mod.color = getDefaultCustomModuleColor(mod.name || mod.id, usedColors);
				}
				usedColors.add(mod.color.toLowerCase());
				try {
					const toSave = this._sanitizeModuleForPersistence(mod);
					await this._writeYamlFile(resource, toSave);
				} catch (err) {
					console.error('Failed to persist initial icon/color migration:', err);
				}
			}
		}

		const result = Array.from(modulesMap.values());
		result.sort((a, b) => {
			const timeDiff = (b.updatedAt || 0) - (a.updatedAt || 0);
			if (timeDiff !== 0) {
				return timeDiff;
			}
			return (a.name || a.id).localeCompare(b.name || b.id);
		});
		return result;
	}

	/**
	 * "freestyle" is reserved for Freestyle tickets: returns the error for the first module that would be
	 * created with (or renamed to) a reserved id or name. A legacy template already stored with the same id
	 * and name is left alone so saving other changes keeps working.
	 */
	private async _findReservedTemplateNameError(modules: ICustomModule[], targetUri: URI | undefined): Promise<string | undefined> {
		const globalDir = this.getGlobalEntityTypeDir();
		for (const m of modules) {
			if (!clashesWithBuiltInTicketType(m)) {
				continue;
			}
			const filename = `${m.id}.yaml`;
			const candidates = [
				...(targetUri ? [URI.joinPath(targetUri, '.agents', 'entity_type', filename)] : []),
				URI.joinPath(globalDir, filename)
			];
			let existing: ICustomModule | null = null;
			for (const candidate of candidates) {
				try {
					if (await this.fileService.exists(candidate)) {
						existing = await this._readYamlFile<ICustomModule>(candidate);
						if (existing) {
							break;
						}
					}
				} catch { }
			}
			const error = getTemplateNameClashError(m, existing ? { id: m.id, name: typeof existing.name === 'string' ? existing.name : m.name } : undefined);
			if (error) {
				return error;
			}
		}
		return undefined;
	}

	/** CI-164: see ICustomModulesService.getTemplateSaveLocation. */
	async getTemplateSaveLocation(module: ICustomModule, workspaceUri?: URI): Promise<{ readonly file: URI; readonly historyDir: URI }> {
		return this._templateSaveLocation(module, await this._resolveTargetWorkspaceUri(workspaceUri), this.getGlobalEntityTypeDir());
	}

	/** The file a save writes a template to and its history folder (CI-84: a workspace copy is saved back to that copy). */
	private _templateSaveLocation(m: ICustomModule, targetUri: URI | undefined, globalDir: URI): { file: URI; historyDir: URI } {
		const filename = `${m.id}.yaml`;
		const source = templateSourceOf(m);
		const workspaceCopyFile = source?.kind === 'workspace' ? source.uri : undefined;
		if (workspaceCopyFile) {
			return { file: workspaceCopyFile, historyDir: templateHistoryDir(dirname(dirname(dirname(workspaceCopyFile))), m.id) };
		}
		if (m.storageScope === 'workspace' && targetUri) {
			return { file: URI.joinPath(targetUri, '.agents', 'entity_type', filename), historyDir: templateHistoryDir(targetUri, m.id) };
		}
		return { file: URI.joinPath(globalDir, filename), historyDir: globalTemplateHistoryDir(globalDir, m.id) };
	}

	/**
	 * Saves the templates. CI-87: `autoSave` (the designer persisting each edit) keeps every template's version and
	 * writes no history entry; any other save is explicit and makes a new version when the content differs from the
	 * last versioned content.
	 */
	async saveCustomModules(modules: ICustomModule[], workspaceUri?: URI, options?: { autoSave?: boolean; throwOnError?: boolean }): Promise<void> {
		// CI-136: a template file that could not be written (the user sees a notification either way); with throwOnError
		// (the AI tools) the call fails with these, so a tool never reports a save that did not happen
		const failures: string[] = [];
		const write = async (uri: URI, data: unknown) => {
			const err = await this._writeYamlFile(uri, data);
			if (err) {
				failures.push(`${uri.fsPath}: ${(err as Error)?.message ?? String(err)}`);
			}
		};
		// UI-40: no template change before the signed-in account is confirmed (callers get the error)
		assertAnyAgentWriteAllowed();
		const targetUri = await this._resolveTargetWorkspaceUri(workspaceUri);
		// Checked before anything is written or deleted; callers (UI and AI tools) get the error
		const reservedNameError = await this._findReservedTemplateNameError(modules, targetUri);
		if (reservedNameError) {
			this.notificationService.error(reservedNameError);
			throw new Error(reservedNameError);
		}
		try {
			const globalDir = this.getGlobalEntityTypeDir();
			const activeIdsLower = new Set(modules.map(m => m.id.toLowerCase()));
			let anyChanged = false;
			const changedIds: string[] = [];

			try {
				if (await this.fileService.exists(globalDir)) {
					const stat = await this.fileService.resolve(globalDir);
					if (stat.children) {
						for (const child of stat.children) {
							// UI-203: only template files; other files there (e.g. .deleted_templates.json, UI-95) and folders are never deleted
							if (child.isDirectory || !/\.ya?ml$/i.test(child.name)) {
								continue;
							}
							const id = child.name.replace(/\.yaml$|\.yml$/i, '').toLowerCase();
							// CI-112: built-in templates are never deleted (also when a caller's list leaves them out);
							// CI-151: neither is a leftover template of a retired type (it is not listed, so never in the list)
							if (!activeIdsLower.has(id) && !isBuiltInTemplateId(id) && !isRetiredTemplateId(id)) {
								await this.fileService.del(child.resource);
								anyChanged = true;
								changedIds.push(id);
							}
						}
					}
				}
			} catch { }

			if (targetUri) {
				const localDir = URI.joinPath(targetUri, '.agents', 'entity_type');
				try {
					if (await this.fileService.exists(localDir)) {
						const stat = await this.fileService.resolve(localDir);
						if (stat.children) {
							for (const child of stat.children) {
								if (child.isDirectory || !/\.ya?ml$/i.test(child.name)) {
									continue;
								}
								const id = child.name.replace(/\.yaml$|\.yml$/i, '').toLowerCase();
								// CI-112 / CI-151: built-in templates and leftovers of retired types are never deleted
								if (!activeIdsLower.has(id) && !isBuiltInTemplateId(id) && !isRetiredTemplateId(id)) {
									await this.fileService.del(child.resource);
									anyChanged = true;
									changedIds.push(id);
								}
							}
						}
					}
				} catch { }
			}

			for (const m of modules) {
				this._ensureUniqueFieldIds(m);
				if (!m.icon) {
					m.icon = getDefaultCustomModuleIconId(m.id);
				}
				if (!m.color) {
					m.color = getDefaultCustomModuleColor(m.name || m.id);
				}
				const filename = `${m.id}.yaml`;
				// CI-84: a module loaded from a workspace copy is saved back to that copy (never to the global template)
				const source = templateSourceOf(m);
				const workspaceCopyFile = source?.kind === 'workspace' ? source.uri : undefined;
				const { file: primaryFile, historyDir } = this._templateSaveLocation(m, targetUri, globalDir);

				let existingMod: ICustomModule | null = null;
				if (await this.fileService.exists(primaryFile)) {
					existingMod = await this._readYamlFile<ICustomModule>(primaryFile);
				}

				// CI-84 / CI-87: the version follows the last versioned content; auto-saves never make a version
				let plan: ITemplateSavePlan;
				try {
					plan = await prepareTemplateSave(this.fileService, historyDir, primaryFile, existingMod, m, !!options?.autoSave);
				} catch (err) {
					console.error('Failed to keep the template history:', err);
					plan = { version: existingMod ? templateVersionOf(existingMod) : templateVersionOf(m), versionHash: existingMod ? savedVersionHashOf(existingMod) : templateContentHash(m), bumped: false, unsaved: !!options?.autoSave };
				}
				m.version = plan.version;
				m.versionHash = plan.versionHash;
				if (existingMod && typeof existingMod.basedOnGlobalVersion === 'number' && m.basedOnGlobalVersion === undefined) {
					m.basedOnGlobalVersion = existingMod.basedOnGlobalVersion;
				}
				if (existingMod && typeof existingMod.basedOnGlobalHash === 'string' && m.basedOnGlobalHash === undefined) {
					m.basedOnGlobalHash = existingMod.basedOnGlobalHash;
				}

				const isContentChanged = !existingMod || plan.bumped || existingMod.versionHash !== plan.versionHash ||
					JSON.stringify(this._stripModuleTransientMeta(m)) !== JSON.stringify(this._stripModuleTransientMeta(existingMod));

				if (!isContentChanged) {
					if (existingMod && typeof existingMod.updatedAt === 'number') {
						m.updatedAt = existingMod.updatedAt;
					}
					continue;
				}

				anyChanged = true;
				changedIds.push(m.id.toLowerCase());
				m.updatedAt = Date.now();

				const fileData = this._sanitizeModuleForPersistence(m);
				delete fileData.storageScope;

				if (workspaceCopyFile) {
					await write(workspaceCopyFile, { ...fileData, storageScope: 'workspace' });
				} else if (m.storageScope === 'global') {
					// CI-84: saving the global template no longer overwrites the workspace copies; a workspace on an older
					// global version sees the hint in the new-ticket picker and decides itself
					await write(URI.joinPath(globalDir, filename), { ...fileData, storageScope: 'global' });
				} else if (targetUri) {
					const localFile = URI.joinPath(targetUri, '.agents', 'entity_type', filename);
					await write(localFile, { ...fileData, storageScope: 'workspace' });
				} else {
					const globalFile = URI.joinPath(globalDir, filename);
					await write(globalFile, { ...fileData, storageScope: 'global' });
				}
			}

			// Always notify listeners (such as CustomModulesPane) when saveCustomModules is called,
			// even if auto-persist already wrote the identical content moments earlier (UI-265: they are told that nothing changed).
			this._onDidChangeModules.fire({ templates: changedIds });
		} catch (e) {
			console.error('Error in saveCustomModules:', e);
			this.notificationService.error(`Failed to save custom modules: ${e}`);
			failures.push((e as Error)?.message ?? String(e));
		}
		if (options?.throwOnError && failures.length > 0) {
			throw new Error(`The template file was not saved: ${failures.join('; ')}`);
		}
	}

	async deleteCustomModule(moduleId: string, workspaceUri?: URI): Promise<URI[]> {
		// UI-40: no template change before the signed-in account is confirmed (callers get the error)
		assertAnyAgentWriteAllowed();
		// CI-112: the template of a built-in ticket type cannot be deleted (callers, incl. the AI tools, get the error)
		if (isBuiltInTemplateId(moduleId)) {
			throw new Error(getBuiltInTemplateDeleteMessage(moduleId));
		}
		// CI-124: one scope only. No workspace: the global template; a workspace: that workspace's own copy. Other
		// workspaces' copies (the backup of their tickets) and ticket folders are never touched.
		const files = await this._templateFilesIn(this.templateDeleteDirs(workspaceUri), moduleId);
		const deleted: URI[] = [];
		const records: { id: string; name?: string }[] = [];
		for (const file of files) {
			let mod: ICustomModule | null = null;
			try {
				mod = await this._readYamlFile<ICustomModule>(file);
			} catch { }
			await this.fileService.del(file);
			deleted.push(file);
			records.push({ id: typeof mod?.id === 'string' && mod.id.trim() ? mod.id : moduleId, name: typeof mod?.name === 'string' ? mod.name : undefined });
		}
		// UI-95 / CI-124-T: remember the global deletion (the new-ticket picker marks the workspace copies still in use)
		if (!workspaceUri && records.length > 0) {
			try {
				await recordDeletedGlobalTemplates(this.fileService, this.getGlobalEntityTypeDir(), [records[0]]);
			} catch (e) {
				console.error('Failed to record the deleted global template:', e);
			}
		}
		this._onDidChangeModules.fire({ templates: [moduleId.toLowerCase()] });
		return deleted;
	}

	templateDeleteDirs(workspaceUri?: URI): URI[] {
		return workspaceUri
			? [URI.joinPath(workspaceUri, '.agents', 'entity_type'), URI.joinPath(workspaceUri, '.agents', 'entity_types')]
			: [this.getGlobalEntityTypeDir()];
	}

	async findCustomModuleFiles(moduleId: string): Promise<URI[]> {
		const dirs: URI[] = [this.getGlobalEntityTypeDir()];
		try {
			for (const ws of await this.workspacesExplorerService.getWorkspaces()) {
				dirs.push(URI.joinPath(ws.uri, '.agents', 'entity_type'), URI.joinPath(ws.uri, '.agents', 'entity_types'));
			}
		} catch { }
		return this._templateFilesIn(dirs, moduleId);
	}

	/** The template files named `<moduleId>.yaml`/`.yml` (case-insensitive) directly in these folders, each once. */
	private async _templateFilesIn(dirs: URI[], moduleId: string): Promise<URI[]> {
		const idLower = moduleId.toLowerCase();
		const found = new Map<string, URI>();
		for (const dir of dirs) {
			try {
				if (!await this.fileService.exists(dir)) {
					continue;
				}
				const stat = await this.fileService.resolve(dir);
				for (const child of stat.children ?? []) {
					if (!child.isDirectory && /\.ya?ml$/i.test(child.name) && child.name.replace(/\.ya?ml$/i, '').toLowerCase() === idLower) {
						found.set(child.resource.toString(), child.resource);
					}
				}
			} catch { }
		}
		return [...found.values()];
	}

	/**
	 * CI-245 (ANYAG-1005): the one list of template categories, kept in storage (its order is the pane's order). A
	 * template's `category` only says which listed category it is in (a name not in the list: the template is
	 * uncategorized), so a deleted category never comes back from a template that still has its name. Only when the list
	 * was never stored (a profile from before) is it made once from the templates' categories.
	 */
	private get _categoriesKey(): string {
		return accountStorageKey('customModules.categories', this.storageService);
	}

	private _storeCategories(categories: readonly string[]): void {
		this.storageService.store(this._categoriesKey, JSON.stringify(categories), StorageScope.PROFILE, StorageTarget.USER);
	}

	async getCategories(): Promise<string[]> {
		const raw = this.storageService.get(this._categoriesKey, StorageScope.PROFILE);
		if (raw === undefined) {
			const adopted = categoriesFromTemplates(await this.getCustomModules());
			if (adopted.length) {
				this._storeCategories(adopted);
			}
			return adopted;
		}
		return storedCategories(raw);
	}

	async addCategory(category: string): Promise<void> {
		const trimmed = (category || '').trim();
		if (!trimmed) { return; }
		if (isBuiltInTemplateCategory(trimmed)) {
			this.notificationService.error(getBuiltInCategoryMessage());
			return;
		}
		const categories = await this.getCategories();
		if (!categories.some(c => c.toLowerCase() === trimmed.toLowerCase())) {
			categories.push(trimmed);
			this._storeCategories(categories);
			this._onDidChangeModules.fire();
		}
	}

	async deleteCategory(category: string): Promise<void> {
		const trimmed = (category || '').trim();
		if (!trimmed) { return; }
		const categories = await this.getCategories();
		this._storeCategories(categories.filter(c => c.toLowerCase() !== trimmed.toLowerCase()));

		// the templates' names are cleared too (tidy files); a template missed here is uncategorized all the same
		const modules = await this.getCustomModules();
		let changed = false;
		for (const m of modules) {
			if (typeof m.category === 'string' && m.category.trim().toLowerCase() === trimmed.toLowerCase()) {
				delete m.category;
				changed = true;
			}
		}
		if (changed) {
			await this.saveCustomModules(modules);
		} else {
			this._onDidChangeModules.fire();
		}
	}

	async renameCategory(oldName: string, newName: string): Promise<void> {
		const o = (oldName || '').trim();
		const n = (newName || '').trim();
		if (!o || !n || o === n) { return; }
		if (isBuiltInTemplateCategory(o) || isBuiltInTemplateCategory(n)) {
			this.notificationService.error(getBuiltInCategoryMessage());
			return;
		}

		const categories = (await this.getCategories()).map(c => c.toLowerCase() === o.toLowerCase() ? n : c);
		this._storeCategories(categories.filter((c, i) => categories.findIndex(x => x.toLowerCase() === c.toLowerCase()) === i));

		const modules = await this.getCustomModules();
		let changed = false;
		for (const m of modules) {
			if (typeof m.category === 'string' && m.category.trim().toLowerCase() === o.toLowerCase()) {
				m.category = n;
				changed = true;
			}
		}
		if (changed) {
			await this.saveCustomModules(modules);
		} else {
			this._onDidChangeModules.fire();
		}
	}

	async setModuleCategory(moduleId: string, category?: string): Promise<void> {
		const cat = category?.trim() || undefined;
		// CI-112: built-in templates always stay in the "Built-in" category; no user template moves into it
		if (isBuiltInTemplateId(moduleId)) {
			return;
		}
		if (isBuiltInTemplateCategory(cat)) {
			this.notificationService.error(getBuiltInCategoryMessage());
			return;
		}
		const modules = await this.getCustomModules();
		const mod = modules.find(m => m.id.toLowerCase() === moduleId.toLowerCase());
		if (mod) {
			mod.category = cat;
			if (cat) {
				await this.addCategory(cat);
			}
			await this.saveCustomModules(modules);
		}
	}

	async getCompositeComponents(workspaceUri?: URI): Promise<ICompositeComponent[]> {
		const targetUri = await this._resolveTargetWorkspaceUri(workspaceUri);
		const componentsMap = new Map<string, ICompositeComponent>();

		try {
			const globalDir = this.getGlobalEntityComponentDir();
			if (await this.fileService.exists(globalDir)) {
				const stat = await this.fileService.resolve(globalDir);
				if (stat.children) {
					for (const child of stat.children) {
						if (!child.isDirectory && (child.name.endsWith('.yaml') || child.name.endsWith('.yml'))) {
							const comp = await this._readYamlFile<ICompositeComponent>(child.resource);
							if (comp && comp.id) {
								comp.storageScope = 'global';
								componentsMap.set(comp.id, comp);
							}
						}
					}
				}
			}
		} catch (e) {
			console.error('Error listing global entity components:', e);
		}

		// UI-158: a template preview page passes its virtual `vscode-custom-module-preview:` URI, which has no folders (and
		// no file system provider): skip the local lookup instead of logging an ENOPRO error on every preview
		if (targetUri && this.fileService.hasProvider(targetUri)) {
			const localDir = URI.joinPath(targetUri, '.agents', 'entity_component');
			const localDirPlural = URI.joinPath(targetUri, '.agents', 'entity_components');
			const parentLocalDir = URI.joinPath(dirname(targetUri), '.agents', 'entity_component');
			const checkDirs = [localDir, localDirPlural, parentLocalDir];

			for (const dir of checkDirs) {
				try {
					if (await this.fileService.exists(dir)) {
						const stat = await this.fileService.resolve(dir);
						if (stat.children) {
							for (const child of stat.children) {
								if (!child.isDirectory && (child.name.endsWith('.yaml') || child.name.endsWith('.yml'))) {
									const comp = await this._readYamlFile<ICompositeComponent>(child.resource);
									if (comp && comp.id) {
										if (!comp.storageScope) { comp.storageScope = 'workspace'; }
										componentsMap.set(comp.id, comp);
									}
								}
							}
						}
					}
				} catch (e) {
					console.error('Error listing local entity components:', e);
				}
			}
		}

		return Array.from(componentsMap.values());
	}

	async saveCompositeComponent(component: ICompositeComponent, workspaceUri?: URI): Promise<void> {
		// UI-40: no template change before the signed-in account is confirmed (callers get the error)
		assertAnyAgentWriteAllowed();
		const targetUri = await this._resolveTargetWorkspaceUri(workspaceUri);
		try {
			const globalDir = this.getGlobalEntityComponentDir();
			const filename = `${component.id}.yaml`;

			if (component.storageScope === 'workspace' && targetUri) {
				const localDir = URI.joinPath(targetUri, '.agents', 'entity_component');
				await this._writeYamlFile(URI.joinPath(localDir, filename), component);
			} else {
				await this._writeYamlFile(URI.joinPath(globalDir, filename), { ...component, storageScope: 'global' });
			}

			this._onDidChangeModules.fire();
		} catch (e) {
			console.error('Error in saveCompositeComponent:', e);
			this.notificationService.error(`Failed to save composite class: ${e}`);
		}
	}

	async deleteCompositeComponent(component: ICompositeComponent, workspaceUri?: URI): Promise<void> {
		// UI-40: no template change before the signed-in account is confirmed (callers get the error)
		assertAnyAgentWriteAllowed();
		const targetUri = await this._resolveTargetWorkspaceUri(workspaceUri);
		try {
			const globalDir = this.getGlobalEntityComponentDir();
			const filename = `${component.id}.yaml`;

			const globalFile = URI.joinPath(globalDir, filename);
			if (await this.fileService.exists(globalFile)) {
				await this.fileService.del(globalFile);
			}
			if (targetUri) {
				const localFile = URI.joinPath(targetUri, '.agents', 'entity_component', filename);
				if (await this.fileService.exists(localFile)) {
					await this.fileService.del(localFile);
				}
			}

			this._onDidChangeModules.fire();
		} catch (e) {
			console.error('Error in deleteCompositeComponent:', e);
		}
	}

	async openSchemaDesigner(options?: { targetModuleId?: string; workspaceUri?: URI; onUpdate?: () => void }): Promise<void> {
		const targetUri = await this._resolveTargetWorkspaceUri(options?.workspaceUri);

		let targetModuleId = options?.targetModuleId;
		let targetModuleName = '';
		let createdDraftModule: ICustomModule | undefined;

		if (targetModuleId && isBuiltInCanvasTypeId(targetModuleId)) {
			// CI-228: Workflow has no template (its canvas is the definition): never open a designer on a made-up one
			this.notificationService.info(WORKFLOW_BUILT_IN_DESCRIPTION);
			return;
		}
		if (targetModuleId) {
			const allMods = await this.getCustomModules(targetUri);
			const found = allMods.find(m => m.id.toLowerCase() === targetModuleId!.toLowerCase());
			if (found) {
				targetModuleName = found.name;
			} else {
				if (isBuiltInTicketTypeName(targetModuleId)) {
					// Opening the designer on an unknown id would create that template
					this.notificationService.error(getTemplateNameClashMessage(targetModuleId));
					return;
				}
				targetModuleName = targetModuleId;
			}
		} else {
			// Creating a new module: only ask for module name via quick input
			const enteredName = await this.quickInputService.input({
				prompt: 'Enter new custom module name',
				placeHolder: 'e.g. Test, Release, Bug, Feature...',
				validateInput: async value => {
					const trimmed = value.trim();
					const candidateId = trimmed.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
					return clashesWithBuiltInTicketType({ id: candidateId, name: trimmed }) ? getTemplateNameClashMessage(trimmed) : undefined;
				}
			});
			if (!enteredName || !enteredName.trim()) {
				return;
			}
			targetModuleName = enteredName.trim();
			targetModuleId = targetModuleName.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
			if (clashesWithBuiltInTicketType({ id: targetModuleId, name: targetModuleName })) {
				this.notificationService.error(getTemplateNameClashMessage(targetModuleName));
				return;
			}

			const allMods = await this.getCustomModules(targetUri);
			const existing = allMods.find(m => m.id.toLowerCase() === targetModuleId!.toLowerCase());
			if (!existing) {
				const usedColors = new Set(allMods.map(m => (m.color || '').toLowerCase()).filter(Boolean));
				createdDraftModule = {
					id: targetModuleId,
					name: targetModuleName,
					icon: getDefaultCustomModuleIconId(targetModuleId),
					color: getDefaultCustomModuleColor(targetModuleName, usedColors),
					storageScope: 'global',
					description: '',
					prompt: '',
					isDeprecated: false,
					fields: [
						{ id: 'title', label: 'Title', type: 'text', required: true }
					],
					statuses: JSON.parse(JSON.stringify(DEFAULT_STATUS_DEFINITIONS))
				};
				allMods.push(createdDraftModule);
				await this.saveCustomModules(allMods, targetUri);
			}
		}

		const editorInput = this.instantiationService.createInstance(
			CustomModuleSchemaEditorInput,
			targetModuleId,
			targetModuleName,
			targetUri
		);
		if (createdDraftModule) {
			editorInput.draftModule = JSON.parse(JSON.stringify(createdDraftModule));
		}

		await this.editorService.openEditor(editorInput, { pinned: true });

		if (options?.onUpdate) {
			options.onUpdate();
		}
	}

	async openModuleTicketPreview(moduleOrId: string | ICustomModule, workspaceUri?: URI): Promise<void> {
		const targetUri = await this._resolveTargetWorkspaceUri(workspaceUri);
		let resolvedModule: ICustomModule | undefined;

		if (typeof moduleOrId === 'string') {
			const allMods = await this.getCustomModules(targetUri);
			resolvedModule = allMods.find(m => m.id.toLowerCase() === moduleOrId.toLowerCase());
			if (!resolvedModule) {
				const sysMods = this.getSystemModules();
				resolvedModule = sysMods.find(m => m.id.toLowerCase() === moduleOrId.toLowerCase());
			}
		} else {
			resolvedModule = moduleOrId;
		}

		if (!resolvedModule) {
			this.notificationService.warn('Could not locate template module to preview.');
			return;
		}

		const clonedMod: ICustomModule = JSON.parse(JSON.stringify(resolvedModule));
		this._ensureUniqueFieldIds(clonedMod);
		const previewUri = URI.from({
			scheme: 'vscode-custom-module-preview',
			path: `/${encodeURIComponent(clonedMod.id || 'preview')}`
		});

		const existingInput = this.editorService.editors.find(
			ed => ed instanceof EntityDetailEditorInput &&
				ed.previewModule &&
				String(ed.previewModule.id || '').toLowerCase() === String(clonedMod.id || '').toLowerCase()
		) as EntityDetailEditorInput | undefined;

		if (existingInput) {
			existingInput.updatePreviewModule(clonedMod);
			const pane = await this.editorService.openEditor(existingInput, { pinned: true });
			if (isPreviewModuleRefreshable(pane)) {
				await pane.refreshPreviewModule(clonedMod);
			}
			return;
		}

		const previewInput = new EntityDetailEditorInput(
			previewUri,
			clonedMod.name || clonedMod.id,
			false,
			clonedMod
		);
		await this.editorService.openEditor(previewInput, { pinned: true });
	}
}

