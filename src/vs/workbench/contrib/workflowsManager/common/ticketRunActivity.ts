/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { formatClockTime, IRunNodeDetail, IRunStepDetail, ITicketRunDetails, ITicketRunRecord, TicketRunKind } from './ticketRunHistory.js';

/**
 * UI-50 / UI-51: the single source of truth for live runs. Every ticket run (Run button, tree menu, Run … and its
 * children, the AI tool, a workflow's RUN_TICKETS, the CLI script) goes through TicketWorkflowRuntime.runTicket, which
 * reports here; workflow runs are reported from the workflow engine's run events. Live state is in memory only (never
 * written into ticket.md); every run is also recorded in the run history (Records view).
 */

export const ITicketRunActivityService = createDecorator<ITicketRunActivityService>('ticketRunActivityService');

export type LiveRunState = 'running' | 'waiting';

/** A run in progress. */
export interface ILiveTicketRun {
	/** The run history record id. */
	readonly runId: string;
	readonly kind: TicketRunKind;
	/** The ticket's folder (URI string, see {@link ticketRunKey}). */
	readonly ticketUri: string;
	readonly workspace?: string;
	readonly ticketId: string;
	readonly title?: string;
	readonly type?: string;
	readonly state: LiveRunState;
	/** The step the run is at (1-based), out of the runnable steps, when known. */
	readonly step?: { readonly index: number; readonly total: number; readonly label?: string };
	/** The card a waiting run waits at. */
	readonly waitingAt?: string;
	/** Epoch ms. */
	readonly startedAt: number;
	readonly runBy?: string;
	readonly runByName?: string;
	/** The ticket's Status when the run started. */
	readonly previousStatus?: string;
	readonly batchId?: string;
	readonly parentRunId?: string;
}

export interface ITicketRunStateChange {
	readonly ticketUri: string;
	readonly workspace?: string;
	/** `ended`: the run finished; the ticket shows its real status again. */
	readonly state: LiveRunState | 'ended';
	readonly run: ILiveTicketRun;
	/** CI-132: how an `ended` run ended. */
	readonly outcome?: ITicketRunEndInfo['outcome'];
}

export interface ITicketRunBeginInfo {
	readonly kind?: TicketRunKind;
	/** CI-141: kind `card`: the card that runs. */
	readonly onlyCard?: string;
	readonly ticketUri: URI | string;
	readonly workspace?: URI | string;
	readonly ticketId: string;
	readonly title?: string;
	readonly type?: string;
	readonly runBy?: string;
	readonly runByName?: string;
	readonly previousStatus?: string;
	readonly batchId?: string;
	readonly batchRootId?: string;
	readonly parentRunId?: string;
	readonly totalSteps?: number;
	/** Epoch ms (default now). */
	readonly startedAt?: number;
	/** CI-155: the run folder of a workflow run (URI string). */
	readonly runFolder?: string;
}

export interface ITicketRunEndInfo {
	readonly outcome: 'succeeded' | 'failed' | 'stopped';
	readonly failedStep?: string;
	readonly error?: string;
	/** Only for a ticket with Check cards. */
	readonly checks?: { readonly passed: number; readonly total: number; readonly failed?: string };
	readonly statusAfter?: string;
	readonly steps?: readonly IRunStepDetail[];
	readonly nodes?: readonly IRunNodeDetail[];
	/** Epoch ms (default now). */
	readonly endedAt?: number;
	/** CI-155: the run folder of a workflow run (URI string). */
	readonly runFolder?: string;
	/** CI-243: the ticket's last result after this run (its last_run.json), when the run wrote it. */
	readonly ticketOutcome?: 'succeeded' | 'failed';
	readonly ticketFailedStep?: string;
}

export interface ITicketRunActivityService {
	readonly _serviceBrand: undefined;

	/** A run started, moved to another step, waits for a person, or ended. */
	readonly onDidChangeRunState: Event<ITicketRunStateChange>;
	/** The run history changed (here, in another window or by the CLI). */
	readonly onDidChangeHistory: Event<void>;

	/** The latest live run of a ticket (folder or its ticket.md), if it is running or waiting. */
	getLiveRun(ticketUri: URI | string): ILiveTicketRun | undefined;
	getLiveRuns(): readonly ILiveTicketRun[];
	isLive(runId: string): boolean;

	/** Reports a run start (records it in the history); returns its run id. */
	beginRun(info: ITicketRunBeginInfo): string;
	/** The run reached a step. */
	stepRun(runId: string, step: { readonly index: number; readonly total: number; readonly label?: string }): void;
	/** The run waits for a person at `at` (a Button Group card). */
	waitRun(runId: string, at: string): void;
	/** The wait is over; the run goes on. */
	resumeRun(runId: string): void;
	/** The run ended (records the outcome and its details). */
	endRun(runId: string, info: ITicketRunEndInfo): void;

	/** The kept runs of every ticket that ran (oldest first per ticket). */
	getHistory(): Promise<readonly ITicketRunRecord[]>;
	/** CI-199: the kept runs of one ticket (read from its own `.agents/run_history.json`). */
	getTicketHistory(ticketUri: URI | string): Promise<readonly ITicketRunRecord[]>;
	/** What happened in a run (`ticketUri`, when known, saves looking the run up). */
	getRunDetails(recordId: string, ticketUri?: URI | string): Promise<ITicketRunDetails | undefined>;
	/** Deletes the finished runs (records and detail files); runs in progress are kept. Returns how many were deleted. */
	clearHistory(): Promise<number>;
	/** Resolves when every history write issued so far is done (tests, CLI exit). */
	whenIdle(): Promise<void>;
	/** CI-199: the account folder with `tickets_with_runs.json` (the runs themselves are in each ticket's `.agents/run_history.json`). */
	readonly historyFolder: URI;
}

/** The key of a ticket: its folder URI string without a trailing slash (a ticket.md path maps to its folder). */
export function ticketRunKey(uri: URI | string): string {
	let s = typeof uri === 'string' ? uri : uri.toString();
	s = s.replace(/\/+$/, '');
	s = s.replace(/\/\.agents\/(ticket|README)\.md$/i, '');
	s = s.replace(/\/\.agents$/, '');
	return s;
}

/** The workflow ticket folder of a workflow run's URI (a folder, or a JSON file inside it / its .agents folder). */
export function workflowTicketFolder(workflowUri: string): string {
	let s = workflowUri.replace(/\/+$/, '');
	if (/\.(json|workflow)$/i.test(s)) {
		s = s.slice(0, s.lastIndexOf('/'));
	}
	return ticketRunKey(s);
}

/**
 * The chip text: "Running", "Running · step 3 of 8", "Waiting for a person". `short` (the narrow Workspaces tree row,
 * where the title must stay readable): "Running 3/8", "Waiting".
 */
export function describeLiveRunChip(run: Pick<ILiveTicketRun, 'state' | 'step'>, short = false): string {
	if (run.state === 'waiting') {
		return short ? 'Waiting' : 'Waiting for a person';
	}
	if (!run.step || run.step.total <= 0 || run.step.index <= 0) {
		return 'Running';
	}
	const i = Math.min(run.step.index, run.step.total);
	return short ? `Running ${i}/${run.step.total}` : `Running · step ${i} of ${run.step.total}`;
}

/** "Running since 01:30:12 (started by User). Previous status: Blocked" (the waiting variant names the card). */
export function describeLiveRunTooltip(run: Pick<ILiveTicketRun, 'state' | 'startedAt' | 'runBy' | 'runByName' | 'previousStatus' | 'waitingAt'>): string {
	const by = run.runBy ? ` (started by ${run.runByName ? `${run.runBy} (${run.runByName})` : run.runBy})` : '';
	const parts: string[] = [];
	if (run.state === 'waiting') {
		parts.push(`Waiting for a person${run.waitingAt ? ` at "${run.waitingAt}"` : ''}`);
	}
	parts.push(`Running since ${formatClockTime(run.startedAt)}${by}`);
	if (run.previousStatus) {
		parts.push(`Previous status: ${run.previousStatus}`);
	}
	return parts.join('. ');
}

/** The Running chip's state, text and tooltip of a live run (input of appendTicketRunningChip). */
export function liveRunChipInput(run: ILiveTicketRun, short = false): { readonly state: LiveRunState; readonly text: string; readonly tooltip: string } {
	return { state: run.state, text: describeLiveRunChip(run, short), tooltip: describeLiveRunTooltip(run) };
}

// ---- CI-132: tickets planned in a "Run Ticket and Its Children" batch -------------------------------------------------

const plannedInBatch = new Map<string, number>();

/**
 * CI-132: marks the tickets of a running "Run Ticket and Its Children" plan (folder URIs): the batch runs them in its
 * own order, so a finished run never starts one of them automatically meanwhile. Returns the function that unmarks them.
 */
export function markPlannedInBatch(folders: readonly (URI | string)[]): () => void {
	const keys = folders.map(f => ticketRunKey(f));
	for (const k of keys) {
		plannedInBatch.set(k, (plannedInBatch.get(k) ?? 0) + 1);
	}
	let done = false;
	return () => {
		if (done) {
			return;
		}
		done = true;
		for (const k of keys) {
			const n = (plannedInBatch.get(k) ?? 1) - 1;
			if (n <= 0) {
				plannedInBatch.delete(k);
			} else {
				plannedInBatch.set(k, n);
			}
		}
	};
}

/** CI-321: a "Run Ticket and Its Children" is going on (also between two of its tickets). */
export const hasPlannedBatch = (): boolean => plannedInBatch.size > 0;

/** CI-132: whether a ticket (folder) is part of a running "Run Ticket and Its Children" plan. */
export function isPlannedInBatch(folder: URI | string): boolean {
	return plannedInBatch.has(ticketRunKey(folder));
}
