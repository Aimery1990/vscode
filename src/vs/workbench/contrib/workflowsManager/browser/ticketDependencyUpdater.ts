/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { dirname } from '../../../../base/common/resources.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { writeTicketFile } from '../../workspacesExplorer/browser/ticketChangeRecorder.js';
import {
	DEPENDENCY_OUTCOME_FILE_NAME, DependencyEvaluation, evaluateDependencies, IDependencyState, IOutcomeRecord, IPropagationStep, buildDependentsIndex,
	latestOutcome, MAX_DEPENDENCY_DEPTH, parseDerivedOutcome, parseDerivedWaitingAt, propagateDependencies, readDependsOn, readFollowDependencies, serializeDerivedOutcome,
	workflowRunOutcome
} from '../../workspacesExplorer/common/ticketDependencies.js';
import { completionWorkLogSummary, evaluateCompletion, hasOwnPart, ICompletionInput, ICompletionResult, ICountedTicket, ownRunFromRecord } from '../../workspacesExplorer/common/ticketCompletionRule.js';
import {
	buildFollowersIndex, canFollow, childOutcome, evaluateFollowedTickets, explicitDependencyOutcome, followersAfterTicketChange, readFollowChildren,
	readIndependentFromParent
} from '../../workspacesExplorer/common/ticketFollowChildren.js';
import { detectTicketFailure, lastRunOutcome, parseTicketLastRunRecord, parseWorkflowRunsHead, TICKET_LAST_RUN_FILE_NAME } from '../../workspacesExplorer/common/ticketFailure.js';
import { readTicketStatus, readTopLevelMetadata, setTicketStatusLine } from '../../workspacesExplorer/common/workspaceLifecycle.js';
import { CanonicalStatusCategory, IWorkspaceStatusesInfo } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { decideStatusAfterRun } from '../common/runCompletionStatus.js';
import { IRunCompletionStatusDeps, ITicketStatusSettings, loadTicketComponentFields, loadTicketStatusSettings } from './runCompletionStatus.js';
import { isAnyAgentWriteAllowed, whenAnyAgentWriteAllowed } from '../../accountManagement/common/anyagentIdentity.js';

/**
 * Depends On (CI-59), the live side: when a ticket gets a new run outcome (its `last_run.json`, its workflow run, or a
 * derived outcome), every ticket depending on it is re-evaluated and moved to its CI-58 "on successful / unsuccessful
 * run" status, recorded through writeTicketFile as the Workflow with a summary naming the trigger.
 * Chains propagate (see `propagateDependencies`). Work is queued (one evaluation at a time); the same outcome of a
 * ticket is processed once, whether it is reported by the run code or by the file watcher.
 *
 * Follow Children (CI-62): a ticket's direct children are implicit dependencies (see ticketFollowChildren.ts). A
 * child's ticket.md whose Status changed (compared with the last version seen: only NEW changes count, the
 * baseline is taken by {@link TicketDependencyUpdater.prime} at startup without changing anything), a child added or
 * a child removed re-evaluates the parent, and up the chain. Field values are never judged (CI-72).
 *
 * CI-75: one completion rule for both (ticketCompletionRule.ts): a ticket with an own part (runnable cards) is Done
 * only when its own last run passed AND its counted children / dependencies are Done; Blocked when either side failed.
 * The ticket itself is re-evaluated when its own run ends ({@link TicketDependencyUpdater.onOutcome}), its children /
 * dependencies are re-evaluated as before when they change.
 */

/** The live completion state of a ticket (CI-75), for the ticket page and the run status decision. */
export interface ITicketCompletionState {
	readonly ticketId: string;
	readonly input: ICompletionInput;
	readonly result: ICompletionResult;
	/** False for a workspace root ticket or a Removed ticket: never changed automatically. */
	readonly canChange: boolean;
}

interface IGathered {
	readonly input: ICompletionInput;
	readonly result: ICompletionResult;
	readonly settings: ITicketStatusSettings;
	readonly canChange: boolean;
	/** The CI-59 / CI-62 evaluation (its wording is kept in the work log of tickets without an own part). */
	readonly legacy: DependencyEvaluation;
	readonly legacyDepsOnly: boolean;
	readonly legacyStates: readonly IDependencyState[];
}

interface ITicketIndexEntry {
	readonly id: string;
	readonly folder: URI;
	readonly dependsOn: readonly string[];
	/** The nearest ticket folder above this one (its parent ticket), if any. */
	readonly parentId?: string;
	/** Status signature when scanned (the change baseline). */
	readonly signature: string;
}

interface IWorkspaceIndex {
	readonly builtAt: number;
	readonly root: URI;
	readonly byId: Map<string, ITicketIndexEntry>;
	readonly byFolder: Map<string, ITicketIndexEntry>;
	/** Explicit Depends On: dependency → dependents. */
	readonly dependents: Map<string, string[]>;
	readonly parentOf: Map<string, string>;
	readonly childrenOf: Map<string, string[]>;
	/** Propagation graph: ticket → explicit dependents + parent. */
	readonly followers: Map<string, string[]>;
}

/**
 * Status / Independent from Parent of a ticket.md: what a "child change" (CI-62) compares. Toggling the CI-64 flag
 * re-evaluates the parent like a status change.
 */
function ticketSignature(text: string): string {
	return `${(readTicketStatus(text) || '').trim().toLowerCase()}\u0000${readIndependentFromParent(text) ? 'independent' : ''}`;
}

/** Category of a status by its name when the workspace lifecycle does not know it. */
function guessCategory(status: string | undefined): CanonicalStatusCategory {
	const s = (status || '').toLowerCase();
	if (/remove|cancel|archive|discard/.test(s)) { return 'Removed'; }
	if (/block|fail/.test(s)) { return 'Blocked'; }
	if (/done|complete|closed|resolved|finish/.test(s)) { return 'Done'; }
	if (/progress|review|verif|doing|testing/.test(s)) { return 'In Progress'; }
	return 'Todo';
}

function categoryOf(status: string | undefined, lifecycle: IWorkspaceStatusesInfo | undefined): CanonicalStatusCategory {
	if (lifecycle) {
		try {
			return lifecycle.getCategory(status);
		} catch {
			// fall back to the name
		}
	}
	return guessCategory(status);
}

/** One change made by the updater (for logs and tests). */
export interface IDependencyUpdate {
	readonly ticketId: string;
	readonly triggerId: string;
	readonly depth: number;
	readonly evaluation: DependencyEvaluation['result'];
	readonly status?: string;
	readonly summary: string;
	/** CI-75: the precise reasons of the rule. */
	readonly reasons?: readonly string[];
}

const INDEX_TTL_MS = 15000;
const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_NODES = 5000;
const SKIPPED_FOLDERS = new Set(['node_modules', 'attachments', 'worklogs', 'fields', '__pycache__']);
const TICKET_ID_RE = /^[A-Za-z][A-Za-z0-9]*-\d+$/;

const folderKey = (uri: URI) => uri.toString().replace(/\/+$/, '').toLowerCase();

export class TicketDependencyUpdater {
	private _queue: Promise<unknown> = Promise.resolve();
	private readonly _indexes = new Map<string, IWorkspaceIndex>();
	/** Outcomes reported by the run code before they are on disk (a workflow run's), by folder key. */
	private readonly _overrides = new Map<string, IOutcomeRecord>();
	/** Last outcome processed per folder key (`status@at`). */
	private readonly _processed = new Map<string, string>();
	/** Last seen Status signature per ticket folder key (CI-62 change baseline). */
	private readonly _signatures = new Map<string, string>();
	/** Workspace roots whose baseline was taken (a ticket.md first seen there later is new). */
	private readonly _primedRoots = new Set<string>();
	/** Every change made, newest last (capped). */
	readonly updates: IDependencyUpdate[] = [];

	constructor(private readonly _deps: IRunCompletionStatusDeps) { }

	/** Drops the cached ticket indexes (a ticket.md changed: Depends On may have changed). */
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

	/** Whether `folder` is a ticket folder seen by a scan or a change (a deleted folder that was a ticket, CI-62). */
	isKnownTicketFolder(folder: URI): boolean {
		return this._signatures.has(folderKey(folder));
	}

	/** Resolves when every queued evaluation has finished. */
	whenIdle(): Promise<void> {
		return this._queue.then(() => undefined, () => undefined);
	}

	/**
	 * `ticketFolder` got a new outcome: re-evaluates its dependents (queued). `override` is the outcome when the caller
	 * knows it before it is written (a workflow run). Never throws.
	 */
	onOutcome(ticketFolder: URI, override?: IOutcomeRecord, options?: { readonly skipSelf?: boolean }): Promise<void> {
		if (override) {
			this._overrides.set(folderKey(ticketFolder), override);
		}
		return this._enqueue(() => this._process(ticketFolder, !!options?.skipSelf));
	}

	/**
	 * CI-75: the live completion state of the ticket in `ticketFolder` (read only; nothing is written), or undefined
	 * when it has no ticket.md. Never throws.
	 */
	async describeCompletion(ticketFolder: URI): Promise<ITicketCompletionState | undefined> {
		try {
			const index = await this._indexFor(ticketFolder);
			const key = folderKey(ticketFolder);
			const entry = index.byFolder.get(key) ?? await (async () => {
				const id = await this._ticketIdOf(ticketFolder);
				return id ? { id, folder: ticketFolder, dependsOn: [], signature: '' } satisfies ITicketIndexEntry : undefined;
			})();
			if (!entry) {
				return undefined;
			}
			const text = await this._readTicketMd(entry.folder);
			if (text === undefined) {
				return undefined;
			}
			const g = await this._gather(index, entry, text);
			return { ticketId: entry.id, input: g.input, result: g.result, canChange: g.canChange };
		} catch (err) {
			this._deps.logService.warn('[TicketDependencies] Failed to describe the completion state:', err);
			return undefined;
		}
	}

	/** CI-75: the ticket folders of the workspace of `folder`, by ticket ID (from the cached index). */
	async ticketFoldersById(folder: URI): Promise<ReadonlyMap<string, URI>> {
		const index = await this._indexFor(folder);
		return new Map([...index.byId].map(([id, e]) => [id, e.folder]));
	}

	/** CI-75: whether the completion rule decides this ticket's status (it follows children / dependencies that count). */
	async completionRuleApplies(ticketFolder: URI): Promise<boolean> {
		const state = await this.describeCompletion(ticketFolder);
		return !!state && state.canChange && state.result.result !== 'none';
	}

	/**
	 * CI-62: `ticketFolder`'s ticket.md was written (`added`: created). When its Status changed since it was last seen,
	 * its parent is re-evaluated, then up the chain.
	 * A ticket first seen in a workspace whose baseline was not taken yet only records the baseline. Never throws.
	 */
	onTicketChanged(ticketFolder: URI, added = false): Promise<void> {
		return this._enqueue(() => this._processTicketChange(ticketFolder, added));
	}

	/** CI-62: a ticket folder (or its ticket.md) was deleted: the nearest ticket above it is re-evaluated. */
	onTicketRemoved(removed: URI): Promise<void> {
		return this._enqueue(() => this._processRemoval(removed));
	}

	/**
	 * Takes the Status baseline of every ticket under these workspace roots (read only, nothing changes), so
	 * only changes made from now on count (no sweep of existing tickets).
	 */
	prime(roots: readonly URI[]): Promise<void> {
		return this._enqueue(async () => {
			for (const root of roots) {
				await this._indexForRoot(root);
				this._primedRoots.add(folderKey(root));
			}
		});
	}

	private _enqueue(work: () => Promise<void>): Promise<void> {
		const run = async () => {
			try {
				// UI-40: automatic status changes wait until the signed-in account is confirmed, then re-evaluate from the files
				if (!isAnyAgentWriteAllowed()) {
					this._deps.logService.info('[TicketDependencies] Not signed in yet: follower updates wait until the signed-in account is confirmed.');
					await whenAnyAgentWriteAllowed();
				}
				await work();
			} catch (err) {
				this._deps.logService.warn('[TicketDependencies] Failed to update the followers:', err);
			}
		};
		const next = this._queue.then(run, run);
		this._queue = next;
		return next;
	}

	private async _readTicketMd(folder: URI): Promise<string | undefined> {
		try {
			return (await this._deps.fileService.readFile(URI.joinPath(folder, '.agents', 'ticket.md'))).value.toString();
		} catch {
			return undefined;
		}
	}

	private async _processTicketChange(folder: URI, added: boolean): Promise<void> {
		const text = await this._readTicketMd(folder);
		if (text === undefined) {
			return;
		}
		const key = folderKey(folder);
		const root = await this._rootOf(folder);
		const signature = ticketSignature(text);
		const previous = this._signatures.get(key);
		this._signatures.set(key, signature);
		if (previous === signature) {
			return;
		}
		if (added) {
			this.invalidate();
		}
		const index = await this._indexForRoot(root);
		if (previous === undefined && !added && !this._primedRoots.has(folderKey(index.root))) {
			return; // no baseline yet: this version is the baseline
		}
		const selfId = index.byFolder.get(key)?.id ?? await this._ticketIdOf(folder);
		if (!selfId) {
			return;
		}
		const first = followersAfterTicketChange(selfId, index.parentOf);
		if (first.length > 0) {
			await propagateDependencies(selfId, index.followers, step => this._evaluate(index, step), MAX_DEPENDENCY_DEPTH, first);
		}
	}

	private async _processRemoval(removed: URI): Promise<void> {
		let folder = removed;
		while (/\/(\.agents|ticket\.md)$/i.test(folder.path)) {
			folder = dirname(folder);
		}
		const removedName = folder.path.split('/').filter(Boolean).pop() || '';
		this._signatures.delete(folderKey(folder));
		this.invalidate();
		// the nearest folder above with a ticket.md (not the workspace root: a root ticket never follows)
		let root: URI | undefined;
		try {
			root = await this._deps.workspacesExplorerService.findWorkspaceRootUri(folder);
		} catch {
			root = undefined;
		}
		for (let i = 0; i < MAX_SCAN_DEPTH; i++) {
			const up = dirname(folder);
			if (up.path === folder.path || (root && folderKey(up) === folderKey(root))) {
				return;
			}
			folder = up;
			if (await this._readTicketMd(folder) !== undefined) {
				break;
			}
		}
		const index = await this._indexFor(folder);
		const parent = index.byFolder.get(folderKey(folder));
		if (!parent) {
			return;
		}
		const trigger = TICKET_ID_RE.test(removedName) ? removedName.toUpperCase() : `${parent.id}/${removedName}`;
		await propagateDependencies(trigger, index.followers, step => this._evaluate(index, step), MAX_DEPENDENCY_DEPTH, [parent.id]);
	}

	private async _process(folder: URI, skipSelf = false): Promise<void> {
		const outcome = await this._readOutcome(folder, true);
		const key = folderKey(folder);
		if (!outcome) {
			return;
		}
		const stamp = `${outcome.status}@${outcome.at}`;
		if (this._processed.get(key) === stamp) {
			return;
		}
		this._processed.set(key, stamp);
		const index = await this._indexFor(folder);
		const self = index.byFolder.get(key);
		const selfId = self?.id ?? await this._ticketIdOf(folder);
		// the run already wrote this ticket's status: that version is seen (the watcher's event is no new change)
		const selfText = await this._readTicketMd(folder);
		if (selfText !== undefined) {
			this._signatures.set(key, ticketSignature(selfText));
		}
		if (!selfId) {
			return;
		}
		// CI-75: the ticket's own run ended: the ticket itself is re-evaluated first (own run + children / dependencies),
		// unless a status set by the run itself wins (precedence 2, see decideTicketRunStatus)
		if (!skipSelf && index.byId.has(selfId)) {
			await this._evaluate(index, { ticketId: selfId, triggerId: selfId, depth: 0 });
		}
		if (!index.followers.has(selfId)) {
			return;
		}
		await propagateDependencies(selfId, index.followers, step => this._evaluate(index, step));
	}

	/**
	 * Collects what the CI-75 rule reads for one ticket: its own part and own last run, its counted children (CI-62,
	 * CI-64) and its explicit dependencies (CI-59). Read only.
	 */
	private async _gather(index: IWorkspaceIndex, entry: ITicketIndexEntry, text: string): Promise<IGathered> {
		const followDeps = readFollowDependencies(text);
		const followChildren = readFollowChildren(text);
		const settings = await loadTicketStatusSettings(this._deps, entry.folder, text);
		const type = readTopLevelMetadata(text, 'Ticket Type') || readTopLevelMetadata(text, 'Type');
		const canChange = canFollow(type, categoryOf(readTicketStatus(text), settings.lifecycle));
		const states: IDependencyState[] = [];
		const dependencies: ICountedTicket[] = [];
		if (followDeps) {
			for (const id of readDependsOn(text)) {
				const dep = index.byId.get(id);
				const outcome = dep ? await this._readOutcome(dep.folder) : undefined;
				states.push({ id, outcome });
				const o = explicitDependencyOutcome(outcome);
				dependencies.push(o === 'failed' ? { id, outcome: o, failure: outcome?.source === 'derived' ? 'derived' : 'run' } : { id, outcome: o });
			}
		}
		const children: ICountedTicket[] = [];
		if (followChildren) {
			for (const childId of index.childrenOf.get(entry.id) ?? []) {
				const child = index.byId.get(childId);
				const childText = child ? await this._readTicketMd(child.folder) : undefined;
				if (!child || childText === undefined) {
					continue;
				}
				if (readIndependentFromParent(childText)) {
					continue; // CI-64: cut off from its parent's evaluation (explicit Depends On is not affected)
				}
				const status = readTicketStatus(childText);
				const category = categoryOf(status, settings.lifecycle);
				let failing = false;
				if (category !== 'Removed') {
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
		const ownPart = (followDeps && dependencies.length > 0) || (followChildren && children.length > 0)
			? hasOwnPart(await loadTicketComponentFields(this._deps, entry.folder, text))
			: false;
		const ownRun = ownPart ? ownRunFromRecord(parseTicketLastRunRecord(await this._readAgentsFile(entry.folder, TICKET_LAST_RUN_FILE_NAME, 16384))) : undefined;
		const input: ICompletionInput = { ownPart, ownRun, followChildren, followDependencies: followDeps, children, dependencies };
		const result = evaluateCompletion(input);
		// Without children the CI-59 rules and wording apply unchanged
		const legacyDepsOnly = children.length === 0 && dependencies.every((d, i) => d.outcome === (states[i].outcome?.status ?? 'unfinished'));
		const legacy = legacyDepsOnly ? evaluateDependencies(states) : evaluateFollowedTickets(children, dependencies);
		return { input, result, settings, canChange, legacy, legacyDepsOnly, legacyStates: states };
	}

	/**
	 * Re-evaluates one ticket with the CI-75 rule (own run + children + dependencies); true when its status or its
	 * (derived) outcome changed, so its own followers are visited.
	 */
	private async _evaluate(index: IWorkspaceIndex, step: IPropagationStep): Promise<boolean> {
		const entry = index.byId.get(step.ticketId);
		if (!entry) {
			return false;
		}
		const ticketMdUri = URI.joinPath(entry.folder, '.agents', 'ticket.md');
		let text: string;
		try {
			text = (await this._deps.fileService.readFile(ticketMdUri)).value.toString();
		} catch {
			return false;
		}
		if (!readFollowDependencies(text) && !readFollowChildren(text)) {
			return false;
		}
		const g = await this._gather(index, entry, text);
		if (!g.canChange) {
			return false; // a workspace root ticket, or a Removed ticket: never changed automatically
		}
		const completion = g.result;
		const derivedUri = URI.joinPath(entry.folder, '.agents', DEPENDENCY_OUTCOME_FILE_NAME);
		if (completion.result === 'none') {
			return false;
		}
		if (completion.result === 'waiting') {
			if (!g.input.ownPart) {
				return false; // today's behaviour: no change, nothing recorded
			}
			// a passed own run is not Done yet: dependents must not read it as a success
			// (undefined when a Waiting record is already the newest: nothing changed for them)
			const before = await this._readOutcome(entry.folder);
			this._deps.logService.info(`[TicketDependencies] ${entry.id}: ${completion.reasons.join(' ')} → no change`);
			if (before !== undefined) {
				await this._deps.fileService.writeFile(derivedUri, VSBuffer.fromString(serializeDerivedOutcome('waiting', new Date(), step.triggerId, completion.tooltip)));
			}
			return before !== undefined;
		}
		const outcome = completion.result === 'done' ? 'success' : 'failed';
		const trigger = completion.result === 'blocked'
			? (completion.failedIds.includes(step.triggerId) ? step.triggerId : (completion.failedIds[0] ?? entry.id))
			: step.triggerId;
		const decision = decideStatusAfterRun({
			outcome,
			setting: g.settings.success,
			failureSetting: g.settings.failure,
			currentStatus: readTicketStatus(text),
			templateStatuses: g.settings.templateStatuses,
			lifecycle: g.settings.lifecycle
		});
		let next = text;
		let status: string | undefined;
		if (decision.action === 'set') {
			next = setTicketStatusLine(next, decision.status) ?? next;
			status = decision.status;
		}
		const outcomeText = status || `no change (${decision.action === 'keep' ? decision.reason : 'already set'})`;
		let summary: string;
		if (g.input.ownPart) {
			summary = completionWorkLogSummary(completion, outcomeText);
		} else if (!g.legacyDepsOnly) {
			summary = `${g.legacy.summary} → ${outcomeText}`;
		} else {
			const what = outcome === 'failed' ? 'last run failed' : (step.depth > 1 || g.legacyStates.length > 1 ? 'all dependencies succeeded' : 'last run succeeded');
			summary = `Depends On ${trigger}: ${what} → ${outcomeText}`;
		}
		if (next !== text) {
			// this version is seen: the watcher's event for it is no new change (the chain continues here)
			this._signatures.set(folderKey(entry.folder), ticketSignature(next));
			await writeTicketFile(this._deps.fileService, ticketMdUri, next, { kind: 'Workflow', name: summary });
		}
		this._deps.logService.info(`[TicketDependencies] ${entry.id}: ${summary}`);
		this.updates.push({ ticketId: entry.id, triggerId: trigger, depth: step.depth, evaluation: outcome, status, summary, reasons: completion.reasons });
		if (this.updates.length > 200) {
			this.updates.shift();
		}
		// The rule-driven outcome of this ticket, for the tickets that depend on it (chains)
		const before = await this._readOutcome(entry.folder);
		await this._deps.fileService.writeFile(derivedUri, VSBuffer.fromString(serializeDerivedOutcome(outcome, new Date(), trigger, completion.tooltip)));
		return before?.status !== outcome || next !== text;
	}

	private async _readAgentsFile(folder: URI, name: string, length: number): Promise<string | undefined> {
		try {
			return (await this._deps.fileService.readFile(URI.joinPath(folder, '.agents', name), { length })).value.toString();
		} catch {
			return undefined;
		}
	}

	/**
	 * The latest outcome of a ticket: its own run, its workflow run, a derived one, or one reported by the run code.
	 * CI-75: a newer `Waiting` derived record (its rule waits) means no outcome yet. `ownOnly`: only the ticket's own
	 * run outcomes (last_run.json, workflow run, reported by the run code), no derived record.
	 */
	private async _readOutcome(folder: URI, ownOnly = false): Promise<IOutcomeRecord | undefined> {
		const read = async (name: string, length: number) => {
			try {
				return (await this._deps.fileService.readFile(URI.joinPath(folder, '.agents', name), { length })).value.toString();
			} catch {
				return undefined;
			}
		};
		const lastRun = parseTicketLastRunRecord(await read(TICKET_LAST_RUN_FILE_NAME, 16384));
		// a run stopped by a person is no outcome (not a failure)
		const ownStatus = lastRunOutcome(lastRun);
		const own: IOutcomeRecord | undefined = lastRun && ownStatus ? { status: ownStatus, at: Date.parse(lastRun.at), source: 'run' } : undefined;
		const head = parseWorkflowRunsHead(await read('workflow_runs.json', 4096));
		const derivedText = await read(DEPENDENCY_OUTCOME_FILE_NAME, 4096);
		const latest = latestOutcome([own, workflowRunOutcome(head?.status, head?.at), derivedText && !ownOnly ? parseDerivedOutcome(derivedText) : undefined, this._overrides.get(folderKey(folder))]);
		const waitingAt = ownOnly ? undefined : parseDerivedWaitingAt(derivedText);
		return latest && waitingAt !== undefined && waitingAt >= latest.at ? undefined : latest;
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
		// baseline of tickets not seen yet (a version already seen is never overwritten: its change is pending)
		for (const [folder, entry] of index.byFolder) {
			if (!this._signatures.has(folder)) {
				this._signatures.set(folder, entry.signature);
			}
		}
		return index;
	}

	/** Every ticket folder under the workspace root (ID, Depends On) and the reverse index. */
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
						const entry: ITicketIndexEntry = { id, folder: dir, dependsOn: readDependsOn(text), parentId, signature: ticketSignature(text) };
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
		const dependsOn = new Map<string, readonly string[]>();
		for (const e of byId.values()) {
			if (e.dependsOn.length > 0) {
				dependsOn.set(e.id, e.dependsOn);
			}
		}
		const childrenOf = new Map<string, string[]>();
		for (const [child, parent] of parentOf) {
			const l = childrenOf.get(parent) ?? [];
			l.push(child);
			childrenOf.set(parent, l);
		}
		for (const l of childrenOf.values()) {
			l.sort();
		}
		const dependents = buildDependentsIndex(dependsOn);
		return { builtAt: Date.now(), root, byId, byFolder, dependents, parentOf, childrenOf, followers: buildFollowersIndex(dependents, parentOf) };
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

/** Drops the cached Depends On index of these services, if an updater exists (after a Depends On edit). */
export function invalidateTicketDependencyIndex(fileService: IFileService): void {
	updaters.get(fileService)?.invalidate();
}
