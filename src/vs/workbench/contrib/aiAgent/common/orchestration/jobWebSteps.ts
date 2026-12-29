/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { formatRunDuration } from '../../../workflowsManager/common/ticketRunHistory.js';
import { PROTECTED_NOT_RECORDED } from '../protectedRecord.js';
import { IWebNow, IWebStepResult, IWebStepRow, IWebSteps, IWebStepsRequest, MAX_PART_CHARS, MAX_ROW_TEXT, MAX_ROWS, WebResultState } from '../webSteps.js';
import { callPlaceWords, IPlacedCall, JobCalls } from './jobCalls.js';
import { beginningNow, jobNow, oneAiNow, replyWords, stepNow, stepsAtWork, testNow } from './atWork.js';
import { childrenOf, IJob, IJobAttempt, IJobStep, JobEvent, stepOf, stepOfId } from './jobModel.js';
import { repliesOf } from './repliesNow.js';
import { changeOf } from './attemptChange.js';
import { isNotChecked } from './askedFor.js';
import { actionWords, changedNames, checkSummary, decisionWords, failedAtLast, stepName, taskNow } from './jobText.js';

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
	/** When it began (ms). */
	readonly startedAt?: number;
	/** The numbers of the calls that touched a protected place: what they were made on never leaves this computer. */
	readonly protectedCalls: ReadonlySet<number>;
	/** Nobody has looked yet at what a call touches that has not ended: only its tool is said. */
	readonly hideOpen?: boolean;
	/** Of these calls (of `protectedCalls`) the reason is not said either: it may name the place in words nobody has looked for yet. */
	readonly noReason?: ReadonlySet<number>;
	/** The arguments and the result, from the log (nothing protected is in it); undefined: it is not there. */
	callText(no: number): Promise<string | undefined>;
}

/** Results sent again while a run goes on: tasks work at the same time, so the newest result may stand after an earlier call. */
const NEWEST_RESULTS = 10;

function resultState(a: IJobAttempt): WebResultState {
	const j = a.judgment;
	return !j ? 'interrupted' : j.decision === 'continue' ? 'done' : j.decision === 'abort' ? 'given_up' : j.decision === 'block' ? 'waiting'
		: j.progress === 'regression' || a.check.some(r => r.got === 'fail') ? 'failed' : 'unfinished';
}

/** UI-225: how each attempt that is over came out, the one that ended last at the end. */
function resultsOf({ job, events }: IWebJob, over: boolean): IWebStepResult[] {
	const calls = events.filter(e => e.e === 'action');
	/** An attempt without a call of its own (only the tests ran again) stands after what was called before it ended. */
	const before = (at: string | undefined) => calls.reduce((n, c) => !at || c.at <= at ? Math.max(n, c.no) : n, 0);
	const out: { readonly at: string; readonly result: IWebStepResult }[] = [];
	for (const { t, s } of job.tasks.flatMap(t => t.steps.map(s => ({ t, s })))) {
		const newest = t.steps.flatMap(x => x.attempts).sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0).at(-1);
		let after = 0;
		for (const a of s.attempts) {
			after = Math.max(after, a.actions.length ? Math.max(...a.actions.map(c => c.no)) : before(a.judgment?.at ?? a.endedAt));
			if (!a.judgment && !a.endedAt && !over) {
				continue;
			}
			const change = changeOf(s, a);
			const name = [stepName(job, s.id), `"${s.title}"`].filter(x => x).join(' ');
			// (the newest one says what the task does now)
			const now = a.judgment && a === newest && (t.state === 'blocked' || t.state === 'failed') ? taskNow(job, t) : undefined;
			const next = now ? now.group === 'retry' || now.group === 'failed' ? now.second : now.label : a.judgment && `Next: ${decisionWords(a.judgment).label}`;
			out.push({
				at: a.judgment?.at ?? a.endedAt ?? '',
				result: { id: `${s.id}/a${a.n}`, after, state: now?.group === 'failed' ? 'given_up' : now?.group === 'retry' ? 'retry' : a === s.attempts.at(-1) && failedAtLast(s).length ? 'unfinished' : resultState(a), ...(s.state === 'unproven' && a === s.attempts.at(-1) && !failedAtLast(s).length ? { conditional: true as const, ...(over && isNotChecked(job) ? { notChecked: true as const } : {}) } : {}), ...(change ? { change: change.line } : {}), text: `${name}, attempt ${a.n}: ${[a.check.length ? checkSummary(a) : 'no test was run', next].filter(x => x).join('. ')}` }
			});
		}
	}
	return out.sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0).map(x => x.result);
}

/** UI-234: what goes on now, a line for each step that is worked on. */
function nowOf({ job, events, startedAt, protectedCalls, hideOpen }: IWebJob, at: number): IWebNow[] {
	const line = (place: string, words: string, since: number | undefined, what?: string): IWebNow => {
		const text = place ? `${place}: ${words}` : words.charAt(0).toUpperCase() + words.slice(1);
		return { text, ...(since === undefined ? {} : { ms: Math.max(0, at - since) }), ...(what ? { what } : {}) };
	};
	const replies = repliesOf(job);
	const one = oneAiNow(job, events, replies, startedAt, no => protectedCalls.has(no) || !!hideOpen);
	if (one) {
		return [line('', [one.step, one.words, one.place].filter(x => x).join(' \u00b7 '), one.since)];
	}
	const whole = beginningNow(job, events, startedAt) ?? jobNow(job, events);
	const several = job.tasks.length > 1;
	const planning = job.tasks.filter(t => t.state === 'analyzing' && !childrenOf(job, t.id).length)
		.map(t => line(several ? t.id : '', 'planning', Date.parse(events.findLast(e => e.e === 'task_state' && e.task === t.id)?.at ?? t.at)));
	return [
		...(whole ? [line('', whole.words, whole.since)] : []),
		...planning,
		...stepsAtWork(job).map(({ step }) => {
			const test = testNow(job, step);
			const now = stepNow(job, step, replies);
			const reply = now.words === 'working' || test ? undefined : replies.of('executor', step.id);
			return line(stepName(job, step.id), reply && now.since === reply.since ? replyWords(reply, true) : now.words, now.since ?? callSince(step, events), test && caseWords(job, test.id));
		})
	];
}

/** Since when the call runs that a step waits for. */
function callSince(step: IJobStep, events: readonly JobEvent[]): number | undefined {
	const open = step.attempts.at(-1)?.actions.find(c => c.state === 'running');
	const began = open && events.findLast(e => e.e === 'action' && e.no === open.no);
	return began && Date.parse(began.at);
}

const caseWords = (job: IJob, id: string) => stepOf(job, stepOfId(id))?.cases.find(c => c.id === id)?.what;

/** UI-225: the title of a call on a file: on a narrow screen a whole path hides the name of the file (the opened step has all of it). Only takes away, so it is for text that was made safe. */
export function shortTitle(text: string, tool: string): string {
	return /(_|^)(file|folder)$/.test(tool) ? text.replace(/ (?:\/|[A-Za-z]:[\\/])[^\n]*?([^\\/\n]+[\\/][^\\/\n]+[\\/]?)$/, ' .../$1') : text;
}

/** `safe`: for every text that leaves this computer. */
export async function webStepsOfJob(w: IWebJob, request: IWebStepsRequest, safe: (text: string) => string | Promise<string>): Promise<IWebSteps> {
	const all = new JobCalls();
	w.events.forEach(ev => all.add(ev));
	const calls = all.all();
	const over = !w.running || !!w.job.end;
	const now = over || request.full || request.step !== undefined ? undefined : await Promise.all(nowOf(w, Date.now()).map(async n => ({ ...n, text: await safe(n.text), ...(n.what ? { what: await safe(n.what) } : {}) })));
	const base = { total: calls.length, running: w.running, ...(now ? { now } : {}) };
	if (request.now) {
		return base;
	}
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
			...(call.why && !w.noReason?.has(call.no) ? [`Reason: ${call.why}`] : []),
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
		no: c.call.no, state: stateOf(c), text: cut(shortTitle(await safe(words(c)), c.call.tool)), tool: c.call.tool, place: cut(await safe(callPlaceWords(w.job, c)))
	})));
	const first = from ? calls[from]?.call.no ?? Infinity : 0;
	const last = end < calls.length ? calls[end].call.no : Infinity;
	const ended = resultsOf(w, over);
	const results = await Promise.all(ended.filter((r, i) => r.after >= first && r.after < last || (last === Infinity && i >= ended.length - NEWEST_RESULTS)).map(async r => ({ ...r, text: cut(await safe(r.text)) })));
	return { ...base, rows, results, ...(end < calls.length ? { next: end } : {}) };
}
