/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IntervalTimer, RunOnceScheduler, Sequencer } from '../../../../base/common/async.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { isWindows } from '../../../../base/common/platform.js';
import { env as processEnv } from '../../../../base/common/process.js';
import { basename } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { allowsAnyAgentAutotestHooks, IAnyAgentIdentityService } from '../../accountManagement/common/anyagentIdentity.js';
import { deriveAccountKey, getCurrentAnyAgentAccountKey } from '../../customModules/common/anyagentAccountData.js';
import { ANYAGENT_GLOBAL_DATA_PATH_KEY, AnyAgentGlobalSubfolder, getAnyAgentBaseFolder, getAnyAgentGlobalFolders } from '../../customModules/common/anyagentGlobalPaths.js';
import { IWorkspacesExplorerService } from '../common/workspacesExplorer.js';
import { describeWorkspaceRequestPass, IWorkspaceRequestAddOutcome, IWorkspaceRequestRecord, processWorkspaceRequestInbox, WORKSPACE_REQUEST_SETTLE_MS, WORKSPACE_REQUESTS_PROCESSED_FOLDER } from '../common/workspaceRequests.js';
import { revealWorkspaceInPane } from './workspaceRevealInPane.js';

/** CI-113: why a pass over the inbox runs (logged). */
export type WorkspaceRequestPassReason = 'startup' | 'watcher' | 'refresh' | 'poll' | 'retry' | 'folderChanged';

export const IWorkspaceRequestInboxService = createDecorator<IWorkspaceRequestInboxService>('workspaceRequestInboxService');

export interface IWorkspaceRequestInboxService {
	readonly _serviceBrand: undefined;
	/** The inbox folder: `<AnyAgent global folder>/workspace_requests`. */
	getInboxFolder(): URI;
	/** Starts the inbox (once): waits for the signed-in account, handles pending requests, then watches the folder. */
	start(): void;
	/**
	 * Handles the pending requests now (Refresh). Resolves with the records of this pass; an empty list when nothing was
	 * pending or the signed-in account's list is not ready yet.
	 */
	processPending(reason: WorkspaceRequestPassReason): Promise<readonly IWorkspaceRequestRecord[]>;
}

/** A fallback pass in case the file watcher missed an event (cheap: one folder listing). */
const POLL_INTERVAL_MS = 30000;
/**
 * Dev builds only (automated tests): with this env variable set, the inbox is handled at startup and on Refresh only
 * (no file watcher, no fallback poll), so a test can check that Refresh alone handles a waiting request.
 */
export const ANYAGENT_AUTOTEST_NO_INBOX_WATCH_ENV = 'ANYAGENT_AUTOTEST_NO_INBOX_WATCH';
/** How long to wait for the Workspaces list to switch to the signed-in account before a pass. */
const ACCOUNT_READY_TIMEOUT_MS = 60000;

/**
 * CI-113: the workspace request inbox. Scripts and AI agents outside the app drop `{"action": "add", "path": ...}`
 * files into `<global folder>/workspace_requests/`; each is registered with the UI-85 checks (`addExistingWorkspace`),
 * revealed in the pane, announced with one short notification and moved to `processed/` with its outcome.
 */
export class WorkspaceRequestInboxService extends Disposable implements IWorkspaceRequestInboxService {
	declare readonly _serviceBrand: undefined;

	private readonly _sequencer = new Sequencer();
	private readonly _watcher = this._register(new MutableDisposable<DisposableStore>());
	private readonly _watchScheduler = this._register(new RunOnceScheduler(() => this._runPass('watcher'), 400));
	private readonly _retryScheduler = this._register(new RunOnceScheduler(() => this._runPass('retry'), WORKSPACE_REQUEST_SETTLE_MS + 200));
	private readonly _stuck = new Set<string>();
	private _started = false;
	private _ready = false;
	private _watchedFolder: string | undefined;
	private readonly _noWatch: boolean;
	private readonly _poll = this._register(new IntervalTimer());

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IStorageService private readonly storageService: IStorageService,
		@IPathService private readonly pathService: IPathService,
		@IWorkspacesExplorerService private readonly workspacesExplorerService: IWorkspacesExplorerService,
		@IAnyAgentIdentityService private readonly identityService: IAnyAgentIdentityService,
		@INotificationService private readonly notificationService: INotificationService,
		@IViewsService private readonly viewsService: IViewsService,
		@ILogService private readonly logService: ILogService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IProductService productService: IProductService
	) {
		super();
		this._noWatch = allowsAnyAgentAutotestHooks(environmentService, productService) && !!processEnv[ANYAGENT_AUTOTEST_NO_INBOX_WATCH_ENV];
	}

	/**
	 * CI-186: the inbox is the drop box of the computer (`<AnyAgent folder>/workspace_requests`, where scripts write;
	 * they cannot know the account), its requests are applied to the signed-in account only, and the handled requests
	 * are recorded in that account's own folder ({@link getProcessedFolder}).
	 */
	getInboxFolder(): URI {
		return URI.joinPath(getAnyAgentBaseFolder(this.storageService, this.pathService.userHome({ preferLocal: true })), AnyAgentGlobalSubfolder.WorkspaceRequests);
	}

	/** CI-186: `<account folder>/workspace_requests/processed`. */
	getProcessedFolder(): URI {
		const root = getAnyAgentGlobalFolders(this.storageService, this.pathService.userHome({ preferLocal: true })).root;
		return URI.joinPath(root, AnyAgentGlobalSubfolder.WorkspaceRequests, WORKSPACE_REQUESTS_PROCESSED_FOLDER);
	}

	start(): void {
		if (this._started) {
			return;
		}
		this._started = true;
		// the user picks another global folder in Settings: watch the new inbox and handle what is waiting there
		this._register(this.storageService.onDidChangeValue(StorageScope.PROFILE, ANYAGENT_GLOBAL_DATA_PATH_KEY, this._store)(() => {
			if (this._ready) {
				this._ensureWatcher();
				void this._runPass('folderChanged');
			}
		}));
		// a later sign-in (or account switch) applies the waiting requests to that account's list
		this._register(this.identityService.onDidChangeIdentity(e => {
			if (e.state === 'signedIn') {
				void this._runPass('startup');
			}
		}));
		void this._runPass('startup');
	}

	processPending(reason: WorkspaceRequestPassReason): Promise<readonly IWorkspaceRequestRecord[]> {
		return this._runPass(reason);
	}

	/**
	 * The account the Workspaces list belongs to, once it matches the signed-in account; undefined while signed out or
	 * while the list still belongs to nobody / another account (requests must never land in the wrong list).
	 */
	private async _whenAccountReady(): Promise<string | undefined> {
		const identity = await this.identityService.whenIdentityResolved();
		if (!identity || this.identityService.identityState !== 'signedIn') {
			return undefined;
		}
		if (deriveAccountKey(identity.email) !== getCurrentAnyAgentAccountKey(this.storageService)) {
			return undefined; // CI-186: this window still shows another account's data (it reloads for the new account)
		}
		if (identity.isTestIdentity) {
			// automated-test identity of a dev build: the list of the test profile, whatever its account key
			return this.workspacesExplorerService.getActiveUserEmail() || identity.email;
		}
		const start = Date.now();
		while (Date.now() - start < ACCOUNT_READY_TIMEOUT_MS) {
			const current = this.workspacesExplorerService.getActiveUserEmail();
			if (current && current === identity.email) {
				return current;
			}
			await new Promise(resolve => setTimeout(resolve, 500));
			if (this._store.isDisposed) {
				return undefined;
			}
		}
		this.logService.warn(`[WorkspaceRequests] the Workspaces list is not on the signed-in account ${identity.email} yet; requests wait for the next pass.`);
		return undefined;
	}

	private _runPass(reason: WorkspaceRequestPassReason): Promise<readonly IWorkspaceRequestRecord[]> {
		return this._sequencer.queue(async () => {
			if (this._store.isDisposed) {
				return [];
			}
			const account = await this._whenAccountReady();
			if (account === undefined) {
				return [];
			}
			const inbox = this.getInboxFolder();
			if (!this._ready) {
				this._ready = true;
				this._ensureWatcher();
				if (!this._noWatch) {
					this._poll.cancelAndSet(() => void this._runPass('poll'), POLL_INTERVAL_MS);
				}
			}
			const result = await processWorkspaceRequestInbox({
				fileService: this.fileService,
				inbox,
				isWindows,
				account,
				now: () => new Date(),
				skip: this._stuck,
				processedFolder: this.getProcessedFolder(),
				add: folder => this._add(folder)
			});
			for (const name of result.stuck) {
				this._stuck.add(name);
				this.logService.warn(`[WorkspaceRequests] could not move ${name} to processed/; it is skipped until the app restarts.`);
			}
			if (result.deferred.length) {
				this._retryScheduler.schedule();
			}
			if (result.records.length) {
				this.logService.info(`[WorkspaceRequests] ${reason}: handled ${result.records.length} request(s): ${result.records.map(r => `${r.file}=${r.status}/${r.outcome}`).join(', ')}`);
			}
			await this._announce(result.records, URI.joinPath(inbox, WORKSPACE_REQUESTS_PROCESSED_FOLDER));
			return result.records;
		});
	}

	private async _add(folder: URI): Promise<IWorkspaceRequestAddOutcome> {
		const res = await this.workspacesExplorerService.addExistingWorkspace(folder);
		return {
			decision: res.decision,
			message: res.message.message,
			workspacePath: res.workspaceUri?.fsPath,
			name: res.title ?? basename(res.folderUri),
			code: res.code,
			suggestionPath: res.suggestion?.uri.fsPath
		};
	}

	private async _announce(records: readonly IWorkspaceRequestRecord[], processedFolder: URI): Promise<void> {
		if (!records.length) {
			return;
		}
		// the last workspace that is now in the list is shown in the pane (when the Workspaces view exists; a background
		// registration never switches the side bar on its own)
		const shown = [...records].reverse().find(r => r.status === 'ok' && r.workspace)?.workspace;
		const target = shown ? URI.file(shown.path) : undefined;
		if (target) {
			await revealWorkspaceInPane(this.viewsService, target, false).catch(() => false);
		}
		for (const note of describeWorkspaceRequestPass(records, processedFolder.fsPath)) {
			const noteTarget = note.record ? (note.record.workspace ? URI.file(note.record.workspace.path) : undefined) : target;
			this.notificationService.prompt(
				note.severity === 'warning' ? Severity.Warning : Severity.Info,
				note.message,
				noteTarget ? [{
					label: localize('workspaceRequest.show', "Show in Workspaces"),
					run: () => { void revealWorkspaceInPane(this.viewsService, noteTarget, true); }
				}] : []
			);
		}
	}

	/** Creates the inbox (so scripts and the watcher find it) and watches it for new request files. */
	private _ensureWatcher(): void {
		const inbox = this.getInboxFolder();
		if (this._watchedFolder === inbox.toString() && this._watcher.value) {
			return;
		}
		this._watchedFolder = inbox.toString();
		const store = new DisposableStore();
		this._watcher.value = store;
		void (async () => {
			try {
				if (!await this.fileService.exists(inbox)) {
					await this.fileService.createFolder(inbox);
				}
			} catch (err) {
				this.logService.warn(`[WorkspaceRequests] could not create ${inbox.fsPath}: ${err}`);
				return;
			}
			if (store.isDisposed || this._noWatch) {
				return;
			}
			const watcher = store.add(this.fileService.createWatcher(inbox, { recursive: false, excludes: [] }));
			store.add(watcher.onDidChange(e => {
				if (e.gotAdded() || e.gotUpdated()) {
					this._watchScheduler.schedule();
				}
			}));
		})();
	}
}
