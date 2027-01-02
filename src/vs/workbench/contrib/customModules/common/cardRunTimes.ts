/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2027 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { runStartAndEnd } from '../../aiAgent/common/aiAgentConfig.js';
import { durationText } from '../../workspacesExplorer/common/durationText.js';

/*
 * CI-357: when the run of a card started and when it finished, for every card type with a run: the same words as on the AI
 * Agent card ("Started: ... · Finished: ..."). A time is only shown when it was recorded (or follows from the recorded end
 * and the duration); an older result that kept only a clock time keeps its old text.
 */

/** The runnable card types with the line (AI Agent, Quiz and Audio / TTS show their runs themselves). */
const RUN_TIME_TYPES: ReadonlySet<string> = new Set([
	'shell', 'git', 'python', 'ssh', 'http_request', 'table', 'browser', 'prompt', 'check',
	'create_tickets', 'run_tickets', 'get_outputs', 'get_ticket', 'get_tickets', 'sub_workflow'
]);

/** These show the times only where there is a row for them already: no line of their own is kept free. */
const RUN_TIME_TYPES_WITHOUT_LINE: ReadonlySet<string> = new Set(['parameters', 'display', 'output']);

/** `line`: a line of its own when the card has no free row; `row`: only in a row that is there; undefined: none. */
export function runTimesPlaceOf(type: string | undefined): 'line' | 'row' | undefined {
	const t = (type || '').toLowerCase();
	return RUN_TIME_TYPES.has(t) ? 'line' : RUN_TIME_TYPES_WITHOUT_LINE.has(t) ? 'row' : undefined;
}

/** ISO times of a run. `endedAt` missing, or before `startedAt` (it is the end of the run before): it is still running. */
export interface ICardRunTimes {
	readonly startedAt?: string;
	readonly endedAt?: string;
	readonly durationMs?: number;
}

const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d/;
const isoOf = (v: unknown): string | undefined => typeof v === 'string' && ISO_TIME.test(v) && Number.isFinite(Date.parse(v)) ? v : undefined;

/** "Started: 2027-01-01 22:30:05 · Finished: 2027-01-01 22:31:09", only the start while it runs, '' when nothing is known. */
export function cardRunTimesText(run: ICardRunTimes | undefined): string {
	const startedAt = isoOf(run?.startedAt);
	const end = isoOf(run?.endedAt);
	const lastExecuted = end && !(startedAt && Date.parse(end) < Date.parse(startedAt)) ? end : '';
	return runStartAndEnd({ startedAt, lastExecuted, durationMs: run?.durationMs ?? 0 });
}

/** The values a run leaves on a workflow node's component (and on a template's card after Test). */
export interface INodeRunTimeValues {
	readonly lastStartedAt?: unknown;
	readonly lastExecutedAt?: unknown;
	readonly lastExecutionDurationMs?: unknown;
}

export function nodeRunTimesText(comp: INodeRunTimeValues): string {
	const ms = Number(comp.lastExecutionDurationMs);
	return cardRunTimesText({ startedAt: isoOf(comp.lastStartedAt), endedAt: isoOf(comp.lastExecutedAt), durationMs: Number.isFinite(ms) ? ms : undefined });
}

/** The saved end of an older run that is no full time ("3:47:43 PM"): shown as it is. */
export function olderRunTime(comp: INodeRunTimeValues): string {
	return typeof comp.lastExecutedAt === 'string' && !isoOf(comp.lastExecutedAt) ? comp.lastExecutedAt : '';
}

export interface INodeRunStatusText {
	readonly text: string;
	readonly state: 'done' | 'failed' | 'skipped';
}

/**
 * The state of a component's last run ("Completed in 3 s", "Failed (3 s)", "Skipped (Disabled)"); undefined when it did not
 * run. `hasLine`: the card shows the times in its own line; otherwise (and for an older clock time) they follow here.
 */
export function nodeRunStatus(comp: INodeRunTimeValues & { readonly lastExecutionStatus?: string; readonly lastExecutionExitCode?: number }, options: { readonly hasLine: boolean; readonly exitCode?: boolean }): INodeRunStatusText | undefined {
	const took = durationText(Number(comp.lastExecutionDurationMs ?? 0));
	const when = olderRunTime(comp) || (options.hasLine ? '' : nodeRunTimesText(comp));
	const tail = when ? ` · ${when}` : '';
	switch (comp.lastExecutionStatus) {
		case 'success':
			return { state: 'done', text: `Completed in ${took}${options.exitCode ? ` (exit ${comp.lastExecutionExitCode ?? 0})` : ''}${tail}` };
		case 'failed':
			return { state: 'failed', text: options.exitCode ? `Failed (Exit code: ${comp.lastExecutionExitCode ?? 1} | ${took})${tail}` : `Failed (${took})${tail}` };
		case 'skipped':
			return { state: 'skipped', text: 'Skipped (Disabled)' };
		default:
			return undefined;
	}
}
