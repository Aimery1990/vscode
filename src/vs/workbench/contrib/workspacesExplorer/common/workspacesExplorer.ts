/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { TicketChangeActorInput, TicketChangeActorKind } from './ticketChangeLog.js';
import { ITicketRestoreResult } from './ticketRestore.js';
import { ITicketStatusInfo, ITemplateStatusUnion } from './templateStatuses.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { ITicketLabelDefinition } from './ticketLabels.js';
import { ITicketSubtreeSummary } from './ticketSubtreeCount.js';
import { ITicketSearchIndex } from './ticketSearch.js';
import { ExistingWorkspaceAddDecision, IExistingWorkspaceAddMessage } from './workspaceAddExisting.js';

export const WORKSPACES_EXPLORER_VIEWLET_ID = 'workbench.view.workspacesExplorer';
export const WORKSPACE_PANE_VIEW_ID = 'workbench.workspacesExplorer.mainPane';
export const WORKSPACES_EXPLORER_VIEW_ID = WORKSPACE_PANE_VIEW_ID;
/** UI-85: "Add Existing Workspace..." (optional argument: the folder URI, skips the folder picker). */
export const ADD_EXISTING_WORKSPACE_COMMAND_ID = 'workbench.action.workspacesExplorer.addExistingWorkspace';
/** CI-113: handles the pending requests of the workspace request inbox (`<global folder>/workspace_requests`) now. */
export const PROCESS_WORKSPACE_REQUESTS_COMMAND_ID = 'workbench.action.workspacesExplorer.processWorkspaceRequests';
/** CI-113: "Refresh Workspaces": reloads the list and the trees and handles the pending workspace requests. */
export const REFRESH_WORKSPACES_COMMAND_ID = 'workbench.action.workspacesExplorer.refreshWorkspaces';

/**
 * UI-88: the data transfer type of a ticket row dragged out of the Workspaces tree (value: JSON `{ uri, type, name }`),
 * e.g. dropped on the Quick Notes pane to make a note from it.
 */
export const WORKSPACES_TICKET_DRAG_MIME = 'application/vnd.anyagent.ticket';

export interface IWorkspaceItem {
	id: string;
	name: string;
	uri: URI;
	code?: string;
	isCurrent?: boolean;
	isSaved?: boolean;
	jobCount?: number;
	isMissing?: boolean;
	missingReason?: string;
	hasDamagedDescendant?: boolean;
	detectedType?: ResourceType;
}

export type ResourceType = 'workspace' | 'job' | 'project' | 'task' | 'workflow' | 'case' | 'agent' | 'issue' | 'analysis' | 'folder' | 'file' | string;

export interface IWorkspaceChildItem {
	id: string;
	name: string;
	uri: URI;
	type: ResourceType;
	code?: string;
	ticketId?: string;
	title?: string;
	status?: string;
	/** The ticket's labels (`- **Labels**:` in its ticket.md). */
	labels?: string[];
	isMissing?: boolean;
	missingReason?: string;
	hasDamagedDescendant?: boolean;
	children?: IWorkspaceChildItem[];
}

export interface ICreateResourceOptions {
	workspaceUri?: URI;
	targetParentUri?: URI;
	/** Workspace creation (CI-324): this folder itself becomes the workspace (the folder of a Git repository); no folder is made in it. */
	workspaceFolderUri?: URI;
	type: ResourceType;
	name: string;
	title?: string;
	workspaceId?: string;
	description?: string;
	code?: string;
	status?: string;
	priority?: string;
	assignedAgentId?: string;
	assignedAgentName?: string;
	linkTo?: string;
	linkedBy?: string;
	attachments?: URI[];
	agentRulePrompt?: string;
	parentEntityUri?: URI;
	typeDefinition?: string;
	typePrompt?: string;
	ticketPrompt?: string;
	customMetadata?: { [key: string]: string };
	/** Workspace creation: the workspace's label definitions (`Ticket Labels`). */
	labelDefinitions?: ITicketLabelDefinition[];
	/** Ticket creation: the ticket's labels (`Labels`). */
	labels?: string[];
	/** This repository is downloaded into the folder of the new item. */
	gitRepoUrl?: string;
	/** Workspace creation: the address its repository is connected to already; only written into ticket.md. */
	gitRemoteUrl?: string;
	gitBranch?: string;
	/** UI-267: stops the download of `gitRepoUrl`; nothing is created then. */
	gitCancellationToken?: CancellationToken;
	/**
	 * Set only by the manual create dialog: Freestyle tickets (type `freestyle`) may only be created there.
	 * Without it, creating a Freestyle ticket is refused.
	 */
	allowFreestyle?: boolean;
	/**
	 * Sub-Workflow tickets (type `sub_workflow`) only: the optional definition (object or JSON text with name, nodes,
	 * links, inputs, outputs). Validated; when omitted the ticket gets an empty definition (no nodes, empty contract).
	 * The ticket must be created inside a workflow folder (the parent workflow), otherwise creation fails.
	 */
	subWorkflowDefinition?: unknown;
	/**
	 * Internal (encapsulation and the one-time migration): `subWorkflowDefinition` is a complete definition whose
	 * source workflow is already known, so the parent folder is not checked for being a workflow folder.
	 */
	subWorkflowSourceKnown?: boolean;
	/** CI-314: who creates it (`Created By`, the first `Last Updated By`); default User. An AI tool or a workflow names itself. */
	createdBy?: TicketChangeActorKind;
}

/**
 * The canonical status categories. CI-88: 'Archived' is terminal like Done (finished work kept for the record): it counts
 * as done for a parent, seals the ticket (no template hints) and, unlike Removed, stays visible in the tree.
 * CI-104: 'Error' is a failure state: it counts as failed for a parent (like Blocked), is not sealed and stays visible.
 */
export type CanonicalStatusCategory = 'Todo' | 'In Progress' | 'Done' | 'Blocked' | 'Error' | 'Archived' | 'Removed';

/** A change to a workspace's label definitions (UI-13). CI-95: workspaces have no status list of their own any more. */
export interface IWorkspaceLabelsUpdate {
	labels: ITicketLabelDefinition[];
	/** Label renames (old -> new, case-insensitive) applied to every ticket of the workspace. */
	labelRenames?: { [oldLabel: string]: string };
}

export interface ICreateResourceResult {
	alreadyExists?: boolean;
	uri: URI;
	folderUri?: URI;
	type?: ResourceType;
	name?: string;
	code?: string;
}

/** UI-85: the outcome of {@link IWorkspacesExplorerService.addExistingWorkspace}. */
export interface IExistingWorkspaceAddResult {
	readonly decision: ExistingWorkspaceAddDecision;
	/** The picked folder. */
	readonly folderUri: URI;
	/** The workspace to reveal in the tree (the added one, or the listed one it matched); undefined when nothing applies. */
	readonly workspaceUri?: URI;
	readonly message: IExistingWorkspaceAddMessage;
	/** A folder that is not a workspace: a workspace found one level up or down, offered instead. */
	readonly suggestion?: { readonly uri: URI; readonly name: string; readonly relation: 'parent' | 'child' };
	/** CI-113: the code written in the picked folder's files (when it is a workspace). */
	readonly code?: string;
	/** CI-113: the Title written in the picked folder's files (when it is a workspace). */
	readonly title?: string;
}

export interface ICreateWorkspaceResult {
	alreadyExists?: boolean;
	/** UI-85: the folder already was a workspace: it was only added to the list, none of its files was written. */
	registeredOnly?: boolean;
	uri: URI;
	folderUri?: URI;
	name?: string;
	code?: string;
}

export interface IEntityGitSnapshot {
	remoteUrl?: string;
	branch?: string;
	lastCommitHash?: string;
	lastCommitMsg?: string;
	hasUncommittedChanges?: boolean;
	stashCount?: number;
}

export interface IEntityMetadataSnapshot {
	entityUri: string;
	entityName: string;
	entityType: ResourceType;
	ownerAccount: string;
	createdAt: string;
	title?: string;
	ticketId?: string;
	workspaceId?: string;
	description?: string;
	belongsToWorkspaceUri?: string;
	entityCode?: string;
	priority?: string;
	assignedAgentId?: string;
	assignedAgentName?: string;
	agentRulePrompt?: string;
	primaryLanguage?: string;
	lastKnownChildren?: string[];
	git?: IEntityGitSnapshot;
}

export interface IWorkspaceChildrenPage {
	items: IWorkspaceChildItem[];
	totalCount: number;
	hasMore: boolean;
}

export const IWorkspacesExplorerService = createDecorator<IWorkspacesExplorerService>('workspacesExplorerService');

/** UI-265: what a change is about. */
export interface IWorkspacesChange {
	/** The folders of the tickets that were created, changed or deleted. Not given: anything can have changed. */
	readonly tickets?: readonly URI[];
}

export interface IWorkspacesExplorerService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeWorkspaces: Event<IWorkspacesChange | void>;
	/** Fires with the ticket folder after a `sub_workflow` ticket (and its definition file) was created. */
	readonly onDidCreateSubWorkflowTicket: Event<URI>;

	getActiveUserEmail(): string;
	/**
	 * UI-30: drops the cached tree data (child lists, child counts, ticket metadata, failure / result signals) of the
	 * folder `uri` and everything below it, or of every workspace when omitted, so the next render re-reads the disk.
	 */
	refreshCaches(uri?: URI): void;
	/**
	 * The workspaces of the Workspaces pane. `includeMissing` (CI-136, AI tool listWorkspaces): also the saved workspaces
	 * whose folder was found gone this session (they are dropped from the pane and the saved list), with isMissing: true.
	 */
	getWorkspaces(options?: { includeMissing?: boolean }): Promise<IWorkspaceItem[]>;
	addWorkspace(uri: URI, name?: string): Promise<void>;
	/**
	 * UI-85: registers the existing workspace folder `uri` (its ticket.md / README.md says Ticket Type workspace) in the
	 * Managed Workspaces list (taking it off the removed list), without writing any file inside it. Refuses a folder that
	 * is not a workspace, lies inside / around a listed workspace, or has the code of a listed workspace.
	 */
	addExistingWorkspace(uri: URI): Promise<IExistingWorkspaceAddResult>;
	removeWorkspace(uri: URI): Promise<void>;
	scanWorkspaceChildren(workspaceUri: URI, includeRemoved?: boolean): Promise<IWorkspaceChildItem[]>;
	scanWorkspaceChildrenPaginated(workspaceUri: URI, includeRemoved?: boolean, limit?: number): Promise<IWorkspaceChildrenPage>;
	detectCustomEntityTypeFromDisk(childUri: URI): Promise<ResourceType>;
	detectCustomEntityStatusFromDisk(childUri: URI): Promise<string | undefined>;
	/**
	 * Writes a ticket's status; the change is recorded in its work log as `actor` (default User, CI-50). Rejects when the
	 * folder has no ticket.md or the write fails (CI-118); callers show the error.
	 */
	setEntityStatus(entityUri: URI, status: string, actor?: TicketChangeActorInput): Promise<void>;
	/**
	 * Restores a removed ticket (UI-19) to the status it had right before it was (last) moved to a Removed category
	 * status, read from its field change log (CI-50); falls back to the lifecycle's initial status when there is no such
	 * record, the previous status was a removed status or it is no longer in the ticket's effective lifecycle
	 * (`templateStatuses` when the ticket's template defines any, else the ticket's lifecycle). The write is recorded
	 * as `actor` (default User). A ticket that is not removed is left unchanged (`changed: false`).
	 */
	restoreEntity(entityUri: URI, actor?: TicketChangeActorInput): Promise<ITicketRestoreResult>;
	/** Writes a ticket's priority (`- **Priority**:` line of its ticket.md); recorded in its work log as `actor` (default User, UI-18). */
	setEntityPriority(entityUri: URI, priority: string, actor?: TicketChangeActorInput): Promise<void>;
	/** Writes a ticket's labels (`- **Labels**:` line of its ticket.md); recorded in its work log as `actor` (default User). */
	setEntityLabels(entityUri: URI, labels: string[], actor?: TicketChangeActorInput): Promise<void>;
	/**
	 * Saves the label definitions in the workspace root ticket.md (Profile Data and Self Defined Data Value), applies
	 * the label renames to the workspace's tickets, and refreshes caches and views.
	 */
	updateWorkspaceLabels(workspaceUri: URI, update: IWorkspaceLabelsUpdate, actor?: TicketChangeActorInput): Promise<{ migratedTickets: number }>;
	/** The label definitions of the workspace containing `targetUri` (`Ticket Labels` of its root ticket.md); empty when none. */
	getWorkspaceLabels(targetUri: URI): Promise<readonly ITicketLabelDefinition[]>;
	/**
	 * CI-95: the status lifecycle of the ticket folder `ticketUri`: its template's statuses (the workspace copy of the
	 * template when there is one, else the global one; a Freestyle ticket's own structure), or the system default when
	 * the template has none. A folder that is not a ticket gets the system default. `ticketType` skips reading the
	 * ticket's type when the caller has it. Cached; dropped when templates change.
	 */
	getStatusInfoForTicket(ticketUri: URI, ticketType?: string): Promise<ITicketStatusInfo>;
	/**
	 * CI-95: the union of every template's statuses (global templates and the workspace copies of all managed
	 * workspaces; a template without statuses counts as the system default), deduplicated by name and ordered by
	 * category, with the names templates put into different categories. Cached; dropped when templates change.
	 */
	getAllTemplateStatuses(): Promise<ITemplateStatusUnion>;
	/**
	 * The ticket sub-tree below `folderUri` (ticket folders only, all levels, depth / size capped) with each ticket's
	 * status category, for the child-count pill (UI-17). Cached; invalidated by file changes under the folder.
	 */
	getTicketSubtreeSummary(folderUri: URI): Promise<ITicketSubtreeSummary>;
	/** The cached summary of {@link getTicketSubtreeSummary}, or undefined when it is not (or no longer) cached. */
	peekTicketSubtreeSummary(folderUri: URI): ITicketSubtreeSummary | undefined;
	/**
	 * UI-20: why the ticket folder `ticketUri` is failing, read from its parent's cached sub-tree level (filled by the
	 * parent's {@link getTicketSubtreeSummary}); undefined when it is not failing or not scanned yet.
	 * `runFailure`: the failure comes from the last ticket run ("Clear Failure Mark" applies, UI-20 rework).
	 */
	peekTicketFailure(ticketUri: URI): { readonly reasons: readonly string[]; readonly runFailure?: boolean } | undefined;
	/**
	 * UI-23 / CI-72: the last run result (passed / failed / not run, with a tooltip) of the ticket folder `ticketUri` when
	 * it has at least one Check card (its own structure or its template), read from its parent's cached sub-tree level like
	 * {@link peekTicketFailure}; undefined without a Check card, for removed tickets, or before the scan.
	 */
	peekTicketCheckRun(ticketUri: URI): { readonly state: 'passed' | 'failed' | 'notRun'; readonly tooltip: string } | undefined;
	/**
	 * CI-64: whether the ticket folder `ticketUri` is flagged Independent from Parent, read from its parent's cached
	 * sub-tree level like {@link peekTicketFailure}; false before the scan.
	 */
	peekTicketIndependentFromParent(ticketUri: URI): boolean;
	/**
	 * UI-21: every ticket of every managed workspace (all levels) with ID, title, type, status and parent chain, built
	 * from the cached sub-tree summaries of {@link getTicketSubtreeSummary} (no rescan unless the watcher invalidated them).
	 */
	getTicketSearchIndex(): Promise<ITicketSearchIndex>;
	createResourceUnderWorkspace(options: ICreateResourceOptions): Promise<ICreateResourceResult>;
	createWorkspace(options: ICreateResourceOptions): Promise<ICreateWorkspaceResult>;
	createWorkspaceWithNameAndPath(name: string, parentLocationUri: URI, description?: string): Promise<ICreateWorkspaceResult>;
	generateNextSequentialName(targetParentUri: URI, type: ResourceType, customCode?: string): Promise<{ name: string; code: string }>;
	resolveEntityCode(targetParentUri: URI, customCode?: string): Promise<string>;
	/** Whether the folder already is a workspace (its own ticket.md / README.md say so). */
	isWorkspaceFolder(folder: URI): Promise<boolean>;
	/** UI-86: the code of a workspace folder as written in its ticket.md / README.md (Ticket Code, else the Workspace ID prefix); undefined when none. */
	readWorkspaceCodeFromFiles(folder: URI): Promise<string | undefined>;
	/** UI-86: {@link readWorkspaceCodeFromFiles}, else {@link resolveEntityCode} (snapshot, other files, folder name). */
	resolveWorkspaceCode(workspaceUri: URI): Promise<string>;
	reorderWorkspaces(sourceId: string, targetId: string): Promise<void>;
	findWorkspaceRootUri(targetUri: URI): Promise<URI>;
	getMetadataSnapshot(uri: URI | string): IEntityMetadataSnapshot | undefined;
	saveMetadataSnapshot(snapshot: IEntityMetadataSnapshot): Promise<void>;
	removeSnapshot(uri: URI): Promise<void>;
}
