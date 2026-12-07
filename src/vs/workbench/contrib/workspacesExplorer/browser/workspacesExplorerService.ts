/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableMap } from '../../../../base/common/lifecycle.js';
import { IWorkspacesExplorerService, IWorkspaceItem, IWorkspaceChildItem, IWorkspaceChildrenPage, ICreateResourceOptions, ICreateResourceResult, ICreateWorkspaceResult, ResourceType, IEntityMetadataSnapshot, IWorkspaceLabelsUpdate, IExistingWorkspaceAddResult } from '../common/workspacesExplorer.js';
import { decideExistingWorkspaceAdd, describeExistingWorkspaceAdd, IListedWorkspaceRef, IWorkspaceFolderFacts, parseWorkspaceFolderFacts, readWorkspaceCode, WORKSPACE_MARKER_FILES } from '../common/workspaceAddExisting.js';
import { ITicketSubtreeFolder, ITicketSubtreeNode, ITicketSubtreeSummary } from '../common/ticketSubtreeCount.js';
import { canonicalTreeKey, flattenTicketSubtree, ITicketSearchEntry, ITicketSearchIndex } from '../common/ticketSearch.js';
import { INDEPENDENT_FROM_PARENT_FIELD_KEY, readIndependentFromParent } from '../common/ticketFollowChildren.js';
import { hasTopLevelTicketField, readFileRange, readTicketMdForFields, TICKET_MD_MAX_BYTES, TICKET_MD_TREE_FIELDS } from '../common/ticketMdRead.js';
import { ITicketRecency, readTicketRecency } from '../common/ticketRecency.js';
import { describeTicketCheckRun, detectTicketFailure, hasCheckComponent, ITicketCheckRun, ITicketFailure, ITicketLastRunRecord, IWorkflowRunHead, parseTicketLastRunRecord, parseWorkflowRunsHead, TICKET_LAST_RUN_FILE_NAME } from '../common/ticketFailure.js';
import { ICustomModulesService } from '../../customModules/common/customModules.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ITicketLabelDefinition, parseLabelDefinitions, renameTicketLabels, serializeLabelDefinitions, TICKET_LABELS_METADATA_KEY } from '../common/ticketLabels.js';
import { readTicketLabels, readTicketStatus, setTicketLabelsLine, setTicketStatusLine, upsertWorkspaceMetadata } from '../common/workspaceLifecycle.js';
import { buildTemplateStatusUnion, buildTicketStatusInfo, DEFAULT_TICKET_STATUS_INFO, ITemplateStatusSource, ITemplateStatusUnion, ITicketStatusInfo } from '../common/templateStatuses.js';
import { templateSourceOf } from '../../customModules/common/templateVersions.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspacesService, isRecentFolder, isRecentWorkspace } from '../../../../platform/workspaces/common/workspaces.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { FileOperation, IFileService } from '../../../../platform/files/common/files.js';
import { computeExternalWatchRoots, MANAGED_WORKSPACE_WATCH_EXCLUDES } from '../common/workspaceWatchRoots.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { basename, dirname } from '../../../../base/common/resources.js';
import { isLinux } from '../../../../base/common/platform.js';
import { writeTicketFile } from './ticketChangeRecorder.js';
import { findTemplateForType, setTicketPriorityLine } from '../common/ticketStatusPicker.js';
import { ITicketRestoreResult, resolveRestoreStatus } from '../common/ticketRestore.js';
import { ITicketChangeRecord, parseTicketChangeRecords, TICKET_CHANGE_RECORDS_HEADING, TicketChangeActorInput } from '../common/ticketChangeLog.js';
import { TicketWorklogStorage } from './ticketWorklogStorage.js';
import { AgentScopeType, IAgentsManagerService, getGlobalDefaultModel } from '../../agentsManager/common/agentsManager.js';
import { ICustomModule, IEntityPersistenceService } from '../../entityPersistence/common/entityPersistence.js';
import { FREESTYLE_PROGRAMMATIC_CREATE_ERROR, ensureFreestyleSchema, isFreestyleTicketType, readFreestyleSchema } from '../../customModules/common/freestyleTicket.js';
import { isSubWorkflowTicketType } from '../../customModules/common/subWorkflowType.js';
import { ISubWorkflowDefinition } from '../../workflowsManager/common/workflowExecutionModel.js';
import { externalizeVoiceNoteAudio } from '../../workflowsManager/common/subWorkflowVoiceNotes.js';
import { applyVoiceNoteAudioPlan } from '../../workflowsManager/common/subWorkflowVoiceNoteFiles.js';
import { buildSubWorkflowDraftFromInput, findEnclosingWorkflowFolder, buildSubWorkflowTicketDescription, buildSubWorkflowTicketMetadata, getSubWorkflowDefinitionUri, getSubWorkflowParentError, normalizeSubWorkflowDefinition, serializeSubWorkflowDefinition } from '../../workflowsManager/common/subWorkflowTicket.js';
import { AuthenticationSession, AuthenticationSessionAccount, IAuthenticationService } from '../../../services/authentication/common/authentication.js';
import { LatestPassRunner } from '../../../services/authentication/common/latestPass.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { EditorsOrder } from '../../../common/editor.js';
import { ITerminalService } from '../../terminal/browser/terminal.js';
import { IDebugService } from '../../debug/common/debug.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { toFolderAccessError } from '../../customModules/common/anyagentGlobalPaths.js';
import { assertAnyAgentWriteAllowed } from '../../accountManagement/common/anyagentIdentity.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { firstInOrder } from '../common/workspacesTreeLoading.js';

const SAVED_WORKSPACES_STORAGE_KEY = 'workspacesExplorer.savedWorkspaces';
const REMOVED_WORKSPACES_STORAGE_KEY = 'workspacesExplorer.removedWorkspaces';

/** One child ticket folder of a cached sub-tree level (UI-17), with its failure signals (UI-20). */
interface ISubtreeLevelEntry {
	readonly uri: URI;
	readonly status?: string;
	readonly label: string;
	/** UI-21: search index fields. */
	readonly ticketId: string;
	readonly title?: string;
	readonly type: string;
	readonly lastRun?: ITicketLastRunRecord;
	readonly workflowRun?: IWorkflowRunHead;
	/** CI-64: Independent from Parent. */
	readonly independent?: boolean;
	/** UI-23 / CI-72: a Freestyle ticket whose own structure has a Check card (template tickets: see the template). */
	readonly ownChecks?: boolean;
	/** UI-62: a plain folder (no ticket.md); its tickets are indexed for the search only. */
	readonly folder?: true;
	/** UI-67: Created At / By and Last Updated At / By of its ticket.md (from the same head read). */
	readonly recency?: ITicketRecency;
}

export class WorkspacesExplorerService extends Disposable implements IWorkspacesExplorerService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeWorkspaces = this._register(new Emitter<void>());
	readonly onDidChangeWorkspaces: Event<void> = this._onDidChangeWorkspaces.event;

	private readonly _onDidCreateSubWorkflowTicket = this._register(new Emitter<URI>());
	readonly onDidCreateSubWorkflowTicket: Event<URI> = this._onDidCreateSubWorkflowTicket.event;

	private activeUserEmail: string = '';
	private activeUserInitPromise: Promise<void>;

	private readonly _childEntityMetaCache = new Map<string, {
		type: ResourceType;
		status?: string;
		labels?: string[];
		ticketId?: string;
		title?: string;
		/** UI-20: the parsed ticket.md text was cut before the Link section (UI-43: only beyond the full-read cap). */
		headTruncated?: boolean;
		/** CI-64: Independent from Parent (found in the head, or in the full read when the head was truncated). */
		independent?: boolean;
		/** UI-67: the Profile Data times and actors. */
		recency?: ITicketRecency;
		timestamp: number;
	}>();
	/** UI-13: label definitions per workspace root. */
	private readonly _workspaceLabelsCache = new Map<string, { labels: readonly ITicketLabelDefinition[]; timestamp: number }>();
	/** CI-95: the templates of a workspace root (workspace copies win), cached briefly; dropped when templates change. */
	private readonly _templatesCache = new Map<string, { at: number; templates: Promise<readonly ICustomModule[]> }>();
	/** CI-95: a Freestyle ticket's own lifecycle (its structure's statuses), per ticket folder. */
	private readonly _freestyleStatusCache = new Map<string, { at: number; info: Promise<ITicketStatusInfo> }>();
	/** CI-95: the lifecycle built from a template object (templates are replaced, never mutated, when reloaded). */
	private _templateStatusInfos = new WeakMap<object, ITicketStatusInfo>();
	/** CI-95: the union of all templates' statuses (the status filter). */
	private _allTemplateStatuses: { at: number; union: Promise<ITemplateStatusUnion> } | undefined;

	/** UI-17: per folder, its direct child ticket folders with their raw status (ticket folders only). */
	private readonly _subtreeLevelCache = new Map<string, { entries: readonly ISubtreeLevelEntry[]; timestamp: number }>();
	private readonly _subtreeLevelInFlight = new Map<string, Promise<readonly ISubtreeLevelEntry[]>>();
	/** UI-20: failing tickets (normalized folder URI), refreshed whenever a sub-tree summary containing them is built. */
	private readonly _ticketFailures = new Map<string, ITicketFailure>();
	/** UI-23 / CI-72: last run results of tickets with Check cards (normalized folder URI), refreshed like {@link _ticketFailures}. */
	private readonly _ticketCheckRuns = new Map<string, ITicketCheckRun>();
	/** UI-23 / CI-72: per workspace root, which template types have a Check card. */
	private readonly _checkTemplateCache = new Map<string, { at: number; hasChecks: (type: string) => boolean }>();
	private _listeningToTemplates = false;
	/** CI-64: ticket folders flagged Independent from Parent (filled with the sub-tree levels, like the test results). */
	private readonly _ticketIndependent = new Map<string, true>();
	/** UI-17: assembled sub-tree summaries; a stale entry is still served by peek (no flicker) until recomputed. */
	private readonly _subtreeSummaryCache = new Map<string, { summary: ITicketSubtreeSummary; timestamp: number; stale: boolean }>();
	private readonly _subtreeSummaryInFlight = new Map<string, Promise<ITicketSubtreeSummary>>();
	/** Running level / summary computations; one hit by an invalidation is returned but not cached. */
	private readonly _subtreeComputations = new Set<{ readonly key: string; readonly isSummary: boolean; dirty: boolean }>();
	private static readonly SUBTREE_MAX_DEPTH = 12;
	/** UI-62: plain folders count too (Find-Jobs: ~1200 tickets + ~200 folders). */
	private static readonly SUBTREE_MAX_NODES = 10000;
	private static readonly SUBTREE_CACHE_TTL = 300000;

	/**
	 * Drops the cached levels of `uri`, its ancestors and its descendants (a listing or a child status changed) and
	 * marks the summaries of those folders stale.
	 */
	private _invalidateSubtreeCaches(uri: URI | string): void {
		const key = this.normalizeUriString(uri);
		const affects = (k: string) => key === k || key.startsWith(k + '/') || k.startsWith(key + '/');
		for (const computation of this._subtreeComputations) {
			if (affects(computation.key)) {
				computation.dirty = true;
			}
		}
		for (const k of Array.from(this._subtreeLevelCache.keys())) {
			if (affects(k)) {
				this._subtreeLevelCache.delete(k);
			}
		}
		for (const [k, entry] of this._subtreeSummaryCache) {
			if (affects(k)) {
				entry.stale = true;
			}
		}
		for (const k of Array.from(this._subtreeLevelInFlight.keys())) {
			if (affects(k)) {
				this._subtreeLevelInFlight.delete(k);
			}
		}
		for (const k of Array.from(this._subtreeSummaryInFlight.keys())) {
			if (affects(k)) {
				this._subtreeSummaryInFlight.delete(k);
			}
		}
	}

	/** Status categories may have changed (a template changed, CI-95): summaries are reassembled from the cached levels. */
	private _markAllSubtreeSummariesStale(): void {
		for (const computation of this._subtreeComputations) {
			if (computation.isSummary) {
				computation.dirty = true;
			}
		}
		for (const entry of this._subtreeSummaryCache.values()) {
			entry.stale = true;
		}
		this._subtreeSummaryInFlight.clear();
	}

	private _invalidateCacheForUri(uri: URI | string): void {
		this._invalidateSubtreeCaches(uri);
		const norm = this.normalizeUriString(uri);
		this._childEntityMetaCache.delete(norm);
		const uriObj = typeof uri === 'string' ? URI.parse(uri) : uri;
		const parentDir = dirname(uriObj);
		const parentNorm = this.normalizeUriString(parentDir);
		this._childEntityMetaCache.delete(parentNorm);
		if (parentDir.path.endsWith('/.agents') || parentDir.path.endsWith('.agents')) {
			const grandParentNorm = this.normalizeUriString(dirname(parentDir));
			this._childEntityMetaCache.delete(grandParentNorm);
		}
	}

	private _fileChangeTimer: ReturnType<typeof setTimeout> | undefined;

	/** UI-30: recursive watchers of the managed workspaces outside the opened folders, by normalized root URI. */
	private readonly _externalWatchers = this._register(new DisposableMap<string>());

	/**
	 * Invalidates the tree caches for changed files and folders (watcher events, UI-30 also the app's own file
	 * operations) and re-renders the tree when the change matters to it.
	 */
	private _applyFileChanges(added: readonly URI[], updated: readonly URI[], deleted: readonly URI[]): void {
		const isRelevantMetaFile = (u: URI) => u.path.endsWith('/ticket.md') || u.path.endsWith('/README.md') || u.path.endsWith('/workspace.md');
		// UI-20: run outcomes read by the sub-tree scan (failing tickets)
		const isFailureSignalFile = (u: URI) => u.path.endsWith(`/.agents/${TICKET_LAST_RUN_FILE_NAME}`) || u.path.endsWith('/.agents/workflow_runs.json');
		const deletedSet = new Set(deleted);
		let failureSignalChanged = false;
		for (const u of [...added, ...updated, ...deleted]) {
			if (isFailureSignalFile(u)) {
				this._invalidateSubtreeCaches(u);
				failureSignalChanged = true;
			} else if (isRelevantMetaFile(u)) {
				this._invalidateCacheForUri(u);
				if (u.path.endsWith('/ticket.md') || u.path.endsWith('/workspace.md')) {
					this._workspaceLabelsCache.clear();
					this._markAllSubtreeSummariesStale();
				}
			} else if (/\/\.agents\/entity_types?\//.test(u.path) || u.path.endsWith('/freestyle_schema.json')) {
				// CI-95: a template (or a Freestyle structure) changed: ticket lifecycles may change
				this._clearTemplateStatusCaches();
				this._markAllSubtreeSummariesStale();
			} else if (deletedSet.has(u)) {
				this._invalidateCacheForUri(u);
			}
		}
		// UI-17: a folder created / moved in changes the child lists of its ancestors
		// (files inside a ticket's .agents folder never change child lists; ticket.md is handled above)
		for (const u of added) {
			if (!u.path.includes('/.agents/')) {
				this._invalidateSubtreeCaches(u);
			}
		}
		if (added.some(isRelevantMetaFile) || deleted.length > 0) {
			if (this._fileChangeTimer) {
				clearTimeout(this._fileChangeTimer);
				this._fileChangeTimer = undefined;
			}
			this._onDidChangeWorkspaces.fire();
		} else if (updated.some(isRelevantMetaFile) || failureSignalChanged) {
			if (this._fileChangeTimer) {
				clearTimeout(this._fileChangeTimer);
			}
			this._fileChangeTimer = setTimeout(() => {
				this._fileChangeTimer = undefined;
				this._onDidChangeWorkspaces.fire();
			}, failureSignalChanged ? 400 : 150);
		}
	}

	/**
	 * UI-30: keeps one recursive watcher per managed workspace root outside the opened folders (those are watched by
	 * the workbench already) and disposes the watchers of workspaces no longer listed.
	 */
	private _syncExternalWatchers(workspaces: readonly IWorkspaceItem[]): void {
		const roots = workspaces.map(w => w.uri.path.endsWith('.code-workspace') ? dirname(w.uri) : w.uri);
		const opened = this.workspaceContextService.getWorkspace().folders.map(f => f.uri);
		const wanted = new Map(computeExternalWatchRoots(roots, opened).map(root => [this.normalizeUriString(root), root]));
		for (const key of Array.from(this._externalWatchers.keys())) {
			if (!wanted.has(key)) {
				this._externalWatchers.deleteAndDispose(key);
			}
		}
		for (const [key, root] of wanted) {
			if (!this._externalWatchers.has(key)) {
				try {
					this._externalWatchers.set(key, this.fileService.watch(root, { recursive: true, excludes: [...MANAGED_WORKSPACE_WATCH_EXCLUDES] }));
				} catch (err) {
					console.error(`Failed to watch managed workspace ${root.toString()}:`, err);
				}
			}
		}
	}

	refreshCaches(uri?: URI): void {
		if (!uri) {
			this._workspaceLabelsCache.clear();
			this._clearTemplateStatusCaches();
			this._childEntityMetaCache.clear();
			this._subtreeLevelCache.clear();
			this._subtreeLevelInFlight.clear();
			this._subtreeSummaryCache.clear();
			this._subtreeSummaryInFlight.clear();
			this._ticketFailures.clear();
			this._ticketCheckRuns.clear();
			this._checkTemplateCache.clear();
			this._ticketIndependent.clear();
			for (const computation of this._subtreeComputations) {
				computation.dirty = true;
			}
		} else {
			const base = uri.path.endsWith('.code-workspace') ? dirname(uri) : uri;
			const key = this.normalizeUriString(base);
			const under = (k: string) => k === key || k.startsWith(key + '/');
			this._invalidateCacheForUri(base);
			// the summaries of the folder and its descendants are recomputed (not served stale) so the pills re-read disk
			for (const k of Array.from(this._subtreeSummaryCache.keys())) {
				if (under(k)) {
					this._subtreeSummaryCache.delete(k);
				}
			}
			for (const map of [this._childEntityMetaCache, this._ticketFailures, this._ticketCheckRuns, this._ticketIndependent]) {
				for (const k of Array.from(map.keys())) {
					if (under(k)) {
						map.delete(k);
					}
				}
			}
			this._workspaceLabelsCache.clear();
		}
		this._onDidChangeWorkspaces.fire();
	}

	private _clearTemplateStatusCaches(): void {
		this._templatesCache.clear();
		this._freestyleStatusCache.clear();
		this._templateStatusInfos = new WeakMap();
		this._allTemplateStatuses = undefined;
	}

	constructor(
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IWorkspacesService private readonly workspacesService: IWorkspacesService,
		@IStorageService private readonly storageService: IStorageService,
		@IFileService private readonly fileService: IFileService,
		@IEntityPersistenceService private readonly entityPersistenceService: IEntityPersistenceService,
		@IAgentsManagerService private readonly agentsManagerService: IAgentsManagerService,
		@IAuthenticationService private readonly authenticationService: IAuthenticationService,
		@IEditorService private readonly editorService: IEditorService,
		@ITerminalService private readonly terminalService: ITerminalService,
		@IDebugService private readonly debugService: IDebugService,
		@ICommandService private readonly commandService: ICommandService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IExtensionService private readonly extensionService: IExtensionService
	) {
		super();
		this._register(this.storageService.onDidChangeValue(StorageScope.PROFILE, undefined, this._store)(e => {
			if (e.key === this.savedWorkspacesKey || e.key === this.removedWorkspacesKey) {
				this._onDidChangeWorkspaces.fire();
			}
		}));
		this._register(this.entityPersistenceService.onDidChangeSnapshots(() => {
			this._onDidChangeWorkspaces.fire();
		}));
		this._register({
			dispose: () => {
				if (this._fileChangeTimer) {
					clearTimeout(this._fileChangeTimer);
					this._fileChangeTimer = undefined;
				}
			}
		});
		this._register(this.fileService.onDidFilesChange(e => this._applyFileChanges(e.rawAdded, e.rawUpdated, e.rawDeleted)));
		// UI-30: the app's own creates / deletes / moves / writes refresh the tree right away, also in workspaces the
		// watchers report late or not at all (an event a watcher reports again only re-invalidates the same entries)
		this._register(this.fileService.onDidRunOperation(e => {
			switch (e.operation) {
				case FileOperation.CREATE:
				case FileOperation.COPY:
					this._applyFileChanges([e.target?.resource ?? e.resource], [], []);
					break;
				case FileOperation.DELETE:
					this._applyFileChanges([], [], [e.resource]);
					break;
				case FileOperation.MOVE:
					this._applyFileChanges(e.target ? [e.target.resource] : [], [], [e.resource]);
					break;
				case FileOperation.WRITE:
					this._applyFileChanges([], [e.resource], []);
					break;
			}
		}));
		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(() => this._onDidChangeWorkspaces.fire()));

		this._register(this.authenticationService.onDidChangeSessions(async () => {
			await this.updateActiveUser();
		}));

		this._register(this.authenticationService.onDidRegisterAuthenticationProvider(async () => {
			await this.updateActiveUser();
		}));

		// CI-114: a provider declared later (its extension enabled when the folder is trusted) is asked too
		this._register(this.authenticationService.onDidChangeDeclaredProviders(async () => {
			await this.updateActiveUser();
		}));

		this.activeUserInitPromise = this.updateActiveUser();
	}

	getActiveUserEmail(): string {
		return this.activeUserEmail;
	}


	/** CI-116: overlapping passes; only the latest applies its answer (a slow, older one is stale). */
	private readonly activeUserPasses = new LatestPassRunner();

	private updateActiveUser(): Promise<void> {
		return this.activeUserPasses.run(isLatest => this.doUpdateActiveUser(isLatest));
	}

	private async doUpdateActiveUser(isLatest: () => boolean): Promise<void> {
		try {
			// the declared providers are known once the extensions are registered (before that the list is incomplete)
			await this.extensionService.whenInstalledExtensionsRegistered().catch(() => undefined);
			const declared = this.authenticationService.declaredProviders.map(p => p.id);
			const providers = ['google', 'github', 'microsoft', 'apple', ...declared];
			// UI-54: a provider that is neither declared by an extension nor registered has no sessions; asking it only
			// waited for the extension hosts (up to the 5s timeout) and held back the Workspaces tree. One that registers
			// later runs this again (onDidRegisterAuthenticationProvider).
			const uniqueProviders = Array.from(new Set(providers)).filter(id => declared.includes(id) || this.authenticationService.isAuthenticationProviderRegistered(id));

			const sessionPromises = uniqueProviders.map(async providerId => {
				let timeoutId: ReturnType<typeof setTimeout> | undefined;
				try {
					const sessionsPromise = this.authenticationService.getSessions(providerId, undefined, undefined, true);
					const timeoutPromise = new Promise<readonly AuthenticationSession[]>(resolve => {
						timeoutId = setTimeout(() => resolve([]), 5000);
					});
					const sessions = await Promise.race([sessionsPromise, timeoutPromise]);
					clearTimeout(timeoutId);
					if (sessions && sessions.length > 0) {
						return { providerId, session: sessions[0] };
					}
				} catch {
					clearTimeout(timeoutId);
				}
				return null;
			});

			// UI-54: the first provider (in order) with a session wins, as before; it is known as soon as it and the
			// providers before it have answered, without waiting for the slower ones after it
			const activeResult = await firstInOrder(sessionPromises);
			if (!isLatest()) {
				return; // CI-116: a newer pass started meanwhile; its answer wins
			}
			let newUserIdentifier = '';

			if (activeResult) {
				const account: AuthenticationSessionAccount & { email?: string } = activeResult.session.account;
				const label = account.label || account.email || '';
				const match = label.match(/\(([^)]+)\)/);
				newUserIdentifier = (match ? match[1] : label).trim().toLowerCase();
			}

			if (newUserIdentifier !== this.activeUserEmail) {
				const oldUser = this.activeUserEmail;
				this.activeUserEmail = newUserIdentifier;

				// 1. Only close active editors on TRUE account switch (User A -> User B) to prevent data leaks.
				// Cold startup resolution (when oldUser was empty) MUST NEVER close user tabs!
				if (oldUser && newUserIdentifier && oldUser !== newUserIdentifier) {
					try {
						const openEditors = this.editorService.getEditors(EditorsOrder.MOST_RECENTLY_ACTIVE);
						if (openEditors.length > 0) {
							await this.editorService.closeEditors(openEditors);
						}
					} catch (err) {
						console.error('Failed to close active editors on user switch:', err);
					}

					// 2. Kill all active terminal instances
					try {
						const instances = this.terminalService.instances;
						for (const inst of instances) {
							inst.dispose();
						}
					} catch (err) {
						console.error('Failed to dispose active terminals on user switch:', err);
					}

					// 3. Stop all active debug sessions
					try {
						const sessions = this.debugService.getModel().getSessions();
						for (const s of sessions) {
							this.debugService.stopSession(s).catch(() => { });
						}
					} catch (err) {
						console.error('Failed to stop active debug sessions on user switch:', err);
					}
				}

				this._onDidChangeWorkspaces.fire();
			}
		} catch (err) {
			console.error('Failed to update active user in WorkspacesExplorerService:', err);
		}
	}

	private get savedWorkspacesKey(): string {
		return `${SAVED_WORKSPACES_STORAGE_KEY}:${this.activeUserEmail || 'unauthenticated'}`;
	}

	private get removedWorkspacesKey(): string {
		return `${REMOVED_WORKSPACES_STORAGE_KEY}:${this.activeUserEmail || 'unauthenticated'}`;
	}

	private normalizeUriString(uri: URI | string): string {
		const str = typeof uri === 'string' ? uri : uri.toString();
		try {
			return decodeURIComponent(str).replace(/\/+$/, '');
		} catch {
			return str.replace(/\/+$/, '');
		}
	}

	getMetadataSnapshot(uri: URI | string): IEntityMetadataSnapshot | undefined {
		const snapshot = this.entityPersistenceService.getSnapshot(uri);
		if (!snapshot) {
			return undefined;
		}
		if (snapshot.ownerAccount && this.activeUserEmail) {
			const extractEmail = (str: string): string => {
				const clean = str.includes(':') ? str.split(':')[1] : str;
				const match = clean.match(/\(([^)]+)\)/);
				return (match ? match[1] : clean).trim().toLowerCase();
			};

			const cleanActiveUser = this.activeUserEmail;
			const cleanOwner = extractEmail(snapshot.ownerAccount);

			if (cleanActiveUser !== cleanOwner) {
				return undefined;
			}
		}
		return {
			entityUri: snapshot.entityUri,
			entityName: snapshot.entityName,
			title: snapshot.title,
			ticketId: snapshot.ticketId,
			workspaceId: snapshot.workspaceId,
			entityType: snapshot.entityType as ResourceType,
			ownerAccount: snapshot.ownerAccount || this.activeUserEmail || 'unauthenticated',
			createdAt: snapshot.createdAt || '',
			description: snapshot.description,
			belongsToWorkspaceUri: snapshot.belongsToWorkspaceUri,
			entityCode: snapshot.entityCode,
			priority: snapshot.priority,
			assignedAgentId: snapshot.assignedAgentId,
			assignedAgentName: snapshot.assignedAgentName,
			agentRulePrompt: snapshot.agentRulePrompt,
			git: snapshot.git
		};
	}

	async saveMetadataSnapshot(snapshot: IEntityMetadataSnapshot): Promise<void> {
		if (snapshot.entityUri) {
			this._invalidateCacheForUri(snapshot.entityUri);
		}
		await this.entityPersistenceService.saveSnapshot({
			...snapshot,
			entityType: snapshot.entityType
		});
	}

	async removeSnapshot(uri: URI): Promise<void> {
		this._invalidateCacheForUri(uri);
		await this.entityPersistenceService.removeSnapshot(uri);
		this._onDidChangeWorkspaces.fire();
	}

	private getSavedWorkspaceUris(): string[] {
		let raw = this.storageService.get(this.savedWorkspacesKey, StorageScope.PROFILE, '');
		if (!raw && this.activeUserEmail) {
			// Check legacy account key format
			const legacyKey = `${SAVED_WORKSPACES_STORAGE_KEY}:google:Aimery Wei (${this.activeUserEmail})`;
			const legacyRaw = this.storageService.get(legacyKey, StorageScope.PROFILE, '');
			if (legacyRaw) {
				raw = legacyRaw;
				this.storageService.store(this.savedWorkspacesKey, raw, StorageScope.PROFILE, StorageTarget.USER);
			}
		}
		try {
			return (JSON.parse(raw || '[]') as string[]).map(u => this.normalizeUriString(u));
		} catch {
			return [];
		}
	}

	private saveWorkspaceUris(uris: string[]): void {
		const uniqueUris = Array.from(new Set(uris.map(u => this.normalizeUriString(u))));
		this.storageService.store(
			this.savedWorkspacesKey,
			JSON.stringify(uniqueUris),
			StorageScope.PROFILE,
			StorageTarget.USER
		);
		this._onDidChangeWorkspaces.fire();
	}

	private getRemovedWorkspaceUris(): string[] {
		let raw = this.storageService.get(this.removedWorkspacesKey, StorageScope.PROFILE, '');
		if (!raw && this.activeUserEmail) {
			const legacyKey = `${REMOVED_WORKSPACES_STORAGE_KEY}:google:Aimery Wei (${this.activeUserEmail})`;
			const legacyRaw = this.storageService.get(legacyKey, StorageScope.PROFILE, '');
			if (legacyRaw) {
				raw = legacyRaw;
				this.storageService.store(this.removedWorkspacesKey, raw, StorageScope.PROFILE, StorageTarget.USER);
			}
		}
		try {
			return (JSON.parse(raw || '[]') as string[]).map(u => this.normalizeUriString(u));
		} catch {
			return [];
		}
	}

	private saveRemovedWorkspaceUris(uris: string[]): void {
		const uniqueUris = Array.from(new Set(uris.map(u => this.normalizeUriString(u))));
		this.storageService.store(
			this.removedWorkspacesKey,
			JSON.stringify(uniqueUris),
			StorageScope.PROFILE,
			StorageTarget.USER
		);
		this._onDidChangeWorkspaces.fire();
	}


	/** CI-136: saved workspaces whose folder was found gone this session (dropped from the pane), by normalized URI. */
	private readonly _missingWorkspaces = new Map<string, IWorkspaceItem>();

	async getWorkspaces(options?: { includeMissing?: boolean }): Promise<IWorkspaceItem[]> {
		await this.activeUserInitPromise;

		const currentWorkspace = this.workspaceContextService.getWorkspace();
		const currentFolderUris = new Set(currentWorkspace.folders.map(f => this.normalizeUriString(f.uri)));

		let savedUris = this.getSavedWorkspaceUris();
		const removedUris = this.getRemovedWorkspaceUris();
		const resultItems: IWorkspaceItem[] = [];
		const invalidSavedUris: string[] = [];

		const processUri = async (uri: URI, isFromRecents = false) => {
			const normUriStr = this.normalizeUriString(uri);
			if (removedUris.includes(normUriStr) && !currentFolderUris.has(normUriStr)) {
				// User explicitly removed this entry from explorer, skip rendering!
				return;
			}

			let targetBase = uri;
			if (uri.path.endsWith('.code-workspace')) {
				targetBase = dirname(uri);
			}

			const isCurrent = currentFolderUris.has(normUriStr);
			const name = targetBase.path.split('/').filter(Boolean).pop() || 'Untitled Workspace';
			const item: IWorkspaceItem = {
				id: uri.toString(),
				name,
				uri,
				isCurrent,
				isSaved: savedUris.includes(normUriStr)
			};

			try {
				const folderExists = await this.fileService.exists(targetBase);
				if (!folderExists) {
					// Physical directory deleted on disk, clean up from saved list and do not render ghost card
					if (savedUris.includes(normUriStr)) {
						invalidSavedUris.push(normUriStr);
						// CI-136: remembered for this session so the AI tool can report it as missing
						this._missingWorkspaces.set(normUriStr, { ...item, isSaved: false, isMissing: true, missingReason: `The folder ${targetBase.fsPath} no longer exists on disk, so the workspace was removed from the Workspaces pane.` });
					}
					return;
				}
				this._missingWorkspaces.delete(normUriStr);

				const workspaceMdUri = URI.joinPath(targetBase, '.agents', 'workspace.md');
				const ticketMdUri = URI.joinPath(targetBase, '.agents', 'ticket.md');
				const hasWorkspaceMd = await this.fileService.exists(ticketMdUri) ||
					await this.fileService.exists(workspaceMdUri) ||
					await this.fileService.exists(URI.joinPath(targetBase, 'ticket.md')) ||
					await this.fileService.exists(URI.joinPath(targetBase, 'workspace.md'));

				if (!hasWorkspaceMd && !item.isSaved && !isCurrent) {
					return;
				}

				const detectedType = await this.detectCustomEntityTypeFromDisk(targetBase);
				item.detectedType = detectedType;
				if (!item.isSaved && detectedType !== 'workspace' && detectedType !== 'folder') {
					return;
				}

				try {
					// UI-86: the code written in the workspace's own files, else the old resolution
					item.code = await this.resolveWorkspaceCode(targetBase);
				} catch {
					// Inaccessible or unresolvable code
				}

				resultItems.push(item);
			} catch {
				// Inaccessible path, ignore
			}
		};

		// 1. Process current workspace folders
		for (const folder of currentWorkspace.folders) {
			await processUri(folder.uri);
		}

		// 2. Process user-saved workspaces
		for (const uriStr of savedUris) {
			if (!currentFolderUris.has(uriStr)) {
				await processUri(URI.parse(uriStr));
			}
		}

		// 3. Process recent workspaces
		try {
			const recents = await this.workspacesService.getRecentlyOpened();
			for (const r of recents.workspaces) {
				const uri = isRecentFolder(r) ? r.folderUri : isRecentWorkspace(r) ? r.workspace.configPath : undefined;
				if (uri) {
					const normUriStr = this.normalizeUriString(uri);
					if (!currentFolderUris.has(normUriStr) && !savedUris.includes(normUriStr)) {
						await processUri(uri, true);
					}
				}
			}
		} catch {
			// ignore
		}

		// Clean up non-existent saved URIs
		if (invalidSavedUris.length > 0) {
			savedUris = savedUris.filter(u => !invalidSavedUris.includes(u));
			this.saveWorkspaceUris(savedUris);
		}

		// Filter out items that are sub-directories of another valid workspace in resultItems
		const workspaceBases = resultItems
			.map(item => item.uri.path.endsWith('.code-workspace') ? dirname(item.uri).path : item.uri.path);

		const finalItems = resultItems.filter(item => {
			const itemBase = item.uri.path.endsWith('.code-workspace') ? dirname(item.uri).path : item.uri.path;
			const isSubOfAnother = workspaceBases.some(parentBase => parentBase !== itemBase && itemBase.startsWith(parentBase + '/'));
			return !isSubOfAnother;
		});

		this._syncExternalWatchers(finalItems);
		if (options?.includeMissing) {
			const listed = new Set(finalItems.map(i => this.normalizeUriString(i.uri)));
			return [...finalItems, ...[...this._missingWorkspaces].filter(([key]) => !listed.has(key)).map(([, item]) => ({ ...item }))];
		}
		return finalItems;
	}

	async addWorkspace(uri: URI, name?: string): Promise<void> {
		await this.saveWorkspace(uri);
	}

	/** UI-85: the workspace facts of `folder` from its ticket.md / README.md (read only). */
	private async _readWorkspaceFolderFacts(folder: URI): Promise<IWorkspaceFolderFacts> {
		for (const segments of WORKSPACE_MARKER_FILES) {
			try {
				const text = (await readFileRange(this.fileService, URI.joinPath(folder, ...segments), { length: 32768 })).value.toString();
				const facts = parseWorkspaceFolderFacts(text);
				if (facts.isWorkspace) {
					return facts;
				}
			} catch {
				// missing or unreadable: try the next marker file
			}
		}
		return { isWorkspace: false };
	}

	/**
	 * UI-86: the code written in `folder`'s own ticket.md / README.md (`.agents` first, see WORKSPACE_MARKER_FILES):
	 * `Ticket Code`, else the `Workspace ID` prefix; undefined when none of the files has one. Read only.
	 */
	async readWorkspaceCodeFromFiles(folder: URI): Promise<string | undefined> {
		for (const segments of WORKSPACE_MARKER_FILES) {
			try {
				const code = readWorkspaceCode((await readFileRange(this.fileService, URI.joinPath(folder, ...segments), { length: 32768 })).value.toString());
				if (code) {
					return code;
				}
			} catch {
				// missing or unreadable: try the next file
			}
		}
		return undefined;
	}

	/** UI-86: the code of the workspace folder `workspaceUri`: from its files, else {@link resolveEntityCode}. */
	async resolveWorkspaceCode(workspaceUri: URI): Promise<string> {
		return (await this.readWorkspaceCodeFromFiles(workspaceUri)) ?? this.resolveEntityCode(workspaceUri);
	}

	/** UI-85: a workspace one level up (the parent) or, when exactly one, one level down from a folder that is none. */
	private async _findNearbyWorkspace(folder: URI): Promise<IExistingWorkspaceAddResult['suggestion']> {
		const parent = dirname(folder);
		if (parent.path !== folder.path && (await this._readWorkspaceFolderFacts(parent)).isWorkspace) {
			return { uri: parent, name: basename(parent), relation: 'parent' };
		}
		try {
			const stat = await this.fileService.resolve(folder);
			const dirs = (stat.children ?? []).filter(c => c.isDirectory && !c.name.startsWith('.')).slice(0, 50);
			const found: URI[] = [];
			for (const d of dirs) {
				if ((await this._readWorkspaceFolderFacts(d.resource)).isWorkspace) {
					found.push(d.resource);
				}
			}
			if (found.length === 1) {
				return { uri: found[0], name: basename(found[0]), relation: 'child' };
			}
		} catch {
			// not a readable folder
		}
		return undefined;
	}

	async addExistingWorkspace(uri: URI): Promise<IExistingWorkspaceAddResult> {
		await this.activeUserInitPromise;
		const folderUri = uri.path.endsWith('.code-workspace') ? dirname(uri) : uri;
		const folderName = basename(folderUri);
		const facts = await this._readWorkspaceFolderFacts(folderUri);
		const items = facts.isWorkspace ? (await this.getWorkspaces()).filter(w => !w.isMissing) : [];
		const listed: (IListedWorkspaceRef & { readonly item: IWorkspaceItem })[] = [];
		for (const item of items) {
			const base = item.uri.path.endsWith('.code-workspace') ? dirname(item.uri) : item.uri;
			const code = item.code?.toUpperCase(); // UI-86: already read from the workspace's files
			listed.push({ path: base.path, name: basename(base), code, item });
		}
		const removedPaths = this.getRemovedWorkspaceUris().map(u => URI.parse(u).path);
		const decision = decideExistingWorkspaceAdd(folderUri.path, facts, listed, removedPaths, !isLinux);
		let workspaceUri: URI | undefined;
		let suggestion: IExistingWorkspaceAddResult['suggestion'];
		switch (decision.kind) {
			case 'add':
				// registration only: the saved list and the removed list in profile storage, never a file in the folder
				await this.saveWorkspace(folderUri);
				workspaceUri = folderUri;
				break;
			case 'alreadyListed': {
				const match = listed.find(l => l.path === decision.workspace.path);
				if (match && !match.item.isSaved) {
					await this.saveWorkspace(match.item.uri); // shown from the recent / open folders only: keep it listed
				}
				workspaceUri = match?.item.uri ?? folderUri;
				break;
			}
			case 'insideListed':
			case 'containsListed':
			case 'codeClash':
				workspaceUri = listed.find(l => l.path === decision.workspace.path)?.item.uri;
				break;
			case 'notWorkspace':
				suggestion = await this._findNearbyWorkspace(folderUri);
				break;
		}
		const message = describeExistingWorkspaceAdd(decision, folderName, suggestion);
		return { decision, folderUri, workspaceUri, message, suggestion, code: facts.code, title: facts.title };
	}

	async removeWorkspace(uri: URI): Promise<void> {
		await this.removeSavedWorkspace(uri);
	}

	async saveWorkspace(uri: URI): Promise<void> {
		const uris = this.getSavedWorkspaceUris();
		const normUriStr = this.normalizeUriString(uri);

		// Remove from removed blacklist if re-added explicitly
		const removed = this.getRemovedWorkspaceUris();
		if (removed.includes(normUriStr)) {
			const updatedRemoved = removed.filter(u => u !== normUriStr);
			this.saveRemovedWorkspaceUris(updatedRemoved);
		}

		// Check if uri is a sub-directory of another saved workspace or current workspace folder
		const targetPath = uri.path.endsWith('.code-workspace') ? dirname(uri).path : uri.path;
		const currentWorkspace = this.workspaceContextService.getWorkspace();
		const allRootPaths = [
			...currentWorkspace.folders.map(f => f.uri.path),
			...uris.map(u => {
				const p = URI.parse(u);
				return p.path.endsWith('.code-workspace') ? dirname(p).path : p.path;
			})
		];

		const isSubFolder = allRootPaths.some(rootPath => rootPath !== targetPath && targetPath.startsWith(rootPath + '/'));
		if (isSubFolder) {
			// Sub-folders are managed inside parent workspace tree, never registered as top-level root cards!
			return;
		}

		if (!uris.includes(normUriStr)) {
			uris.push(normUriStr);
			this.saveWorkspaceUris(uris);
		}
		this._onDidChangeWorkspaces.fire();
	}

	async removeSavedWorkspace(uri: URI): Promise<void> {
		const normUriStr = this.normalizeUriString(uri);
		const uris = this.getSavedWorkspaceUris();
		const updated = uris.filter(u => u !== normUriStr);
		this.saveWorkspaceUris(updated);

		const removed = this.getRemovedWorkspaceUris();
		if (!removed.includes(normUriStr)) {
			removed.push(normUriStr);
			this.saveRemovedWorkspaceUris(removed);
		}

		await this.entityPersistenceService.removeSnapshot(uri);
		try {
			await this.workspacesService.removeRecentlyOpened([uri]);
		} catch {
			// ignore
		}
		this._onDidChangeWorkspaces.fire();
	}

	async createWorkspace(options: ICreateResourceOptions): Promise<ICreateWorkspaceResult> {
		// UI-40: nothing is created before the signed-in account is confirmed
		assertAnyAgentWriteAllowed();
		// A workspace is only created where the user chose (CI-26): there is no default location
		if (!options.targetParentUri) {
			throw new Error('No location was chosen for the new workspace. Pick the parent folder with the folder picker and try again.');
		}
		const parentFolderUri = URI.file(options.targetParentUri.fsPath);
		const sanitizedName = options.name.replace(/[^a-zA-Z0-9_-]/g, '-');
		const targetBaseUri = URI.joinPath(parentFolderUri, sanitizedName);

		const wsCode = options.code ? options.code.toUpperCase().replace(/[^A-Z0-9]/g, '') : this.generateWorkspaceCodeFromName(options.name);

		const alreadyExists = await this.fileService.exists(targetBaseUri);

		// UI-85: the folder already is a workspace: only register it (same path as "Add Existing Workspace..."), never
		// rewrite its .agents files, attachments or git settings
		if (alreadyExists && (await this._readWorkspaceFolderFacts(targetBaseUri)).isWorkspace) {
			const existing = await this.addExistingWorkspace(targetBaseUri);
			if (existing.decision.kind !== 'add' && existing.decision.kind !== 'alreadyListed') {
				throw new Error(existing.message.message);
			}
			return { alreadyExists: true, registeredOnly: true, uri: existing.workspaceUri ?? targetBaseUri };
		}

		// If git repository is specified, ensure Git is cloned / initialized and ready BEFORE creating files
		if (options.gitRepoUrl) {
			await this.ensureGitRepositoryReady(targetBaseUri, options.gitRepoUrl, options.gitBranch);
		} else {
			if (!alreadyExists) {
				try {
					await this.fileService.createFolder(targetBaseUri);
				} catch (err) {
					// Permission denied (e.g. macOS privacy): stop with a clear error, never fall back to another folder
					throw toFolderAccessError(err, targetBaseUri);
				}
			}
		}

		let attachmentNames: string[] | undefined;
		if (options.attachments && options.attachments.length > 0) {
			const attachmentsDir = URI.joinPath(targetBaseUri, 'attachments');
			if (!await this.fileService.exists(attachmentsDir)) {
				await this.fileService.createFolder(attachmentsDir);
			}
			attachmentNames = [];
			for (const attUri of options.attachments) {
				const fileName = attUri.path.split('/').filter(Boolean).pop() || 'attachment';
				const destUri = URI.joinPath(attachmentsDir, fileName);
				try {
					await this.fileService.copy(attUri, destUri, true);
					attachmentNames.push(fileName);
				} catch {
					// ignore
				}
			}
		}

		const customMetadata = options.customMetadata || {};
		if (options.labelDefinitions && options.labelDefinitions.length > 0) {
			customMetadata[TICKET_LABELS_METADATA_KEY] = serializeLabelDefinitions(options.labelDefinitions);
		}

		await this.entityPersistenceService.writeEntity4MDFiles({
			entityUri: targetBaseUri.toString(),
			entityName: options.name,
			title: options.title || options.name,
			entityType: 'workspace',
			entityCode: wsCode,
			ownerAccount: this.activeUserEmail || 'unauthenticated',
			createdAt: '',
			description: options.description || `Workspace for ${options.name}`,
			status: options.status || 'open',
			priority: options.priority || 'Medium',
			assignedAgentId: options.assignedAgentId,
			assignedAgentName: options.assignedAgentName,
			agentRulePrompt: options.agentRulePrompt,
			attachments: attachmentNames,
			typeDefinition: options.typeDefinition,
			typePrompt: options.typePrompt,
			ticketPrompt: options.ticketPrompt,
			git: (options.gitRepoUrl || options.gitBranch) ? { remoteUrl: options.gitRepoUrl, branch: options.gitBranch } : undefined,
			customMetadata
		}, targetBaseUri, false);

		await this.addWorkspace(targetBaseUri, options.name);
		return { alreadyExists, uri: targetBaseUri };
	}

	async createWorkspaceWithNameAndPath(name: string, parentLocationUri: URI, description?: string): Promise<ICreateWorkspaceResult> {
		return this.createWorkspace({ name, targetParentUri: parentLocationUri, description, type: 'workspace' });
	}

	private async ensureGitRepositoryReady(targetFolderUri: URI, gitRepoUrl: string, gitBranch?: string): Promise<void> {
		const targetPath = targetFolderUri.fsPath;
		const dotGitUri = URI.joinPath(targetFolderUri, '.git');

		// 1. If .git already exists in target folder, ensure remote & branch are aligned
		if (await this.fileService.exists(dotGitUri)) {
			await this._configureExistingGitRepo(dotGitUri, gitRepoUrl, gitBranch);
			try {
				await this.commandService.executeCommand('git.openRepository', targetPath);
			} catch { }
			return;
		}

		// 2. Check if target folder exists
		const folderExists = await this.fileService.exists(targetFolderUri);
		if (folderExists) {
			const stat = await this.fileService.resolve(targetFolderUri);
			const children = (stat.children || []).filter(c => c.name !== '.DS_Store');
			if (children.length > 0) {
				// Non-empty folder without git: initialize git directly in this folder
				await this._initGitInExistingFolder(targetFolderUri, gitRepoUrl, gitBranch);
				try {
					await this.commandService.executeCommand('git.openRepository', targetPath);
				} catch { }
				return;
			} else {
				// Empty folder: remove it so git clone can create it cleanly without collision
				try {
					await this.fileService.del(targetFolderUri, { recursive: true });
				} catch { }
			}
		}

		// 3. Ensure parent folder exists before clone
		const parentUri = dirname(targetFolderUri);
		if (!await this.fileService.exists(parentUri)) {
			await this.fileService.createFolder(parentUri);
		}

		// 4. Execute clone via VS Code's git extension command
		let cloneError: unknown = null;
		try {
			await this.commandService.executeCommand('_git.cloneRepository', gitRepoUrl, targetPath);
		} catch (err) {
			cloneError = err;
		}

		// 5. Verify whether .git exists
		const gitCreated = await this.fileService.exists(dotGitUri);
		if (!gitCreated) {
			// If clone command was unavailable or failed, attempt direct repo init fallback
			try {
				await this._initGitInExistingFolder(targetFolderUri, gitRepoUrl, gitBranch);
			} catch (fallbackErr) {
				const errMsg = cloneError ? ((cloneError as { message?: unknown }).message || cloneError) : ((fallbackErr as { message?: unknown }).message || fallbackErr);
				throw new Error(`Git clone failed for '${gitRepoUrl}': ${errMsg}`);
			}
		} else {
			if (gitBranch) {
				await this._ensureGitBranch(dotGitUri, gitBranch);
			}
		}

		// 6. Tell VS Code Git extension to immediately open and manage this repository
		try {
			await this.commandService.executeCommand('git.openRepository', targetPath);
		} catch { }
	}

	private async _initGitInExistingFolder(folderUri: URI, gitRepoUrl: string, gitBranch?: string): Promise<void> {
		if (!await this.fileService.exists(folderUri)) {
			await this.fileService.createFolder(folderUri);
		}
		const dotGitUri = URI.joinPath(folderUri, '.git');
		if (!await this.fileService.exists(dotGitUri)) {
			await this.fileService.createFolder(dotGitUri);
		}
		const objectsUri = URI.joinPath(dotGitUri, 'objects');
		if (!await this.fileService.exists(objectsUri)) {
			await this.fileService.createFolder(objectsUri);
		}
		const refsHeadsUri = URI.joinPath(dotGitUri, 'refs', 'heads');
		if (!await this.fileService.exists(refsHeadsUri)) {
			await this.fileService.createFolder(refsHeadsUri);
		}
		const refsTagsUri = URI.joinPath(dotGitUri, 'refs', 'tags');
		if (!await this.fileService.exists(refsTagsUri)) {
			await this.fileService.createFolder(refsTagsUri);
		}

		const branch = gitBranch || 'main';
		const headUri = URI.joinPath(dotGitUri, 'HEAD');
		await this.fileService.writeFile(headUri, VSBuffer.fromString(`ref: refs/heads/${branch}\n`));

		const configUri = URI.joinPath(dotGitUri, 'config');
		const configStr = `[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n\tlogallrefupdates = true\n\tignorecase = true\n\tprecomposeunicode = true\n[remote "origin"]\n\turl = ${gitRepoUrl}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch "${branch}"]\n\tremote = origin\n\tmerge = refs/heads/${branch}\n`;
		await this.fileService.writeFile(configUri, VSBuffer.fromString(configStr));

		const descUri = URI.joinPath(dotGitUri, 'description');
		await this.fileService.writeFile(descUri, VSBuffer.fromString('Unnamed repository\n'));
	}

	private async _configureExistingGitRepo(dotGitUri: URI, gitRepoUrl: string, gitBranch?: string): Promise<void> {
		try {
			const configUri = URI.joinPath(dotGitUri, 'config');
			if (await this.fileService.exists(configUri)) {
				let content = (await this.fileService.readFile(configUri)).value.toString();
				if (!content.includes('[remote "origin"]')) {
					content += `\n[remote "origin"]\n\turl = ${gitRepoUrl}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`;
					await this.fileService.writeFile(configUri, VSBuffer.fromString(content));
				}
			}
			if (gitBranch) {
				await this._ensureGitBranch(dotGitUri, gitBranch);
			}
		} catch (err) {
			console.warn('Failed to configure existing git repo:', err);
		}
	}

	private async _ensureGitBranch(dotGitUri: URI, gitBranch: string): Promise<void> {
		try {
			const headUri = URI.joinPath(dotGitUri, 'HEAD');
			if (await this.fileService.exists(headUri)) {
				const currentHead = (await this.fileService.readFile(headUri)).value.toString().trim();
				if (currentHead.startsWith('ref: refs/heads/') && currentHead !== `ref: refs/heads/${gitBranch}`) {
					await this.fileService.writeFile(headUri, VSBuffer.fromString(`ref: refs/heads/${gitBranch}\n`));
				}
			}
		} catch (err) {
			console.warn('Failed to ensure git branch:', err);
		}
	}

	async reorderWorkspaces(sourceId: string, targetId: string): Promise<void> {
		// optional order persistence logic
	}

	private async _readChildEntityMetadataFast(
		childUri: URI,
		fallbackName: string
	): Promise<{ type: ResourceType; status?: string; labels?: string[]; ticketId?: string; title?: string; headTruncated?: boolean; independent?: boolean; recency?: ITicketRecency }> {
		const cacheKey = this.normalizeUriString(childUri);
		const snap = this.getMetadataSnapshot(childUri);
		const cached = this._childEntityMetaCache.get(cacheKey);
		if (cached && (Date.now() - cached.timestamp) < 300000) {
			const resolvedId = cached.ticketId || snap?.ticketId || fallbackName;
			const resolvedTitle = cached.title || (snap?.title && snap.title !== resolvedId && snap.title !== fallbackName ? snap.title : undefined);
			return {
				type: cached.type !== 'folder' ? cached.type : (snap?.entityType || cached.type),
				status: cached.status,
				labels: cached.labels,
				ticketId: resolvedId,
				title: resolvedTitle,
				headTruncated: cached.headTruncated,
				independent: cached.independent,
				recency: cached.recency
			};
		}

		const configDir = URI.joinPath(childUri, '.agents');
		const ticketUris = [URI.joinPath(configDir, 'ticket.md'), URI.joinPath(childUri, 'ticket.md')];

		let detectedType: ResourceType | undefined;
		let detectedStatus: string | undefined;
		let detectedLabels: string[] | undefined;
		let ticketIdFromTicket = '';
		let titleFromTicket = '';
		let foundTicketFile = false;
		let headTruncated = false;
		let independent = false;
		let recency: ITicketRecency | undefined;

		for (const uri of ticketUris) {
			try {
				// UI-43: Status, Labels and the Link section follow the "Self Defined Data Value" block (grows with
				// stored card results): a cut head that lacks one of them is followed by a full read
				const read = await readTicketMdForFields(this.fileService, uri, TICKET_MD_TREE_FIELDS);
				const text = read.text;
				foundTicketFile = true;
				// only a file beyond the full-read cap leaves the CI-64 flag undecided
				headTruncated = read.truncated && !read.headAndTail && !hasTopLevelTicketField(text, INDEPENDENT_FROM_PARENT_FIELD_KEY);
				independent = readIndependentFromParent(text);
				recency = readTicketRecency(text);

				const typeMatch = text.match(/-\s+\*\*Ticket\s+Type\*\*:\s*([^\r\n]+)/i) || text.match(/-\s+\*\*Entity\s+Type\*\*:\s*([^\r\n]+)/i);
				if (typeMatch && typeMatch[1]) {
					const cleaned = typeMatch[1].trim().replace(/^[`'"]+|[`'"]+$/g, '').trim();
					if (cleaned && cleaned.toLowerCase() !== 'none') {
						detectedType = cleaned.toLowerCase() as ResourceType;
					}
				}

				// the top-level line first (a card titled "Status" in the data block is no ticket status), else an
				// indented one as before
				detectedStatus = readTicketStatus(text) ?? text.match(/^[ \t]+-\s*\*\*Status\*\*:[ \t]*(\S[^\r\n]*)/im)?.[1].trim();
				const labels = readTicketLabels(text);
				if (labels.length > 0) {
					detectedLabels = labels;
				}

				const idMatch = text.match(/-\s+\*\*(?:Ticket|Entity)\s+ID\*\*:\s*([^\r\n]+)/i);
				if (idMatch && idMatch[1]) {
					const v = idMatch[1].trim().replace(/^[`'"]+|[`'"]+$/g, '');
					if (v && v !== 'None') {
						ticketIdFromTicket = v;
					}
				}

				const tMatch = text.match(/-\s+\*\*Title\*\*:\s*([^\r\n]+)/i);
				if (tMatch && tMatch[1]) {
					const v = tMatch[1].trim().replace(/^[`'"]+|[`'"]+$/g, '');
					if (v && v !== 'None') {
						titleFromTicket = v;
					}
				}
				break;
			} catch {
				// file does not exist or unreadable, try next
			}
		}

		let ticketIdFromReadme = '';
		let titleFromReadme = '';
		let h1FromReadme = '';

		// Only read README.md if ticket.md did not already supply both ticketId and title
		if (!foundTicketFile || !ticketIdFromTicket || !titleFromTicket) {
			const readmeUris = [URI.joinPath(configDir, 'README.md'), URI.joinPath(childUri, 'README.md')];
			for (const uri of readmeUris) {
				try {
					const content = await readFileRange(this.fileService, uri, { length: 8192 });
					const text = content.value.toString();
					const idMatch = text.match(/-\s+\*\*(?:Ticket|Entity)\s+ID\*\*:\s*([^\r\n]+)/i);
					if (idMatch && idMatch[1]) {
						const v = idMatch[1].trim().replace(/^[`'"]+|[`'"]+$/g, '');
						if (v && v !== 'None') {
							ticketIdFromReadme = v;
						}
					}
					const tMatch = text.match(/-\s+\*\*Title\*\*:\s*([^\r\n]+)/i);
					if (tMatch && tMatch[1]) {
						const v = tMatch[1].trim().replace(/^[`'"]+|[`'"]+$/g, '');
						if (v && v !== 'None') {
							titleFromReadme = v;
						}
					}
					const h1Match = text.match(/^#\s+([^\r\n]+)/m);
					if (h1Match && h1Match[1]) {
						const v = h1Match[1].trim();
						if (v && v !== 'None') {
							h1FromReadme = v;
						}
					}
					break;
				} catch {
					// ignore
				}
			}
		}

		if (!detectedType) {
			if (snap?.entityType && snap.entityType !== 'folder') {
				detectedType = snap.entityType;
			} else {
				try {
					const stat = await this.fileService.resolve(configDir);
					if (stat.children) {
						for (const child of stat.children) {
							if (!child.isDirectory && child.name.endsWith('.md')) {
								const nameLower = child.name.toLowerCase();
								if (nameLower !== 'instruction.md' && nameLower !== 'readme.md' && nameLower !== 'work_log.md' && nameLower !== 'worklog.md' && nameLower !== 'ticket.md' && nameLower !== 'tickets.md') {
									detectedType = child.name.substring(0, child.name.length - 3) as ResourceType;
									break;
								}
							}
						}
					}
				} catch {
					// ignore
				}
			}
		}

		const finalType: ResourceType = detectedType || 'folder';
		const resolvedTicketId = ticketIdFromTicket || ticketIdFromReadme || snap?.ticketId || fallbackName;
		let resolvedTitle = '';
		if (titleFromReadme && titleFromReadme !== resolvedTicketId && titleFromReadme !== fallbackName) {
			resolvedTitle = titleFromReadme;
		} else if (titleFromTicket && titleFromTicket !== resolvedTicketId && titleFromTicket !== fallbackName) {
			resolvedTitle = titleFromTicket;
		} else if (snap?.title && snap.title !== resolvedTicketId && snap.title !== fallbackName) {
			resolvedTitle = snap.title;
		} else if (h1FromReadme && h1FromReadme !== resolvedTicketId && h1FromReadme !== fallbackName) {
			resolvedTitle = h1FromReadme;
		} else {
			resolvedTitle = titleFromReadme || titleFromTicket || snap?.title || '';
		}

		const entry = {
			type: finalType,
			status: detectedStatus,
			labels: detectedLabels,
			ticketId: resolvedTicketId,
			title: resolvedTitle || undefined,
			headTruncated,
			independent,
			recency,
			timestamp: Date.now()
		};
		this._childEntityMetaCache.set(cacheKey, entry);
		return entry;
	}

	async scanWorkspaceChildren(workspaceUri: URI, includeRemoved: boolean = false): Promise<IWorkspaceChildItem[]> {
		const page = await this.scanWorkspaceChildrenPaginated(workspaceUri, includeRemoved, undefined);
		return page.items;
	}

	async scanWorkspaceChildrenPaginated(
		workspaceUri: URI,
		includeRemoved: boolean = false,
		limit?: number
	): Promise<IWorkspaceChildrenPage> {
		let targetBase = workspaceUri;
		if (workspaceUri.path.endsWith('.code-workspace')) {
			targetBase = dirname(workspaceUri);
		}

		try {
			const stat = await this.fileService.resolve(targetBase);
			if (!stat.children || stat.children.length === 0) {
				return { items: [], totalCount: 0, hasMore: false };
			}

			const validChildren = stat.children.filter(child => {
				if (child.name.startsWith('.') || child.name.startsWith('~')) {
					return false;
				}
				if (!child.isDirectory && (child.name === 'desktop.ini' || child.name === 'Thumbs.db')) {
					return false;
				}
				return true;
			});

			if (validChildren.length === 0) {
				return { items: [], totalCount: 0, hasMore: false };
			}

			// Deterministic natural sort so paginated slices are stable
			validChildren.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

			const statusOf = await this._statusResolver(targetBase);
			const childrenItems: IWorkspaceChildItem[] = [];
			const BATCH_SIZE = 25;
			let processedCount = 0;

			for (let i = 0; i < validChildren.length; i += BATCH_SIZE) {
				const slice = validChildren.slice(i, i + BATCH_SIZE);
				const batchResults = await Promise.all(slice.map(async (child): Promise<IWorkspaceChildItem | null> => {
					if (!child.isDirectory) {
						return {
							id: child.resource.toString(),
							name: child.name,
							type: 'file',
							uri: child.resource
						};
					}

					const childUri = child.resource;
					const meta = await this._readChildEntityMetadataFast(childUri, child.name);
					const childStatus = meta.status;
					const isRemoved = this._isRemovedStatus(childStatus, await statusOf(meta.type, childUri));

					if (isRemoved && !includeRemoved) {
						return null;
					}

					return {
						id: childUri.toString(),
						name: child.name,
						type: meta.type,
						ticketId: meta.ticketId,
						title: meta.title,
						status: childStatus,
						labels: meta.labels,
						uri: childUri
					};
				}));

				for (const item of batchResults) {
					if (item) {
						childrenItems.push(item);
					}
				}
				processedCount += slice.length;

				if (limit !== undefined && limit > 0 && childrenItems.length >= limit) {
					break;
				}
			}

			const unscannedCount = Math.max(0, validChildren.length - processedCount);
			const totalCount = childrenItems.length + unscannedCount;
			const hasMore = limit !== undefined && limit > 0
				? (childrenItems.length > limit || unscannedCount > 0)
				: false;
			const finalItems = (limit !== undefined && limit > 0 && childrenItems.length > limit)
				? childrenItems.slice(0, limit)
				: childrenItems;

			return {
				items: finalItems,
				totalCount,
				hasMore
			};
		} catch {
			return { items: [], totalCount: 0, hasMore: false };
		}
	}

	/**
	 * Whether a ticket with `status` is hidden from the tree unless "show removed items" is on (CI-88: Archived is not).
	 * CI-95: by the category its template gives the status (a status outside the template: guessed from the name).
	 */
	private _isRemovedStatus(status: string | undefined, info: ITicketStatusInfo): boolean {
		return !!status?.trim() && info.getCategory(status) === 'Removed';
	}

	/**
	 * UI-20: the failure signals of one ticket folder besides its status: last_run.json and the head of
	 * workflow_runs.json (workflow tickets only); CI-64: the Independent from Parent flag (from the cached 8KB head,
	 * or the whole ticket.md when the head was cut).
	 */
	private async _readTicketFailureSignals(ticketUri: URI, meta: { type: ResourceType; status?: string; headTruncated?: boolean; independent?: boolean }): Promise<Pick<ISubtreeLevelEntry, 'lastRun' | 'workflowRun' | 'independent' | 'ownChecks'>> {
		const configDir = URI.joinPath(ticketUri, '.agents');
		let independent = meta.independent;
		// the Link section (CI-64 flag) may follow a truncated head
		if (meta.headTruncated) {
			for (const uri of [URI.joinPath(configDir, 'ticket.md'), URI.joinPath(ticketUri, 'ticket.md')]) {
				try {
					const fullText = (await readFileRange(this.fileService, uri, { length: TICKET_MD_MAX_BYTES })).value.toString();
					independent = readIndependentFromParent(fullText);
					// remember the full read in the metadata cache (dropped with it when ticket.md changes)
					const cachedMeta = this._childEntityMetaCache.get(this.normalizeUriString(ticketUri));
					if (cachedMeta) {
						cachedMeta.independent = independent;
						cachedMeta.headTruncated = false;
					}
					break;
				} catch {
					// try the next location
				}
			}
		}
		let lastRun: ITicketLastRunRecord | undefined;
		try {
			// The outcome of the last ticket run (CI-58: a run no longer writes its result into the Status)
			lastRun = parseTicketLastRunRecord((await readFileRange(this.fileService, URI.joinPath(configDir, TICKET_LAST_RUN_FILE_NAME), { length: 16384 })).value.toString());
		} catch {
			// never ran (or ran before UI-20: a legacy Status `Failed` alone explains the failure)
		}
		let workflowRun: IWorkflowRunHead | undefined;
		if (String(meta.type).toLowerCase() === 'workflow') {
			try {
				workflowRun = parseWorkflowRunsHead((await readFileRange(this.fileService, URI.joinPath(configDir, 'workflow_runs.json'), { length: 4096 })).value.toString());
			} catch {
				// never ran
			}
		}
		// UI-23 / CI-72: a Freestyle ticket's own structure may hold Check cards
		let ownChecks = false;
		if (isFreestyleTicketType(String(meta.type))) {
			try {
				ownChecks = hasCheckComponent((await readFreestyleSchema(this.fileService, ticketUri))?.fields);
			} catch {
				ownChecks = false;
			}
		}
		return { lastRun, workflowRun, independent, ownChecks };
	}

	/**
	 * UI-62: how many sub-tree levels one summary loads at once. A wide tree (Find-Jobs: ~1400 ticket and plain folders)
	 * loaded all at once floods the file service (each level then takes ~20 s); each summary has its own slots, so a big
	 * workspace never holds up the others.
	 */
	private static readonly SUBTREE_LEVEL_CONCURRENCY = 16;

	/** A limiter: `run`s go through at most `slots` at a time, in order. */
	private static _limiter(slots: number): <T>(run: () => Promise<T>) => Promise<T> {
		let inUse = 0;
		const queue: (() => void)[] = [];
		return async <T>(run: () => Promise<T>): Promise<T> => {
			if (inUse >= slots) {
				await new Promise<void>(resolve => queue.push(resolve));
			} else {
				inUse++;
			}
			try {
				return await run();
			} finally {
				const next = queue.shift();
				if (next) {
					next(); // the slot passes on
				} else {
					inUse--;
				}
			}
		};
	}

	/**
	 * The direct child ticket folders of `folderUri`, and (UI-62) its plain sub-folders as `folder` entries (cached;
	 * reuses the cached 8KB ticket.md metadata reads).
	 */
	private _loadSubtreeLevel(folderUri: URI): Promise<readonly ISubtreeLevelEntry[]> {
		const key = this.normalizeUriString(folderUri);
		const inFlight = this._subtreeLevelInFlight.get(key);
		if (inFlight) {
			return inFlight;
		}
		const computation = { key, isSummary: false, dirty: false };
		this._subtreeComputations.add(computation);
		const promise = (async () => {
			let children;
			try {
				children = (await this.fileService.resolve(folderUri)).children || [];
			} catch {
				return [];
			}
			// UI-105: a symlinked folder is not followed (a link to a parent folder made the scan repeat the whole tree
			// down to the depth cap, filling the ticket index with copies of every ticket)
			const dirs = children.filter(c => c.isDirectory && !c.isSymbolicLink && !c.name.startsWith('.') && !c.name.startsWith('~') && c.name !== 'node_modules' && c.name !== 'attachments');
			const entries: ISubtreeLevelEntry[] = [];
			const BATCH_SIZE = 25;
			for (let i = 0; i < dirs.length; i += BATCH_SIZE) {
				const slice = dirs.slice(i, i + BATCH_SIZE);
				const levelEntries = await Promise.all(slice.map(async (d): Promise<ISubtreeLevelEntry | undefined> => {
					const meta = await this._readChildEntityMetadataFast(d.resource, d.name);
					if (meta.type === 'file') {
						return undefined;
					}
					if (meta.type === 'folder') {
						// UI-62: workflows file tickets under plain folders (job_search/<role>/...): kept for the search
						return { uri: d.resource, label: d.name, ticketId: '', type: 'folder', folder: true };
					}
					const ticketId = meta.ticketId || d.name;
					const label = meta.title && meta.title !== ticketId ? `${ticketId} ${meta.title}` : ticketId;
					return { uri: d.resource, status: meta.status, label, ticketId, title: meta.title, type: String(meta.type), recency: meta.recency, ...await this._readTicketFailureSignals(d.resource, meta) };
				}));
				for (const entry of levelEntries) {
					if (entry) {
						entries.push(entry);
					}
				}
			}
			if (!computation.dirty) {
				this._subtreeLevelCache.set(key, { entries, timestamp: Date.now() });
			}
			return entries;
		})();
		this._subtreeLevelInFlight.set(key, promise);
		const done = () => {
			this._subtreeComputations.delete(computation);
			if (this._subtreeLevelInFlight.get(key) === promise) {
				this._subtreeLevelInFlight.delete(key);
			}
		};
		promise.then(done, done);
		return promise;
	}

	private _subtreeBaseUri(folderUri: URI): URI {
		return folderUri.path.endsWith('.code-workspace') ? dirname(folderUri) : folderUri;
	}

	peekTicketFailure(ticketUri: URI): ITicketFailure | undefined {
		return this._ticketFailures.get(this.normalizeUriString(ticketUri));
	}

	peekTicketCheckRun(ticketUri: URI): ITicketCheckRun | undefined {
		return this._ticketCheckRuns.get(this.normalizeUriString(ticketUri));
	}

	/**
	 * UI-23 / CI-72: per ticket type, whether its template has a Check card (templates of the workspace of `folder`,
	 * cached briefly; dropped when templates change). The templates service is looked up lazily (it depends on this
	 * service); without it no template has one.
	 */
	private async _checkTemplatesResolver(folder: URI): Promise<(type: string) => boolean> {
		const none = () => false;
		let root: URI;
		try {
			root = await this.findWorkspaceRootUri(folder);
		} catch {
			root = folder;
		}
		const key = this.normalizeUriString(root);
		const cached = this._checkTemplateCache.get(key);
		if (cached && Date.now() - cached.at < 30000) {
			return cached.hasChecks;
		}
		try {
			const modules = await this._templatesOfRoot(root);
			const memo = new Map<string, boolean>();
			const hasChecks = (type: string) => {
				const k = (type || '').toLowerCase();
				let has = memo.get(k);
				if (has === undefined) {
					has = hasCheckComponent(findTemplateForType(modules, type)?.fields);
					memo.set(k, has);
				}
				return has;
			};
			this._checkTemplateCache.set(key, { at: Date.now(), hasChecks });
			return hasChecks;
		} catch {
			return none;
		}
	}

	peekTicketIndependentFromParent(ticketUri: URI): boolean {
		return this._ticketIndependent.has(this.normalizeUriString(ticketUri));
	}

	peekTicketSubtreeSummary(folderUri: URI): ITicketSubtreeSummary | undefined {
		return this._subtreeSummaryCache.get(this.normalizeUriString(this._subtreeBaseUri(folderUri)))?.summary;
	}

	/** UI-21: flattened rows per workspace sub-tree summary (a new summary object means its rows are rebuilt). */
	private readonly _ticketSearchRows = new WeakMap<ITicketSubtreeSummary, { workspaceKey: string; workspaceName: string; entries: readonly ITicketSearchEntry[] }>();

	async getTicketSearchIndex(): Promise<ITicketSearchIndex> {
		const workspaces = (await this.getWorkspaces()).filter(w => !w.isMissing);
		let truncated = false;
		const lists = await Promise.all(workspaces.map(async (ws): Promise<readonly ITicketSearchEntry[]> => {
			let summary: ITicketSubtreeSummary;
			try {
				summary = await this.getTicketSubtreeSummary(ws.uri);
			} catch {
				return [];
			}
			truncated ||= summary.truncated;
			const workspaceKey = canonicalTreeKey(ws.id);
			const workspaceName = this.getMetadataSnapshot(ws.uri)?.title || ws.name;
			const memo = this._ticketSearchRows.get(summary);
			if (memo && memo.workspaceKey === workspaceKey && memo.workspaceName === workspaceName) {
				return memo.entries;
			}
			const entries = flattenTicketSubtree(summary, { key: workspaceKey, name: workspaceName, resource: ws.uri });
			this._ticketSearchRows.set(summary, { workspaceKey, workspaceName, entries });
			return entries;
		}));
		return { entries: lists.flat(), truncated };
	}

	getTicketSubtreeSummary(folderUri: URI): Promise<ITicketSubtreeSummary> {
		const base = this._subtreeBaseUri(folderUri);
		const key = this.normalizeUriString(base);
		const cached = this._subtreeSummaryCache.get(key);
		if (cached && !cached.stale && (Date.now() - cached.timestamp) < WorkspacesExplorerService.SUBTREE_CACHE_TTL) {
			return Promise.resolve(cached.summary);
		}
		const inFlight = this._subtreeSummaryInFlight.get(key);
		if (inFlight) {
			return inFlight;
		}
		const computation = { key, isSummary: true, dirty: false };
		this._subtreeComputations.add(computation);
		const promise = (async (): Promise<ITicketSubtreeSummary> => {
			const statusOf = await this._statusResolver(base);
			const templateHasChecks = await this._checkTemplatesResolver(base);
			const maxDepth = WorkspacesExplorerService.SUBTREE_MAX_DEPTH;
			const maxNodes = WorkspacesExplorerService.SUBTREE_MAX_NODES;
			let nodeCount = 0;
			let truncated = false;
			const visited = new Set<string>();
			const withLevelSlot = WorkspacesExplorerService._limiter(WorkspacesExplorerService.SUBTREE_LEVEL_CONCURRENCY);
			const levelOf = (uri: URI) => {
				const level = this._subtreeLevelCache.get(this.normalizeUriString(uri));
				return level && (Date.now() - level.timestamp) < WorkspacesExplorerService.SUBTREE_CACHE_TTL ? level.entries : withLevelSlot(() => this._loadSubtreeLevel(uri));
			};
			/** The tickets below `uri` and (UI-62) its plain folders with the tickets inside them. */
			const build = async (uri: URI, depth: number): Promise<{ nodes: ITicketSubtreeNode[]; folders: ITicketSubtreeFolder[] }> => {
				const none = { nodes: [], folders: [] };
				const k = this.normalizeUriString(uri);
				if (visited.has(k)) {
					return none;
				}
				visited.add(k);
				if (depth > 0 && nodeCount >= maxNodes) {
					truncated = true;
					return none;
				}
				const level = await levelOf(uri);
				if (level.length === 0) {
					return none;
				}
				if (depth >= maxDepth) {
					truncated = true;
					return none;
				}
				// the direct children of the requested folder are always complete; deeper levels share the size budget
				let entries = level.filter(e => !e.folder);
				let folderEntries = level.filter(e => e.folder);
				if (depth > 0) {
					const room = Math.max(0, maxNodes - nodeCount);
					if (entries.length > room) {
						entries = entries.slice(0, room);
						truncated = true;
					}
					const folderRoom = Math.max(0, room - entries.length);
					if (folderEntries.length > folderRoom) {
						folderEntries = folderEntries.slice(0, folderRoom);
						truncated = true;
					}
				}
				nodeCount += entries.length + folderEntries.length;
				const [childLists, folderLists] = await Promise.all([
					Promise.all(entries.map(e => build(e.uri, depth + 1))),
					Promise.all(folderEntries.map(e => build(e.uri, depth + 1)))
				]);
				const infos = await Promise.all(entries.map(e => statusOf(e.type, e.uri)));
				const nodes = entries.map((e, i): ITicketSubtreeNode => {
					const removed = this._isRemovedStatus(e.status, infos[i]);
					const failure = detectTicketFailure({ status: e.status, removed, lastRun: e.lastRun, workflowRun: e.workflowRun });
					const failureKey = this.normalizeUriString(e.uri);
					if (failure) {
						this._ticketFailures.set(failureKey, failure);
					} else {
						this._ticketFailures.delete(failureKey);
					}
					if (e.independent) {
						this._ticketIndependent.set(failureKey, true);
					} else {
						this._ticketIndependent.delete(failureKey);
					}
					// UI-23 / CI-72: a ticket with a Check card (its own or its template's) shows its last run result
					const checkRun = !removed && (e.ownChecks || (!isFreestyleTicketType(e.type) && templateHasChecks(e.type))) ? describeTicketCheckRun(e.lastRun) : undefined;
					if (checkRun) {
						this._ticketCheckRuns.set(failureKey, checkRun);
					} else {
						this._ticketCheckRuns.delete(failureKey);
					}
					const below = childLists[i];
					return {
						category: e.status ? infos[i].getCategory(e.status) : undefined,
						removed,
						children: below.nodes,
						label: e.label,
						failure,
						checkRun,
						resource: e.uri,
						ticketId: e.ticketId,
						title: e.title,
						type: e.type,
						status: e.status,
						...(e.recency ? { recency: e.recency } : {}),
						...(e.lastRun ? { lastRun: e.lastRun } : {}),
						...(below.folders.length ? { folders: below.folders } : {})
					};
				});
				// UI-62: a folder without any ticket below it is left out
				const folders = folderEntries.flatMap((e, i): ITicketSubtreeFolder[] => {
					const below = folderLists[i];
					return below.nodes.length || below.folders.length
						? [{ resource: e.uri, name: e.label, children: below.nodes, ...(below.folders.length ? { folders: below.folders } : {}) }]
						: [];
				});
				return { nodes, folders };
			};
			const top = await build(base, 0);
			const summary: ITicketSubtreeSummary = { children: top.nodes, ...(top.folders.length ? { folders: top.folders } : {}), truncated };
			if (!computation.dirty) {
				this._subtreeSummaryCache.set(key, { summary, timestamp: Date.now(), stale: false });
			}
			return summary;
		})();
		this._subtreeSummaryInFlight.set(key, promise);
		const done = () => {
			this._subtreeComputations.delete(computation);
			if (this._subtreeSummaryInFlight.get(key) === promise) {
				this._subtreeSummaryInFlight.delete(key);
			}
		};
		promise.then(done, done);
		return promise;
	}

	async getWorkspaceChildren(workspaceUri: URI, includeRemoved: boolean = false): Promise<IWorkspaceChildItem[]> {
		const page = await this.scanWorkspaceChildrenPaginated(workspaceUri, includeRemoved, undefined);
		return page.items;
	}

	/** The templates service, looked up lazily (it depends on this service); undefined when unavailable. */
	private _customModulesService(): ICustomModulesService | undefined {
		try {
			const customModulesService = this.instantiationService.invokeFunction(accessor => accessor.get(ICustomModulesService));
			if (!this._listeningToTemplates) {
				this._listeningToTemplates = true;
				// a template changed (statuses, Check cards): lifecycles, chips and icons may change
				this._register(customModulesService.onDidChangeModules(() => this.refreshCaches()));
			}
			return customModulesService;
		} catch {
			return undefined;
		}
	}

	/** CI-95: the templates of a workspace root (CI-84: a workspace copy wins over the global template), cached briefly. */
	private _templatesOfRoot(root: URI, preferGlobal = false): Promise<readonly ICustomModule[]> {
		const key = `${preferGlobal ? 'global|' : ''}${this.normalizeUriString(root)}`;
		const cached = this._templatesCache.get(key);
		if (cached && Date.now() - cached.at < WorkspacesExplorerService.TEMPLATE_CACHE_TTL) {
			return cached.templates;
		}
		const service = this._customModulesService();
		const templates: Promise<readonly ICustomModule[]> = service
			? service.getCustomModules(root, preferGlobal ? { preferGlobal: true } : undefined).catch(err => {
				console.error('[WorkspacesExplorer] Failed to load templates:', err);
				return [];
			})
			: Promise.resolve([]);
		this._templatesCache.set(key, { at: Date.now(), templates });
		return templates;
	}

	private static readonly TEMPLATE_CACHE_TTL = 30000;

	private _statusInfoOfTemplate(template: ICustomModule): ITicketStatusInfo {
		let info = this._templateStatusInfos.get(template);
		if (!info) {
			info = buildTicketStatusInfo(template.statuses);
			this._templateStatusInfos.set(template, info);
		}
		return info;
	}

	private _freestyleStatusInfo(ticketUri: URI): Promise<ITicketStatusInfo> {
		const key = this.normalizeUriString(ticketUri);
		const cached = this._freestyleStatusCache.get(key);
		if (cached && Date.now() - cached.at < WorkspacesExplorerService.TEMPLATE_CACHE_TTL) {
			return cached.info;
		}
		const info = readFreestyleSchema(this.fileService, ticketUri)
			.then(schema => buildTicketStatusInfo(schema?.statuses))
			.catch(() => DEFAULT_TICKET_STATUS_INFO);
		this._freestyleStatusCache.set(key, { at: Date.now(), info });
		return info;
	}

	/**
	 * CI-95: resolves the lifecycle of the tickets below `folder` by type (one template lookup for all of them): the
	 * template's statuses, a Freestyle ticket's own structure, else the system default.
	 */
	private async _statusResolver(folder: URI): Promise<(type: string | undefined, ticketUri: URI) => Promise<ITicketStatusInfo>> {
		let root: URI;
		try {
			root = await this.findWorkspaceRootUri(folder);
		} catch {
			root = folder;
		}
		const templates = await this._templatesOfRoot(root);
		return async (type, ticketUri) => {
			if (isFreestyleTicketType(type)) {
				return this._freestyleStatusInfo(ticketUri);
			}
			const template = findTemplateForType(templates, type);
			return template ? this._statusInfoOfTemplate(template) : DEFAULT_TICKET_STATUS_INFO;
		};
	}

	public async getStatusInfoForTicket(ticketUri: URI, ticketType?: string): Promise<ITicketStatusInfo> {
		try {
			const type = ticketType ?? (await this._readChildEntityMetadataFast(ticketUri, ticketUri.path.split('/').filter(Boolean).pop() || '')).type;
			return await (await this._statusResolver(ticketUri))(type, ticketUri);
		} catch (err) {
			console.error('[WorkspacesExplorer] Failed to resolve the ticket\'s statuses:', err);
			return DEFAULT_TICKET_STATUS_INFO;
		}
	}

	public getAllTemplateStatuses(): Promise<ITemplateStatusUnion> {
		const cached = this._allTemplateStatuses;
		if (cached && Date.now() - cached.at < WorkspacesExplorerService.TEMPLATE_CACHE_TTL) {
			return cached.union;
		}
		const union = (async (): Promise<ITemplateStatusUnion> => {
			// the system default: tickets without a template (or whose template has no statuses) borrow it
			const sources = new Map<string, ITemplateStatusSource>([['', { name: 'System default' }]]);
			const add = (templates: readonly ICustomModule[]) => {
				for (const template of templates) {
					const source = templateSourceOf(template);
					const key = source ? source.uri.toString() : `id:${template.id.toLowerCase()}`;
					if (!sources.has(key)) {
						const where = source?.kind === 'workspace' ? (dirname(dirname(dirname(source.uri))).path.split('/').pop() || 'workspace') : 'global';
						sources.set(key, { name: `${template.name || template.id} (${where})`, statuses: template.statuses });
					}
				}
			};
			let roots: URI[] = [];
			try {
				roots = (await this.getWorkspaces()).map(w => w.uri.path.endsWith('.code-workspace') ? dirname(w.uri) : w.uri);
			} catch {
				roots = [];
			}
			if (roots.length === 0) {
				const service = this._customModulesService();
				add(service ? await service.getCustomModules(undefined, { preferGlobal: true }).catch(() => []) : []);
			}
			for (const root of roots) {
				// every global template (also those a workspace copy replaces), then the workspace's own copies
				add(await this._templatesOfRoot(root, true));
				add(await this._templatesOfRoot(root));
			}
			const result = buildTemplateStatusUnion(Array.from(sources.values()));
			if (result.conflicts.length > 0) {
				console.warn(`[WorkspacesExplorer] Status names with different categories in templates: ${result.conflicts.map(c => `${c.status} → ${c.chosen}`).join(', ')}`);
			}
			return result;
		})();
		this._allTemplateStatuses = { at: Date.now(), union };
		return union;
	}

	public async getWorkspaceLabels(targetUri: URI): Promise<readonly ITicketLabelDefinition[]> {
		let root: URI;
		try {
			root = await this.findWorkspaceRootUri(targetUri);
		} catch {
			return [];
		}
		const key = this.normalizeUriString(root);
		const cached = this._workspaceLabelsCache.get(key);
		if (cached && (Date.now() - cached.timestamp) < 60000) {
			return cached.labels;
		}
		let labels: readonly ITicketLabelDefinition[] = [];
		for (const uri of [URI.joinPath(root, '.agents', 'ticket.md'), URI.joinPath(root, 'ticket.md')]) {
			try {
				const content = (await this.fileService.readFile(uri, { length: 8192 })).value.toString();
				labels = parseLabelDefinitions(content.match(/-\s+\*\*Ticket\s+Labels\*\*:\s*([^\r\n]+)/i)?.[1]);
				break;
			} catch {
				// file does not exist
			}
		}
		this._workspaceLabelsCache.set(key, { labels, timestamp: Date.now() });
		return labels;
	}

	public async detectCustomEntityIdentityFromDisk(childUri: URI, fallbackName: string): Promise<{ ticketId?: string; title?: string }> {
		const meta = await this._readChildEntityMetadataFast(childUri, fallbackName);
		return {
			ticketId: meta.ticketId,
			title: meta.title
		};
	}

	public async detectCustomEntityStatusFromDisk(childUri: URI): Promise<string | undefined> {
		const fallbackName = childUri.path.split('/').filter(Boolean).pop() || '';
		const meta = await this._readChildEntityMetadataFast(childUri, fallbackName);
		return meta.status;
	}

	public async setEntityStatus(entityUri: URI, newStatus: string, actor?: TicketChangeActorInput): Promise<void> {
		this._invalidateCacheForUri(entityUri);
		// CI-118: a missing ticket.md or a failed write is an error for the caller (it used to be logged and ignored)
		const targetUri = await this._resolveTicketMdUri(entityUri);
		if (!targetUri) {
			throw new Error(`No ticket.md found in '${entityUri.fsPath}': the status was not set.`);
		}
		try {
			const text = (await this.fileService.readFile(targetUri)).value.toString();
			// CI-53: the ticket's own top-level Status line; the first "- **Status**:" anywhere could be an indented
			// custom field named Status (in Self Defined Data, which comes before the ticket's Status line)
			const updated = setTicketStatusLine(text, newStatus) ?? (text + `\n- **Status**: ${newStatus}\n`);
			await writeTicketFile(this.fileService, targetUri, updated, actor);
		} catch (err) {
			throw new Error(`Could not write the status of '${entityUri.fsPath}': ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			this._invalidateCacheForUri(entityUri);
			this._onDidChangeWorkspaces.fire();
		}
	}

	private async _resolveTicketMdUri(entityUri: URI): Promise<URI | undefined> {
		const ticketUri = URI.joinPath(entityUri, '.agents', 'ticket.md');
		if (await this.fileService.exists(ticketUri)) {
			return ticketUri;
		}
		const rootTicketUri = URI.joinPath(entityUri, 'ticket.md');
		if (await this.fileService.exists(rootTicketUri)) {
			return rootTicketUri;
		}
		return undefined;
	}

	public async restoreEntity(entityUri: URI, actor?: TicketChangeActorInput): Promise<ITicketRestoreResult> {
		const ticketUri = await this._resolveTicketMdUri(entityUri);
		if (!ticketUri) {
			throw new Error(`No ticket.md found in '${entityUri.fsPath}'.`);
		}
		const current = readTicketStatus((await this.fileService.readFile(ticketUri)).value.toString());
		const lifecycle = await this.getStatusInfoForTicket(entityUri);
		const isRemoved = (status: string): boolean => this._isRemovedStatus(status, lifecycle);
		if (!current || !isRemoved(current)) {
			return { status: current ?? '', source: 'initial', changed: false, fromStatus: current };
		}

		const decision = resolveRestoreStatus(await this._readStatusChangeRecords(entityUri, isRemoved), {
			options: lifecycle.options,
			isRemoved,
			fallbackInitialStatus: lifecycle.initialStatus
		});
		await this.setEntityStatus(entityUri, decision.status, actor);
		return { ...decision, changed: true, fromStatus: current };
	}

	/**
	 * The `status` change records (CI-50) of a ticket's work log, newest entries first. Entries never overlap in time
	 * (a new entry ends coalescing), so reading stops after the first entry that holds a change from an active status
	 * into a removed one.
	 */
	private async _readStatusChangeRecords(entityUri: URI, isRemoved: (status: string) => boolean): Promise<ITicketChangeRecord[]> {
		const records: ITicketChangeRecord[] = [];
		try {
			const storage = new TicketWorklogStorage(this.fileService);
			for (const meta of await storage.listWorklogMetas(entityUri)) {
				const entry = await storage.readWorklogEntry(entityUri, meta);
				if (!entry.fullContent.includes(TICKET_CHANGE_RECORDS_HEADING)) {
					continue;
				}
				const statusRecords = parseTicketChangeRecords(entry.fullContent).filter(r => r.field === 'status');
				records.push(...statusRecords);
				if (statusRecords.some(r => typeof r.old === 'string' && typeof r.new === 'string' && r.old.trim() && isRemoved(r.new) && !isRemoved(r.old))) {
					break;
				}
			}
		} catch (err) {
			console.error('[WorkspacesExplorer] Failed to read the status change log:', err);
		}
		return records;
	}

	public async setEntityLabels(entityUri: URI, labels: string[], actor?: TicketChangeActorInput): Promise<void> {
		const ticketUri = await this._resolveTicketMdUri(entityUri);
		if (!ticketUri) {
			throw new Error(`No ticket.md found in '${entityUri.fsPath}'.`);
		}
		const text = (await this.fileService.readFile(ticketUri)).value.toString();
		const updated = setTicketLabelsLine(text, labels);
		if (updated !== text) {
			await writeTicketFile(this.fileService, ticketUri, updated, actor);
		}
		this._invalidateCacheForUri(entityUri);
		this._onDidChangeWorkspaces.fire();
	}

	public async setEntityPriority(entityUri: URI, priority: string, actor?: TicketChangeActorInput): Promise<void> {
		const ticketUri = await this._resolveTicketMdUri(entityUri);
		if (!ticketUri) {
			throw new Error(`No ticket.md found in '${entityUri.fsPath}'.`);
		}
		const text = (await this.fileService.readFile(ticketUri)).value.toString();
		const updated = setTicketPriorityLine(text, priority);
		if (updated !== text) {
			await writeTicketFile(this.fileService, ticketUri, updated, actor);
		}
		this._invalidateCacheForUri(entityUri);
		this._onDidChangeWorkspaces.fire();
	}

	/** The ticket.md files of the workspace: its root ticket and every ticket folder below it (dot folders skipped). */
	private async _collectWorkspaceTicketFiles(workspaceRootUri: URI): Promise<{ folderUri: URI; ticketUri: URI }[]> {
		const result: { folderUri: URI; ticketUri: URI }[] = [];
		const visited = new Set<string>();
		const visit = async (folderUri: URI, depth: number): Promise<void> => {
			const key = this.normalizeUriString(folderUri);
			if (depth > 12 || visited.has(key)) {
				return;
			}
			visited.add(key);
			const ticketUri = await this._resolveTicketMdUri(folderUri);
			if (ticketUri) {
				result.push({ folderUri, ticketUri });
			}
			let children;
			try {
				children = (await this.fileService.resolve(folderUri)).children;
			} catch {
				return;
			}
			for (const child of children || []) {
				if (child.isDirectory && !child.name.startsWith('.') && !child.name.startsWith('~') && child.name !== 'node_modules' && child.name !== 'attachments') {
					await visit(child.resource, depth + 1);
				}
			}
		};
		await visit(workspaceRootUri, 0);
		return result;
	}

	public async updateWorkspaceLabels(workspaceUri: URI, update: IWorkspaceLabelsUpdate, actor?: TicketChangeActorInput): Promise<{ migratedTickets: number }> {
		const rootUri = await this.findWorkspaceRootUri(workspaceUri);
		const rootTicketUri = await this._resolveTicketMdUri(rootUri);
		if (!rootTicketUri) {
			throw new Error(`The workspace '${rootUri.fsPath}' has no ticket.md.`);
		}

		const text = upsertWorkspaceMetadata((await this.fileService.readFile(rootTicketUri)).value.toString(), TICKET_LABELS_METADATA_KEY, serializeLabelDefinitions(update.labels));
		await writeTicketFile(this.fileService, rootTicketUri, text, actor);

		let migratedTickets = 0;
		const labelRenames = update.labelRenames || {};
		if (Object.keys(labelRenames).length > 0) {
			for (const { folderUri, ticketUri } of await this._collectWorkspaceTicketFiles(rootUri)) {
				try {
					const original = (await this.fileService.readFile(ticketUri)).value.toString();
					const renamedLabels = renameTicketLabels(readTicketLabels(original), labelRenames);
					if (renamedLabels) {
						const next = setTicketLabelsLine(original, renamedLabels);
						if (next !== original) {
							await writeTicketFile(this.fileService, ticketUri, next, actor);
							this._invalidateCacheForUri(folderUri);
							migratedTickets++;
						}
					}
				} catch (err) {
					console.error('Failed to rename ticket labels:', err);
				}
			}
		}

		this._workspaceLabelsCache.clear();
		this._childEntityMetaCache.clear();
		this._subtreeLevelCache.clear();
		this._markAllSubtreeSummariesStale();
		this._onDidChangeWorkspaces.fire();
		return { migratedTickets };
	}

	public async detectCustomEntityTypeFromDisk(childUri: URI): Promise<ResourceType> {
		const fallbackName = childUri.path.split('/').filter(Boolean).pop() || '';
		const meta = await this._readChildEntityMetadataFast(childUri, fallbackName);
		return meta.type;
	}

	private generateWorkspaceCodeFromName(name: string): string {
		const clean = name.toUpperCase().replace(/[^A-Z0-9]/g, '');
		if (clean.length >= 3) {
			return clean.slice(0, 5);
		}
		return 'PRJ1';
	}

	async resolveEntityCode(targetParentUri: URI, customCode?: string): Promise<string> {
		if (customCode && customCode.trim()) {
			const sanitized = customCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
			if (sanitized) { return sanitized; }
		}

		// Look up snapshot hierarchy or .agents/*.md on disk
		let curr: URI | undefined = targetParentUri;
		while (curr) {
			// UI-86: the code written in this folder's own ticket.md / README.md wins over a (possibly missing or stale)
			// stored snapshot, so new ticket IDs use the same code as the workspace card
			const fileCode = await this.readWorkspaceCodeFromFiles(curr);
			if (fileCode && fileCode !== 'NONE') {
				return fileCode;
			}
			const snapshot = this.getMetadataSnapshot(curr);
			if (snapshot && snapshot.entityCode) {
				const snapCode = snapshot.entityCode.replace(/-0000$/i, '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
				if (snapCode && snapCode !== 'NONE') {
					return snapCode;
				}
			}
			if (snapshot && snapshot.workspaceId) {
				const snapWsCode = snapshot.workspaceId.replace(/-0000$/i, '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
				if (snapWsCode && snapWsCode !== 'NONE') {
					return snapWsCode;
				}
			}

			// Disk fallback: check .agents for main md file
			const configDir = URI.joinPath(curr, '.agents');
			let foundMdUri: URI | undefined;
			try {
				if (await this.fileService.exists(configDir)) {
					const stat = await this.fileService.resolve(configDir);
					if (stat.children) {
						for (const child of stat.children) {
							if (!child.isDirectory && child.name.endsWith('.md')) {
								const nameLower = child.name.toLowerCase();
								if (nameLower !== 'instruction.md' && nameLower !== 'readme.md' && nameLower !== 'work_log.md' && nameLower !== 'worklog.md' && nameLower !== 'ticket.md' && nameLower !== 'tickets.md') {
									foundMdUri = child.resource;
									break;
								}
							}
						}
					}
				}
			} catch { }

			if (foundMdUri) {
				try {
					const content = (await this.fileService.readFile(foundMdUri, { length: 8192 })).value.toString();
					const codeMatch = content.match(/-\s*\*\*(?:Entity|Ticket) Code\*\*:\s*`?([A-Za-z0-9_-]+)`?/i);
					if (codeMatch && codeMatch[1]) {
						const code = codeMatch[1].replace(/-0000$/i, '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
						if (code && code !== 'NONE') { return code; }
					}
					const wsIdMatch = content.match(/-\s*\*\*Workspace ID\*\*:\s*`?([A-Za-z0-9_-]+)`?/i);
					if (wsIdMatch && wsIdMatch[1]) {
						const code = wsIdMatch[1].replace(/-0000$/i, '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
						if (code && code !== 'NONE') { return code; }
					}
				} catch { }
			}

			const parentPath = dirname(curr);
			if (!parentPath || parentPath.path === curr.path) { break; }
			curr = parentPath;
		}

		// Fallback code derived from workspace root folder name
		const wsRoot = await this.findWorkspaceRootUri(targetParentUri);
		const folderName = wsRoot.path.split('/').filter(Boolean).pop() || targetParentUri.path.split('/').filter(Boolean).pop() || 'WS';
		return this.generateWorkspaceCodeFromName(folderName);
	}

	public async findWorkspaceRootUri(targetUri: URI): Promise<URI> {
		const savedUris = this.getSavedWorkspaceUris();
		const targetPath = targetUri.path;
		// 1. Check if targetUri is inside any registered workspace URI
		for (const wsUriStr of savedUris) {
			const wsUri = URI.parse(wsUriStr);
			if (targetPath === wsUri.path || targetPath.startsWith(wsUri.path + '/')) {
				return wsUri;
			}
		}

		// 2. Walk up targetUri to find .agents/workspace.md or top directory
		let curr = targetUri;
		let highestWorkspaceUri: URI = targetUri;
		while (curr) {
			const configDir = URI.joinPath(curr, '.agents');
			const wsMd = URI.joinPath(configDir, 'workspace.md');
			try {
				if (await this.fileService.exists(wsMd)) {
					return curr;
				}
			} catch { }

			const ticketMd = URI.joinPath(configDir, 'ticket.md');
			try {
				if (await this.fileService.exists(ticketMd)) {
					highestWorkspaceUri = curr;
				}
			} catch { }

			const parent = dirname(curr);
			if (!parent || parent.path === curr.path) { break; }
			curr = parent;
		}

		return highestWorkspaceUri;
	}

	public async getWorkspaceSequences(workspaceRootUri: URI): Promise<Record<string, number>> {
		try {
			const seqFileUri = URI.joinPath(workspaceRootUri, '.agents', 'sequences.json');
			if (await this.fileService.exists(seqFileUri)) {
				const content = (await this.fileService.readFile(seqFileUri)).value.toString();
				const parsed = JSON.parse(content);
				if (parsed && typeof parsed === 'object') {
					const result: Record<string, number> = {};
					for (const [k, v] of Object.entries(parsed)) {
						if (typeof v === 'number' && !isNaN(v)) {
							result[k.toUpperCase()] = v;
						}
					}
					return result;
				}
			}
		} catch {
			// ignore
		}
		return {};
	}

	public async updateWorkspaceSequence(workspaceRootUri: URI, code: string, usedNumber: number): Promise<void> {
		if (!code || isNaN(usedNumber) || usedNumber <= 0) { return; }
		try {
			const configDir = URI.joinPath(workspaceRootUri, '.agents');
			if (!await this.fileService.exists(configDir)) {
				await this.fileService.createFolder(configDir);
			}

			const seqFileUri = URI.joinPath(configDir, 'sequences.json');
			const sequences = await this.getWorkspaceSequences(workspaceRootUri);
			const upperCode = code.toUpperCase();
			const currentMax = sequences[upperCode] || 0;
			if (usedNumber > currentMax) {
				sequences[upperCode] = usedNumber;
				const jsonStr = JSON.stringify(sequences, null, 2);
				const { VSBuffer } = await import('../../../../base/common/buffer.js');
				await this.fileService.writeFile(seqFileUri, VSBuffer.fromString(jsonStr));
			}
		} catch (err) {
			console.error('Failed to update workspace sequences.json:', err);
		}
	}

	async generateNextSequentialName(targetParentUri: URI, type: ResourceType, customCode?: string): Promise<{ name: string; code: string }> {
		const activeCode = await this.resolveEntityCode(targetParentUri, customCode);
		const prefixMap: Record<string, string> = {
			job: 'JOB',
			task: 'TASK',
			project: 'PROJECT',
			workflow: 'WORKFLOW',
			case: 'CASE',
			agent: 'AGENT',
			issue: 'ISSUE',
			analysis: 'ANALYSIS',
			workspace: 'WORKSPACE',
			folder: 'FOLDER',
			file: 'FILE'
		};
		const fallbackPrefix = prefixMap[type] || type.toUpperCase();

		const rootWsUri = await this.findWorkspaceRootUri(targetParentUri);

		// 1. Read persistent monotonic counter from .agents/sequences.json (never rolls back on deletion)
		const storedSequences = await this.getWorkspaceSequences(rootWsUri);
		let maxNum = storedSequences[activeCode.toUpperCase()] || 0;

		const regex = new RegExp(`^(?:${activeCode}|${fallbackPrefix}|${type})(?:[-_]?(?:${fallbackPrefix}|${type}))?[-_]?(\\d+)$`, 'i');
		const codeRegex = new RegExp(`^${activeCode}-(\\d+)$`, 'i');

		// 2. Check existing snapshots globally to avoid duplicate IDs/names
		try {
			const snapshots = this.entityPersistenceService.getAllSnapshots();
			for (const snap of snapshots) {
				if (snap.entityCode?.toLowerCase() === activeCode.toLowerCase() || snap.entityName.toLowerCase().startsWith(activeCode.toLowerCase() + '-')) {
					const match = snap.entityName.match(codeRegex) || snap.entityName.match(regex);
					if (match) {
						const num = parseInt(match[1], 10);
						if (!isNaN(num) && num > maxNum) {
							maxNum = num;
						}
					}
				}
			}
		} catch {
			// ignore
		}

		// 3. Recursively scan the entire workspace filesystem tree from root
		try {
			const queue: URI[] = [rootWsUri];
			const visited = new Set<string>();

			while (queue.length > 0) {
				const currentUri = queue.shift()!;
				const uriKey = currentUri.toString();
				if (visited.has(uriKey)) { continue; }
				visited.add(uriKey);

				try {
					const stat = await this.fileService.resolve(currentUri);
					if (stat.children) {
						for (const child of stat.children) {
							if (child.name.startsWith('.') || child.name.startsWith('~') || child.name === 'node_modules' || child.name === 'attachments') {
								continue;
							}

							const match = child.name.match(codeRegex) || child.name.match(regex);
							if (match) {
								const num = parseInt(match[1], 10);
								if (!isNaN(num) && num > maxNum) {
									maxNum = num;
								}
							}

							if (child.isDirectory) {
								queue.push(child.resource);
							}
						}
					}
				} catch {
					// ignore
				}
			}
		} catch {
			// ignore
		}

		// 4. Fallback: also check immediate parent folder in case targetParentUri wasn't under rootWsUri
		try {
			const stat = await this.fileService.resolve(targetParentUri);
			if (stat.children) {
				for (const child of stat.children) {
					const match = child.name.match(codeRegex) || child.name.match(regex);
					if (match) {
						const num = parseInt(match[1], 10);
						if (!isNaN(num) && num > maxNum) {
							maxNum = num;
						}
					}
				}
			}
		} catch {
			// ignore
		}

		const nextNum = maxNum + 1;
		const formattedNum = String(nextNum).padStart(4, '0');
		return {
			name: `${activeCode}-${formattedNum}`,
			code: activeCode
		};
	}

	async createResourceUnderWorkspace(options: ICreateResourceOptions): Promise<ICreateResourceResult> {
		// UI-40: nothing is created before the signed-in account is confirmed
		assertAnyAgentWriteAllowed();
		// Freestyle tickets can only be created manually in the UI (the create dialog sets allowFreestyle)
		if (isFreestyleTicketType(options.type) && !options.allowFreestyle) {
			throw new Error(FREESTYLE_PROGRAMMATIC_CREATE_ERROR);
		}
		const targetFolderUri = options.targetParentUri || options.workspaceUri;
		if (!targetFolderUri) {
			throw new Error('No workspace or parent folder was given. Tickets are always created inside a workspace.');
		}
		let workspaceRootUri: URI;
		if (options.workspaceUri && !options.targetParentUri) {
			workspaceRootUri = await this.findWorkspaceRootUri(options.workspaceUri);
		} else if (options.workspaceUri) {
			workspaceRootUri = options.workspaceUri;
		} else if (options.targetParentUri) {
			workspaceRootUri = await this.findWorkspaceRootUri(options.targetParentUri);
		} else {
			workspaceRootUri = targetFolderUri;
		}
		const type = options.type;
		const description = options.description;

		let name = options.name ? options.name.trim() : '';

		if (type === 'folder') {
			const folderName = name || 'new_folder';
			const folderUri = URI.joinPath(targetFolderUri, folderName);
			const alreadyExists = await this.fileService.exists(folderUri);
			if (!alreadyExists) {
				await this.fileService.createFolder(folderUri);
			}
			this._onDidChangeWorkspaces.fire();
			return { alreadyExists, uri: folderUri };
		}

		if (type === 'file') {
			const fileName = name || 'new_file.md';
			const fileUri = URI.joinPath(targetFolderUri, fileName);
			const alreadyExists = await this.fileService.exists(fileUri);
			if (!alreadyExists) {
				const { VSBuffer } = await import('../../../../base/common/buffer.js');
				await this.fileService.createFile(fileUri, VSBuffer.fromString(description || `# ${fileName}\n`));
			}
			this._onDidChangeWorkspaces.fire();
			return { alreadyExists, uri: fileUri };
		}

		// A Sub-Workflow ticket (encapsulation, programs, AI) belongs to a workflow: validated before anything is written
		const subWorkflowDraft = isSubWorkflowTicketType(type) ? await this._prepareSubWorkflowDraft(options, targetFolderUri) : undefined;

		const activeCode = await this.resolveEntityCode(targetFolderUri, options.code);

		if (!name || name === 'AUTO') {
			const seq = await this.generateNextSequentialName(targetFolderUri, type, options.code);
			name = seq.name;
		}

		// Preserve exact case and hyphens (-), avoiding extra lowercasing or type prefix prepending
		const sanitizedName = name.replace(/[^a-zA-Z0-9_-]/g, '-');
		const folderName = sanitizedName;
		const entityFolderUri = URI.joinPath(targetFolderUri, folderName);
		const mainMdFileName = 'ticket.md';
		const mainMdUri = URI.joinPath(entityFolderUri, '.agents', mainMdFileName);

		const alreadyExists = await this.fileService.exists(mainMdUri) || await this.fileService.exists(entityFolderUri);

		if (alreadyExists) {
			this._onDidChangeWorkspaces.fire();
			return { alreadyExists: true, uri: mainMdUri };
		}

		const parentSnapshot = this.entityPersistenceService.getSnapshot(targetFolderUri);
		let parentType = parentSnapshot ? parentSnapshot.entityType : 'workspace';
		if (!parentSnapshot) {
			const detected = await this.detectCustomEntityTypeFromDisk(targetFolderUri);
			if (detected && detected !== 'folder' && detected !== 'file') {
				parentType = detected;
			}
		}
		const parentName = parentSnapshot ? parentSnapshot.entityName : (targetFolderUri.path.split('/').filter(Boolean).pop() || 'Workspace');

		const defaultAgentModel = getGlobalDefaultModel();
		let finalModel = { providerId: defaultAgentModel?.providerId || 'gemini', modelId: defaultAgentModel?.modelId || 'gemini-2.5-flash', credentialId: defaultAgentModel?.credentialId as string | undefined };
		let finalSystemPrompt = `# Agent: ${name}\n\nYou are a specialized AI Agent serving '${parentName}'.`;

		if (type === 'agent') {
			if (options.agentModel) {
				finalModel = {
					providerId: options.agentModel.providerId,
					modelId: options.agentModel.modelId,
					credentialId: options.agentModel.credentialId
				};
			}
			if (options.agentSystemPrompt) {
				finalSystemPrompt = options.agentSystemPrompt;
			}
		}

		if (type === 'agent' && !options.agentModel && options.assignedAgentId && this.agentsManagerService) {
			const baseAgent = await this.agentsManagerService.getAgent(options.assignedAgentId);
			if (baseAgent) {
				if (baseAgent.model) {
					finalModel = {
						providerId: baseAgent.model.providerId,
						modelId: baseAgent.model.modelId,
						credentialId: baseAgent.model.credentialId
					};
				}
				const basePrompt = baseAgent.systemPrompt || '';
				const specPrompt = options.agentRulePrompt || '';
				if (basePrompt && specPrompt) {
					finalSystemPrompt = `${basePrompt}\n\n## Custom Rules / Specific Prompt for this instance:\n${specPrompt}`;
				} else if (basePrompt) {
					finalSystemPrompt = basePrompt;
				} else if (specPrompt) {
					finalSystemPrompt = specPrompt;
				}
			}
		}

		let attachmentNames: string[] | undefined;
		if (options.attachments && options.attachments.length > 0) {
			const attachmentsDir = URI.joinPath(entityFolderUri, 'attachments');
			if (!await this.fileService.exists(attachmentsDir)) {
				await this.fileService.createFolder(attachmentsDir);
			}
			attachmentNames = [];
			for (const attUri of options.attachments) {
				const fileName = attUri.path.split('/').filter(Boolean).pop() || 'attachment';
				const destUri = URI.joinPath(attachmentsDir, fileName);
				try {
					await this.fileService.copy(attUri, destUri, true);
					attachmentNames.push(fileName);
				} catch (err) {
					console.error('Failed to copy attachment:', err);
				}
			}
		}

		// If git repository is specified, ensure Git is cloned / initialized and ready BEFORE creating files
		if (options.gitRepoUrl) {
			await this.ensureGitRepositoryReady(entityFolderUri, options.gitRepoUrl, options.gitBranch);
		}

		await this.entityPersistenceService.writeEntity4MDFiles({
			entityUri: entityFolderUri.toString(),
			entityName: name,
			title: options.title || subWorkflowDraft?.name || name,
			entityType: type,
			entityCode: activeCode,
			status: options.status || 'Todo',
			priority: options.priority || 'Medium',
			labels: options.labels,
			assignedAgentId: options.assignedAgentId,
			assignedAgentName: options.assignedAgentName,
			agentRulePrompt: options.agentRulePrompt,
			ownerAccount: this.activeUserEmail || 'unauthenticated',
			description: description || (subWorkflowDraft ? buildSubWorkflowTicketDescription(subWorkflowDraft) : (options.title ? options.title : `${parentType} ${type}`)),
			belongsToWorkspaceUri: workspaceRootUri.toString(),
			role: description || `${parentType} Agent`,
			modelName: finalModel.modelId,
			systemPrompt: finalSystemPrompt,
			scopeType: parentType,
			scopeId: targetFolderUri.toString(),
			scopeName: parentName,
			typeDefinition: (options.typeDefinition && options.typeDefinition !== 'Built-in (System)' && options.typeDefinition !== 'None') ? options.typeDefinition : undefined,
			typePrompt: options.typePrompt,
			ticketPrompt: options.ticketPrompt || options.agentRulePrompt,
			linkTo: options.linkTo,
			linkedBy: options.linkedBy,
			attachments: attachmentNames,
			git: (options.gitRepoUrl || options.gitBranch) ? { remoteUrl: options.gitRepoUrl, branch: options.gitBranch } : undefined,
			customMetadata: subWorkflowDraft ? { ...(options.customMetadata || {}), ...buildSubWorkflowTicketMetadata(subWorkflowDraft) } : options.customMetadata
		}, targetFolderUri, true).catch(err => {
			// Permission denied (e.g. macOS privacy): stop with a clear error, never fall back to another folder
			throw toFolderAccessError(err, entityFolderUri);
		});

		if (type === 'agent' && this.agentsManagerService) {
			await this.agentsManagerService.addAgent({
				name: options.title || name,
				ticketId: name,
				title: options.title || name,
				role: description || `${parentType} Agent`,
				description: description || `${parentType} Agent`,
				systemPrompt: finalSystemPrompt,
				model: finalModel,
				avatarIcon: 'robot',
				scopeType: parentType as AgentScopeType,
				scopeId: targetFolderUri.toString(),
				scopeName: parentName,
				folderPath: entityFolderUri.fsPath,
				status: 'idle'
			}, targetFolderUri);
		}

		// A Freestyle ticket (no template) starts with its own default structure: Title + Description
		if (isFreestyleTicketType(type)) {
			try {
				await ensureFreestyleSchema(this.fileService, entityFolderUri);
			} catch (err) {
				console.error('Failed to write the Freestyle ticket structure:', err);
			}
		}

		// A Sub-Workflow ticket stores its definition (with the ticket ID as id) in the ticket folder
		if (subWorkflowDraft) {
			const definition: ISubWorkflowDefinition = JSON.parse(JSON.stringify({ ...subWorkflowDraft, id: name }));
			// CI-89: Voice Note recordings of the encapsulated nodes become files in the ticket folder (referenced by the clips)
			const audioPlan = externalizeVoiceNoteAudio(definition.nodes);
			if (audioPlan.writes.length > 0) {
				await applyVoiceNoteAudioPlan(this.fileService, entityFolderUri, audioPlan, false);
			}
			await this.fileService.writeFile(getSubWorkflowDefinitionUri(entityFolderUri), VSBuffer.fromString(serializeSubWorkflowDefinition(definition)));
		}

		// Update persistent workspace sequence counter for activeCode (strictly monotonic)
		const matchNum = sanitizedName.match(/[-_](\d+)$/);
		if (matchNum) {
			const usedNum = parseInt(matchNum[1], 10);
			if (!isNaN(usedNum)) {
				await this.updateWorkspaceSequence(workspaceRootUri, activeCode, usedNum);
			}
		}

		this._onDidChangeWorkspaces.fire();
		if (subWorkflowDraft) {
			this._onDidCreateSubWorkflowTicket.fire(entityFolderUri);
		}
		return { alreadyExists: false, uri: entityFolderUri };
	}

	/**
	 * The definition of a new Sub-Workflow ticket. Encapsulation and the migration pass a complete definition whose
	 * source workflow is known; every other caller (programs, AI) must target a folder inside a workflow folder and
	 * may pass an optional definition, which is validated (none: an empty definition).
	 */
	private async _prepareSubWorkflowDraft(options: ICreateResourceOptions, targetFolderUri: URI): Promise<ISubWorkflowDefinition> {
		const defaultName = (options.title || '').trim() || 'Sub-Workflow';
		if (options.subWorkflowSourceKnown) {
			const draft = normalizeSubWorkflowDefinition(options.subWorkflowDefinition, 'pending');
			if (!draft) {
				throw new Error('Invalid sub_workflow definition: a nodes list is required.');
			}
			draft.id = '';
			return draft;
		}
		const workflowFolder = await findEnclosingWorkflowFolder(targetFolderUri, folder => this._isWorkflowFolder(folder));
		if (!workflowFolder) {
			throw new Error(getSubWorkflowParentError(targetFolderUri.fsPath));
		}
		const workflowSnapshot = this.entityPersistenceService.getSnapshot(workflowFolder);
		const result = buildSubWorkflowDraftFromInput(options.subWorkflowDefinition, {
			name: defaultName,
			sourceWorkflowUri: workflowFolder.toString(),
			sourceWorkflowName: workflowSnapshot?.title || workflowFolder.path.split('/').filter(Boolean).pop()
		});
		if (result.error !== undefined) {
			throw new Error(result.error);
		}
		return result.draft;
	}

	private async _isWorkflowFolder(folderUri: URI): Promise<boolean> {
		try {
			if (await this.fileService.exists(URI.joinPath(folderUri, '.agents', 'workflow_flowchart.json'))) {
				return true;
			}
			if (this.entityPersistenceService.getSnapshot(folderUri)?.entityType === 'workflow') {
				return true;
			}
			if (await this.fileService.exists(URI.joinPath(folderUri, '.agents', 'ticket.md'))) {
				return await this.detectCustomEntityTypeFromDisk(folderUri) === 'workflow';
			}
		} catch {
			// not readable: not a workflow folder
		}
		return false;
	}
}
