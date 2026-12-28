/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { applyJobEvent, caseId, childrenOf, countedCases, currentAttempt, currentPlan, currentStep, depthOf, IJob, IJobTask, isEnded, JobEvent, JobEventInput, JobEventKind, jobCounts, jobOfEvents, JobStore, leafTasks, newJob, openNeeds, openQuestions, outcomeOf, planSteps, stepId, stepOf, stepOfId, taskOf, taskOfId, totalUse, traceId } from '../../../common/orchestration/jobModel.js';

/** Second n of the day the jobs of these tests run. */
const time = (n: number) => new Date(Date.UTC(2026, 0, 5, 0, 0, n)).toISOString();

const TASK = { title: 'Write the page', serves: ['R1'], output: 'change', doneWhen: ['the page is there'], size: 'small', by: 'plan' } as const;

/** A job from events: the first one at second 0, one second each. */
function jobOf(...events: readonly JobEventInput[]): IJob {
	const job = newJob('job1', time(0), 'Make a page');
	events.forEach((ev, i) => applyJobEvent(job, { ...ev, at: time(i) } as JobEvent));
	return job;
}

const apply = (job: IJob, ev: JobEventInput, second = 100) => applyJobEvent(job, { ...ev, at: time(second) } as JobEvent);
const copy = <T>(o: T): T => JSON.parse(JSON.stringify(o));

/** One task with a plan of two steps; the first one has two cases and an attempt that is being worked on. */
const WORK: readonly JobEventInput[] = [
	{ e: 'start', id: 'job1', round: 1, request: 'Make a page' },
	{ e: 'req', id: 'R1', title: 'A page', doneWhen: ['the page is there'] },
	{ e: 'task', id: 'T1', ...TASK },
	{ e: 'plan', task: 'T1', v: 1, by: 'planner' },
	{ e: 'step', id: 'T1/S1', title: 'The form', why: 'It is what people see', expected: ['a form'], calledLike: ['formOf(names) gives the HTML of a form'], files: ['page.html'], gives: ['the form'] },
	{ e: 'step', id: 'T1/S2', title: 'The style', expected: ['it is blue'] },
	{ e: 'case', id: 'T1/S1/C1', covers: 'a form', what: 'there is a form', how: 'file', kind: 'new', file: 'page.html', contains: '<form', by: 'verifier' },
	{ e: 'case', id: 'T1/S1/C2', covers: 'a form', what: 'the start page still opens', how: 'command', kind: 'still', command: 'npm test', by: 'verifier' },
	{ e: 'attempt', on: 'T1/S1', n: 1, start: 'first' }
];

/** One event of every kind that belongs to something that is not in the job (undefined: this kind needs nothing that is there). */
const LOST: Readonly<Record<JobEventKind, JobEventInput | undefined>> = {
	start: undefined, own_rules: undefined, phase: undefined, goal: undefined, question: undefined, req: undefined, task: undefined, use: undefined, reading: undefined, note: undefined, end: undefined, stage: undefined,
	stage_now: { e: 'stage_now', id: 'S9' },
	req_now: { e: 'req_now', working: ['R9'] },
	part: { e: 'part', id: 'P1', title: ' ' },
	reply: { e: 'reply', id: 'Q9', reply: 'yes' },
	req_state: { e: 'req_state', id: 'R9', state: 'met' },
	task_state: { e: 'task_state', task: 'T9', state: 'running' },
	split: { e: 'split', task: 'T9', join: 'all' },
	known: { e: 'known', on: 'T9/S1', found: ['x'], ruledOut: [], open: [] },
	need: { e: 'need', task: 'T9', on: 'T1', kind: 'completion', state: 'open' },
	blocker: { e: 'blocker', task: 'T9', kind: 'user', what: 'Which one?' },
	unblocked: { e: 'unblocked', task: 'T9' },
	start_now: { e: 'start_now', task: 'T9' },
	plan: { e: 'plan', task: 'T9', v: 1, by: 'planner' },
	step: { e: 'step', id: 'T9/S1', title: 'x', expected: [] },
	step_state: { e: 'step_state', id: 'T1/S9', state: 'accepted' },
	case: { e: 'case', id: 'T1/S9/C1', covers: 'x', what: 'x', how: 'look', kind: 'new', by: 'verifier' },
	case_before: { e: 'case_before', id: 'T1/S1/C9', got: 'fail' },
	case_out: { e: 'case_out', id: 'T1/S1/C9', why: 'wrong' },
	attempt: { e: 'attempt', on: 'T1/S9', n: 1, start: 'first' },
	action: { e: 'action', on: 'T1/S1', n: 9, no: 1, tool: 'edit_file', target: 'a.ts', state: 'ok' },
	report: { e: 'report', on: 'T1/S1', n: 9, by: 'text', text: 'done' },
	before: { e: 'before', on: 'T1/S9', n: 1, ref: '1' },
	not_back: { e: 'not_back', on: 'T1/S1', n: 9, paths: ['a.ts'] },
	changed: { e: 'changed', on: 'T9/S1', n: 1, files: [] },
	checking: { e: 'checking', on: 'T1/S1', n: 9 },
	look_try: { e: 'look_try', on: 'T1/S9', n: 1, no: 1, command: 'npm test', cases: [] },
	trying: { e: 'trying', on: 'T1/S9', n: 1, id: 'T1/S9/C1' },
	asks: undefined,
	got: { e: 'got', on: 'T1/S1', n: 9, id: 'T1/S1/C1', got: 'pass' },
	judge: { e: 'judge', on: 'T1/S1', n: 9, by: 'rule', progress: 'progress', decision: 'continue', why: 'All tests passed' },
	artifact: { e: 'artifact', task: 'T9', name: 'the form', from: 'T9/S1' },
	result: { e: 'result', task: 'T9', text: 'done', files: [] }
};

suite('AI-07 jobModel: events make the job', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a round begins: the first one plans, a later one goes on with what is there', () => {
		const job = jobOf({ e: 'start', id: 'job1', round: 1, request: 'Make a page', model: 'm1' });
		assert.deepStrictEqual([job.round, job.request, job.model, job.phase, job.end], [1, 'Make a page', 'm1', 'planning', undefined]);
		apply(job, { e: 'task', id: 'T1', ...TASK });
		apply(job, { e: 'end', state: 'stopped', why: 'Stopped by the user' }, 7);
		assert.deepStrictEqual([job.phase, job.end], ['ended', { state: 'stopped', why: 'Stopped by the user', at: time(7) }]);
		apply(job, { e: 'start', id: 'job1', round: 2, request: '' });
		assert.deepStrictEqual([job.round, job.request, job.model, job.phase, job.end, job.tasks.length], [2, 'Make a page', 'm1', 'working', undefined, 1]);
		// the lines of an older file come later
		apply(job, { e: 'start', id: 'job1', round: 1, request: 'Make two pages', model: 'm2' });
		assert.deepStrictEqual([job.round, job.request, job.model], [2, 'Make two pages', 'm2']);
	});

	test('UI-246: which requirements are worked on or tried now: only what was said, and what is done then is for them', () => {
		const on = 'T1/S1';
		const job = jobOf(...WORK, { e: 'req', id: 'R2', title: 'Blue', doneWhen: [] }, { e: 'req', id: 'R3', title: 'Fast', doneWhen: [] });
		let no = 0;
		const says = (ev: Omit<JobEventInput & { e: 'req_now' }, 'e'>) => {
			assert.ok(apply(job, { e: 'req_now', ...ev }));
			return copy(job.reqsNow);
		};
		const serves = () => {
			apply(job, { e: 'action', on, n: 1, no: ++no, tool: 'read_file', target: 'a.txt', state: 'running' });
			apply(job, { e: 'action', on, n: 1, no, tool: 'read_file', target: 'a.txt', state: 'ok' });
			return currentAttempt(job.tasks[0].steps[0])!.actions.at(-1)!.serves;
		};
		const none = { working: [], worked: [], checking: [], checked: [] };
		assert.deepStrictEqual([copy(job.reqsNow), serves()], [none, undefined]);
		assert.deepStrictEqual([says({ working: ['R1', 'R2'] }), serves()], [{ ...none, working: ['R1', 'R2'] }, ['R1', 'R2']]);
		// (one that is not named any more was worked on; one nobody knows is left out)
		assert.deepStrictEqual([says({ working: ['R3', 'R9'] }), serves()], [{ ...none, working: ['R3'], worked: ['R1', 'R2'] }, ['R3']]);
		assert.deepStrictEqual([says({ worked: ['R3'] }), serves()], [{ ...none, worked: ['R1', 'R2', 'R3'] }, undefined]);
		assert.deepStrictEqual([says({ working: ['R1', 'R2', 'R3'] }).working, serves()], [['R1', 'R2', 'R3'], undefined], 'for all of them: for none in particular');
		apply(job, { e: 'checking', on, n: 1 });
		assert.deepStrictEqual(copy(job.reqsNow), { ...none, worked: ['R1', 'R2', 'R3'] });
		says({ checking: ['R1'] });
		assert.deepStrictEqual(says({ checking: ['R2', 'R3'] }), { working: [], worked: ['R1', 'R2', 'R3'], checking: ['R2', 'R3'], checked: ['R1'] });
		assert.deepStrictEqual(job.requirements.map(r => r.state), ['open', 'open', 'open'], 'nothing of it is a verdict');
		apply(job, { e: 'end', state: 'stopped' });
		assert.deepStrictEqual(copy(job.reqsNow), { ...none, worked: ['R1', 'R2', 'R3'] });
	});

	test('UI-246: a part of the work: what is done after it belongs to it, until the next part or attempt', () => {
		const on = 'T1/S1';
		const job = jobOf(...WORK, { e: 'req', id: 'R2', title: 'Blue', doneWhen: [] });
		let no = 0;
		const act = (n = 1) => {
			const at = no += 1;
			apply(job, { e: 'action', on, n, no: at, tool: 'read_file', target: 'a.txt', state: 'running' }, at);
			apply(job, { e: 'action', on, n, no: at, tool: 'read_file', target: 'a.txt', state: 'ok' }, at + 50);
			const a = currentAttempt(job.tasks[0].steps[0])!.actions.at(-1)!;
			return [a.part, a.serves, a.at];
		};
		assert.deepStrictEqual(act(), [undefined, undefined, time(1)]);
		assert.ok(apply(job, { e: 'part', id: 'P1', title: 'Make it', working: ['R2'] }, 3));
		assert.deepStrictEqual([act(), act()], [[0, ['R2'], time(2)], [0, ['R2'], time(3)]]);
		assert.ok(apply(job, { e: 'part', id: 'P2', title: 'Test it' }, 5));
		assert.deepStrictEqual([act(), copy(job.reqsNow.working)], [[1, ['R2'], time(4)], ['R2']], 'without `working` nothing is said of the requirements');
		apply(job, { e: 'attempt', on, n: 2, start: 'retry' });
		assert.deepStrictEqual(act(2), [undefined, undefined, time(5)]);
		// (the AI may count from 1 again)
		assert.ok(apply(job, { e: 'part', id: 'P1', title: 'Correct it' }, 9));
		assert.deepStrictEqual([act(2)[0], job.parts], [2, [{ id: 'P1', title: 'Make it', at: time(3) }, { id: 'P2', title: 'Test it', at: time(5) }, { id: 'P1', title: 'Correct it', at: time(9) }]]);
	});

	test('phase, goal and notes', () => {
		const job = jobOf({ e: 'phase', phase: 'accepting' }, { e: 'goal', goal: 'A page', constraints: ['no colours'] }, { e: 'note', text: 'one' }, { e: 'note', text: 'two' }, { e: 'note', text: 'how far it is', progress: true });
		assert.deepStrictEqual([job.phase, job.goal, job.constraints], ['accepting', 'A page', ['no colours']]);
		assert.deepStrictEqual(job.notes, [{ at: time(2), text: 'one' }, { at: time(3), text: 'two' }]);
	});

	test('UI-234: which test runs or waits now, and which model calls go on; everything that ends them', () => {
		const job = jobOf({ e: 'task', id: 'T1', ...TASK }, { e: 'plan', task: 'T1', v: 1, by: 'planner' }, { e: 'step', id: 'T1/S1', title: 'x', expected: ['x'] },
			...['C1', 'C2'].map((c): JobEventInput => ({ e: 'case', id: `T1/S1/${c}`, covers: 'x', what: 'x', how: 'command', kind: 'new', by: 'verifier' })), { e: 'attempt', on: 'T1/S1', n: 1, start: 'first' });
		const [step] = job.tasks[0].steps;
		const on = { on: 'T1/S1', n: 1 }, id = 'T1/S1/C1';
		const begins: JobEventInput = { e: 'trying', ...on, id };
		apply(job, { ...begins, as: 'waits', for: ['T2'] }, 7);
		assert.deepStrictEqual(copy(step.trying), { id, at: time(7), as: 'waits', for: ['T2'] });
		apply(job, begins, 8);
		assert.deepStrictEqual(copy(step.trying), { id, at: time(8) });
		// (the result of another one says nothing about this one)
		apply(job, { e: 'got', ...on, id: 'T1/S1/C2', got: 'pass' });
		assert.strictEqual(step.trying?.id, id);
		const ends: JobEventInput[] = [{ e: 'got', ...on, id, got: 'pass' }, { e: 'case_before', id, got: 'fail' }, { e: 'case_out', id, why: 'wrong' }, { e: 'trying', ...on }, { e: 'judge', ...on, by: 'rule', progress: 'progress', decision: 'continue', why: 'w' }, { e: 'attempt', on: 'T1/S1', n: 2, start: 'more' }, { e: 'end', state: 'stopped' }, { e: 'start', id: 'job1', round: 2, request: 'x' }];
		for (const ev of ends) {
			apply(job, begins);
			apply(job, ev);
			assert.strictEqual(step.trying, undefined, ev.e);
		}
		const call = { role: 'verifier' as const, what: 'write the test cases', task: 'T1', on: 'T1/S1' }, used = { calls: 1, input: 1, output: 1, ms: 1 };
		apply(job, { e: 'asks', ...call }, 11);
		apply(job, { e: 'asks', ...call }, 12);
		apply(job, { e: 'asks', role: 'judge', what: 'decide' }, 13);
		apply(job, { e: 'use', ...call, ...used });
		apply(job, { e: 'use', role: 'executor', what: 'work', task: 'T1', on: 'T1/S1', ...used });
		assert.deepStrictEqual(copy(job.asking), [{ ...call, at: time(12) }, { role: 'judge', what: 'decide', at: time(13) }]);
		apply(job, { e: 'end', state: 'stopped' });
		assert.deepStrictEqual(job.asking, []);
	});

	test('a question is asked once and answered', () => {
		const job = jobOf(
			{ e: 'task', id: 'T1', ...TASK },
			{ e: 'question', id: 'Q1', question: 'Which colour?', assume: 'blue' },
			{ e: 'question', id: 'Q2', question: 'Which printer?', task: 'T1' });
		assert.strictEqual(apply(job, { e: 'question', id: 'Q1', question: 'Which other colour?' }), false);
		assert.deepStrictEqual(job.questions.map(q => [q.question, q.assume, q.task, q.answer]), [['Which colour?', 'blue', undefined, undefined], ['Which printer?', undefined, 'T1', undefined]]);
		assert.deepStrictEqual(openQuestions(job).map(q => q.id), ['Q1', 'Q2']);
		assert.deepStrictEqual(openQuestions(job, true), [], 'no task waits for it yet');
		apply(job, { e: 'blocker', task: 'T1', kind: 'user', what: 'It needs a printer', question: 'Q2' });
		assert.deepStrictEqual(openQuestions(job, true).map(q => q.id), ['Q2']);
		assert.strictEqual(apply(job, { e: 'reply', id: 'Q2', reply: 'the one upstairs' }), true);
		assert.strictEqual(job.questions[1].answer, 'the one upstairs');
		assert.deepStrictEqual(openQuestions(job).map(q => q.id), ['Q1']);
	});

	test('a requirement said anew keeps its state and its words', () => {
		const job = jobOf(
			{ e: 'req', id: 'R1', title: 'A page', quote: 'make a page', doneWhen: ['it is there'] },
			{ e: 'req_state', id: 'R1', state: 'partly', why: 'T1 was not finished', missing: 'the title' },
			{ e: 'req', id: 'R1', title: 'A blue page', doneWhen: ['it is blue'] });
		assert.deepStrictEqual(copy(job.requirements), [{ id: 'R1', title: 'A blue page', quote: 'make a page', doneWhen: ['it is blue'], state: 'partly', why: 'T1 was not finished', missing: 'the title' }]);
		apply(job, { e: 'req_state', id: 'R1', state: 'met' });
		assert.deepStrictEqual([job.requirements[0].state, job.requirements[0].why, job.requirements[0].missing], ['met', undefined, undefined]);
	});

	test('a task said anew keeps what happened to it, and what the event does not say', () => {
		const job = jobOf(
			{ e: 'task', id: 'T1', ...TASK, why: 'People want it', gives: ['the page'], changes: ['page.html'] },
			{ e: 'need', task: 'T1', on: 'T2', kind: 'completion', state: 'open' },
			{ e: 'task_state', task: 'T1', state: 'blocked', why: 'Waits for T2' },
			{ e: 'plan', task: 'T1', v: 1, by: 'program' },
			{ e: 'task', id: 'T1', title: 'Write two pages', serves: ['R1', 'R2'], output: 'answer', doneWhen: ['both are there'], size: 'large', by: 'acceptance' });
		const t = job.tasks[0];
		assert.strictEqual(job.tasks.length, 1);
		assert.deepStrictEqual([t.title, t.serves, t.output, t.doneWhen, t.size], ['Write two pages', ['R1', 'R2'], 'answer', ['both are there'], 'large']);
		assert.deepStrictEqual([t.why, t.gives, t.changes, t.by, t.state, t.stateWhy, t.needs.length, t.plans.length, t.at], ['People want it', ['the page'], ['page.html'], 'plan', 'blocked', 'Waits for T2', 1, 1, time(0)]);
	});

	test('the state of a task: when it began and when it ended', () => {
		const job = jobOf(
			{ e: 'task', id: 'T1', ...TASK },
			{ e: 'task_state', task: 'T1', state: 'ready' },
			{ e: 'task_state', task: 'T1', state: 'analyzing' },
			{ e: 'task_state', task: 'T1', state: 'running' },
			{ e: 'task_state', task: 'T1', state: 'failed', why: 'It cannot be done' });
		const t = job.tasks[0];
		assert.deepStrictEqual([t.state, t.stateWhy, t.startedAt, t.endedAt, isEnded(t)], ['failed', 'It cannot be done', time(2), time(4), true]);
		// taken up again: it has not ended any more, but it began when it began
		apply(job, { e: 'task_state', task: 'T1', state: 'ready' });
		assert.deepStrictEqual([t.state, t.stateWhy, t.startedAt, t.endedAt, isEnded(t)], ['ready', undefined, time(2), undefined, false]);
	});

	test('a split task and its parts; a part whose task is not there is a task of its own', () => {
		const job = jobOf(
			{ e: 'task', id: 'T1', ...TASK },
			{ e: 'task', id: 'T2', ...TASK },
			{ e: 'split', task: 'T1' },
			{ e: 'task', id: 'T1.1', ...TASK, parent: 'T1', by: 'split' },
			{ e: 'task', id: 'T1.1.1', ...TASK, parent: 'T1.1', by: 'split' },
			{ e: 'task', id: 'T7.1', ...TASK, parent: 'T7', by: 'split' },
			{ e: 'task', id: 'T8', ...TASK, parent: 'T8', by: 'split' });
		assert.strictEqual(job.tasks[0].join, '', 'split, nothing to put together');
		assert.strictEqual(job.tasks[1].join, undefined, 'not split');
		apply(job, { e: 'split', task: 'T1', join: 'One page of all' });
		assert.strictEqual(job.tasks[0].join, 'One page of all');
		assert.deepStrictEqual(childrenOf(job, 'T1').map(t => t.id), ['T1.1']);
		assert.deepStrictEqual(leafTasks(job).map(t => t.id), ['T2', 'T1.1.1', 'T7.1', 'T8']);
		assert.deepStrictEqual(['T1', 'T1.1', 'T1.1.1', 'T7.1', 'T8', 'T9'].map(id => depthOf(job, id)), [0, 1, 2, 0, 0, 0]);
	});

	test('a need is known by its task, its kind and its result', () => {
		const job = jobOf(
			{ e: 'task', id: 'T1', ...TASK },
			{ e: 'need', task: 'T1', on: 'T2', kind: 'data', what: 'a', state: 'open' },
			{ e: 'need', task: 'T1', on: 'T2', kind: 'data', what: 'b', state: 'open' },
			{ e: 'need', task: 'T1', on: 'T3', kind: 'condition', when: 'it rains', state: 'open' },
			{ e: 'need', task: 'T1', on: 'T2', kind: 'data', what: 'b', state: 'met' },
			{ e: 'need', task: 'T1', on: 'T3', kind: 'condition', state: 'not_met', why: 'The sun shines' });
		assert.deepStrictEqual(copy(job.tasks[0].needs), [
			{ on: 'T2', kind: 'data', what: 'a', state: 'open' },
			{ on: 'T2', kind: 'data', what: 'b', state: 'met' },
			{ on: 'T3', kind: 'condition', when: 'it rains', state: 'not_met', why: 'The sun shines' }
		]);
		assert.deepStrictEqual(openNeeds(job.tasks[0]).map(n => n.what), ['a']);
	});

	test('a blocker comes and goes', () => {
		const job = jobOf({ e: 'task', id: 'T1', ...TASK }, { e: 'blocker', task: 'T1', kind: 'environment', what: 'There is no printer' });
		assert.deepStrictEqual(copy(job.tasks[0].blocker), { kind: 'environment', what: 'There is no printer', at: time(1) });
		apply(job, { e: 'unblocked', task: 'T1', why: 'A printer is there' });
		assert.strictEqual(job.tasks[0].blocker, undefined);
	});

	test('a plan that replaces another one keeps the finished steps it names', () => {
		const job = jobOf(...WORK, { e: 'step_state', id: 'T1/S1', state: 'accepted' });
		const t = job.tasks[0];
		assert.deepStrictEqual(planSteps(t).map(s => s.id), ['T1/S1', 'T1/S2']);
		assert.strictEqual(currentStep(t)?.id, 'T1/S2');
		apply(job, { e: 'plan', task: 'T1', v: 2, by: 'planner', why: 'The style cannot work', differs: 'a class instead of an id', basis: 'the first test', keeps: ['T1/S1', 'T1/S7'] }, 50);
		apply(job, { e: 'step', id: 'T1/S3', title: 'The style with a class', expected: ['it is blue'] });
		assert.deepStrictEqual(t.plans.map(p => [p.v, !!p.replaced, p.steps, p.why, p.differs, p.basis]), [
			[1, true, ['T1/S1', 'T1/S2'], undefined, undefined, undefined],
			[2, false, ['T1/S1', 'T1/S3'], 'The style cannot work', 'a class instead of an id', 'the first test']
		]);
		assert.deepStrictEqual(t.steps.map(s => [s.id, s.v, s.state, s.stateWhy]), [
			['T1/S1', 1, 'accepted', undefined], ['T1/S2', 1, 'replaced', 'The style cannot work'], ['T1/S3', 2, 'waiting', undefined]
		]);
		assert.strictEqual(currentPlan(t)?.v, 2);
		assert.strictEqual(currentStep(t)?.id, 'T1/S3');
		// the same version again, a line that was written twice
		assert.strictEqual(apply(job, { e: 'plan', task: 'T1', v: 2, by: 'program' }), false);
		assert.deepStrictEqual([t.plans.length, t.plans[1].by, t.plans[1].replaced], [2, 'planner', undefined]);
	});

	test('a plan that keeps nothing replaces also a finished step', () => {
		const job = jobOf(...WORK, { e: 'step_state', id: 'T1/S1', state: 'accepted' }, { e: 'plan', task: 'T1', v: 2, by: 'planner', why: 'All of it was wrong' });
		assert.deepStrictEqual(job.tasks[0].steps.map(s => s.state), ['replaced', 'replaced']);
		assert.deepStrictEqual(planSteps(job.tasks[0]), []);
	});

	test('a step needs a plan; said anew it remembers what it was', () => {
		const job = jobOf({ e: 'task', id: 'T1', ...TASK });
		assert.strictEqual(apply(job, { e: 'step', id: 'T1/S1', title: 'x', expected: [] }), false);
		assert.strictEqual(job.tasks[0].steps.length, 0);
		const work = jobOf(...WORK);
		apply(work, { e: 'step', id: 'T1/S1', title: 'The form with a name', expected: ['a form with a name'], revised: 'The name was forgotten' }, 60);
		const s = stepOf(work, 'T1/S1')!;
		assert.deepStrictEqual([s.title, s.expected, s.why, s.calledLike, s.files, s.gives, s.cases.length, s.attempts.length], ['The form with a name', ['a form with a name'], 'It is what people see', ['formOf(names) gives the HTML of a form'], ['page.html'], ['the form'], 2, 1]);
		assert.deepStrictEqual(s.revisions, [{ at: time(60), why: 'The name was forgotten', title: 'The form', expected: ['a form'] }]);
		assert.deepStrictEqual(work.tasks[0].plans[0].steps, ['T1/S1', 'T1/S2'], 'it is not in the plan twice');
	});

	test('test cases: written, tried before the work, taken out', () => {
		const job = jobOf(...WORK);
		const s = stepOf(job, 'T1/S1')!;
		assert.deepStrictEqual(copy(s.cases[0]), { id: 'T1/S1/C1', at: time(6), covers: 'a form', what: 'there is a form', how: 'file', kind: 'new', file: 'page.html', contains: '<form', by: 'verifier' });
		assert.strictEqual(apply(job, { e: 'case', id: 'T1/S1/C1', covers: 'x', what: 'something else', how: 'look', kind: 'new', by: 'program' }), false);
		assert.strictEqual(s.cases[0].what, 'there is a form');
		apply(job, { e: 'case_before', id: 'T1/S1/C1', got: 'pass', why: 'there was one' });
		apply(job, { e: 'case_out', id: 'T1/S1/C1', why: 'It was there before', quote: 'a new form' });
		assert.deepStrictEqual([s.cases[0].before, s.cases[0].out], [{ got: 'pass', why: 'there was one' }, { why: 'It was there before', quote: 'a new form' }]);
		assert.deepStrictEqual(countedCases(s).map(c => c.id), ['T1/S1/C2']);
	});

	test('an attempt from its first call to its judgment', () => {
		const job = jobOf(...WORK);
		const a = currentAttempt(stepOf(job, 'T1/S1'))!;
		apply(job, { e: 'before', on: 'T1/S1', n: 1, ref: '4' });
		apply(job, { e: 'action', on: 'T1/S1', n: 1, no: 12, tool: 'edit_file', target: 'page.html', why: 'the form', state: 'running' });
		apply(job, { e: 'action', on: 'T1/S1', n: 1, no: 12, tool: 'edit_file', target: 'page.html', state: 'ok', ms: 40, changed: ['page.html'] });
		apply(job, { e: 'action', on: 'T1/S1', n: 1, no: 13, tool: 'run_command', target: 'npm test', state: 'failed', ms: 900 });
		assert.deepStrictEqual(copy(a.actions), [
			{ no: 12, tool: 'edit_file', on: 'page.html', why: 'the form', state: 'ok', ms: 40, changed: ['page.html'], at: time(100) },
			{ no: 13, tool: 'run_command', on: 'npm test', state: 'failed', ms: 900, at: time(100) }
		]);
		apply(job, { e: 'report', on: 'T1/S1', n: 1, by: 'tool', text: 'The form is there', selfTest: ['opened it'], problems: ['no style'] }, 70);
		assert.deepStrictEqual(copy(a.report), { by: 'tool', text: 'The form is there', selfTest: ['opened it'], problems: ['no style'], at: time(70) });
		apply(job, { e: 'changed', on: 'T1/S1', n: 1, files: [{ path: 'page.html', change: 'created' }] });
		apply(job, { e: 'got', on: 'T1/S1', n: 1, id: 'T1/S1/C9', got: 'pass' });
		apply(job, { e: 'checking', on: 'T1/S1', n: 1 });
		assert.deepStrictEqual([a.before, a.files, a.checking, a.check], ['4', [{ path: 'page.html', change: 'created' }], true, []], 'a check begins with nothing');
		apply(job, { e: 'got', on: 'T1/S1', n: 1, id: 'T1/S1/C1', got: 'fail', why: 'no form', evidence: '<body>', ms: 5 });
		apply(job, { e: 'got', on: 'T1/S1', n: 1, id: 'T1/S1/C2', got: 'pass' });
		apply(job, { e: 'got', on: 'T1/S1', n: 1, id: 'T1/S1/C1', got: 'pass' });
		assert.deepStrictEqual(copy(a.check), [{ id: 'T1/S1/C1', got: 'pass' }, { id: 'T1/S1/C2', got: 'pass' }], 'a case that ran again has its newest result, at its place');
		assert.strictEqual(outcomeOf(a, 'T1/S1/C2')?.got, 'pass');
		assert.strictEqual(a.endedAt, undefined);
		apply(job, { e: 'judge', on: 'T1/S1', n: 1, by: 'judge', progress: 'partial', decision: 'retry', why: 'Almost', causes: ['executor'], evidence: ['C1'], next: 'the name', keep: false, corrected: 'the progress' }, 80);
		assert.deepStrictEqual(a.judgment, { by: 'judge', progress: 'partial', decision: 'retry', why: 'Almost', causes: ['executor'], evidence: ['C1'], next: 'the name', keep: false, corrected: 'the progress', at: time(80) });
		assert.deepStrictEqual([a.checking, a.endedAt], [false, time(80)]);
	});

	test('what an event does not say is empty, not missing', () => {
		const job = jobOf(...WORK, { e: 'report', on: 'T1/S1', n: 1, by: 'blocked', kind: 'impossible', text: 'It cannot be done' }, { e: 'judge', on: 'T1/S1', n: 1, by: 'rule', progress: 'progress', decision: 'continue', why: 'All tests passed' });
		const a = currentAttempt(stepOf(job, 'T1/S1'))!;
		assert.deepStrictEqual([a.report?.kind, a.report?.selfTest, a.report?.problems, a.judgment?.causes, a.judgment?.evidence], ['impossible', [], [], [], []]);
		const s = stepOf(job, 'T1/S2')!;
		assert.deepStrictEqual([s.why, s.files, s.gives], ['', [], []]);
	});

	test('a new attempt ends the one before, a number is used once', () => {
		const job = jobOf(...WORK, { e: 'checking', on: 'T1/S1', n: 1 });
		const [first] = stepOf(job, 'T1/S1')!.attempts;
		assert.strictEqual(apply(job, { e: 'attempt', on: 'T1/S1', n: 1, start: 'retry' }), false);
		assert.strictEqual(first.checking, true);
		assert.strictEqual(apply(job, { e: 'attempt', on: 'T1/S1', n: 2, start: 'resume' }, 90), true);
		assert.deepStrictEqual([first.endedAt, first.checking], [time(90), false], 'it was interrupted while it was tested: that is over');
		assert.deepStrictEqual(stepOf(job, 'T1/S1')!.attempts.map(a => [a.n, a.start]), [[1, 'first'], [2, 'resume']]);
	});

	test('when the job ends, and when a round begins after a crash, nothing is worked on or tested any more', () => {
		for (const over of [{ e: 'end', state: 'stopped' }, { e: 'start', id: 'job1', round: 2, request: 'Make a page' }] as const) {
			const job = jobOf(...WORK, { e: 'checking', on: 'T1/S1', n: 1 });
			const a = currentAttempt(stepOf(job, 'T1/S1'))!;
			assert.deepStrictEqual([a.checking, a.endedAt], [true, undefined]);
			apply(job, over, 95);
			assert.deepStrictEqual([a.checking, a.endedAt], [false, time(95)], over.e);
		}
		// one that was judged keeps its own time
		const job = jobOf(...WORK, { e: 'judge', on: 'T1/S1', n: 1, by: 'rule', progress: 'progress', decision: 'continue', why: 'All tests passed' }, { e: 'end', state: 'done' });
		assert.strictEqual(currentAttempt(stepOf(job, 'T1/S1'))!.endedAt, time(WORK.length));
	});

	test('what a task gives: the newest text of a result counts', () => {
		const job = jobOf(...WORK,
			{ e: 'artifact', task: 'T1', name: 'the form', from: 'T1/S1', text: 'one field' },
			{ e: 'artifact', task: 'T1', name: 'the style', from: 'T1/S2' },
			{ e: 'artifact', task: 'T1', name: 'the form', from: 'T1/S2', text: 'two fields' },
			{ e: 'result', task: 'T1', text: 'A page with a form', files: [{ path: 'page.html', change: 'created' }] });
		assert.deepStrictEqual(copy(job.tasks[0].artifacts), [{ name: 'the form', from: 'T1/S2', text: 'two fields' }, { name: 'the style', from: 'T1/S2' }]);
		assert.deepStrictEqual([job.tasks[0].result, job.tasks[0].files], ['A page with a form', [{ path: 'page.html', change: 'created' }]]);
	});

	test('the use of the models: per role and per task', () => {
		const job = jobOf({ e: 'task', id: 'T1', ...TASK },
			{ e: 'use', role: 'executor', what: 'work', task: 'T1', calls: 3, input: 100, output: 10, ms: 5 },
			{ e: 'use', role: 'verifier', what: 'cases', task: 'T1', calls: 1, input: 20, output: 2, ms: 1, error: 'no answer' },
			{ e: 'use', role: 'planner', what: 'plan', calls: 1, input: 7, output: 1, ms: 1 },
			{ e: 'use', role: 'judge', what: 'decide', task: 'T9', calls: 1, input: 3, output: 1, ms: 1 });
		assert.deepStrictEqual(job.tasks[0].use, { calls: 4, input: 120, output: 12, ms: 6 });
		assert.deepStrictEqual(job.use.executor, { calls: 3, input: 100, output: 10, ms: 5 });
		assert.deepStrictEqual(totalUse(job), { calls: 6, input: 130, output: 14, ms: 8 });
		// AI-80: what came from the cache of the provider, where it says so
		apply(job, { e: 'use', role: 'executor', what: 'work', task: 'T1', calls: 1, input: 50, output: 1, cached: 40, ms: 1 });
		apply(job, { e: 'use', role: 'judge', what: 'decide', calls: 1, input: 10, output: 1, cached: 8, ms: 1 });
		assert.deepStrictEqual([job.tasks[0].use.cached, job.use.executor.cached, job.use.planner.cached, totalUse(job).cached], [40, 40, undefined, 48]);
		const before = copy(job);
		assert.strictEqual(apply(job, { e: 'use', role: 'painter', what: 'x', task: 'T1', calls: 1, input: 1, output: 1, ms: 1 } as unknown as JobEventInput), false, 'a role of a newer version');
		assert.deepStrictEqual(copy(job), before);
	});

	test('an event that does not fit changes nothing: every kind that needs something that is not there', () => {
		const job = jobOf(...WORK);
		const before = copy(job);
		for (const ev of Object.values(LOST)) {
			if (ev) {
				assert.strictEqual(apply(job, ev), false, ev.e);
				assert.deepStrictEqual(copy(job), before, ev.e);
			}
		}
		for (const ev of [{ e: 'a_kind_of_later', id: 'T1' }, {}, { e: undefined }]) {
			assert.strictEqual(apply(job, ev as unknown as JobEventInput), false);
		}
		assert.deepStrictEqual(copy(job), before);
	});
});

suite('AI-07 jobModel: reading a job', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('ids', () => {
		assert.strictEqual(stepId('T1.2', 3), 'T1.2/S3');
		assert.strictEqual(caseId('T1.2/S3', 4), 'T1.2/S3/C4');
		assert.deepStrictEqual(['T1', 'T1.2/S3', 'T1.2/S3/C4'].map(taskOfId), ['T1', 'T1.2', 'T1.2']);
		assert.strictEqual(stepOfId('T1.2/S3/C4'), 'T1.2/S3');
		assert.strictEqual(traceId(jobOf(), 'T1/S2', 3), 'job1/T1/S2/a3');
	});

	test('how much is done: finished steps count, a split task by its parts', () => {
		const none = jobCounts(jobOf());
		assert.deepStrictEqual([none.tasks, none.share], [0, 0]);
		const job = jobOf(...WORK,
			{ e: 'req', id: 'R2', title: 'B', doneWhen: [] }, { e: 'req', id: 'R3', title: 'C', doneWhen: [] }, { e: 'req_state', id: 'R1', state: 'met' }, { e: 'req_state', id: 'R3', state: 'dropped' },
			{ e: 'step_state', id: 'T1/S1', state: 'unproven' }, { e: 'task_state', task: 'T1', state: 'running' },
			{ e: 'task', id: 'T2', ...TASK }, { e: 'split', task: 'T2' }, { e: 'task', id: 'T2.1', ...TASK, parent: 'T2', by: 'split' }, { e: 'task', id: 'T2.2', ...TASK, parent: 'T2', by: 'split' },
			{ e: 'task_state', task: 'T2.1', state: 'completed' });
		const c = jobCounts(job);
		assert.deepStrictEqual([c.tasks, c.completed, c.states.running, c.states.draft, c.requirements, c.met], [3, 1, 1, 1, 2, 1]);
		assert.ok(Math.abs(c.share - (1 / 3 + 1 + 0) / 3) < 1e-9, String(c.share));
	});
});

suite('AI-07 jobModel: JobStore', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/** A store whose clock goes on by one second at every look. */
	function store(id: string, earlier?: readonly JobEvent[], from = 0): JobStore {
		let n = from;
		return disposables.add(new JobStore(id, 'the words now', earlier, () => new Date(time(n++))));
	}

	test('an event gets its time, is applied, and then told', () => {
		const s = store('job1');
		assert.deepStrictEqual([s.job.id, s.job.at, s.job.request, s.version], ['job1', time(0), 'the words now', 0]);
		const seen: [string, string, number][] = [];
		disposables.add(s.onDidAdd(ev => seen.push([ev.e, ev.at, s.job.tasks.length])));
		s.add({ e: 'start', id: 'job1', round: 1, request: 'the words now' });
		const ev = s.add({ e: 'task', id: 'T1', ...TASK });
		assert.deepStrictEqual(ev, { e: 'task', id: 'T1', ...TASK, at: time(2) });
		assert.deepStrictEqual(seen, [['start', time(1), 0], ['task', time(2), 1]], 'the job has it already when it is told');
		assert.strictEqual(s.version, 2);
		assert.deepStrictEqual(s.events.map(e => e.e), ['start', 'task']);
	});

	test('earlier events: the same job goes on, only new events are told', () => {
		const first = store('job1');
		WORK.forEach(ev => first.add(ev));
		first.add({ e: 'end', state: 'stopped' });
		const second = store('another id', first.events, 40);
		assert.strictEqual(second.version, first.version);
		assert.strictEqual(second.job.id, 'job1', 'the id of the first round');
		assert.deepStrictEqual(copy(second.job), { ...copy(first.job), at: time(1) }, 'its time is the one of its first event');
		const told: JobEvent[] = [];
		disposables.add(second.onDidAdd(ev => told.push(ev)));
		second.add({ e: 'start', id: 'job1', round: 2, request: 'Make a page' });
		assert.deepStrictEqual(told.map(e => e.e), ['start']);
		assert.deepStrictEqual([second.job.round, second.job.phase, second.job.end, second.job.tasks.length], [2, 'working', undefined, 1]);
		assert.strictEqual(first.job.round, 1, 'the events are shared, the job is not');
	});

	test('earlier events whose first line was lost still give the rest', () => {
		const s = store('new id', [{ e: 'task', id: 'T1', ...TASK, at: time(3) }], 9);
		assert.deepStrictEqual([s.job.id, s.job.at, s.job.request, taskOf(s.job, 'T1')?.title], ['new id', time(9), 'the words now', 'Write the page']);
	});

	test('the job is the sum of its events: reading them again gives the same job', () => {
		const s = store('job1');
		const more: readonly JobEventInput[] = [
			...WORK, { e: 'goal', goal: 'A page', constraints: ['no colours'] }, { e: 'question', id: 'Q1', question: 'Which?' }, { e: 'reply', id: 'Q1', reply: 'this' },
			{ e: 'task_state', task: 'T1', state: 'running' }, { e: 'report', on: 'T1/S1', n: 1, by: 'text', text: 'done' }, { e: 'got', on: 'T1/S1', n: 1, id: 'T1/S1/C1', got: 'pass' },
			{ e: 'judge', on: 'T1/S1', n: 1, by: 'rule', progress: 'progress', decision: 'continue', why: 'The test passed' }, { e: 'step_state', id: 'T1/S1', state: 'accepted' },
			{ e: 'use', role: 'executor', what: 'work', task: 'T1', calls: 1, input: 1, output: 1, ms: 1 }, { e: 'task_state', task: 'T1', state: 'completed' }, { e: 'end', state: 'done' }
		];
		more.forEach(ev => s.add(ev));
		const again = jobOfEvents(s.events);
		assert.deepStrictEqual(copy(again), { ...copy(s.job), at: time(1) }, 'its time is the one of its first event');
		assert.strictEqual(jobOfEvents([]), undefined);
		assert.strictEqual(jobOfEvents(s.events.slice(1)), undefined, 'without its first event there is no id');
	});

	test('nothing of a job is shared with another one', () => {
		const [a, b] = [newJob('a', time(0), 'x'), newJob('b', time(0), 'x')];
		apply(a, { e: 'use', role: 'judge', what: 'x', calls: 1, input: 1, output: 1, ms: 1 });
		apply(a, { e: 'task', id: 'T1', ...TASK });
		assert.deepStrictEqual([b.use.judge.calls, b.tasks.length], [0, 0]);
		assert.strictEqual((a.tasks[0] as IJobTask).use.calls, 0);
	});
});
