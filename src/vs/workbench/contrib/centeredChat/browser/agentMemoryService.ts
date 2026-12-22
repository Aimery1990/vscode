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
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { isMacintosh, isWindows } from '../../../../base/common/platform.js';
import { expandHomePath, getAnyAgentBaseFolder, getAnyAgentGlobalFolders, isAcceptableGlobalPath } from '../../customModules/common/anyagentGlobalPaths.js';
import { IWorkspaceItem, IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { agentPermissionsForViews } from '../../aiAgent/browser/agentPermissionsService.js';
import {
	buildMemoryPromptBlock, formatChatSource, IAgentMemoryService, IChatMemoryRef, IMemoryCallContext, IMemoryChange, IMemoryChatSource, IMemoryFileAccess, IMemoryPromptOptions, IMemoryPromptScope, IMemoryPromptScopes, IMemoryRecord, IMemoryWorkspaceTarget,
	IMemoryWriteRequest, IResolvedChatMemory, isMemoryScope, MEMORY_ENABLED_STORAGE_KEY, MEMORY_USER_ROOT_ENV, MEMORY_USER_ROOT_STORAGE_KEY, MemoryFolderStore, MemoryScope, MemoryStoreResult,
	MemoryWorkspaceResolution, MemoryWriteResult, USER_MEMORY_SUBFOLDER, WORKSPACE_MEMORY_SUBPATH
} from '../common/agentMemory.js';
import {
	CHAT_MEMORY_SUBFOLDER, chatMemoryLocationKey, chatMemoryLocationLabel, checkCustomFolderPath, cleanFolderPath, effectiveChatMemoryLocation, ICustomFolderRules, isAppDataPath, isMemoryOff, isPlaceDisconnected,
	IWebFolderListing, webFolderListing
} from '../common/agentMemoryLocation.js';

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
	private readonly callContexts = new Map<string, IMemoryCallContext>();
	private readonly callChanges = new Map<string, IMemoryChange[]>();
	private readonly files: IMemoryFileAccess;

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IStorageService private readonly storageService: IStorageService,
		@IPathService private readonly pathService: IPathService,
		@IWorkspacesExplorerService private readonly workspacesExplorerService: IWorkspacesExplorerService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		@IProductService private readonly productService: IProductService,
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
			// CI-222 (ANYAG-0944): never a workspace picked by itself (it used to be the first one in the list)
			return { ok: false, error: 'No workspace is linked to this chat, so there is no Workspace memory. Use scope "chat" (this chat\'s memory), or ask the user which workspace and pass its workspace_id.' };
		}
		for (const w of workspaces) {
			const t = await withCode(w);
			const code = (t.code || '').toLowerCase().replace(/-0000$/, '');
			if ([code, `${code}-0000`, w.name.toLowerCase(), w.id.toLowerCase(), t.folder.fsPath.toLowerCase()].includes(wanted) && wanted) {
				return { ok: true, target: t };
			}
		}
		const known = (await Promise.all(workspaces.map(withCode))).map(t => t.code ? `${t.code} (${t.name})` : t.name);
		return { ok: false, error: `Unknown workspace_id "${workspaceId}". Known workspaces: ${known.length ? known.join(', ') : '(none)'}. Pass one of them as workspace_id.` };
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
		return this.writeIn(s.store, req, chat);
	}

	async writeIn(store: MemoryFolderStore, req: IMemoryWriteRequest, chat?: IMemoryChatSource): Promise<MemoryWriteResult> {
		const result = await store.write(chat ? { ...req, source: formatChatSource(chat) } : req);
		if (result.ok) {
			this._onDidChange.fire();
		}
		return result;
	}

	storeFolder(scope: MemoryScope, folder: URI): MemoryFolderStore {
		return new MemoryFolderStore(scope, folder, this.files);
	}

	chatsFolder(): URI {
		return URI.joinPath(this.userFolder(), CHAT_MEMORY_SUBFOLDER);
	}

	private home(): string {
		return this.pathService.userHome({ preferLocal: true }).fsPath;
	}

	private workspaceLabel(t: IMemoryWorkspaceTarget): string {
		return `Workspace ${t.code || t.name}`;
	}

	async resolveChatLocation(ref: IChatMemoryRef): Promise<IResolvedChatMemory | { readonly ok: false; readonly error: string }> {
		const location = effectiveChatMemoryLocation(ref.settings, ref.title, ref.sessionId);
		const key = chatMemoryLocationKey(location);
		const label = chatMemoryLocationLabel(location, this.home());
		const store = location.kind === 'chat'
			? new MemoryFolderStore('chat', URI.joinPath(this.chatsFolder(), location.folderName), this.files)
			: new MemoryFolderStore('folder', URI.file(location.path), this.files);
		return { ok: true, location, key, label, store };
	}

	async storeFor(scope: string, workspaceId: string | undefined, ref: IChatMemoryRef | undefined): Promise<MemoryStoreResult> {
		const s = (scope || '').trim().toLowerCase();
		if (s === 'shared' || s === 'user') {
			if (ref?.settings?.sharedDisconnected) {
				return { ok: false, error: 'Shared memory is disconnected from this chat (the user did it): do not read or save it here.' };
			}
			return { ok: true, store: new MemoryFolderStore('user', this.userFolder(), this.files), label: 'Shared' };
		}
		if (s === 'chat') {
			if (!ref) {
				return { ok: false, error: 'There is no chat here, so there is no chat memory. Use scope "shared" or "workspace" (with workspace_id).' };
			}
			const r = await this.resolveChatLocation(ref);
			return r.ok ? { ok: true, store: r.store, label: r.label } : r;
		}
		if (s === 'workspace') {
			const wanted = workspaceId?.trim() || ref?.workspace;
			const ws = await this.resolveWorkspace(wanted);
			if (!ws.ok) {
				return ws;
			}
			const code = (ws.target.code || ws.target.name).toUpperCase();
			if (ref && isPlaceDisconnected(ref.settings, code)) {
				return { ok: false, error: `Workspace ${code} is disconnected from this chat (the user did it): do not read or save its memories here.` };
			}
			return { ok: true, store: new MemoryFolderStore('workspace', URI.joinPath(ws.target.folder, ...WORKSPACE_MEMORY_SUBPATH), this.files), label: this.workspaceLabel(ws.target), workspace: ws.target };
		}
		return { ok: false, error: `Unknown scope "${scope}". Use "chat" (this chat's memory), "shared" (the user's lasting preferences) or "workspace".` };
	}

	/** CI-222: the memories of a folder the chat may use (the ones the user disconnected from it are left out). */
	private async listForChat(ref: IChatMemoryRef, store: MemoryFolderStore): Promise<IMemoryRecord[]> {
		const all = await store.list().catch(() => [] as IMemoryRecord[]);
		return all.filter(m => !isMemoryOff(ref.settings, store.folder.fsPath, m.name));
	}

	async buildChatPromptBlock(ref: IChatMemoryRef, read?: (workspace: string) => void): Promise<string> {
		if (!this.isEnabled()) {
			return buildMemoryPromptBlock(false, []);
		}
		const scopes: IMemoryPromptScope[] = [];
		const notes: string[] = [];
		const here = await this.resolveChatLocation(ref);
		if (here.ok) {
			scopes.push({ label: `This chat's base memory, ${here.label}`, scope: 'chat', folder: here.store.folder.fsPath, memories: await this.listForChat(ref, here.store) });
		}
		if (!ref.settings?.sharedDisconnected) {
			const shared = new MemoryFolderStore('user', this.userFolder(), this.files);
			scopes.push({ label: 'Shared memory (all chats)', scope: 'user', folder: shared.folder.fsPath, memories: await this.listForChat(ref, shared) });
		} else {
			notes.push('Shared memory is disconnected from this chat: do not read or save it.');
		}
		// the workspaces of this chat: the one it is linked to now (the "Workspace" chip) and the ones it used before
		const codes: string[] = [];
		for (const c of [ref.workspace, ...(ref.settings?.places ?? []).map(p => p.workspace)]) {
			const code = c?.trim().toUpperCase();
			if (code && !codes.includes(code)) {
				codes.push(code);
			}
		}
		const off: string[] = [];
		const shown: string[] = [];
		for (const code of codes) {
			if (isPlaceDisconnected(ref.settings, code)) {
				off.push(code);
				continue;
			}
			const ws = await this.storeFor('workspace', code, ref);
			if (ws.ok) {
				const id = ws.workspace?.code || code;
				shown.push(id);
				read?.(id);
				scopes.push({ label: `Workspace memory of "${ws.workspace?.name ?? code}" (workspace_id ${id})${code === ref.workspace?.toUpperCase() ? ', linked to this chat now' : ''}`, scope: 'workspace', folder: ws.store.folder.fsPath, memories: await this.listForChat(ref, ws.store) });
			}
		}
		notes.push(shown.length
			? `Workspaces of this chat: ${shown.join(', ')}. A memory about one of them: pass its workspace_id; about several: pass them all ("A, B"), one file goes to each. Anything else goes to this chat's base memory.`
			: 'No workspace is linked to this chat: new memories go to this chat\'s base memory unless the user names a workspace (pass its workspace_id).');
		if (off.length) {
			notes.push(`Disconnected from this chat by the user (never read or save there): ${off.map(c => `Workspace ${c}`).join(', ')}.`);
		}
		return buildMemoryPromptBlock(true, scopes, notes.join('\n'), { chat: here.ok ? { label: here.label, folder: here.store.folder.fsPath } : { label: 'This chat', folder: '(not available)' } });
	}

	/** AnyAgent's own data folders (a chat's memory folder may not be inside them, except the account's memory folder). */
	private folderRules(): ICustomFolderRules {
		const home = this.home();
		const userHome = this.pathService.userHome({ preferLocal: true });
		const appData = [getAnyAgentBaseFolder(this.storageService, userHome).fsPath, getAnyAgentGlobalFolders(this.storageService, userHome).root.fsPath];
		try {
			appData.push(dirname(this.environmentService.userRoamingDataHome).fsPath);
		} catch { /* no user data folder */ }
		if (this.productService.dataFolderName) {
			appData.push(`${home}/${this.productService.dataFolderName}`);
		}
		return { home, appData, allowedInside: [this.userFolder().fsPath], ignoreCase: isMacintosh || isWindows };
	}

	/** True when the folder is a protected location (CI-216 / CI-217) or AnyAgent's own data: never offered or used. */
	private async isHiddenFolder(path: string, rules: ICustomFolderRules): Promise<boolean> {
		if (isAppDataPath(path, rules)) {
			return true;
		}
		const permissions = agentPermissionsForViews();
		if (!permissions) {
			return false;
		}
		try {
			return !!(await permissions.lookup(path, [])).isProtected(path);
		} catch {
			return false;
		}
	}

	async checkCustomFolder(raw: string): Promise<{ readonly ok: true; readonly path: string; readonly exists: boolean } | { readonly ok: false; readonly error: string }> {
		const rules = this.folderRules();
		const first = checkCustomFolderPath(raw, rules);
		if (!first.ok) {
			return first;
		}
		const path = first.path;
		const permissions = agentPermissionsForViews();
		if (permissions) {
			try {
				if ((await permissions.lookup(path, [])).isProtected(path)) {
					return { ok: false, error: `${path} cannot hold memories. Pick another folder.` };
				}
			} catch (err) {
				return { ok: false, error: `Could not check ${path}. Original error: ${(err as Error)?.message || err}` };
			}
		}
		try {
			const stat = await this.fileService.resolve(URI.file(path));
			if (!stat.isDirectory) {
				return { ok: false, error: `${path} is a file, not a folder. Pick a folder.` };
			}
			return { ok: true, path, exists: true };
		} catch (err) {
			if (err instanceof FileOperationError && err.fileOperationResult !== FileOperationResult.FILE_NOT_FOUND) {
				return { ok: false, error: `Could not open ${path}. Original error: ${err.message}` };
			}
		}
		// it does not exist: the folder above must be one that can hold it (it is made after the user confirms)
		const parent = path.slice(0, path.lastIndexOf('/')) || '/';
		const upper = parent === path ? undefined : await this.fileService.resolve(URI.file(parent)).catch(() => undefined);
		if (upper && !upper.isDirectory) {
			return { ok: false, error: `${parent} is a file, so ${path} cannot be made. Pick another folder.` };
		}
		return { ok: true, path, exists: false };
	}

	async createFolder(path: string): Promise<void> {
		await this.fileService.createFolder(URI.file(path));
	}

	async listFoldersForWeb(raw?: string): Promise<IWebFolderListing> {
		const rules = this.folderRules();
		const home = cleanFolderPath(rules.home, rules.home) ?? rules.home;
		const folder = cleanFolderPath(raw?.trim() ? raw : '~', rules.home);
		if (!folder) {
			throw new Error(`"${raw}" is not a full folder path.`);
		}
		// the browser starts at the home folder and never goes above it
		const inHome = folder === home || folder.startsWith(`${home}/`);
		if (!inHome) {
			throw new Error('Only folders in your home folder can be picked here.');
		}
		if (await this.isHiddenFolder(folder, rules)) {
			throw new Error('This folder cannot be opened here.');
		}
		let children: { name: string; isDirectory: boolean }[];
		try {
			children = ((await this.fileService.resolve(URI.file(folder))).children ?? []).map(c => ({ name: c.name, isDirectory: c.isDirectory }));
		} catch (err) {
			throw new Error(`Could not open ${folder}. Original error: ${(err as Error)?.message || err}`);
		}
		const hidden = new Set<string>();
		const permissions = agentPermissionsForViews();
		const look = permissions ? await permissions.lookup(folder, []).catch(() => undefined) : undefined;
		for (const c of children.filter(x => x.isDirectory)) {
			const p = folder === '/' ? `/${c.name}` : `${folder}/${c.name}`;
			if (isAppDataPath(p, rules) || look?.isProtected(p)) {
				hidden.add(p);
			}
		}
		return webFolderListing(folder, children, rules.home, p => hidden.has(p));
	}

	setCallContext(callId: string, ctx: IMemoryCallContext | undefined): void {
		if (ctx) {
			this.callContexts.set(callId, ctx);
			if (ctx.chat) {
				this.chatSources.set(callId, ctx.chat);
			}
		} else {
			this.callContexts.delete(callId);
			this.chatSources.delete(callId);
		}
	}

	callContext(callId: string): IMemoryCallContext | undefined {
		return this.callContexts.get(callId);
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
		// CI-222: private memories never reach a card's prompt (only their number)
		const open = (all: IMemoryRecord[]) => ({ memories: all.filter(m => !m.private), privateCount: all.filter(m => m.private).length });
		scopes.push({ label: 'Shared memory', scope: 'user', folder: user.folder.fsPath, ...open(await user.list()) });
		let note: string | undefined;
		const ws = await this.store('workspace', workspaceId);
		if (ws.ok && ws.workspace) {
			const t = ws.workspace;
			scopes.push({ label: `Workspace memory of "${t.name}"${t.code ? ` (workspace_id ${t.code})` : ''}`, scope: 'workspace', folder: ws.store.folder.fsPath, ...open(await ws.store.list()) });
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
		this.callChanges.set(callId, [...(this.callChanges.get(callId) ?? []), change]);
		// a call nobody takes (e.g. a dev command) is not kept for long
		setTimeout(() => this.callChanges.delete(callId), 10 * 60_000);
	}

	takeChangeForCall(callId: string): IMemoryChange | undefined {
		return this.takeChangesForCall(callId)[0];
	}

	takeChangesForCall(callId: string): IMemoryChange[] {
		const changes = this.callChanges.get(callId) ?? [];
		this.callChanges.delete(callId);
		return changes;
	}

	async undo(change: IMemoryChange): Promise<{ ok: true; result: 'removed' | 'restored' } | { ok: false; error: string }> {
		if (!change || !isMemoryScope(change.scope) || typeof change.folder !== 'string' || !change.folder) {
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
