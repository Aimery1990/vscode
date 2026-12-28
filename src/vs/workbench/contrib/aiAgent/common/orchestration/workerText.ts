/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAgentLoopTool } from '../agentLoop.js';
import { withReadAgain } from '../protectedRecord.js';
import { commitReminder, IPerhapsOwn, someNames } from '../restorePoints.js';
import { findingsText } from './aims.js';
import { calledLines, callsBefore } from './howCalled.js';
import { allPassed, sameApproach, triedApproaches } from './jobControl.js';
import type { IOldBuild } from './jobFacts.js';
import { plain, UNKNOWN } from './jobGraph.js';
import { allOf, BlockedKind, childrenOf, currentPlan, FINISHED_STEPS, IJob, IJobAttempt, IJobStep, IJobTask, isEnded, leafTasks, planSteps, taskOf, whole } from './jobModel.js';
import { howChanged, isUpToTheRequest, notAllDone } from './jobText.js';
import { UP_TO_THE_REQUEST, withoutQuestion } from './testResults.js';
import { bullets, cutStart, oneLine, paragraphs, said, saidList, saidObjects, section } from './textParts.js';

/*
 * AI-07: what the Executor of a task reads from the engine: its task, its steps, what the check gave and what has to be
 * done now; and the tools it answers with (its plan, the result of a step, "I cannot go on"). Short and plain: a
 * mid-size model reads it. It never says which tests there are before one of them failed.
 */

export const SUBMIT_PLAN_TOOL = 'submit_plan';
export const SUBMIT_STEP_TOOL = 'submit_step_result';
export const SPLIT_TASK_TOOL = 'split_task';
export const REPORT_BLOCKED_TOOL = 'report_blocked';

export const PLAN_FIRST = `There is no plan yet. Look at what you still need to know, then call ${SUBMIT_PLAN_TOOL} with your steps.`;
export const NOT_BEFORE_PLAN = `Not run yet: this changes something, and there is no plan. First call ${SUBMIT_PLAN_TOOL} with your steps.`;

/** AI-31: a command that was run to find out why the old way failed. */
export const putBackBeforePlan = (back: readonly string[], left: readonly string[], problem: string | undefined) => `This changed ${someNames([...back, ...left], 6)}. There is no plan yet, so nothing is changed: ${left.length ? `${someNames(left, 6)} could not be put back (${problem}): say in the plan what happens to that` : 'it was put back'}. To try something that has to be built, build and run it in one command.`;

/** AI-31: commands in the background that were still looking when the plan came. */
export const looksEnded = (ids: readonly string[], back: readonly string[]) => `What still ran in the background to find the cause was stopped (${ids.join(', ')})${back.length ? `, and what it changed was put back (${someNames(back, 6)})` : ''}. Start again what the work needs.`;

export const PLAN_NOW = `Stop looking: the last calls brought nothing new, or you have read for a long time. Call ${SUBMIT_PLAN_TOOL} now with what you know; what is still open is part of the steps.`;
/** AI-28, AI-34. (How it goes on is said by whoever sends it.) */
export const buildFirstMessage = (old: IOldBuild) => old.half
	? `The last build was in a test (${oneLine(old.command, 200)}) and did not surely run to its end, so the built program may be part old, part new.${old.files.length ? ` ${someNames(old.files, 6)} changed since the last build that did.` : ''} Build it now and make sure that the build ends without an error; only when nothing uses the built program, leave it as it is.`
	: `${someNames(old.files, 6)} changed after the program was built the last time (${oneLine(old.command, 200)}). A test that uses the built program would still try the old one. Build it now; only when nothing built uses ${old.files.length > 1 ? 'these files' : 'this file'}, leave it as it is.`;
export const PLANNED_BY_PROGRAM = 'You gave no plan, so the whole task is one step now. Do the work with what you have read. When it is done, say in a few sentences what you did.';

/** Steps a plan may have: more are a sign that the task should be split, or that looking things up was planned. */
const MOST_STEPS = 15;

const LIMITS = { result: 4_000, artifact: 2_000, output: 1_200, ownResult: 1_500, answerSteps: 12_000, others: 30 };

const cut = (text: string, max: number) => text.length <= max ? text : `${text.slice(0, max)}\n[... ${text.length - max} more characters]`;

// ----- the tools -----

const text = (description: string) => ({ type: 'string', description });
const lines = (description: string) => ({ type: 'array', items: { type: 'string' }, description });
const tool = (name: string, description: string, properties: Record<string, object>, required: readonly string[]): IAgentLoopTool => ({ name, description, inputSchema: { type: 'object', properties, required } });

/**
 * The tools of the engine a worker gets beside those of the host. `plans`: it has to plan the task first (`again`: a plan of
 * it was given up; `maySplit`); `steps`: the plan is its own, so it reports step by step. A task that is one step has neither:
 * its reply is the report.
 */
export function workerTools(o: { readonly plans: boolean; readonly again: boolean; readonly maySplit: boolean; readonly steps: boolean; readonly cannotTool: boolean }): IAgentLoopTool[] {
	const out: IAgentLoopTool[] = [];
	if (o.plans) {
		out.push(tool(SUBMIT_PLAN_TOOL, 'Gives your plan for this task. Call it once: after you looked at what you need to know, before you change anything. A step is one result that can be tested on its own; the steps are done in this order. Looking things up, only calculating, running tests, a commit and looking at the result are no steps; the tests of a change and its documentation belong to the step that makes the change.', {
			steps: {
				type: 'array', items: {
					type: 'object', required: ['title', 'why', 'fulfils', 'expected', 'files', 'called_like'], properties: {
						title: text('What is done in this step, short.'),
						why: text('Why it is needed.'),
						fulfils: { type: 'array', items: { type: 'number' }, description: 'The numbers of the lines of "It is done when" that are true when this step is done: they are tested with it. [] when none is.' },
						expected: lines('What else can be tested when the step is done and no such line says: each line one fact, with an input and what comes out, e.g. "find(\'ABC\') gives the entry abc". [] when "fulfils" says it all.'),
						files: lines('The files it creates or changes.'),
						called_like: lines('How every new function, class or command of this step is called that a test, another file or a later step uses: the import or the command, the names and the kind of what goes in, and exactly what comes back, with example values, e.g. "from shop.cart import total; total([{\'price\': 250, \'count\': 2}]) gives 500 (cents)". Also what an error looks like. The tests call it exactly so. [] only when nothing new is called.'),
						gives: lines('Only when other tasks wait for a result of yours: the names of the results that are there after this step.')
					}
				}
			},
			...(o.again ? { differs: text('What is different from the way that was given up.') } : {})
		}, ['steps', ...(o.again ? ['differs'] : [])]));
	}
	if (o.steps) {
		out.push(tool(SUBMIT_STEP_TOOL, 'Says that the current step is done. Somebody else tests it now; you get back what came out and the next step.', {
			result: text('What is there now, in plain words.'),
			self_test: lines('What you tested yourself and what came out.'),
			problems: lines('What does not work or is still open; [] when nothing.')
		}, ['result', 'self_test']));
	}
	if (o.plans && o.maySplit) {
		out.push(tool(SPLIT_TASK_TOOL, `Instead of ${SUBMIT_PLAN_TOOL}, only when you see that this task is really several tasks: parts that can be done and tested on their own, at least two of them at the same time. Then others do the parts, each with its own look at the files. When the parts build on each other, make a plan with steps instead.`, {
			parts: {
				type: 'array', items: {
					type: 'object', required: ['title', 'why', 'done_when', 'changes'], properties: {
						title: text('The work of this part, short.'),
						why: text('Why it is needed.'),
						done_when: lines('What can be tested when the part is done.'),
						changes: lines('The files it creates or changes.'),
						gives: lines('The names of results another part uses.'),
						needs: { type: 'array', items: { type: 'number' }, description: 'The numbers of the parts whose result it needs (the first part is 1).' },
						size: { type: 'string', enum: ['small', 'large'], description: 'large: it needs a plan of its own.' }
					}
				}
			},
			join: text('What has to be put together when all parts are done; empty when nothing.')
		}, ['parts']));
	}
	if (!o.cannotTool) {
		out.push(tool(REPORT_BLOCKED_TOOL, 'Only when you cannot go on with this task: the user must decide something, or a right, a program or a result of another task is missing, or it is impossible.', {
			kind: { type: 'string', enum: ['user', 'dependency', 'environment', 'impossible'] },
			why: text('What stops you, with what you saw.'),
			needs: text('What has to be decided, given or repaired, in one sentence.')
		}, ['kind', 'why', 'needs']));
	}
	return out;
}

export interface IPlannedStep {
	readonly title: string;
	readonly why: string;
	readonly expected: readonly string[];
	readonly calledLike?: readonly string[];
	readonly files: readonly string[];
	readonly gives: readonly string[];
}

/** Each line once. */
const linesOf = (all: readonly string[]) => all.filter((l, i) => all.findIndex(x => plain(x) === plain(l)) === i);

/** Reads the arguments of submit_plan. `problems` go back to the worker. */
export function readPlan(args: Record<string, unknown>, task: IJobTask, again: boolean): { readonly steps: readonly IPlannedStep[]; readonly differs: string; readonly problems: readonly string[] } {
	const raw = Array.isArray(args.steps) ? saidObjects(args.steps, 'title') : [];
	const named = raw.map(s => new Set((Array.isArray(s.fulfils) ? s.fulfils : [s.fulfils]).map(Number)));
	// a line two steps name is true after the later one (a step nothing else is said of keeps its lines)
	const fulfils = (i: number) => {
		const all = task.doneWhen.filter((_, n) => named[i].has(n + 1));
		const own = task.doneWhen.filter((_, n) => named.findLastIndex(x => x.has(n + 1)) === i);
		return own.length || saidList(raw[i].expected).length ? own : all;
	};
	const steps = raw.map((s, i) => ({ title: said(s.title), why: said(s.why), expected: linesOf([...fulfils(i), ...saidList(s.expected)]), calledLike: calledLines(s.called_like), files: saidList(s.files), gives: saidList(s.gives).filter(g => task.gives.includes(g)) }));
	const differs = said(args.differs);
	const problems = steps.flatMap((s, i) => [...(s.title ? [] : ['title']), ...(s.why ? [] : ['why']), ...(s.expected.length ? [] : ['expected'])].map(f => `Step ${i + 1} has no "${f}".${f === 'expected' ? ' Name the lines of "It is done when" it fulfils, or say what can be tested.' : ''}`));
	if (!steps.length || steps.length > MOST_STEPS) {
		problems.push(`A plan has 1 to ${MOST_STEPS} steps.`);
	}
	if (again && steps.length) {
		const before = triedApproaches(task);
		if (!differs) {
			problems.push('"differs" is empty: say what is different from the way that was given up.');
		} else if (before.some(b => sameApproach(b, approachOf(steps, differs)))) {
			problems.push('This is nearly the same way as one that was given up. Take another one, or call the tool that says you cannot go on.');
		}
	}
	const last = steps[steps.length - 1];
	if (last) {
		// nothing the task has to reach may get lost: what no step names is asked of the last one
		const have = new Set(steps.flatMap(s => s.expected).map(plain));
		last.expected.push(...task.doneWhen.filter(l => !have.has(plain(l))));
		last.gives.push(...task.gives.filter(g => !steps.some(s => s.gives.includes(g))));
	}
	return { steps, differs, problems };
}

/** The way of a plan in words, as it is compared with the ways tried before (jobControl.ts). */
export function approachOf(steps: readonly { readonly title: string }[], differs = ''): string {
	return [differs, ...steps.map(s => s.title)].filter(x => x).join('; ');
}

/** The arguments of submit_step_result; a text: what is wrong with them. */
export function stepArgs(args: Record<string, unknown>): { readonly text: string; readonly selfTest: readonly string[]; readonly problems: readonly string[] } | string {
	const result = said(args.result);
	return result ? { text: result, selfTest: saidList(args.self_test), problems: saidList(args.problems) } : 'Not taken: "result" is empty. Say what is there now.';
}

const BLOCKED_KINDS: readonly BlockedKind[] = ['user', 'dependency', 'environment', 'impossible'];

/** The arguments of report_blocked; a text: what is wrong with them. */
export function blockedArgs(args: Record<string, unknown>): { readonly kind: BlockedKind; readonly text: string } | string {
	const why = said(args.why);
	const needs = said(args.needs);
	const kind = BLOCKED_KINDS.find(k => k === said(args.kind)) ?? 'environment';
	return why ? { kind, text: [why, needs && `Needed: ${needs}`].filter(x => x).join('\n') } : 'Not taken: "why" is empty. Say what stops you.';
}

// ----- the task -----

/** What the request left open: how it is taken until somebody says it, and what the user answered. `isCheck`: for those who judge the work. (AI-58: they did not get it, so they took an unclear sentence in another way than the worker, and each of them in its own.) */
export const readingsOf = (job: IJob, isCheck = false): [string, string] => [
	section(`TAKEN FOR GRANTED, BECAUSE NOBODY SAID IT${isCheck ? ' (the work was done this way, so judge it this way)' : ''}`, bullets(job.questions.filter(q => q.assume && q.answer === undefined).map(q => `${q.question} We take: ${q.assume}`))),
	section(`THE USER ANSWERED${isCheck ? ' (it counts like the request)' : ''}`, bullets(job.questions.filter(q => q.answer !== undefined).map(q => `${q.question} Answer: ${q.answer}`)))
];

/** What comes after the host's first message: the task, what others made, what was tried before. `gone`: the plan in use was given up, the worker makes a new one. */
export function taskMessage(job: IJob, t: IJobTask, o: { readonly single: boolean; readonly left?: string; readonly gone?: { readonly why: string; readonly next: string } }): string {
	const children = childrenOf(job, t.id);
	const own = t.size === 'large' && !children.length;
	const earlier = earlierWork(job, t, o.left, o.gone);
	const rules = section('RULES FOR ALL THE WORK', bullets(job.constraints));
	const [assumed, answers] = readingsOf(job);
	const first = own && o.gone ? `Change nothing yet. When nothing above shows why the old way failed, find that out first: run the program or a small part of it, measure, read the raw error and the log. Then call ${SUBMIT_PLAN_TOOL} with steps for the new way, and say in "differs" what is different this time and what you saw that speaks for it.`
		: own && !currentPlan(t) ? `First look at what you need to know and change nothing yet, then call ${SUBMIT_PLAN_TOOL}.` : children.length ? `What is left for you: ${t.join || 'put the parts together'}. See that every line of "It is done when" holds for the whole, and correct what does not fit together.` : '';
	if (o.single && !own && !earlier && !t.known) {
		return paragraphs(`It is done when:\n${bullets(t.doneWhen)}\nSomebody else tests your work against these lines.`, rules, assumed, answers);
	}
	const of = leafTasks(job).length;
	const body = [
		t.title, t.why && `Why: ${t.why}`, `It is done when:\n${own ? t.doneWhen.map((l, i) => `${i + 1}. ${l}`).join('\n') : bullets(t.doneWhen)}`,
		filesOf(t) && `Files: ${filesOf(t)}`,
		t.gives.length ? `Other tasks wait for: ${t.gives.join(', ')}` : ''
	].filter(x => x).join('\n');
	return paragraphs(
		section(o.single ? 'YOUR TASK' : children.length ? `YOUR TASK (${t.id}: its parts were done by others)` : `YOUR TASK (${t.id}, one of ${of}; the others are done by others: do only yours)`, body),
		section('OTHER TASKS OF THIS REQUEST (somebody else does them: leave their work to them)', bullets(othersWork(job, t))),
		rules, assumed, answers, gifts(job, t), callsBefore(job, t), section('EARLIER WORK ON THIS TASK', earlier), section('WHAT YOU KNOW BY NOW (your own list: correct it when you see something else)', findingsText(t.known)), first
	);
}

/** What the plan names as the files a task changes ("unknown" beside them says nothing). */
const filesOf = (t: IJobTask) => t.changes.filter(c => c.toLowerCase() !== UNKNOWN).join(', ');

/** What is still to be done by others. A worker sees the whole request: without this it does their work too. */
export function othersWork(job: IJob, t: IJobTask): string[] {
	return leafTasks(job).filter(x => x !== t && !isEnded(x) && !x.id.startsWith(`${t.id}.`)).slice(0, LIMITS.others)
		.map(x => `${x.id} ${x.title}${filesOf(x) && ` (${filesOf(x)})`}`);
}

/**
 * AI-50: a task that only asks for an answer begins to make the change that is the work of another one. (Seen in a real run:
 * a task was to find out why pages stay empty. It had the reason after half an hour, and went on for more than an hour with
 * the repair, its tests and a commit, while the task that was there for the repair waited for the reason.)
 */
export const answerFirst = (t: IJobTask, other: IJobTask, file: string) => `Not done yet: your task only asks for an answer, and ${other.id} "${other.title}" changes ${file}. Can you answer now? Then ${reportAgain(t).replace(' again', '')}, and say in it what has to be changed and where. Only when you cannot find the answer without changing this file, make the call once more: then it is done.`;

/** What the tasks before this one gave, or the parts it has to put together. */
function gifts(job: IJob, t: IJobTask): string {
	const children = childrenOf(job, t.id);
	const from = children.length ? children : t.needs.filter(n => n.state === 'met').map(n => taskOf(job, n.on)).filter((x): x is IJobTask => !!x);
	const text = [...new Set(from)].filter(x => x.result || x.artifacts.length || x.known).map(x => [
		`${x.id} ${x.title}`, notAllDone(planSteps(x)),
		x.result ? cut(x.resultInFull ?? x.result, LIMITS.result) : x.artifacts.map(a => `${a.name}: ${cut(allOf(a) ?? '', LIMITS.artifact)}`).join('\n'),
		x.files.length ? `Files: ${x.files.map(f => `${f.path} (${howChanged(f)})`).join(', ')}` : '', x.known ? `Known there at the end:\n${findingsText(x.known)}` : ''
	].filter(l => l).join('\n')).join('\n\n');
	return section(children.length ? children.some(x => notAllDone(planSteps(x))) ? 'THE PARTS, EACH TESTED ON ITS OWN' : 'THE PARTS ARE DONE, EACH TESTED ON ITS OWN' : 'WHAT YOU GET FROM OTHER TASKS', withReadAgain(text));
}

/** The ways that were given up, the steps that are done, and where the work was left. */
function earlierWork(job: IJob, t: IJobTask, left: string | undefined, gone: { readonly why: string; readonly next: string } | undefined): string {
	const given = t.plans.filter((p, i) => gone || p.replaced || i < t.plans.length - 1);
	const now = gone ? undefined : currentPlan(t);
	const done = t.steps.filter(s => FINISHED_STEPS.includes(s.state));
	const open = planSteps(t).find(s => !FINISHED_STEPS.includes(s.state) && s.attempts.length);
	return [
		given.length ? `${given.length === 1 ? 'One way was' : `${given.length} ways were`} tried and given up. Do not go the same way again.` : '',
		...given.map(p => {
			const why = t.plans.find(q => q.v === p.v + 1)?.why ?? gone?.why;
			return `Way ${p.v}: ${planSteps(t, p).map(s => s.title).join('; ')}${why ? `\n  Given up because: ${why}` : ''}`;
		}),
		now?.differs || gone?.next ? `The new way: ${now?.differs || gone?.next}` : '',
		done.length ? `These steps are done and stay:\n${bullets(done.map(s => [s.title, notAllDone([s])].filter(x => x).join('. ')))}` : '',
		open ? failedNow(t, open) : '',
		left ? `Where the work was left:\n${left}` : ''
	].filter(x => x).join('\n');
}

/** What the last check of a step gave, for somebody who takes it over. */
function failedNow(t: IJobTask, step: IJobStep): string {
	const last = [...step.attempts].reverse().find(a => a.check.length);
	const failed = last ? failedLines(t, step, last) : [];
	return failed.length ? `The last test of "${step.title}" failed:\n${failed.join('\n')}${last?.judgment?.next ? `\nWhat to do now: ${last.judgment.next}` : ''}` : '';
}

/** A step of the plan now. */
export function stepMessage(t: IJobTask, step: IJobStep): string {
	const plan = planSteps(t);
	return paragraphs(
		[
			plan.length > 1 ? `STEP ${plan.indexOf(step) + 1} of ${plan.length}: ${step.title}` : step.title, step.why && `Why: ${step.why}`,
			`Expected (this is tested):\n${bullets(step.expected)}`, step.calledLike?.length ? `Called like this (you fixed it in the plan: make it exactly so, the tests and the other work call it so):\n${bullets(step.calledLike)}` : '',
			step.files.length ? `Files: ${step.files.join(', ')}` : ''
		].filter(x => x).join('\n'),
		`Do only this step now. When all of it is there and you tried it, call ${SUBMIT_STEP_TOOL}.`
	);
}

// ----- what a decision says -----

export function planAcceptedMessage(t: IJobTask, first: IJobStep): string {
	return paragraphs('The plan is taken.', stepMessage(t, first));
}

/** What is not committed when the job commits: files of the work, and those a command of the task has perhaps written. */
export interface IOpenCommits { readonly own: readonly string[]; readonly perhaps: readonly IPerhapsOwn[] }
export const isOpenCommit = (c: IOpenCommits) => c.own.length + c.perhaps.length > 0;

export function acceptedMessage(t: IJobTask, step: IJobStep, next: IJobStep, notCommitted: IOpenCommits): string {
	const n = planSteps(t).indexOf(step) + 1;
	const open = notAllDone([step]);
	return paragraphs(open ? `STEP ${n} IS TAKEN AS IT IS. ${open}` : `STEP ${n} IS ACCEPTED${step.state === 'accepted' ? ': its tests passed' : ''}.`, isOpenCommit(notCommitted) ? commitReminder(notCommitted.own, notCommitted.perhaps) : '', stepMessage(t, next));
}

/** What the tests gave that still count: the Judge can have taken a wrong one out. */
const countedResults = (t: IJobTask, attempt: IJobAttempt) => attempt.check.filter(r => !t.steps.some(s => s.cases.some(c => c.id === r.id && c.out))).map(whole);

function failedLines(t: IJobTask, step: IJobStep, attempt: IJobAttempt): string[] {
	return countedResults(t, attempt).filter(r => r.got === 'fail').map(r => {
		// (a test of an earlier step may fail now: it is not one of this step)
		const c = step.cases.find(x => x.id === r.id);
		return [
			`- ${c?.what ?? `A test of an earlier step (${r.id})`}`,
			c?.covers && plain(c.covers) !== plain(c.what) ? `  It has to show: ${c.covers}` : '',
			c?.how === 'command' ? `  Command: ${c.command}` : c?.how === 'file' ? `  File: ${c.file}${c.contains ? ` must contain: ${c.contains}` : ' must be there'}` : '',
			r.evidence ? `  What came out: ${cutStart(r.evidence, LIMITS.output)}` : '',
			// (a file the request names is missing as well: said now, or the next report ends with it)
			r.why && (!(c?.how === 'command' && r.evidence) || r.why.includes(UP_TO_THE_REQUEST)) ? `  ${withoutQuestion(r.why)}` : ''
		].filter(x => x).join('\n');
	});
}

/** AI-36: what no test could decide: a file the request names is not there, or says something else. */
function openLines(t: IJobTask, step: IJobStep, attempt: IJobAttempt): string[] {
	return countedResults(t, attempt).filter(isUpToTheRequest).map(r => `- ${step.cases.find(x => x.id === r.id)?.what ?? `A test of an earlier step (${r.id})`}${r.why ? `\n  ${withoutQuestion(r.why)}` : ''}`);
}

const reportAgain = (t: IJobTask) => currentPlan(t)?.by === 'planner' ? `call ${SUBMIT_STEP_TOOL} again` : 'reply with the result';

function takenBack(attempt: IJobAttempt): string {
	const unsure = attempt.files.filter(f => f.unsure).map(f => f.path);
	const left = (attempt.notBack ?? []).filter(p => !unsure.includes(p));
	const back = attempt.files.map(f => f.path).filter(p => !left.includes(p) && !unsure.includes(p));
	return attempt.judgment?.keep !== false ? '' : [
		back.length ? `Your last changes were taken back: ${back.join(', ')} ${back.length > 1 ? 'are' : 'is'} as before this attempt.` : '',
		left.length ? `Your last changes in ${left.join(', ')} are still there: they could not be taken back, for somebody else changed ${left.length > 1 ? 'these files' : 'this file'} too, or may have. Read ${left.length > 1 ? 'them' : 'it'} before you go on.` : '',
		unsure.length ? `${unsure.join(', ')} changed while a command ran that does not name ${unsure.length > 1 ? 'them' : 'it'}. Nobody knows whether that command wrote ${unsure.length > 1 ? 'them' : 'it'}, so ${unsure.length > 1 ? 'they were' : 'it was'} left as ${unsure.length > 1 ? 'they are' : 'it is'}.` : ''
	].filter(x => x).join(' ');
}

/** AI-22, AI-31. (Seen in a real run: "the window was not ready in time" three times, while the program ended at once with an error nobody read.) */
const FIND_THE_CAUSE = 'First make sure of the cause. An output that only says that something failed, was stopped or was not ready does not say why: then do not guess, and do not run the same again. Start the program itself in the smallest way with nothing of its output hidden, read what it prints, its log and its exit code, or print the values at the place where it goes wrong. Change something only when you can name what shows the cause.';

/** RETRY: what failed and what has to be done now. */
export function sentBackMessage(t: IJobTask, step: IJobStep, attempt: IJobAttempt): string {
	const failed = failedLines(t, step, attempt);
	const open = openLines(t, step, attempt);
	const tests = countedResults(t, attempt);
	const passed = tests.filter(r => r.got === 'pass').length;
	return paragraphs(
		step.revisions.length ? `THE STEP WAS CORRECTED. Expected now${step.calledLike?.length ? ' (where it says something else than "Called like this", it counts)' : ''}:\n${bullets(step.expected)}` : '',
		failed.length ? `NOT DONE YET. ${passed} of ${tests.length} tests passed. These failed:\n${failed.join('\n')}` : 'NOT DONE YET.',
		open.length ? `Nobody could see whether ${open.length === 1 ? 'this is' : 'these are'} right:\n${open.join('\n')}` : '',
		attempt.judgment?.next && `What to do now: ${attempt.judgment.next}`, takenBack(attempt),
		failed.length ? FIND_THE_CAUSE : '',
		// (seen in a real run: the user read "the row now explains ..., I ran the exact checker command from the failure")
		`Correct it, try it yourself, then ${reportAgain(t)}.${currentPlan(t)?.by === 'planner' ? '' : ' Whoever reads it has seen neither your last reply nor these tests: write the whole result as it is now, and no word about what was corrected.'}`
	);
}

/** AI-44: nobody looks at the work before it is reported, so whoever is done has to say so. */
export const reportWhenDone = (t: IJobTask) => `If all of ${currentPlan(t)?.by === 'planner' ? 'this step' : 'the task'} is done, ${reportAgain(t).replace(' again', '')} now; else just go on, and write nothing about how far you are.`;

/** Looked at in between: the work goes on. */
export function goOnMessage(t: IJobTask, step: IJobStep, attempt: IJobAttempt, build?: string): string {
	const next = attempt.judgment?.next;
	const now = next && `What to do now: ${next}`;
	if (!allPassed(step, attempt)) {
		return paragraphs('Your work was looked at in between. Go on with this step.', build, now);
	}
	// (the tests do not see all that was asked for: what the Judge named comes first)
	const finish = `${reportAgain(t).replace(' again', '')}.`;
	const passed = 'Your work was tested in between: all tests of this step pass.';
	return build || now ? paragraphs(passed, build, now, `Then finish the step: ${finish}`) : `${passed} Finish the step now: ${finish}`;
}

/** Everything is accepted; what is left is a commit, or the text the user reads. */
export function closingMessage(t: IJobTask, o: { readonly commit: IOpenCommits; readonly final: boolean; readonly answerTool?: string }): string {
	return paragraphs(
		'EVERYTHING IS ACCEPTED. Change nothing any more.',
		isOpenCommit(o.commit) ? commitReminder(o.commit.own, o.commit.perhaps) : '',
		!o.final ? 'Then reply with one sentence.'
			: `${isOpenCommit(o.commit) ? 'Then give' : 'Give'} the final answer for the user${o.answerTool ? ` with ${o.answerTool}` : ''}: the result of the whole task, not only of the last step. What was done:\n${withReadAgain(cut(resultText(t), LIMITS.answerSteps))}`
	);
}

/** What the Executor said about accepted work; the program's own words when it never reported. */
export function acceptedText(a: IJobAttempt | undefined): string {
	return !a?.report ? '' : a.report.by !== 'stall' && a.report.by !== 'checkpoint' ? allOf(a.report)!
		: `${a.check.every(r => r.got === 'pass') ? 'It is done and all its tests passed.' : 'No test of it failed, and some gave no result.'} The AI gave no report of its own.${a.files.some(f => !f.unsure) ? ` Files: ${a.files.filter(f => !f.unsure).map(f => f.path).join(', ')}` : ''}`;
}

/** What the other tasks and the final answer get from a task: the reports of its accepted steps. */
export function resultText(t: IJobTask): string {
	const steps = planSteps(t).filter(s => FINISHED_STEPS.includes(s.state));
	const reports = steps.map(s => ({ s, text: acceptedText([...s.attempts].reverse().find(a => a.report && a.judgment?.decision === 'continue')) }));
	return reports.length === 1 ? reports[0].text : reports.map(({ s, text }) => `${s.title}: ${cut(text, LIMITS.ownResult)}`).join('\n');
}
