/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { isEqual, isEqualOrParent } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IAiRunLimit, limitsOfTicketRuns } from '../../aiAgent/common/aiRunLimit.js';
import { takeCallersOfRun } from '../common/runWaits.js';
import { createSubWorkflowCallChain, withAiRunLimit } from '../common/subWorkflowCallGraph.js';
import { IWorkspaceTicket, TicketRelationOps } from '../../workspacesExplorer/browser/ticketRelationOps.js';
import { autoRunByName, decideAutoRun, IAutoRunGroup, IAutoRunMember, readRunAfterChildren, readRunAfterDependencies } from '../../workspacesExplorer/common/ticketAutoRun.js';
import { ownRunFromRecord } from '../../workspacesExplorer/common/ticketCompletionRule.js';
import { readDependsOn } from '../../workspacesExplorer/common/ticketDependencies.js';
import { parseTicketLastRunRecord, TICKET_LAST_RUN_FILE_NAME } from '../../workspacesExplorer/common/ticketFailure.js';
import { canFollow, readIndependentFromParent } from '../../workspacesExplorer/common/ticketFollowChildren.js';
import { CanonicalStatusCategory, IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { isPlannedInBatch, ITicketRunActivityService, ITicketRunStateChange, ticketRunKey } from '../common/ticketRunActivity.js';
import { ITicketWorkflowRuntimeService } from './ticketWorkflowRuntime.js';

/**
 * CI-132: when a ticket's run passes, the tickets waiting on it may run (a normal run, as if Run was clicked, recorded
 * as `Workflow (after <ID> finished)`):
 * - the tickets whose Depends On names it (in any managed workspace) with "Run After Dependencies" on;
 * - its parent, when it counts for its parent (not Independent from Parent) and the parent has Follow Children and
 *   "Run After Children" on.
 * Each one runs only when every ticket it waits for (valid dependencies; counted children) has a latest run that
 * passed and at least one of those runs is newer than its own last run (see `decideAutoRun`). Nothing here sets a
 * status: the started run's own result does ("After a run").
 *
 * Only runs ended in this window are observed (a run in another window or the CLI script starts nothing here), so a
 * ticket is never started twice by two windows. Runs started here carry their round (the chain of tickets started one
 * after another), which stops cycles (A <-> B) and long chains.
 */
export class TicketAutoRunner extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.ticketAutoRunner';

	private readonly _ops: TicketRelationOps;
	private _queue: Promise<void> = Promise.resolve();
	/** Ticket key → the round of the automatic run started on it (until that run ends). */
	private readonly _rounds = new Map<string, readonly string[]>();
	/** Ticket keys whose automatic run was asked for and has not ended yet (the live run may not be reported yet). */
	private readonly _starting = new Set<string>();

	constructor(
		@ITicketRunActivityService private readonly _activity: ITicketRunActivityService,
		@ITicketWorkflowRuntimeService private readonly _runtime: ITicketWorkflowRuntimeService,
		@IFileService private readonly _fileService: IFileService,
		@IWorkspacesExplorerService private readonly _explorer: IWorkspacesExplorerService,
		@ILogService private readonly _log: ILogService
	) {
		super();
		this._ops = new TicketRelationOps(_fileService, _explorer);
		this._register(_activity.onDidChangeRunState(e => {
			if (e.state !== 'ended') {
				return;
			}
			const key = ticketRunKey(e.ticketUri);
			// CI-276: the limit of this very run; the same ticket may run more than once at the same time, or have moved
			const limit = limitsOfTicketRuns.get(e.run.runId);
			limitsOfTicketRuns.set(e.run.runId, undefined);
			const callers = takeCallersOfRun(e.run.runId);
			const round = this._rounds.get(key) ?? [e.run.ticketId.toUpperCase()];
			this._rounds.delete(key);
			if (e.outcome !== 'succeeded') {
				return;
			}
			this._queue = this._queue.then(() => this._onPassed(e, round, limit, callers)).catch(err => this._log.warn('[TicketAutoRun] Failed to check the tickets waiting on a run:', err));
		}));
	}

	/** Resolves when every check queued so far is done (tests). */
	whenIdle(): Promise<void> {
		return this._queue;
	}

	private async _onPassed(e: ITicketRunStateChange, ownRound: readonly string[], limit: IAiRunLimit | undefined, callers: readonly string[]): Promise<void> {
		const folder = URI.parse(ticketRunKey(e.ticketUri));
		const root = await this._ops.workspaceRootOf(folder);
		if (!root) {
			return;
		}
		const workspaces = await this._ops.listRelationWorkspaces(root);
		const all = workspaces.flatMap(w => w.tickets);
		const source = all.find(t => isEqual(t.folderUri, folder));
		if (!source || source.isWorkspaceRoot) {
			return;
		}
		// CI-278: the tickets whose AI started this run belong to its round: their AI ended while the run waited for a person,
		// and starting them again would start this run again
		const callerIds = all.filter(t => callers.includes(t.id.toUpperCase()) || callers.includes(ticketRunKey(t.folderUri))).map(t => t.id.toUpperCase());
		const round = [...callerIds.filter(id => !ownRound.includes(id)), ...ownRound];
		const resolver = (from: IWorkspaceTicket) => {
			const local = all.filter(t => isEqual(t.workspaceRoot, from.workspaceRoot));
			const others = all.filter(t => !isEqual(t.workspaceRoot, from.workspaceRoot));
			return (id: string) => this._ops.resolveRelationRef(local, async () => others, id).then(r => r.ticket);
		};

		// the candidates: dependents (Depends On names the source) and the parent (Follow Children)
		const candidates: IWorkspaceTicket[] = [];
		for (const t of all) {
			if (t === source || t.isWorkspaceRoot || !readRunAfterDependencies(t.content)) {
				continue;
			}
			const ids = readDependsOn(t.content);
			if (!ids.some(id => id === source.id.toUpperCase())) {
				continue;
			}
			const resolve = resolver(t);
			for (const id of ids.filter(i => i === source.id.toUpperCase())) {
				const hit = await resolve(id);
				if (hit && isEqual(hit.folderUri, source.folderUri) && !candidates.includes(t)) {
					candidates.push(t);
				}
			}
		}
		const parent = parentOf(source, all);
		if (parent && !parent.isWorkspaceRoot && !readIndependentFromParent(source.content) && readRunAfterChildren(parent.content) && !candidates.includes(parent)) {
			candidates.push(parent);
		}

		for (const c of candidates) {
			await this._consider(c, source, all, resolver(c), round, limit);
		}
	}

	private async _consider(c: IWorkspaceTicket, source: IWorkspaceTicket, all: readonly IWorkspaceTicket[], resolve: (id: string) => Promise<IWorkspaceTicket | undefined>, round: readonly string[], limit: IAiRunLimit | undefined): Promise<void> {
		const key = ticketRunKey(c.folderUri);
		if (isPlannedInBatch(c.folderUri)) {
			this._log.info(`[TicketAutoRun] ${c.id} was not started: "Run Ticket and Its Children" runs it in its own order.`);
			return;
		}
		const groups: IAutoRunGroup[] = [];
		if (readRunAfterDependencies(c.content)) {
			const members: IAutoRunMember[] = [];
			for (const id of readDependsOn(c.content)) {
				const dep = await resolve(id);
				if (dep && !dep.isWorkspaceRoot && !isEqual(dep.folderUri, c.folderUri)) {
					members.push({ id: dep.id, ...await this._lastRun(dep.folderUri) });
				}
			}
			if (members.length > 0) {
				groups.push({ kind: 'dependencies', members });
			}
		}
		if (readRunAfterChildren(c.content)) {
			const members: IAutoRunMember[] = [];
			for (const child of all.filter(t => t !== c && isEqualOrParent(t.folderUri, c.folderUri) && parentOf(t, all) === c)) {
				if (readIndependentFromParent(child.content)) {
					continue;
				}
				const category = await this._categoryOf(child);
				if (category === 'Removed' || category === 'Archived') {
					continue;
				}
				members.push({ id: child.id, ...await this._lastRun(child.folderUri) });
			}
			if (members.length > 0) {
				groups.push({ kind: 'children', members });
			}
		}
		const own = await this._lastRun(c.folderUri);
		const decision = decideAutoRun({
			id: c.id,
			canRun: canFollow(c.type, await this._categoryOf(c)),
			running: this._starting.has(key) || !!this._activity.getLiveRun(c.folderUri),
			ownLastRunAt: own.state === 'notRun' ? undefined : own.at,
			groups,
			triggerId: source.id,
			chain: round
		});
		this._log.info(`[TicketAutoRun] ${decision.run ? `${c.id}: ${decision.reason}.` : decision.reason}`);
		if (!decision.run) {
			return;
		}
		this._starting.add(key);
		this._rounds.set(key, [...round, c.id.toUpperCase()]);
		this._runtime.runTicket({ workspaceUri: c.workspaceRoot, ticketIdOrPath: c.folderUri.toString(), runBy: 'Workflow', runByName: autoRunByName(source.id), ...(limit ? { callChain: withAiRunLimit(createSubWorkflowCallChain(), limit) } : {}) })
			.catch(err => this._log.warn(`[TicketAutoRun] The run of ${c.id} failed to start:`, err))
			.finally(() => {
				this._starting.delete(key);
				if (!this._activity.getLiveRun(c.folderUri)) {
					// the run ended (its end took the round) or never began; a run still waiting for a person keeps it
					this._rounds.delete(key);
				}
			});
	}

	private async _lastRun(folder: URI): Promise<{ state: IAutoRunMember['state']; at?: string }> {
		let text: string | undefined;
		try {
			text = (await this._fileService.readFile(URI.joinPath(folder, '.agents', TICKET_LAST_RUN_FILE_NAME), { length: 16384 })).value.toString();
		} catch {
			text = undefined;
		}
		const run = ownRunFromRecord(parseTicketLastRunRecord(text));
		return run.at ? { state: run.state, at: run.at } : { state: run.state };
	}

	private async _categoryOf(t: IWorkspaceTicket): Promise<CanonicalStatusCategory | undefined> {
		try {
			return (await this._explorer.getStatusInfoForTicket(t.folderUri, t.type)).getCategory(t.status);
		} catch {
			return t.removed ? 'Removed' : /archive/i.test(t.status) ? 'Archived' : undefined;
		}
	}

}

/** The nearest ticket above `t` in its own workspace (its parent), if any. */
function parentOf(t: IWorkspaceTicket, all: readonly IWorkspaceTicket[]): IWorkspaceTicket | undefined {
	let best: IWorkspaceTicket | undefined;
	for (const o of all) {
		if (o !== t && isEqual(o.workspaceRoot, t.workspaceRoot) && isEqualOrParent(t.folderUri, o.folderUri) && !isEqual(o.folderUri, t.folderUri)) {
			if (!best || o.folderUri.path.length > best.folderUri.path.length) {
				best = o;
			}
		}
	}
	return best;
}

registerWorkbenchContribution2(TicketAutoRunner.ID, TicketAutoRunner, WorkbenchPhase.Eventually);
