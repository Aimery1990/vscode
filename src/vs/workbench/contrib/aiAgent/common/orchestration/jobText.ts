/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { formatAbsoluteRunTime, formatClockTime, formatRunDuration } from '../../../workflowsManager/common/ticketRunHistory.js';
import { DONE_CONDITIONALLY, NOT_CHECKED } from '../deliveryState.js';
import { someNames } from '../restorePoints.js';
import { AttemptStart, BlockedKind, CaseResult, childrenOf, countedCases, currentAttempt, FailureCause, FINISHED_STEPS, ICaseOutcome, IJob, IJobAction, IJobAttempt, IJobCase, IJobFile, IJobNeed, IJobPlan, IJobRequirement, IJobStep, IJobTask, IJudgment, isEnded, ITokenUse, JOB_ROLES, jobCounts, JobEnd, JobEvent, JobPhase, JobRole, leafTasks, outcomeOf, planSteps, ProgressClass, RequirementState, ROLE_STOPPED, stepOf, stepOfId, taskOf, taskOfId, TaskState, totalUse } from './jobModel.js';
import { casesToRun, decidingNow, listOf, readingNow, testNow } from './atWork.js';
import { isNotChecked } from './askedFor.js';
import { changeOf } from './attemptChange.js';
import { caseInWords } from './caseWords.js';
import { changeTheSame, mayRunTogether, tasksThatGoOn } from './jobGraph.js';
import { UP_TO_THE_REQUEST, withoutQuestion } from './testResults.js';
import { inOneLine } from './textParts.js';

/*
 * AI-07: every word the user reads about a job: the names of states, results and decisions, the eight fields of a step,
 * one line per event for the history, what is still open, and the whole job as plain text (Copy). The screen, the readable
 * run log, the timeline of the older readers and the final answer take their words from here, so a thing has one name
 * everywhere. Every fact in a sentence comes from the job; what is not there yet is said, never guessed.
 */

// ----- names -----

export const TASK_STATE_LABELS: Readonly<Record<TaskState, string>> = {
	draft: 'Planned', analyzing: 'Analyzing', blocked: 'Waiting', ready: 'Ready', queued: 'In line', running: 'Running', completed: 'Done', failed: 'Failed', cancelled: 'Cancelled'
};

export const TASK_GROUP_LABELS: Readonly<Record<TaskGroup, string>> = { ...TASK_STATE_LABELS, retry: 'Retry later', not_done: 'Not done', conditional: DONE_CONDITIONALLY, not_checked: NOT_CHECKED, partly: 'Failed' };

export const CASE_RESULT_LABELS: Readonly<Record<CaseResult, string>> = { pass: 'Passed', fail: 'Failed', unclear: 'Not clear', not_run: 'Not tested' };

export const ROLE_LABELS: Readonly<Record<JobRole, string>> = { planner: 'Planner', executor: 'Executor', verifier: 'Verifier', judge: 'Judge', writer: 'Writer' };

/** How an attempt began. */
export const ATTEMPT_LABELS: Readonly<Record<AttemptStart, string>> = {
	first: 'First try', retry: 'Tried again', more: 'Went on working', recheck: 'Only tested again', resume: 'Taken up again'
};

export const CAUSE_LABELS: Readonly<Record<FailureCause, string>> = {
	executor: 'the work is wrong or not finished', verifier: 'a test was wrong', planning: 'the plan did not lead to the goal', context: 'something was not known',
	dependency: 'something of another task is missing', environment: 'something outside is missing (a program, a right, a service)'
};

/** The Executor says that it cannot go on. */
const BLOCKED_WORDS: Readonly<Record<BlockedKind, string>> = {
	user: 'It cannot go on without you', dependency: 'It cannot go on without another task', environment: 'It cannot go on, something outside is missing', impossible: 'It says that this cannot be done'
};
const REQUIREMENT_LABELS: Readonly<Record<RequirementState, string>> = { open: 'Open', met: 'Met', partly: 'Partly met', not_met: 'Not met', dropped: 'No longer wanted' };
const PROGRESS_LABELS: Readonly<Record<ProgressClass, string>> = {
	progress: 'Good progress', partial: 'Some progress', none: 'No progress', stagnation: 'No progress, again', regression: 'Something that worked is broken now', blocked: 'Cannot go on'
};
const PHASE_LABELS: Readonly<Record<JobPhase, string>> = { planning: 'Planning', working: 'Working', accepting: 'Final check', writing: 'Writing the answer', ended: 'Ended' };
const END_LABELS: Readonly<Record<JobEnd, string>> = { done: 'Done', not_done: 'Goal not reached', stopped: 'Stopped', error: 'Failed' };

const oneLine = (t: string) => t.replace(/\s+/g, ' ').trim();
const clip = (t: string, max: number) => t.length > max ? `${t.slice(0, max - 3)}...` : t;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** With a mark at its end, so that another sentence can follow. */
const sentence = (t: string) => /[.!?\u3002\uff01\uff1f]["')]?$/.test(oneLine(t)) ? oneLine(t) : `${oneLine(t)}.`;
const sentences = (...parts: readonly (string | undefined)[]) => parts.filter((p): p is string => !!p?.trim()).map(sentence).join(' ');

export interface IWords {
	readonly label: string;
	readonly why?: string;
}

const words = (label: string, why: string | undefined): IWords => why?.trim() ? { label, why } : { label };

/** It ended by itself, and something of it could not be judged: the same words as in the head of the card (`runShortfall`). */
export const isDoneConditionally = (job: IJob) => job.end?.state === 'done' && job.tasks.some(t => t.state === 'completed' && planSteps(t).some(s => notChecked(s).length > 0));

/** UI-257: `conditional`, or `not_checked` when that is more than half of what the user asked for. */
const notAllChecked = (job: IJob) => isNotChecked(job) ? 'not_checked' : 'conditional';

export function jobStateWords(job: IJob): IWords {
	return isDoneConditionally(job) ? words(TASK_GROUP_LABELS[notAllChecked(job)], job.end!.why) : job.end ? words(END_LABELS[job.end.state], job.end.why) : { label: PHASE_LABELS[job.phase] };
}

const REQUIREMENT_NOW: Readonly<Record<NonNullable<IJobRequirement['now']>, string>> = { correcting: 'Being corrected', not_checked: 'Not checked' };
/** UI-245: an open one says why it is open: that is no fault of the work. */
const requirementLabel = (r: Pick<IJobRequirement, 'state' | 'now'>) => r.state === 'open' && r.now ? REQUIREMENT_NOW[r.now] : REQUIREMENT_LABELS[r.state];

export function requirementWords(r: IJobRequirement): IWords {
	return words(requirementLabel(r), sentences(r.why, r.missing && `Missing: ${r.missing}`));
}

const NOT_NEEDED = /^not needed\b[:.,\s]*/i;

export function taskStateWords(t: IJobTask): IWords {
	const why = wholeIds(t, decidedLast(t), t.stateWhy || (t.state === 'blocked' ? t.blocker?.what : undefined) || '');
	const unchecked = t.state === 'completed' ? planSteps(t).flatMap(notChecked) : [];
	if (unchecked.length) {
		return words(TASK_GROUP_LABELS[planSteps(t).some(s => failedAtLast(s).length) ? 'partly' : 'conditional'], inOneLine(unchecked));
	}
	return isNotNeeded(t) ? words('Not needed', why.replace(NOT_NEEDED, '')) : words(TASK_STATE_LABELS[t.state], why);
}

/** UI-226: where the user finds a task: its state; `retry`: it was tried without success and is tried again when the other tasks are done; `not_done`: nobody tried it, because what it needs was not finished; `conditional` (UI-229): done, everything that could be checked passed, but something could not be judged; `not_checked` (UI-257): the same, and more than half of what the user asked for could not be checked in this run; `partly` (AI-64): it was tried often enough and taken, and a test of it did not pass. */
export type TaskGroup = TaskState | 'retry' | 'not_done' | 'conditional' | 'not_checked' | 'partly';

export interface ITaskNow extends IWords {
	readonly group: TaskGroup;
	/** The second and last short line of a state: "Tried 5 times · after T3, T5". */
	readonly second?: string;
	/** What it waits for in whole sentences: for the details and the tooltip. */
	readonly detail?: string;
	/** UI-229: what could not be judged, each with its reason (`detail` says how many). */
	readonly open?: readonly string[];
	/** It waits for an answer of the user. */
	readonly asks?: boolean;
}

/** A line that may end with the ids of tasks, in `max` characters: as many ids as there is room for, never half of one. */
export function fitTasks(line: string, max: number): string {
	let text = line;
	while (text.length + (text === line ? 0 : 3) > max && /, T[\d.]+$/.test(text)) {
		text = text.slice(0, text.lastIndexOf(', '));
	}
	return text === line ? line : `${text}...`;
}

/** "Waits for T1 and T3": the label says that already. */
const SAYS_ONLY_WHAT_FOR = /^waits for (its turn|(T[\d.]+(, | and )?)+)\.?$/i;

const TASK_ENDS_BADLY: readonly TaskState[] = ['failed', 'cancelled'];

/** How often a task was tried: the attempts the steps show, of all of its plans, without the steps that were finished. */
const triesOf = (t: IJobTask) => t.steps.filter(s => !FINISHED_STEPS.includes(s.state)).reduce((n, s) => n + s.attempts.length, 0);

/** What did not pass in the last attempt: the tests, or what was said about it. */
export function notPassed(job: IJob, t: IJobTask): string[] {
	const last = t.steps.flatMap(s => s.attempts).filter(a => a.judgment || a.check.length).sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0).at(-1);
	const failed = (last?.check ?? []).filter(r => r.got === 'fail').map(r => sentence(`${caseOf(job, r.id)?.what ?? r.id}${r.why ? `: ${oneLine(r.why)}` : ''}`));
	const why = last?.judgment?.why || t.blocker?.what || t.stateWhy;
	return failed.length ? failed : why ? [why] : [];
}

/** UI-226: what a task is doing, or what exactly it waits for: the same words in the graph, the tree, the list, the texts and on the phone. The state of the engine stays as it is. `live`: the job goes on now. */
export function taskNow(job: IJob, t: IJobTask, live = !job.end): ITaskNow {
	const said = taskStateWords(t);
	const now = (label: string, more: Partial<ITaskNow> = {}): ITaskNow => ({ label, group: t.state, ...more });
	const ids = (names: readonly string[]) => names.join(', ');
	if (t.state === 'running' || t.state === 'analyzing') {
		return { ...now(live ? said.label : 'Interrupted', t.secondRound ? { second: 'Second round' } : {}), ...(said.why ? { why: said.why } : {}) };
	}
	if (live && t.startNow) {
		return now('Starting', { group: 'ready' });
	}
	if (t.state === 'queued') {
		const beside = job.tasks.find(o => o !== t && ['running', 'analyzing', 'ready'].includes(o.state) && !childrenOf(job, o.id).length && !mayRunTogether(t, o));
		return beside ? now(`Waiting for ${beside.id}`, { detail: changeTheSame(t, beside) ? `${beside.id} changes the same file.` : `It is not known yet whether ${beside.id} changes the same files.` })
			: now(said.label, said.why && !SAYS_ONLY_WHAT_FOR.test(said.why) ? { detail: said.why } : {});
	}
	const tries = triesOf(t);
	const tried = tries ? `tried ${tries === 1 ? 'once' : `${tries} times`}` : '';
	const failed = () => now([TASK_STATE_LABELS.failed, tried].filter(x => x).join(' \u00b7 '), { group: 'failed', ...(said.why ? { detail: said.why } : {}) });
	const badly = [...new Set(t.needs.filter(n => TASK_ENDS_BADLY.includes(taskOf(job, n.on)?.state ?? 'draft') && n.state !== 'met' && n.kind !== 'logical').map(n => n.on))];
	const notInThisRun = (on: readonly string[]) => `It is not done in this run: it needs ${listOf(on)}, which ${on.length > 1 ? 'were' : 'was'} not finished.`;
	if (t.state === 'failed') {
		return !tries && badly.length ? now(TASK_GROUP_LABELS.not_done, { group: 'not_done', detail: notInThisRun(badly) }) : failed();
	}
	const { passed, open: unjudged } = judgedOf(t);
	if (unjudged.length) {
		const all = passed + unjudged.length;
		const failed = planSteps(t).some(s => failedAtLast(s).length);
		const group = failed ? 'partly' : notAllChecked(job);
		return now(TASK_GROUP_LABELS[group], { group, detail: `${passed} of ${plural(all, 'check')} passed. ${unjudged.length} ${failed ? 'did not pass or could not be judged' : 'could not be judged'}:`, open: unjudged });
	}
	if (t.state !== 'blocked') {
		return { ...now(said.label), ...(said.why ? { why: said.why } : {}) };
	}
	if (t.blocker?.kind === 'user') {
		return now('Waiting for your answer', { asks: true, detail: job.questions.find(q => q.id === t.blocker!.question)?.question ?? t.blocker.what });
	}
	if (t.blocker) {
		if (t.secondRound) {
			return failed();
		}
		const others = live ? tasksThatGoOn(job).filter(o => o !== t).map(o => o.id) : [];
		const second = [tried, others.length ? `after ${ids(others)}` : ''].filter(x => x).join(' \u00b7 ');
		return now(TASK_GROUP_LABELS.retry, {
			group: 'retry', ...(second ? { second: second.charAt(0).toUpperCase() + second.slice(1) } : {}),
			detail: !live ? 'It was set aside. The run is not going on now.' : others.length ? `It is tried again in another way when ${listOf(others)} ${others.length > 1 ? 'have' : 'has'} ended.` : 'It is tried again in another way now.'
		});
	}
	if (badly.length) {
		return now(`Waiting for ${ids(badly)}`, { detail: notInThisRun(badly) });
	}
	const open = t.needs.filter(n => n.state === 'open');
	// (what it needs is there, but is being corrected)
	const waited = [...new Set(open.flatMap(n => taskOf(job, n.on)?.state === 'completed' ? job.tasks.filter(o => o.repairs === n.on && !isEnded(o)).map(o => o.id) : [n.on]))];
	const on = waited.length ? waited : childrenOf(job, t.id).filter(p => !isEnded(p)).map(p => p.id);
	if (!on.length) {
		return now(said.label, said.why && !SAYS_ONLY_WHAT_FOR.test(said.why) ? { detail: said.why } : {});
	}
	const lost = open.filter(n => n.kind !== 'logical' && taskOf(job, n.on)?.state === 'blocked' && taskOf(job, n.on)!.blocker && taskNow(job, taskOf(job, n.on)!, live).group === 'failed').map(n => n.on);
	return now(`Waiting for ${ids(on)}`, lost.length ? { detail: notInThisRun([...new Set(lost)]) } : said.why && !SAYS_ONLY_WHAT_FOR.test(said.why) ? { detail: said.why } : {});
}

/** Why a task is in its state, as a line of a text. */
export const taskReason = (now: ITaskNow): string[] => now.open ? [now.detail!, ...now.open.map(x => `- ${x}`)] : now.detail ? [now.second ? `${now.second}. ${now.detail}` : now.detail] : stateLine(now);

/** The condition for the task does not hold, so nothing is missing without it. */
export function isNotNeeded(t: IJobTask): boolean {
	return t.state === 'cancelled' && NOT_NEEDED.test(t.stateWhy ?? '');
}

/** The reason of a state as a line ("Waits for T2" says the state itself). */
export function stateLine(w: IWords): string[] {
	return w.why ? [/^waits\b/i.test(w.why) ? w.why : `${w.label}: ${w.why}`] : [];
}

export function progressWords(p: ProgressClass): string {
	return PROGRESS_LABELS[p];
}

export function decisionWords(j: IJudgment): { readonly label: string; readonly by: string } {
	const label = {
		continue: 'Go on', retry: 'Try again', revise: j.causes.includes('verifier') ? 'Correct the test' : 'Correct the step', replan: 'New plan', block: 'Wait', abort: 'Give up'
	}[j.decision];
	return { label, by: j.by === 'rule' ? 'Decided by rule' : j.by === 'judge' ? 'Decided by the Judge' : 'Decided by the program' };
}

/** "T2, step 3": the place of a step in its plan; as short as it can be: empty when the job has one task of one step. */
export function stepName(job: IJob, id: string): string {
	const plan = taskOf(job, taskOfId(id))?.plans.filter(p => p.steps.includes(id)).at(-1);
	const step = plan && (plan.steps.length > 1 || plan.replaced) ? `step ${plan.steps.indexOf(id) + 1}${plan.replaced ? ` of plan ${plan.v}` : ''}` : '';
	return job.tasks.length > 1 ? [taskOfId(id), step].filter(Boolean).join(', ') : step.replace(/^s/, 'S');
}

/** The step the newest decision of a task is about (`until`: the newest one up to this time). */
function decidedLast(t: IJobTask, until?: string): string | undefined {
	const decided = t.steps.flatMap(s => s.attempts.map(a => ({ id: s.id, at: a.judgment?.at ?? '' }))).filter(x => x.at && (until === undefined || x.at <= until));
	return decided.sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0).at(-1)?.id;
}

/** The Judge says "C2" or "S1/C2" for a test of the step `on` it decides about: with its whole id everybody can look up its name (withNames). */
export function wholeIds(t: IJobTask | undefined, on: string | undefined, text: string): string {
	return !t || !on ? text : text.replace(/(?<![\w./])(?:S\d+\/)?C\d+\b/g, id => {
		const whole = `${id.startsWith('S') ? t.id : on}/${id}`;
		return t.steps.some(s => s.cases.some(c => c.id === whole)) ? whole : id;
	});
}

/** Why a new plan was made, what is different in it and what it rests on (empty: not said). */
export function planWords(t: IJobTask, p: Pick<IJobPlan, 'at' | 'why' | 'differs' | 'basis'>): { readonly why: string; readonly differs: string; readonly basis: string } {
	const say = (text: string | undefined) => wholeIds(t, decidedLast(t, p.at), text ?? '');
	return { why: say(p.why), differs: say(p.differs), basis: say(p.basis) };
}

/** The ids of tasks, steps and tests in a text. */
export const JOB_IDS = /\bT\d+(?:\.\d+)*(?:\/S\d+(?:\/C\d+)?)?\b/g;

/** What a text says instead of an id: "T2", "T2, step 3", a test by what it proves. Undefined: there is no such place. */
export function placeName(job: IJob, id: string): string | undefined {
	if (!id.includes('/')) {
		return taskOf(job, id)?.id;
	}
	const c = caseOf(job, id);
	return c ? `"${c.what}"` : stepOf(job, id)?.id === id ? stepName(job, id) || 'the step' : undefined;
}

/** The text with the names of the steps and tests it means by their ids; `tasks`: also those of the tasks, for a text that is read without the list of them. */
export function withNames(job: IJob, text: string, tasks = job.tasks.length === 1): string {
	const named = text.replace(JOB_IDS, id => !id.includes('/') ? tasks && taskOf(job, id) ? `"${taskOf(job, id)!.title}"` : id : placeName(job, id) ?? id);
	// (some reasons have the name already: "Needs T2 (Read the file)")
	return tasks ? job.tasks.reduce((t, { title }) => t.replaceAll(`"${title}" (${title})`, `"${title}"`), named) : named;
}

/** A split task, then its parts. */
export function tasksInOrder(job: IJob, parent?: string): IJobTask[] {
	return job.tasks.filter(t => t.parent === parent).flatMap(t => [t, ...tasksInOrder(job, t.id)]);
}

/** Where a task comes from that is not of the first plan ("" for those). */
export function taskOrigin(t: Pick<IJobTask, 'parent' | 'by' | 'repairs'>): string {
	return t.parent ? `a part of ${t.parent}` : t.by === 'acceptance' ? 'added by the final check' : t.by === 'repair' ? `added because the result of ${t.repairs ?? 'another task'} was not enough` : '';
}

/** What a task gets from another one, in words. */
export function needWords(n: IJobNeed): string {
	switch (n.kind) {
		case 'data': return `${n.what ? `"${n.what}"` : 'the result'} from ${n.on}`;
		case 'logical': return `after ${n.on}, because of the order only`;
		case 'condition': return `only if ${n.when || 'the result allows it'} (${n.on} shows it)`;
		case 'completion': return `${n.on} finished`;
	}
}

export function needStateWords(n: IJobNeed): string {
	const words = n.kind === 'condition' ? { open: 'not known yet', met: 'it is so', not_met: 'it is not so' } : { open: 'not yet', met: 'there', not_met: 'not there' };
	return `${words[n.state]}${n.why ? `: ${n.why}` : ''}`;
}

// ----- a step -----

/** How a test case looks at the work: the command, the file, or who reads. */
export function caseHowWords(c: IJobCase): string {
	switch (c.how) {
		case 'command': return c.command ? `command: ${c.command}` : 'a command that is not in the record';
		case 'file': return !c.file ? 'a file that is not in the record' : c.contains ? `${c.file} has "${c.contains}"` : `${c.file} is there`;
		case 'look': return 'the Verifier looks at it';
		case 'answer': return 'the Verifier reads the answer';
		case 'auto': return 'checked by AnyAgent';
	}
}

/** What a test case gave before the work, and whether that is as it should be. */
export function caseBeforeWords(c: IJobCase): string | undefined {
	switch (c.before?.got) {
		case undefined: return undefined;
		case 'fail': return c.kind === 'new' ? 'failed before the work, as it should' : 'failed before the work already';
		case 'pass': return c.kind === 'still' ? 'passed before the work and has to go on passing' : 'passed before the work already, so it only shows that this still works';
		default: return `could not be tried before the work${c.before?.why ? `: ${oneLine(c.before.why)}` : ''}`;
	}
}

export function caseOf(job: IJob, id: string): IJobCase | undefined {
	return stepOf(job, stepOfId(id))?.cases.find(c => c.id === id);
}

/** "Not checked: ..." after words that say so already. */
const withoutHead = (why: string | undefined) => (why ?? '').replace(/^not checked:\s*/i, '');

/** So begins the last of the reasons why a step is not fully checked: nobody looked whether what the Judge had named is there now. */
export const JUDGE_NAMED = 'What the Judge named last: ';

/** So begins why a look in between did not run a test again. */
export const NOT_AGAIN = 'Not run again';
/** AI-45: said of a result that was not tried again: when it was, and why it still counts. */
export const stillCounts = (passed: boolean, at: number) => `${NOT_AGAIN}: it ${passed ? 'passed' : 'failed'} at ${formatClockTime(at)}, and since then AnyAgent saw no change of what it depends on`;
export const isStillCounting = (r: ICaseOutcome | undefined) => r?.got === 'pass' && !!r.why?.includes(NOT_AGAIN);
/** AI-64: a slow test that passed the last time, or that needs more time than a step gives it, runs once with all others when the tasks are done. */
export const leftToTheEnd = (why: string) => `${NOT_AGAIN} at this step: ${why}. It runs with all other tests at the end`;
export const isLeftToTheEnd = (r: ICaseOutcome | undefined) => r?.got === 'not_run' && !!r.why?.startsWith(`${NOT_AGAIN} at this step`);
/** AI-64: said behind a test of a step that was taken although it failed. */
export const DID_NOT_PASS = ': it did not pass';
/** AI-64: so begins the note that something was changed that nobody asked for. */
export const UNASKED = 'Changed though nobody asked for it, and left as it is: ';
/** These notes of this round (what an earlier one said may be put back since). */
export const unaskedNow = (job: IJob) => job.notes.filter(n => n.at >= job.begun && n.text.startsWith(UNASKED)).map(n => n.text);
/** AI-36: nobody could see by a test whether a file the request names is there and right. */
export const isUpToTheRequest = (r: ICaseOutcome) => r.got === 'not_run' && !!r.why?.includes(UP_TO_THE_REQUEST) && !r.why.startsWith(NOT_AGAIN);

/**
 * AI-36: a test passed but for a file that only the request can say something about, and the Judge, who read the request,
 * took the step as it is: that is no point the user has to look after. Not when something else was open too: then the Judge
 * was told that the user reads what was not checked. Not when it had sent the work back for the same before: then the file
 * was a fault, and nobody put it right.
 */
export function isNoFault(step: Pick<IJobStep, 'attempts'>, attempt: IJobAttempt | undefined, id: string): boolean {
	const asks = (a: IJobAttempt | undefined) => { const r = outcomeOf(a, id); return !!r && isUpToTheRequest(r); };
	return attempt?.judgment?.by === 'judge' && attempt.judgment.decision === 'continue' && asks(attempt) && attempt.check.every(r => r.got === 'pass' || isUpToTheRequest(r))
		&& !step.attempts.some(a => a !== attempt && asks(a) && (a.judgment?.decision === 'retry' || a.judgment?.decision === 'replan'));
}

/**
 * AI-64: the tests that did not pass in the last check of a step that was taken all the same: it had been sent back often
 * enough. (What the Verifier only read, and the Judge found to be nothing the user asked for, is no such test.)
 */
export function failedAtLast(s: IJobStep): IJobCase[] {
	const checked = s.state === 'unproven' ? s.attempts.filter(a => a.check.length).at(-1) : undefined;
	return !checked ? [] : countedCases(s).filter(c => outcomeOf(checked, c.id)?.got === 'fail' && !isNoFault(s, checked, c.id) && (c.how === 'command' || c.how === 'file' || checked.judgment?.by !== 'judge'));
}

/** AI-64: what the next worker, who builds on it, has to know of a task or a step that was taken although a test of it failed; empty: nothing. */
export function notAllDone(steps: readonly IJobStep[]): string {
	const failed = steps.flatMap(failedAtLast);
	return failed.length ? `Not all of it is done: ${inOneLine(failed.map(c => oneLine(c.what) + DID_NOT_PASS))}` : '';
}

/** What of a finished step could not be checked, or did not pass, each in a few words (empty: everything passed). */
export function notChecked(s: IJobStep): string[] {
	if (s.state !== 'unproven') {
		return [];
	}
	const checked = s.attempts.filter(a => a.check.length).at(-1);
	const open = countedCases(s).map(c => ({ c, r: outcomeOf(checked, c.id) })).filter(({ c, r }) => r ? r.got !== 'pass' && !isNoFault(s, checked, c.id) : c.how !== 'auto')
		.map(({ c, r }) => {
			const { text, why } = caseInWords(c.what, r?.got ?? 'not_run', r?.why && withoutQuestion(r.why));
			return `${oneLine(text)}${r?.got === 'fail' ? DID_NOT_PASS : ''}${why ? ` (${oneLine(why).replace(/[.\s]+$/, '')})` : ''}`;
		});
	const named = s.stateWhy?.split(JUDGE_NAMED)[1];
	return open.length ? [...open, ...(named ? [JUDGE_NAMED + oneLine(named)] : [])] : [withoutHead(s.stateWhy) || 'the check could not run'];
}

/** UI-229: how many checks of a finished task passed, and what could not be judged. */
function judgedOf(t: IJobTask): { readonly passed: number; readonly open: readonly string[] } {
	const steps = t.state === 'completed' ? planSteps(t).filter(s => FINISHED_STEPS.includes(s.state)) : [];
	const passed = (s: IJobStep) => {
		const checked = s.attempts.filter(a => a.check.length).at(-1);
		return countedCases(s).filter(c => outcomeOf(checked, c.id)?.got === 'pass').length;
	};
	return { passed: steps.reduce((n, s) => n + passed(s), 0), open: steps.flatMap(notChecked) };
}

/** "3 of 4 tests passed, 1 not clear" */
export function checkSummary(a: IJobAttempt): string {
	const n = (got: CaseResult) => a.check.filter(r => r.got === got).length;
	const rest = [n('fail') ? `${n('fail')} failed` : '', n('unclear') ? `${n('unclear')} not clear` : '', n('not_run') ? `${n('not_run')} not tested` : ''].filter(Boolean);
	return `${n('pass')} of ${plural(a.check.length, 'test')} passed${rest.length ? `, ${rest.join(', ')}` : ''}`;
}

function resultLine(job: IJob, r: ICaseOutcome): string {
	const c = caseOf(job, r.id);
	return `${CASE_RESULT_LABELS[r.got]}: ${sentence(`${c ? `${c.what} (${caseHowWords(c)})` : r.id}${r.why ? `: ${r.why}` : ''}`)}${r.evidence ? ` What shows it: ${r.evidence.trim()}` : ''}`;
}

/** "edit file src/a.ts" */
export const actionWords = (a: IJobAction) => `${a.tool.replace(/^anyagent_/, '').replace(/_+/g, ' ')}${a.on ? ` ${oneLine(a.on)}` : ''}`;
/** AI-43: how a file changed, and whether nobody knows who wrote it. */
export const howChanged = (f: IJobFile) => f.unsure ? `${f.change} while a command ran, nobody knows by whom` : f.change;

function changedText(files: readonly IJobFile[]): string {
	const [own, others] = [false, true].map(u => files.filter(f => !!f.unsure === u).map(f => f.path));
	return [...(own.length ? [`changed ${someNames(own)}`] : []), ...(others.length ? [`nobody knows who changed ${someNames(others)} while a command ran`] : [])].join('; ');
}

/** The names of what a call changed: a file may stand there with its path and with its name, and once is enough. */
export function changedNames(changed: readonly string[]): string[] {
	const nameOf = (path: string) => path.split(/[\\/]/).pop() ?? path;
	return [...new Set(changed.filter(c => nameOf(c) === c || !changed.includes(nameOf(c))))];
}
const ACTION_STATES: Readonly<Record<IJobAction['state'], string>> = { running: 'running', ok: 'ok', failed: 'failed', blocked: 'not run' };

function actionLine(a: IJobAction): string {
	return `${a.no}. ${actionWords(a)} (${[a.notRun?.toLowerCase() ?? ACTION_STATES[a.state], a.ms !== undefined ? formatRunDuration(a.ms) : ''].filter(Boolean).join(', ')})${a.why ? `: ${oneLine(a.why)}` : ''}`;
}

function reportFields(a: IJobAttempt): { text?: string; lines: string[] } {
	const r = a.report;
	if (!r) {
		return { lines: [] };
	}
	const how = r.by === 'blocked' ? BLOCKED_WORDS[r.kind ?? 'environment'] : { text: '', tool: '', stall: 'Tested in between, because nothing new happened', checkpoint: 'Tested in between' }[r.by];
	return { text: [how, r.text].filter(Boolean).join(': '), lines: [...r.selfTest.map(t => `Its own test: ${t}`), ...r.problems.map(t => `A problem it named: ${t}`)] };
}

/** Why the step `on` was judged like this, what comes next and what that rests on. */
export function judgmentFields(job: IJob, on: string, j: IJudgment): { readonly why: string; readonly lines: readonly string[] } {
	const say = (text: string) => wholeIds(taskOf(job, taskOfId(on)), on, text);
	const left = stepOf(job, on)?.attempts.find(a => a.judgment?.at === j.at)?.notBack ?? [];
	return {
		why: say(j.why),
		lines: [
			...(j.next ? [`Next: ${say(j.next)}`] : []),
			...(j.causes.length ? [`Cause: ${j.causes.map(c => CAUSE_LABELS[c]).join('; ')}`] : []),
			...(j.evidence.length ? [`It rests on: ${inOneLine(j.evidence.map(say))}`] : []),
			...(j.keep === false ? [`The files were put back to what they were before this attempt${left.length ? `, but not ${someNames(left)}` : ''}`] : []),
			...(j.corrected ? [`Corrected by the program: ${j.corrected}`] : [])
		]
	};
}

/** The same with the decision and who took it in front. */
function decisionFields(job: IJob, on: string, j: IJudgment): { text: string; lines: readonly string[] } {
	const { label, by } = decisionWords(j);
	const { why, lines } = judgmentFields(job, on, j);
	// (the reason of a rule is a text of the program: "All 4 tests passed")
	const reason = j.by === 'rule' ? why.charAt(0).toLowerCase() + why.slice(1) : why;
	return { text: `${label}. ${sentence(`${by}${reason ? `: ${reason}` : ''}`)}`, lines };
}

export interface IStepField {
	readonly label: 'Reason' | 'Step' | 'Expected' | 'Action' | 'Result' | 'Check' | 'Progress' | 'Decision';
	readonly text?: string;
	readonly lines?: readonly string[];
	/** Why there is nothing here yet. */
	readonly none?: string;
}

/** Nobody worked in this attempt: the program gave it the files and the report of the one before and ran the tests. */
export function onlyTestedAgain(step: IJobStep, attempt: IJobAttempt): boolean {
	const before = step.attempts[step.attempts.indexOf(attempt) - 1];
	return attempt.start === 'recheck' && !attempt.actions.length && (!attempt.report || attempt.report.text === before?.report?.text);
}

/** What is expected of a step, and how what it makes is called. */
export const expectedLines = (step: IJobStep) => [...step.expected, ...(step.calledLike ?? []).map(l => `Called like this: ${l}`)];

/** The eight fields of a step with its newest (or the given) attempt; a field without a text says in `none` why. `live`: the run goes on now. */
export function stepFields(job: IJob, step: IJobStep, attempt: IJobAttempt | undefined = currentAttempt(step), live = !job.end): readonly IStepField[] {
	const field = (label: IStepField['label'], text: string | undefined, lines: readonly string[] = [], none = 'Not given'): IStepField =>
		text || lines.length ? { label, ...(text ? { text } : {}), ...(lines.length ? { lines } : {}) } : { label, none };
	const j = attempt?.judgment;
	const idle = step.state === 'replaced' ? 'Not done: the plan was changed before' : 'Not started';
	const again = !!attempt && onlyTestedAgain(step, attempt);
	// (AI-43: a file nobody knows the author of is no work of this step)
	const [own, unsure] = [false, true].map(u => again ? 0 : attempt?.files.filter(f => !!f.unsure === u).length ?? 0);
	const action = [attempt?.actions.length ? plural(attempt.actions.length, 'tool call') : '', own ? `${plural(own, 'file')} changed` : '', unsure ? `${plural(unsure, 'file')} changed by an unknown author` : ''].filter(x => x).join(', ');
	const report = attempt && !again ? reportFields(attempt) : { lines: [] };
	const decision = j && decisionFields(job, step.id, j);
	const ready = countedCases(step).length;
	const done = attempt?.check.length ?? 0;
	const all = Math.max(done, casesToRun(job, step).length);
	const newest = live && attempt === currentAttempt(step);
	const now = newest ? testNow(job, step) ?? readingNow(job, step) : undefined;
	const decides = newest ? decidingNow(job, step) : undefined;
	const interrupted = !j && !!attempt?.endedAt;
	const check = now ? now.words : attempt?.checking && !decides ? `Being tested: ${done} of ${plural(all, 'test')} done` : !attempt || !done ? undefined : interrupted ? `Interrupted after ${plural(done, 'test')}` : checkSummary(attempt);
	const waits = decides ? decides.words : !attempt ? idle : interrupted ? 'It was interrupted' : attempt.checking && !now && done && done === all ? 'Comes next: every test is done' : 'Waits for the check';
	return [
		field('Reason', step.why),
		field('Step', step.title, step.revisions.map(r => `Corrected: ${sentence(r.why || 'no reason given')} Before: ${r.title}`)),
		field('Expected', undefined, expectedLines(step)),
		field('Action', action, attempt?.actions.map(actionLine), !attempt ? idle : attempt.start === 'recheck' ? 'None: only the tests ran again' : attempt.report || interrupted ? 'No tool was used' : 'No tool was used yet'),
		field('Result', report.text, report.lines, !attempt ? idle : attempt.start === 'recheck' ? 'As before: only the tests ran again' : attempt.report ? 'It said nothing about the result' : interrupted ? 'It was interrupted' : 'The work goes on'),
		field('Check', check, attempt?.check.map(r => resultLine(job, r)), !attempt ? idle : j ? 'No test was run' : interrupted ? 'It was interrupted' : ready ? `${plural(ready, 'test')} ready, not run yet` : 'No tests yet'),
		field('Progress', j && progressWords(j.progress), [], waits),
		field('Decision', decision?.text, decision?.lines, waits)
	];
}

// ----- the history -----

export interface IHistoryLine {
	readonly text: string;
	/** UI-254: all of it, when `text` is only its beginning. */
	readonly whole?: string;
	readonly kind: 'plan' | 'state' | 'test' | 'decision' | 'work' | 'note';
}

const HISTORY_CHARS = 500;

/** One line for an event, in the words of the job as it is now; undefined: too small to show (or it did not fit into the job). */
export function historyLine(job: IJob, ev: JobEvent): IHistoryLine | undefined {
	// (a single phrase ends without a full stop)
	const line = (kind: IHistoryLine['kind'], text: string): IHistoryLine => {
		const whole = oneLine(withNames(job, text)).replace(/^(?!.*[.!?] )(.*)\.$/, '$1');
		return { kind, text: clip(whole, HISTORY_CHARS), ...(whole.length > HISTORY_CHARS ? { whole } : {}) };
	};
	/** What happened to a task or in a step, with its name in front when there are several. */
	const of = (kind: IHistoryLine['kind'], id: string, text: string): IHistoryLine | undefined => {
		const step = id.includes('/');
		if (step ? !stepOf(job, id) : !taskOf(job, id)) {
			return undefined;
		}
		const name = step ? stepName(job, id) : job.tasks.length > 1 ? id : '';
		return line(kind, name ? `${name}: ${text}` : text.charAt(0).toUpperCase() + text.slice(1));
	};
	/** A reason that may come from the Judge. */
	const judged = (id: string, text: string | undefined) => {
		const t = taskOf(job, taskOfId(id));
		return t && wholeIds(t, id.includes('/') ? id : decidedLast(t, ev.at), text ?? '');
	};
	switch (ev.e) {
		case 'start':
			return line('note', ev.round > 1 ? `Round ${ev.round}: the work goes on` : 'The work begins');
		case 'own_rules':
			return undefined;
		case 'phase':
			return ev.phase === 'accepting' ? line('test', 'The final check of everything begins') : ev.phase === 'writing' ? line('work', 'The answer is being written') : undefined;
		case 'goal':
			return ev.goal ? line('plan', `Goal: ${ev.goal}`) : undefined;
		case 'question':
			return line('note', `${ev.task ? `${ev.task} asks you` : 'Not said in the request'}: ${sentences(ev.question, ev.assume && `Taken for now: ${ev.assume}`)}`);
		case 'reply': {
			const asked = job.questions.find(q => q.id === ev.id);
			return asked && line('note', `You answered "${asked.question}": ${ev.reply}`);
		}
		case 'req':
			return line('plan', `You asked for: ${ev.title} (${ev.id})`);
		case 'part':
			return line('work', `Now: ${ev.title}`);
		case 'req_state': {
			const r = job.requirements.find(x => x.id === ev.id);
			return r && (ev.state !== 'open' || ev.now) ? line('test', `${r.id} ${r.title}: ${sentences(requirementLabel(ev), ev.missing ? `Missing: ${ev.missing}` : ev.why)}`) : undefined;
		}
		case 'task':
			return line('plan', `Task ${ev.id}${taskOrigin(ev) && `, ${taskOrigin(ev)}`}: ${ev.title}`);
		case 'task_state': {
			const small = ev.state === 'draft' || (ev.state === 'ready' && !ev.why);
			// ("Waits for T2", "Not needed: ..." say the state themselves)
			return small ? undefined : of('state', ev.task, sentences(/^(?:waits|not needed)\b/i.test(ev.why ?? '') ? '' : TASK_STATE_LABELS[ev.state], judged(ev.task, ev.why)));
		}
		case 'split': {
			const parts = childrenOf(job, ev.task).map(t => t.id);
			return of('plan', ev.task, `split into ${parts.length ? parts.join(', ') : 'parts'}${ev.join ? `; put together at the end: ${ev.join}` : ''}`);
		}
		case 'need':
			return ev.state === 'open' ? of('plan', ev.task, ev.kind === 'data' ? `needs ${needWords(ev)}` : ev.kind === 'completion' ? `begins when ${ev.on} is finished` : needWords(ev))
				: ev.kind === 'condition' ? of('decision', ev.task, sentence(`the condition "${ev.when || ev.on}" ${ev.state === 'met' ? 'holds' : 'does not hold'}${ev.why ? `: ${ev.why}` : ''}`))
					: ev.state === 'not_met' ? of('state', ev.task, sentences(`does not get ${needWords(ev)}`, ev.why)) : undefined;
		case 'blocker':
			// (the question is a line of its own)
			return ev.question ? undefined : of('state', ev.task, `${ev.kind === 'aside' ? 'set aside until the other tasks are done' : ev.kind === 'user' ? 'waits for you' : ev.kind === 'dependency' ? 'waits for another task' : 'cannot go on here'}: ${judged(ev.task, ev.what)}`);
		case 'start_now':
			return line('note', `You started ${ev.task} now`);
		case 'unblocked':
			return of('state', ev.task, `goes on${ev.why ? `: ${ev.why}` : ''}`);
		case 'plan': {
			const t = taskOf(job, ev.task);
			const steps = t?.plans.find(p => p.v === ev.v)?.steps.map(id => stepOf(job, id)?.title).filter(x => !!x) ?? [];
			if (ev.v <= 1) {
				// (a small task is one step with the title of the task)
				return ev.by === 'program' ? undefined : of('plan', ev.task, `plan with ${plural(steps.length, 'step')}: ${steps.map((t, i) => `${i + 1}. ${t}`).join('; ')}`);
			}
			const said = t && planWords(t, ev);
			return said && of('plan', ev.task, sentences(`new plan (version ${ev.v})`, said.why && `Why: ${said.why}`, said.differs && `What is different: ${said.differs}`, said.basis && `It rests on: ${said.basis}`));
		}
		case 'step':
			return ev.revised !== undefined ? of('plan', ev.id, sentences(`the step was corrected${ev.revised ? `: ${judged(ev.id, ev.revised)}` : ''}`)) : undefined;
		case 'step_state':
			return ev.state === 'unproven' ? of('test', ev.id, `${ev.why?.includes(DID_NOT_PASS) ? 'failed' : TASK_GROUP_LABELS[notAllChecked(job)].toLowerCase()}${withoutHead(ev.why) ? `: ${withoutHead(ev.why)}` : ''}`)
				: ev.state === 'failed' ? of('state', ev.id, `not finished${ev.why ? `: ${judged(ev.id, ev.why)}` : ''}`) : undefined;
		case 'case':
			return of('test', stepOfId(ev.id), `${ev.replaces ? 'test corrected' : ev.late ? 'test added after the work had begun' : isOfText(ev) ? 'what the answer is checked for' : 'test written before the work'}: ${ev.what}`);
		case 'case_before': {
			const c = caseOf(job, ev.id);
			const asItShould = c && ev.got === (c.kind === 'new' ? 'fail' : 'pass');
			return c && !asItShould ? of('test', stepOfId(ev.id), `test "${c.what}" ${caseBeforeWords({ ...c, before: { got: ev.got, why: ev.why } })}`) : undefined;
		}
		case 'case_out': {
			const c = caseOf(job, ev.id);
			return c && of('test', stepOfId(ev.id), sentences(`test taken out: ${c.what}`, `Why: ${ev.why}`, ev.quote && `The request says: "${ev.quote}"`));
		}
		case 'attempt':
			return of('work', ev.on, ev.start === 'first' ? 'the work begins' : ev.start === 'retry' ? `tried again (attempt ${ev.n})` : ev.start === 'more' ? 'the work goes on' : ev.start === 'recheck' ? 'only the tests run again' : 'taken up again');
		case 'report': {
			const at = stepOf(job, ev.on)?.attempts.find(a => a.n === ev.n);
			const text = at && reportFields({ ...at, report: { by: ev.by, kind: ev.kind, text: ev.text, selfTest: [], problems: [], at: ev.at } }).text;
			return text ? of('work', ev.on, `${ev.by === 'text' || ev.by === 'tool' ? 'the Executor says: ' : ''}${text}`) : undefined;
		}
		case 'changed':
			return ev.files.length ? of('work', ev.on, changedText(ev.files)) : undefined;
		case 'got': {
			const c = caseOf(job, ev.id);
			return c && ev.got !== 'pass' ? of('test', ev.on, `${ev.got === 'fail' ? 'test failed' : ev.got === 'unclear' ? 'test not clear' : 'not tested'}: ${c.what}${ev.why ? ` (${oneLine(ev.why)})` : ''}`) : undefined;
		}
		case 'judge': {
			const a = stepOf(job, ev.on)?.attempts.find(x => x.n === ev.n);
			const said = decisionFields(job, ev.on, { by: ev.by, progress: ev.progress, decision: ev.decision, why: ev.why, causes: ev.causes ?? [], evidence: [], next: ev.next, keep: ev.keep, at: ev.at });
			return a && of('decision', ev.on, sentences(said.text, a.check.length && ev.by !== 'rule' ? checkSummary(a) : '', ...said.lines.filter(l => !l.startsWith('Cause'))));
		}
		case 'artifact':
			return of('work', ev.task, `the result "${ev.name}" is ready`);
		case 'known': {
			const text = sentences(...([['Found out', ev.found], ['Ruled out', ev.ruledOut], ['Still open', ev.open]] as const).map(([what, lines]) => lines.length ? `${what}: ${inOneLine(lines)}` : ''));
			return text ? of('work', ev.on, text) : undefined;
		}
		case 'use':
			return ev.error && ev.error !== ROLE_STOPPED ? line('note', `A call of the model failed (${ROLE_LABELS[ev.role]}): ${ev.error}`) : undefined;
		case 'reading':
			return !ev.points ? undefined : line('test', `The finished work was read against ${plural(ev.points, 'point')} of ${ev.of}, one by one: ${ev.wrong.length ? `${ev.wrong.length} not done as said: ${ev.wrong.map((w, i) => `${clip(oneLine(w), 80)}${ev.why[i] ? ` (${oneLine(ev.why[i])})` : ''}`).join('; ')}` : 'it does what they say'}`);
		case 'note':
			return line('note', ev.text);
		case 'end':
			return line('state', `The work ended: ${sentences(END_LABELS[ev.state], ev.why)}`);
		case 'action': case 'before': case 'not_back': case 'checking': case 'trying': case 'look_try': case 'asks': case 'result':
			return undefined;
		default:
			// a kind of a newer version
			return undefined;
	}
}

// ----- the whole job -----

/** "2 of 5 tasks done, 2 running, 1 waiting"; with one task: "Running, 1 of 3 steps done". */
export function jobSummaryLine(job: IJob): string {
	const leaves = leafTasks(job);
	if (!leaves.length) {
		return jobStateWords(job).label;
	}
	if (leaves.length === 1) {
		const steps = planSteps(leaves[0]);
		return `${taskNow(job, leaves[0]).label}${steps.length > 1 ? `, ${steps.filter(s => FINISHED_STEPS.includes(s.state)).length} of ${steps.length} steps done` : ''}`;
	}
	const { tasks, completed } = jobCounts(job);
	const groups = leaves.map(t => taskNow(job, t).group);
	const notNeeded = leaves.filter(isNotNeeded).length;
	const [conditional, unchecked, partly] = (['conditional', 'not_checked', 'partly'] as const).map(s => groups.filter(g => g === s).length);
	const rest = (['running', 'analyzing', 'ready', 'queued', 'blocked', 'retry', 'draft', 'failed', 'not_checked', 'not_done', 'cancelled'] as const)
		.map(s => ({ n: groups.filter(g => g === s).length + (s === 'failed' ? partly : 0) - (s === 'cancelled' ? notNeeded : 0), label: TASK_GROUP_LABELS[s].toLowerCase() })).filter(x => x.n > 0).map(x => `${x.n} ${x.label}`);
	return [`${completed - partly - unchecked} of ${tasks} tasks done${conditional ? `, ${conditional} conditionally` : ''}`, ...rest, ...(notNeeded ? [`${notNeeded} not needed`] : [])].join(', ');
}

/** What is not done, each in one sentence (empty: everything is). What is done but could not be checked is in uncheckedPoints(). */
/** It looks at what was written for the user, when that is there: no test that somebody wrote before the work. */
export const isOfText = (c: Pick<IJobCase, 'how'>) => c.how === 'answer' || c.how === 'auto';

export function openPoints(job: IJob): string[] {
	const missing = (t: IJobTask) => t.state !== 'completed' && !isNotNeeded(t);
	// (a split task is open because of its parts, unless they are done)
	const open = job.tasks.filter(t => missing(t) && !childrenOf(job, t.id).some(missing));
	const out = open.map(t => {
		const why = withNames(job, taskStateWords(t).why ?? '', true);
		const asked = job.questions.find(q => q.id === t.blocker?.question && q.answer === undefined);
		return sentence(`"${t.title}" ${asked ? `waits for your answer: ${asked.question}` : /^waits\b/i.test(why) ? `w${why.slice(1)}` : `${isEnded(t) || t.startedAt || why ? 'is not finished' : 'was not started'}${why ? `: ${why}` : ''}`}`);
	});
	for (const r of job.requirements) {
		if ((r.state === 'partly' || r.state === 'not_met') && (r.missing || !open.some(t => t.serves.includes(r.id)))) {
			const why = withNames(job, r.missing || r.why || '', true);
			out.push(sentence(`"${r.title}" is ${requirementLabel(r).toLowerCase()}${why ? `: ${why}` : ''}`));
		}
	}
	if (!job.tasks.length && job.end && job.end.state !== 'done') {
		out.push(sentence(`The work did not begin${job.end.why ? `: ${job.end.why}` : ''}`));
	}
	return out;
}

/**
 * The user only wants to be told this: every task the plan has for it answers and changes nothing ("say which points were
 * wrong"). It is there when the final answer says it, and that is written last.
 */
export function onlyTold(job: IJob): IJobRequirement[] {
	const planned = leafTasks(job).filter(t => t.by !== 'acceptance');
	return job.requirements.filter(r => r.state !== 'dropped' && planned.some(t => t.serves.includes(r.id)) && planned.every(t => t.output === 'answer' || !t.serves.includes(r.id)));
}

/** A finished task that gives the answer of this one again, after more work: that one counts. */
export function answeredAgain(job: IJob, t: IJobTask): IJobTask | undefined {
	return t.output !== 'answer' || !t.serves.length ? undefined : leafTasks(job).find(o => o !== t && o.by === 'acceptance' && o.output === 'answer' && o.state === 'completed' && t.serves.every(r => o.serves.includes(r)));
}

/** What is done but could not be checked, each in one sentence. */
export function uncheckedPoints(job: IJob): string[] {
	// (one AI does all in one step: its title is the whole request)
	return job.tasks.filter(t => t.state === 'completed').flatMap(t => planSteps(t).flatMap(s => notChecked(s).map(x => sentence(job.oneAi ? x : `"${s.title}" ${x.includes(DID_NOT_PASS) ? 'is not all done' : 'could not be checked completely'}: ${x}`))));
}

const bullets = (lines: readonly string[]) => lines.map(l => `- ${l}`);
const indented = (lines: readonly string[], by = '  ') => lines.flatMap(l => l.split('\n')).map(l => l && `${by}${l}`);

function stepText(job: IJob, s: IJobStep, title: string): string[] {
	const print = (fields: readonly IStepField[]) => fields.flatMap(f => [`${f.label}: ${f.text ?? f.none ?? ''}`.trimEnd(), ...indented(bullets(f.lines ?? []))]);
	const tests = s.cases.map(c => [
		`${c.what} (${caseHowWords(c)})`, c.late ? 'written after the work had begun' : isOfText(c) ? '' : 'written before the work', caseBeforeWords(c),
		c.out ? `taken out: ${c.out.why}${c.out.quote ? ` (the request says: "${c.out.quote}")` : ''}` : ''
	].filter(Boolean).join('; '));
	return [
		title,
		...indented([
			...print(stepFields(job, s).slice(0, 3)),
			...(tests.length ? ['Tests:', ...indented(bullets(tests))] : []),
			...(s.attempts.length ? s.attempts.flatMap(a => [
				`Attempt ${a.n} (${formatClockTime(Date.parse(a.at))}, ${ATTEMPT_LABELS[a.start].toLowerCase()})`,
				...indented([...[changeOf(s, a)].filter(x => x !== undefined).map(x => `Compared with attempt ${x.with}: ${x.line}`), ...print(stepFields(job, s, a).slice(3)), ...(a.files.length ? ['Files:', ...indented(bullets(a.files.map(f => `${f.path} (${f.change})`)))] : [])])
			]) : [s.state === 'replaced' ? 'Not done: the plan was changed before' : 'Not started'])
		])
	];
}

function taskText(job: IJob, t: IJobTask): string[] {
	const state = taskNow(job, t);
	const list = (label: string, items: readonly string[]) => items.length ? [`${label}:`, ...indented(bullets(items))] : [];
	const ms = t.startedAt && t.endedAt ? Date.parse(t.endedAt) - Date.parse(t.startedAt) : undefined;
	return [
		`${t.id} ${t.title} [${state.label}]`,
		...indented([
			...taskReason(state),
			...(t.why ? [`Why: ${t.why}`] : []),
			...(taskOrigin(t) ? [`Origin: ${taskOrigin(t)}`] : []),
			...(t.join ? [`Put together at the end: ${t.join}`] : []),
			...(t.serves.length ? [`For: ${t.serves.join(', ')}`] : []),
			...list('Done when', t.doneWhen),
			...(t.changes.length ? [`Files: ${t.changes.join(', ')}`] : []),
			...list('Needs', t.needs.map(n => `${needWords(n)} (${needStateWords(n)})`)),
			...(t.gives.length ? [`Gives: ${t.gives.map(g => `${g} (${t.artifacts.some(a => a.name === g) ? 'done' : 'not yet'})`).join(', ')}`] : []),
			...(ms !== undefined ? [`Time: ${formatRunDuration(ms)}`] : []),
			...(t.use.calls ? [`Model use: ${useWords(t.use)}`] : []),
			...t.plans.flatMap(p => {
				const { why, differs, basis } = planWords(t, p);
				return [
					...(t.plans.length > 1 ? [`Plan ${p.v}${p.replaced ? ' (given up)' : ''}`, ...indented([...(why ? [`Why it was made: ${why}`] : []), ...(differs ? [`What is different: ${differs}`] : []), ...(basis ? [`It rests on: ${basis}`] : [])])] : []),
					...p.steps.flatMap((id, i) => {
						const s = t.steps.find(x => x.id === id);
						const later = t.plans.find(q => q.v > p.v && q.steps.includes(id));
						return !s ? [] : later ? [`Step ${i + 1}: ${s.title} (kept in plan ${later.v})`] : stepText(job, s, `Step ${i + 1}`);
					})
				];
			}),
			...(t.result ? ['Result:', ...indented([t.result])] : []),
			...(t.files.length ? list('Changed files', t.files.map(f => `${f.path} (${howChanged(f)})`)) : [])
		])
	];
}

const useWords = (u: ITokenUse) =>
	`${plural(u.calls, 'call')}, ${u.input.toLocaleString('en-US')} tokens in${u.cached ? ` (of which cached ${u.cached.toLocaleString('en-US')})` : ''}, ${u.output.toLocaleString('en-US')} out${u.ms ? `, ${formatRunDuration(u.ms)}` : ''}`;

/** The tokens per role, the last line all of them (empty: no model was called). */
export function useLines(job: IJob): string[] {
	const used = JOB_ROLES.filter(r => job.use[r].calls);
	return used.length ? [...used.map(r => `${ROLE_LABELS[r]}: ${useWords(job.use[r])}`), ...(used.length > 1 ? [`Together: ${useWords(totalUse(job))}`] : [])] : [];
}

/** The questions of the job with what was taken instead or answered. */
export function questionLines(job: IJob): string[] {
	return job.questions.map(q => sentences(q.question, q.answer !== undefined ? `Your answer: ${q.answer}` : q.assume ? `Not said, so this was taken: ${q.assume}` : 'Not answered yet'));
}

/** Everything of the job, nothing shortened (Copy). `stages`: what its stages came to (oneAiRunStages.ts). */
export function jobPlainText(job: IJob, stages: readonly string[] = []): string {
	const state = jobStateWords(job);
	const summary = jobSummaryLine(job);
	const part = (title: string, lines: readonly string[]) => lines.length ? ['', title, ...lines] : [];
	return withNames(job, [
		`Goal: ${job.goal || job.request}`,
		`State: ${sentences(summary.startsWith(state.label) ? '' : state.label, state.why, summary)}`,
		`Started: ${formatAbsoluteRunTime(job.at)}${job.round > 1 ? `, round ${job.round}` : ''}${job.model ? `, model: ${job.model}` : ''}`,
		...part('What happened', stages),
		...part('What you wrote', job.goal ? indented([job.request]) : []),
		...part('Rules you wrote', job.ownRules ? indented([job.ownRules]) : []),
		...part('For all the work, as the AI understood it', bullets(job.constraints)),
		...part('Questions', bullets(questionLines(job))),
		...part('How the AI understood it', job.requirements.flatMap(r => {
			const w = requirementWords(r);
			return [`${r.id} ${r.title} [${w.label}]`, ...indented([...(w.why ? [w.why] : []), ...(r.quote ? [`Your words: "${r.quote}"`] : []), ...(r.doneWhen.length ? ['Done when:', ...indented(bullets(r.doneWhen))] : [])])];
		})),
		...part('Tasks', tasksInOrder(job).flatMap((t, i) => [...(i ? [''] : []), ...taskText(job, t)])),
		...part('Not finished', bullets(openPoints(job))),
		...part('Not checked', bullets(uncheckedPoints(job))),
		...part('Model use', useLines(job)),
		...part('Notes', bullets(job.notes.map(n => n.text)))
	].join('\n'), false);
}
