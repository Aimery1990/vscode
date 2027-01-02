/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { nodeRunTimesText, olderRunTime } from './cardRunTimes.js';
import { INodeRunValues, nodeLogError, OUTPUT_EMPTY_HINTS, OutputPlace } from '../../aiAgent/common/aiAgentOutput.js';

/*
 * CI-168: the shared "Output" area of a component that has no output view of its own (workflow node settings: Check,
 * SSH Terminal, O2 TTS, MP3 / MP4 Player, Voice Note, Buttons; ticket page: Create / Run Tickets, Get Outputs,
 * Get Ticket(s), Call Sub-Workflow). One control style for every such card: the status pill, when it ran and how long,
 * the value (text as it is, anything else pretty-printed JSON), a failure as a plain sentence plus "Original error:",
 * the run log (collapsed), Copy (the full value) and Copy log (the full log). This file is the view model (no DOM).
 */

export type ComponentOutputState = 'none' | 'succeeded' | 'failed' | 'skipped';

export interface IComponentOutputModel {
	readonly state: ComponentOutputState;
	/** "Succeeded", "Failed", "Skipped", "Not run yet". */
	readonly statusLabel: string;
	/** e.g. "Started: ... · Finished: ... · 1.2 s" (an older run: "Ran 3:47:43 PM · 1.2 s"); empty when it never ran. */
	readonly meta: string;
	/** The value as shown (full text; the view may shorten it on screen). */
	readonly valueText: string;
	readonly valueIsJson: boolean;
	readonly errorSentence?: string;
	readonly originalError?: string;
	/** The run log (full), or ''. */
	readonly logText: string;
	/** What Copy puts on the clipboard: the full value. */
	readonly copyText: string;
	/** Shown when there is no value. */
	readonly emptyHint: string;
}

/** A value as the Output area shows it: text as it is; numbers, lists and objects pretty-printed JSON. */
export function formatOutputValue(value: unknown): { readonly text: string; readonly json: boolean } {
	if (value === undefined || value === null) {
		return { text: '', json: false };
	}
	if (typeof value === 'string') {
		return { text: value, json: false };
	}
	try {
		const text = JSON.stringify(value, null, 2);
		return text === undefined ? { text: String(value), json: false } : { text, json: true };
	} catch {
		return { text: String(value), json: false };
	}
}

/** A saved ticket value that is JSON text (an object or a list) as the value itself, so it is shown pretty-printed. */
export function jsonTextAsValue(value: unknown): unknown {
	if (typeof value !== 'string' || !/^\s*[[{]/.test(value)) {
		return value;
	}
	try {
		const parsed: unknown = JSON.parse(value);
		return parsed !== null && typeof parsed === 'object' ? parsed : value;
	} catch {
		return value;
	}
}

/** "0.9 s", "1.2 s", "2 min 5 s". */
export function formatDuration(ms: unknown): string {
	const n = Number(ms);
	if (!Number.isFinite(n) || n < 0) {
		return '';
	}
	if (n < 1000) {
		return `${Math.round(n / 100) / 10} s`;
	}
	if (n < 60000) {
		return `${(n / 1000).toFixed(n < 10000 ? 1 : 0)} s`;
	}
	return `${Math.floor(n / 60000)} min ${Math.round((n % 60000) / 1000)} s`;
}

/**
 * The plain sentence of a failed component, with the error kept as it came. An error that already starts with a plain
 * sentence and "Original error:" below keeps that split.
 */
export function explainComponentError(error: string): { readonly sentence: string; readonly original?: string } {
	const raw = String(error ?? '').trim();
	const split = raw.match(/^([\s\S]*?)\n+Original error:\s*([\s\S]+)$/);
	if (split) {
		return { sentence: split[1].trim(), original: split[2].trim() };
	}
	if (!raw) {
		return { sentence: 'This component failed when it last ran, and no error message was kept.' };
	}
	return { sentence: 'This component failed when it last ran.', original: raw };
}

/**
 * The Output area of a workflow node component from its run-state values (lastExecution*), or of a ticket card from
 * its saved value (`ticketValue`, used when the card has no lastExecution* values). `timesShown`: the card has the line with
 * the times of its run (CI-357).
 */
export function buildComponentOutputModel(run: INodeRunValues & { readonly ticketValue?: unknown; readonly error?: string }, place: OutputPlace, timesShown = false): IComponentOutputModel {
	const status = run.lastExecutionStatus;
	const log = typeof run.lastExecutionLog === 'string' ? run.lastExecutionLog : '';
	const hasTicketValue = run.ticketValue !== undefined && run.ticketValue !== null && run.ticketValue !== '';
	const value = formatOutputValue(run.lastExecutionOutput !== undefined ? run.lastExecutionOutput : (hasTicketValue ? jsonTextAsValue(run.ticketValue) : undefined));
	// a failure with "Ignore error" on is stored as success with a "[Failed (ignored)]" log: shown as a failure
	const ignored = /^\[Failed \(ignored\)\]/.test(log);
	const state: ComponentOutputState = ignored ? 'failed' : status === 'success' ? 'succeeded' : status === 'failed' ? 'failed' : status === 'skipped' ? 'skipped' : (value.text ? 'succeeded' : 'none');
	const metaParts: string[] = [];
	const older = olderRunTime(run);
	const when = older ? `Ran ${older}` : timesShown ? '' : nodeRunTimesText(run);
	if (when) {
		metaParts.push(when);
	}
	const dur = state !== 'none' && run.lastExecutionDurationMs !== undefined ? formatDuration(run.lastExecutionDurationMs) : '';
	if (dur) {
		metaParts.push(dur);
	}
	let errorSentence: string | undefined;
	let originalError: string | undefined;
	// an error the log does not mark (e.g. an SSH connection error): the log itself is the original error
	const err = run.error ?? nodeLogError(log) ?? (state === 'failed' && log.trim() ? log.trim() : undefined);
	if (state === 'failed') {
		const ex = explainComponentError(err ?? '');
		errorSentence = ignored ? `${ex.sentence.replace(/\.$/, '')}; "Ignore error" is on, so the run went on.` : ex.sentence;
		originalError = ex.original;
	}
	return {
		state,
		statusLabel: state === 'succeeded' ? 'Succeeded' : state === 'failed' ? (ignored ? 'Failed (ignored)' : 'Failed') : state === 'skipped' ? 'Skipped' : 'Not run yet',
		meta: metaParts.join(' · '),
		valueText: value.text,
		valueIsJson: value.json,
		errorSentence,
		originalError,
		logText: log,
		copyText: value.text,
		emptyHint: state === 'none' ? OUTPUT_EMPTY_HINTS[place] : (state === 'skipped' ? 'Skipped: this component is turned off.' : state === 'failed' ? 'No value: the run failed. See the error above.' : 'The run gave an empty value.')
	};
}
