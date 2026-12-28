/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { basename, dirname, isEqual, isEqualOrParent } from '../../../../base/common/resources.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { computeTicketPath, editRelationIds, formatBatchMoveProblems, IBatchMoveItem, IBatchMoveProblem, planBatchTicketMove, findTicketRelationIssues, ITicketRelationIssue, ITicketRelationSnapshot, markIdsInvalidInRelations, normalizeTicketPath, planRelationFixes, readInvalidRelationIds, readRelationIds, readTicketPath, ROOT_TICKET_PATH, setTicketPathLine, sameTicketId, ticketIdOfRef, parseTicketRelationEntries, readRelationEntries, TICKET_RELATION_FIELDS, TicketRelationField, formatRelationEntry } from '../common/ticketRelations.js';
import { IWorkspacesExplorerService } from '../common/workspacesExplorer.js';
import { ITicketChangeActor, TicketChangeActorInput, toTicketChangeActor } from '../common/ticketChangeLog.js';
import { readTicketStatus } from '../common/workspaceLifecycle.js';
import { flattenTicketSubtree } from '../common/ticketSearch.js';
import { ITicketSubtreeFolder, ITicketSubtreeNode, ITicketSubtreeSummary } from '../common/ticketSubtreeCount.js';
import { parseTicketTimestamp } from '../common/ticketRecency.js';
import { readRunAfterChildren, setRunAfterDependenciesLine } from '../common/ticketAutoRun.js';
import { readIndependentFromParent } from '../common/ticketFollowChildren.js';
import { findWaitCycles, findWaitPath, IWaitEdge, mutualLinkProblem, NOTHING_CHANGED_SUFFIX, SELF_DEPENDS_ON_MESSAGE, SELF_LINK_TO_MESSAGE, waitCycleIssueMessage, waitCycleProblem } from '../common/ticketWaitGraph.js';
import { recordTicketChangeEntry, writeTicketFile } from './ticketChangeRecorder.js';
import { parseDependsOnEntries, setDependsOnLine } from '../common/ticketDependencies.js';
import { readTicketFileResolved, ticketConfigDirOf } from './ticketFieldFiles.js';
import { readTicketMdMetadataText } from '../common/ticketMdRead.js';
import { invalidateTicketDependencyIndex } from '../../workflowsManager/browser/ticketDependencyUpdater.js';

/*
 * Ticket paths and relations on disk (CI-118): the IO side of `common/ticketRelations.ts`, shared by the AI ticket
 * tools (TicketDataEngine) and the Workspaces UI.
 */

const WORKSPACE_TYPE_RE = /^-\s*\*\*(?:Ticket Type|Entity Type)\*\*:\s*workspace\s*$/im;

async function readText(fileService: IFileService, uri: URI): Promise<string | undefined> {
	try {
		return (await fileService.readFile(uri)).value.toString();
	} catch {
		return undefined;
	}
}

/**
 * UI-136: a ticket.md with all its top-level metadata lines (see `readTicketMdMetadataText`): a big file is read as its
 * head and trailing section, not whole. For the scans that only parse those lines; writes always re-read the whole file.
 */
async function readMetadataText(fileService: IFileService, uri: URI): Promise<string | undefined> {
	try {
		return await readTicketMdMetadataText(fileService, uri);
	} catch {
		return undefined;
	}
}

/**
 * The workspace root folder of a ticket folder: the nearest folder (the folder itself or an ancestor) whose ticket.md
 * says `Ticket Type: workspace` (or that has a legacy `.agents/workspace.md`); else the highest ancestor with a
 * ticket.md; undefined when no folder on the way has one.
 */
export async function findTicketWorkspaceRoot(fileService: IFileService, folderUri: URI): Promise<URI | undefined> {
	let curr: URI | undefined = folderUri;
	let highest: URI | undefined;
	for (let i = 0; curr && i < 64; i++) {
		const content = await readMetadataText(fileService, URI.joinPath(curr, '.agents', 'ticket.md')) ?? await readMetadataText(fileService, URI.joinPath(curr, 'ticket.md'));
		if (content !== undefined) {
			if (WORKSPACE_TYPE_RE.test(content)) {
				return curr;
			}
			highest = curr;
		} else if (await fileService.exists(URI.joinPath(curr, '.agents', 'workspace.md'))) {
			return curr;
		}
		const parent = dirname(curr);
		if (parent.path === curr.path) {
			break;
		}
		curr = parent;
	}
	return highest;
}

/**
 * The Ticket Path of a ticket folder (see `computeTicketPath`), relative to `workspaceRoot` when given, else to the
 * workspace root found on disk; undefined when the folder is not inside a workspace.
 */
export async function resolveTicketPath(fileService: IFileService, folderUri: URI, workspaceRoot?: URI): Promise<string | undefined> {
	const root = workspaceRoot ?? await findTicketWorkspaceRoot(fileService, folderUri);
	return root ? computeTicketPath(root.path, folderUri.path) : undefined;
}

/** Folder names never scanned for tickets. */
const SKIPPED_FOLDER_RE = /^(\.|~)|^node_modules$/;
const MAX_SCAN_DEPTH = 16;
/** UI-105b: listings / reads of one workspace scan running at the same time. */
const SCAN_CONCURRENCY = 32;

interface IScanChild {
	readonly name: string;
	readonly resource: URI;
	readonly isDirectory: boolean;
	readonly isSymbolicLink?: boolean;
}

/** A ticket as read from its folder, before its workspace's root ticket ID is known. */
type IScannedTicket = Omit<IWorkspaceTicket, 'workspaceId'>;

/** UI-105b: the tickets of a link change found through the ticket index (see `TicketRelationOps._indexedTickets`). */
interface IIndexedTickets {
	/** The workspace root ticket and the tickets of the workspace with a wanted ID or Ticket Path. */
	readonly local: IWorkspaceTicket[];
	/** The other workspaces' tickets with a wanted ID (and their root tickets); throws {@link IndexMiss} when unknown. */
	readonly others: () => Promise<IWorkspaceTicket[]>;
	/** Whether a reference is one the lists are complete for. */
	readonly covers: (ref: string) => boolean;
}

/** UI-105b: thrown inside a link change on the index fast path when the index cannot answer; the change is redone on a full scan. */
class IndexMiss extends Error { }

/** CI-135: how the wait graph finds tickets: from scanned lists, or (UI-105b) from the ticket index. */
interface ITicketLookup {
	/** The workspace roots to look in (the current one first). */
	readonly roots: readonly URI[];
	/** Every ticket of the workspace `root` with the ID `id` (case-insensitive). */
	withId(root: URI, id: string): Promise<IWorkspaceTicket[]>;
	/** The direct child tickets of `t` (also those inside plain folders below it). */
	childrenOf(t: IWorkspaceTicket): Promise<IWorkspaceTicket[]>;
}

/** CI-135: a ticket's key in the wait graph (its folder). */
function waitKey(t: Pick<IWorkspaceTicket, 'folderUri'>): string {
	return t.folderUri.path;
}

/** UI-105b: `run`s go through at most `slots` at a time, in order. Only leaf IO goes through it (no nesting). */
function ioLimiter(slots: number): <T>(run: () => Promise<T>) => Promise<T> {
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

function errorText(err: unknown): string {
	const message = (err as { message?: unknown } | undefined)?.message;
	return message ? String(message) : String(err);
}

/** One ticket of a workspace as the relation logic sees it (read from disk by {@link TicketRelationOps.scanWorkspaceTickets}). */
export interface IWorkspaceTicket {
	readonly id: string;
	/** The ticket.md heading (the entity name). */
	readonly title: string;
	readonly folderUri: URI;
	readonly ticketMdUri: URI;
	/** From the folder (`/` for the workspace root). */
	readonly ticketPath: string;
	readonly type: string;
	readonly status: string;
	/** The status is in the Removed category of the ticket's template. */
	readonly removed: boolean;
	/** CI-135: the status is in the Archived category (such a child does not count for its parent's run). */
	readonly archived?: boolean;
	readonly isWorkspaceRoot: boolean;
	/** The raw ticket.md text at scan time. */
	readonly content: string;
	/** UI-102: the root folder of the workspace the ticket belongs to. */
	readonly workspaceRoot: URI;
	/** UI-102: the ticket ID of that workspace's root ticket (its folder name when it has none). */
	readonly workspaceId: string;
}

/** UI-102: a managed workspace as the relation logic shows it (picker groups, chips). */
export interface IRelationWorkspace {
	readonly root: URI;
	/** The workspace name (the managed workspace's name, else its root ticket's title / folder name). */
	readonly name: string;
	/** The workspace code (e.g. `DEMOW`): the managed workspace's code, else the prefix of its root ticket ID. */
	readonly code: string;
	readonly isCurrent: boolean;
	readonly tickets: readonly IWorkspaceTicket[];
}

/** UI-105: a ticket as the ticket picker sees it (see `ITicketPickSource`). */
export interface IRelationPickTicket {
	readonly id: string;
	readonly title: string;
	readonly type: string;
	readonly ticketPath: string;
	readonly folderUri: URI;
	readonly removed: boolean;
	readonly isWorkspaceRoot: boolean;
	/** Last Updated At (else Created At), epoch ms; undefined when unknown. */
	readonly updated?: number;
}

/** UI-105: a managed workspace for the ticket picker; its tickets are loaded only when asked (see `listPickWorkspaces`). */
export interface IRelationPickWorkspace {
	readonly root: URI;
	readonly name: string;
	readonly code: string;
	readonly isCurrent: boolean;
	loadTickets(): Promise<{ readonly tickets: readonly IRelationPickTicket[]; readonly partial: boolean }>;
}

/** UI-102: what a relation reference resolved to: one ticket, or why none. */
export type RelationRefResolution =
	| { readonly ticket: IWorkspaceTicket; readonly problem?: undefined }
	| { readonly ticket?: undefined; readonly problem: string };

/** CI-130: one relation entry marked `(Invalid)` by a delete: on ticket `ticket_id`, field `field`, the entry naming `id`. */
export interface ITicketReferenceInvalidation {
	ticket_id: string;
	ticket_path: string;
	/** UI-102: set when the ticket is in another workspace (that workspace's root ticket ID). */
	workspace_id?: string;
	field: TicketRelationField;
	id: string;
}

/** CI-130: a relation entry that should have been marked `(Invalid)` but was not (its ticket.md could not be written). */
export interface ITicketReferenceInvalidationFailure extends ITicketReferenceInvalidation {
	error: string;
}

export interface ITicketReferenceFailure {
	ticket_id: string;
	ticket_path: string;
	/** UI-102: set when the ticket is in another workspace (that workspace's root ticket ID). */
	workspace_id?: string;
	error: string;
}

export interface ITicketDeleteOptions {
	/** `remove`: mark the ticket and its children Removed. `trash`: move the folder to the OS trash. */
	readonly mode: 'remove' | 'trash';
	readonly actor: TicketChangeActorInput;
	/** Who asked, written into the change record (e.g. `AI tool anyagent_delete_ticket`, `Workspaces pane`). */
	readonly source: string;
	readonly workspaceRoot?: URI;
}

/** UI-136: one ticket of {@link TicketRelationOps.deleteTicketTrees}: its result, or the error that stopped it. */
export interface ITicketDeleteOutcome {
	readonly folderUri: URI;
	readonly result?: ITicketDeleteResult;
	/** The original error text (nothing was done for this ticket, or the step that threw). */
	readonly error?: string;
}

/** UI-136: the scans a delete batch shares. */
interface IDeleteBatch {
	/** Every ticket of the workspace `root` (scanned once per batch). */
	listOf(root: URI): Promise<IWorkspaceTicket[]>;
	/** The tickets of every other managed workspace. */
	othersOf(root: URI): Promise<IWorkspaceTicket[]>;
	/** Takes trashed tickets off the shared list of `root`. */
	drop(root: URI, gone: readonly IWorkspaceTicket[]): void;
	/** A workspace whose caches are refreshed at the end. */
	touch(root: URI): void;
	refresh(): void;
}

export interface ITicketDeleteResult {
	/** Everything done (references cleaned, records written, status set / folder trashed). */
	success: boolean;
	/** Some steps done, some failed (see the lists). */
	partial: boolean;
	ticket_id: string;
	ticket_path: string;
	mode: 'remove' | 'trash';
	status_set_to?: string;
	cascaded_child_tickets: string[];
	/**
	 * CI-130: the relation entries marked `(Invalid)` (kept, not removed): on every other ticket, the entries naming the
	 * deleted ticket or one of its children; in `remove` mode also the deleted tickets' own entries naming a surviving
	 * ticket (their files stay).
	 */
	references_invalidated: ITicketReferenceInvalidation[];
	/** CI-130: the entries that could not be marked (with the error), one per entry. */
	references_failed: ITicketReferenceInvalidationFailure[];
	/** IDs listed in the deleted tickets' own Link To / Linked By / Depends On that are no ticket of any managed workspace. */
	unresolved_references: string[];
	records_written: string[];
	records_failed: ITicketReferenceFailure[];
	status_failed: ITicketReferenceFailure[];
	moved_to_os_trash: boolean;
	errors: string[];
}

export type TicketLinkAction = 'add_links' | 'remove_links' | 'set_links';

export interface ITicketLinkChange {
	ticket_id: string;
	ticket_path: string;
	/** UI-102: set when the ticket is in another workspace (that workspace's root ticket ID). */
	workspace_id?: string;
	field: TicketRelationField;
	/** Valid IDs only. */
	before: string[];
	after: string[];
	/** CI-130: the invalid entries before / after, only when there were any. */
	invalid_before?: string[];
	invalid_after?: string[];
}

export interface IManageTicketLinksResult {
	success: boolean;
	action: TicketLinkAction;
	link_type: 'link' | 'depends_on';
	sources: string[];
	/** ANYAG-0369: the Ticket Paths of `sources` (same order): the exact tickets, also when an ID is used twice. */
	source_paths: string[];
	targets: string[];
	changes: ITicketLinkChange[];
	/** Tickets whose lists already were as requested. */
	unchanged: string[];
	failed: ITicketReferenceFailure[];
	/**
	 * CI-130: the invalid entries (`ID (Invalid)`: a deleted / removed ticket) left in the edited lists of the sources and
	 * of the changed tickets, per ticket and field. They are no links: never part of `before` / `after`.
	 */
	invalid_links: { ticket_id: string; ticket_path: string; workspace_id?: string; field: TicketRelationField; ids: string[] }[];
	/** CI-132: link_type depends_on with the switch given: the value set on every source ("Run After Dependencies"). */
	run_after_dependencies?: boolean;
	/** CI-132: the sources whose Run After Dependencies line changed. */
	run_after_dependencies_changed?: string[];
}

export interface IManageLinksOptions {
	/** CI-132: link_type depends_on: sets the sources' Run After Dependencies switch. */
	readonly runAfterDependencies?: boolean;
	/** CI-135: only check the change (every rule of a real change); nothing is read beyond that and nothing is written. */
	readonly validateOnly?: boolean;
}

/** A ticket reference (ID or Ticket Path, e.g. `ANYAG-0001/ANYAG-0003`) that does not name exactly one ticket. */
export class TicketRelationValidationError extends Error {
	constructor(message: string, readonly problems: readonly { ref: string; problem: string }[]) {
		super(message);
		this.name = 'TicketRelationValidationError';
	}
}

/**
 * UI-107: a validation error as a ticket page editor shows it: a full sentence (the ticket itself, tickets waiting for
 * each other, two tickets linking both ways) as it is; a list of bad entries as `Link To was not saved. X: problem.`
 */
export function relationEditorError(field: string, err: TicketRelationValidationError): string {
	return /^Nothing was changed\./.test(err.message) ? `${field} was not saved. ${err.message.replace(/^Nothing was changed\.\s*/, '')}` : err.message;
}

/** UI-98: what a Link To / Linked By edit of the ticket page changed. */
export interface IEditTicketRelationListResult {
	/** The IDs added to the list (each also written on the other ticket). */
	added: string[];
	/** The IDs dropped from the list. */
	removed: string[];
	/** Tickets that could not be written. */
	failed: ITicketReferenceFailure[];
}

export interface ITicketMoveResult {
	/** Moved and every Ticket Path updated. */
	success: boolean;
	ticket_id: string;
	from: string;
	to: string;
	new_folder: string;
	/** The moved ticket and its descendants whose Ticket Path was written. */
	ticket_paths_updated: { ticket_id: string; from: string; to: string }[];
	failed: ITicketReferenceFailure[];
}

/** UI-92: one selected item of a batch move, with what was read from disk. */
export interface ITicketBatchMoveItem extends IBatchMoveItem {
	readonly folderUri: URI;
	readonly ticket?: IWorkspaceTicket;
}

/** UI-92: the validated plan of a batch move (see `planBatchTicketMove`). Nothing is moved when it has problems. */
export interface ITicketBatchMovePlan {
	readonly workspaceRoot: URI;
	readonly targetParent: URI;
	readonly target: IWorkspaceTicket | undefined;
	/** `Workspace root` or the target's ticket ID. */
	readonly targetLabel: string;
	readonly moves: ITicketBatchMoveItem[];
	readonly carried: { item: ITicketBatchMoveItem; under: ITicketBatchMoveItem }[];
	readonly problems: IBatchMoveProblem[];
	/** UI-136: the workspace scan the plan was made from (reused by the moves, so the batch scans once). */
	readonly tickets?: readonly IWorkspaceTicket[];
}

export interface ITicketBatchMoveResult {
	/** Every planned ticket moved and every Ticket Path updated. */
	success: boolean;
	target: string;
	target_label: string;
	/** One single-move result per moved (top-most) ticket, in order. */
	moved: ITicketMoveResult[];
	/** Selected tickets that moved inside a moved ancestor. */
	carried: { ticket_id: string; with: string }[];
	/** Planned tickets that were not moved because an earlier move failed (the failing one first). */
	not_moved: { ticket_id: string; ticket_path: string }[];
	/** Why the batch stopped. */
	error?: string;
}

export interface ITicketRelationReport {
	workspace: string;
	tickets_checked: number;
	issue_count: number;
	fixable_count: number;
	issues: ITicketRelationIssue[];
}

export interface ITicketRelationFixResult {
	success: boolean;
	fixed: { ticket_id: string; ticket_path: string; workspace_id?: string; changes: string[] }[];
	failed: ITicketReferenceFailure[];
	/** Issues left as they were (not fixable, e.g. a duplicate Ticket ID). */
	not_fixed: ITicketRelationIssue[];
}

/**
 * Ticket relation operations on disk (CI-118), shared by the AI ticket tools and the Workspaces UI: delete / remove a
 * ticket with its children and clean the references to them, move a ticket, check the relations of a workspace.
 */
export class TicketRelationOps {

	constructor(
		private readonly fileService: IFileService,
		private readonly workspacesExplorerService: IWorkspacesExplorerService
	) { }

	/**
	 * Every ticket of the workspace (the root ticket included), in folder order, depth-capped; symlinked folders are not
	 * followed. UI-105b: the folders are walked in parallel (at most {@link SCAN_CONCURRENCY} listings / reads at a time)
	 * and a folder's listing says which ticket.md exists, so a folder costs one listing and one read.
	 */
	async scanWorkspaceTickets(workspaceRoot: URI): Promise<IWorkspaceTicket[]> {
		const io = ioLimiter(SCAN_CONCURRENCY);
		const ticketOf = this._ticketFolderReader(workspaceRoot, io);
		/** The listing of a folder; undefined when it cannot be listed. */
		const listOf = (folder: URI): Promise<readonly IScanChild[] | undefined> => io(() => this.fileService.resolve(folder)).then(r => r.children || [], () => undefined);
		// pre-order (as the serial walk): a folder's own ticket, then the tickets of its sub-folders in listing order
		const visit = async (folder: URI, depth: number): Promise<IScannedTicket[]> => {
			const children = await listOf(folder);
			const [own, below] = await Promise.all([
				ticketOf(folder, children),
				depth >= MAX_SCAN_DEPTH || !children ? [] : Promise.all(children
					.filter(c => c.isDirectory && !c.isSymbolicLink && !SKIPPED_FOLDER_RE.test(c.name))
					.map(c => visit(c.resource, depth + 1)))
			]);
			return [...(own ? [own] : []), ...below.flat()];
		};
		const found = await visit(workspaceRoot, 0);
		const rootTicket = found[0]?.isWorkspaceRoot ? found[0] : undefined;
		return found.map(t => ({ ...t, workspaceId: t.isWorkspaceRoot ? t.id : (rootTicket ? rootTicket.id : basename(workspaceRoot)) }));
	}

	/**
	 * UI-105b: reads one ticket folder of `workspaceRoot` as {@link scanWorkspaceTickets} sees it (undefined: no
	 * ticket.md). `children`, the folder's listing, says which ticket.md exists (without it both are tried).
	 */
	private _ticketFolderReader(workspaceRoot: URI, io: <T>(run: () => Promise<T>) => Promise<T>): (folder: URI, children?: readonly IScanChild[]) => Promise<IScannedTicket | undefined> {
		const categoryByType = new Map<string, Promise<(status: string) => string | undefined>>();
		const categoryOf = async (folder: URI, type: string, status: string): Promise<string | undefined> => {
			const key = type.toLowerCase();
			let fn = categoryByType.get(key);
			if (!fn) {
				fn = (async () => {
					try {
						const info = await this.workspacesExplorerService.getStatusInfoForTicket(folder, type);
						return (s: string) => info.getCategory(s);
					} catch {
						return (s: string) => /^removed$/i.test(s.trim()) ? 'Removed' : /^archived$/i.test(s.trim()) ? 'Archived' : undefined;
					}
				})();
				categoryByType.set(key, fn);
			}
			return status ? (await fn)(status) : undefined;
		};
		const read = (uri: URI) => io(() => readMetadataText(this.fileService, uri));
		return async (folder, children) => {
			const listed = (name: string, dir: boolean) => !children || children.some(c => c.isDirectory === dir && c.name.toLowerCase() === name);
			let mdUri = URI.joinPath(folder, '.agents', 'ticket.md');
			let content = listed('.agents', true) ? await read(mdUri) : undefined;
			if (content === undefined && listed('ticket.md', false)) {
				mdUri = URI.joinPath(folder, 'ticket.md');
				content = await read(mdUri);
			}
			if (content === undefined) {
				return undefined;
			}
			const id = (content.match(/^-\s*\*\*Ticket ID\*\*:\s*(.+)$/m)?.[1] || '').trim();
			const type = (content.match(/^-\s*\*\*(?:Ticket Type|Entity Type)\*\*:\s*(.+)$/m)?.[1] || 'task').trim();
			const status = readTicketStatus(content) || '';
			const isRoot = isEqual(folder, workspaceRoot);
			const category = isRoot ? undefined : await categoryOf(folder, type, status);
			return {
				id: id && id !== 'None' ? id : (folder.path.split('/').filter(Boolean).pop() || ''),
				title: (content.match(/^#\s+(.+)$/m)?.[1] || '').trim(),
				folderUri: folder,
				ticketMdUri: mdUri,
				ticketPath: computeTicketPath(workspaceRoot.path, folder.path) ?? folder.path,
				type,
				status,
				removed: category === 'Removed',
				...(category === 'Archived' ? { archived: true } : {}),
				isWorkspaceRoot: isRoot,
				content,
				workspaceRoot
			};
		};
	}

	/** The workspace root of a ticket folder: a managed workspace that contains it, else the one found on disk. */
	async workspaceRootOf(folderUri: URI): Promise<URI | undefined> {
		try {
			const workspaces = await this.workspacesExplorerService.getWorkspaces();
			let best: URI | undefined;
			for (const ws of workspaces) {
				const root = ws.uri.path.endsWith('.code-workspace') ? dirname(ws.uri) : ws.uri;
				if (isEqualOrParent(folderUri, root) && (!best || root.path.length > best.path.length)) {
					best = root;
				}
			}
			if (best) {
				return best;
			}
		} catch {
			// fall back to the disk
		}
		return findTicketWorkspaceRoot(this.fileService, folderUri);
	}

	/** UI-102: the root folders of the managed workspaces (not missing), each once, in the order of the workspace list. */
	private async _managedWorkspaceRoots(): Promise<{ root: URI; name: string; code?: string }[]> {
		const out: { root: URI; name: string; code?: string }[] = [];
		try {
			for (const ws of await this.workspacesExplorerService.getWorkspaces()) {
				if (ws.isMissing) {
					continue;
				}
				const root = ws.uri.path.endsWith('.code-workspace') ? dirname(ws.uri) : ws.uri;
				if (!out.some(o => isEqual(o.root, root))) {
					out.push({ root, name: ws.name, code: ws.code });
				}
			}
		} catch {
			// no workspace list: only the current workspace is known
		}
		return out;
	}

	/**
	 * UI-102: every managed workspace with its tickets, the one of `workspaceRoot` first (`isCurrent`), then the others in
	 * the order of the workspace list. `tickets` of the current workspace are reused when given.
	 */
	async listRelationWorkspaces(workspaceRoot: URI, tickets?: readonly IWorkspaceTicket[]): Promise<IRelationWorkspace[]> {
		const managed = await this._managedWorkspaceRoots();
		const current = managed.find(m => isEqual(m.root, workspaceRoot));
		const describe = (root: URI, list: readonly IWorkspaceTicket[], info: { name?: string; code?: string } | undefined, isCurrent: boolean): IRelationWorkspace => {
			const rootTicket = list.find(t => t.isWorkspaceRoot);
			const idCode = (rootTicket?.id.match(/^([A-Za-z][A-Za-z0-9]*)-\d+$/)?.[1] ?? '').toUpperCase();
			return {
				root, isCurrent, tickets: list,
				name: info?.name || rootTicket?.title || basename(root),
				code: (info?.code && info.code !== 'None' ? info.code : '') || idCode || basename(root)
			};
		};
		// UI-105b: the workspaces are scanned at the same time
		const others = managed.filter(m => !isEqual(m.root, workspaceRoot));
		const [own, ...theirs] = await Promise.all([tickets ?? this.scanWorkspaceTickets(workspaceRoot), ...others.map(m => this.scanWorkspaceTickets(m.root))]);
		return [describe(workspaceRoot, own, current, true), ...others.map((m, i) => describe(m.root, theirs[i], m, false))];
	}

	/**
	 * UI-105: the managed workspaces for the ticket picker, the one of `workspaceRoot` first, WITHOUT reading their
	 * tickets: each comes with `loadTickets`, which reads them from the Workspaces tree's cached ticket index (the sub-tree
	 * summary also used by the ticket search; scanned in parallel and kept fresh by the file watcher) instead of reading
	 * every ticket.md one by one. `partial`: the index stopped at its size or depth cap.
	 */
	async listPickWorkspaces(workspaceRoot: URI): Promise<IRelationPickWorkspace[]> {
		const managed = await this._managedWorkspaceRoots();
		const ordered = [
			{ root: workspaceRoot, info: managed.find(m => isEqual(m.root, workspaceRoot)), isCurrent: true },
			...managed.filter(m => !isEqual(m.root, workspaceRoot)).map(m => ({ root: m.root, info: m as { name?: string; code?: string } | undefined, isCurrent: false }))
		];
		return Promise.all(ordered.map(async ({ root, info, isCurrent }): Promise<IRelationPickWorkspace> => {
			let name = info?.name || '';
			let code = info?.code && info.code !== 'None' ? info.code : '';
			if (!name || !code) {
				// one read: the root ticket's title and ID
				const content = await readText(this.fileService, URI.joinPath(root, '.agents', 'ticket.md')) ?? await readText(this.fileService, URI.joinPath(root, 'ticket.md')) ?? '';
				name ||= (content.match(/^#\s+(.+)$/m)?.[1] || '').trim();
				code ||= ((content.match(/^-\s*\*\*Ticket ID\*\*:\s*([A-Za-z][A-Za-z0-9]*)-\d+\s*$/m)?.[1]) ?? '').toUpperCase();
			}
			return {
				root, isCurrent,
				name: name || basename(root),
				code: code || basename(root),
				loadTickets: () => this._pickTicketsOf(root)
			};
		}));
	}

	/** UI-105: the tickets of one workspace from the cached ticket index (see {@link listPickWorkspaces}). */
	private async _pickTicketsOf(root: URI): Promise<{ tickets: IRelationPickTicket[]; partial: boolean }> {
		const summary = await this.workspacesExplorerService.getTicketSubtreeSummary(root);
		const tickets = flattenTicketSubtree(summary, { key: '', name: '', resource: root }).map((e): IRelationPickTicket => ({
			id: e.ticketId,
			title: e.title,
			type: e.type || 'task',
			ticketPath: computeTicketPath(root.path, e.resource.path) ?? e.resource.path,
			folderUri: e.resource,
			removed: e.removed,
			isWorkspaceRoot: false,
			updated: parseTicketTimestamp(e.recency?.updatedAt) ?? parseTicketTimestamp(e.recency?.createdAt)
		}));
		return { tickets, partial: summary.truncated };
	}

	/** UI-102: the tickets of every managed workspace except the one of `workspaceRoot`. */
	async scanOtherWorkspaceTickets(workspaceRoot: URI): Promise<IWorkspaceTicket[]> {
		// UI-105b: the workspaces are scanned at the same time (the result keeps the order of the workspace list)
		const roots = (await this._managedWorkspaceRoots()).filter(m => !isEqual(m.root, workspaceRoot));
		return (await Promise.all(roots.map(m => this.scanWorkspaceTickets(m.root)))).flat();
	}

	/**
	 * UI-102: the ticket a relation reference names, seen from a ticket of the workspace whose tickets are `local`:
	 * - a Ticket Path (`A-0001/A-0003`) names a ticket of this workspace;
	 * - a bare ID names the ticket of this workspace with that ID (an ID used by more than one folder here must be given
	 *   as a Ticket Path), else the ticket with that ID in another managed workspace (`others`, read only when needed);
	 *   an ID used by more than one ticket of the other workspaces names none (relations store bare IDs, so it could
	 *   never be read back).
	 */
	async resolveRelationRef(local: readonly IWorkspaceTicket[], others: () => Promise<readonly IWorkspaceTicket[]>, ref: string, role: 'source' | 'target' = 'target'): Promise<RelationRefResolution> {
		const r = (ref || '').trim();
		const t = this.findTicket(local, r);
		if (t) {
			return { ticket: t };
		}
		if (!r || /[/\\]/.test(r) || local.some(x => sameTicketId(x.id, r))) {
			return { problem: this.describeUnresolved(local, r, role) };
		}
		const elsewhere = (await others()).filter(x => sameTicketId(x.id, r));
		if (elsewhere.length === 1) {
			return { ticket: elsewhere[0] };
		}
		if (elsewhere.length > 1) {
			return { problem: `${role} ticket ID is used by ${elsewhere.length} tickets of other workspaces (${elsewhere.map(x => `'${x.ticketPath}' in ${x.workspaceId}`).join(', ')}): it cannot be named by its ID, so it cannot be linked` };
		}
		return { problem: `${role} ticket not found in any workspace` };
	}

	/**
	 * UI-105b: the tickets a link change needs, found through the Workspaces tree's cached ticket index (see
	 * `getTicketSubtreeSummary`; kept fresh by the file watcher) instead of a full scan: the workspace root ticket, every
	 * folder whose indexed ID or Ticket Path is one of the references, then every folder with an ID in the sources' Link To.
	 * Only those ticket.md files are read, and each must still carry its indexed ID. `others` reads the other managed
	 * workspaces the same way, on first use. Undefined when an index is missing or capped (then a full scan is used).
	 */
	private async _indexedTickets(workspaceRoot: URI, sourceRefs: readonly string[], targetRefs: readonly string[]): Promise<IIndexedTickets | undefined> {
		const io = ioLimiter(SCAN_CONCURRENCY);
		const ids = new Set<string>();
		const paths = new Set<string>();
		const want = (ref: string) => {
			const r = (ref || '').trim();
			if (/[/\\]/.test(r)) {
				paths.add(normalizeTicketPath(r));
			} else if (r) {
				ids.add(r.toLowerCase());
			}
		};
		[...sourceRefs, ...targetRefs].forEach(want);
		/** Reads the wanted tickets of one workspace (`withPaths`: also by Ticket Path); undefined when the index cannot answer. */
		const readWanted = async (root: URI, withPaths: boolean, idSet: ReadonlySet<string>): Promise<IWorkspaceTicket[] | undefined> => {
			let summary: ITicketSubtreeSummary;
			try {
				summary = await this.workspacesExplorerService.getTicketSubtreeSummary(root);
			} catch {
				return undefined;
			}
			if (!summary || summary.truncated) {
				return undefined;
			}
			const read = this._ticketFolderReader(root, io);
			const entries = flattenTicketSubtree(summary, { key: '', name: '', resource: root })
				.filter(e => idSet.has(e.ticketId.toLowerCase()) || (withPaths && paths.has(computeTicketPath(root.path, e.resource.path) ?? '')));
			const [rootTicket, ...found] = await Promise.all([read(root), ...entries.map(e => read(e.resource))]);
			if (found.some((t, i) => !t || !sameTicketId(t.id, entries[i].ticketId))) {
				return undefined; // the index is behind the disk
			}
			const workspaceId = rootTicket ? rootTicket.id : basename(root);
			return [...(rootTicket ? [rootTicket] : []), ...found as IScannedTicket[]].map(t => ({ ...t, workspaceId }));
		};
		const first = await readWanted(workspaceRoot, true, ids);
		if (!first) {
			return undefined;
		}
		// the IDs in the sources' Link To (a link change keeps existing links in step on both sides)
		const more = new Set<string>();
		for (const ref of sourceRefs) {
			for (const id of readRelationIds(this.findTicket(first, ref)?.content ?? '', 'Link To')) {
				if (!ids.has(id.toLowerCase())) {
					more.add(id.toLowerCase());
				}
			}
		}
		more.forEach(id => ids.add(id));
		const second = more.size > 0 ? await readWanted(workspaceRoot, false, more) : [];
		if (!second) {
			return undefined;
		}
		const local = [...first, ...second.filter(t => !first.some(f => isEqual(f.folderUri, t.folderUri)))];
		let others: Promise<IWorkspaceTicket[]> | undefined;
		return {
			local,
			covers: ref => {
				const r = (ref || '').trim();
				return /[/\\]/.test(r) ? paths.has(normalizeTicketPath(r)) : ids.has(r.toLowerCase());
			},
			others: () => others ??= (async () => {
				const roots = (await this._managedWorkspaceRoots()).filter(m => !isEqual(m.root, workspaceRoot));
				const lists = await Promise.all(roots.map(m => readWanted(m.root, false, ids)));
				if (lists.some(l => !l)) {
					throw new IndexMiss();
				}
				return lists.flatMap(l => l!);
			})()
		};
	}

	/**
	 * UI-105b: what each reference names, seen from a ticket of `workspaceRoot` (see {@link resolveRelationRef}), through
	 * the ticket index when it can answer for all of them, else from a full scan (also when one names no ticket, so a
	 * problem is always the full scan's).
	 */
	async resolveRelationRefs(workspaceRoot: URI, refs: readonly string[]): Promise<RelationRefResolution[]> {
		const indexed = refs.length > 0 ? await this._indexedTickets(workspaceRoot, [], refs) : undefined;
		if (indexed) {
			try {
				const out: RelationRefResolution[] = [];
				for (const ref of refs) {
					const r = indexed.covers(ref) ? await this.resolveRelationRef(indexed.local, indexed.others, ref) : undefined;
					if (!r?.ticket) {
						throw new IndexMiss();
					}
					out.push(r);
				}
				return out;
			} catch (err) {
				if (!(err instanceof IndexMiss)) {
					throw err;
				}
			}
		}
		const local = await this.scanWorkspaceTickets(workspaceRoot);
		const others = this._othersOf(workspaceRoot);
		const out: RelationRefResolution[] = [];
		for (const ref of refs) {
			out.push(await this.resolveRelationRef(local, others, ref));
		}
		return out;
	}

	/** UI-102: a lazy, cached reader of the other workspaces' tickets (scanned once, on first use). */
	private _othersOf(workspaceRoot: URI): () => Promise<IWorkspaceTicket[]> {
		let cached: Promise<IWorkspaceTicket[]> | undefined;
		return () => cached ??= this.scanOtherWorkspaceTickets(workspaceRoot);
	}

	// -----------------------------------------------------------------------------------------------------------
	// CI-135: the wait graph (see `common/ticketWaitGraph.ts`)
	// -----------------------------------------------------------------------------------------------------------

	/** CI-135: the workspace roots a wait graph looks in: `workspaceRoot` first, then the managed workspaces. */
	private async _lookupRoots(workspaceRoot: URI): Promise<URI[]> {
		return [workspaceRoot, ...(await this._managedWorkspaceRoots()).map(m => m.root).filter(r => !isEqual(r, workspaceRoot))];
	}

	/**
	 * CI-135: a {@link ITicketLookup} over scanned ticket lists (`ticketsOf` a root, read once each). A ticket's parent
	 * is the nearest folder above it that is a ticket of the same workspace.
	 */
	private _listLookup(roots: readonly URI[], ticketsOf: (root: URI) => Promise<readonly IWorkspaceTicket[]>): ITicketLookup {
		const byRoot = new Map<string, Promise<{ byId: Map<string, IWorkspaceTicket[]>; children: Map<string, IWorkspaceTicket[]> }>>();
		const indexOf = (root: URI) => {
			const k = root.toString();
			let p = byRoot.get(k);
			if (!p) {
				p = ticketsOf(root).then(list => {
					const byId = new Map<string, IWorkspaceTicket[]>();
					const byFolder = new Map<string, IWorkspaceTicket>();
					for (const t of list) {
						const id = t.id.trim().toLowerCase();
						byId.set(id, [...(byId.get(id) ?? []), t]);
						byFolder.set(t.folderUri.path, t);
					}
					const children = new Map<string, IWorkspaceTicket[]>();
					for (const t of list) {
						if (t.isWorkspaceRoot) {
							continue;
						}
						for (let at = dirname(t.folderUri); at.path.length >= root.path.length && at.path !== dirname(at).path; at = dirname(at)) {
							const parent = byFolder.get(at.path);
							if (parent) {
								const key = waitKey(parent);
								children.set(key, [...(children.get(key) ?? []), t]);
								break;
							}
						}
					}
					return { byId, children };
				});
				byRoot.set(k, p);
			}
			return p;
		};
		return {
			roots,
			withId: async (root, id) => (await indexOf(root)).byId.get(id.trim().toLowerCase()) ?? [],
			childrenOf: async t => (await indexOf(t.workspaceRoot)).children.get(waitKey(t)) ?? []
		};
	}

	/**
	 * CI-135 (UI-105b speed): a {@link ITicketLookup} over the Workspaces tree's cached ticket index: only the ticket.md
	 * files of the tickets asked for are read (each once), and each must still carry its indexed ID. Throws
	 * {@link IndexMiss} when an index is missing, capped or behind the disk (the caller then uses full scans).
	 */
	private _indexLookup(roots: readonly URI[]): ITicketLookup {
		const io = ioLimiter(SCAN_CONCURRENCY);
		interface IRootIndex {
			readonly byId: Map<string, URI[]>;
			readonly idOf: Map<string, string>;
			readonly children: Map<string, URI[]>;
			readonly read: (folder: URI) => Promise<IWorkspaceTicket>;
		}
		const indexes = new Map<string, Promise<IRootIndex>>();
		const indexOf = (root: URI): Promise<IRootIndex> => {
			const k = root.toString();
			let p = indexes.get(k);
			if (!p) {
				p = (async () => {
					let summary: ITicketSubtreeSummary;
					try {
						summary = await this.workspacesExplorerService.getTicketSubtreeSummary(root);
					} catch {
						throw new IndexMiss();
					}
					if (!summary || summary.truncated) {
						throw new IndexMiss();
					}
					const byId = new Map<string, URI[]>();
					const idOf = new Map<string, string>();
					const children = new Map<string, URI[]>();
					/** The direct child tickets under a ticket: its child nodes and those inside plain folders below it. */
					const direct = (nodes: readonly ITicketSubtreeNode[], folders: readonly ITicketSubtreeFolder[] | undefined): ITicketSubtreeNode[] =>
						[...nodes.filter(n => !!n.resource), ...(folders ?? []).flatMap(f => direct(f.children, f.folders))];
					const walk = (owner: URI, nodes: readonly ITicketSubtreeNode[], folders: readonly ITicketSubtreeFolder[] | undefined) => {
						const kids = direct(nodes, folders);
						children.set(owner.path, kids.map(n => n.resource!));
						for (const n of kids) {
							const id = n.ticketId || n.resource!.path.split('/').filter(Boolean).pop() || '';
							idOf.set(n.resource!.path, id);
							byId.set(id.toLowerCase(), [...(byId.get(id.toLowerCase()) ?? []), n.resource!]);
							walk(n.resource!, n.children, n.folders);
						}
					};
					walk(root, summary.children, summary.folders);
					const reader = this._ticketFolderReader(root, io);
					const rootTicket = reader(root);
					const reads = new Map<string, Promise<IWorkspaceTicket>>();
					const read = (folder: URI) => {
						let r = reads.get(folder.path);
						if (!r) {
							r = (async () => {
								const [own, rt] = await Promise.all([reader(folder), rootTicket]);
								if (!own || !sameTicketId(own.id, idOf.get(folder.path) ?? '')) {
									throw new IndexMiss(); // the index is behind the disk
								}
								return { ...own, workspaceId: rt ? rt.id : basename(root) };
							})();
							reads.set(folder.path, r);
						}
						return r;
					};
					return { byId, idOf, children, read };
				})();
				indexes.set(k, p);
			}
			return p;
		};
		return {
			roots,
			withId: async (root, id) => {
				const ix = await indexOf(root);
				return Promise.all((ix.byId.get(id.trim().toLowerCase()) ?? []).map(f => ix.read(f)));
			},
			childrenOf: async t => {
				const ix = await indexOf(t.workspaceRoot);
				return Promise.all((ix.children.get(t.folderUri.path) ?? []).map(f => ix.read(f)));
			}
		};
	}

	/**
	 * CI-135: the ticket a stored Depends On ID of `from` names (as {@link resolveRelationRef} decides for a bare ID: the
	 * one ticket of `from`'s workspace with it, else the one ticket of the other workspaces with it); undefined: none.
	 */
	private async _resolveWaitId(from: IWorkspaceTicket, id: string, lookup: ITicketLookup): Promise<IWorkspaceTicket | undefined> {
		const local = await lookup.withId(from.workspaceRoot, id);
		if (local.length > 0) {
			return local.length === 1 ? local[0] : undefined;
		}
		const elsewhere = (await Promise.all(lookup.roots.filter(r => !isEqual(r, from.workspaceRoot)).map(r => lookup.withId(r, id)))).flat();
		return elsewhere.length === 1 ? elsewhere[0] : undefined;
	}

	/**
	 * CI-135: the tickets `t` waits for: the tickets its valid Depends On entries name (`deps` instead when given), and
	 * its counted children (not Independent from Parent, not Removed / Archived) when it runs after its children
	 * (Follow Children and Run After Children on). A Removed ticket or a workspace root waits for none, and none waits
	 * for them.
	 */
	private async _waitEdgesOf(t: IWorkspaceTicket, lookup: ITicketLookup, deps?: readonly IWorkspaceTicket[]): Promise<{ to: IWorkspaceTicket; viaChildren: boolean }[]> {
		if (t.removed || t.isWorkspaceRoot) {
			return [];
		}
		const out: { to: IWorkspaceTicket; viaChildren: boolean }[] = [];
		const targets = deps ?? await Promise.all(readRelationIds(t.content, 'Depends On').map(id => this._resolveWaitId(t, id, lookup)));
		for (const d of targets) {
			if (d && !d.removed && !d.isWorkspaceRoot && !out.some(o => waitKey(o.to) === waitKey(d))) {
				out.push({ to: d, viaChildren: false });
			}
		}
		if (readRunAfterChildren(t.content)) {
			for (const c of await lookup.childrenOf(t)) {
				if (!c.removed && !c.archived && !readIndependentFromParent(c.content)) {
					out.push({ to: c, viaChildren: true });
				}
			}
		}
		return out;
	}

	/**
	 * CI-135: the loops new Depends On entries would close: for each source and each target it does not depend on yet,
	 * the path from the target back to the source (the sources' new entries count). One problem per loop found.
	 */
	private async _dependsOnLoops(sources: readonly IWorkspaceTicket[], targets: readonly IWorkspaceTicket[], action: TicketLinkAction, lookup: ITicketLookup): Promise<{ ref: string; problem: string }[]> {
		const tickets = new Map<string, IWorkspaceTicket>();
		const sourceKeys = new Set(sources.map(waitKey));
		const edgesOf = async (key: string): Promise<IWaitEdge[]> => {
			const t = tickets.get(key);
			if (!t) {
				return [];
			}
			let edges = await this._waitEdgesOf(t, lookup);
			if (sourceKeys.has(key)) {
				// a source's new list: the targets (set), or its entries and the targets (add)
				const own = action === 'set_links' ? edges.filter(e => e.viaChildren) : edges;
				edges = [...own, ...targets.filter(x => !own.some(e => waitKey(e.to) === waitKey(x))).map(x => ({ to: x, viaChildren: false }))];
			}
			for (const e of edges) {
				if (!tickets.has(waitKey(e.to))) {
					tickets.set(waitKey(e.to), e.to);
				}
			}
			return edges.map(e => ({ to: waitKey(e.to), viaChildren: e.viaChildren }));
		};
		const problems: { ref: string; problem: string }[] = [];
		for (const s of sources) {
			tickets.set(waitKey(s), s);
			const had = readRelationIds(s.content, 'Depends On');
			for (const t of targets) {
				if (had.some(h => sameTicketId(h, t.id))) {
					continue; // not new: an old loop is only reported by the relation check
				}
				tickets.set(waitKey(t), tickets.get(waitKey(t)) ?? t);
				const path = await findWaitPath(waitKey(t), waitKey(s), edgesOf);
				if (path) {
					const ids = [s.id, ...path.keys.map(k => tickets.get(k)?.id ?? k)];
					problems.push({ ref: t.id, problem: waitCycleProblem(ids, [false, ...path.viaChildren]) });
				}
			}
		}
		return problems;
	}

	/**
	 * CI-135: the tickets that wait for the ticket in `folder`, directly or through others (in every managed
	 * workspace): picking one of them for its Depends On would make tickets wait for each other. Removed tickets and
	 * workspace roots are left out. Reads every managed workspace (for the picker, not for a save).
	 */
	async ticketsWaitingFor(folder: URI): Promise<IWorkspaceTicket[]> {
		const root = await this.workspaceRootOf(folder);
		if (!root) {
			return [];
		}
		const workspaces = await this.listRelationWorkspaces(root);
		const lists = new Map(workspaces.map(w => [w.root.toString(), w.tickets]));
		const lookup = this._listLookup(workspaces.map(w => w.root), async r => lists.get(r.toString()) ?? []);
		const all = workspaces.flatMap(w => w.tickets);
		const self = all.find(t => isEqual(t.folderUri, folder));
		if (!self) {
			return [];
		}
		const waiters = new Map<string, IWorkspaceTicket[]>();
		await Promise.all(all.map(async t => {
			for (const e of await this._waitEdgesOf(t, lookup)) {
				const k = waitKey(e.to);
				waiters.set(k, [...(waiters.get(k) ?? []), t]);
			}
		}));
		const found = new Map<string, IWorkspaceTicket>();
		const queue = [self];
		while (queue.length > 0) {
			for (const w of waiters.get(waitKey(queue.shift()!)) ?? []) {
				if (!found.has(waitKey(w)) && waitKey(w) !== waitKey(self)) {
					found.set(waitKey(w), w);
					queue.push(w);
				}
			}
		}
		return [...found.values()].filter(t => !t.removed && !t.isWorkspaceRoot);
	}

	/**
	 * CI-135: the tickets that already link to the ticket in `folder` (in its Linked By, with Link To naming it): adding
	 * one of them to its Link To would make the two link to each other.
	 */
	async ticketsLinkingTo(folder: URI): Promise<IWorkspaceTicket[]> {
		const root = await this.workspaceRootOf(folder);
		const text = await readText(this.fileService, URI.joinPath(folder, '.agents', 'ticket.md')) ?? await readText(this.fileService, URI.joinPath(folder, 'ticket.md'));
		if (!root || text === undefined) {
			return [];
		}
		const ownId = (text.match(/^-\s*\*\*Ticket ID\*\*:\s*(.+)$/m)?.[1] || '').trim();
		const ids = readRelationIds(text, 'Linked By');
		const resolved = ids.length > 0 && ownId ? await this.resolveRelationRefs(root, ids) : [];
		return resolved.flatMap(r => r.ticket && !r.ticket.removed && !r.ticket.isWorkspaceRoot && readRelationIds(r.ticket.content, 'Link To').some(x => sameTicketId(x, ownId)) ? [r.ticket] : []);
	}

	/**
	 * CI-242: repairs the two sides of the links of the ticket in `folder` when it is read (a ticket.md edited outside the
	 * app, a copied ticket). Link To is the source: a ticket this one links to that lacks it in its Linked By gets it;
	 * an entry of this ticket's Linked By whose ticket does not link here (any more) is removed. Entries naming no
	 * ticket are left to the relation check (they may be another workspace's, or marked Invalid). Every fix goes
	 * through the relation write (recorded as `actor`). Returns the fixes made (none: nothing is written).
	 */
	async repairLinkPairs(folder: URI, actor: TicketChangeActorInput = 'System'): Promise<{ ticket_id: string; field: 'Linked By'; added: string[]; removed: string[] }[]> {
		const root = await this.workspaceRootOf(folder);
		const ownUri = (await this.fileService.exists(URI.joinPath(folder, '.agents', 'ticket.md'))) ? URI.joinPath(folder, '.agents', 'ticket.md') : URI.joinPath(folder, 'ticket.md');
		const text = await readText(this.fileService, ownUri);
		if (!root || text === undefined) {
			return [];
		}
		const ownId = (text.match(/^-\s*\*\*Ticket ID\*\*:\s*(.+)$/m)?.[1] || '').trim();
		const linkTo = readRelationIds(text, 'Link To');
		const linkedBy = readRelationIds(text, 'Linked By');
		if (!ownId || ownId === 'None' || (linkTo.length === 0 && linkedBy.length === 0)) {
			return [];
		}
		const refs = [...new Set([...linkTo, ...linkedBy].map(r => r.toUpperCase()))];
		const resolved = new Map<string, IWorkspaceTicket | undefined>();
		(await this.resolveRelationRefs(root, refs).catch(() => [] as RelationRefResolution[])).forEach((r, i) => resolved.set(refs[i], r.ticket));
		const fixes: { ticket_id: string; field: 'Linked By'; added: string[]; removed: string[] }[] = [];
		const write = async (t: Pick<IWorkspaceTicket, 'id' | 'ticketMdUri'>, edit: { add?: string[]; remove?: string[] }) => {
			const current = await readTicketFileResolved(this.fileService, t.ticketMdUri);
			const r = editRelationIds(current, 'Linked By', { add: edit.add ?? [], remove: edit.remove ?? [], keepInvalid: true });
			if (r.changed) {
				await writeTicketFile(this.fileService, t.ticketMdUri, r.text, actor, { relations: true });
				fixes.push({ ticket_id: t.id, field: 'Linked By', added: edit.add ?? [], removed: edit.remove ?? [] });
			}
		};
		for (const id of linkTo) {
			const target = resolved.get(id.toUpperCase());
			if (target && !target.isWorkspaceRoot && !readRelationIds(await readText(this.fileService, target.ticketMdUri) ?? target.content, 'Linked By').some(x => sameTicketId(x, ownId))) {
				await write(target, { add: [ownId] });
			}
		}
		const stale: string[] = [];
		for (const id of linkedBy) {
			const source = resolved.get(id.toUpperCase());
			if (source && !readRelationIds(await readText(this.fileService, source.ticketMdUri) ?? source.content, 'Link To').some(x => sameTicketId(x, ownId))) {
				stale.push(id);
			}
		}
		if (stale.length > 0) {
			await write({ id: ownId, ticketMdUri: ownUri }, { remove: stale });
		}
		return fixes;
	}

	/** UI-102: the root ticket ID of a ticket's workspace when it is not `workspaceRoot`, for result entries. */
	private _foreign(t: IWorkspaceTicket, workspaceRoot: URI): { workspace_id?: string } {
		return isEqual(t.workspaceRoot, workspaceRoot) ? {} : { workspace_id: t.workspaceId };
	}

	/**
	 * CI-130: marks the entries naming one of `ids` in Link To / Linked By / Depends On of every ticket of `tickets` that
	 * is not in `skip` as `(Invalid)` (the entries stay, so a person still sees what was linked). Each ticket.md is
	 * written once (atomically when the file system can), recorded as `actor`; entries already invalid stay as they are.
	 * Every marked entry is listed in `invalidated`, every entry of a ticket that could not be written in `failed`.
	 */
	async invalidateReferences(tickets: readonly IWorkspaceTicket[], ids: readonly string[], skip: readonly IWorkspaceTicket[], actor: TicketChangeActorInput, workspaceRoot?: URI): Promise<{ invalidated: ITicketReferenceInvalidation[]; failed: ITicketReferenceInvalidationFailure[] }> {
		const invalidated: ITicketReferenceInvalidation[] = [];
		const failed: ITicketReferenceInvalidationFailure[] = [];
		let dependsOnChanged = false;
		// UI-105b: the tickets are marked at the same time (bounded); the result keeps the ticket order
		const io = ioLimiter(SCAN_CONCURRENCY);
		const results = await Promise.all(tickets.filter(t => !skip.some(s => isEqual(s.folderUri, t.folderUri))).map(t => io(() => this._markInvalid(t, ids, actor, workspaceRoot))));
		for (const r of results) {
			invalidated.push(...r.invalidated);
			failed.push(...r.failed);
			dependsOnChanged ||= r.invalidated.some(i => i.field === 'Depends On');
		}
		if (dependsOnChanged) {
			invalidateTicketDependencyIndex(this.fileService);
		}
		return { invalidated, failed };
	}

	/** CI-130: marks the valid entries of one ticket naming `ids` as `(Invalid)` and writes the ticket.md (once). */
	private async _markInvalid(t: IWorkspaceTicket, ids: readonly string[], actor: TicketChangeActorInput, workspaceRoot: URI = t.workspaceRoot): Promise<{ invalidated: ITicketReferenceInvalidation[]; failed: ITicketReferenceInvalidationFailure[] }> {
		const where = { ticket_id: t.id, ticket_path: t.ticketPath, ...this._foreign(t, workspaceRoot) };
		const planned = markIdsInvalidInRelations(t.content, ids).marked;
		if (planned.length === 0) {
			return { invalidated: [], failed: [] };
		}
		try {
			const current = await readTicketFileResolved(this.fileService, t.ticketMdUri);
			const r = markIdsInvalidInRelations(current, ids);
			if (r.marked.length > 0) {
				await writeTicketFile(this.fileService, t.ticketMdUri, r.text, actor, { relations: true });
			}
			return { invalidated: r.marked.map(m => ({ ...where, field: m.field, id: m.id })), failed: [] };
		} catch (err) {
			const error = errorText(err);
			return { invalidated: [], failed: planned.map(m => ({ ...where, field: m.field, id: m.id, error })) };
		}
	}

	/** Writes one change record (a work log entry) on a ticket. */
	async recordChange(ticket: Pick<IWorkspaceTicket, 'ticketMdUri'>, actorInput: TicketChangeActorInput, field: string, label: string, oldValue: string, newValue: string): Promise<void> {
		const actor: ITicketChangeActor = toTicketChangeActor(actorInput);
		const now = new Date();
		await recordTicketChangeEntry(this.fileService, ticketConfigDirOf(ticket.ticketMdUri), [{
			field, label, source: 'ticket.md', actor: actor.kind, ...(actor.name ? { actorName: actor.name } : {}), at: now.toISOString(), kind: 'inline',
			old: oldValue, new: newValue
		}], actor, now);
	}

	/**
	 * ANYAG-0369: why a reference names no single ticket: 'missing', or the Ticket Paths of the folders sharing the ID
	 * (a bare ID used by more than one folder must be given as a Ticket Path).
	 */
	describeUnresolved(tickets: readonly IWorkspaceTicket[], ref: string, role: 'source' | 'target'): string {
		const same = tickets.filter(t => sameTicketId(t.id, ref.trim().split(/[/\\]/).filter(Boolean).pop() || ref));
		if (/[/\\]/.test(ref) || same.length < 2) {
			return `${role} ticket not found in this workspace`;
		}
		return `${role} ticket ID is used by ${same.length} folders (${same.map(t => `'${t.ticketPath}'`).join(', ')}): pass the Ticket Path instead of the ID`;
	}

	/** The ticket a reference names: its ID (case-insensitive) or its Ticket Path; undefined when none or ambiguous. */
	findTicket(tickets: readonly IWorkspaceTicket[], ref: string): IWorkspaceTicket | undefined {
		const r = (ref || '').trim();
		if (!r) {
			return undefined;
		}
		if (/[/\\]/.test(r)) {
			const p = normalizeTicketPath(r);
			const byPath = tickets.find(t => t.ticketPath === p);
			if (byPath) {
				return byPath;
			}
		}
		const byId = tickets.filter(t => sameTicketId(t.id, r));
		return byId.length === 1 ? byId[0] : undefined;
	}

	/**
	 * CI-118: Link To / Linked By (`link`) or Depends On (`depends_on`, one side) of the `sources` (tickets of
	 * `workspaceRoot`). Everything is validated first (sources exist; for add / set the targets exist, are not Removed,
	 * are not a workspace root and are not the source itself); on a problem nothing is written and a
	 * {@link TicketRelationValidationError} lists the bad references. A link change writes both sides: added targets get
	 * the source in their Linked By, dropped targets (remove, or left out by set) lose it. Each ticket is written once,
	 * recorded as `actor`. UI-102: a target may be a ticket of another managed workspace (see {@link resolveRelationRef});
	 * its Linked By is written in its own workspace folder. CI-131: Depends On changes no status. CI-132: `options.runAfterDependencies` sets the sources' Run After Dependencies switch.
	 */
	async manageLinks(workspaceRoot: URI, sourceRefs: readonly string[], targetRefs: readonly string[], action: TicketLinkAction, linkType: 'link' | 'depends_on', actor: TicketChangeActorInput, options?: IManageLinksOptions): Promise<IManageTicketLinksResult> {
		// UI-105b: first from the ticket index (only the tickets named are read); when it cannot answer, from a full scan
		const indexed = ['add_links', 'remove_links', 'set_links'].includes(action) ? await this._indexedTickets(workspaceRoot, sourceRefs, targetRefs) : undefined;
		if (indexed) {
			try {
				return await this._manageLinks(workspaceRoot, sourceRefs, targetRefs, action, linkType, actor, options, indexed);
			} catch (err) {
				if (!(err instanceof IndexMiss)) {
					throw err;
				}
			}
		}
		return this._manageLinks(workspaceRoot, sourceRefs, targetRefs, action, linkType, actor, options);
	}

	/**
	 * {@link manageLinks} on a full scan, or (UI-105b) on the tickets `indexed` found through the ticket index: then every
	 * reference must name exactly one ticket the index covers, else {@link IndexMiss} is thrown before anything is
	 * written (a failure or a reference outside the index is decided on the full scan).
	 */
	private async _manageLinks(workspaceRoot: URI, sourceRefs: readonly string[], targetRefs: readonly string[], action: TicketLinkAction, linkType: 'link' | 'depends_on', actor: TicketChangeActorInput, options?: IManageLinksOptions, indexed?: IIndexedTickets): Promise<IManageTicketLinksResult> {
		if (!['add_links', 'remove_links', 'set_links'].includes(action)) {
			throw new TicketRelationValidationError(`Unknown action '${action}': use add_links, remove_links or set_links.`, []);
		}
		const all = indexed?.local ?? await this.scanWorkspaceTickets(workspaceRoot);
		const others = indexed?.others ?? this._othersOf(workspaceRoot);
		const resolveRef = async (ref: string, role: 'source' | 'target' = 'target'): Promise<RelationRefResolution> => {
			if (indexed && !indexed.covers(ref)) {
				throw new IndexMiss();
			}
			const r = await this.resolveRelationRef(all, others, ref, role);
			if (indexed && !r.ticket) {
				throw new IndexMiss();
			}
			return r;
		};
		const problems: { ref: string; problem: string }[] = [];
		const sources: IWorkspaceTicket[] = [];
		for (const ref of sourceRefs.filter(r => typeof r === 'string' && r.trim())) {
			const t = this.findTicket(all, ref);
			if (!t && indexed) {
				throw new IndexMiss();
			}
			if (!t) {
				problems.push({ ref, problem: this.describeUnresolved(all, ref, 'source') });
			} else if (action !== 'remove_links' && t.removed) {
				problems.push({ ref, problem: `source ticket is ${t.status}` });
			} else if (!sources.includes(t)) {
				sources.push(t);
			}
		}
		if (sources.length === 0 && problems.length === 0) {
			problems.push({ ref: '(none)', problem: 'no source ticket given' });
		}
		const cleanTargets = targetRefs.filter(r => typeof r === 'string' && r.trim());
		if (cleanTargets.length === 0 && action !== 'set_links') {
			problems.push({ ref: '(none)', problem: 'no target ticket given' });
		}
		// a target to unlink may be gone already (that is how dangling links get cleaned); to link it must be live
		const targetIds: string[] = [];
		const targets: IWorkspaceTicket[] = [];
		for (const ref of cleanTargets) {
			const resolved = await resolveRef(ref, 'target');
			const t = resolved.ticket;
			if (action === 'remove_links') {
				const id = t ? t.id : ref.trim().split(/[/\\]/).filter(Boolean).pop() || ref.trim();
				if (!targetIds.some(x => sameTicketId(x, id))) {
					targetIds.push(id);
				}
				continue;
			}
			if (!t) {
				problems.push({ ref, problem: resolved.problem ?? 'target ticket not found' });
			} else if (t.removed) {
				problems.push({ ref, problem: `target ticket is ${t.status}` });
			} else if (t.isWorkspaceRoot) {
				problems.push({ ref, problem: 'target is the workspace root' });
			} else if (sources.includes(t)) {
				problems.push({ ref, problem: 'a ticket cannot link to itself' });
			} else if (!targets.includes(t)) {
				targets.push(t);
				targetIds.push(t.id);
			}
		}
		if (problems.length > 0) {
			throw new TicketRelationValidationError(`Nothing was changed. ${problems.map(p => `${p.ref}: ${p.problem}`).join('; ')}.`, problems);
		}
		// CI-135: no loop of tickets waiting for each other, no two tickets linking to each other (new entries only)
		if (action !== 'remove_links' && targets.length > 0) {
			const loops = linkType === 'depends_on'
				? await this._dependsOnLoops(sources, targets, action, indexed ? this._indexLookup(await this._lookupRoots(workspaceRoot)) : this._listLookup(await this._lookupRoots(workspaceRoot), async r => isEqual(r, workspaceRoot) ? all : (await others()).filter(t => isEqual(t.workspaceRoot, r))))
				: sources.flatMap(s => targets
					.filter(t => !readRelationIds(s.content, 'Link To').some(x => sameTicketId(x, t.id)) && readRelationIds(t.content, 'Link To').some(x => sameTicketId(x, s.id)))
					.map(t => ({ ref: t.id, problem: mutualLinkProblem(s.id, t.id, readRelationIds(s.content, 'Linked By').some(x => sameTicketId(x, t.id))) })));
			if (loops.length > 0) {
				throw new TicketRelationValidationError(`${loops.map(p => p.problem).join('; ')}${NOTHING_CHANGED_SUFFIX}`, loops);
			}
		}
		if (options?.validateOnly) {
			return {
				success: true, action, link_type: linkType, sources: sources.map(s => s.id), source_paths: sources.map(s => s.ticketPath), targets: targetIds, changes: [], unchanged: [], failed: [], invalid_links: []
			};
		}
		// the ticket a stored ID names, seen from this workspace (UI-102: also another workspace's)
		const ticketOfId = async (id: string) => (await resolveRef(id)).ticket;

		// plan every ticket's new text (each ticket written once)
		const plans = new Map<IWorkspaceTicket, { text: string; changes: ITicketLinkChange[] }>();
		const planFor = async (t: IWorkspaceTicket) => {
			let p = plans.get(t);
			if (!p) {
				p = { text: await readTicketFileResolved(this.fileService, t.ticketMdUri), changes: [] };
				plans.set(t, p);
			}
			return p;
		};
		const edit = async (t: IWorkspaceTicket, field: TicketRelationField, e: { add?: string[]; remove?: string[]; set?: string[] }) => {
			const p = await planFor(t);
			const r = editRelationIds(p.text, field, e);
			p.text = r.text;
			if (r.changed) {
				let c = p.changes.find(x => x.field === field);
				if (!c) {
					c = { ticket_id: t.id, ticket_path: t.ticketPath, ...this._foreign(t, workspaceRoot), field, before: r.before, after: r.after, invalid_before: r.invalidBefore };
					p.changes.push(c);
				}
				c.after = r.after;
				c.invalid_after = r.invalidAfter;
				if (c.invalid_before?.length === 0 && r.invalidAfter.length === 0) {
					delete c.invalid_before;
					delete c.invalid_after;
				}
			}
			return r;
		};

		const runAfterChanged: string[] = [];
		if (linkType === 'depends_on') {
			for (const s of sources) {
				const ids = targetIds.map(i => i.toUpperCase()).filter(i => !sameTicketId(i, s.id));
				await edit(s, 'Depends On', action === 'add_links' ? { add: ids } : action === 'remove_links' ? { remove: ids } : { set: ids });
				if (options?.runAfterDependencies !== undefined) {
					// CI-132: the source's "Run this ticket after the tickets above finish" switch, in the same write
					const p = await planFor(s);
					const next = setRunAfterDependenciesLine(p.text, options.runAfterDependencies);
					if (next !== p.text) {
						p.text = next;
						runAfterChanged.push(s.id);
					}
				}
			}
		} else {
			for (const s of sources) {
				const r = await edit(s, 'Link To', action === 'add_links' ? { add: targetIds } : action === 'remove_links' ? { remove: targetIds } : { set: targetIds });
				const added = r.after.filter(a => !r.before.some(b => sameTicketId(a, b)));
				const dropped = r.before.filter(b => !r.after.some(a => sameTicketId(a, b)));
				// both sides: also repair a target that misses the back link of an existing link
				for (const id of action === 'remove_links' ? [] : r.after) {
					const t = targets.find(x => sameTicketId(x.id, id)) ?? await ticketOfId(id);
					if (t && (added.includes(id) || !readRelationIds(t.content, 'Linked By').some(x => sameTicketId(x, s.id)))) {
						await edit(t, 'Linked By', { add: [s.id] });
					}
				}
				for (const id of action === 'remove_links' ? [...new Set([...dropped, ...targetIds])] : dropped) {
					const t = await ticketOfId(id);
					if (t && !t.isWorkspaceRoot) {
						await edit(t, 'Linked By', { remove: [s.id] });
					}
				}
			}
		}

		const result: IManageTicketLinksResult = {
			success: true, action, link_type: linkType, sources: sources.map(s => s.id), source_paths: sources.map(s => s.ticketPath), targets: targetIds, changes: [], unchanged: [], failed: [], invalid_links: [],
			...(linkType === 'depends_on' && options?.runAfterDependencies !== undefined ? { run_after_dependencies: options.runAfterDependencies, run_after_dependencies_changed: runAfterChanged } : {})
		};
		const touchedRoots: URI[] = [workspaceRoot];
		// UI-105b: the tickets are written at the same time (one file each); the result keeps the plan order
		const outcomes = await Promise.all([...plans].map(async ([t, p]) => {
			const original = await readTicketFileResolved(this.fileService, t.ticketMdUri).catch(() => undefined);
			if (p.changes.length === 0 && p.text === original) {
				return { t, p, outcome: 'unchanged' as const };
			}
			try {
				await writeTicketFile(this.fileService, t.ticketMdUri, p.text, actor, { relations: true });
				return { t, p, outcome: 'written' as const };
			} catch (err) {
				return { t, p, outcome: 'failed' as const, error: errorText(err) };
			}
		}));
		for (const { t, p, outcome, error } of outcomes) {
			if (outcome === 'unchanged') {
				if (sources.includes(t)) {
					result.unchanged.push(t.id);
				}
			} else if (outcome === 'written') {
				result.changes.push(...p.changes);
				if (!touchedRoots.some(r => isEqual(r, t.workspaceRoot))) {
					touchedRoots.push(t.workspaceRoot);
				}
			} else {
				result.failed.push({ ticket_id: t.id, ticket_path: t.ticketPath, ...this._foreign(t, workspaceRoot), error: error ?? '' });
			}
		}
		// CI-130: the invalid entries left in the edited lists, shown apart from the links
		const fields: TicketRelationField[] = linkType === 'depends_on' ? ['Depends On'] : ['Link To', 'Linked By'];
		for (const [t, p] of plans) {
			for (const field of fields) {
				const ids = readInvalidRelationIds(p.text, field);
				if (ids.length > 0) {
					result.invalid_links.push({ ticket_id: t.id, ticket_path: t.ticketPath, ...this._foreign(t, workspaceRoot), field, ids });
				}
			}
		}
		if (linkType === 'depends_on') {
			invalidateTicketDependencyIndex(this.fileService);
		}
		for (const root of touchedRoots) {
			this.workspacesExplorerService.refreshCaches(root);
		}
		result.success = result.failed.length === 0;
		return result;
	}

	/**
	 * UI-98: a person's edit of one ticket's Link To list (the ticket page editor). The difference to the current list
	 * goes through {@link manageLinks}, so validation, both sides (the targets' Linked By) and the records are those of
	 * the AI tool. Additions are validated and written first: on a problem nothing is written and a
	 * {@link TicketRelationValidationError} is thrown. Entries that stay are kept as they are, an invalid one with its
	 * marker (CI-130). UI-98b: Linked By is not edited by hand (it says which other tickets link here; it follows their
	 * Link To).
	 */
	async editTicketLinkTo(workspaceRoot: URI, ticketFolder: URI, nextValue: string, actor: TicketChangeActorInput): Promise<IEditTicketRelationListResult> {
		const own = await this._pageTicket(workspaceRoot, ticketFolder);
		const before = readRelationEntries(await readTicketFileResolved(this.fileService, own.ticketMdUri), 'Link To');
		const next = parseTicketRelationEntries(nextValue);
		const added = next.filter(n => !n.invalid && !before.some(b => !b.invalid && sameTicketId(b.id, ticketIdOfRef(n.id)))).map(n => n.id);
		const removed = before.filter(b => !next.some(n => sameTicketId(ticketIdOfRef(n.id), b.id))).map(b => b.id);
		// CI-135: the ticket's own ID (or its Ticket Path) is said plainly, not dropped
		if (added.some(ref => /[/\\]/.test(ref) ? normalizeTicketPath(ref) === own.ticketPath : sameTicketId(ref, own.id))) {
			throw new TicketRelationValidationError(SELF_LINK_TO_MESSAGE, [{ ref: own.id, problem: SELF_LINK_TO_MESSAGE }]);
		}
		const result: IEditTicketRelationListResult = { added: [], removed: [], failed: [] };
		if (added.length > 0) {
			result.failed.push(...(await this.manageLinks(workspaceRoot, [own.ticketPath], added, 'add_links', 'link', actor)).failed);
			result.added.push(...added.map(ticketIdOfRef));
		}
		if (removed.length > 0) {
			result.failed.push(...(await this.manageLinks(workspaceRoot, [own.ticketPath], removed, 'remove_links', 'link', actor)).failed);
			result.removed.push(...removed);
		}
		return result;
	}

	/** UI-98 / CI-135: the ticket of a ticket page (only its own ticket.md is read; a folder the scan would not reach is checked on a full scan). */
	private async _pageTicket(workspaceRoot: URI, ticketFolder: URI): Promise<IWorkspaceTicket> {
		// UI-105b: only this ticket is read
		let own: IScannedTicket | undefined;
		const rel = isEqualOrParent(ticketFolder, workspaceRoot) ? (computeTicketPath(workspaceRoot.path, ticketFolder.path) ?? '') : undefined;
		const reachable = rel !== undefined && rel !== ROOT_TICKET_PATH && rel.split('/').length <= MAX_SCAN_DEPTH && !rel.split('/').some(seg => SKIPPED_FOLDER_RE.test(seg));
		if (reachable) {
			own = await this._ticketFolderReader(workspaceRoot, ioLimiter(SCAN_CONCURRENCY))(ticketFolder);
		}
		if (!own || !reachable) {
			own = (await this.scanWorkspaceTickets(workspaceRoot)).find(t => isEqual(t.folderUri, ticketFolder));
		}
		if (!own) {
			throw new TicketRelationValidationError('Nothing was changed. This ticket is not part of the workspace.', []);
		}
		return { ...own, workspaceId: (own as Partial<IWorkspaceTicket>).workspaceId ?? '' };
	}

	/**
	 * CI-135 (UI-107): a person's edit of one ticket's Depends On list (the ticket page editor). The entries added are
	 * checked with the rules of the AI tool ({@link manageLinks}, nothing written there): they must exist, not be
	 * Removed or a workspace root, and must not make tickets wait for each other; the ticket's own ID is refused in
	 * plain words. On a problem nothing is written and a {@link TicketRelationValidationError} is thrown. The list is
	 * then written as typed (order kept; invalid entries keep their marker), recorded as `actor`.
	 */
	async editTicketDependsOn(workspaceRoot: URI, ticketFolder: URI, nextValue: string, actor: TicketChangeActorInput): Promise<{ added: string[]; removed: string[] }> {
		const own = await this._pageTicket(workspaceRoot, ticketFolder);
		const next = parseDependsOnEntries(nextValue);
		if (next.some(e => !e.invalid && sameTicketId(e.id, own.id))) {
			throw new TicketRelationValidationError(SELF_DEPENDS_ON_MESSAGE, [{ ref: own.id, problem: SELF_DEPENDS_ON_MESSAGE }]);
		}
		const content = await readTicketFileResolved(this.fileService, own.ticketMdUri);
		const before = readRelationIds(content, 'Depends On');
		const added = next.filter(e => !e.invalid && !before.some(b => sameTicketId(b, e.id))).map(e => e.id);
		const removed = before.filter(b => !next.some(e => !e.invalid && sameTicketId(e.id, b)));
		if (added.length > 0) {
			await this.manageLinks(workspaceRoot, [own.ticketPath], added, 'add_links', 'depends_on', actor, { validateOnly: true });
		}
		const updated = setDependsOnLine(content, next.map(formatRelationEntry));
		if (updated !== content) {
			await writeTicketFile(this.fileService, own.ticketMdUri, updated, actor);
			invalidateTicketDependencyIndex(this.fileService);
		}
		return { added, removed };
	}

	/**
	 * CI-118: moves the ticket folder `folderUri` (with its child tickets) into `targetParent` (a ticket folder of the
	 * same workspace or the workspace root). The ticket ID stays; the Ticket Path of the moved ticket and of every
	 * descendant is rewritten, and a move record (from -> to) is written on the moved ticket. Refused (nothing moves):
	 * the workspace root, a target inside the ticket itself, another workspace, a missing target, a name collision.
	 */
	async moveTicket(folderUri: URI, targetParent: URI, actor: TicketChangeActorInput, workspaceRoot?: URI, scanned?: readonly IWorkspaceTicket[]): Promise<ITicketMoveResult> {
		const root = workspaceRoot ?? await this.workspaceRootOf(folderUri);
		if (!root) {
			throw new Error(`No workspace contains ${folderUri.fsPath}.`);
		}
		if (isEqual(folderUri, root)) {
			throw new Error('The workspace root ticket cannot be moved.');
		}
		if (!isEqualOrParent(targetParent, root)) {
			throw new Error('The target is in another workspace: tickets can only be moved inside their own workspace.');
		}
		if (isEqualOrParent(targetParent, folderUri)) {
			throw new Error('A ticket cannot be moved into itself or into one of its own child tickets.');
		}
		// UI-136: a batch move passes the scan of its plan (the other moved folders are disjoint from this one)
		const all = scanned ?? await this.scanWorkspaceTickets(root);
		const ticket = all.find(t => isEqual(t.folderUri, folderUri));
		if (!ticket) {
			throw new Error(`No ticket.md in ${folderUri.fsPath}: not a ticket.`);
		}
		const target = all.find(t => isEqual(t.folderUri, targetParent));
		if (!target) {
			throw new Error(`The target ${targetParent.fsPath} is not a ticket of this workspace (missing or no ticket.md).`);
		}
		if (isEqual(dirname(folderUri), targetParent)) {
			throw new Error(`${ticket.id} is already directly under ${target.isWorkspaceRoot ? 'the workspace root' : target.id}.`);
		}
		const dest = URI.joinPath(targetParent, basename(folderUri));
		if (await this.fileService.exists(dest)) {
			throw new Error(`${target.isWorkspaceRoot ? 'The workspace root' : target.id} already has a folder named '${basename(folderUri)}'.`);
		}
		const subtree = all.filter(t => isEqualOrParent(t.folderUri, folderUri));
		const from = ticket.ticketPath;

		await this.fileService.move(folderUri, dest, false);
		for (const t of subtree) {
			await this.workspacesExplorerService.removeSnapshot(t.folderUri).catch(() => undefined);
		}

		const to = computeTicketPath(root.path, dest.path) ?? dest.path;
		const result: ITicketMoveResult = { success: true, ticket_id: ticket.id, from, to, new_folder: dest.fsPath, ticket_paths_updated: [], failed: [] };
		const oldPrefix = from;
		for (const t of subtree) {
			const rel = t.ticketPath === oldPrefix ? '' : t.ticketPath.slice(oldPrefix.length);
			const newFolder = URI.joinPath(dest, ...rel.split('/').filter(Boolean));
			const newPath = computeTicketPath(root.path, newFolder.path) ?? newFolder.path;
			try {
				await this.rewriteTicketPathFiles(newFolder, t.ticketPath, newPath, actor);
				result.ticket_paths_updated.push({ ticket_id: t.id, from: t.ticketPath, to: newPath });
			} catch (err) {
				result.failed.push({ ticket_id: t.id, ticket_path: newPath, error: errorText(err) });
			}
		}
		try {
			await this.recordChange({ ticketMdUri: URI.joinPath(dest, ...ticket.ticketMdUri.path.slice(folderUri.path.length).split('/').filter(Boolean)) }, actor, 'ticket_moved', 'Moved', from, to);
		} catch (err) {
			result.failed.push({ ticket_id: ticket.id, ticket_path: to, error: `move record not written: ${errorText(err)}` });
		}
		this.workspacesExplorerService.refreshCaches(root);
		result.success = result.failed.length === 0;
		return result;
	}

	/**
	 * UI-92: plans a batch move of the ticket folders `folderUris` into `targetParent` and validates every item (see
	 * `planBatchTicketMove`; also: another workspace, no ticket.md). The workspace is the one of the first item unless
	 * `workspaceRoot` is given. Read-only.
	 */
	async planMoveTickets(folderUris: readonly URI[], targetParent: URI, workspaceRoot?: URI): Promise<ITicketBatchMovePlan> {
		const root = workspaceRoot ?? (folderUris.length > 0 ? await this.workspaceRootOf(folderUris[0]) : undefined);
		if (!root) {
			throw new Error(folderUris.length > 0 ? `No workspace contains ${folderUris[0].fsPath}.` : 'No ticket selected.');
		}
		const all = await this.scanWorkspaceTickets(root);
		const items: ITicketBatchMoveItem[] = folderUris.map(uri => {
			const base = { ref: uri.fsPath, folderUri: uri, folderName: basename(uri) };
			if (!isEqualOrParent(uri, root)) {
				return { ...base, problem: 'in another workspace: tickets can only be moved inside their own workspace' };
			}
			const ticket = all.find(t => isEqual(t.folderUri, uri));
			if (!ticket) {
				return { ...base, ref: computeTicketPath(root.path, uri.path) ?? uri.fsPath, problem: 'not a ticket (no ticket.md)' };
			}
			return { ...base, ticket, ticketId: ticket.id, ticketPath: ticket.ticketPath, isWorkspaceRoot: ticket.isWorkspaceRoot };
		});
		const inWorkspace = isEqualOrParent(targetParent, root);
		const target = inWorkspace ? all.find(t => isEqual(t.folderUri, targetParent)) : undefined;
		const targetLabel = target ? (target.isWorkspaceRoot ? 'the workspace root' : target.id) : targetParent.fsPath;
		let existingNames: string[] = [];
		if (target) {
			try {
				existingNames = ((await this.fileService.resolve(targetParent)).children || []).map(c => c.name);
			} catch {
				existingNames = [];
			}
		}
		const plan = planBatchTicketMove(items, target?.ticketPath, existingNames, targetLabel);
		const problems = [...plan.problems];
		if (!inWorkspace) {
			const i = problems.findIndex(p => p.ticket === '(target)');
			const p = { ticket: '(target)', ticket_path: targetParent.fsPath, problem: 'the target is in another workspace: tickets can only be moved inside their own workspace' };
			if (i === -1) {
				problems.push(p);
			} else {
				problems[i] = p;
			}
		}
		return { workspaceRoot: root, targetParent, target, targetLabel, moves: plan.moves, carried: plan.carried, problems, tickets: all };
	}

	/**
	 * UI-92: moves several tickets into `targetParent`, each with the single-move rules of {@link moveTicket} (ID kept,
	 * Ticket Paths of it and its descendants rewritten, a move record). Everything is validated first; on any problem
	 * nothing moves and a {@link TicketRelationValidationError} lists each ticket and its reason. A selected ticket
	 * inside another selected ticket travels with it. When a move fails, the batch stops: the result lists what moved
	 * and what did not.
	 */
	async moveTickets(folderUris: readonly URI[], targetParent: URI, actor: TicketChangeActorInput, workspaceRoot?: URI, onProgress?: (index: number, total: number, folderUri: URI) => void): Promise<ITicketBatchMoveResult> {
		const plan = await this.planMoveTickets(folderUris, targetParent, workspaceRoot);
		if (plan.problems.length > 0) {
			throw new TicketRelationValidationError(`Nothing was moved.\n${formatBatchMoveProblems(plan.problems)}`, plan.problems.map(p => ({ ref: p.ticket, problem: p.problem })));
		}
		const result: ITicketBatchMoveResult = {
			success: true,
			target: plan.target?.ticketPath ?? targetParent.fsPath,
			target_label: plan.targetLabel,
			moved: [],
			carried: plan.carried.map(c => ({ ticket_id: c.item.ticketId || c.item.ref, with: c.under.ticketId || c.under.ref })),
			not_moved: []
		};
		for (let i = 0; i < plan.moves.length; i++) {
			const item = plan.moves[i];
			onProgress?.(i, plan.moves.length, item.folderUri);
			try {
				const res = await this.moveTicket(item.folderUri, targetParent, actor, plan.workspaceRoot, plan.tickets);
				result.moved.push(res);
				if (!res.success) {
					result.error = `${res.ticket_id} moved, but: ${res.failed.map(f => `${f.ticket_id}: ${f.error}`).join('; ')}`;
					result.not_moved.push(...plan.moves.slice(i + 1).map(m => ({ ticket_id: m.ticketId || m.ref, ticket_path: m.ticketPath ?? m.ref })));
					break;
				}
			} catch (err) {
				result.error = `${item.ticketId || item.ref}: ${errorText(err)}`;
				result.not_moved.push(...plan.moves.slice(i).map(m => ({ ticket_id: m.ticketId || m.ref, ticket_path: m.ticketPath ?? m.ref })));
				break;
			}
		}
		this.workspacesExplorerService.refreshCaches(plan.workspaceRoot);
		result.success = result.error === undefined;
		return result;
	}

	/**
	 * Writes the Ticket Path `to` into the ticket.md of `folder` (and into README.md / instruction.md / worklog.md when
	 * they carry the line) and moves their `Ego MDs Paths` links from the old path `from` to `to`.
	 */
	async rewriteTicketPathFiles(folder: URI, from: string, to: string, actor: TicketChangeActorInput): Promise<void> {
		const relink = (text: string) => from === ROOT_TICKET_PATH || from === to ? text : text.split(`](${from}/`).join(`](${to === ROOT_TICKET_PATH ? '' : to + '/'}`);
		let mdUri = URI.joinPath(folder, '.agents', 'ticket.md');
		if (!await this.fileService.exists(mdUri)) {
			mdUri = URI.joinPath(folder, 'ticket.md');
		}
		const md = await readTicketFileResolved(this.fileService, mdUri);
		const nextMd = relink(setTicketPathLine(md, to));
		if (nextMd !== md) {
			await writeTicketFile(this.fileService, mdUri, nextMd, actor);
		}
		const configDir = ticketConfigDirOf(mdUri);
		for (const name of ['README.md', 'instruction.md', 'worklog.md']) {
			const uri = URI.joinPath(configDir, name);
			const text = await readText(this.fileService, uri);
			if (text === undefined) {
				continue;
			}
			const next = relink(readTicketPath(text) !== undefined ? setTicketPathLine(text, to) : text);
			if (next === text) {
				continue;
			}
			if (name === 'worklog.md') {
				await this.fileService.writeFile(uri, VSBuffer.fromString(next));
			} else {
				await writeTicketFile(this.fileService, uri, next, actor);
			}
		}
	}

	private _snapshots(tickets: readonly IWorkspaceTicket[], external = false): ITicketRelationSnapshot[] {
		return tickets.map(t => ({
			id: t.id, ticketPath: t.ticketPath, recordedPath: readTicketPath(t.content), removed: t.removed, isWorkspaceRoot: t.isWorkspaceRoot,
			linkTo: readRelationIds(t.content, 'Link To'), linkedBy: readRelationIds(t.content, 'Linked By'), dependsOn: readRelationIds(t.content, 'Depends On'),
			...(external ? { workspace: t.workspaceRoot.toString() } : {})
		}));
	}

	/**
	 * UI-102: the tickets of the other managed workspaces when an entry of `tickets` names an ID none of them has (an
	 * entry may name a ticket of another workspace), else none (nothing more is read).
	 */
	private async _externalFor(workspaceRoot: URI, tickets: readonly IWorkspaceTicket[]): Promise<IWorkspaceTicket[]> {
		const known = new Set(tickets.map(t => t.id.toLowerCase()));
		const named = tickets.flatMap(t => TICKET_RELATION_FIELDS.flatMap(f => readRelationIds(t.content, f)));
		return named.some(id => !known.has(id.toLowerCase())) ? this.scanOtherWorkspaceTickets(workspaceRoot) : [];
	}

	/**
	 * CI-118: the read-only relation check of a workspace (see `findTicketRelationIssues`). UI-102: an entry naming a
	 * ticket of another managed workspace is no missing target; a link to it is checked on both sides.
	 */
	async checkRelations(workspaceRoot: URI): Promise<ITicketRelationReport> {
		const all = await this.scanWorkspaceTickets(workspaceRoot);
		const external = await this._externalFor(workspaceRoot, all);
		const issues = [...findTicketRelationIssues(this._snapshots(all), this._snapshots(external, true)), ...await this._waitCycleIssues(workspaceRoot, all, external)];
		return { workspace: workspaceRoot.fsPath, tickets_checked: all.length, issue_count: issues.length, fixable_count: issues.filter(i => i.fixable).length, issues };
	}

	/**
	 * CI-135: the loops of tickets waiting for each other that pass through a ticket of this workspace (`all`), one
	 * issue per loop, on the loop's first ticket of this workspace. `external`: the other workspaces' tickets read for
	 * the check (a loop across workspaces goes through an entry naming one of them).
	 */
	private async _waitCycleIssues(workspaceRoot: URI, all: readonly IWorkspaceTicket[], external: readonly IWorkspaceTicket[]): Promise<ITicketRelationIssue[]> {
		const roots = [workspaceRoot, ...new Map(external.map(t => [t.workspaceRoot.toString(), t.workspaceRoot])).values()].filter((r, i, list) => list.findIndex(x => isEqual(x, r)) === i);
		const lookup = this._listLookup(roots, async r => isEqual(r, workspaceRoot) ? all : external.filter(t => isEqual(t.workspaceRoot, r)));
		const nodes = [...all, ...external];
		const byKey = new Map(nodes.map(t => [waitKey(t), t]));
		const edges = new Map<string, IWaitEdge[]>();
		await Promise.all(nodes.map(async t => edges.set(waitKey(t), (await this._waitEdgesOf(t, lookup)).map(e => ({ to: waitKey(e.to), viaChildren: e.viaChildren })))));
		const local = new Set(all.map(waitKey));
		const issues: ITicketRelationIssue[] = [];
		for (const loop of findWaitCycles(nodes.map(waitKey), k => edges.get(k) ?? [])) {
			const open = loop.keys.slice(0, -1);
			const at = open.findIndex(k => local.has(k));
			if (at === -1) {
				continue;
			}
			const keys = [...open.slice(at), ...open.slice(0, at)];
			const via = [...loop.viaChildren.slice(at), ...loop.viaChildren.slice(0, at)];
			const ids = [...keys, keys[0]].map(k => byKey.get(k)?.id ?? k);
			const first = byKey.get(keys[0])!;
			issues.push({ ticket_id: first.id, ticket_path: first.ticketPath, field: 'Depends On', value: ids[1], problem: 'dependency_cycle', message: waitCycleIssueMessage(ids, via), fixable: false });
		}
		return issues;
	}

	/**
	 * CI-118: repairs the fixable issues of a fresh check (see `planRelationFixes`), each ticket written once as
	 * `actor`. Only called after the user confirmed.
	 */
	async fixRelationIssues(workspaceRoot: URI, actor: TicketChangeActorInput): Promise<ITicketRelationFixResult> {
		const all = await this.scanWorkspaceTickets(workspaceRoot);
		const external = await this._externalFor(workspaceRoot, all);
		const snapshots = this._snapshots(all);
		const externalSnapshots = this._snapshots(external, true);
		const issues = findTicketRelationIssues(snapshots, externalSnapshots);
		const result: ITicketRelationFixResult = { success: true, fixed: [], failed: [], not_fixed: [...issues.filter(i => !i.fixable), ...await this._waitCycleIssues(workspaceRoot, all, external)] };
		let dependsOnChanged = false;
		const touchedRoots: URI[] = [workspaceRoot];
		for (const fix of planRelationFixes(issues, snapshots, externalSnapshots)) {
			const t = fix.workspace === undefined
				? all.find(x => x.ticketPath === fix.ticket_path)
				: external.find(x => x.ticketPath === fix.ticket_path && x.workspaceRoot.toString() === fix.workspace);
			if (!t) {
				continue;
			}
			if (!touchedRoots.some(r => isEqual(r, t.workspaceRoot))) {
				touchedRoots.push(t.workspaceRoot);
			}
			try {
				const before = await readTicketFileResolved(this.fileService, t.ticketMdUri);
				let text = before;
				const changes: string[] = [];
				for (const field of TICKET_RELATION_FIELDS) {
					const r = editRelationIds(text, field, { add: fix.add[field] || [], remove: fix.remove[field] || [], keepInvalid: true });
					if (r.changed) {
						text = r.text;
						changes.push(`${field}: ${r.before.join(', ') || 'None'} -> ${r.after.join(', ') || 'None'}`);
						dependsOnChanged ||= field === 'Depends On';
					}
				}
				if (fix.ticketPath !== undefined) {
					const old = readTicketPath(text);
					text = setTicketPathLine(text, fix.ticketPath);
					changes.push(`Ticket Path: ${old ?? '(missing)'} -> ${fix.ticketPath}`);
				}
				if (text !== before) {
					await writeTicketFile(this.fileService, t.ticketMdUri, text, actor, { relations: true });
					result.fixed.push({ ticket_id: t.id, ticket_path: t.ticketPath, ...this._foreign(t, workspaceRoot), changes });
				}
			} catch (err) {
				result.failed.push({ ticket_id: t.id, ticket_path: t.ticketPath, ...this._foreign(t, workspaceRoot), error: errorText(err) });
			}
		}
		if (dependsOnChanged) {
			invalidateTicketDependencyIndex(this.fileService);
		}
		for (const root of touchedRoots) {
			this.workspacesExplorerService.refreshCaches(root);
		}
		result.success = result.failed.length === 0;
		return result;
	}

	/**
	 * Deletes the ticket in `folderUri` with all its child tickets (CI-118): first marks the references to each of them
	 * in Link To / Linked By / Depends On of every other ticket `(Invalid)` (UI-102: of every managed workspace; in
	 * another workspace only entries whose ID names no ticket of that workspace itself; CI-130: kept, not removed;
	 * in `remove` mode the deleted tickets' own entries naming surviving tickets too, as their files stay) and records
	 * the deletion on each of them (not on the parent), then marks each one Removed (`remove`) or moves the folder to the
	 * OS trash (`trash`). Nothing is swallowed: the result lists every entry marked and every entry that failed.
	 */
	async deleteTicketTree(folderUri: URI, options: ITicketDeleteOptions): Promise<ITicketDeleteResult> {
		const batch = this._deleteBatch();
		try {
			return await this._deleteTicketTreeIn(batch, folderUri, options);
		} finally {
			batch.refresh();
		}
	}

	/**
	 * UI-136: deletes (`trash`) or removes (`remove`) several tickets, each with the rules of {@link deleteTicketTree},
	 * one after the other. The workspaces are scanned ONCE for the whole batch (before, each ticket rescanned its own and
	 * every other managed workspace), and the caches are refreshed once at the end. A ticket that fails does not stop
	 * the others: its outcome carries the error. `onProgress` is called before each ticket (0-based index).
	 */
	async deleteTicketTrees(folderUris: readonly URI[], options: ITicketDeleteOptions, onProgress?: (index: number, total: number, folderUri: URI) => void): Promise<ITicketDeleteOutcome[]> {
		const batch = this._deleteBatch();
		const outcomes: ITicketDeleteOutcome[] = [];
		try {
			for (let i = 0; i < folderUris.length; i++) {
				const folderUri = folderUris[i];
				onProgress?.(i, folderUris.length, folderUri);
				try {
					outcomes.push({ folderUri, result: await this._deleteTicketTreeIn(batch, folderUri, options) });
				} catch (err) {
					outcomes.push({ folderUri, error: errorText(err) });
				}
			}
		} finally {
			batch.refresh();
		}
		return outcomes;
	}

	/** UI-136: the scans one delete batch shares (each workspace scanned once, on first use) and the roots it touched. */
	private _deleteBatch(): IDeleteBatch {
		const lists = new Map<string, Promise<IWorkspaceTicket[]>>();
		const touched = new Map<string, URI>();
		let managed: Promise<URI[]> | undefined;
		const listOf = (root: URI) => {
			let l = lists.get(root.toString());
			if (!l) {
				l = this.scanWorkspaceTickets(root);
				lists.set(root.toString(), l);
			}
			return l;
		};
		return {
			listOf,
			othersOf: async root => {
				managed ??= this._managedWorkspaceRoots().then(ms => ms.map(m => m.root));
				const roots = (await managed).filter(r => !isEqual(r, root));
				return (await Promise.all(roots.map(listOf))).flat();
			},
			drop: (root, gone) => {
				const l = lists.get(root.toString());
				if (l) {
					lists.set(root.toString(), l.then(all => all.filter(t => !gone.includes(t))));
				}
			},
			touch: root => { touched.set(root.toString(), root); },
			refresh: () => {
				for (const root of touched.values()) {
					this.workspacesExplorerService.refreshCaches(root);
				}
				touched.clear();
			}
		};
	}

	private async _deleteTicketTreeIn(batch: IDeleteBatch, folderUri: URI, options: ITicketDeleteOptions): Promise<ITicketDeleteResult> {
		const workspaceRoot = options.workspaceRoot ?? await this.workspaceRootOf(folderUri);
		if (!workspaceRoot) {
			throw new Error(`No workspace contains ${folderUri.fsPath}.`);
		}
		if (isEqual(folderUri, workspaceRoot)) {
			throw new Error('The workspace root ticket cannot be deleted here (remove or trash the workspace from its card).');
		}
		const all = await batch.listOf(workspaceRoot);
		const subtree = all.filter(t => isEqualOrParent(t.folderUri, folderUri));
		const target = subtree.find(t => isEqual(t.folderUri, folderUri));
		if (!target) {
			throw new Error(`No ticket.md in ${folderUri.fsPath}: not a ticket.`);
		}
		const children = subtree.filter(t => t !== target);
		const ids = subtree.map(t => t.id);
		const result: ITicketDeleteResult = {
			success: false, partial: false, ticket_id: target.id, ticket_path: target.ticketPath, mode: options.mode,
			cascaded_child_tickets: children.map(c => c.id), references_invalidated: [], references_failed: [], unresolved_references: [],
			records_written: [], records_failed: [], status_failed: [], moved_to_os_trash: false, errors: []
		};
		// UI-102: the tickets of the other managed workspaces (their entries may name the deleted tickets)
		const others = await batch.othersOf(workspaceRoot);
		const known = (id: string) => all.some(t => sameTicketId(t.id, id)) || others.some(t => sameTicketId(t.id, id));
		result.unresolved_references = [...new Set(subtree.flatMap(t => TICKET_RELATION_FIELDS.flatMap(f => readRelationIds(t.content, f))).filter(id => !known(id)).map(id => id.toUpperCase()))];

		// 1. CI-130: references in every other ticket of the workspace are marked Invalid (kept)
		const refs = await this.invalidateReferences(all, ids, subtree, options.actor, workspaceRoot);
		// UI-102: and in the other workspaces, where an ID names the deleted ticket only when that workspace has no ticket with it
		const touchedRoots: URI[] = [workspaceRoot];
		const otherRoots = [...new Map(others.map(t => [t.workspaceRoot.toString(), t.workspaceRoot])).values()];
		for (const root of otherRoots) {
			const theirs = others.filter(t => isEqual(t.workspaceRoot, root));
			const named = ids.filter(id => !theirs.some(t => sameTicketId(t.id, id)));
			if (named.length === 0) {
				continue;
			}
			const r = await this.invalidateReferences(theirs, named, [], options.actor, workspaceRoot);
			refs.invalidated.push(...r.invalidated);
			refs.failed.push(...r.failed);
			if (r.invalidated.length > 0) {
				touchedRoots.push(root);
			}
		}
		result.references_invalidated = refs.invalidated;
		result.references_failed = refs.failed;
		// in remove mode the files stay: their own entries naming a surviving ticket are marked Invalid too
		if (options.mode === 'remove') {
			const survivors = [...all.filter(t => !subtree.includes(t)), ...others].map(t => t.id).filter(id => !ids.some(d => sameTicketId(d, id)));
			let dependsOnChanged = false;
			for (const t of subtree) {
				const own = await this._markInvalid(t, survivors, options.actor);
				result.references_invalidated.push(...own.invalidated);
				result.references_failed.push(...own.failed);
				dependsOnChanged ||= own.invalidated.some(i => i.field === 'Depends On');
			}
			if (dependsOnChanged) {
				invalidateTicketDependencyIndex(this.fileService);
			}
		}

		// 2. a record on the ticket and on each child (before anything is trashed)
		const markedIn = [...new Set(refs.invalidated.map(c => c.workspace_id ? `${c.ticket_id} (workspace ${c.workspace_id})` : c.ticket_id))];
		for (const t of subtree) {
			const what = options.mode === 'trash' ? 'Moved to the Trash' : 'Removed from the workspace';
			const via = t === target ? '' : ` with its parent ticket ${target.id}`;
			const links = markedIn.length > 0 ? `; references marked Invalid in ${markedIn.join(', ')}` : '';
			try {
				await this.recordChange(t, options.actor, 'ticket_deleted', options.mode === 'trash' ? 'Deleted' : 'Removed', t.status || 'None', `${what}${via} (${options.source})${links}`);
				result.records_written.push(t.id);
			} catch (err) {
				result.records_failed.push({ ticket_id: t.id, ticket_path: t.ticketPath, error: errorText(err) });
			}
		}

		// 3. Removed status, or the folder to the OS trash
		if (options.mode === 'remove') {
			for (const t of subtree) {
				try {
					const removed = (await this.workspacesExplorerService.getStatusInfoForTicket(t.folderUri, t.type)).removedStatus;
					await this.workspacesExplorerService.setEntityStatus(t.folderUri, removed, options.actor);
					if (t === target) {
						result.status_set_to = removed;
					}
					await this.workspacesExplorerService.removeSnapshot(t.folderUri);
				} catch (err) {
					result.status_failed.push({ ticket_id: t.id, ticket_path: t.ticketPath, error: errorText(err) });
				}
			}
		} else {
			try {
				await this.fileService.del(folderUri, { recursive: true, useTrash: true });
				result.moved_to_os_trash = true;
				batch.drop(workspaceRoot, subtree);
				for (const t of subtree) {
					await this.workspacesExplorerService.removeSnapshot(t.folderUri).catch(() => undefined);
				}
			} catch (err) {
				result.errors.push(`Could not move ${target.id} to the Trash: ${errorText(err)}`);
			}
		}
		for (const root of touchedRoots) {
			batch.touch(root);
		}

		const failures = result.references_failed.length + result.records_failed.length + result.status_failed.length + result.errors.length;
		const finished = options.mode === 'trash' ? result.moved_to_os_trash : result.status_failed.length < subtree.length;
		result.success = failures === 0;
		result.partial = failures > 0 && (finished || result.references_invalidated.length > 0 || result.records_written.length > 0);
		return result;
	}
}
