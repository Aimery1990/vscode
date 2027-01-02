/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IStatusFilter } from './ticketVisibility.js';
import { CanonicalStatusCategory } from './workspacesExplorer.js';
import { ChildCountMode, CHILD_COUNT_MODES, isSubtreeNodeVisible, ITicketSubtreeCounts, ITicketSubtreeNode, ITicketSubtreeSummary } from './ticketSubtreeCount.js';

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
 *    A run fails only when a component errors (not ignored, see ignoreError.ts) or a Check does not pass (CI-72):
 *    field values are never judged. A legacy `Unsuccessful` record (UI-39, before CI-72: every step succeeded, only a
 *    field value was judged) is read as `Completed`.
 * 2. Workflow tickets: the latest run in `.agents/workflow_runs.json` (newest first) has status `failed`.
 *
 * Tickets whose status counts as removed never fail. Done tickets still do (a Done task with a failed test is a problem).
 * Failures propagate to every ancestor regardless of the status filter; failures hidden by the filter are marked so.
 *
 * UI-34: tickets whose status belongs to the Blocked category also count as "problems" in an ancestor's count pill
 * (red numerator, tooltip list, red dot when the count is off), but they are not failures: no red marker on the row
 * and no red propagation of the ticket itself.
 */

/** Ticket statuses written by a failed ticket run (case-insensitive). */
export const FAILED_RUN_STATUSES: readonly string[] = ['failed'];

export const TICKET_LAST_RUN_FILE_NAME = 'last_run.json';
/** How many failing descendants a tooltip names before "…". */
export const FAILING_TOOLTIP_CAP = 5;

/**
 * Who started a ticket run (CI-74), recorded in `last_run.json` for information only: every origin counts the same.
 * - `User`: the Run button on the ticket page;
 * - `AI Agent`: the in-app AI through the `anyagent_run_ticket` tool;
 * - `Workflow`: a workflow (RUN_TICKETS, a Run Ticket node, CREATE_TICKETS with auto run).
 * CI-131: Depends On (CI-59) and Follow Children (CI-62) never change a Status. CI-132: they may start a run (Run
 * After Dependencies / Run After Children), recorded as `Workflow` named "after <ID> finished".
 * - `Schedule` (CI-179): a Schedule card started it at its set time (name: the card and the time).
 */
export type TicketRunBy = 'User' | 'AI Agent' | 'Workflow' | 'Schedule';

/** Who started a run: {@link TicketRunBy} plus an optional name (the AI agent's or the workflow's). */
export interface ITicketRunOrigin {
	readonly by: TicketRunBy;
	readonly name?: string;
}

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
	/** CI-74: who started the run ({@link TicketRunBy}); missing in records written before CI-74. */
	readonly runBy?: string;
	/** CI-74: the name of the AI agent or workflow that started the run, when known. */
	readonly runByName?: string;
	/**
	 * CI-243: the latest result of every card that ran (in card order): the steps of the last ticket run, each replaced
	 * by a later run of that card alone. `status` / `failedStep` above are worked out from these, so the tree dot, the
	 * card colours on the ticket page and the Records view say the same thing. Missing in records before CI-243.
	 */
	readonly cards?: readonly ITicketLastRunCard[];
	/** CI-243: the latest run was this one card alone (its title). */
	readonly onlyCard?: string;
}

/** CI-243: one card's latest result in `last_run.json`. */
export interface ITicketLastRunCard {
	/** The card's id in the template / Freestyle schema, when known. */
	readonly id?: string;
	readonly label: string;
	readonly type?: string;
	/** `ignored`: it failed with Ignore error on (CI-71); `skipped`: disabled, did not run (CI-78). */
	readonly status: 'success' | 'failed' | 'ignored' | 'skipped';
	/** ISO time this result was recorded: for a run of the whole ticket, the end of that run. */
	readonly at: string;
	readonly durationMs?: number;
	/** CI-357: when this card itself started and finished (ISO). Missing in older records. */
	readonly startedAt?: string;
	readonly endedAt?: string;
	readonly error?: string;
}

/** The part of a runtime step result {@link ticketLastRunRecordFromSteps} reads. */
export interface ITicketRunStepLike {
	readonly status: string;
	readonly fieldId?: string;
	readonly fieldLabel?: string;
	readonly fieldType?: string;
	readonly error?: string;
	readonly durationMs?: number;
	readonly startedAt?: string;
	readonly endedAt?: string;
	readonly failureIgnored?: boolean;
	readonly details?: { readonly [key: string]: unknown };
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
	readonly lastRun?: ITicketLastRunRecord;
	readonly workflowRun?: IWorkflowRunHead;
}

/** Why a ticket fails; `reasons` are short human readable sentences. */
export interface ITicketFailure {
	readonly reasons: readonly string[];
	/** The failure comes from the ticket's last run, so "Clear Failure Mark" applies (UI-20 rework). */
	readonly runFailure?: boolean;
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
		if (!raw || typeof raw !== 'object' || (raw.status !== 'Completed' && raw.status !== 'Failed' && raw.status !== 'Unsuccessful' && raw.status !== 'Stopped') || typeof raw.at !== 'string') {
			return undefined;
		}
		const str = (key: string) => typeof raw[key] === 'string' && raw[key] ? raw[key] as string : undefined;
		const runBy = str('runBy');
		const runByName = str('runByName');
		const origin = runBy ? (runByName ? { runBy, runByName } : { runBy }) : {};
		// CI-72: a legacy `Unsuccessful` record (UI-39) is a run whose steps all succeeded: a successful run
		if (raw.status === 'Unsuccessful') {
			return { status: 'Completed', at: raw.at, ...origin };
		}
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
		const cards = parseLastRunCards(raw.cards);
		const onlyCard = str('onlyCard');
		return { ...record, ...origin, ...(cards.length ? { cards } : {}), ...(onlyCard ? { onlyCard } : {}) };
	} catch {
		return undefined;
	}
}

const CARD_STATUSES: readonly ITicketLastRunCard['status'][] = ['success', 'failed', 'ignored', 'skipped'];

function parseLastRunCards(value: unknown): ITicketLastRunCard[] {
	const out: ITicketLastRunCard[] = [];
	for (const c of Array.isArray(value) ? value : []) {
		const o = c && typeof c === 'object' ? c as Record<string, unknown> : undefined;
		if (!o || typeof o.label !== 'string' || !o.label || !CARD_STATUSES.includes(o.status as ITicketLastRunCard['status']) || typeof o.at !== 'string') {
			continue;
		}
		out.push({
			...(typeof o.id === 'string' && o.id ? { id: o.id } : {}),
			label: o.label,
			...(typeof o.type === 'string' && o.type ? { type: o.type } : {}),
			status: o.status as ITicketLastRunCard['status'],
			at: o.at,
			...(typeof o.durationMs === 'number' && Number.isFinite(o.durationMs) ? { durationMs: o.durationMs } : {}),
			...(typeof o.startedAt === 'string' && o.startedAt ? { startedAt: o.startedAt } : {}),
			...(typeof o.endedAt === 'string' && o.endedAt ? { endedAt: o.endedAt } : {}),
			...(typeof o.error === 'string' && o.error ? { error: o.error } : {})
		});
	}
	return out;
}

/** CI-243: a runtime step as a card result of `last_run.json`. */
export function lastRunCardFromStep(step: ITicketRunStepLike, at: string): ITicketLastRunCard {
	const status: ITicketLastRunCard['status'] = step.status === 'skipped' || step.details?.skipped === true ? 'skipped' : step.failureIgnored ? 'ignored' : step.status === 'failed' ? 'failed' : 'success';
	return {
		...(step.fieldId ? { id: step.fieldId } : {}),
		label: step.fieldLabel || step.fieldId || step.fieldType || 'Step',
		...(step.fieldType ? { type: step.fieldType } : {}),
		status,
		at,
		...(typeof step.durationMs === 'number' && Number.isFinite(step.durationMs) ? { durationMs: step.durationMs } : {}),
		...(step.startedAt ? { startedAt: step.startedAt } : {}),
		...(step.endedAt ? { endedAt: step.endedAt } : {}),
		...(step.error && (status === 'failed' || status === 'ignored') ? { error: truncate(step.error, 500) } : {})
	};
}

function sameCard(a: Pick<ITicketLastRunCard, 'id' | 'label'>, b: Pick<ITicketLastRunCard, 'id' | 'label'>): boolean {
	return (!!a.id && !!b.id && a.id.toLowerCase() === b.id.toLowerCase()) || a.label.toLowerCase() === b.label.toLowerCase();
}

/**
 * CI-243: the ticket's last result after ONE card ran alone (its Run button, anyagent_run_ticket only_card, or a card
 * panel's own run): the previous record with that card's result replaced. The ticket fails while any card's latest
 * result is a failure (the first one in card order names it); a record from before CI-243 (no card list) keeps its
 * failure unless it was this card that failed. `undefined` card (a person stopped the card): the record is unchanged.
 */
export function mergeCardRunIntoLastRun(previous: ITicketLastRunRecord | undefined, card: ITicketLastRunCard | undefined, origin?: ITicketRunOrigin): ITicketLastRunRecord | undefined {
	if (!card) {
		return previous;
	}
	const cards = [...(previous?.cards ?? [])];
	const at = cards.findIndex(c => sameCard(c, card));
	if (at >= 0) {
		cards[at] = card;
	} else {
		cards.push(card);
	}
	const by = origin ? (origin.name ? { runBy: origin.by, runByName: origin.name } : { runBy: origin.by }) : {};
	const failedCard = cards.find(c => c.status === 'failed');
	// an older record (no card list) that failed at another card still fails there
	const legacyFailure = !previous?.cards && previous?.status === 'Failed' && previous.failedStep && !sameCard({ label: previous.failedStep }, card)
		? { failedStep: previous.failedStep, ...(previous.error ? { error: previous.error } : {}) } : undefined;
	const base = { at: card.at, ...by, cards, onlyCard: card.label };
	if (failedCard) {
		const failed: ITicketLastRunRecord = { status: 'Failed', ...base, failedStep: failedCard.label, ...(failedCard.error ? { error: failedCard.error } : {}) };
		return failed;
	}
	if (legacyFailure) {
		const failed: ITicketLastRunRecord = { status: 'Failed', ...base, ...legacyFailure };
		return failed;
	}
	const completed: ITicketLastRunRecord = { status: 'Completed', ...base };
	return completed;
}

/** Reads `<ticket>/.agents/last_run.json`; undefined when missing or unreadable. */
export async function readTicketLastRunRecord(fileService: IFileService, ticketFolder: URI): Promise<ITicketLastRunRecord | undefined> {
	try {
		return parseTicketLastRunRecord((await fileService.readFile(URI.joinPath(ticketFolder, '.agents', TICKET_LAST_RUN_FILE_NAME), { length: 262144 })).value.toString());
	} catch {
		return undefined;
	}
}

/** CI-243: the run history words of a last run record (`ticketOutcome` of a run record). */
export function lastRunTicketOutcome(record: ITicketLastRunRecord | undefined): { ticketOutcome: 'succeeded' | 'failed'; ticketFailedStep?: string } | undefined {
	if (record?.status === 'Completed') {
		return { ticketOutcome: 'succeeded' };
	}
	if (record?.status === 'Failed') {
		return { ticketOutcome: 'failed', ...(record.failedStep ? { ticketFailedStep: record.failedStep } : {}) };
	}
	return undefined;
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
export function ticketLastRunRecordFromSteps(steps: readonly ITicketRunStepLike[] | undefined, at: Date, stoppedByUser = false, origin?: ITicketRunOrigin): ITicketLastRunRecord {
	// CI-74: who started the run, written last (after the outcome fields); CI-243: then each card's result
	const by = origin ? (origin.name ? { runBy: origin.by, runByName: origin.name } : { runBy: origin.by }) : {};
	const when = at.toISOString();
	// (the built-in Title / Description are not cards)
	const cardList = (steps || []).filter(s => (s.fieldLabel || s.fieldId) && s.fieldId !== 'title' && s.fieldId !== 'description').map(s => lastRunCardFromStep(s, when));
	const cards = cardList.length ? { cards: cardList } : {};
	if (stoppedByUser) {
		// the card a person stopped at did not fail: it has no result
		const ran = cardList.filter(c => c.status !== 'failed');
		return { status: 'Stopped', at: when, ...by, ...(ran.length ? { cards: ran } : {}) };
	}
	const failed = (steps || []).find(s => s.status === 'failed');
	if (failed) {
		return { status: 'Failed', at: when, failedStep: failed.fieldLabel || undefined, error: failed.error ? truncate(failed.error, 500) : undefined, ...by, ...cards };
	}
	return { status: 'Completed', at: when, ...by, ...cards };
}

/** CI-74: "AI Agent", "AI Agent (Claude)", "Workflow (Nightly)", or '' when the record does not say who ran it. */
export function describeRunBy(record: Pick<ITicketLastRunRecord, 'runBy' | 'runByName'> | undefined): string {
	if (!record?.runBy) {
		return '';
	}
	return record.runByName ? `${record.runBy} (${record.runByName})` : record.runBy;
}

/** "(2026-11-28 10:15 by AI Agent)", "(2026-11-28 10:15)", "(by User)" or '' for the "Last run …" sentences. */
function lastRunWhenBy(record: ITicketLastRunRecord | undefined): string {
	const when = record ? formatFailureTime(record.at) : '';
	const by = describeRunBy(record);
	const parts = [when, by ? `by ${by}` : ''].filter(p => !!p);
	return parts.length ? ` (${parts.join(' ')})` : '';
}

/** Whether a record is a failed run. */
export function isFailedRunRecord(record: ITicketLastRunRecord | undefined): boolean {
	return record?.status === 'Failed';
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
	const base: ITicketLastRunRecord = isFailedRunRecord(record) ? record! : { status: 'Failed', at: now.toISOString() };
	return { ...base, dismissedAt: now.toISOString(), dismissedBy: by };
}

/** Whether `record` is a failed run whose mark was cleared by hand. */
export function isDismissedRunFailure(record: ITicketLastRunRecord | undefined): boolean {
	return isFailedRunRecord(record) && !!record!.dismissedAt;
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
 * A run marked `resetAt` (Reset after it, CI-185) gives `undefined`: it is history only.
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
	// CI-185: the user pressed Reset after this run (kept in Run History, resetAt saved as its first key): it no longer counts
	if (/^\s*"resetAt"\s*:\s*\d/.test(body)) {
		return undefined;
	}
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
	if (lastRun && isFailedRunRecord(lastRun)) {
		if (lastRun.dismissedAt) {
			return undefined;
		}
		let reason = `Last run failed${lastRunWhenBy(lastRun)}`;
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
	/** UI-170: the ticket ID and title, so tooltips always name the ID. */
	readonly ticketId?: string;
	readonly title?: string;
	readonly reasons: readonly string[];
	/** The ticket's own status is filtered out (UI-35: ancestors no longer matter). */
	readonly hiddenByFilter: boolean;
}

/** A descendant whose status belongs to the Blocked category (UI-34), as listed in an ancestor's tooltip. */
export interface IBlockedDescendant {
	readonly label: string;
	/** UI-170: the ticket ID and title, so tooltips always name the ID. */
	readonly ticketId?: string;
	readonly title?: string;
	/** The ticket's status name (e.g. `Blocked`, `Waiting`). */
	readonly status?: string;
	readonly hiddenByFilter: boolean;
}

export interface IFailingSummary {
	readonly failing: readonly IFailingDescendant[];
	/** UI-34: descendants with a Blocked-category status (a failing one is listed here too when it is blocked). */
	readonly blocked?: readonly IBlockedDescendant[];
}

/** Whether a ticket's status belongs to the Blocked (or, CI-104, Error) category of the ticket's lifecycle (UI-14 / UI-34); removed tickets never count. */
export function isBlockedSubtreeNode(node: ITicketSubtreeNode): boolean {
	return !node.removed && (node.category === 'Blocked' || node.category === 'Error');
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
export function collectFailingDescendants(summary: ITicketSubtreeSummary, hidden: IStatusFilter, includeRemoved: boolean): IFailingSummary {
	const failing: IFailingDescendant[] = [];
	const blocked: IBlockedDescendant[] = [];
	const visit = (nodes: readonly ITicketSubtreeNode[]) => {
		for (const node of nodes) {
			if (node.removed && !includeRemoved) {
				continue;
			}
			// UI-35: only the ticket's own status decides; a non-matching ancestor no longer hides it
			const hiddenHere = !isSubtreeNodeVisible(node, hidden, includeRemoved);
			const names = problemTicketNames(node);
			if (node.failure) {
				failing.push({ label: node.label || 'Untitled ticket', ...names, reasons: node.failure.reasons, hiddenByFilter: hiddenHere });
			}
			if (isBlockedSubtreeNode(node)) {
				blocked.push({ label: node.label || 'Untitled ticket', ...names, status: node.status, hiddenByFilter: hiddenHere });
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
	const lines = summary.failing.slice(0, cap).map(f => `• ${tooltipName(f)}${f.reasons.length ? ` — ${f.reasons[0]}` : ''}${f.hiddenByFilter ? ' (hidden by status filter)' : ''}`);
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
	const lines = blocked.slice(0, cap).map(b => `• ${tooltipName(b)}${b.status ? ` — Status: ${b.status.trim()}` : ''}${b.hiddenByFilter ? ' (hidden by status filter)' : ''}`);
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

/** UI-170: the ticket ID (the folder name when ticket.md has none) and the title when it differs from the ID. */
function problemTicketNames(node: ITicketSubtreeNode): { ticketId?: string; title?: string } {
	const ticketId = node.ticketId || node.resource?.path.split('/').filter(Boolean).pop() || undefined;
	const title = node.title && node.title !== ticketId ? node.title : undefined;
	return ticketId ? (title ? { ticketId, title } : { ticketId }) : {};
}

/** UI-170: "ANYAG-0123 Login" in tooltips: the ID always first (the label is used for old callers without an ID). */
function tooltipName(item: { readonly label: string; readonly ticketId?: string; readonly title?: string }): string {
	if (!item.ticketId) {
		return item.label;
	}
	return item.title ? `${item.ticketId} ${item.title}` : item.ticketId;
}

// --- UI-170: the list behind the red problem count ---

/** One problem ticket below a folder, as the list opened from the red number shows it. */
export interface IProblemTicketItem {
	/** The ticket folder (undefined only for nodes without a resource, which cannot be opened). */
	readonly resource?: URI;
	readonly ticketId: string;
	/** '' when the ticket has no title of its own. */
	readonly title: string;
	readonly type?: string;
	readonly status?: string;
	readonly category?: CanonicalStatusCategory;
	/** `failing` wins when the ticket both fails and is blocked. */
	readonly kind: 'failing' | 'blocked';
	/** One plain sentence: "Last run failed: Result is empty", "Blocked", "Error (status: Crashed)". */
	readonly reason: string;
	/** The ticket's own status is hidden by the status filter (the tree does not show it now). */
	readonly hiddenByFilter: boolean;
}

/** Plain note for a problem ticket the status filter hides. */
export const PROBLEM_HIDDEN_BY_FILTER_NOTE = 'Hidden by your status filter';

/**
 * UI-170: every problem ticket (failing or Blocked / Error category, see {@link isProblemSubtreeNode}) below a
 * summarized folder, in tree order, each listed once. Same rules as the count: problems count whatever the status
 * filter (flagged `hiddenByFilter`); removed tickets and their sub-trees are skipped unless "show removed items" is on.
 */
export function listProblemTickets(summary: ITicketSubtreeSummary, hidden: IStatusFilter, includeRemoved: boolean): IProblemTicketItem[] {
	const out: IProblemTicketItem[] = [];
	const visit = (nodes: readonly ITicketSubtreeNode[]) => {
		for (const node of nodes) {
			if (node.removed && !includeRemoved) {
				continue;
			}
			if (isProblemSubtreeNode(node)) {
				const names = problemTicketNames(node);
				out.push({
					...(node.resource ? { resource: node.resource } : {}),
					ticketId: names.ticketId || node.label || 'Untitled ticket',
					title: names.title ?? '',
					...(node.type ? { type: node.type } : {}),
					...(node.status ? { status: node.status } : {}),
					...(node.category ? { category: node.category } : {}),
					kind: node.failure ? 'failing' : 'blocked',
					reason: describeProblemReason(node),
					hiddenByFilter: !isSubtreeNodeVisible(node, hidden, includeRemoved)
				});
			}
			visit(node.children);
		}
	};
	visit(summary.children);
	return out;
}

/**
 * UI-170: why a ticket is a problem, in one short plain sentence. A failed last run names its error (or the component
 * that failed); a failing ticket that is also blocked says so; a blocked one names its status when it is not simply
 * "Blocked".
 */
export function describeProblemReason(node: ITicketSubtreeNode): string {
	const blockedText = (): string => {
		const status = node.status?.trim();
		const word = node.category === 'Error' ? 'Error' : 'Blocked';
		return status && status.toLowerCase() !== word.toLowerCase() ? `${word} (status: ${status})` : word;
	};
	if (!node.failure) {
		return isBlockedSubtreeNode(node) ? blockedText() : '';
	}
	let reason: string;
	const run = node.lastRun;
	if (run && isFailedRunRecord(run) && !run.dismissedAt) {
		reason = run.error
			? `Last run failed: ${truncate(run.error, 100)}`
			: run.failedStep ? `Last run failed: component '${run.failedStep}' failed` : 'Last run failed';
	} else {
		reason = node.failure.reasons[0] ?? 'Last run failed';
	}
	return isBlockedSubtreeNode(node) ? `${reason} · also ${blockedText()}` : reason;
}

/** UI-170: one line per item for a list / screen reader: "ANYAG-0003 Fix login — Last run failed: … (Hidden by your status filter)". */
export function describeProblemListItem(item: IProblemTicketItem): string {
	return `${item.ticketId}${item.title ? ` ${item.title}` : ''} — ${item.reason}${item.hiddenByFilter ? ` (${PROBLEM_HIDDEN_BY_FILTER_NOTE})` : ''}`;
}

/** UI-170: the heading of the list: "2 problem tickets below Components Issues (1 hidden by your status filter)". */
export function describeProblemListHeading(items: readonly IProblemTicketItem[], scopeName: string): string {
	const hidden = items.filter(i => i.hiddenByFilter).length;
	const what = `${items.length} problem ticket${items.length === 1 ? '' : 's'} below ${scopeName}`;
	return hidden > 0 ? `${what} (${hidden} hidden by your status filter)` : what;
}

/** UI-170: the last line of the red count's tooltip. */
export const PROBLEM_LIST_HINT = 'Click the red number to list them and go to one';

/** UI-170: how many tickets the list shows before "... and N more". */
export const PROBLEM_LIST_CAP = 50;

/** UI-170: the note while a ticket the status filter hides is shown for now. */
export function describeRevealedDespiteFilter(ticketId: string, status: string | undefined): string {
	const what = status?.trim() ? `${status.trim()} tickets` : 'this ticket';
	return `${ticketId} is shown for now: your status filter hides ${what}. Your filter is not changed.`;
}

/** UI-170: the bar above the tree in "Show only these" mode. */
export function describeProblemOnlyBar(count: number, scopeName: string): string {
	return `Showing problem tickets only: ${count} below ${scopeName}`;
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
export function countFailing(summary: ITicketSubtreeSummary, hidden: IStatusFilter, includeRemoved: boolean): IFailingCounts {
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

// --- test result of tickets with Check cards (UI-23, CI-72) ---

/** The result of the last run of a ticket that has at least one Check card: passed / failed / not run. */
export type TicketCheckRunState = 'passed' | 'failed' | 'notRun';

export interface ITicketCheckRun {
	readonly state: TicketCheckRunState;
	/** Hover text of the tree / board icon. */
	readonly tooltip: string;
}

/** Whether a component list holds at least one Check (Assert) card (no names involved). */
export function hasCheckComponent(fields: readonly { readonly type?: string }[] | undefined): boolean {
	return (fields ?? []).some(f => !!f && f.type === 'check');
}

/**
 * The test result shown for a ticket with Check cards, from its last run only (CI-72: a run fails only on a component
 * error or a Check that does not pass): Completed -> passed; Failed (mark not cleared) -> failed; never run, stopped or
 * a cleared failure -> not run.
 */
export function describeTicketCheckRun(lastRun: ITicketLastRunRecord | undefined): ITicketCheckRun {
	const at = lastRunWhenBy(lastRun);
	if (lastRun?.status === 'Completed') {
		return { state: 'passed', tooltip: `Last run${at}: all Checks passed and no component failed` };
	}
	if (lastRun?.status === 'Failed' && !lastRun.dismissedAt) {
		const where = lastRun.failedStep ? `: '${lastRun.failedStep}' failed` : '';
		return { state: 'failed', tooltip: `Last run${at} failed${where}${lastRun.error ? ` (${truncate(lastRun.error, 160)})` : ''}` };
	}
	if (lastRun?.status === 'Failed') {
		return { state: 'notRun', tooltip: `Last run${at} failed; its failure mark was cleared. Run the ticket to check again` };
	}
	if (lastRun?.status === 'Stopped') {
		return { state: 'notRun', tooltip: `Last run${at} was stopped: no result. Run the ticket to run its Checks` };
	}
	return { state: 'notRun', tooltip: 'Not run yet: this ticket has Checks. Run it to see whether they pass' };
}

