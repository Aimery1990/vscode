/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ITicketLastRunRecord } from './ticketFailure.js';
import { FollowedOutcome } from './ticketFollowChildren.js';

/**
 * CI-75 / UI-52: one completion rule for Follow Children (CI-62) and Depends On (CI-59), approved by the product owner.
 *
 * UI-52: every ticket is runnable. A ticket's own run always counts, even when it has no runnable cards (a ticket of
 * only text / select fields runs and its run succeeds; a ticket whose cards are all disabled too). With Follow Children
 * on (and at least one child that is not Independent from Parent nor Removed) or Depends On set (and its switch on):
 * - Done when its last run passed AND every child / dependency is Done;
 * - Blocked when its last run failed OR any child / dependency failed (a Blocked status or a failed last run, the
 *   existing UI-20 / CI-59 failure definitions);
 * - otherwise waiting (no change): it has not run yet (or its last run was stopped), or a child / dependency is still
 *   in progress.
 * The CI-62 guard (a failure from children waited while most children were not Done) is gone with the own-part
 * distinction: the rule is the same for every ticket.
 *
 * Nothing is evaluated at startup (TicketDependencyUpdater.prime only takes a baseline): a ticket's status only
 * changes when something changes (its run ends, a child / dependency changes). A ticket that never ran waits, so its
 * status is kept.
 *
 * A dependency counts as Done when its latest outcome succeeded (its own run passed, or its own rule made it Done:
 * the CI-59 "derived" outcome); it failed when that outcome failed.
 *
 * Two signals stay separate: the tree's title icon (CI-72: passed / failed / not run) shows only the ticket's own last
 * run; the status (and its chip) is the combined result of this rule, whose reason the chip's tooltip names.
 *
 * Precedence with "After a run" (CI-58), see also decideTicketRunStatus:
 * 1. a stopped run changes nothing;
 * 2. a status set by a step of the run (a Button Group target status) or by anyone during the run wins;
 * 3. when this rule applies, it decides WHEN the status changes: Done → the "On successful run" status, Blocked → the
 *    "On unsuccessful run" status, waiting → no change;
 * 4. otherwise the plain "After a run" setting follows the ticket's own run.
 *
 * This module is the pure part: the evaluation, and every sentence shown in the work log and UI.
 */

/** The state of a ticket's own last run. */
export type OwnRunState = 'passed' | 'failed' | 'notRun' | 'stopped';

export interface IOwnRun {
	readonly state: OwnRunState;
	/** ISO time of the run. */
	readonly at?: string;
	readonly failedStep?: string;
	readonly runBy?: string;
	readonly runByName?: string;
}

/**
 * The own run of a ticket from its last_run.json: Completed → passed, Failed → failed (a cleared failure mark only
 * hides the red in the tree: the run still failed), Stopped → stopped, no record → not run.
 */
export function ownRunFromRecord(record: ITicketLastRunRecord | undefined): IOwnRun {
	if (!record) {
		return { state: 'notRun' };
	}
	const base = { at: record.at, ...(record.runBy ? { runBy: record.runBy } : {}), ...(record.runByName ? { runByName: record.runByName } : {}) };
	switch (record.status) {
		case 'Completed': return { state: 'passed', ...base };
		case 'Failed': return { state: 'failed', ...base, ...(record.failedStep ? { failedStep: record.failedStep } : {}) };
		default: return { state: 'stopped', ...base };
	}
}

/** Why a counted child / dependency failed: its last run failed, its status is Blocked, or its own rule blocked it. */
export type CountedFailure = 'run' | 'status' | 'derived';

/** A counted child or dependency. */
export interface ICountedTicket {
	readonly id: string;
	readonly outcome: FollowedOutcome;
	/** Set when the outcome is failed. */
	readonly failure?: CountedFailure;
	/** The status name, for a `status` failure ("its status is Waiting"). */
	readonly status?: string;
}


export interface ICompletionInput {
	/** The ticket's own last run (UI-52: every ticket has one; undefined = not run yet). */
	readonly ownRun?: IOwnRun;
	readonly followChildren: boolean;
	readonly followDependencies: boolean;
	/** Its children (Removed and Independent ones already left out). Ignored when Follow Children is off. */
	readonly children: readonly ICountedTicket[];
	/** Listed dependencies. Ignored when the Depends On switch is off. */
	readonly dependencies: readonly ICountedTicket[];
}

export type CompletionResultKind = 'done' | 'blocked' | 'waiting' | 'none';

export interface ICompletionResult {
	/** `none`: no child / dependency to follow: the plain "After a run" setting follows the ticket's own run. */
	readonly result: CompletionResultKind;
	/** The reason, one short sentence (written into the work log). */
	readonly reasons: readonly string[];
	/** The status chip's tooltip: the reason without its period, e.g. "Blocked by child ANYAG-0123". */
	readonly tooltip: string;
	/** The reason, for the "Run Ticket and Its Children" summary ("ANYAG-0100 is In Progress (Waiting: not run yet)"). */
	readonly resultLine: string;
	/** The failed children / dependencies. */
	readonly failedIds: readonly string[];
	/** The ticket's own last run failed. */
	readonly ownFailed: boolean;
}

const MAX_LISTED = 5;

/** "A, B, C" / "A, B, C, D, E and 2 more". */
export function listIds(ids: readonly string[], max = MAX_LISTED): string {
	if (ids.length <= max) {
		return ids.join(', ');
	}
	return `${ids.slice(0, max).join(', ')} and ${ids.length - max} more`;
}

function result(kind: CompletionResultKind, sentence: string, failedIds: readonly string[] = [], ownFailed = false): ICompletionResult {
	const tooltip = sentence.replace(/\.$/, '');
	return { result: kind, reasons: [sentence], tooltip, resultLine: sentence, failedIds, ownFailed };
}

/** Evaluates the UI-52 rule (pure). */
export function evaluateCompletion(input: ICompletionInput): ICompletionResult {
	const children = input.followChildren ? input.children : [];
	const deps = input.followDependencies ? input.dependencies : [];
	const own = input.ownRun?.state ?? 'notRun';
	const ownFailed = own === 'failed';
	if (children.length + deps.length === 0) {
		return { result: 'none', reasons: [], tooltip: '', resultLine: '', failedIds: [], ownFailed };
	}
	const failedChildren = children.filter(c => c.outcome === 'failed').map(c => c.id);
	const failedDeps = deps.filter(d => d.outcome === 'failed').map(d => d.id);
	const failedIds = [...failedChildren, ...failedDeps];
	const ranFailed = `last run failed${input.ownRun?.failedStep ? ` at "${input.ownRun.failedStep}"` : ''}`;

	if (ownFailed || failedIds.length > 0) {
		const parts: string[] = [];
		if (failedChildren.length > 0) {
			parts.push(`Blocked by ${failedChildren.length === 1 ? 'child' : 'children'} ${listIds(failedChildren)}`);
		}
		if (failedDeps.length > 0) {
			parts.push(`${parts.length > 0 ? 'and by' : 'Blocked by'} ${failedDeps.length === 1 ? 'dependency' : 'dependencies'} ${listIds(failedDeps)}`);
		}
		if (ownFailed) {
			parts.push(parts.length > 0 ? `its ${ranFailed}` : `Blocked: ${ranFailed}`);
		}
		return result('blocked', `${parts.join('; ')}.`, failedIds, ownFailed);
	}

	const unfinished = [...children, ...deps].filter(t => t.outcome === 'unfinished').map(t => t.id);
	if (own !== 'passed' || unfinished.length > 0) {
		const parts: string[] = [];
		if (own !== 'passed') {
			parts.push(own === 'stopped' ? 'last run was stopped' : 'not run yet');
		}
		if (unfinished.length > 0) {
			parts.push(`${listIds(unfinished)} not Done yet`);
		}
		return result('waiting', `Waiting: ${parts.join('; ')}.`);
	}

	const what = deps.length === 0
		? (children.length === 1 ? `child ${children[0].id} is Done` : 'all children are Done')
		: children.length === 0
			? (deps.length === 1 ? `the ticket it depends on (${deps[0].id}) is Done` : 'all the tickets it depends on are Done')
			: 'all children and the tickets it depends on are Done';
	return result('done', `Done: last run passed and ${what}.`);
}

/** The work log line: the reason, then what happened to the status. */
export function completionWorkLogSummary(completion: ICompletionResult, outcomeText: string): string {
	return `${completion.reasons.join(' ')} → ${outcomeText}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Panel text (ticket page, Attributes: Follow Children / Depends On)
// ---------------------------------------------------------------------------------------------------------------

export type CompletionPanelSection = 'children' | 'dependsOn';

/** UI-52: the Follow Children / Depends On section's text, one short sentence (the details are in the chip's tooltip). */
export function describeCompletionPanel(section: CompletionPanelSection, on: boolean): string {
	if (section === 'children') {
		return on ? 'Status follows children and this ticket\'s own run.' : 'Status doesn\'t follow children.';
	}
	return on ? 'Status follows the tickets it depends on and this ticket\'s own run.' : 'Status doesn\'t follow the tickets it depends on.';
}

/** The note under "After a run" while the rule applies (the CI-75 precedence). */
export const AFTER_A_RUN_RULE_NOTE = 'With Follow Children / Depends On, the first status is set when this ticket is Done (its last run passed and everything it follows is Done), the second when it is Blocked.';
