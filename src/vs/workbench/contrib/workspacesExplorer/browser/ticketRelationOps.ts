/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { basename, dirname, isEqual, isEqualOrParent } from '../../../../base/common/resources.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { computeTicketPath, editRelationIds, formatBatchMoveProblems, IBatchMoveItem, IBatchMoveProblem, planBatchTicketMove, findTicketRelationIssues, ITicketRelationIssue, ITicketRelationSnapshot, markIdsInvalidInRelations, normalizeTicketPath, planRelationFixes, readInvalidRelationIds, readRelationIds, readTicketPath, ROOT_TICKET_PATH, setTicketPathLine, sameTicketId, ticketIdOfRef, parseTicketRelationEntries, readRelationEntries, TICKET_RELATION_FIELDS, TicketRelationField } from '../common/ticketRelations.js';
import { setFollowDependenciesLine } from '../common/ticketDependencies.js';
import { IWorkspacesExplorerService } from '../common/workspacesExplorer.js';
import { ITicketChangeActor, TicketChangeActorInput, toTicketChangeActor } from '../common/ticketChangeLog.js';
import { readTicketStatus } from '../common/workspaceLifecycle.js';
import { recordTicketChangeEntry, writeTicketFile } from './ticketChangeRecorder.js';
import { readTicketFileResolved, ticketConfigDirOf } from './ticketFieldFiles.js';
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
 * The workspace root folder of a ticket folder: the nearest folder (the folder itself or an ancestor) whose ticket.md
 * says `Ticket Type: workspace` (or that has a legacy `.agents/workspace.md`); else the highest ancestor with a
 * ticket.md; undefined when no folder on the way has one.
 */
export async function findTicketWorkspaceRoot(fileService: IFileService, folderUri: URI): Promise<URI | undefined> {
	let curr: URI | undefined = folderUri;
	let highest: URI | undefined;
	for (let i = 0; curr && i < 64; i++) {
		const content = await readText(fileService, URI.joinPath(curr, '.agents', 'ticket.md')) ?? await readText(fileService, URI.joinPath(curr, 'ticket.md'));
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
	readonly isWorkspaceRoot: boolean;
	/** The raw ticket.md text at scan time. */
	readonly content: string;
}

/** CI-130: one relation entry marked `(Invalid)` by a delete: on ticket `ticket_id`, field `field`, the entry naming `id`. */
export interface ITicketReferenceInvalidation {
	ticket_id: string;
	ticket_path: string;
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
	/** IDs listed in the deleted tickets' own Link To / Linked By / Depends On that are no ticket of the workspace. */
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
	invalid_links: { ticket_id: string; ticket_path: string; field: TicketRelationField; ids: string[] }[];
}

/** A ticket reference (ID or Ticket Path, e.g. `ANYAG-0001/ANYAG-0003`) that does not name exactly one ticket. */
export class TicketRelationValidationError extends Error {
	constructor(message: string, readonly problems: readonly { ref: string; problem: string }[]) {
		super(message);
		this.name = 'TicketRelationValidationError';
	}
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
	fixed: { ticket_id: string; ticket_path: string; changes: string[] }[];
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

	/** Every ticket of the workspace (the root ticket included), in folder order, depth-capped. */
	async scanWorkspaceTickets(workspaceRoot: URI): Promise<IWorkspaceTicket[]> {
		const out: IWorkspaceTicket[] = [];
		const removedByType = new Map<string, (status: string) => boolean>();
		const isRemoved = async (folder: URI, type: string, status: string): Promise<boolean> => {
			let fn = removedByType.get(type.toLowerCase());
			if (!fn) {
				try {
					const info = await this.workspacesExplorerService.getStatusInfoForTicket(folder, type);
					fn = s => info.getCategory(s) === 'Removed';
				} catch {
					fn = s => /^removed$/i.test(s.trim());
				}
				removedByType.set(type.toLowerCase(), fn);
			}
			return !!status && fn(status);
		};
		const visit = async (folder: URI, depth: number): Promise<void> => {
			let mdUri = URI.joinPath(folder, '.agents', 'ticket.md');
			let content = await readText(this.fileService, mdUri);
			if (content === undefined) {
				mdUri = URI.joinPath(folder, 'ticket.md');
				content = await readText(this.fileService, mdUri);
			}
			if (content !== undefined) {
				const id = (content.match(/^-\s*\*\*Ticket ID\*\*:\s*(.+)$/m)?.[1] || '').trim();
				const type = (content.match(/^-\s*\*\*(?:Ticket Type|Entity Type)\*\*:\s*(.+)$/m)?.[1] || 'task').trim();
				const status = readTicketStatus(content) || '';
				const isRoot = isEqual(folder, workspaceRoot);
				out.push({
					id: id && id !== 'None' ? id : (folder.path.split('/').filter(Boolean).pop() || ''),
					title: (content.match(/^#\s+(.+)$/m)?.[1] || '').trim(),
					folderUri: folder,
					ticketMdUri: mdUri,
					ticketPath: computeTicketPath(workspaceRoot.path, folder.path) ?? folder.path,
					type,
					status,
					removed: !isRoot && await isRemoved(folder, type, status),
					isWorkspaceRoot: isRoot,
					content
				});
			}
			if (depth >= MAX_SCAN_DEPTH) {
				return;
			}
			let children: { name: string; resource: URI; isDirectory: boolean; isSymbolicLink?: boolean }[] = [];
			try {
				children = (await this.fileService.resolve(folder)).children || [];
			} catch {
				return;
			}
			for (const child of children) {
				if (child.isDirectory && !child.isSymbolicLink && !SKIPPED_FOLDER_RE.test(child.name)) {
					await visit(child.resource, depth + 1);
				}
			}
		};
		await visit(workspaceRoot, 0);
		return out;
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

	/**
	 * CI-130: marks the entries naming one of `ids` in Link To / Linked By / Depends On of every ticket of `tickets` that
	 * is not in `skip` as `(Invalid)` (the entries stay, so a person still sees what was linked). Each ticket.md is
	 * written once (atomically when the file system can), recorded as `actor`; entries already invalid stay as they are.
	 * Every marked entry is listed in `invalidated`, every entry of a ticket that could not be written in `failed`.
	 */
	async invalidateReferences(tickets: readonly IWorkspaceTicket[], ids: readonly string[], skip: readonly IWorkspaceTicket[], actor: TicketChangeActorInput): Promise<{ invalidated: ITicketReferenceInvalidation[]; failed: ITicketReferenceInvalidationFailure[] }> {
		const invalidated: ITicketReferenceInvalidation[] = [];
		const failed: ITicketReferenceInvalidationFailure[] = [];
		let dependsOnChanged = false;
		for (const t of tickets) {
			if (skip.some(s => isEqual(s.folderUri, t.folderUri))) {
				continue;
			}
			const r = await this._markInvalid(t, ids, actor);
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
	private async _markInvalid(t: IWorkspaceTicket, ids: readonly string[], actor: TicketChangeActorInput): Promise<{ invalidated: ITicketReferenceInvalidation[]; failed: ITicketReferenceInvalidationFailure[] }> {
		const where = { ticket_id: t.id, ticket_path: t.ticketPath };
		const planned = markIdsInvalidInRelations(t.content, ids).marked;
		if (planned.length === 0) {
			return { invalidated: [], failed: [] };
		}
		try {
			const current = await readTicketFileResolved(this.fileService, t.ticketMdUri);
			const r = markIdsInvalidInRelations(current, ids);
			if (r.marked.length > 0) {
				await writeTicketFile(this.fileService, t.ticketMdUri, r.text, actor);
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
	 * CI-118: Link To / Linked By (`link`) or Depends On (`depends_on`, one side) of the `sources`. Everything is
	 * validated first (sources exist; for add / set the targets exist, are not Removed and are not the source itself);
	 * on a problem nothing is written and a {@link TicketRelationValidationError} lists the bad references. A link
	 * change writes both sides: added targets get the source in their Linked By, dropped targets (remove, or left out
	 * by set) lose it. Each ticket is written once, recorded as `actor`.
	 */
	async manageLinks(workspaceRoot: URI, sourceRefs: readonly string[], targetRefs: readonly string[], action: TicketLinkAction, linkType: 'link' | 'depends_on', actor: TicketChangeActorInput, options: { updateStatusFromDependencies?: boolean } = {}): Promise<IManageTicketLinksResult> {
		if (!['add_links', 'remove_links', 'set_links'].includes(action)) {
			throw new TicketRelationValidationError(`Unknown action '${action}': use add_links, remove_links or set_links.`, []);
		}
		const all = await this.scanWorkspaceTickets(workspaceRoot);
		const problems: { ref: string; problem: string }[] = [];
		const sources: IWorkspaceTicket[] = [];
		for (const ref of sourceRefs.filter(r => typeof r === 'string' && r.trim())) {
			const t = this.findTicket(all, ref);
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
			const t = this.findTicket(all, ref);
			if (action === 'remove_links') {
				const id = t ? t.id : ref.trim().split(/[/\\]/).filter(Boolean).pop() || ref.trim();
				if (!targetIds.some(x => sameTicketId(x, id))) {
					targetIds.push(id);
				}
				continue;
			}
			if (!t) {
				problems.push({ ref, problem: this.describeUnresolved(all, ref, 'target') });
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
					c = { ticket_id: t.id, ticket_path: t.ticketPath, field, before: r.before, after: r.after, invalid_before: r.invalidBefore };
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

		if (linkType === 'depends_on') {
			for (const s of sources) {
				const ids = targetIds.map(i => i.toUpperCase()).filter(i => !sameTicketId(i, s.id));
				await edit(s, 'Depends On', action === 'add_links' ? { add: ids } : action === 'remove_links' ? { remove: ids } : { set: ids });
				if (typeof options.updateStatusFromDependencies === 'boolean') {
					const p = await planFor(s);
					p.text = setFollowDependenciesLine(p.text, options.updateStatusFromDependencies);
				}
			}
		} else {
			for (const s of sources) {
				const r = await edit(s, 'Link To', action === 'add_links' ? { add: targetIds } : action === 'remove_links' ? { remove: targetIds } : { set: targetIds });
				const added = r.after.filter(a => !r.before.some(b => sameTicketId(a, b)));
				const dropped = r.before.filter(b => !r.after.some(a => sameTicketId(a, b)));
				// both sides: also repair a target that misses the back link of an existing link
				for (const id of action === 'remove_links' ? [] : r.after) {
					const t = this.findTicket(all, id);
					if (t && (added.includes(id) || !readRelationIds(t.content, 'Linked By').some(x => sameTicketId(x, s.id)))) {
						await edit(t, 'Linked By', { add: [s.id] });
					}
				}
				for (const id of action === 'remove_links' ? [...new Set([...dropped, ...targetIds])] : dropped) {
					const t = this.findTicket(all, id);
					if (t && !t.isWorkspaceRoot) {
						await edit(t, 'Linked By', { remove: [s.id] });
					}
				}
			}
		}

		const result: IManageTicketLinksResult = {
			success: true, action, link_type: linkType, sources: sources.map(s => s.id), source_paths: sources.map(s => s.ticketPath), targets: targetIds, changes: [], unchanged: [], failed: [], invalid_links: []
		};
		for (const [t, p] of plans) {
			const original = await readTicketFileResolved(this.fileService, t.ticketMdUri).catch(() => undefined);
			if (p.changes.length === 0 && p.text === original) {
				if (sources.includes(t)) {
					result.unchanged.push(t.id);
				}
				continue;
			}
			try {
				await writeTicketFile(this.fileService, t.ticketMdUri, p.text, actor);
				result.changes.push(...p.changes);
			} catch (err) {
				result.failed.push({ ticket_id: t.id, ticket_path: t.ticketPath, error: errorText(err) });
			}
		}
		// CI-130: the invalid entries left in the edited lists, shown apart from the links
		const fields: TicketRelationField[] = linkType === 'depends_on' ? ['Depends On'] : ['Link To', 'Linked By'];
		for (const [t, p] of plans) {
			for (const field of fields) {
				const ids = readInvalidRelationIds(p.text, field);
				if (ids.length > 0) {
					result.invalid_links.push({ ticket_id: t.id, ticket_path: t.ticketPath, field, ids });
				}
			}
		}
		if (linkType === 'depends_on') {
			invalidateTicketDependencyIndex(this.fileService);
		}
		this.workspacesExplorerService.refreshCaches(workspaceRoot);
		result.success = result.failed.length === 0;
		return result;
	}

	/**
	 * UI-98: a person's edit of one ticket's Link To or Linked By list (the ticket page editor). The difference to the
	 * current list goes through {@link manageLinks}, so validation, both sides and the records are those of the AI tool:
	 * Link To adds / removes targets of this ticket; Linked By adds / removes this ticket in the Link To of the other
	 * tickets. Additions are validated and written first: on a problem nothing is written and a
	 * {@link TicketRelationValidationError} is thrown. Removing an entry whose ticket is gone (or not one ticket) edits
	 * only this ticket's list. Entries that stay are kept as they are, an invalid one with its marker (CI-130).
	 */
	async editTicketRelationList(workspaceRoot: URI, ticketFolder: URI, field: 'Link To' | 'Linked By', nextValue: string, actor: TicketChangeActorInput): Promise<IEditTicketRelationListResult> {
		const all = await this.scanWorkspaceTickets(workspaceRoot);
		const own = all.find(t => isEqual(t.folderUri, ticketFolder));
		if (!own) {
			throw new TicketRelationValidationError('Nothing was changed. This ticket is not part of the workspace.', []);
		}
		const before = readRelationEntries(await readTicketFileResolved(this.fileService, own.ticketMdUri), field);
		const next = parseTicketRelationEntries(nextValue);
		const added = next.filter(n => !n.invalid && !before.some(b => !b.invalid && sameTicketId(b.id, ticketIdOfRef(n.id)))).map(n => n.id);
		const removed = before.filter(b => !next.some(n => sameTicketId(ticketIdOfRef(n.id), b.id))).map(b => b.id);
		const result: IEditTicketRelationListResult = { added: [], removed: [], failed: [] };
		const take = (r: IManageTicketLinksResult) => {
			result.failed.push(...r.failed);
		};
		if (added.length > 0) {
			take(field === 'Link To'
				? await this.manageLinks(workspaceRoot, [own.ticketPath], added, 'add_links', 'link', actor)
				: await this.manageLinks(workspaceRoot, added, [own.ticketPath], 'add_links', 'link', actor));
			result.added.push(...added.map(ticketIdOfRef));
		}
		if (removed.length > 0) {
			if (field === 'Link To') {
				take(await this.manageLinks(workspaceRoot, [own.ticketPath], removed, 'remove_links', 'link', actor));
			} else {
				const gone: string[] = [];
				for (const id of removed) {
					const source = this.findTicket(all, id);
					if (source) {
						take(await this.manageLinks(workspaceRoot, [source.ticketPath], [own.ticketPath], 'remove_links', 'link', actor));
					} else {
						gone.push(id);
					}
				}
				if (gone.length > 0) {
					try {
						const text = await readTicketFileResolved(this.fileService, own.ticketMdUri);
						const r = editRelationIds(text, 'Linked By', { remove: gone });
						if (r.changed) {
							await writeTicketFile(this.fileService, own.ticketMdUri, r.text, actor);
						}
					} catch (err) {
						result.failed.push({ ticket_id: own.id, ticket_path: own.ticketPath, error: errorText(err) });
					}
					this.workspacesExplorerService.refreshCaches(workspaceRoot);
				}
			}
			result.removed.push(...removed);
		}
		return result;
	}

	/**
	 * CI-118: moves the ticket folder `folderUri` (with its child tickets) into `targetParent` (a ticket folder of the
	 * same workspace or the workspace root). The ticket ID stays; the Ticket Path of the moved ticket and of every
	 * descendant is rewritten, and a move record (from -> to) is written on the moved ticket. Refused (nothing moves):
	 * the workspace root, a target inside the ticket itself, another workspace, a missing target, a name collision.
	 */
	async moveTicket(folderUri: URI, targetParent: URI, actor: TicketChangeActorInput, workspaceRoot?: URI): Promise<ITicketMoveResult> {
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
		const all = await this.scanWorkspaceTickets(root);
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
		return { workspaceRoot: root, targetParent, target, targetLabel, moves: plan.moves, carried: plan.carried, problems };
	}

	/**
	 * UI-92: moves several tickets into `targetParent`, each with the single-move rules of {@link moveTicket} (ID kept,
	 * Ticket Paths of it and its descendants rewritten, a move record). Everything is validated first; on any problem
	 * nothing moves and a {@link TicketRelationValidationError} lists each ticket and its reason. A selected ticket
	 * inside another selected ticket travels with it. When a move fails, the batch stops: the result lists what moved
	 * and what did not.
	 */
	async moveTickets(folderUris: readonly URI[], targetParent: URI, actor: TicketChangeActorInput, workspaceRoot?: URI): Promise<ITicketBatchMoveResult> {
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
			try {
				const res = await this.moveTicket(item.folderUri, targetParent, actor, plan.workspaceRoot);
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

	private _snapshots(tickets: readonly IWorkspaceTicket[]): ITicketRelationSnapshot[] {
		return tickets.map(t => ({
			id: t.id, ticketPath: t.ticketPath, recordedPath: readTicketPath(t.content), removed: t.removed, isWorkspaceRoot: t.isWorkspaceRoot,
			linkTo: readRelationIds(t.content, 'Link To'), linkedBy: readRelationIds(t.content, 'Linked By'), dependsOn: readRelationIds(t.content, 'Depends On')
		}));
	}

	/** CI-118: the read-only relation check of a workspace (see `findTicketRelationIssues`). */
	async checkRelations(workspaceRoot: URI): Promise<ITicketRelationReport> {
		const all = await this.scanWorkspaceTickets(workspaceRoot);
		const issues = findTicketRelationIssues(this._snapshots(all));
		return { workspace: workspaceRoot.fsPath, tickets_checked: all.length, issue_count: issues.length, fixable_count: issues.filter(i => i.fixable).length, issues };
	}

	/**
	 * CI-118: repairs the fixable issues of a fresh check (see `planRelationFixes`), each ticket written once as
	 * `actor`. Only called after the user confirmed.
	 */
	async fixRelationIssues(workspaceRoot: URI, actor: TicketChangeActorInput): Promise<ITicketRelationFixResult> {
		const all = await this.scanWorkspaceTickets(workspaceRoot);
		const snapshots = this._snapshots(all);
		const issues = findTicketRelationIssues(snapshots);
		const result: ITicketRelationFixResult = { success: true, fixed: [], failed: [], not_fixed: issues.filter(i => !i.fixable) };
		let dependsOnChanged = false;
		for (const fix of planRelationFixes(issues, snapshots)) {
			const t = all.find(x => x.ticketPath === fix.ticket_path);
			if (!t) {
				continue;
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
					await writeTicketFile(this.fileService, t.ticketMdUri, text, actor);
					result.fixed.push({ ticket_id: t.id, ticket_path: t.ticketPath, changes });
				}
			} catch (err) {
				result.failed.push({ ticket_id: t.id, ticket_path: t.ticketPath, error: errorText(err) });
			}
		}
		if (dependsOnChanged) {
			invalidateTicketDependencyIndex(this.fileService);
		}
		this.workspacesExplorerService.refreshCaches(workspaceRoot);
		result.success = result.failed.length === 0;
		return result;
	}

	/**
	 * Deletes the ticket in `folderUri` with all its child tickets (CI-118): first marks the references to each of them
	 * in Link To / Linked By / Depends On of every other ticket of the workspace `(Invalid)` (CI-130: kept, not removed;
	 * in `remove` mode the deleted tickets' own entries naming surviving tickets too, as their files stay) and records
	 * the deletion on each of them (not on the parent), then marks each one Removed (`remove`) or moves the folder to the
	 * OS trash (`trash`). Nothing is swallowed: the result lists every entry marked and every entry that failed.
	 */
	async deleteTicketTree(folderUri: URI, options: ITicketDeleteOptions): Promise<ITicketDeleteResult> {
		const workspaceRoot = options.workspaceRoot ?? await this.workspaceRootOf(folderUri);
		if (!workspaceRoot) {
			throw new Error(`No workspace contains ${folderUri.fsPath}.`);
		}
		if (isEqual(folderUri, workspaceRoot)) {
			throw new Error('The workspace root ticket cannot be deleted here (remove or trash the workspace from its card).');
		}
		const all = await this.scanWorkspaceTickets(workspaceRoot);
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
		const known = (id: string) => all.some(t => sameTicketId(t.id, id));
		result.unresolved_references = [...new Set(subtree.flatMap(t => TICKET_RELATION_FIELDS.flatMap(f => readRelationIds(t.content, f))).filter(id => !known(id)).map(id => id.toUpperCase()))];

		// 1. CI-130: references in every other ticket of the workspace are marked Invalid (kept)
		const refs = await this.invalidateReferences(all, ids, subtree, options.actor);
		result.references_invalidated = refs.invalidated;
		result.references_failed = refs.failed;
		// in remove mode the files stay: their own entries naming a surviving ticket are marked Invalid too
		if (options.mode === 'remove') {
			const survivors = all.filter(t => !subtree.includes(t)).map(t => t.id).filter(id => !ids.some(d => sameTicketId(d, id)));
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
		const markedIn = [...new Set(refs.invalidated.map(c => c.ticket_id))];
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
				for (const t of subtree) {
					await this.workspacesExplorerService.removeSnapshot(t.folderUri).catch(() => undefined);
				}
			} catch (err) {
				result.errors.push(`Could not move ${target.id} to the Trash: ${errorText(err)}`);
			}
		}
		this.workspacesExplorerService.refreshCaches(workspaceRoot);

		const failures = result.references_failed.length + result.records_failed.length + result.status_failed.length + result.errors.length;
		const finished = options.mode === 'trash' ? result.moved_to_os_trash : result.status_failed.length < subtree.length;
		result.success = failures === 0;
		result.partial = failures > 0 && (finished || result.references_invalidated.length > 0 || result.records_written.length > 0);
		return result;
	}
}
