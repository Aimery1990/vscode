/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAnyAgentIdentityService } from '../../accountManagement/common/anyagentIdentity.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { env } from '../../../../base/common/process.js';
import { dirname, isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { FileChangeType, IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { AGENT_CENTRAL_SESSIONS_STORAGE_KEY, parseSavedSessions } from '../../centeredChat/common/agentCentralSessions.js';
import { expandHomePath, getAnyAgentGlobalFolders, isAcceptableGlobalPath } from '../../customModules/common/anyagentGlobalPaths.js';
import { BUILT_IN_TEMPLATE_IDS } from '../../customModules/common/builtInTemplates.js';
import { ICustomModulesService } from '../../customModules/common/customModules.js';
import { IWorkflowsManagerService } from '../../workflowsManager/common/workflowsManager.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import {
	canvasUsesComponent, decideFirstRunOrigin, fieldsUseComponent, IFirstRunSignals, IInstalledFile, IMarketItemRef, initialInstalledFile, MARKET_INSTALLED_FILE, MARKET_ROOT_ENV,
	MARKET_SUBFOLDER, MarketFirstRunOrigin, MarketInstallSource, marketInstalledState, parseInstalledFile, serializeInstalledFile, setMarketInstaller, withInstalled, withNewDefaultComponents, withoutInstalled
} from '../common/marketInstalled.js';
import { IMarketComponentUsage, IMarketInstallService } from '../common/marketInstallService.js';
import { accountStorageKey } from '../../customModules/common/anyagentAccountData.js';

/** How long the first run waits for the Workspaces list before it counts the computer as an existing user. */
const WORKSPACES_WAIT_MS = 8000;

/**
 * UI-153 (ANYAG-0755): reads and writes `<AnyAgent global folder>/market/installed.json` (default
 * `~/.anyagent/market/installed.json`; ANYAGENT_MARKET_ROOT replaces the folder for tests) and keeps
 * `marketInstalledState` up to date, also when another window changes the file.
 */
export class MarketInstallService extends Disposable implements IMarketInstallService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private _file: IInstalledFile | undefined;
	private _loading: Promise<void> | undefined;
	/** Writes run one after the other (read the newest file, change it, write it). */
	private _queue: Promise<unknown> = Promise.resolve();

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IStorageService private readonly storageService: IStorageService,
		@IPathService private readonly pathService: IPathService,
		@IWorkspacesExplorerService private readonly workspacesExplorerService: IWorkspacesExplorerService,
		@ICustomModulesService private readonly customModulesService: ICustomModulesService,
		@IWorkflowsManagerService private readonly workflowsManagerService: IWorkflowsManagerService,
		@IAnyAgentIdentityService private readonly identityService: IAnyAgentIdentityService,
	) {
		super();
		this._register(marketInstalledState.onDidChange(() => this._onDidChange.fire()));
		setMarketInstaller({ install: (refs, by) => this.install(refs, by) });
		this._register({ dispose: () => setMarketInstaller(undefined) });
		void this.whenLoaded();
	}

	get origin(): MarketFirstRunOrigin | undefined {
		return this._file?.origin;
	}

	marketFolder(): URI {
		const userHome = this.pathService.userHome({ preferLocal: true });
		const override = (env[MARKET_ROOT_ENV] || '').trim();
		if (override && isAcceptableGlobalPath(override)) {
			return URI.file(expandHomePath(override, userHome.fsPath));
		}
		return URI.joinPath(getAnyAgentGlobalFolders(this.storageService, userHome).root, MARKET_SUBFOLDER);
	}

	installedFile(): URI {
		return URI.joinPath(this.marketFolder(), MARKET_INSTALLED_FILE);
	}

	whenLoaded(): Promise<void> {
		if (!this._loading) {
			this._loading = this._load().catch(err => {
				// the file could not be read or written: every App stays installed (nothing is hidden by mistake)
				console.error('[Market] could not load the installed Apps:', err);
			});
		}
		return this._loading;
	}

	isInstalled(ref: IMarketItemRef): boolean {
		return marketInstalledState.isInstalled(ref.kind, ref.id);
	}

	private async _load(): Promise<void> {
		const file = this.installedFile();
		const existing = await this._read(file);
		if (existing) {
			this._apply(existing);
			// CI-179: components added to the app since this list was written (e.g. Schedule) are installed once
			if (withNewDefaultComponents(existing) !== existing) {
				void this.identityService.whenSignedIn()
					.then(() => this._store.isDisposed ? undefined : this._change(f => ({ next: f, result: undefined })))
					.catch(err => console.error('[Market] could not add the new components to the installed Apps:', err));
			}
		} else {
			const origin = decideFirstRunOrigin(await this._firstRunSignals());
			const created = initialInstalledFile(origin);
			// another window may have written it meanwhile: never overwrite a list that exists
			const again = await this._read(file);
			if (again) {
				this._apply(again);
			} else {
				// the decision counts at once; the file is written once the signed-in account is confirmed (AnyAgent
				// refuses data writes before that, e.g. in the first seconds after a start)
				this._apply(created);
				void this._writeFirstListWhenSignedIn(file, created);
			}
		}
		this._watch(file);
	}

	private _watch(file: URI): void {
		const folder = dirname(file);
		this._register(this.fileService.watch(folder));
		this._register(this.fileService.onDidFilesChange(e => {
			if (e.contains(file, FileChangeType.UPDATED, FileChangeType.ADDED)) {
				void this._read(file).then(next => { if (next) { this._apply(next); } });
			}
		}));
	}

	private _apply(file: IInstalledFile): void {
		file = withNewDefaultComponents(file);
		this._file = file;
		marketInstalledState.set(file);
	}

	private async _read(file: URI): Promise<IInstalledFile | undefined> {
		try {
			if (!(await this.fileService.exists(file))) {
				return undefined;
			}
			return parseInstalledFile((await this.fileService.readFile(file)).value.toString());
		} catch {
			return undefined;
		}
	}

	private async _writeFirstListWhenSignedIn(file: URI, created: IInstalledFile): Promise<void> {
		await this.identityService.whenSignedIn();
		if (this._store.isDisposed || await this._read(file)) {
			return; // gone, or another window / a Get / Delete wrote it meanwhile
		}
		await this._write(file, this._file ?? created).catch(err => console.error('[Market] could not save the installed Apps:', err));
	}

	private async _write(file: URI, content: IInstalledFile): Promise<void> {
		await this.fileService.createFolder(dirname(file)).catch(() => { /* exists */ });
		await this.fileService.writeFile(file, VSBuffer.fromString(serializeInstalledFile(content)));
	}

	/** Reads the newest file, changes it and writes it (one change at a time). */
	private _change<T>(change: (file: IInstalledFile) => { next: IInstalledFile; result: T }): Promise<T> {
		const run = async () => {
			await this.whenLoaded();
			const target = this.installedFile();
			const read = (await this._read(target)) ?? this._file ?? initialInstalledFile('existing-user');
			// CI-179: the newest list, with the components added to the app since it was written
			const current = withNewDefaultComponents(read);
			const { next, result } = change(current);
			if (next !== read) {
				await this._write(target, next);
			}
			this._apply(next);
			return result;
		};
		const p = this._queue.then(run, run);
		this._queue = p.catch(() => undefined);
		return p;
	}

	install(refs: readonly IMarketItemRef[], by: MarketInstallSource): Promise<IMarketItemRef[]> {
		return this._change(file => {
			const have = new Set(file.installed.map(e => `${e.kind}:${e.id}`));
			const added = refs.filter((r, i) => !have.has(`${r.kind}:${r.id}`) && refs.findIndex(x => x.kind === r.kind && x.id === r.id) === i);
			return { next: withInstalled(file, added, by), result: added };
		});
	}

	uninstall(ref: IMarketItemRef): Promise<boolean> {
		return this._change(file => {
			const next = withoutInstalled(file, ref);
			return { next, result: next !== file };
		});
	}

	private async _firstRunSignals(): Promise<IFirstRunSignals> {
		let workspaces: number | undefined;
		try {
			const list = await Promise.race([
				this.workspacesExplorerService.getWorkspaces(),
				new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), WORKSPACES_WAIT_MS))
			]);
			workspaces = list ? list.length : undefined;
		} catch {
			workspaces = undefined;
		}
		const folders = getAnyAgentGlobalFolders(this.storageService, this.pathService.userHome({ preferLocal: true }));
		const builtIn = new Set(BUILT_IN_TEMPLATE_IDS.map(id => id.toLowerCase()));
		const children = async (folder: URI) => {
			try {
				return (await this.fileService.resolve(folder)).children ?? [];
			} catch {
				return [];
			}
		};
		const userTemplates = (await children(folders.entityType)).filter(c => !c.isDirectory && /\.ya?ml$/i.test(c.name) && !builtIn.has(c.name.replace(/\.ya?ml$/i, '').toLowerCase())).length;
		const globalWorkflows = (await children(folders.workflows)).filter(c => !c.name.startsWith('.')).length;
		const hasChats = parseSavedSessions(this.storageService.get(accountStorageKey(AGENT_CENTRAL_SESSIONS_STORAGE_KEY, this.storageService), StorageScope.PROFILE, '[]')).length > 0;
		return { workspaces, userTemplates, globalWorkflows, hasChats };
	}

	async componentUsage(type: string): Promise<IMarketComponentUsage> {
		const want = type.trim().toLowerCase();
		const templates = new Map<string, string>();
		const addTemplates = (modules: readonly { id: string; name: string; fields?: readonly { type?: unknown }[]; isDeprecated?: boolean }[]) => {
			for (const m of modules) {
				if (fieldsUseComponent(m.fields, want) && !templates.has(m.id.toLowerCase())) {
					templates.set(m.id.toLowerCase(), m.name || m.id);
				}
			}
		};
		try {
			addTemplates(await this.customModulesService.getCustomModules());
		} catch { /* none */ }
		let workspaces: { uri: URI }[] = [];
		try {
			workspaces = await this.workspacesExplorerService.getWorkspaces();
		} catch { /* none */ }
		for (const ws of workspaces) {
			try {
				addTemplates(await this.customModulesService.getCustomModules(ws.uri));
			} catch { /* skip */ }
		}
		const workflows: string[] = [];
		let items: { id: string; title?: string; name: string; isMissing: boolean }[] = [];
		try {
			items = await this.workflowsManagerService.getWorkflows();
		} catch { /* none */ }
		const seen: URI[] = [];
		for (const w of items) {
			if (w.isMissing) {
				continue;
			}
			const folder = URI.parse(w.id);
			if (seen.some(s => isEqual(s, folder))) {
				continue;
			}
			seen.push(folder);
			try {
				const canvasFile = URI.joinPath(folder, '.agents', 'workflow_flowchart.json');
				if (await this.fileService.exists(canvasFile)) {
					const canvas = JSON.parse((await this.fileService.readFile(canvasFile)).value.toString());
					if (canvasUsesComponent(canvas, want)) {
						workflows.push(w.title || w.name);
					}
				}
			} catch { /* unreadable canvas: not counted */ }
		}
		return { templates: [...templates.values()].sort(), workflows: workflows.sort() };
	}
}

registerSingleton(IMarketInstallService, MarketInstallService, InstantiationType.Eager);
