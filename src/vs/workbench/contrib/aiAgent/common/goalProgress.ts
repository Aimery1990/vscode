/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { failureLines, failureStopMessage, FAILURE_STOP_AT, IFailureRecord, mapFailures, readFailures } from './sameFailure.js';

/*
 * CI-255: what was tried for a goal, and whether it gets nearer, for the whole run.
 *
 * Real case (2026-12-23): 2 hours on loading a PDF library: script tag, blob worker, fetch + eval, module script, and then
 * script tag and eval again after both had failed for a known reason. Why nothing stopped it:
 * - every edit of a file gave the item its changes of approach back, and counted as new for the calls in a row;
 * - "edit: met, run: not, edit: met, run: not" never has two "not" in a row;
 * - a split gave the pieces new counts and no history, and the first piece took the place of the item's title;
 * - what was tried was kept as single steps (the newest 30), and the model got it only in a second round.
 *
 * So the unit here is the goal: an item of the first plan with all pieces it is split into. Its first title and done-when,
 * the approaches with their outcomes, the causes found and the counts belong to the goal; a rename, a split, an edit or
 * Continue changes none of them. Only a step that brings the goal nearer to its first done-when starts the counts again
 * (the check of stepCheck.ts names that step, and the step must be there and must not have failed).
 * - Back at an approach that failed, without a new fact: the agent first finds out why it failed (a small check), then it
 *   may change the work again. A second time changes the strategy.
 * - No nearer for GOAL_STEPS steps or GOAL_MS: a changed strategy; the next time the goal is set aside and the others come
 *   first; back at it the same once more; then it could not be finished. A goal that got nearer in its last window gets a
 *   longer one: long runs that move are asked less and less.
 */

export type ApproachOutcome = 'failed' | 'works' | 'open';

export interface IApproach {
	readonly n: number;
	what: string;
	outcome: ApproachOutcome;
	why?: string;
	/** How often the work turned to it. */
	tries: number;
	/** The newest step when it failed (this run). */
	failedAt?: number;
	/** The cause of its failure was found since: it may be tried again once. */
	retry?: boolean;
}

export interface IGoalRecord {
	/** The number of its item in the first plan. */
	readonly n: number;
	readonly title: string;
	readonly doneWhen: string;
	approaches: IApproach[];
	/** Why approaches failed, as found by a check. */
	causes: string[];
	/** Steps and working time since the goal last got nearer (or since the last change of strategy). */
	steps: number;
	ms: number;
	/** The limits are this many times as long (it got nearer in its last window). */
	stretch: number;
	/** Changes of strategy since it got nearer; returns to a failed approach since the last one. */
	misses: number;
	circles: number;
	/** CI-269: the same failures its results showed, counted by code (sameFailure.ts); only what the results show ends a count. */
	failures?: IFailureRecord[];
	/** Back at this failed approach (or, CI-269, the same failure again: `failure`): its cause has to be found first (`since`: the newest step then). */
	cause?: { readonly approach?: number; readonly failure?: true; since: number; refused: number; diagnosed: number };
}

/** Steps for one goal without getting nearer before the strategy changes. An edit, compile, fix, run cycle takes 4 to 6. */
export const GOAL_STEPS = 40;
/** The same in working time: a slow local model or long builds need fewer steps for a long wait. */
export const GOAL_MS = 30 * 60 * 1000;
/** The time alone counts only after this many steps (one long test run is no circle). */
const GOAL_MS_MIN_STEPS = 8;
const MAX_STRETCH = 4;
/** One step counts at most this much time (the run may wait hours for the user's permission). */
const MAX_STEP_MS = 10 * 60 * 1000;
const MAX_APPROACHES = 20;
const MAX_CAUSES = 10;
const MAX_TEXT = 200;
/** Changes refused in a row while the cause is missing, and changes made only to find it. */
export const MAX_CAUSE_REFUSALS = 3;
export const MAX_DIAGNOSE_CHANGES = 4;

const oneLine = (t: string, max = MAX_TEXT) => { const s = t.replace(/\s+/g, ' ').trim(); return s.length > max ? `${s.slice(0, max - 3)}...` : s; };

export function newGoal(n: number, title: string, doneWhen: string): IGoalRecord {
	return { n, title, doneWhen, approaches: [], causes: [], steps: 0, ms: 0, stretch: 1, misses: 0, circles: 0 };
}

export function countStep(g: IGoalRecord, ms: number): void {
	g.steps++;
	g.ms += Math.min(MAX_STEP_MS, Math.max(0, ms));
}

export function goalLimitReached(g: IGoalRecord): boolean {
	return g.steps >= GOAL_STEPS * g.stretch || (g.ms >= GOAL_MS * g.stretch && g.steps >= GOAL_MS_MIN_STEPS);
}

/** "no nearer to its goal after 41 steps and 35 minutes" */
export function spentText(g: IGoalRecord): string {
	const minutes = Math.round(g.ms / 60000);
	return `no nearer to its goal after ${g.steps} step${g.steps === 1 ? '' : 's'}${minutes ? ` and ${minutes} minute${minutes === 1 ? '' : 's'}` : ''}`;
}

/** The goal got nearer: every count starts again. `atLimit`: in the window that just ended, so the next one is longer. */
export function gotNearer(g: IGoalRecord, atLimit: boolean): void {
	g.steps = g.ms = g.misses = g.circles = 0;
	if (!g.cause?.failure) {
		delete g.cause;
	}
	if (atLimit) {
		g.stretch = Math.min(MAX_STRETCH, g.stretch * 2);
	}
}

/** One approach as the check names it: `n` a known number, or the next one for a new approach. */
export interface ISaidApproach {
	readonly n: number;
	readonly what: string;
	readonly outcome: ApproachOutcome;
	readonly why: string;
	/** The step with a new fact that speaks for a failed approach. */
	readonly evidenceStep?: number;
}

/**
 * Takes the approaches of a check (oldest first). `isEvidence`: whether a step really brought a result after the
 * approach failed; `changedSince`: whether the work was changed since a step (looking into a failure is no return to it),
 * or the agent just decided for another approach. Returns the failed approach the work went back to without a new fact, and whether one failed now.
 */
export function takeApproaches(g: IGoalRecord, said: readonly ISaidApproach[], at: number, isEvidence: (step: number, after: number) => boolean, changedSince: (step: number) => boolean): { back?: IApproach; newlyFailed: boolean } {
	let back: IApproach | undefined;
	let newlyFailed = false;
	for (const [i, s] of said.entries()) {
		if (i > 0 && s.n === said[i - 1].n) {
			continue;
		}
		const known = g.approaches.find(a => a.n === s.n) ?? g.approaches.find(a => a.what.toLowerCase() === oneLine(s.what).toLowerCase());
		if (!known) {
			g.approaches.push({ n: Math.max(0, ...g.approaches.map(a => a.n)) + 1, what: oneLine(s.what), outcome: s.outcome, ...(s.why ? { why: oneLine(s.why) } : {}), tries: 1, ...(s.outcome === 'failed' ? { failedAt: at } : {}) });
			newlyFailed ||= s.outcome === 'failed';
			continue;
		}
		const failed = known.outcome === 'failed';
		const mayRetry = !!known.retry || (s.evidenceStep !== undefined && isEvidence(s.evidenceStep, known.failedAt ?? 0));
		if (failed && !mayRetry && s.outcome !== 'works') {
			// the first of several is what the work just left
			if ((i > 0 || said.length === 1) && changedSince(known.failedAt ?? 0)) {
				known.tries++;
				back = known;
			}
			continue;
		}
		known.tries++;
		delete known.retry;
		known.outcome = s.outcome;
		if (s.why) {
			known.why = oneLine(s.why);
		}
		if (s.outcome === 'failed') {
			known.failedAt = at;
			newlyFailed ||= !failed;
		}
	}
	while (g.approaches.length > MAX_APPROACHES) {
		// an open one says the least
		const open = g.approaches.findIndex(a => a.outcome === 'open');
		g.approaches.splice(open >= 0 ? open : 0, 1);
	}
	return { ...(back ? { back } : {}), newlyFailed };
}

export function addCause(g: IGoalRecord, cause: string, step: number): void {
	// the step is named once: the one that really shows it, which is not always the number the model gave
	g.causes.push(`${oneLine(cause.replace(/[\s,;(]*\bshown by step\s*#?\d+[\s.)]*$/i, ''))} (step ${step})`);
	g.causes.splice(0, Math.max(0, g.causes.length - MAX_CAUSES));
	const a = g.approaches.find(x => x.n === g.cause?.approach);
	if (a) {
		a.retry = true;
	}
	delete g.cause;
}

const OUTCOME: Readonly<Record<ApproachOutcome, string>> = { failed: 'failed', works: 'works', open: 'not decided yet' };

/** The approaches and causes, one line each ("1. script tag: failed (nothing was defined), tried 2 times"). */
export function approachLines(g: IGoalRecord): string[] {
	return [
		...g.approaches.map(a => `${a.n}. ${a.what}: ${OUTCOME[a.outcome]}${a.why ? ` (${a.why})` : ''}${a.tries > 1 ? `, tried ${a.tries} times` : ''}`),
		...g.causes.map(c => `Cause found: ${c}`),
		...failureLines(g.failures)
	];
}

/** What was tried for the goal, for the model (empty: nothing yet). */
export function approachesText(g: IGoalRecord): string {
	const lines = approachLines(g);
	return lines.length ? `Tried so far for "${oneLine(g.title, 120)}":\n${lines.join('\n')}` : '';
}

/** CI-269: the failure whose cause has to be found: the newest one that came often enough. */
export function failureToExplain(g: IGoalRecord): IFailureRecord | undefined {
	return (g.failures ?? []).filter(r => r.times >= FAILURE_STOP_AT && !r.causeShown).sort((a, b) => (b.seen.at(-1)?.no ?? 0) - (a.seen.at(-1)?.no ?? 0))[0];
}

/** What has to be done first for the goal (a new conversation gets it again). */
export function causeWantedText(g: IGoalRecord): string | undefined {
	const failure = g.cause?.failure ? failureToExplain(g) : undefined;
	const back = g.approaches.find(a => a.n === g.cause?.approach);
	return failure ? failureStopMessage(failure, c => c) : back ? findCauseMessage(g, back) : undefined;
}

/** Back at a failed approach: what the model has to do first. */
export function findCauseMessage(g: IGoalRecord, back: IApproach): string {
	return `STOP: FIND THE CAUSE FIRST. You are back at an approach that already failed: ${back.what}${back.why ? ` (${back.why})` : ''}. No new fact speaks for it. Before the next change, find out why it failed: run or read one small thing that shows it. If that check needs a change, send last_decision "diagnose: <what it will show>" with it. Then send last_decision "cause: <the cause>, shown by step <n>" and go on with what follows from it.\n${approachesText(g)}`;
}

export function causeMissingMessage(g: IGoalRecord, noCheckYet: boolean): string {
	const a = g.approaches.find(x => x.n === g.cause?.approach);
	return `Not run: ${noCheckYet ? 'no step since then shows a cause.' : `the cause of the failure of "${a?.what ?? 'this approach'}" is not known yet.`} First run or read one small thing that shows it (a change only for that check: last_decision "diagnose: <what it will show>"), then send last_decision "cause: <the cause>, shown by step <n>" with this change.`;
}

const num = (v: unknown, max = Number.MAX_SAFE_INTEGER) => Math.min(max, Math.max(0, Math.floor(Number(v)) || 0));
const str = (v: unknown) => typeof v === 'string' ? oneLine(v) : '';

/** Saved goals (Continue); step numbers start again in every round of a run. */
export function readGoals(value: unknown): IGoalRecord[] | undefined {
	if (!Array.isArray(value)) {
		return undefined;
	}
	const goals = (value as Partial<IGoalRecord>[]).filter(g => !!g && typeof g.title === 'string' && Number.isInteger(g.n)).map((g): IGoalRecord => ({
		n: g.n!, title: g.title!, doneWhen: typeof g.doneWhen === 'string' ? g.doneWhen : '',
		approaches: (Array.isArray(g.approaches) ? g.approaches : []).filter(a => !!a && !!str(a.what) && Number.isInteger(a.n)).slice(-MAX_APPROACHES).map(a => ({
			n: a.n, what: str(a.what), outcome: a.outcome === 'failed' || a.outcome === 'works' ? a.outcome : 'open', ...(str(a.why) ? { why: str(a.why) } : {}), tries: Math.max(1, num(a.tries)), ...(a.retry ? { retry: true } : {})
		})),
		causes: (Array.isArray(g.causes) ? g.causes : []).map(str).filter(Boolean).slice(-MAX_CAUSES),
		steps: num(g.steps), ms: num(g.ms), stretch: Math.max(1, num(g.stretch, MAX_STRETCH)), misses: num(g.misses), circles: num(g.circles),
		...(readFailures(g.failures).length ? { failures: readFailures(g.failures) } : {}),
		...(g.cause && (Number.isInteger(g.cause.approach) || g.cause.failure) ? { cause: { ...(Number.isInteger(g.cause.approach) ? { approach: g.cause.approach } : {}), ...(g.cause.failure ? { failure: true as const } : {}), since: 0, refused: 0, diagnosed: num(g.cause.diagnosed) } } : {})
	}));
	goals.forEach(g => { if (!g.approaches.some(a => a.n === g.cause?.approach) && !(g.cause?.failure && failureToExplain(g))) { delete g.cause; } });
	return goals.length ? goals : undefined;
}

/** A copy with `f` applied to its texts (secrets are masked before it is saved). */
export function mapGoals(goals: readonly IGoalRecord[], f: (text: string) => string): IGoalRecord[] {
	return goals.map(g => ({ ...g, title: f(g.title), doneWhen: f(g.doneWhen), approaches: g.approaches.map(a => ({ ...a, what: f(a.what), ...(a.why ? { why: f(a.why) } : {}) })), causes: g.causes.map(f), ...(g.failures ? { failures: mapFailures(g.failures, f) } : {}), ...(g.cause ? { cause: { ...g.cause } } : {}) }));
}
