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
	/** UI-234: only what goes on now. */
	readonly now?: boolean;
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

/** UI-225: how an attempt came out: `failed`: a test failed or something is broken now; `unfinished`: nothing went wrong, it is only not done yet. */
export type WebResultState = 'done' | 'failed' | 'unfinished' | 'waiting' | 'retry' | 'given_up' | 'interrupted';

/** UI-225: how an attempt came out: a line of its own after its last call. A call only says whether it worked itself. */
export interface IWebStepResult {
	readonly id: string;
	/** The number of the call it stands after (0: before all). */
	readonly after: number;
	readonly state: WebResultState;
	/** UI-229: done, but something of it could not be judged. */
	readonly conditional?: true;
	/** UI-257: with `conditional`: more than half of what the user asked for could not be checked. */
	readonly notChecked?: true;
	/** UI-230: what is different from the attempt before, in one line. */
	readonly change?: string;
	/** 'T3, step 2 "Sign a cookie", attempt 1: 1 of 2 tests passed, 1 failed. Next: Try again' */
	readonly text: string;
}

/** UI-234: something that goes on now. */
export interface IWebNow {
	/** 'T3, step 2: test 1 of 5 is running' */
	readonly text: string;
	/** How long already, when it is known (no time of day: the clock of the phone may differ). */
	readonly ms?: number;
	/** The test that runs. */
	readonly what?: string;
}

export interface IWebSteps {
	readonly total: number;
	readonly running: boolean;
	/** UI-234: while the run goes on. */
	readonly now?: readonly IWebNow[];
	readonly rows?: readonly IWebStepRow[];
	/** With `rows`: the attempts that ended among them, and the newest ones (they may belong to an earlier call). */
	readonly results?: readonly IWebStepResult[];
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

/** `ofJob`: the timeline of a job (timelineOfJob): its verdicts are about the whole attempt, not about the call they stand at. */
export function webStepsOf(t: IIntentTimeline | undefined, stepText: (index: number) => string | undefined, running: boolean, request: IWebStepsRequest, safe: (text: string) => string, ofJob = false): IWebSteps {
	const steps = (t?.entries ?? []).map((e, index) => ({ e, index })).filter((x): x is { e: IIntentStepEntry; index: number } => x.e.k === 'step').map((x, i) => ({ ...x, no: x.e.no ?? i + 1 }));
	const base = { total: steps.length, running };
	if (!t || request.now) {
		return base;
	}
	const linesOf = (e: IIntentStepEntry) => !ofJob ? chainText(t, e) : stepChain(t, e).filter(l => !['check', 'progress', 'decision'].includes(l.part)).map(l => `${l.label}: ${l.text}`);
	const full = (s: typeof steps[number]) => stepText(s.index) || s.e.tool;
	if (request.step !== undefined) {
		const s = steps.find(x => x.no === request.step);
		return s ? { ...base, lines: linesOf(s.e).map(safe), text: safe(full(s)) } : base;
	}
	const from = Math.max(0, Math.floor(request.from ?? 0));
	if (request.full) {
		const parts: string[] = [];
		let size = 0;
		let at = from;
		for (; at < steps.length && (size < MAX_PART_CHARS); at++) {
			const s = steps[at];
			const text = safe(`--- Step ${s.no} (item ${s.e.item}) ---\n${linesOf(s.e).join('\n')}\n\n${full(s)}`);
			parts.push(text);
			size += text.length;
		}
		return { ...base, text: parts.join('\n\n'), ...(at < steps.length ? { next: at } : {}) };
	}
	const row = ({ e, no }: typeof steps[number]): IWebStepRow => {
		if (ofJob) {
			const act = safe((e.act ?? e.tool).replace(/\s+/g, ' '));
			return { no, state: e.state, text: act.length > MAX_ROW_TEXT ? `${act.slice(0, MAX_ROW_TEXT - 3)}...` : act, tool: e.tool };
		}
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
		...(ofJob ? {
			results: steps.slice(from, end).filter(s => s.e.verdictWhy).map(({ e, no }): IWebStepResult => ({
				id: String(no), after: no, state: e.decision?.kind === 'continue' || e.verdict === 'met' ? 'done' : 'unfinished', text: safe(`This attempt: ${e.verdictWhy}`)
			}))
		} : {}),
		rows: [...steps.slice(0, from).filter(s => s.e.wrong), ...steps.slice(from, end)].map(row),
		...(end < steps.length ? { next: end } : {})
	};
}
