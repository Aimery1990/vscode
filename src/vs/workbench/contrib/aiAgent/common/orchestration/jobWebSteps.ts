/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { formatRunDuration } from '../../../workflowsManager/common/ticketRunHistory.js';
import { PROTECTED_NOT_RECORDED } from '../protectedRecord.js';
import { IWebStepRow, IWebSteps, IWebStepsRequest, MAX_PART_CHARS, MAX_ROW_TEXT, MAX_ROWS } from '../webSteps.js';
import { callPlaceWords, IPlacedCall, JobCalls } from './jobCalls.js';
import { IJob, JobEvent } from './jobModel.js';
import { actionWords, changedNames } from './jobText.js';

/*
 * UI-223: "All steps" of the website and the phone for a run with a job: every tool call, also those made while the
 * steps were planned and after the last one, with the same numbers as on the computer. The rows are small (what was
 * called, how it ended, where it belongs); the call and its result are read when a step is opened.
 */

export interface IWebJob {
	readonly job: IJob;
	readonly events: readonly JobEvent[];
	/** The run goes on now. */
	readonly running: boolean;
	/** The numbers of the calls that touched a protected place: what they were made on never leaves this computer. */
	readonly protectedCalls: ReadonlySet<number>;
	/** Nobody has looked yet at what a call touches that has not ended: only its tool is said. */
	readonly hideOpen?: boolean;
	/** The arguments and the result, from the log (nothing protected is in it); undefined: it is not there. */
	callText(no: number): Promise<string | undefined>;
}

/** `safe`: for every text that leaves this computer. */
export async function webStepsOfJob(w: IWebJob, request: IWebStepsRequest, safe: (text: string) => string | Promise<string>): Promise<IWebSteps> {
	const all = new JobCalls();
	w.events.forEach(ev => all.add(ev));
	const calls = all.all();
	const base = { total: calls.length, running: w.running };
	const over = !w.running || !!w.job.end;
	const stateOf = ({ call }: IPlacedCall) => call.state === 'running' && over ? 'failed' : call.state;
	const words = ({ call }: IPlacedCall) => {
		const on = w.protectedCalls.has(call.no) ? PROTECTED_NOT_RECORDED : w.hideOpen && call.state === 'running' ? '' : call.on;
		const text = actionWords({ ...call, on });
		return text.charAt(0).toUpperCase() + text.slice(1);
	};
	const linesOf = (c: IPlacedCall): string[] => {
		const { call } = c;
		const state = stateOf(c);
		const changed = w.protectedCalls.has(call.no) ? [] : changedNames(call.changed ?? []);
		return [
			`Step: ${words(c)}`,
			`Belongs to: ${callPlaceWords(w.job, c)}`,
			...(call.why ? [`Reason: ${call.why}`] : []),
			`Result: ${[call.state === 'running' ? over ? 'Interrupted' : 'Running' : call.notRun ?? { ok: 'OK', failed: 'Failed', blocked: 'Not run' }[state as 'ok' | 'failed' | 'blocked'], formatRunDuration(call.ms)].filter(x => x).join(', ')}`,
			...(changed.length ? [`Changed: ${changed.join(', ')}`] : [])
		];
	};
	const textOf = async (c: IPlacedCall) => w.protectedCalls.has(c.call.no) ? PROTECTED_NOT_RECORDED
		: c.call.state === 'running' && !over ? 'The call has not ended yet.' : await w.callText(c.call.no) ?? PROTECTED_NOT_RECORDED;
	if (request.step !== undefined) {
		const c = all.get(request.step);
		return c ? { ...base, lines: await Promise.all(linesOf(c).map(async l => safe(l))), text: await safe(await textOf(c)) } : base;
	}
	const from = Math.max(0, Math.floor(request.from ?? 0));
	if (request.full) {
		const parts: string[] = [];
		let at = from;
		for (let size = 0; at < calls.length && size < MAX_PART_CHARS; at++) {
			const c = calls[at];
			const text = await safe(`--- Step ${c.call.no} ---\n${linesOf(c).join('\n')}\n\n${await textOf(c)}`);
			parts.push(text);
			size += text.length;
		}
		return { ...base, text: parts.join('\n\n'), ...(at < calls.length ? { next: at } : {}) };
	}
	const cut = (text: string) => text.length > MAX_ROW_TEXT ? `${text.slice(0, MAX_ROW_TEXT - 3)}...` : text;
	const end = Math.min(calls.length, from + MAX_ROWS);
	const rows = await Promise.all(calls.slice(from, end).map(async (c): Promise<IWebStepRow> => ({
		no: c.call.no, state: stateOf(c), text: cut(await safe(words(c))), tool: c.call.tool, place: cut(await safe(callPlaceWords(w.job, c)))
	})));
	return { ...base, rows, ...(end < calls.length ? { next: end } : {}) };
}
