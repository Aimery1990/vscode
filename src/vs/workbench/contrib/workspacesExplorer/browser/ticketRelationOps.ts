/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { dirname, isEqual, isEqualOrParent } from '../../../../base/common/resources.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { computeTicketPath, readRelationIds, removeIdsFromRelations, sameTicketId, TICKET_RELATION_FIELDS, TicketRelationField } from '../common/ticketRelations.js';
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

export interface ITicketReferenceCleanup {
	ticket_id: string;
	ticket_path: string;
	fields: TicketRelationField[];
	removed_ids: string[];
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
	references_cleaned: ITicketReferenceCleanup[];
	references_failed: ITicketReferenceFailure[];
	/** IDs listed in the deleted tickets' own Link To / Linked By / Depends On that are no ticket of the workspace. */
	unresolved_references: string[];
	records_written: string[];
	records_failed: ITicketReferenceFailure[];
	status_failed: ITicketReferenceFailure[];
	moved_to_os_trash: boolean;
	errors: string[];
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
	 * Removes the IDs `ids` from Link To / Linked By / Depends On of every ticket of `tickets` that is not in `skip`.
	 * Each change is written (and recorded in that ticket's work log) as `actor`; failures are listed, never swallowed.
	 */
	async removeReferences(tickets: readonly IWorkspaceTicket[], ids: readonly string[], skip: readonly IWorkspaceTicket[], actor: TicketChangeActorInput): Promise<{ cleaned: ITicketReferenceCleanup[]; failed: ITicketReferenceFailure[] }> {
		const cleaned: ITicketReferenceCleanup[] = [];
		const failed: ITicketReferenceFailure[] = [];
		let dependsOnChanged = false;
		for (const t of tickets) {
			if (skip.some(s => isEqual(s.folderUri, t.folderUri))) {
				continue;
			}
			const referenced = TICKET_RELATION_FIELDS.flatMap(f => readRelationIds(t.content, f)).filter(v => ids.some(id => sameTicketId(id, v)));
			if (referenced.length === 0) {
				continue;
			}
			try {
				const current = await readTicketFileResolved(this.fileService, t.ticketMdUri);
				const r = removeIdsFromRelations(current, ids);
				if (r.fields.length > 0) {
					await writeTicketFile(this.fileService, t.ticketMdUri, r.text, actor);
					dependsOnChanged ||= r.fields.includes('Depends On');
					cleaned.push({ ticket_id: t.id, ticket_path: t.ticketPath, fields: r.fields, removed_ids: [...new Set(referenced.map(v => v.toUpperCase()))] });
				}
			} catch (err) {
				failed.push({ ticket_id: t.id, ticket_path: t.ticketPath, error: errorText(err) });
			}
		}
		if (dependsOnChanged) {
			invalidateTicketDependencyIndex(this.fileService);
		}
		return { cleaned, failed };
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
	 * Deletes the ticket in `folderUri` with all its child tickets (CI-118): first removes the references to each of
	 * them from Link To / Linked By / Depends On of every other ticket of the workspace and records the deletion on
	 * each of them (not on the parent), then marks each one Removed (`remove`) or moves the folder to the OS trash
	 * (`trash`). Nothing is swallowed: the result lists what was cleaned and what failed.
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
			cascaded_child_tickets: children.map(c => c.id), references_cleaned: [], references_failed: [], unresolved_references: [],
			records_written: [], records_failed: [], status_failed: [], moved_to_os_trash: false, errors: []
		};
		const known = (id: string) => all.some(t => sameTicketId(t.id, id));
		result.unresolved_references = [...new Set(subtree.flatMap(t => TICKET_RELATION_FIELDS.flatMap(f => readRelationIds(t.content, f))).filter(id => !known(id)).map(id => id.toUpperCase()))];

		// 1. references in every other ticket of the workspace
		const refs = await this.removeReferences(all, ids, subtree, options.actor);
		result.references_cleaned = refs.cleaned;
		result.references_failed = refs.failed;

		// 2. a record on the ticket and on each child (before anything is trashed)
		const cleanedIn = refs.cleaned.map(c => c.ticket_id);
		for (const t of subtree) {
			const what = options.mode === 'trash' ? 'Moved to the Trash' : 'Removed from the workspace';
			const via = t === target ? '' : ` with its parent ticket ${target.id}`;
			const links = cleanedIn.length > 0 ? `; references removed from ${cleanedIn.join(', ')}` : '';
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
		result.partial = failures > 0 && (finished || result.references_cleaned.length > 0 || result.records_written.length > 0);
		return result;
	}
}
