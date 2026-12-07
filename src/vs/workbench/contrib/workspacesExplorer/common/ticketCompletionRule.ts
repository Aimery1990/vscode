/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ITicketLastRunRecord } from './ticketFailure.js';
import { FollowedOutcome } from './ticketFollowChildren.js';

/**
 * CI-75 / UI-52: the completion check of a ticket: its own last run and its counted children (Follow Children on;
 * Independent from Parent and Removed children left out).
 * - done: its last run passed AND every counted child is Done;
 * - blocked: its last run failed OR a counted child failed (Blocked / Error status or a failed last run);
 * - waiting: it has not run yet (or its last run was stopped), or a child is still open;
 * - none: no counted child.
 *
 * CI-131: this no longer sets any status. A ticket's status comes only from its own run ("After a run"); neither
 * Follow Children nor Depends On changes it (CI-132: they may start a run instead, see ticketAutoRun.ts). The check is
 * kept (pure, read only; TicketDependencyUpdater.describeCompletion reads a ticket and evaluates it here).
 *
 * This module is the pure part: the evaluation and its sentences.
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

/** Why a counted child failed: its last run failed, or its status is Blocked. */
export type CountedFailure = 'run' | 'status';

/** A counted child. */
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
	/** Its children (Removed and Independent ones already left out). Ignored when Follow Children is off. */
	readonly children: readonly ICountedTicket[];
}

export type CompletionResultKind = 'done' | 'blocked' | 'waiting' | 'none';

export interface ICompletionResult {
	/** `none`: no child to follow: the plain "After a run" setting follows the ticket's own run. */
	readonly result: CompletionResultKind;
	/** The reason, one short sentence (written into the work log). */
	readonly reasons: readonly string[];
	/** The status chip's tooltip: the reason without its period, e.g. "Blocked by child ANYAG-0123". */
	readonly tooltip: string;
	/** The reason, for the "Run Ticket and Its Children" summary ("ANYAG-0100 is In Progress (Waiting: not run yet)"). */
	readonly resultLine: string;
	/** The failed children. */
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
	const own = input.ownRun?.state ?? 'notRun';
	const ownFailed = own === 'failed';
	if (children.length === 0) {
		return { result: 'none', reasons: [], tooltip: '', resultLine: '', failedIds: [], ownFailed };
	}
	const failedChildren = children.filter(c => c.outcome === 'failed').map(c => c.id);
	const failedIds = failedChildren;
	const ranFailed = `last run failed${input.ownRun?.failedStep ? ` at "${input.ownRun.failedStep}"` : ''}`;

	if (ownFailed || failedIds.length > 0) {
		const parts: string[] = [];
		if (failedChildren.length > 0) {
			parts.push(`Blocked by ${failedChildren.length === 1 ? 'child' : 'children'} ${listIds(failedChildren)}`);
		}
		if (ownFailed) {
			parts.push(parts.length > 0 ? `its ${ranFailed}` : `Blocked: ${ranFailed}`);
		}
		return result('blocked', `${parts.join('; ')}.`, failedIds, ownFailed);
	}

	const unfinished = children.filter(t => t.outcome === 'unfinished').map(t => t.id);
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

	const what = children.length === 1 ? `child ${children[0].id} is Done` : 'all children are Done';
	return result('done', `Done: last run passed and ${what}.`);
}

/** The work log line: the reason, then what happened to the status. */
export function completionWorkLogSummary(completion: ICompletionResult, outcomeText: string): string {
	return `${completion.reasons.join(' ')} → ${outcomeText}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Panel text (ticket page, Attributes: Follow Children / Depends On)
// ---------------------------------------------------------------------------------------------------------------

/** CI-131 / UI-103: the line under Follow Children: plain words, children never change the status. */
export const FOLLOW_CHILDREN_PANEL_TEXT = 'Children are tracked here. They don\'t change this ticket\'s status.';

/** CI-131 / UI-103: the line under Depends On: plain words, Depends On never changes the status. */
export const DEPENDS_ON_PANEL_TEXT = 'The tickets this one depends on. They don\'t change this ticket\'s status.';
