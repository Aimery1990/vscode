/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { evaluateCompletion, ICompletionInput, ICompletionResult, ICountedTicket, ownRunFromRecord } from '../../workspacesExplorer/common/ticketCompletionRule.js';
import { canFollow, childOutcome, readFollowChildren, readIndependentFromParent } from '../../workspacesExplorer/common/ticketFollowChildren.js';
import { detectTicketFailure, parseTicketLastRunRecord, parseWorkflowRunsHead, TICKET_LAST_RUN_FILE_NAME } from '../../workspacesExplorer/common/ticketFailure.js';
import { readTicketStatus, readTopLevelMetadata } from '../../workspacesExplorer/common/workspaceLifecycle.js';
import { CanonicalStatusCategory } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { IStatusLifecycleLike } from '../../workspacesExplorer/common/ticketStatusPicker.js';
import { IRunCompletionStatusDeps, loadTicketStatusSettings } from './runCompletionStatus.js';

/**
 * The ticket index of a workspace (ticket folders by ID, parents and children) and the read-only completion check of a
 * ticket (CI-75 / UI-52, ticketCompletionRule.ts).
 *
 * CI-131: nothing here changes a status any more. A ticket's status comes only from its own run ("After a run");
 * neither Depends On nor Follow Children sets it. What is left:
 * - {@link TicketDependencyUpdater.ticketFoldersById}: the index "Run Ticket and Its Children" uses to run a dependency
 *   before the ticket that depends on it;
 * - {@link TicketDependencyUpdater.describeCompletion}: whether a ticket's own last run passed and all its counted
 *   children (Follow Children on, Independent from Parent / Removed ones left out) are finished (Done / failed / still
 *   open). Nothing calls it to change a status; it is kept for a later "run this ticket when its children finish".
 */

/** The live completion state of a ticket (CI-75): its own run and its counted children, evaluated (read only). */
export interface ITicketCompletionState {
	readonly ticketId: string;
	readonly input: ICompletionInput;
	readonly result: ICompletionResult;
	/** False for a workspace root ticket or a Removed / Archived ticket. */
	readonly canChange: boolean;
}

interface ITicketIndexEntry {
	readonly id: string;
	readonly folder: URI;
	/** The nearest ticket folder above this one (its parent ticket), if any. */
	readonly parentId?: string;
}

interface IWorkspaceIndex {
	readonly builtAt: number;
	readonly root: URI;
	readonly byId: Map<string, ITicketIndexEntry>;
	readonly byFolder: Map<string, ITicketIndexEntry>;
	readonly parentOf: Map<string, string>;
	readonly childrenOf: Map<string, string[]>;
}

/** Category of a status by its name when the ticket's lifecycle does not know it. */
function guessCategory(status: string | undefined): CanonicalStatusCategory {
	const s = (status || '').toLowerCase();
	if (/error|fail/.test(s)) { return 'Error'; }
	if (/archive/.test(s)) { return 'Archived'; }
	if (/remove|cancel|discard/.test(s)) { return 'Removed'; }
	if (/block/.test(s)) { return 'Blocked'; }
	if (/done|complete|closed|resolved|finish/.test(s)) { return 'Done'; }
	if (/progress|review|verif|doing|testing/.test(s)) { return 'In Progress'; }
	return 'Todo';
}

function categoryOf(status: string | undefined, lifecycle: IStatusLifecycleLike | undefined): CanonicalStatusCategory {
	if (lifecycle) {
		try {
			return lifecycle.getCategory(status);
		} catch {
			// fall back to the name
		}
	}
	return guessCategory(status);
}

const INDEX_TTL_MS = 15000;
const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_NODES = 5000;
const SKIPPED_FOLDERS = new Set(['node_modules', 'attachments', 'worklogs', 'fields', '__pycache__']);
const TICKET_ID_RE = /^[A-Za-z][A-Za-z0-9]*-\d+$/;

const folderKey = (uri: URI) => uri.toString().replace(/\/+$/, '').toLowerCase();

export class TicketDependencyUpdater {
	private readonly _indexes = new Map<string, IWorkspaceIndex>();

	constructor(private readonly _deps: IRunCompletionStatusDeps) { }

	/** Drops the cached ticket indexes (a ticket.md changed: a ticket may have been added or moved). */
	invalidate(): void {
		this._indexes.clear();
	}

	private async _rootOf(folder: URI): Promise<URI> {
		try {
			return await this._deps.workspacesExplorerService.findWorkspaceRootUri(folder);
		} catch {
			return URI.joinPath(folder, '..');
		}
	}

	/**
	 * CI-75: the completion state of the ticket in `ticketFolder` (read only; nothing is written), or undefined when it
	 * has no ticket.md. Never throws. CI-131: no status follows it; kept for a later "run when the children finish".
	 */
	async describeCompletion(ticketFolder: URI): Promise<ITicketCompletionState | undefined> {
		try {
			const index = await this._indexFor(ticketFolder);
			const entry = index.byFolder.get(folderKey(ticketFolder)) ?? await (async () => {
				const id = await this._ticketIdOf(ticketFolder);
				return id ? { id, folder: ticketFolder } satisfies ITicketIndexEntry : undefined;
			})();
			if (!entry) {
				return undefined;
			}
			const text = await this._readTicketMd(entry.folder);
			if (text === undefined) {
				return undefined;
			}
			const input = await this._gather(index, entry, text);
			const settings = await loadTicketStatusSettings(this._deps, entry.folder, text);
			const type = readTopLevelMetadata(text, 'Ticket Type') || readTopLevelMetadata(text, 'Type');
			const canChange = canFollow(type, categoryOf(readTicketStatus(text), settings.lifecycle));
			return { ticketId: entry.id, input, result: evaluateCompletion(input), canChange };
		} catch (err) {
			this._deps.logService.warn('[TicketDependencies] Failed to describe the completion state:', err);
			return undefined;
		}
	}

	/** The ticket folders of the workspace of `folder`, by ticket ID (from the cached index). */
	async ticketFoldersById(folder: URI): Promise<ReadonlyMap<string, URI>> {
		const index = await this._indexFor(folder);
		return new Map([...index.byId].map(([id, e]) => [id, e.folder]));
	}

	/** CI-95: a ticket's lifecycle (its template's statuses, else the system default); undefined: guessed from the name. */
	private async _lifecycleOf(folder: URI): Promise<IStatusLifecycleLike | undefined> {
		try {
			return await this._deps.workspacesExplorerService.getStatusInfoForTicket(folder);
		} catch {
			return undefined;
		}
	}

	private async _readTicketMd(folder: URI): Promise<string | undefined> {
		try {
			return (await this._deps.fileService.readFile(URI.joinPath(folder, '.agents', 'ticket.md'))).value.toString();
		} catch {
			return undefined;
		}
	}

	/**
	 * Collects what the UI-52 rule reads for one ticket: its own last run and its children (CI-62, CI-64: Independent
	 * ones left out). Read only.
	 */
	private async _gather(index: IWorkspaceIndex, entry: ITicketIndexEntry, text: string): Promise<ICompletionInput> {
		const followChildren = readFollowChildren(text);
		const children: ICountedTicket[] = [];
		if (followChildren) {
			for (const childId of index.childrenOf.get(entry.id) ?? []) {
				const child = index.byId.get(childId);
				const childText = child ? await this._readTicketMd(child.folder) : undefined;
				if (!child || childText === undefined) {
					continue;
				}
				if (readIndependentFromParent(childText)) {
					continue; // CI-64: cut off from its parent's evaluation
				}
				const status = readTicketStatus(childText);
				// CI-95: the child's category comes from the child's own template
				const category = categoryOf(status, await this._lifecycleOf(child.folder));
				let failing = false;
				if (category !== 'Removed' && category !== 'Archived') {
					const lastRun = parseTicketLastRunRecord(await this._readAgentsFile(child.folder, TICKET_LAST_RUN_FILE_NAME, 16384));
					const workflowRun = parseWorkflowRunsHead(await this._readAgentsFile(child.folder, 'workflow_runs.json', 4096));
					failing = !!detectTicketFailure({ status, removed: false, lastRun, workflowRun });
				}
				const outcome = childOutcome({ statusCategory: category, failing });
				if (outcome === 'failed') {
					children.push(failing ? { id: childId, outcome, failure: 'run' } : { id: childId, outcome, failure: 'status', status });
				} else if (outcome !== 'ignored') {
					children.push({ id: childId, outcome });
				}
			}
		}
		// UI-52: every ticket has its own run (no own-part test)
		const ownRun = ownRunFromRecord(parseTicketLastRunRecord(await this._readAgentsFile(entry.folder, TICKET_LAST_RUN_FILE_NAME, 16384)));
		return { ownRun, followChildren, children };
	}

	private async _readAgentsFile(folder: URI, name: string, length: number): Promise<string | undefined> {
		try {
			return (await this._deps.fileService.readFile(URI.joinPath(folder, '.agents', name), { length })).value.toString();
		} catch {
			return undefined;
		}
	}

	private async _ticketIdOf(folder: URI): Promise<string | undefined> {
		try {
			const text = (await this._deps.fileService.readFile(URI.joinPath(folder, '.agents', 'ticket.md'), { length: 4096 })).value.toString();
			const id = readTopLevelMetadata(text, 'Ticket ID');
			if (id) {
				return id.trim().toUpperCase();
			}
		} catch {
			// no ticket.md
		}
		const name = folder.path.split('/').filter(Boolean).pop() || '';
		return TICKET_ID_RE.test(name) ? name.toUpperCase() : undefined;
	}

	private async _indexFor(folder: URI): Promise<IWorkspaceIndex> {
		return this._indexForRoot(await this._rootOf(folder));
	}

	private async _indexForRoot(root: URI): Promise<IWorkspaceIndex> {
		const key = folderKey(root);
		const cached = this._indexes.get(key);
		if (cached && Date.now() - cached.builtAt < INDEX_TTL_MS) {
			return cached;
		}
		const index = await this._scan(root);
		this._indexes.set(key, index);
		return index;
	}

	/** Every ticket folder under the workspace root (ID, parent) and the parent / children index. */
	private async _scan(root: URI): Promise<IWorkspaceIndex> {
		const fileService: IFileService = this._deps.fileService;
		const byId = new Map<string, ITicketIndexEntry>();
		const byFolder = new Map<string, ITicketIndexEntry>();
		let nodes = 0;
		const parentOf = new Map<string, string>();
		const walk = async (dir: URI, depth: number, parentId: string | undefined): Promise<void> => {
			if (depth > MAX_SCAN_DEPTH || nodes >= MAX_SCAN_NODES) {
				return;
			}
			let selfId: string | undefined;
			nodes++;
			let children;
			try {
				children = (await fileService.resolve(dir)).children ?? [];
			} catch {
				return;
			}
			if (depth > 0 && children.some(c => c.isDirectory && c.name === '.agents')) {
				try {
					const text = (await fileService.readFile(URI.joinPath(dir, '.agents', 'ticket.md'))).value.toString();
					const name = dir.path.split('/').filter(Boolean).pop() || '';
					const id = (readTopLevelMetadata(text, 'Ticket ID') || (TICKET_ID_RE.test(name) ? name : '')).trim().toUpperCase();
					if (id) {
						const entry: ITicketIndexEntry = { id, folder: dir, parentId };
						byId.set(id, entry);
						byFolder.set(folderKey(dir), entry);
						selfId = id;
						if (parentId && parentId !== id) {
							parentOf.set(id, parentId);
						}
					}
				} catch {
					// a folder without ticket.md
				}
			}
			await Promise.all(children.filter(c => c.isDirectory && !c.name.startsWith('.') && !SKIPPED_FOLDERS.has(c.name.toLowerCase())).map(c => walk(c.resource, depth + 1, selfId ?? parentId)));
		};
		await walk(root, 0, undefined);
		const childrenOf = new Map<string, string[]>();
		for (const [child, parent] of parentOf) {
			const l = childrenOf.get(parent) ?? [];
			l.push(child);
			childrenOf.set(parent, l);
		}
		for (const l of childrenOf.values()) {
			l.sort();
		}
		return { builtAt: Date.now(), root, byId, byFolder, parentOf, childrenOf };
	}
}

const updaters = new WeakMap<IFileService, TicketDependencyUpdater>();

/** The updater of these services (one per file service, so the run code and the file watcher share it). */
export function getTicketDependencyUpdater(deps: IRunCompletionStatusDeps): TicketDependencyUpdater {
	let updater = updaters.get(deps.fileService);
	if (!updater) {
		updater = new TicketDependencyUpdater(deps);
		updaters.set(deps.fileService, updater);
	}
	return updater;
}

/** Drops the cached ticket index of these services, if an updater exists (after a ticket.md edit). */
export function invalidateTicketDependencyIndex(fileService: IFileService): void {
	updaters.get(fileService)?.invalidate();
}
