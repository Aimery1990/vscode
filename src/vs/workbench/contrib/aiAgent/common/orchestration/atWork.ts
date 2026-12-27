/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { childrenOf, countedCases, currentAttempt, currentStep, IAsking, IJob, IJobCase, IJobStep, IJobTask, ITrying, JobEvent, JobRole, leafTasks, planSteps, taskOf, taskOfId } from './jobModel.js';
import { IReplyNow, RepliesNow } from './repliesNow.js';

/*
 * UI-234: what is being done at this moment, and since when: the same words in the card, in the full view and on the phone,
 * so that nobody has to guess whether the work goes on or is stuck.
 */

export interface IAtWork {
	readonly words: string;
	/** ms; undefined: not known. */
	readonly since?: number;
}

export interface ITestAtWork extends IAtWork {
	/** The case. */
	readonly id: string;
	/** AI-51: the other cases that run with it, in one start of the program. */
	readonly also: readonly string[];
	/** For its own row and those of `also`, where the name stands already: "running". */
	readonly short: string;
	/** It does not run yet. */
	readonly waits: boolean;
}

export const listOf = (names: readonly string[]) => names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] ?? '';

/** The cases a step is tested with; the last step of a plan also runs again what the steps before it proved. */
export function casesToRun(job: IJob, step: IJobStep): IJobCase[] {
	const t = taskOf(job, taskOfId(step.id));
	const plan = t ? planSteps(t) : [];
	const before = plan.at(-1) === step ? plan.slice(0, -1).flatMap(countedCases).filter(c => c.how === 'command' || c.how === 'file') : [];
	return [...countedCases(step), ...before];
}

/** The engine notes a test at the step it was written for. While the last step of a plan is checked, the tests of the steps before it belong to that check. */
function tryingIn(job: IJob, step: IJobStep): ITrying | undefined {
	const t = taskOf(job, taskOfId(step.id));
	const plan = t ? planSteps(t) : [];
	const last = plan.at(-1);
	const checked = !!last && !!currentAttempt(last)?.checking;
	return step === last && checked ? step.trying ?? plan.find(s => s.trying)?.trying : checked && plan.includes(step) ? undefined : step.trying;
}

/** " and 2 others": the tests that run in the same start (AI-51). */
const othersWith = (also: readonly string[] | undefined) => also?.length ? ` and ${also.length} other${also.length === 1 ? '' : 's'}` : '';

/** The test that goes on in a step now. */
export function testNow(job: IJob, step: IJobStep): ITestAtWork | undefined {
	const now = tryingIn(job, step);
	if (!now) {
		return undefined;
	}
	const all = casesToRun(job, step);
	const at = all.findIndex(c => c.id === now.id) + 1;
	const also = now.as === 'waits' ? [] : now.also ?? [];
	const name = `${at ? `Test ${at} of ${all.length}` : 'A test'}${othersWith(also)}`;
	const others = listOf(now.for ?? []);
	const short = now.as === 'waits' ? `waits for ${others || 'another test'}` : now.as === 'again' ? 'running once more' : now.as === 'before' ? 'tried before the work' : also.length ? 'running together' : 'running';
	return { id: now.id, also, short, waits: now.as === 'waits', words: `${name} ${now.as === 'waits' ? '' : also.length ? 'are ' : 'is '}${short}`, since: Date.parse(now.at) };
}

/** UI-237: everything is looked at once more at the end. (A task it added is work again: then this is over until the next look.) */
export const isFinalCheck = (job: IJob) => job.phase === 'accepting' && !leafTasks(job).some(t => t.state === 'running' || t.state === 'analyzing');

/** The place of a test among those of all finished tasks, as the final check runs them (Acceptance.runAgain): one command of several steps runs once. */
export function placeOfAll(job: IJob, id: string): { readonly at: number; readonly all: number } | undefined {
	const nameOf = (c: IJobCase) => c.command ?? c.id;
	const cases = leafTasks(job).filter(t => t.state === 'completed' && t.output === 'change' && t.files.length).flatMap(t => planSteps(t).flatMap(countedCases)).filter(c => c.how === 'command' || c.how === 'file');
	const names = [...new Set(cases.map(nameOf))];
	const now = cases.find(c => c.id === id);
	return now && { at: names.indexOf(nameOf(now)) + 1, all: names.length };
}

const READS = 'look at the work';
const CHECKS_TEXT = 'check the text';
const DECIDES = 'decide';
const WRITES_TESTS = 'write the test cases';

const asked = (job: IJob, step: IJobStep, role: JobRole, what?: string) => job.asking.find(a => a.role === role && a.on === step.id && (what === undefined || a.what === what));
const since = (a: IAsking) => Date.parse(a.at);

/** The Verifier reads the work of a step now: that is how it does the tests nobody can run. */
export function readingNow(job: IJob, step: IJobStep): IAtWork | undefined {
	const a = asked(job, step, 'verifier', READS);
	const text = a ? undefined : asked(job, step, 'verifier', CHECKS_TEXT);
	return a ? { words: 'The Verifier reads the work', since: since(a) } : text && { words: 'The Verifier checks the text', since: since(text) };
}

export function decidingNow(job: IJob, step: IJobStep): IAtWork | undefined {
	const a = asked(job, step, 'judge', DECIDES);
	return a && { words: 'The Judge decides', since: since(a) };
}

/** What the Verifier does in a step now, in a word or two. */
export function verifierNow(job: IJob, step: IJobStep): IAtWork | undefined {
	const test = testNow(job, step);
	if (test) {
		return { words: test.waits ? 'waiting' : 'testing', since: test.since };
	}
	const reading = readingNow(job, step);
	const a = asked(job, step, 'verifier');
	return reading ? { ...reading, words: reading.words.replace('The Verifier reads', 'reading').replace('The Verifier checks', 'checking') }
		: a && { words: a.what.startsWith(WRITES_TESTS) ? 'writing the tests' : a.what.startsWith('correct') ? 'correcting a test' : 'looking at the tests', since: since(a) };
}

const PARTS: Readonly<Record<NonNullable<IReplyNow['part']>, string>> = { text: 'writing a reply', thinking: 'thinking', arguments: 'writing a tool call' };

/** "writing a reply"; `long`: also how long it is by now. */
export function replyWords(r: IReplyNow, long = false): string {
	return r.part ? `${PARTS[r.part]}${long && r.chars >= 1000 ? `, ${Math.floor(r.chars / 1000)}k characters` : ''}` : 'waiting for the model';
}

/** What goes on in a step that is worked on: "test 2 of 5 is running", "the Judge decides", "writing a reply". */
export function stepNow(job: IJob, step: IJobStep, replies?: RepliesNow): IAtWork {
	const small = (w: IAtWork): IAtWork => ({ ...w, words: w.words.replace(/^(Test|A|The)\b/, x => x.toLowerCase()) });
	const test = testNow(job, step);
	if (test && isFinalCheck(job)) {
		// (else it reads as if the task were worked on again)
		const { words, since } = small(test);
		return { words: `finished; ${words.replace(/ (is|are) running(?: together)?$/, ' $1 running again')}`, since };
	}
	const checks = test ?? decidingNow(job, step) ?? readingNow(job, step);
	if (checks) {
		return small(checks);
	}
	const a = currentAttempt(step);
	if (!a || a.judgment) {
		// (the tests are written while the work goes on; before the first attempt the work waits for them)
		const tests = asked(job, step, 'verifier', WRITES_TESTS);
		return tests ? { words: 'the Verifier writes the tests', since: since(tests) } : { words: 'working' };
	}
	const all = Math.max(a.check.length, casesToRun(job, step).length);
	if (a.checking) {
		return { words: a.check.length >= all ? 'the Judge decides' : `testing, ${a.check.length} of ${all} done` };
	}
	if (a.report?.by === 'blocked') {
		return { words: 'the Judge decides' };
	}
	if (a.report || a.start === 'recheck') {
		return { words: 'the check begins' };
	}
	const reply = replies?.of('executor', step.id);
	return reply ? { words: replyWords(reply), since: reply.since } : { words: 'working' };
}

export const GETTING_READY = 'Getting ready';

/**
 * UI-235: the first minutes, before there is anything to work on. `events`: of the job, or the last ones from the start of
 * this round on. First what the request names is read, then the plan is made (which can take several model calls).
 * `startedAt`: when the run began (ms); the job itself begins a little later.
 */
export function beginningNow(job: IJob, events: readonly JobEvent[], startedAt?: number): IAtWork | undefined {
	const start = events.findLastIndex(e => e.e === 'start');
	const begun = events.slice(start + 1).findLast(e => e.e === 'phase' || e.e === 'task_state');
	if (!begun) {
		return start < 0 && job.tasks.length ? undefined : { words: GETTING_READY, since: startedAt ?? Date.parse(events[start]?.at ?? job.at) };
	}
	return begun.e === 'phase' && begun.phase === 'planning' && !job.tasks.length ? { words: 'Planning the work', since: Date.parse(begun.at) } : undefined;
}

/** What goes on for the whole job, outside of its tasks. `events`: as for beginningNow(). */
export function jobNow(job: IJob, events: readonly JobEvent[]): IAtWork | undefined {
	const a = job.asking.find(x => x.task === undefined && x.on === undefined);
	if (isFinalCheck(job) && (!a || a.role === 'verifier')) {
		const began = events.findLast(e => e.e === 'phase');
		const test = a ? undefined : job.tasks.flatMap(t => t.steps).find(s => s.trying)?.trying;
		const place = test && placeOfAll(job, test.id);
		// (a second time, mostly after all the others: the number would seem to go back)
		const tests = test?.as === 'again' ? `Running ${place ? `test ${place.at} of ${place.all}` : 'a test'}${othersWith(test.also)} once more` : `Running the tests of all tasks again${place ? `, test ${place.at} of ${place.all}${othersWith(test?.also)}` : ''}`;
		return { words: a ? 'Final check: comparing the finished work with your request' : test ? tests : 'Final check', since: a ? since(a) : began && Date.parse(began.at) };
	}
	const words: Partial<Record<JobRole, string>> = { planner: 'Planning the work', verifier: job.phase === 'writing' ? 'Checking the answer' : 'Checking the finished work', judge: 'Deciding what to do next', writer: 'Writing the answer' };
	return a && { words: words[a.role] ?? 'Working', since: since(a) };
}

/** The steps something goes on in now. A finished one too: at the end its tests run again. */
export function stepsAtWork(job: IJob): { readonly t: IJobTask; readonly step: IJobStep }[] {
	return job.tasks.flatMap(t => {
		const works = (t.state === 'running' || t.state === 'analyzing') && (!childrenOf(job, t.id).length || planSteps(t).length > 0);
		const step = works && t.state === 'running' ? currentStep(t) : undefined;
		return t.steps.filter(s => s === step || !!testNow(job, s)).map(s => ({ t, step: s }));
	});
}
