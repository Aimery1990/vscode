/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { env } from '../../../../base/common/process.js';
import { dirname } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { expandHomePath, getAnyAgentGlobalFolders, isAcceptableGlobalPath } from '../../customModules/common/anyagentGlobalPaths.js';
import { IWorkspaceItem, IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import {
	buildMemoryPromptBlock, formatChatSource, IAgentMemoryService, IMemoryChange, IMemoryChatSource, IMemoryFileAccess, IMemoryPromptOptions, IMemoryPromptScope, IMemoryPromptScopes, IMemoryRecord, IMemoryWorkspaceTarget,
	IMemoryWriteRequest, MEMORY_ENABLED_STORAGE_KEY, MEMORY_USER_ROOT_ENV, MEMORY_USER_ROOT_STORAGE_KEY, MemoryFolderStore, MemoryScope,
	MemoryWorkspaceResolution, MemoryWriteResult, USER_MEMORY_SUBFOLDER, WORKSPACE_MEMORY_SUBPATH
} from '../common/agentMemory.js';

/** The memory files through the file service (CI-199: also used to keep what the AI learns about code as memories). */
export function fileServiceMemoryAccess(fs: IFileService): IMemoryFileAccess {
	return {
		async readText(file) {
			try {
				return (await fs.readFile(file)).value.toString();
			} catch (err) {
				if (err instanceof FileOperationError && err.fileOperationResult === FileOperationResult.FILE_NOT_FOUND) {
					return undefined;
				}
				if (!(await fs.exists(file))) {
					return undefined;
				}
				throw err;
			}
		},
		async writeText(file, text) {
			await fs.createFolder(dirname(file)).catch(() => { /* exists */ });
			await fs.writeFile(file, VSBuffer.fromString(text));
		},
		async delete(file) {
			if (await fs.exists(file)) {
				await fs.del(file, { useTrash: false });
			}
		},
		async listFileNames(folder) {
			try {
				const stat = await fs.resolve(folder);
				return (stat.children ?? []).filter(c => !c.isDirectory).map(c => c.name);
			} catch {
				return [];
			}
		}
	};
}

/**
 * CI-161 (ANYAG-0702): the long-term memory of Agent Central on this computer. The User folder is
 * `<AnyAgent global folder>/memory` (default `~/.anyagent/memory`); the env var ANYAGENT_MEMORY_USER_ROOT or the hidden
 * setting `anyagent.memory.userRoot` replace it (tests). The Workspace folder is `<workspace>/.agents/memory`.
 */
export class AgentMemoryService extends Disposable implements IAgentMemoryService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private readonly chatSources = new Map<string, IMemoryChatSource>();
	private readonly callChanges = new Map<string, IMemoryChange>();
	private readonly files: IMemoryFileAccess;

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IStorageService private readonly storageService: IStorageService,
		@IPathService private readonly pathService: IPathService,
		@IWorkspacesExplorerService private readonly workspacesExplorerService: IWorkspacesExplorerService,
	) {
		super();
		this.files = fileServiceMemoryAccess(this.fileService);
		this._register(this.storageService.onDidChangeValue(StorageScope.APPLICATION, MEMORY_ENABLED_STORAGE_KEY, this._store)(() => this._onDidChange.fire()));
	}

	notifyChanged(): void {
		this._onDidChange.fire();
	}

	isEnabled(): boolean {
		return this.storageService.getBoolean(MEMORY_ENABLED_STORAGE_KEY, StorageScope.APPLICATION, true);
	}

	setEnabled(enabled: boolean): void {
		if (enabled !== this.isEnabled()) {
			this.storageService.store(MEMORY_ENABLED_STORAGE_KEY, enabled, StorageScope.APPLICATION, StorageTarget.USER);
		}
	}

	userFolder(): URI {
		const userHome = this.pathService.userHome({ preferLocal: true });
		const home = userHome.fsPath;
		const override = (env[MEMORY_USER_ROOT_ENV] || this.storageService.get(MEMORY_USER_ROOT_STORAGE_KEY, StorageScope.APPLICATION) || '').trim();
		if (override && isAcceptableGlobalPath(override)) {
			return URI.file(expandHomePath(override, home));
		}
		return URI.joinPath(getAnyAgentGlobalFolders(this.storageService, userHome).root, USER_MEMORY_SUBFOLDER);
	}

	async resolveWorkspace(workspaceId?: string): Promise<MemoryWorkspaceResolution> {
		let workspaces: IWorkspaceItem[] = [];
		try {
			workspaces = (await this.workspacesExplorerService.getWorkspaces()) ?? [];
		} catch { /* none */ }
		const folderOf = (w: IWorkspaceItem) => w.uri.path.endsWith('.code-workspace') ? dirname(w.uri) : w.uri;
		const withCode = async (w: IWorkspaceItem): Promise<IMemoryWorkspaceTarget> => {
			let code = w.code;
			if (!code) {
				try {
					code = await this.workspacesExplorerService.resolveWorkspaceCode(folderOf(w));
				} catch { /* no code */ }
			}
			return { folder: folderOf(w), name: w.name, code: code || undefined };
		};
		const wanted = (workspaceId ?? '').trim().toLowerCase();
		if (!wanted || ['current', 'active', 'default', '/', '.'].includes(wanted)) {
			const current = workspaces.find(w => w.isCurrent) ?? workspaces[0];
			return current ? { ok: true, target: await withCode(current) } : { ok: false, error: 'No workspace is open: there is no Workspace memory. Use scope "user", or add a workspace in the Workspaces pane first.' };
		}
		for (const w of workspaces) {
			const t = await withCode(w);
			const code = (t.code || '').toLowerCase().replace(/-0000$/, '');
			if ([code, `${code}-0000`, w.name.toLowerCase(), w.id.toLowerCase(), t.folder.fsPath.toLowerCase()].includes(wanted) && wanted) {
				return { ok: true, target: t };
			}
		}
		const known = (await Promise.all(workspaces.map(withCode))).map(t => t.code ? `${t.code} (${t.name})` : t.name);
		return { ok: false, error: `Unknown workspace_id "${workspaceId}". Known workspaces: ${known.length ? known.join(', ') : '(none)'}. Omit workspace_id to use the current workspace.` };
	}

	async store(scope: MemoryScope, workspaceId?: string): Promise<{ ok: true; store: MemoryFolderStore; workspace?: IMemoryWorkspaceTarget } | { ok: false; error: string }> {
		if (scope === 'user') {
			return { ok: true, store: new MemoryFolderStore('user', this.userFolder(), this.files) };
		}
		const ws = await this.resolveWorkspace(workspaceId);
		if (!ws.ok) {
			return ws;
		}
		return { ok: true, store: new MemoryFolderStore('workspace', URI.joinPath(ws.target.folder, ...WORKSPACE_MEMORY_SUBPATH), this.files), workspace: ws.target };
	}

	async write(scope: MemoryScope, req: IMemoryWriteRequest, workspaceId?: string, chat?: IMemoryChatSource): Promise<MemoryWriteResult> {
		const s = await this.store(scope, workspaceId);
		if (!s.ok) {
			return { ok: false, error: s.error };
		}
		const result = await s.store.write(chat ? { ...req, source: formatChatSource(chat) } : req);
		if (result.ok) {
			this._onDidChange.fire();
		}
		return result;
	}

	async buildPromptBlock(workspaceId?: string, options?: IMemoryPromptOptions): Promise<string> {
		const loaded = await this.loadPromptScopes(workspaceId);
		return loaded.enabled ? buildMemoryPromptBlock(true, loaded.scopes, loaded.note, options) : buildMemoryPromptBlock(false, []);
	}

	async loadPromptScopes(workspaceId?: string): Promise<IMemoryPromptScopes> {
		if (!this.isEnabled()) {
			return { enabled: false, scopes: [] };
		}
		const scopes: (IMemoryPromptScope & { memories: IMemoryRecord[] })[] = [];
		const user = new MemoryFolderStore('user', this.userFolder(), this.files);
		scopes.push({ label: 'User memory', scope: 'user', folder: user.folder.fsPath, memories: await user.list() });
		let note: string | undefined;
		let ws = await this.store('workspace', workspaceId);
		if (!ws.ok && workspaceId) {
			// the hint (e.g. the focused ticket's workspace) is not a known workspace: the current one
			ws = await this.store('workspace');
		}
		if (ws.ok && ws.workspace) {
			const t = ws.workspace;
			scopes.push({ label: `Workspace memory of "${t.name}"${t.code ? ` (workspace_id ${t.code})` : ''}`, scope: 'workspace', folder: ws.store.folder.fsPath, memories: await ws.store.list() });
			note = t.code
				? `For Workspace memory pass workspace_id "${t.code}" to the memory tools (another workspace's code uses that workspace's memory).`
				: 'For Workspace memory omit workspace_id (this workspace) or pass another workspace\'s code.';
		} else if (!ws.ok) {
			note = `Workspace memory: ${ws.error}`;
		}
		return { enabled: true, scopes, note };
	}

	setChatSourceForCall(callId: string, source: IMemoryChatSource | undefined): void {
		if (source) {
			this.chatSources.set(callId, source);
		} else {
			this.chatSources.delete(callId);
		}
	}

	chatSourceForCall(callId: string): IMemoryChatSource | undefined {
		return this.chatSources.get(callId);
	}

	noteChangeForCall(callId: string, change: IMemoryChange): void {
		this.callChanges.set(callId, change);
		// a call nobody takes (e.g. a dev command) is not kept for long
		setTimeout(() => this.callChanges.delete(callId), 10 * 60_000);
	}

	takeChangeForCall(callId: string): IMemoryChange | undefined {
		const change = this.callChanges.get(callId);
		this.callChanges.delete(callId);
		return change;
	}

	async undo(change: IMemoryChange): Promise<{ ok: true; result: 'removed' | 'restored' } | { ok: false; error: string }> {
		if (!change || (change.scope !== 'user' && change.scope !== 'workspace') || typeof change.folder !== 'string' || !change.folder) {
			return { ok: false, error: 'This change does not say where the memory is, so it cannot be undone.' };
		}
		try {
			const r = await new MemoryFolderStore(change.scope, URI.file(change.folder), this.files).undo(change);
			if (r.ok) {
				this._onDidChange.fire();
			}
			return r;
		} catch (err) {
			return { ok: false, error: `Could not undo the change. Original error: ${(err as Error)?.message || err}` };
		}
	}
}

registerSingleton(IAgentMemoryService, AgentMemoryService, InstantiationType.Delayed);
