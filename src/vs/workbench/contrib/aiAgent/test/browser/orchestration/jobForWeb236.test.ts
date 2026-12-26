/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { webGraphOfJob } from '../../../browser/orchestration/jobForWeb.js';
import { GRAPH_BOX } from '../../../common/orchestration/jobGraphLayout.js';
import { IWebJob } from '../../../common/orchestration/jobWebSteps.js';
import { applyJobEvent, JobEvent, JobEventInput, newJob } from '../../../common/orchestration/jobModel.js';
import { repliesOf } from '../../../common/orchestration/repliesNow.js';
import { PROTECTED_NOT_RECORDED } from '../../../common/protectedRecord.js';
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

	test('the tasks have the places, words, icons and lines of the graph on the computer, and it says how far the work is', async () => {
		const g = await webGraphOfJob(run(), { width: 360 }, safe);
		const { boxes, lines, direction, width } = g.graph!;
		assert.deepStrictEqual(boxes.map(b => [b.id, b.title, b.icon, b.tone, b.spin, b.lines[0]]), [
			['T1', 'Table of the users', 'pass-filled', 'ok', undefined, 'Done'],
			['T2', 'Login page of [protected]/plan.txt', 'loading', 'run', true, 'Running, step 1 of 2'],
			['T3', 'Reset e-mail', 'clock', 'muted', undefined, boxes[2].lines[0]]
		]);
		assert.match(boxes[2].lines.join(' '), /T2/, 'what it waits for');
		assert.deepStrictEqual([direction, boxes.every(b => b.w === GRAPH_BOX.width && b.x + b.w <= width), boxes[0].y < boxes[1].y && boxes[1].y < boxes[2].y], ['down', true, true]);
		assert.deepStrictEqual(lines.map(l => [l.kind, l.state]).sort(), [['data', 'met'], ['logical', 'open']]);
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
});
