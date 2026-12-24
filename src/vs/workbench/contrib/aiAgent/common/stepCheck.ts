/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { IIntentStepEntry, IStepFields, StepVerdict } from './intentPlan.js';

/*
 * CI-256: a step's check says whether what it expected (step_expect) came back, not whether its call ran.
 *
 * Real case (2026-12-23): expected "the first PDF page is shown", came back "pdfjsLib still undefined", checked "met". The
 * AI measured the call, not its expectation, and nothing compared the two.
 *
 * 1. Facts of the tool result, by code: a command that was stopped or never started met nothing. An exit code above 0
 *    can be what was expected (grep without a match), so it is a doubt: it is checked at once.
 * 2. A short model call without tools compares what was expected with what came back, for the commands and runs the AI
 *    checked "met" or "partly" (a doubt at once, the others some at a time: STEP_CHECK_BATCH, twice as many after each
 *    call that found nothing wrong). Reads and edits are not checked: their result is the text itself.
 * 3. A check can name its step ("12 met: ...; 13 not: ..."), so each call of a step with several calls gets its own.
 */

/** Commands / runs of an item with a check of the AI before they are compared with what they expected. */
export const STEP_CHECK_BATCH = 3;
/** The distance grows up to this while nothing wrong is found. */
export const STEP_CHECK_BATCH_MAX = 24;
/** Characters of a tool result the check gets (its start and its end: errors and totals are at the end). */
const RESULT_HEAD = 300;
const RESULT_TAIL = 700;

/** What a tool result says about its own call. `stopped`: it did not run to its end (or never started). */
export interface IResultFact {
	readonly exit?: number;
	readonly stopped?: string;
}

/** The facts of a command's result (formatCommandResult), also when its JSON was cut; undefined: nothing went wrong. */
export function resultFact(text: string): IResultFact | undefined {
	const t = String(text ?? '');
	if (!/^\s*\{\s*"success"\s*:\s*false/.test(t)) {
		return undefined;
	}
	// a quote inside a value is escaped, so only the real fields match
	const exit = /(?:^|[{,\n])\s*"exit_code"\s*:\s*(-?\d+)/.exec(t)?.[1];
	const status = /(?:^|[{,\n])\s*"status"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(t)?.[1] ?? '';
	if (exit === undefined) {
		return undefined;
	}
	return Number(exit) > 0 && !status.startsWith('stopped') ? { exit: Number(exit) } : { stopped: status || 'it did not run to its end' };
}

/** The part of a tool result the check reads. */
export function resultExcerpt(text: string): string {
	const t = String(text ?? '').trim();
	return t.length > RESULT_HEAD + RESULT_TAIL ? `${t.slice(0, RESULT_HEAD)}\n... [cut] ...\n${t.slice(-RESULT_TAIL)}` : t;
}

/** The checks of a last_result that names its steps ("12 met: why; 13 not: why"); empty: it names none. */
export function parseStepChecks(value: unknown): NonNullable<IStepFields['checks']> {
	if (typeof value !== 'string') {
		return [];
	}
	const one = /^\s*(?:steps?\s*)?#?(\d+)\s*[:=]?\s*(met|partly|not)\s*(?:[:\uFF1A]\s*([\s\S]*))?$/i;
	const out: { no: number; verdict: StepVerdict; why?: string }[] = [];
	for (const part of value.split(/(?:[;\uFF1B]|\n)\s*(?=(?:steps?\s*)?#?\d+\s*[:=]?\s*(?:met|partly|not)\s*(?:[:\uFF1A]|$|[;\uFF1B]))/i)) {
		const m = one.exec(part);
		if (m) {
			const why = (m[3] ?? '').replace(/\s+/g, ' ').trim();
			out.push({ no: Number(m[1]), verdict: m[2].toLowerCase() as StepVerdict, ...(why ? { why } : {}) });
		} else if (!out.length) {
			return [];
		}
	}
	return out;
}

/** One step as the check reads it. */
export interface ICheckedStep {
	readonly e: IIntentStepEntry;
	/** What came back (resultExcerpt), of a command or run. */
	readonly result?: string;
}

/** A check that is due: the steps of an item since the last one; `ask`: the numbers of the steps to compare. */
export interface IStepCheckDue {
	readonly item: number;
	readonly steps: readonly ICheckedStep[];
	readonly ask: readonly number[];
	/** The newest step it covers. */
	readonly to: number;
}

export interface IStepCheckReply {
	readonly steps: readonly { readonly step: number; readonly check: StepVerdict; readonly why: string }[];
}

/** The system prompt of the check (one model call, no tools). */
export const STEP_CHECK_SYSTEM_PROMPT = `You compare what an AI agent expected of its steps with what came back. Go by the results, not by the agent's words about them.
Reply with JSON only: {"steps":[{"step":<number>,"check":"met"|"partly"|"not","why":"<what the result shows, one line>"}]}
Rules:
1. Check the steps that are asked for. "met": the result shows what was expected. "not": it shows something else, or that it is missing. That a call ran without an error is not enough. An exit code above 0 can be what was expected.
2. A result that does not tell: keep the agent's own check.
3. Write the lines in the language of the agent's words.`;

const oneLine = (t: string, max: number) => { const s = t.replace(/\s+/g, ' ').trim(); return s.length > max ? `${s.slice(0, max - 3)}...` : s; };

/** The steps as lines for the check. */
export function checkedStepLines(due: IStepCheckDue): string[] {
	return due.steps.flatMap(({ e, result }) => {
		const head = `Step ${e.no}: ${oneLine(e.act ?? e.tool, 160)}${e.why ? ` (${oneLine(e.why, 200)})` : ''}`;
		return due.ask.includes(e.no!)
			? [head, `  expected: ${oneLine(e.expect ?? '', 300) || '(not said)'}`, `  the agent's check: ${e.verdict}${e.verdictWhy ? `: ${oneLine(e.verdictWhy, 300)}` : ''}`, `  came back: ${result ?? e.got ?? ''}`]
			: [`${head} -> ${e.state === 'ok' ? 'done' : e.state}${e.verdict ? `, ${e.verdict}${e.verdictWhy ? `: ${oneLine(e.verdictWhy, 200)}` : ''}` : ''}`];
	});
}

export function buildStepCheckRequest(due: IStepCheckDue): string {
	return ['=== THE STEPS (oldest first) ===', ...checkedStepLines(due), '', `Check step${due.ask.length === 1 ? '' : 's'} ${due.ask.join(', ')} now (JSON only).`].join('\n');
}

const text = (v: unknown) => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';

/** The checks in a reply (`json`: its JSON object); a step without a usable check or a reason is left out. */
export function parseStepCheckReply(json: Record<string, unknown> | undefined): IStepCheckReply | undefined {
	if (!json) {
		return undefined;
	}
	const steps = (Array.isArray(json.steps) ? json.steps : []).flatMap((s: { step?: unknown; check?: unknown; why?: unknown } | undefined) => {
		const check = text(s?.check).toLowerCase();
		const why = text(s?.why);
		return Number.isInteger(Number(s?.step)) && why && (check === 'met' || check === 'partly' || check === 'not') ? [{ step: Number(s!.step), check: check as StepVerdict, why }] : [];
	});
	return { steps };
}
