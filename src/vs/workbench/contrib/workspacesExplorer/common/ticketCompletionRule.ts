/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ITicketLastRunRecord } from './ticketFailure.js';
import { FollowedOutcome } from './ticketFollowChildren.js';

/**
 * CI-75: one completion rule for Follow Children (CI-62) and Depends On (CI-59), approved by the product owner.
 *
 * A ticket's "own part" counts only when it has at least one runnable card ({@link OWN_PART_COMPONENT_TYPES}, not
 * disabled). With Follow Children on (and at least one counted child) or Depends On set (and its switch on):
 * - Done only when BOTH hold: (a) its own last run passed, if it has an own part; (b) every counted child (not
 *   Independent from Parent, not Removed) is Done and every listed dependency is Done;
 * - Blocked when its own last run failed, OR any counted child or dependency failed (a Blocked status or a failed last
 *   run, the existing UI-20 / CI-59 failure definitions);
 * - otherwise waiting (no change): its own part never ran (or the run was stopped), or a child / dependency is still
 *   in progress.
 * - No own part: only (b) decides, exactly as before CI-75 (including the CI-62 guard: a failure that only comes from
 *   children waits while most counted children are not Done yet). With an own part the PO rule applies strictly.
 *
 * A dependency counts as Done when its latest outcome succeeded (its own run passed, or its own rule made it Done:
 * the CI-59 "derived" outcome); it failed when that outcome failed.
 *
 * Two signals stay separate: the tree's title icon (CI-72: passed / failed / not run) shows only the ticket's own last run; the
 * status (and its chip) is the combined result of this rule, whose reason the chip's tooltip names.
 *
 * Precedence with "After a run" (CI-58), see also decideTicketRunStatus:
 * 1. a stopped run changes nothing;
 * 2. a status set by a step of the run (a Button Group target status) or by anyone during the run wins;
 * 3. when this rule applies, it decides WHEN the status changes: Done → the "On successful run" status, Blocked → the
 *    "On unsuccessful run" status, waiting → no change (a passed own run alone never sets Done while children or
 *    dependencies are not Done);
 * 4. otherwise the plain "After a run" setting follows the ticket's own run.
 *
 * This module is the pure part: the own-part test, the evaluation, and every sentence shown in the work log and UI.
 */

/**
 * Component types that make up a ticket's own part: cards that do something when the ticket runs and can pass or fail
 * (AI prompt, TTS, browser, git, shell, python, HTTP request, SSH, Check, Sub-Workflow, Button Group, Create / Run
 * Tickets). Not counted: input and display cards (text, select, date, attachment, Inputs, Output, Display ...), the
 * media player and voice note (they play or hold media), the table and the read-only ticket lookups (Get Ticket(s),
 * Get Outputs): they only pass data along.
 */
export const OWN_PART_COMPONENT_TYPES: readonly string[] = [
	'prompt', 'tts', 'browser', 'git', 'shell', 'python', 'http_request', 'ssh', 'check', 'sub_workflow', 'button_group', 'create_tickets', 'run_tickets'
];

/** Whether a card counts toward the ticket's own part (a runnable type, not disabled). */
export function isOwnPartComponent(field: { readonly type?: string; readonly disabled?: unknown } | undefined): boolean {
	if (!field || field.disabled === true || field.disabled === 'true') {
		return false;
	}
	return OWN_PART_COMPONENT_TYPES.includes((field.type || '').trim().toLowerCase());
}

/** Whether a ticket's card list has an own part (at least one runnable card). */
export function hasOwnPart(fields: readonly ({ readonly type?: string; readonly disabled?: unknown } | undefined)[] | undefined): boolean {
	return (fields ?? []).some(isOwnPartComponent);
}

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
	readonly ownPart: boolean;
	/** The own last run (only read when `ownPart`). */
	readonly ownRun?: IOwnRun;
	readonly followChildren: boolean;
	readonly followDependencies: boolean;
	/** Counted children (Removed and Independent ones already left out). Ignored when Follow Children is off. */
	readonly children: readonly ICountedTicket[];
	/** Listed dependencies. Ignored when the Depends On switch is off. */
	readonly dependencies: readonly ICountedTicket[];
}

export type CompletionResultKind = 'done' | 'blocked' | 'waiting' | 'none';

export interface ICompletionResult {
	/** `none`: the rule does not apply (nothing counted): the plain "After a run" setting follows the own run. */
	readonly result: CompletionResultKind;
	/** Precise sentences: written into the work log (joined by a space) and shown in the panel's tooltip. */
	readonly reasons: readonly string[];
	/** Short text for the status chip's tooltip, e.g. "Blocked by child ANYAG-0123". */
	readonly tooltip: string;
	/** The panel's "Result:" line (without the label), e.g. "Blocked by ANYAG-0123." */
	readonly resultLine: string;
	/** The failed children / dependencies. */
	readonly failedIds: readonly string[];
	/** The ticket's own last run failed (and it has an own part). */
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

function failureSentence(t: ICountedTicket): string {
	switch (t.failure) {
		case 'status': return `Blocked by ${t.id}: its status is ${(t.status || 'Blocked').trim()}.`;
		case 'derived': return `Blocked by ${t.id}: it is Blocked.`;
		default: return `Blocked by ${t.id}: its last run failed.`;
	}
}

function ownFailedSentence(run: IOwnRun | undefined): string {
	return run?.failedStep ? `Blocked: this ticket's own run failed at "${run.failedStep}".` : 'Blocked: this ticket\'s own run failed.';
}

/** The sentence about the own part when it is not the reason ("This ticket's own run passed."), or undefined. */
function ownStateSentence(input: ICompletionInput): string | undefined {
	if (!input.ownPart) {
		return undefined;
	}
	switch (input.ownRun?.state) {
		case 'passed': return 'This ticket\'s own run passed.';
		case 'stopped': return 'This ticket\'s last run was stopped.';
		case 'failed': return undefined;
		default: return 'This ticket\'s own part has not run yet.';
	}
}

/** "all 3 counted children are Done" / "its counted child ANYAG-0123 is Done" / "every ticket it depends on is Done". */
function doneWhat(children: readonly ICountedTicket[], deps: readonly ICountedTicket[]): string {
	const kids = children.length === 1 ? `its counted child ${children[0].id} is Done` : `all ${children.length} counted children are Done`;
	const depsText = deps.length === 1 ? `the ticket it depends on (${deps[0].id}) is Done` : `every ticket it depends on is Done (${listIds(deps.map(d => d.id))})`;
	if (deps.length === 0) {
		return kids;
	}
	if (children.length === 0) {
		return depsText;
	}
	return `${children.length === 1 ? `its counted child ${children[0].id}` : `all ${children.length} counted children`} and every ticket it depends on (${listIds(deps.map(d => d.id))}) are Done`;
}

/** Evaluates the CI-75 rule (pure). */
export function evaluateCompletion(input: ICompletionInput): ICompletionResult {
	const children = input.followChildren ? input.children : [];
	const deps = input.followDependencies ? input.dependencies : [];
	const ownFailed = input.ownPart && input.ownRun?.state === 'failed';
	if (children.length + deps.length === 0) {
		return { result: 'none', reasons: [], tooltip: '', resultLine: 'The rule does not apply: nothing is counted, so "After a run" follows this ticket\'s own run.', failedIds: [], ownFailed };
	}
	const failedChildren = children.filter(c => c.outcome === 'failed');
	const failedDeps = deps.filter(d => d.outcome === 'failed');
	const unfinished = [...children, ...deps].filter(t => t.outcome === 'unfinished');
	const unfinishedChildren = children.filter(c => c.outcome === 'unfinished');
	const failedIds = [...failedChildren, ...failedDeps].map(t => t.id);

	// CI-62 guard, kept for tickets without an own part (today's behaviour): a failure that only comes from children
	// waits while most counted children are not Done yet
	const guarded = !input.ownPart && failedDeps.length === 0 && failedChildren.length > 0 && unfinishedChildren.length * 2 > children.length;
	if (guarded) {
		const reason = `Waiting: ${listIds(failedChildren.map(c => c.id))} failed, but ${unfinishedChildren.length} of ${children.length} children are not Done yet.`;
		return { result: 'waiting', reasons: [reason], tooltip: `Waiting for ${listIds(unfinishedChildren.map(c => c.id))}`, resultLine: reason, failedIds, ownFailed };
	}

	if (ownFailed || failedIds.length > 0) {
		const reasons: string[] = [];
		if (ownFailed) {
			reasons.push(ownFailedSentence(input.ownRun));
		}
		for (const t of [...failedChildren, ...failedDeps]) {
			reasons.push(failureSentence(t));
		}
		const own = ownStateSentence(input);
		if (own && failedIds.length > 0) {
			reasons.push(own);
		}
		const tips: string[] = [];
		if (ownFailed) {
			tips.push(input.ownRun?.failedStep ? `Blocked: this ticket's own run failed at "${input.ownRun.failedStep}"` : 'Blocked: this ticket\'s own run failed');
		}
		if (failedChildren.length > 0) {
			tips.push(`Blocked by child${failedChildren.length > 1 ? 'ren' : ''} ${listIds(failedChildren.map(c => c.id))}`);
		}
		if (failedDeps.length > 0) {
			tips.push(`Blocked by ${failedDeps.length > 1 ? 'dependencies' : 'dependency'} ${listIds(failedDeps.map(d => d.id))}`);
		}
		let resultLine: string;
		if (ownFailed && failedIds.length > 0) {
			resultLine = `Blocked by ${listIds(failedIds)}, and this ticket's own run failed${input.ownRun?.failedStep ? ` at "${input.ownRun.failedStep}"` : ''}.`;
		} else if (ownFailed) {
			resultLine = `Blocked: this ticket's own run failed${input.ownRun?.failedStep ? ` at "${input.ownRun.failedStep}"` : ''}.`;
		} else {
			resultLine = `Blocked by ${listIds(failedIds)}.`;
		}
		return { result: 'blocked', reasons, tooltip: tips.join('; '), resultLine, failedIds, ownFailed };
	}

	const ownWaiting = input.ownPart && input.ownRun?.state !== 'passed';
	if (ownWaiting || unfinished.length > 0) {
		const reasons: string[] = [];
		const tips: string[] = [];
		if (ownWaiting) {
			const sentence = input.ownRun?.state === 'stopped' ? 'Waiting: this ticket\'s last run was stopped; run it again.' : 'Waiting: this ticket\'s own part has not run yet.';
			reasons.push(sentence);
			tips.push(sentence.replace(/\.$/, ''));
		}
		if (unfinished.length > 0) {
			const ids = listIds(unfinished.map(t => t.id));
			reasons.push(`Waiting for ${ids}: not Done yet.`);
			tips.push(`Waiting for ${ids}`);
		}
		if (!ownWaiting) {
			const own = ownStateSentence(input);
			if (own) {
				reasons.push(own);
			}
		}
		const resultLine = ownWaiting && unfinished.length > 0
			? `Waiting for ${listIds(unfinished.map(t => t.id))}, and for this ticket's own run.`
			: ownWaiting ? reasons[0] : `Waiting for ${listIds(unfinished.map(t => t.id))}.`;
		return { result: 'waiting', reasons, tooltip: tips.join('; '), resultLine, failedIds: [], ownFailed: false };
	}

	const what = doneWhat(children, deps);
	const reason = input.ownPart ? `Done: this ticket's own run passed, and ${what}.` : `Done: ${what}.`;
	return { result: 'done', reasons: [reason], tooltip: reason.replace(/\.$/, ''), resultLine: 'Done.', failedIds: [], ownFailed: false };
}

/** The work log line of a ticket with an own part: the reasons, then what happened to the status. */
export function completionWorkLogSummary(result: ICompletionResult, outcomeText: string): string {
	return `${result.reasons.join(' ')} → ${outcomeText}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Panel text (ticket page, Attributes: Follow Children / Depends On)
// ---------------------------------------------------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad(n: number): string {
	return n < 10 ? `0${n}` : String(n);
}

/** "Nov 28, 23:40" (local time), or '' for an invalid time. */
export function formatPanelTime(iso: string | undefined): string {
	const d = iso ? new Date(iso) : undefined;
	if (!d || isNaN(d.getTime())) {
		return '';
	}
	return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "last run passed (Nov 28, 23:40, by User)", "last run failed at "Check" (…)", "has not run yet". */
export function describeOwnRun(run: IOwnRun | undefined): string {
	const when = formatPanelTime(run?.at);
	const by = run?.runBy ? `by ${run.runByName ? `${run.runBy} (${run.runByName})` : run.runBy}` : '';
	const detail = [when, by].filter(p => !!p).join(', ');
	const suffix = detail ? ` (${detail})` : '';
	switch (run?.state) {
		case 'passed': return `last run passed${suffix}`;
		case 'failed': return `last run failed${run.failedStep ? ` at "${run.failedStep}"` : ''}${suffix}`;
		case 'stopped': return `last run was stopped${suffix}`;
		default: return 'has not run yet';
	}
}

/** "2 of 3 Done. ANYAG-0123 failed." / "1 of 2 Done. Waiting for ANYAG-0124." / "none counted." */
export function describeCounted(list: readonly ICountedTicket[]): string {
	if (list.length === 0) {
		return 'none counted.';
	}
	const done = list.filter(t => t.outcome === 'success').length;
	const failed = list.filter(t => t.outcome === 'failed').map(t => t.id);
	const waiting = list.filter(t => t.outcome === 'unfinished').map(t => t.id);
	const parts = [`${done} of ${list.length} Done.`];
	if (failed.length > 0) {
		parts.push(`${listIds(failed)} failed.`);
	}
	if (waiting.length > 0) {
		parts.push(`Waiting for ${listIds(waiting)}.`);
	}
	return parts.join(' ');
}

export type CompletionPanelSection = 'children' | 'dependsOn';

/**
 * The lines of the Follow Children / Depends On section: the rule, then the live state. `result` is the combined
 * result of the ticket (both sections show the same result line). A switch that is off shows one line.
 */
export function describeCompletionPanel(section: CompletionPanelSection, input: ICompletionInput, result: ICompletionResult): string[] {
	const children = section === 'children';
	const on = children ? input.followChildren : input.followDependencies;
	if (!on) {
		return [children
			? 'Off: this ticket\'s status does not follow its child tickets.'
			: 'Off: this ticket\'s status does not follow the tickets it depends on.'];
	}
	const who = children ? 'every counted child' : 'every ticket it depends on';
	const anyOne = children ? 'any counted child' : 'any ticket it depends on';
	const lines: string[] = [];
	if (input.ownPart) {
		lines.push(`Done when: this ticket's own run passed, and ${who} is Done.`);
		lines.push(`Blocked when: this ticket's own run failed, or ${anyOne} failed.`);
		lines.push(`This ticket: ${describeOwnRun(input.ownRun)}`);
	} else {
		lines.push(children ? 'This ticket has nothing to run; its children decide.' : 'This ticket has nothing to run; the tickets it depends on decide.');
		lines.push(`Done when: ${who} is Done.`);
		lines.push(`Blocked when: ${anyOne} failed.`);
	}
	lines.push(`${children ? 'Children' : 'Depends on'}: ${describeCounted(children ? input.children : input.dependencies)}`);
	lines.push(`Result: ${result.resultLine}`);
	return lines;
}

/** The note under "After a run" while this rule applies (the CI-75 precedence). */
export const AFTER_A_RUN_RULE_NOTE = 'Follow Children / Depends On decides when: these statuses are set when the rule says Done or Blocked. A passed run alone does not set Done while children or dependencies are not Done.';
