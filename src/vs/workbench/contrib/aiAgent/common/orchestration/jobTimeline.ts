/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { applyDelivery } from '../deliveryState.js';
import { buildFinalEval, IIntentEntry, IIntentItem, IIntentStepEntry, IIntentTimeline, IntentItemState, isChangeTool, IStepDecision, ProgressLevel, StepVerdict } from '../intentPlan.js';
import { isSameFile } from '../fileProgress.js';
import { someNames } from '../restorePoints.js';
import { askedCounts } from './askedFor.js';
import { IJob, IJobAttempt, IJobStep, IJobTask, IJudgment, planSteps, ProgressClass, taskOf } from './jobModel.js';
import { actionWords, changedNames, decisionWords, expectedLines, isNotNeeded, notChecked, planWords, taskStateWords, wholeIds, withNames } from './jobText.js';
import { inOneLine } from './textParts.js';

/*
 * AI-07: a job as the timeline (IIntentTimeline, intentPlan.ts) that was there before the agent engine: the website, the
 * phone, the status of a run and saved records read it. Its items are the tasks, its entries the tool calls of the
 * Executors, each with the reason and the expectation of its step; the check, the progress and the decision come from the
 * judgment of the attempt. What the job does not know (what a call printed) is left out, never made up. The readers number
 * the tasks and never show our ids, so a text gets the names instead.
 */

/** The texts are saved with every run, so each is short; the whole ones are in the run log. */
const short = (text: string, max = 300) => {
	const t = text.replace(/\s+/g, ' ').trim();
	return t.length > max ? `${t.slice(0, max - 3)}...` : t;
};
const list = (lines: readonly string[], max = 300) => short(inOneLine(lines), max);

const LEVELS: Readonly<Record<ProgressClass, ProgressLevel>> = { progress: 'forward', partial: 'little', none: 'none', stagnation: 'none', regression: 'back', blocked: 'none' };

/** A text about the step `on` with names instead of ids. */
const named = (job: IJob, t: IJobTask | undefined, on: string | undefined, text: string) =>
	withNames(job, wholeIds(t, on, text), true).replace(/\bR\d+\b/g, id => {
		const asked = job.requirements.find(r => r.id === id);
		return asked ? `"${asked.title}"` : id;
	});

/** The tasks that were worked on: the parts at the place of the task they come from, then that one, when it has steps of its own (it puts the parts together). */
function workedOn(job: IJob, parent?: string): IJobTask[] {
	return job.tasks.filter(t => t.parent === parent).flatMap(t => {
		const parts = workedOn(job, t.id);
		return parts.length ? [...parts, ...(t.steps.length ? [t] : [])] : [t];
	});
}

function stateOf(job: IJob, t: IJobTask): IntentItemState {
	switch (t.state) {
		case 'completed': return t.output === 'answer' ? 'answered' : 'done';
		case 'failed': return 'failed';
		case 'cancelled': return isNotNeeded(t) ? 'done' : 'open';
		case 'analyzing': case 'running': return job.end ? 'open' : 'active';
		// it had begun, and waits now (for the user, for a free place, for the other tasks)
		default: return !job.end && (t.startedAt || t.blocker?.kind === 'aside') ? 'aside' : 'open';
	}
}

function itemOf(job: IJob, t: IJobTask, n: number): IIntentItem {
	const attempts = t.steps.flatMap(s => s.attempts);
	// (AI-43: what only changed while a command ran is not what the task did)
	const [own, unsure] = [false, true].map(u => t.files.filter(f => !!f.unsure === u).map(f => f.path));
	const changed = changedNames(attempts.flatMap(a => a.actions.flatMap(c => c.changed ?? []))).filter(n => !unsure.some(p => isSameFile(p, n)) || own.some(p => isSameFile(p, n)));
	const changes = changed.length ? changed : own;
	const passed = t.steps.flatMap(s => s.cases.filter(c => c.command && s.attempts.at(-1)?.check.some(r => r.id === c.id && r.got === 'pass')).map(c => short(c.command!, 160)));
	const why = named(job, t, undefined, taskStateWords(t).why ?? '');
	const report = attempts.at(-1)?.report?.text;
	let first = t.parent !== undefined ? taskOf(job, t.parent) : undefined;
	while (first?.parent !== undefined) {
		first = taskOf(job, first.parent);
	}
	const evidence = t.state === 'completed' ? t.result ?? report : t.state === 'failed' ? why : isNotNeeded(t) ? `Not needed: ${why}` : undefined;
	return {
		n, title: t.title, doneWhen: list(t.doneWhen, 600), output: t.output, state: stateOf(job, t),
		...(t.why ? { whyHere: short(named(job, t, undefined, t.why)) } : {}),
		...(evidence ? { evidence: short(named(job, t, undefined, evidence), 500) } : {}),
		made: { changes, checks: [...new Set(passed)], found: [] },
		// (a finished task that had nothing to change says why, in the words of its Executor)
		...(t.output === 'change' && !changes.length && (t.state === 'completed' || isNotNeeded(t)) ? { noChange: short((isNotNeeded(t) ? why : report) || 'its tests passed without a change') } : {}),
		...(first ? { first: { title: first.title, doneWhen: list(first.doneWhen, 600) } } : {})
	};
}

/** What the tests and the judgment say about an attempt; undefined: it was not judged, or nothing of it could be checked. */
function verdictOf(a: IJobAttempt): StepVerdict | undefined {
	const j = a.judgment;
	if (!j) {
		return undefined;
	}
	const passed = a.check.filter(r => r.got === 'pass').length;
	if (passed && passed === a.check.length) {
		return 'met';
	}
	if ((j.progress === 'progress' || j.progress === 'partial') && (passed || (!a.check.length && j.by !== 'rule'))) {
		return 'partly';
	}
	return j.decision !== 'continue' || a.check.some(r => r.got === 'fail') ? 'not' : undefined;
}

/** The decisions the timeline has a word for; "Wait" and "Give up" are lines of their own. */
function decisionOf(j: IJudgment, next: string): IStepDecision | undefined {
	switch (j.decision) {
		case 'continue': return { kind: 'continue' };
		case 'retry': case 'revise': return { kind: 'fix', why: short([decisionWords(j).label, next].filter(Boolean).join(': ')) };
		case 'replan': return { kind: 'change', ...(next ? { approach: short(next) } : {}) };
		default: return undefined;
	}
}

/** The calls of an attempt. `last`: the highest number of a call in the job. */
function stepEntries(job: IJob, t: IJobTask, s: IJobStep, a: IJobAttempt, reason: string, item: number, last: number): IIntentStepEntry[] {
	const j = a.judgment;
	const decision = j && decisionOf(j, named(job, t, s.id, j.next ?? ''));
	const verdict = verdictOf(a);
	const over = !!a.endedAt || !!job.end;
	let anchor = 0;
	return a.actions.map((c, i): IIntentStepEntry => {
		const state = c.state === 'running' && over ? 'failed' : c.state;
		const words = actionWords(c);
		const changed = c.changed?.length ? someNames(changedNames(c.changed)) : undefined;
		const why = c.why || (i ? undefined : reason);
		anchor = why ? c.no : anchor;
		const end = i === a.actions.length - 1;
		return {
			k: 'step', item, no: c.no, tool: c.tool, state,
			// (the readers take a step as not checked yet as long as no later one is there; other tasks go on meanwhile)
			step: j || over ? c.no : last,
			// the calls of an attempt serve one purpose: the first one, or one with a reason of its own, says it
			...(why ? { why: short(named(job, t, s.id, why)), expect: list(expectedLines(s)) } : { same: true, group: anchor }),
			act: short(words.charAt(0).toUpperCase() + words.slice(1), 200),
			...(isChangeTool(c.tool) || changed ? { change: true, target: short(c.on, 200) } : {}),
			...(state === 'running' ? {} : { got: short(changed ? `Changed ${changed}` : `${c.state === 'running' ? 'Interrupted' : state === 'ok' ? 'OK' : state === 'failed' ? 'Failed' : 'Not run'}: ${words}`) }),
			...(changed ? { made: 'change' as const, madeWhat: short(changed) } : {}),
			...(verdict ? { verdict } : {}),
			// the judgment is about the attempt: its last call has the words
			...(j ? { progress: { level: LEVELS[j.progress], ...(end ? {} : { auto: true }) } } : over ? { progress: { level: 'unknown' as const, why: 'it was interrupted', auto: true } } : {}),
			...(j && end ? { verdictWhy: short(named(job, t, s.id, j.why)), ...(decision ? { decision } : {}) } : {})
		};
	});
}

interface IPlaced {
	/** The number of the call it stands at. */
	readonly at: number;
	readonly entry: IIntentEntry;
}

function entriesOf(job: IJob, t: IJobTask, item: number, last: number): IPlaced[] {
	const out: IPlaced[] = [];
	let at = 0;
	let plan = t.plans[0]?.v ?? 1;
	let before: IJudgment | undefined;
	let asked: string | undefined;
	const note = (approach: string | undefined, why: string | undefined, more: { aside?: boolean; capped?: boolean; back?: 'return'; note?: 'wentBack' } = {}) =>
		out.push({ at, entry: { k: 'replan', item, approach: short(approach ?? '', 500), why: short(why ?? '', 500), ...more } });
	const plansTo = (v: number) => {
		for (const p of t.plans.filter(p => p.v > plan && p.v <= v)) {
			const { differs, why } = planWords(t, p);
			note(named(job, t, undefined, differs), named(job, t, undefined, why), before?.decision === 'block' ? { back: 'return' } : {});
			before = undefined;
			plan = p.v;
		}
	};
	// (the steps are in the order they were worked on)
	for (const s of t.steps) {
		plansTo(s.v);
		for (const a of s.attempts) {
			// (what the decision before asked for is the reason of a new try)
			const reason = before?.next && before.decision !== 'continue' ? named(job, t, asked, before.next) : s.why || s.title;
			for (const entry of stepEntries(job, t, s, a, reason, item, last)) {
				at = entry.no!;
				out.push({ at, entry });
			}
			before = a.judgment;
			asked = s.id;
			if (before?.keep === false) {
				note(undefined, 'the files are as they were before this attempt', { note: 'wentBack' });
			}
			if (before?.decision === 'block') {
				note(undefined, named(job, t, s.id, before.why), { aside: true });
			} else if (before?.decision === 'abort') {
				note(undefined, named(job, t, s.id, before.why), { capped: true });
			}
		}
	}
	const given = before?.decision;
	plansTo(Infinity);
	if (t.state === 'failed' && given !== 'abort') {
		note(undefined, named(job, t, undefined, taskStateWords(t).why ?? ''), { capped: true });
	} else if (t.state === 'completed') {
		out.push({ at, entry: { k: 'done', item, evidence: short(named(job, t, undefined, t.result ?? '')) } });
	}
	return out;
}

/** The timeline with the mark of these calls (CI-264: what they did and what came back is not shown or saved). */
export function withProtected(t: IIntentTimeline, calls: ReadonlySet<number>): IIntentTimeline {
	return calls.size ? { ...t, entries: t.entries.map(e => e.k === 'step' && e.no !== undefined && calls.has(e.no) ? { ...e, protected: true } : e) } : t;
}

/** Not a snapshot that lives: it is made anew from the job when somebody reads it. */
export function timelineOfJob(job: IJob): IIntentTimeline {
	const tasks = workedOn(job);
	const numbers = new Map(tasks.map((t, i) => [t.id, i + 1]));
	const last = tasks.reduce((n, t) => t.steps.reduce((m, s) => s.attempts.reduce((k, a) => a.actions.reduce((x, c) => Math.max(x, c.no), k), m), n), 0);
	const placed = tasks.flatMap((t, i) => entriesOf(job, t, i + 1, last));
	for (const t of job.tasks) {
		const parts = workedOn(job, t.id).map(p => numbers.get(p.id)!);
		if (parts.length) {
			placed.unshift({ at: 0, entry: { k: 'replan', item: parts[0], approach: '', why: '', split: parts, was: t.title } });
		}
	}
	const timeline: IIntentTimeline = {
		v: 1, items: tasks.map((t, i) => itemOf(job, t, i + 1)), order: tasks.map((_, i) => i + 1),
		// (the order of the calls over all tasks: a reader that asks for the new ones gets each of them once)
		entries: placed.sort((a, b) => a.at - b.at).map(x => x.entry), ...(job.end ? { ended: true, asked: askedCounts(job) } : {})
	};
	if (job.end) {
		timeline.final = buildFinalEval(timeline, undefined);
	}
	const open = (t: IJobTask) => t.state !== 'completed' && !isNotNeeded(t);
	applyDelivery(timeline, {
		unchecked: tasks.flatMap((t, i) => {
			const points = t.state === 'completed' ? planSteps(t).flatMap(s => notChecked(s).map(x => named(job, t, s.id, x))) : [];
			return points.length ? [{ n: i + 1, missing: list(points, 500), points: points.map(p => short(p, 500)) }] : [];
		}),
		// what the acceptance missed although every task for it is done (else the item of the task says it)
		leftOut: job.end && tasks.length ? job.requirements.filter(r => (r.state === 'partly' || r.state === 'not_met') && !tasks.some(t => t.serves.includes(r.id) && open(t))).map(r => short(named(job, undefined, undefined, r.missing || r.title))) : [],
		tests: []
	});
	return timeline;
}
