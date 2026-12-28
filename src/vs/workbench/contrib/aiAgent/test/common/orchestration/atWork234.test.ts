/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AgentLoopEvent } from '../../../common/agentLoop.js';
import { beginningNow, jobNow, replyWords, stepNow, stepsAtWork, testNow, verifierNow } from '../../../common/orchestration/atWork.js';
import { stepFields } from '../../../common/orchestration/jobText.js';
import { JobEvent, JobEventInput, JobStore, stepOf } from '../../../common/orchestration/jobModel.js';
import { IWebJob, webStepsOfJob } from '../../../common/orchestration/jobWebSteps.js';
import { RepliesNow, repliesOf } from '../../../common/orchestration/repliesNow.js';
import { PlayedJob, read } from './jobSamples.js';

suite('UI-234: what is being done now, and since when', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const on = 'T1/S1';

	/** Two tasks; the first has a step with three tests, one of them can only be read. */
	function job(): PlayedJob {
		const j = store.add(new PlayedJob('Do it'));
		const task = (id: string): JobEventInput => ({ e: 'task', id, title: `Task ${id}`, why: '', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' });
		const test = (n: number, how: 'command' | 'look'): JobEventInput => ({ e: 'case', id: `${on}/C${n}`, covers: '', what: `Test number ${n}`, how, kind: 'new', by: 'verifier', ...(how === 'command' ? { command: `t${n}` } : {}) });
		j.add(task('T1'), task('T2'), { e: 'task_state', task: 'T1', state: 'running' }, { e: 'plan', task: 'T1', v: 1, by: 'planner' }, { e: 'step', id: on, title: 'Do 1', expected: [] },
			{ e: 'step_state', id: on, state: 'running' }, test(1, 'command'), test(2, 'command'), test(3, 'look'));
		return j;
	}
	const step = (j: PlayedJob) => stepOf(j.job, on)!;
	const last = (j: PlayedJob) => Date.parse(j.events.at(-1)!.at);
	const none = (j: PlayedJob) => stepFields(j.job, step(j)).slice(5).map(f => f.text ?? `(${f.none})`);

	test('the test that runs is named with its place in the list; again, waiting and before the work are said', () => {
		const j = job();
		const words = (more: Partial<{ as: 'before' | 'again' | 'waits'; for: string[]; also: string[] }>) => {
			j.add({ e: 'trying', on, n: 1, id: `${on}/C2`, ...more });
			const t = testNow(j.job, step(j))!;
			assert.strictEqual(t.since, last(j), 'the time counts from this event');
			return [t.words, t.short, t.waits, verifierNow(j.job, step(j))?.words];
		};
		assert.deepStrictEqual([words({}), words({ as: 'again' }), words({ as: 'waits', for: ['T2'] }), words({ as: 'before' })], [
			['Test 2 of 3 is running', 'running', false, 'testing'], ['Test 2 of 3 is running once more', 'running once more', false, 'testing'],
			['Test 2 of 3 waits for T2', 'waits for T2', true, 'waiting'], ['Test 2 of 3 is tried before the work', 'tried before the work', false, 'testing']
		]);
		// AI-51: one start of the program for several tests
		const also = [`${on}/C1`, `${on}/C3`];
		assert.deepStrictEqual([words({ also }), words({ also, as: 'again' }), words({ also: also.slice(1), as: 'before' })], [
			['Test 2 of 3 and 2 others are running together', 'running together', false, 'testing'], ['Test 2 of 3 and 2 others are running once more', 'running once more', false, 'testing'],
			['Test 2 of 3 and 1 other are tried before the work', 'tried before the work', false, 'testing']
		]);
		assert.deepStrictEqual([testNow(j.job, step(j))!.also, stepNow(j.job, step(j)).words], [[`${on}/C3`], 'test 2 of 3 and 1 other are tried before the work']);
	});

	test('a test of an earlier step runs with the last one: it is seen there only; at the end of the job it is seen in its own step', () => {
		const j = job();
		const two = 'T1/S2';
		j.add({ e: 'step_state', id: on, state: 'accepted' }, { e: 'step', id: two, title: 'Do 2', expected: [] }, { e: 'case', id: `${two}/C1`, covers: '', what: 'Test of 2', how: 'command', kind: 'new', by: 'verifier', command: 'x' }, { e: 'step_state', id: two, state: 'checking' },
			{ e: 'attempt', on: two, n: 1, start: 'first' }, { e: 'checking', on: two, n: 1 }, { e: 'trying', on, n: 0, id: `${on}/C2` });
		const seen = () => [on, two].map(id => testNow(j.job, stepOf(j.job, id)!)?.words);
		assert.deepStrictEqual([seen(), stepsAtWork(j.job).map(x => x.step.id)], [[undefined, 'Test 3 of 3 is running'], [two]]);
		j.add({ e: 'got', on: two, n: 1, id: `${on}/C2`, got: 'pass' }, { e: 'judge', on: two, n: 1, by: 'rule', progress: 'progress', decision: 'continue', why: '' }, { e: 'step_state', id: two, state: 'accepted' }, { e: 'task_state', task: 'T1', state: 'completed' });
		assert.deepStrictEqual([seen(), stepsAtWork(j.job)], [[undefined, undefined], []]);
		j.add({ e: 'trying', on, n: 0, id: `${on}/C1` });
		assert.deepStrictEqual([seen(), stepsAtWork(j.job).map(x => x.step.id)], [['Test 1 of 3 is running', undefined], [on]]);
	});

	test('from the work to the decision: every moment says what goes on; nothing is left when it is over', () => {
		const j = job();
		const now = () => [stepNow(j.job, step(j)).words, ...none(j)];
		const waits = '(Waits for the check)';
		j.add({ e: 'attempt', on, n: 1, start: 'first' }, { e: 'report', on, n: 1, by: 'text', text: 'done' }, { e: 'checking', on, n: 1 });
		assert.deepStrictEqual(now(), ['testing, 0 of 3 done', 'Being tested: 0 of 3 tests done', waits, waits]);
		j.add({ e: 'trying', on, n: 1, id: `${on}/C1` });
		assert.deepStrictEqual(now(), ['test 1 of 3 is running', 'Test 1 of 3 is running', waits, waits]);
		j.add({ e: 'got', on, n: 1, id: `${on}/C1`, got: 'pass' }, { e: 'trying', on, n: 1, id: `${on}/C2` });
		assert.strictEqual(now()[0], 'test 2 of 3 is running');
		j.add({ e: 'got', on, n: 1, id: `${on}/C2`, got: 'pass' }, { e: 'asks', role: 'verifier', what: 'look at the work', task: 'T1', on });
		assert.deepStrictEqual([now(), stepNow(j.job, step(j)).since], [['the Verifier reads the work', 'The Verifier reads the work', waits, waits], last(j)]);
		j.add({ e: 'use', role: 'verifier', what: 'look at the work', task: 'T1', on, calls: 1, input: 1, output: 1, ms: 1 }, { e: 'got', on, n: 1, id: `${on}/C3`, got: 'fail' }, { e: 'asks', role: 'judge', what: 'decide', task: 'T1', on });
		assert.deepStrictEqual(now(), ['the Judge decides', '2 of 3 tests passed, 1 failed', '(The Judge decides)', '(The Judge decides)']);
		assert.ok(stepFields(j.job, step(j), undefined, false).every(f => f.none !== 'The Judge decides'), 'a run that was cut off is not at work');
		j.add({ e: 'end', state: 'stopped' });
		assert.deepStrictEqual([step(j).trying, j.job.asking], [undefined, []]);
	});

	test('the tests are written, and the look at everything at the end', () => {
		const j = job();
		j.add({ e: 'asks', role: 'verifier', what: 'write the test cases', task: 'T1', on });
		assert.deepStrictEqual([stepNow(j.job, step(j)).words, jobNow(j.job, j.events)], ['the Verifier writes the tests', undefined]);
		j.add({ e: 'asks', role: 'verifier', what: 'check the finished work against the request' });
		assert.deepStrictEqual(jobNow(j.job, j.events), { words: 'Checking the finished work', since: last(j) });
	});

	test('UI-237: the final check says what it is, which test of all runs, and that the task itself is finished; a task it adds is work again', async () => {
		const j = job();
		const [two, own] = ['T2/S1', () => { const now = jobNow(j.job, j.events); return now && [now.words, now.since]; }];
		j.add({ e: 'step_state', id: on, state: 'accepted' }, { e: 'result', task: 'T1', text: '', files: [{ path: 'a.txt', change: 'changed' }] }, { e: 'task_state', task: 'T1', state: 'completed' },
			{ e: 'task_state', task: 'T2', state: 'running' }, { e: 'plan', task: 'T2', v: 1, by: 'planner' }, { e: 'step', id: two, title: 'Do 2', expected: [] },
			// (the first is the same command as one of T1: it runs once)
			...['t2', 't9'].map((command, i): JobEventInput => ({ e: 'case', id: `${two}/C${i + 1}`, covers: '', what: `Test ${command}`, how: 'command', kind: 'new', by: 'verifier', command })),
			{ e: 'step_state', id: two, state: 'accepted' }, { e: 'result', task: 'T2', text: '', files: [{ path: 'b.txt', change: 'changed' }] }, { e: 'task_state', task: 'T2', state: 'completed' });
		assert.strictEqual(own(), undefined);
		j.add({ e: 'phase', phase: 'accepting' });
		const began = last(j);
		assert.deepStrictEqual(own(), ['Final check', began]);
		j.add({ e: 'trying', on, n: 1, id: `${on}/C2` });
		assert.deepStrictEqual([own(), stepNow(j.job, step(j))], [['Running the tests of all tasks again, test 2 of 3', began], { words: 'finished; test 2 of 3 is running again', since: last(j) }]);
		j.add({ e: 'trying', on, n: 1 }, { e: 'trying', on: two, n: 1, id: `${two}/C2` });
		assert.deepStrictEqual([own(), stepNow(j.job, stepOf(j.job, two)!).words], [['Running the tests of all tasks again, test 3 of 3', began], 'finished; test 2 of 2 is running again']);
		// AI-51: one start for both tests of T2
		j.add({ e: 'trying', on: two, n: 1, id: `${two}/C1`, also: [`${two}/C2`] });
		assert.deepStrictEqual([own(), stepNow(j.job, stepOf(j.job, two)!).words], [['Running the tests of all tasks again, test 2 of 3 and 1 other', began], 'finished; test 1 of 2 and 1 other are running again']);
		j.add({ e: 'trying', on: two, n: 1, id: `${two}/C1`, as: 'again', also: [`${two}/C2`] });
		assert.deepStrictEqual(own(), ['Running test 2 of 3 and 1 other once more', began]);
		// one that was stopped runs once more at the end
		j.add({ e: 'trying', on: two, n: 1 }, { e: 'trying', on, n: 1, id: `${on}/C1`, as: 'again' });
		assert.deepStrictEqual([own(), stepNow(j.job, step(j)).words], [['Running test 1 of 3 once more', began], 'finished; test 1 of 3 is running once more']);
		j.add({ e: 'trying', on, n: 1 }, { e: 'trying', on: two, n: 1, id: `${two}/C2` });
		const w: IWebJob = { job: j.job, events: j.events, running: true, protectedCalls: new Set(), callText: async () => '' };
		assert.deepStrictEqual((await webStepsOfJob(w, { now: true }, t => t)).now!.map(n => [n.text, n.what]), [['Running the tests of all tasks again, test 3 of 3', undefined], ['T2: finished; test 2 of 2 is running again', 'Test t9']]);
		j.add({ e: 'trying', on: two, n: 1 }, { e: 'asks', role: 'verifier', what: 'check the finished work against the request' });
		assert.deepStrictEqual(own(), ['Final check: comparing the finished work with your request', last(j)]);
		j.add({ e: 'use', role: 'verifier', what: 'check the finished work against the request', calls: 1, input: 1, output: 1, ms: 1 }, { e: 'task', id: 'T3', title: 'Repair', why: '', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'acceptance' }, { e: 'task_state', task: 'T3', state: 'running' });
		assert.strictEqual(own(), undefined);
	});

	test('UI-237: the text for the user is checked: that is no check of the work', () => {
		const j = job();
		j.add({ e: 'phase', phase: 'writing' }, { e: 'asks', role: 'verifier', what: 'check the text' });
		assert.deepStrictEqual(jobNow(j.job, j.events), { words: 'Checking the answer', since: last(j) });
	});

	test('a reply: asked for, being written, there; two conversations do not mix', () => {
		const replies = new RepliesNow();
		const [a, b] = [{}, {}];
		const place = { role: 'executor' as const, task: 'T1', step: on };
		const words = () => { const r = replies.of('executor', on); return r && [replyWords(r, true), r.since]; };
		replies.event(a, { kind: 'step_start', step: 1 }, place, 100);
		replies.event(b, { kind: 'step_start', step: 1 }, { role: 'verifier', task: 'T1', step: on }, 200);
		assert.deepStrictEqual(words(), ['waiting for the model', 100]);
		// (AI-81: what a call that failed cost is no reply)
		const none = { input: 1, output: 1 };
		replies.event(a, { kind: 'usage', step: 1, usage: none, total: none, failed: true }, place, 150);
		assert.deepStrictEqual(words(), ['waiting for the model', 100]);
		replies.writing(a, { step: 1, part: 'thinking', chars: 40, since: 300 }, place);
		assert.deepStrictEqual(words(), ['thinking', 300]);
		replies.writing(a, { step: 1, part: 'arguments', chars: 12_900, since: 300 }, place);
		assert.deepStrictEqual(words(), ['writing a tool call, 12k characters', 300]);
		const { version } = replies;
		replies.writing(a, { step: 1, part: 'arguments', chars: 0, since: 300 }, place);
		assert.deepStrictEqual([words(), replies.version > version, replies.of('verifier', on)?.since], [undefined, true, 200]);
		// a conversation that does not say how far its reply is
		replies.event(a, { kind: 'step_start', step: 2 }, place, 400);
		replies.event(a, { kind: 'text_delta', step: 2, text: 'Hello' }, place, 500);
		assert.deepStrictEqual(words(), ['writing a reply', 500]);
		replies.event(a, { kind: 'tool_call', step: 2, call: { id: 'x', name: 'y', args: {} } } as AgentLoopEvent, place);
		assert.strictEqual(words(), undefined);
	});

	test('UI-235: the first minutes: getting ready, then planning, each with its time; also when a run goes on', async () => {
		const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 10, 0, s)).toISOString();
		const ev = (s: number, e: JobEventInput) => ({ ...e, at: at(s) }) as JobEvent;
		const { job: empty } = store.add(new JobStore('j', 'Do it'));
		const start = ev(0, { e: 'start', id: 'j', round: 1, request: 'Do it', model: 'm' });
		const plans = ev(100, { e: 'phase', phase: 'planning' });
		assert.deepStrictEqual([
			beginningNow(empty, [start]), beginningNow(empty, [start], Date.parse(at(0)) - 5000), beginningNow(empty, [start, plans]), beginningNow(empty, [start, plans, ev(200, { e: 'phase', phase: 'working' })]),
			// Continue: what is there from before is read again first
			beginningNow(empty, [start, plans, ev(200, { e: 'phase', phase: 'working' }), ev(300, { e: 'start', id: 'j', round: 2, request: 'Do it', model: 'm' })])
		], [
			{ words: 'Getting ready', since: Date.parse(at(0)) }, { words: 'Getting ready', since: Date.parse(at(0)) - 5000 }, { words: 'Planning the work', since: Date.parse(at(100)) }, undefined,
			{ words: 'Getting ready', since: Date.parse(at(300)) }
		]);
	});

	test('AI-37: a reply that breaks off is waited for again, and its time and its characters begin anew', () => {
		const replies = new RepliesNow();
		const a = {};
		const place = { role: 'executor' as const, task: 'T1', step: on };
		const words = () => { const r = replies.of('executor', on); return r && [replyWords(r, true), r.since]; };
		replies.event(a, { kind: 'step_start', step: 1 }, place, 100);
		replies.writing(a, { step: 1, part: 'text', chars: 5000, since: 300 }, place, 900);
		replies.event(a, { kind: 'reply_dropped', step: 1 }, place, 1000);
		const seen = [words()];
		// (the engine still says when the first try began)
		replies.writing(a, { step: 1, part: 'text', chars: 1200, since: 300 }, place, 2000);
		seen.push(words());
		replies.writing(a, { step: 1, part: 'text', chars: 2400, since: 300 }, place, 3000);
		seen.push(words());
		// without a word of how far it is, the text itself says that it comes; what is told later does not change since when
		replies.event(a, { kind: 'reply_dropped', step: 1 }, place, 4000);
		replies.event(a, { kind: 'text_delta', step: 1, text: 'Hello' }, place, 5000);
		replies.writing(a, { step: 1, part: 'text', chars: 1000, since: 300 }, place, 6000);
		seen.push(words());
		assert.deepStrictEqual(seen, [['waiting for the model', 1000], ['writing a reply, 1k characters', 2000], ['writing a reply, 2k characters', 2000], ['writing a reply, 1k characters', 5000]]);
		// the next reply counts from its own first piece
		replies.event(a, { kind: 'step_start', step: 2 }, place, 7000);
		replies.writing(a, { step: 2, part: 'text', chars: 1000, since: 7500 }, place, 8000);
		assert.deepStrictEqual(words(), ['writing a reply, 1k characters', 7500]);
		// it went round and was ended: that reply is over, with or without a part that counts
		for (const kept of [undefined, 'Half of it']) {
			replies.event(a, { kind: 'step_start', step: 3 }, place, 9000);
			replies.event(a, { kind: 'reply_dropped', step: 3, because: 'It repeated itself.', ...(kept ? { kept } : {}) }, place, 9500);
			assert.strictEqual(words(), undefined);
		}
	});

	test('the phone: a line for each thing that goes on, with how long; every text goes through the mask', async () => {
		const j = job();
		const w: IWebJob = { job: j.job, events: j.events, running: true, protectedCalls: new Set(), callText: async () => '' };
		const now = async (more = {}) => (await webStepsOfJob({ ...w, ...more }, { now: true }, t => t.replace('number 2', '***')));
		j.add({ e: 'attempt', on, n: 1, start: 'first' });
		j.begin(on, 1, read('a.ts'));
		let got = await now();
		assert.deepStrictEqual([got.rows, got.now!.map(n => [n.text, typeof n.ms])], [undefined, [['T1: working', 'number']]], 'a call that runs has its time');
		repliesOf(j.job).writing({}, { step: 1, part: 'text', chars: 3400, since: Date.now() }, { role: 'executor', task: 'T1', step: on });
		assert.strictEqual((await now()).now![0].text, 'T1: writing a reply, 3k characters');
		j.add({ e: 'report', on, n: 1, by: 'text', text: 'done' }, { e: 'checking', on, n: 1 }, { e: 'trying', on, n: 1, id: `${on}/C2` });
		got = await now();
		assert.deepStrictEqual(got.now!.map(n => [n.text, n.what]), [['T1: test 2 of 3 is running', 'Test ***']]);
		assert.strictEqual((await now({ running: false })).now, undefined);
		assert.ok((await webStepsOfJob(w, {}, t => t)).now?.length, 'also with the rows');
	});
});
