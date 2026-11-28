/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { CanonicalStatusCategory } from './workspacesExplorer.js';
import { ChildCountMode, CHILD_COUNT_MODES, isSubtreeNodeVisible, ITicketSubtreeCounts, ITicketSubtreeNode, ITicketSubtreeSummary } from './ticketSubtreeCount.js';
import { hasTicketLabel, isDefinedLabel, ITicketLabelDefinition, normalizeTicketLabels } from './ticketLabels.js';
import { readTicketLabels, readTicketStatus, setTicketLabelsLine, setTicketStatusLine } from './workspaceLifecycle.js';

/**
 * Failing tickets in the Workspaces tree (UI-20).
 *
 * A ticket is "failing" when at least one of these holds (data read during the UI-17 sub-tree scan):
 * 1. Last ticket run failed. Every ticket run writes `.agents/last_run.json` ({@link ITicketLastRunRecord}: outcome,
 *    time, failed component); since CI-58 a run no longer writes its result into the Status, so the record is the
 *    signal. The red mark follows the latest run outcome (UI-20 rework, ANYAG-0110): a record saying `Failed` keeps the
 *    ticket failing whatever its Status is (a manual change to Done or anything else does not clear it); only a later
 *    successful run (a `Completed` record) or "Clear Failure Mark" ({@link dismissTicketRunFailure}: `dismissedAt` /
 *    `dismissedBy` in the record) clears it, and the next failed run writes a fresh record that shows red again.
 *    A run stopped by the user (`Stopped`) is not a failure. A legacy Status `Failed` (runs before CI-58) still counts
 *    unless a newer record says the last run completed or the failure was dismissed.
 * 2. Test result: a custom field whose label is one of {@link TEST_RESULT_FIELD_LABELS} (the Test Case template's
 *    "Result" select) has one of the {@link FAILING_RESULT_VALUES} (case-insensitive).
 * 3. Workflow tickets: the latest run in `.agents/workflow_runs.json` (newest first) has status `failed`.
 *
 * Tickets whose status counts as removed never fail. Done tickets still do (a Done task with a failed test is a problem).
 * Failures propagate to every ancestor regardless of the status filter; failures hidden by the filter are marked so.
 *
 * UI-34: tickets whose status belongs to the Blocked category also count as "problems" in an ancestor's count pill
 * (red numerator, tooltip list, red dot when the count is off), but they are not failures: no red marker on the row
 * and no red propagation of the ticket itself.
 */

/** Labels of the custom fields holding a test result (case-insensitive). */
export const TEST_RESULT_FIELD_LABELS: readonly string[] = ['Result', 'Test Result'];
/** Values of a result field that mean failure (case-insensitive). */
export const FAILING_RESULT_VALUES: readonly string[] = ['fail', 'failed', 'failure'];
/** Ticket statuses written by a failed ticket run (case-insensitive). */
export const FAILED_RUN_STATUSES: readonly string[] = ['failed'];

export const TICKET_LAST_RUN_FILE_NAME = 'last_run.json';
/** How many failing descendants a tooltip names before "…". */
export const FAILING_TOOLTIP_CAP = 5;

/** `.agents/last_run.json`: the outcome of the ticket's most recent run. */
export interface ITicketLastRunRecord {
	/** `Stopped`: a person stopped the run (CI-25 "Stop this run" at a gate); neither a failure nor a success. */
	readonly status: 'Completed' | 'Failed' | 'Stopped';
	/** ISO time the run finished. */
	readonly at: string;
	/** Label of the first failed component. */
	readonly failedStep?: string;
	readonly error?: string;
	/** ISO time the failure mark was cleared by hand ("Clear Failure Mark"); a later run writes a record without it. */
	readonly dismissedAt?: string;
	/** Who cleared it (`User`). */
	readonly dismissedBy?: string;
}

/** The latest workflow run, read from the head of workflow_runs.json. */
export interface IWorkflowRunHead {
	readonly status: string;
	readonly runNumber?: number;
	/** Epoch ms (completedAt / updatedAt / startedAt, whichever is found first in that order). */
	readonly at?: number;
}

/** Per ticket input of {@link detectTicketFailure}. */
export interface ITicketFailureInput {
	readonly status?: string;
	readonly removed: boolean;
	/** Value of the first result field found ({@link readTestResultField}). */
	readonly resultField?: { readonly label: string; readonly value: string };
	readonly lastRun?: ITicketLastRunRecord;
	readonly workflowRun?: IWorkflowRunHead;
}

/** Why a ticket fails; `reasons` are short human readable sentences. */
export interface ITicketFailure {
	readonly reasons: readonly string[];
	/** The failure comes from the ticket's last run, so "Clear Failure Mark" applies (UI-20 rework). */
	readonly runFailure?: boolean;
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripQuotes(value: string): string {
	return value.trim().replace(/^[`'"]+|[`'"]+$/g, '').trim();
}

/**
 * The first result field (`  - **Result**: Fail`, an entry of "Self Defined Data Value") of a ticket.md text, or
 * undefined. Only indented entries count, so a top-level line never matches.
 */
export function readTestResultField(ticketMd: string): { label: string; value: string } | undefined {
	for (const label of TEST_RESULT_FIELD_LABELS) {
		const match = ticketMd.match(new RegExp(`^[ \\t]+-\\s+\\*\\*${escapeRegExp(label)}\\*\\*:[ \\t]*([^\\r\\n]*)$`, 'im'));
		if (match) {
			return { label, value: stripQuotes(match[1]) };
		}
	}
	return undefined;
}

export function isFailingResultValue(value: string | undefined): boolean {
	return !!value && FAILING_RESULT_VALUES.includes(stripQuotes(value).toLowerCase());
}

export function isFailedRunStatus(status: string | undefined): boolean {
	return !!status && FAILED_RUN_STATUSES.includes(status.trim().toLowerCase());
}

export function parseTicketLastRunRecord(text: string | undefined): ITicketLastRunRecord | undefined {
	if (!text) {
		return undefined;
	}
	try {
		const raw = JSON.parse(text) as Record<string, unknown>;
		if (!raw || typeof raw !== 'object' || (raw.status !== 'Completed' && raw.status !== 'Failed' && raw.status !== 'Stopped') || typeof raw.at !== 'string') {
			return undefined;
		}
		const str = (key: string) => typeof raw[key] === 'string' && raw[key] ? raw[key] as string : undefined;
		const record: { -readonly [K in keyof ITicketLastRunRecord]: ITicketLastRunRecord[K] } = { status: raw.status, at: raw.at };
		const failedStep = str('failedStep');
		const error = str('error');
		const dismissedAt = str('dismissedAt');
		const dismissedBy = str('dismissedBy');
		if (failedStep) {
			record.failedStep = failedStep;
		}
		if (error) {
			record.error = error;
		}
		if (dismissedAt) {
			record.dismissedAt = dismissedAt;
		}
		if (dismissedBy) {
			record.dismissedBy = dismissedBy;
		}
		return record;
	} catch {
		return undefined;
	}
}

export function formatTicketLastRunRecord(record: ITicketLastRunRecord): string {
	return JSON.stringify(record, undefined, '\t') + '\n';
}

/**
 * The record of a finished ticket run from its step results (first failed step names the failure). Written by the
 * ticket runtime BEFORE ticket.md, so the tree's rescan triggered by the ticket.md change already sees it.
 * `stoppedByUser`: a person stopped the run at a gate; the step it stopped at "failed", but the run is `Stopped`
 * (not red, not a failure for dependents).
 */
export function ticketLastRunRecordFromSteps(steps: readonly { readonly status: string; readonly fieldLabel?: string; readonly error?: string }[] | undefined, at: Date, stoppedByUser = false): ITicketLastRunRecord {
	if (stoppedByUser) {
		return { status: 'Stopped', at: at.toISOString() };
	}
	const failed = (steps || []).find(s => s.status === 'failed');
	return failed
		? { status: 'Failed', at: at.toISOString(), failedStep: failed.fieldLabel || undefined, error: failed.error ? truncate(failed.error, 500) : undefined }
		: { status: 'Completed', at: at.toISOString() };
}

/**
 * The run outcome of a record for dependents (CI-59): `Completed` → success, `Failed` → failed (a dismissed mark only
 * hides the red in the tree), `Stopped` (a person stopped the run) → no outcome.
 */
export function lastRunOutcome(record: ITicketLastRunRecord | undefined): 'success' | 'failed' | undefined {
	switch (record?.status) {
		case 'Completed': return 'success';
		case 'Failed': return 'failed';
		default: return undefined;
	}
}

/**
 * The record after "Clear Failure Mark": the failed record with `dismissedAt` / `dismissedBy`. Without a record (a
 * Status `Failed` from a run before UI-20) a failed record is created at `now`, so the dismissal has something to
 * cover. A later run overwrites the whole record, so a new failure shows red again.
 */
export function dismissTicketRunFailure(record: ITicketLastRunRecord | undefined, now: Date, by = 'User'): ITicketLastRunRecord {
	const base: ITicketLastRunRecord = record?.status === 'Failed' ? record : { status: 'Failed', at: now.toISOString() };
	return { ...base, dismissedAt: now.toISOString(), dismissedBy: by };
}

/** Whether `record` is a failed run whose mark was cleared by hand. */
export function isDismissedRunFailure(record: ITicketLastRunRecord | undefined): boolean {
	return record?.status === 'Failed' && !!record.dismissedAt;
}

/** Writes `<ticket>/.agents/last_run.json`; never throws (the record only explains a failure). */
export async function writeTicketLastRunRecord(fileService: IFileService, ticketFolder: URI, record: ITicketLastRunRecord): Promise<void> {
	try {
		await fileService.writeFile(URI.joinPath(ticketFolder, '.agents', TICKET_LAST_RUN_FILE_NAME), VSBuffer.fromString(formatTicketLastRunRecord(record)));
	} catch {
		// best effort
	}
}

/**
 * The latest run (the first object: runs are saved newest first) from the head of workflow_runs.json. Only the head
 * is read, so the top-level keys written before the large ones (status, runNumber, startedAt, updatedAt) are used.
 */
export function parseWorkflowRunsHead(head: string | undefined): IWorkflowRunHead | undefined {
	if (!head) {
		return undefined;
	}
	const start = head.indexOf('{');
	if (start < 0 || !/^\s*\[/.test(head)) {
		return undefined;
	}
	// top-level keys of the first run only: stop at the first nested object / array
	const body = head.slice(start + 1);
	const nested = body.search(/:\s*[{[]/);
	const top = nested >= 0 ? body.slice(0, nested) : body;
	const status = top.match(/"status"\s*:\s*"([a-z_]+)"/i)?.[1];
	if (!status) {
		return undefined;
	}
	const num = (key: string) => {
		const m = top.match(new RegExp(`"${key}"\\s*:\\s*(\\d+)`));
		return m ? Number(m[1]) : undefined;
	};
	return { status, runNumber: num('runNumber'), at: num('completedAt') ?? num('updatedAt') ?? num('startedAt') };
}

function pad(n: number): string {
	return n < 10 ? `0${n}` : String(n);
}

/** Local `YYYY-MM-DD HH:mm`, or '' for an invalid time. */
export function formatFailureTime(time: string | number | undefined): string {
	if (time === undefined) {
		return '';
	}
	const d = new Date(time);
	if (isNaN(d.getTime())) {
		return '';
	}
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function truncate(text: string, max: number): string {
	const oneLine = text.replace(/\s+/g, ' ').trim();
	return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

/** Whether (and why) a ticket fails; undefined when it does not. */
export function detectTicketFailure(input: ITicketFailureInput): ITicketFailure | undefined {
	if (input.removed) {
		return undefined;
	}
	const reasons: string[] = [];
	const run = describeRunFailure(input.status, input.lastRun);
	if (run) {
		reasons.push(run.reason);
	}
	if (input.workflowRun && input.workflowRun.status.toLowerCase() === 'failed') {
		const when = formatFailureTime(input.workflowRun.at);
		const num = input.workflowRun.runNumber !== undefined ? ` #${input.workflowRun.runNumber}` : '';
		reasons.push(`Last workflow run${num} failed${when ? ` ${when}` : ''}`);
	}
	if (input.resultField && isFailingResultValue(input.resultField.value)) {
		reasons.push(`Test ${input.resultField.label.toLowerCase()}: ${input.resultField.value}`);
	}
	if (reasons.length === 0) {
		return undefined;
	}
	return run?.clearable ? { reasons, runFailure: true } : { reasons };
}

/**
 * The reason of a run failure, or undefined (see the rules at the top): a failed, not dismissed record fails whatever
 * the Status; a dismissed record covers the Status `Failed` its run wrote; without a failed record Status `Failed`
 * fails on its own. `clearable`: "Clear Failure Mark" applies (not to a Status `Failed` set by hand after a successful
 * run: changing the Status clears that one).
 */
function describeRunFailure(status: string | undefined, lastRun: ITicketLastRunRecord | undefined): { reason: string; clearable: boolean } | undefined {
	if (lastRun?.status === 'Failed') {
		if (lastRun.dismissedAt) {
			return undefined;
		}
		const when = formatFailureTime(lastRun.at);
		let reason = when ? `Last run failed (${when})` : 'Last run failed';
		if (lastRun.failedStep) {
			reason += ` — component '${lastRun.failedStep}' failed`;
		}
		if (lastRun.error) {
			reason += `: ${truncate(lastRun.error, 120)}`;
		}
		if (status && !isFailedRunStatus(status)) {
			reason += ` — the status (${status.trim()}) does not clear it; run again or Clear Failure Mark`;
		}
		return { reason, clearable: true };
	}
	// a legacy Status `Failed` (runs before CI-58) counts until a run completes; a stopped run says nothing about it
	if (isFailedRunStatus(status) && lastRun?.status !== 'Completed') {
		return { reason: 'Last run failed (Status: Failed)', clearable: true };
	}
	return undefined;
}

// --- propagation ---

/** A failing descendant as listed in an ancestor's tooltip. */
export interface IFailingDescendant {
	readonly label: string;
	readonly reasons: readonly string[];
	/** The ticket's own status is filtered out (UI-35: ancestors no longer matter). */
	readonly hiddenByFilter: boolean;
}

/** A descendant whose status belongs to the Blocked category (UI-34), as listed in an ancestor's tooltip. */
export interface IBlockedDescendant {
	readonly label: string;
	/** The ticket's status name (e.g. `Blocked`, `Waiting`). */
	readonly status?: string;
	/** UI-37: the test Result is Error. */
	readonly testError?: boolean;
	readonly hiddenByFilter: boolean;
}

export interface IFailingSummary {
	readonly failing: readonly IFailingDescendant[];
	/** UI-34: descendants with a Blocked-category status (a failing one is listed here too when it is blocked). */
	readonly blocked?: readonly IBlockedDescendant[];
}

/**
 * Whether a ticket's status belongs to the Blocked category of the workspace lifecycle (UI-14 / UI-34), or (UI-37) its
 * test Result is Error (normally the status follows to Blocked; a ticket still counts once if it did not). Removed
 * tickets never count.
 */
export function isBlockedSubtreeNode(node: ITicketSubtreeNode): boolean {
	return !node.removed && (node.category === 'Blocked' || !!node.testError);
}

/** UI-34: a "problem" ticket fails (UI-20) or has a Blocked-category status; it counts once either way. */
export function isProblemSubtreeNode(node: ITicketSubtreeNode): boolean {
	return !!node.failure || isBlockedSubtreeNode(node);
}

/**
 * Every failing descendant of a summarized folder, in tree order, plus (UI-34) every blocked one. Failures propagate
 * regardless of the status filter (flagged `hiddenByFilter`); removed tickets (unless "show removed items" is on) and
 * their sub-trees are skipped, like in the tree.
 */
export function collectFailingDescendants(summary: ITicketSubtreeSummary, hidden: ReadonlySet<CanonicalStatusCategory>, includeRemoved: boolean): IFailingSummary {
	const failing: IFailingDescendant[] = [];
	const blocked: IBlockedDescendant[] = [];
	const visit = (nodes: readonly ITicketSubtreeNode[]) => {
		for (const node of nodes) {
			if (node.removed && !includeRemoved) {
				continue;
			}
			// UI-35: only the ticket's own status decides; a non-matching ancestor no longer hides it
			const hiddenHere = !isSubtreeNodeVisible(node, hidden, includeRemoved);
			if (node.failure) {
				failing.push({ label: node.label || 'Untitled ticket', reasons: node.failure.reasons, hiddenByFilter: hiddenHere });
			}
			if (isBlockedSubtreeNode(node)) {
				blocked.push({ label: node.label || 'Untitled ticket', status: node.status, testError: node.testError || undefined, hiddenByFilter: hiddenHere });
			}
			visit(node.children);
		}
	};
	visit(summary.children);
	return { failing, blocked };
}

/** "N failing below: A, B, …" (at most `cap` names, each with its first reason), or undefined when none fail. */
export function describeFailingBelow(summary: IFailingSummary, cap = FAILING_TOOLTIP_CAP): string | undefined {
	const count = summary.failing.length;
	if (count === 0) {
		return undefined;
	}
	const lines = summary.failing.slice(0, cap).map(f => `• ${f.label}${f.reasons.length ? ` — ${f.reasons[0]}` : ''}${f.hiddenByFilter ? ' (hidden by status filter)' : ''}`);
	if (count > cap) {
		lines.push(`… and ${count - cap} more`);
	}
	return `${count} failing below:\n${lines.join('\n')}`;
}

/** UI-34: "N blocked below: A, B, …" (at most `cap` names, each with its status), or undefined when none is blocked. */
export function describeBlockedBelow(summary: IFailingSummary, cap = FAILING_TOOLTIP_CAP): string | undefined {
	const blocked = summary.blocked ?? [];
	if (blocked.length === 0) {
		return undefined;
	}
	const lines = blocked.slice(0, cap).map(b => `• ${b.label}${b.status ? ` — Status: ${b.status.trim()}` : ''}${b.testError ? ' — Test result: Error' : ''}${b.hiddenByFilter ? ' (hidden by status filter)' : ''}`);
	if (blocked.length > cap) {
		lines.push(`… and ${blocked.length - cap} more`);
	}
	return `${blocked.length} blocked below:\n${lines.join('\n')}`;
}

/** UI-34: the failing list and the blocked list of a tooltip (blank line between), or undefined when both are empty. */
export function describeProblemsBelow(summary: IFailingSummary, cap = FAILING_TOOLTIP_CAP): string | undefined {
	const parts = [describeFailingBelow(summary, cap), describeBlockedBelow(summary, cap)].filter((p): p is string => !!p);
	return parts.length ? parts.join('\n\n') : undefined;
}

// --- problem / total fraction in the count pill (UI-32, UI-34) ---

/**
 * Problem tickets (failing or Blocked-category, UI-34) below a summarized folder, per count mode (see
 * {@link countFailing}).
 */
export interface IFailingCounts {
	/** All levels: problem descendants (each counted once). */
	readonly all: number;
	/** Of {@link all}: their own status is filtered out (UI-35). */
	readonly allHidden: number;
	/** Direct children: those with a problem themselves or with a problem descendant. */
	readonly direct: number;
	/** Of {@link direct}: hidden by the status filter. */
	readonly directHidden: number;
	/**
	 * UI-34: how many of {@link all} / {@link direct} are blocked rather than failing. The split is disjoint: a ticket
	 * that is failing AND blocked counts as failing; a direct child counts as blocked only when nothing in its sub-tree
	 * fails. Missing = 0 (failures only).
	 */
	readonly allBlocked?: number;
	readonly directBlocked?: number;
}

/**
 * The numerators of the count pill's `problems / total` fraction (UI-32, UI-34), in the same count modes as the pill
 * (UI-17). A problem ticket fails (UI-20) or has a Blocked-category status, and counts once. Like the propagation
 * (UI-20) problems count regardless of the status filter (the hidden ones are counted separately for the tooltip and
 * the denominator); removed tickets and their sub-trees are skipped unless "show removed items" is on, and a removed
 * ticket is never a problem itself.
 */
export function countFailing(summary: ITicketSubtreeSummary, hidden: ReadonlySet<CanonicalStatusCategory>, includeRemoved: boolean): IFailingCounts {
	let all = 0;
	let allHidden = 0;
	let allBlocked = 0;
	/** Visits a sub-tree and returns whether anything in it (the node included) fails / is blocked. */
	const visit = (node: ITicketSubtreeNode): { fails: boolean; blocked: boolean } => {
		// UI-35: only the ticket's own status decides; a non-matching ancestor no longer hides it
		const hiddenHere = !isSubtreeNodeVisible(node, hidden, includeRemoved);
		let fails = !!node.failure;
		let blocked = isBlockedSubtreeNode(node);
		if (fails || blocked) {
			all++;
			if (!fails) {
				allBlocked++;
			}
			if (hiddenHere) {
				allHidden++;
			}
		}
		for (const child of node.children) {
			if (child.removed && !includeRemoved) {
				continue;
			}
			const below = visit(child);
			fails = fails || below.fails;
			blocked = blocked || below.blocked;
		}
		return { fails, blocked };
	};
	let direct = 0;
	let directHidden = 0;
	let directBlocked = 0;
	for (const child of summary.children) {
		if (child.removed && !includeRemoved) {
			continue;
		}
		const below = visit(child);
		if (below.fails || below.blocked) {
			direct++;
			if (!below.fails) {
				directBlocked++;
			}
			if (!isSubtreeNodeVisible(child, hidden, includeRemoved)) {
				directHidden++;
			}
		}
	}
	return { all, allHidden, direct, directHidden, allBlocked, directBlocked };
}

/** The problem part of a count pill: the red numerator and the first tooltip line. */
export interface IFailingFraction {
	/** The problem count (failing + blocked), shown in red. */
	readonly numerator: string;
	/** The total after the `/`: the visible tickets plus the problem ones the filter hides. */
	readonly denominator: string;
	/**
	 * "1 failing of 56 tickets (All Levels)" when nothing is blocked; UI-34 with blocked tickets: "3 with problems of 56
	 * tickets (All Levels): 1 failing, 2 blocked" (+ how many of them the status filter hides).
	 */
	readonly summary: string;
}

/**
 * The `problems / total` fraction of the count pill in `mode`, or undefined when there is no problem in that mode (the
 * pill then shows just the total). The total is the visible tickets counted under the filter PLUS the problem tickets
 * the filter hides (they count in both parts), so the numerator never exceeds it: 1 visible, 2 hidden failing → 2/3;
 * a blocked ticket hidden by filtering out the Blocked category still counts. Mode off has no pill: the tree keeps the
 * UI-20 red dot instead (UI-34: also for blocked-only sub-trees).
 */
export function describeFailingFraction(failing: IFailingCounts, mode: ChildCountMode, counts: ITicketSubtreeCounts): IFailingFraction | undefined {
	if (mode === 'off') {
		return undefined;
	}
	const count = mode === 'all' ? failing.all : failing.direct;
	if (count <= 0) {
		return undefined;
	}
	const blocked = (mode === 'all' ? failing.allBlocked : failing.directBlocked) ?? 0;
	const hiddenCount = mode === 'all' ? failing.allHidden : failing.directHidden;
	const label = CHILD_COUNT_MODES.find(m => m.mode === mode)?.label ?? mode;
	const how = mode === 'direct' ? `: a child counts when it or a ticket below it ${blocked > 0 ? 'fails or is blocked' : 'fails'}` : '';
	const visible = mode === 'all' ? counts.visible : counts.directVisible;
	const denominator = `${visible + hiddenCount}${mode === 'all' && counts.truncated ? '+' : ''}`;
	const hiddenNote = hiddenCount > 0 ? ` · ${hiddenCount} of them hidden by the status filter` : '';
	const summary = blocked > 0
		? `${count} with problems of ${denominator} tickets (${label}${how}): ${count > blocked ? `${count - blocked} failing, ` : ''}${blocked} blocked${hiddenNote}`
		: `${count} failing of ${denominator} tickets (${label}${how})${hiddenNote}`;
	return { numerator: String(count), denominator, summary };
}

/** Tooltip of a failing ticket's own marker. */
export function describeTicketFailure(failure: ITicketFailure): string {
	return `Failing:\n${failure.reasons.map(r => `• ${r}`).join('\n')}`;
}

// --- test result indicator (UI-23) ---

/** Values of a result field that mean the test passed (case-insensitive). */
export const PASSING_RESULT_VALUES: readonly string[] = ['pass', 'passed', 'success'];
/**
 * UI-37: the Result options of a test case, in order. Error: the test could not be completed (an exception or an
 * obstacle); Inconc: it ran but no conclusion could be drawn.
 */
export const TEST_RESULT_OPTIONS: readonly string[] = ['Not Run', 'Pass', 'Fail', 'Error', 'Inconc'];
/** The Result value of an errored test (UI-37). */
export const ERROR_RESULT_VALUE = 'Error';
/**
 * Values of a result field that mean the test errored (case-insensitive). UI-37: `blocked` (the old option Error
 * replaces) is still read as Error but never offered or written.
 */
export const ERROR_RESULT_VALUES: readonly string[] = ['error', 'errored', 'blocked'];
/** Values of a result field that mean the test was inconclusive (case-insensitive). */
export const INCONCLUSIVE_RESULT_VALUES: readonly string[] = ['inconc', 'inconclusive'];

/** The single test-result indicator of a test-case ticket (a ticket with a result field). */
export type TestResultState = 'passed' | 'failed' | 'error' | 'inconclusive' | 'notRun';

/**
 * Classifies a result field value: Pass / Fail / Error (legacy Blocked too) / Inconc; anything else (Not Run, empty,
 * unknown) is not run.
 */
export function classifyTestResult(value: string | undefined): TestResultState {
	const v = stripQuotes(value || '').toLowerCase();
	if (FAILING_RESULT_VALUES.includes(v)) {
		return 'failed';
	}
	if (PASSING_RESULT_VALUES.includes(v)) {
		return 'passed';
	}
	if (ERROR_RESULT_VALUES.includes(v)) {
		return 'error';
	}
	if (INCONCLUSIVE_RESULT_VALUES.includes(v)) {
		return 'inconclusive';
	}
	return 'notRun';
}

/** Tooltip of the test-result indicator. */
export function describeTestResult(state: TestResultState): string {
	switch (state) {
		case 'passed': return 'Test result: Passed';
		case 'failed': return 'Test result: Failed';
		case 'error': return 'Test result: Error';
		case 'inconclusive': return 'Test result: Inconclusive';
		default: return 'Test result: Not run';
	}
}

// --- automatic reaction to a new test result (UI-37) ---

/** The label an inconclusive test result adds, when the workspace defines it (UI-37). */
export const NEEDS_HUMAN_LABEL = 'Needs Human';

export interface ITestResultReactionInput {
	/** The ticket.md text whose Result just changed. */
	readonly ticketMd: string;
	/** Category of the ticket's current status (undefined when it has none). */
	readonly statusCategory?: CanonicalStatusCategory;
	/** The workspace's Blocked-category status (e.g. `Blocked`). */
	readonly blockedStatus: string;
	/** The workspace's label definitions: Needs Human is only added when it is defined there. */
	readonly labelDefinitions?: readonly ITicketLabelDefinition[];
}

export interface ITestResultReaction {
	/** The new ticket.md text. */
	readonly text: string;
	/** "Result Error → Blocked" / "Result Inconc → label Needs Human". */
	readonly summary: string;
	readonly status?: string;
	readonly addedLabel?: string;
}

/**
 * UI-37: what a test case's new Result changes in its ticket.md, or undefined when nothing changes.
 * - Error (legacy Blocked too): the Status becomes the workspace's Blocked status, unless it already is in the Blocked
 *   category (or the ticket is removed).
 * - Inconc: the Status stays; the label Needs Human is added when the workspace defines it and the ticket lacks it.
 */
export function planTestResultReaction(input: ITestResultReactionInput): ITestResultReaction | undefined {
	const result = readTestResultField(input.ticketMd);
	if (!result || input.statusCategory === 'Removed') {
		return undefined;
	}
	const state = classifyTestResult(result.value);
	if (state === 'error') {
		if (input.statusCategory === 'Blocked' || !input.blockedStatus) {
			return undefined;
		}
		const current = readTicketStatus(input.ticketMd);
		if (current && current.trim().toLowerCase() === input.blockedStatus.trim().toLowerCase()) {
			return undefined;
		}
		const text = setTicketStatusLine(input.ticketMd, input.blockedStatus);
		if (text === undefined || text === input.ticketMd) {
			return undefined;
		}
		return { text, summary: `${result.label} ${result.value} → ${input.blockedStatus}`, status: input.blockedStatus };
	}
	if (state === 'inconclusive') {
		const labels = readTicketLabels(input.ticketMd);
		if (!isDefinedLabel(input.labelDefinitions, NEEDS_HUMAN_LABEL) || hasTicketLabel(labels, NEEDS_HUMAN_LABEL)) {
			return undefined;
		}
		const name = input.labelDefinitions!.find(d => d.name.trim().toLowerCase() === NEEDS_HUMAN_LABEL.toLowerCase())!.name;
		const text = setTicketLabelsLine(input.ticketMd, normalizeTicketLabels([...labels, name]));
		return { text, summary: `${result.label} ${result.value} → label ${name}`, addedLabel: name };
	}
	return undefined;
}
