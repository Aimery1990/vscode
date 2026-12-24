/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { approachLines, ApproachOutcome, IGoalRecord, ISaidApproach, spentText } from './goalProgress.js';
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
 *    CI-255: the same call says which approaches the steps tried and whether the goal got nearer (goalProgress.ts).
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

/** A check that is due: the steps of a goal since the last one; `ask`: the numbers of the steps to compare. */
export interface IStepCheckDue {
	readonly item: number;
	readonly goal: IGoalRecord;
	/** The title of the piece worked on, when it is not the goal's own. */
	readonly piece?: string;
	/** The steps or the time without getting nearer are used up. */
	readonly limit?: boolean;
	/** The new approach the agent just decided for (its first call may have run already). */
	readonly turn?: string;
	readonly steps: readonly ICheckedStep[];
	readonly ask: readonly number[];
	/** The newest step it covers. */
	readonly to: number;
}

export interface IStepCheckReply {
	readonly steps: readonly { readonly step: number; readonly check: StepVerdict; readonly why: string }[];
	readonly approaches?: readonly ISaidApproach[];
	/** Whether the goal got nearer, and the step that shows it; undefined: not said. */
	readonly nearer?: { readonly yes: boolean; readonly step?: number };
}

/** The system prompt of the check (one model call, no tools). */
export const STEP_CHECK_SYSTEM_PROMPT = `You compare what an AI agent expected of its steps with what came back. Go by the results, not by the agent's words about them.
Reply with JSON only: {"steps":[{"step":<number>,"check":"met"|"partly"|"not","why":"<what the result shows, one line>"}],"approaches":[{"n":<number>,"what":"<the way of doing it, short>","outcome":"failed"|"works"|"open","why":"<what showed it, one line>","new_fact_step":<number or 0>}],"nearer":true|false,"nearer_step":<number or 0>}
Rules:
1. steps: the ones asked for. "met": the result shows what was expected. "not": it shows something else, or that it is missing. That a call ran without an error is not enough. An exit code above 0 can be what was expected. A result that does not tell: keep the agent's own check.
2. approaches: the different ways these steps tried to reach the goal, oldest first, again each time the work turned back to one. The same idea in other words is the same approach: use its number from the list; a new one gets the next number. Fixes of the agent's own edits belong to the approach they serve. "failed" only when a result showed that it does not work. new_fact_step: for one that had failed before, the step that found a new fact for it; that another approach failed is no such fact.
3. nearer: whether a result shows the goal's "done when" (or a real part of it) nearer than before these steps; nearer_step: that step. Repairing the agent's own mistakes is not nearer.
4. Write the lines in the language of the agent's words.`;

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
	const g = due.goal;
	const known = approachLines(g);
	return [
		'=== THE GOAL ===', `${oneLine(g.title, 300)}${g.doneWhen ? ` (done when: ${oneLine(g.doneWhen, 600)})` : ''}`,
		...(due.piece ? [`Worked on now: ${oneLine(due.piece, 300)}`] : []),
		`Before this check: ${spentText(g)}.`,
		'', '=== APPROACHES SO FAR ===', ...(known.length ? known : ['(none yet: start with number 1)']),
		'', '=== THE STEPS (oldest first) ===', ...checkedStepLines(due),
		...(due.turn ? ['', `The agent now decides for: ${oneLine(due.turn, 300)} (list it last, "open").`] : []),
		'', `${due.ask.length ? `Check step${due.ask.length === 1 ? '' : 's'} ${due.ask.join(', ')}` : 'No step to check ("steps": []); say the approaches and nearer'} now (JSON only).`
	].join('\n');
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
	const approaches = (Array.isArray(json.approaches) ? json.approaches : []).slice(0, 8).flatMap((a: { n?: unknown; what?: unknown; outcome?: unknown; why?: unknown; new_fact_step?: unknown } | undefined): ISaidApproach[] => {
		const outcome = text(a?.outcome).toLowerCase();
		const fact = Number(a?.new_fact_step);
		return text(a?.what) && (outcome === 'failed' || outcome === 'works' || outcome === 'open') ? [{ n: Number(a!.n) || 0, what: text(a!.what), outcome: outcome as ApproachOutcome, why: text(a!.why), ...(Number.isInteger(fact) && fact > 0 ? { evidenceStep: fact } : {}) }] : [];
	});
	const near = Number(json.nearer_step);
	return { steps, ...(approaches.length ? { approaches } : {}), ...(typeof json.nearer === 'boolean' ? { nearer: { yes: json.nearer, ...(Number.isInteger(near) && near > 0 ? { step: near } : {}) } } : {}) };
}
