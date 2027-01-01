/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAiAgentLiveRun } from '../../../browser/aiAgentLiveRuns.js';
import { keptCallTexts } from '../../../browser/liveStepsForWeb.js';
import { webGraphOfJob } from '../../../browser/orchestration/jobForWeb.js';
import { CALL_NOT_ENDED } from '../../../browser/orchestration/savedJob.js';
import { GRAPH_BOX } from '../../../common/orchestration/jobGraphLayout.js';
import { IWebJob } from '../../../common/orchestration/jobWebSteps.js';
import { applyJobEvent, JobEvent, JobEventInput, newJob, ONE_AI } from '../../../common/orchestration/jobModel.js';
import { repliesOf } from '../../../common/orchestration/repliesNow.js';
import { lazyRecordTexts, mapRecordTexts, PROTECTED_NOT_RECORDED } from '../../../common/protectedRecord.js';
import { WebPart } from '../../../common/webGraph.js';

/* UI-236 (ANYAG-1184): the graph of the tasks and the inside of a task for the phone. */

const AT = '2026-12-26T00:00:00.000Z';
const SECRET = '/p/Vault/plan.txt';
const safe = (t: string) => t.replaceAll('/p/Vault', '[protected]').replaceAll('sk-12345', '[secret]');

function run(more: readonly JobEventInput[] = [], w: Partial<IWebJob> = {}): IWebJob {
	const task = (id: string, title: string): JobEventInput => ({ e: 'task', id, title, serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' });
	const list: readonly JobEventInput[] = [
		{ e: 'phase', phase: 'working' },
		task('T1', 'Table of the users'), task('T2', `Login page of ${SECRET}`), task('T3', 'Reset e-mail'),
		{ e: 'need', task: 'T2', on: 'T1', kind: 'data', state: 'met' }, { e: 'need', task: 'T3', on: 'T2', kind: 'logical', state: 'open' },
		{ e: 'plan', task: 'T2', v: 1, by: 'planner' },
		{ e: 'step', id: 'T2/S1', title: 'Draw the page', expected: ['There is a page'] }, { e: 'step', id: 'T2/S2', title: 'Check the password', expected: ['sk-12345 is not in the page'] },
		{ e: 'case', id: 'T2/S1/C1', what: 'The page opens', covers: 'There is a page', how: 'command', kind: 'new', command: 'test page', by: 'verifier' },
		{ e: 'task_state', task: 'T1', state: 'completed' }, { e: 'task_state', task: 'T2', state: 'running' }, { e: 'task_state', task: 'T3', state: 'blocked' },
		{ e: 'action', on: 'T2', n: 0, no: 3, tool: 'read_file', target: 'Zebrafish.txt', why: 'Zebrafish', state: 'ok' },
		{ e: 'step_state', id: 'T2/S1', state: 'running' },
		{ e: 'attempt', on: 'T2/S1', n: 1, start: 'first' },
		{ e: 'action', on: 'T2/S1', n: 1, no: 1, tool: 'read_file', target: SECRET, state: 'ok' },
		...more
	];
	const events = list.map((e): JobEvent => ({ ...e, at: AT } as JobEvent));
	const job = newJob('J1', AT, 'request');
	events.forEach(e => applyJobEvent(job, e));
	return { job, events, running: true, protectedCalls: new Set([1, 3]), noReason: new Set([3]), callText: async no => `the call ${no} with sk-12345`, ...w };
}

const words = (p: WebPart): string => typeof p === 'string' ? p : (p.n ?? []).map(words).join(p.t === 'span' || p.t === 'button' ? '' : '\n');
const all = (parts: readonly WebPart[]): Exclude<WebPart, string>[] => parts.flatMap(p => typeof p === 'string' ? [] : [p, ...all(p.n ?? [])]);

suite('UI-236: the graph for the phone', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('UI-246: one AI does all of it: the phone sees its stages, and inside of one its requirements', async () => {
		const events = ([
			{ e: 'start', id: 'J2', round: 1, request: 'request', flow: ONE_AI },
			{ e: 'stage', id: 'S1', title: `Read ${SECRET}`, needs: [] }, { e: 'stage', id: 'S2', title: 'The page', needs: ['S1'] },
			{ e: 'req', id: 'R1', title: 'It is read', doneWhen: [], stage: 'S1' }, { e: 'req', id: 'R2', title: 'It is shown', doneWhen: [], stage: 'S2' },
			{ e: 'task', id: 'T1', title: 'All of it', serves: ['R1', 'R2'], output: 'change', doneWhen: [], size: 'small', by: 'plan' },
			{ e: 'plan', task: 'T1', v: 1, by: 'program' }, { e: 'step', id: 'T1/S1', title: 'All of it', expected: [] }, { e: 'phase', phase: 'working' }, { e: 'attempt', on: 'T1/S1', n: 1, start: 'first' },
			{ e: 'req_now', working: ['R2'] }, { e: 'stage_now', id: 'S2' }, { e: 'action', on: 'T1/S1', n: 1, no: 7, tool: 'anyagent_read_file', target: `${SECRET}/plan.txt`, state: 'ok' }
		] as JobEventInput[]).map((e): JobEvent => ({ ...e, at: AT } as JobEvent));
		const job = newJob('J2', AT, 'request');
		events.forEach(e => applyJobEvent(job, e));
		const w: IWebJob = { ...run(), job, events };
		const { head, graph } = await webGraphOfJob(w, { width: 360 }, safe);
		const { boxes } = graph!;
		const inside = (await webGraphOfJob(w, { width: 360, task: 'Stage 2' }, safe)).task!;
		assert.deepStrictEqual([boxes.map(b => `${b.id} ${b.title}`.trim()), inside.id, /It is shown/.test(inside.parts.map(words).join()), /It is read/.test(inside.parts.map(words).join())],
			[['Read the task', 'Work', 'Stage 1 Read [protected]/plan.txt', 'Stage 2 The page', 'Check', 'Corrections', 'Check again', 'Result'], 'Stage 2', true, false]);
		assert.deepStrictEqual([boxes.filter(b => b.frame).map(b => b.id), boxes.filter(b => b.toCome).map(b => b.id)], [['Work'], ['Check', 'Corrections', 'Check again', 'Result']], 'UI-259: they are there from the beginning, still to come');
		const line = head!.map(words).join(' ');
		assert.ok(/Step 1 Work on R2 \u00b7 working \u00b7 Stage 2 The page/.test(line) && /1 being worked on, 1 not named by the AI yet/.test(line), line);
		const open = (await webGraphOfJob(w, { width: 360, task: 'Stage 2', open: ['f:R2', 'f:R2:s1', 'f:R2:7'] }, safe)).task!.parts.map(words).join(' ');
		assert.ok(/1 action/.test(open) && /\[protected\]\/plan\.txt/.test(open) && !open.includes(SECRET), open);
		// what the AI said before a protected call is not told, but the numbers of the steps are those of the computer
		const said = (no: number, words: string): JobEvent => ({ e: 'action', on: 'T1/S1', n: 1, no, tool: 'anyagent_read_file', target: 'b.txt', said: words, state: 'ok', at: AT });
		const hidden = [said(8, 'Zebrafish is the word.'), said(9, 'Now the page.')];
		const other = newJob('J2', AT, 'request');
		[...events, ...hidden].forEach(e => applyJobEvent(other, e));
		const steps = (await webGraphOfJob({ ...run(), job: other, events: [...events, ...hidden], protectedCalls: new Set([8]) }, { width: 360, task: 'T1', open: ['n:steps'] }, safe)).task!.parts.map(words).join(' ');
		assert.ok(/Step 2 Work on R2/.test(steps) && /Step 3 Now the page/.test(steps) && !/Zebrafish/.test(steps), steps);
		const more = ([
			{ e: 'req', id: 'R2', title: 'It is shown', doneWhen: ['it opens'] }, { e: 'case', id: 'T1/S1/C1', covers: 'It is shown', what: 'it opens', how: 'look', kind: 'new', by: 'verifier' },
			{ e: 'checking', on: 'T1/S1', n: 1 }, { e: 'req_now', checking: ['R2'] }, { e: 'look_try', on: 'T1/S1', n: 1, no: 1, command: `cat ${SECRET}/plan.txt`, cases: ['T1/S1/C1'] }
		] as JobEventInput[]).map((e): JobEvent => ({ ...e, at: AT } as JobEvent));
		more.forEach(e => applyJobEvent(job, e));
		const tried = (await webGraphOfJob({ ...w, events: [...events, ...more] }, { width: 360, task: 'Stage 2', open: ['q:R2'] }, safe)).task!.parts.map(words).join(' ');
		assert.ok(/1 check/.test(tried) && /cat \[protected\]\/plan\.txt/.test(tried) && !tried.includes(SECRET), tried);
	});

	test('the tasks have the places, words, icons and lines of the graph on the computer, and it says how far the work is', async () => {
		const g = await webGraphOfJob(run(), { width: 360 }, safe);
		const { boxes, lines, direction, width } = g.graph!;
		assert.deepStrictEqual(boxes.map(b => [b.id, b.title, b.icon, b.tone, b.spin, b.lines[0]]), [
			['T1', 'Table of the users', 'pass-filled', 'ok', undefined, 'Done'],
			['T2', 'Login page of [protected]/plan.txt', 'loading', 'run', true, 'Running, step 1 of 2'],
			['T3', 'Reset e-mail', 'clock', 'muted', undefined, boxes[2].lines[0]],
			['Run tests again', '', 'beaker', 'muted', undefined, 'Not started'],
			['Final check', '', 'checklist', 'muted', undefined, 'Not started']
		]);
		assert.match(boxes[2].lines.join(' '), /T2/, 'what it waits for');
		assert.deepStrictEqual([direction, boxes.every(b => b.w === GRAPH_BOX.width && b.x + b.w <= width), boxes[0].y < boxes[1].y && boxes[1].y < boxes[2].y], ['down', true, true]);
		assert.deepStrictEqual(lines.map(l => [l.kind, l.state]).sort(), [['completion', 'open'], ['completion', 'open'], ['data', 'met'], ['logical', 'open']]);
		const head = g.head!.map(words).join('\n');
		assert.match(head, /1 of 3 tasks done/);
		assert.deepStrictEqual(all(g.head!).filter(p => p.task).map(p => p.task), ['T2'], 'a tap on what goes on opens its task');
		assert.strictEqual(all(g.head!).filter(p => p.grow).length, 3);
		assert.strictEqual((await webGraphOfJob(run(), { width: 1000 }, safe)).graph!.direction, 'right');
	});

	test('the inside of a task: the step it is at is open; other rows open by their name; a call is read only then', async () => {
		const w = run([{ e: 'action', on: 'T2/S1', n: 1, no: 2, tool: 'write_file', target: 'page.html', state: 'ok' }]);
		const first = await webGraphOfJob(w, { task: 'T2' }, safe);
		assert.deepStrictEqual(first.task!.open, ['s:T2/S1']);
		const text = first.task!.parts.map(words).join('\n');
		for (const said of ['Draw the page', 'Check the password', 'Executor', 'Verifier', 'Judge', 'The page opens']) {
			assert.ok(text.includes(said), said);
		}
		const names = all(first.task!.parts).filter(p => p.k !== undefined).map(p => p.k!);
		assert.ok(names.includes('p:T2/S1:actions') && names.includes('p:T2/S1:check:T2/S1/C1') && names.includes('s:T2/S2'), names.join(' '));
		const open = ['s:T2/S1', 'p:T2/S1:actions', 'c:1', 'c:2', 'p:T2/S1:check:T2/S1/C1'];
		const opened = (await webGraphOfJob(w, { task: 'T2', open }, safe)).task!.parts.map(words).join('\n');
		assert.ok(opened.includes('the call 2 with [secret]') && !opened.includes('the call 1') && opened.includes(PROTECTED_NOT_RECORDED), opened);
		assert.ok(opened.includes('test page'), 'the command of the test');
	});

	test('nothing protected and no key leaves, whatever is open; no buttons of the computer, only names of classes that are known', async () => {
		const w = run();
		const got = [await webGraphOfJob(w, {}, safe), await webGraphOfJob(w, { task: 'T2', open: ['s:T2/S1', 's:T2/S2', 'p:T2/S1:actions', 'c:1', 'c:3', 'l:T2:planning', 'l:T2:after'] }, safe)];
		assert.match(JSON.stringify(got[1]), /Looked at before planning|After the last step/);
		assert.doesNotMatch(JSON.stringify(got), /Vault|sk-12345|Zebrafish/);
		const parts = [...all(got[0].head!), ...all(got[1].task!.parts)];
		assert.deepStrictEqual(parts.filter(p => p.t === 'button').filter(p => p.task === undefined && p.k === undefined), []);
		assert.deepStrictEqual(parts.flatMap(p => p.c?.split(' ') ?? []).filter(c => !/^(job|codicon|acc-pill)/.test(c)), []);
	});

	test('nothing new: only that is said, until an event or a reply comes', async () => {
		const w = run();
		const { v } = await webGraphOfJob(w, { width: 360 }, safe);
		const again = await webGraphOfJob(w, { width: 360, known: v }, safe);
		assert.deepStrictEqual([again.same, again.graph, again.head], [true, undefined, undefined]);
		assert.ok((await webGraphOfJob(w, { width: 700, known: v }, safe)).graph, 'another width');
		repliesOf(w.job).event({}, { kind: 'step_start', step: 1 } as never, { role: 'executor', task: 'T2', step: 'T2/S1' });
		const now = await webGraphOfJob(w, { width: 360, known: v }, safe);
		assert.match(now.head!.map(words).join('\n'), /waiting for the model/);
	});

	test('a run that is over: nothing turns and no time counts up; without tasks, and for a task that is gone, it says why', async () => {
		const over = await webGraphOfJob(run([], { running: false }), {}, safe);
		assert.deepStrictEqual([over.running, over.graph!.boxes.filter(b => b.spin).length, all(over.head!).filter(p => p.since !== undefined).length], [false, 0, 0]);
		const empty: IWebJob = { ...run(), job: newJob('J2', AT, 'request'), events: [] };
		assert.match((await webGraphOfJob(empty, {}, safe)).none!, /as soon as the work is planned/);
		assert.match((await webGraphOfJob({ ...empty, running: false }, {}, safe)).none!, /ended before/);
		assert.match((await webGraphOfJob(run(), { task: 'T9' }, safe)).none!, /not there any more/);
	});

	test('a long run: only the texts that are drawn are masked, each of them whole and before it is cut', async () => {
		const long = (what: string) => `${what} ${'x'.repeat(5000)}`;
		const at = `${'deep/'.repeat(60)}sk-12345/${'more/'.repeat(60)}`;
		const w = run([
			{ e: 'action', on: 'T2', n: 0, no: 4, tool: 'read_file', target: at, why: long('sk-12345 is why'), state: 'ok' },
			...Array.from({ length: 300 }, (_, i): JobEventInput => ({ e: 'action', on: 'T2/S1', n: 1, no: 10 + i, tool: 'read_file', target: `file ${i}`, why: long(`reason ${i}`), state: 'ok' }))
		]);
		const seen: string[] = [];
		const mask = (t: string) => { seen.push(t); return safe(t); };
		await webGraphOfJob(w, {}, mask);
		assert.ok(seen.length < 150 && seen.every(t => t.length < 1000), `${seen.length} texts for the graph`);
		seen.length = 0;
		const { parts } = (await webGraphOfJob(w, { task: 'T2', open: ['s:T2/S2', 'l:T2:planning', 'l:T2:after'] }, mask)).task!;
		assert.ok(seen.filter(t => t.startsWith('reason')).length <= 5, 'the calls of a closed step');
		assert.ok(seen.includes(at), 'the whole text goes through the mask, not a cut one');
		assert.doesNotMatch(JSON.stringify(parts), /sk-1/);
	});

	test('a safe view reads the same as a safe copy, and gives the same object for the same', () => {
		const { job } = run();
		const value = { ...job, model: 'sk-12345', steps: [{ k: 'step', protected: true, act: 'a', got: 'b', why: SECRET }, { k: 'step', act: SECRET }], job: { log: SECRET } };
		const view = lazyRecordTexts(value, safe);
		assert.strictEqual(JSON.stringify(view), JSON.stringify(mapRecordTexts(value, safe)));
		assert.deepStrictEqual([view.tasks[1] === view.tasks[1], view.tasks.find(t => t.id === 'T2') === view.tasks[1], Array.isArray(view.tasks), { ...view.tasks[1] }.title], [true, true, true, 'Login page of [protected]/plan.txt']);
	});

	test('an open call of a run that goes on is not read again and again from its log', async () => {
		const reads: number[] = [];
		let now = 0;
		let ended = false;
		const live = {} as IAiAgentLiveRun;
		const read = async (no: number) => { reads.push(no); return no === 9 ? undefined : no === 1 || ended ? `Result: ${no}` : `Arguments: ${no}\n${CALL_NOT_ENDED}`; };
		const ask = async (no: number) => keptCallTexts(live, read, () => now)(no);
		assert.deepStrictEqual([await ask(1), await ask(1), await ask(2), await ask(2), await ask(9), await ask(9)].map(t => t?.split('\n')[0]), ['Result: 1', 'Result: 1', 'Arguments: 2', 'Arguments: 2', undefined, undefined]);
		assert.deepStrictEqual(reads, [1, 2, 9, 9]);
		now = 16_000;
		ended = true;
		assert.deepStrictEqual([await ask(1), await ask(2), await ask(2), reads.length], ['Result: 1', 'Result: 2', 'Result: 2', 5]);
	});
});
