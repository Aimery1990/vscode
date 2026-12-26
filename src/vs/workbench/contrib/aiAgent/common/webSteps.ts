/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { chainText, IIntentStepEntry, IIntentTimeline, stepChain, stepVerdict } from './intentPlan.js';

/*
 * UI-208 (ANYAG-1026): the steps of an answer or an AI Agent card for AnyAgent Web: the rows (small, asked again while
 * the run goes on: only the new ones), one step in full when it is opened, and all steps in full, in parts, for Copy
 * (the relay takes at most 5 MB per answer).
 */

export interface IWebStepsRequest {
	/** The rows (or with `full` the texts) from this place on. */
	readonly from?: number;
	/** One step in full. */
	readonly step?: number;
	/** The texts of all steps, for Copy. */
	readonly full?: boolean;
}

export interface IWebStepRow {
	readonly no: number;
	readonly state: IIntentStepEntry['state'];
	readonly check?: string;
	/** It was wrong or failed, and a later step fixed it (or not yet). */
	readonly mark?: 'fixed' | 'open';
	/** Its reason and result on one line. */
	readonly text: string;
	readonly tool: string;
	/** UI-223: the task or step it belongs to (a run with a job): "Planning T3". */
	readonly place?: string;
}

export interface IWebSteps {
	readonly total: number;
	readonly running: boolean;
	readonly rows?: readonly IWebStepRow[];
	/** The place to go on from; none: that was all. */
	readonly next?: number;
	/** One step: its lines ("Reason: ...") and its whole call and result. */
	readonly lines?: readonly string[];
	/** One step: its whole call and result; Copy: the texts of this part. */
	readonly text?: string;
}

export const MAX_ROWS = 500;
export const MAX_ROW_TEXT = 300;
/** Characters of one answer (some take 3 bytes). */
export const MAX_PART_CHARS = 1_000_000;

export function webStepsOf(t: IIntentTimeline | undefined, stepText: (index: number) => string | undefined, running: boolean, request: IWebStepsRequest, safe: (text: string) => string): IWebSteps {
	const steps = (t?.entries ?? []).map((e, index) => ({ e, index })).filter((x): x is { e: IIntentStepEntry; index: number } => x.e.k === 'step').map((x, i) => ({ ...x, no: x.e.no ?? i + 1 }));
	const base = { total: steps.length, running };
	if (!t) {
		return base;
	}
	const full = (s: typeof steps[number]) => stepText(s.index) || s.e.tool;
	if (request.step !== undefined) {
		const s = steps.find(x => x.no === request.step);
		return s ? { ...base, lines: chainText(t, s.e).map(safe), text: safe(full(s)) } : base;
	}
	const from = Math.max(0, Math.floor(request.from ?? 0));
	if (request.full) {
		const parts: string[] = [];
		let size = 0;
		let at = from;
		for (; at < steps.length && (size < MAX_PART_CHARS); at++) {
			const s = steps[at];
			const text = safe(`--- Step ${s.no} (item ${s.e.item}) ---\n${chainText(t, s.e).join('\n')}\n\n${full(s)}`);
			parts.push(text);
			size += text.length;
		}
		return { ...base, text: parts.join('\n\n'), ...(at < steps.length ? { next: at } : {}) };
	}
	const row = ({ e, no }: typeof steps[number]): IWebStepRow => {
		const lines = stepChain(t, e);
		const result = lines.find(l => l.part === 'result')?.text;
		// allow-any-unicode-next-line
		const text = safe(`${lines[0].text}${result ? ` → ${result}` : ''}`.replace(/\s+/g, ' '));
		const check = stepVerdict(e);
		return { no, state: e.state, ...(check ? { check } : {}), ...(e.wrong ? { mark: e.wrong.fixedIn !== undefined ? 'fixed' : 'open' } : {}), text: text.length > MAX_ROW_TEXT ? `${text.slice(0, MAX_ROW_TEXT - 3)}...` : text, tool: e.tool };
	};
	const end = Math.min(steps.length, from + MAX_ROWS);
	return {
		...base,
		// an earlier step can get its mark later
		rows: [...steps.slice(0, from).filter(s => s.e.wrong), ...steps.slice(from, end)].map(row),
		...(end < steps.length ? { next: end } : {})
	};
}
