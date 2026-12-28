/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { webGraphOfJob } from '../../../browser/orchestration/jobForWeb.js';
import { JobGraphView } from '../../../browser/orchestration/jobGraphView.js';
import { IJobViewHost, JobView } from '../../../browser/orchestration/jobView.js';
import { NOT_REVIEWED } from '../../../common/orchestration/answerText.js';
import { endBoxNow, endBoxOf } from '../../../common/orchestration/finalCheck.js';
import { layoutJobGraph, linkLook } from '../../../common/orchestration/jobGraphLayout.js';
import { applyJobEvent, COMPARES, IJob, jobCounts, JobEvent, JobEventInput, leafTasks, newJob } from '../../../common/orchestration/jobModel.js';
import { WebPart } from '../../../common/webGraph.js';

/* UI-242 (ANYAG-1206): the final check stands in the graph, and tasks that wait for the same files have a line. */

let clock = 0;
function add(job: IJob, ...list: readonly JobEventInput[]): JobEvent[] {
	const events = list.map((e): JobEvent => ({ ...e, at: new Date(Date.UTC(2026, 11, 27) + ++clock * 1000).toISOString() } as JobEvent));
	events.forEach(e => applyJobEvent(job, e));
	return events;
}

const task = (id: string, changes: readonly string[] = [], by: 'plan' | 'acceptance' | 'repair' = 'plan', serves: readonly string[] = ['R1']): JobEventInput => ({ e: 'task', id, title: `Task ${id}`, serves, output: 'change', doneWhen: [], changes, size: 'small', by });
const need = (t: string, on: string): JobEventInput => ({ e: 'need', task: t, on, kind: 'data', state: 'open' });
const runs = (...ids: readonly string[]) => ids.map((id): JobEventInput => ({ e: 'task_state', task: id, state: 'running' }));
const done = (...ids: readonly string[]) => ids.map((id): JobEventInput => ({ e: 'task_state', task: id, state: 'completed' }));
const met = (id: string, why?: string): JobEventInput => ({ e: 'req_state', id, state: 'met', why });
const phase = (p: IJob['phase']): JobEventInput => ({ e: 'phase', phase: p });
const end = (state: 'done' | 'not_done' | 'stopped' | 'error'): JobEventInput => ({ e: 'end', state });

/** T1, T2 after it, T3. */
const PLAN: readonly JobEventInput[] = [
	{ e: 'start', id: 'J1', round: 1, request: 'request' }, { e: 'req', id: 'R1', title: 'The page has a title', doneWhen: ['The title is "Shop"'] }, { e: 'req', id: 'R2', title: 'The page is blue', doneWhen: ['The page is blue'] },
	task('T1'), task('T2'), task('T3', [], 'plan', ['R2']), need('T2', 'T1'), phase('working')
];
const planned = (...more: readonly JobEventInput[]): IJob => {
	const job = newJob('J1', '2026-12-27T00:00:00.000Z', 'request');
	add(job, ...PLAN, ...more);
	return job;
};
const ALL = done('T1', 'T2', 'T3');

const shape = (job: IJob) => {
	const l = layoutJobGraph(job, { direction: 'down', across: 3 });
	return { boxes: l.boxes.map(b => b.id), lines: l.edges.map(e => `${e.from}>${e.to}`).sort(), look: Object.fromEntries(l.edges.map(e => { const { kind, state } = linkLook(job, e); return [`${e.from}>${e.to}`, `${kind} ${state}`]; })) };
};
const now = (job: IJob, live = !job.end, n = 0) => { const c = endBoxNow(job, { kind: 'check', n }, live); return [c.state, c.label]; };

suite('UI-242: the final check in the graph', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('it is the last box as soon as there is a plan; only tasks nobody waits for lead to it; it is no task', () => {
		const job = planned();
		const { boxes, lines } = shape(job);
		assert.deepStrictEqual([boxes.slice(-2), lines], [['Run tests again', 'Final check'], ['Run tests again>Final check', 'T1>T2', 'T2>Run tests again', 'T3>Run tests again']]);
		assert.deepStrictEqual([leafTasks(job).length, jobCounts(job).tasks, endBoxOf(job, 'Final check'), endBoxOf(job, 'Final check 2'), endBoxOf(job, 'T1')], [3, 3, { kind: 'check', n: 0 }, undefined, undefined]);
		assert.strictEqual(endBoxOf(newJob('J2', '', ''), 'Final check'), undefined, 'no plan, no check');
	});

	test('its states', () => {
		assert.deepStrictEqual(now(planned()), ['waiting', 'Not started']);
		assert.deepStrictEqual(now(planned(...ALL, phase('accepting'))), ['checking', 'Checking']);
		assert.deepStrictEqual(now(planned(...ALL, phase('accepting')), false), ['stopped', 'Interrupted']);
		assert.deepStrictEqual(now(planned(...ALL, phase('accepting'), met('R1'), met('R2'), phase('writing'))), ['passed', 'Passed']);
		assert.deepStrictEqual(now(planned(...ALL, phase('accepting'), met('R1'), met('R2'), end('done'))), ['passed', 'Passed']);
		assert.deepStrictEqual(now(planned(...ALL, phase('accepting'), met('R1', NOT_REVIEWED), met('R2'), end('done'))), ['unsure', 'Not fully checked']);
		assert.deepStrictEqual(now(planned(...ALL, phase('accepting'), met('R1'), { e: 'req_state', id: 'R2', state: 'not_met' }, end('not_done'))), ['problems', '1 problem']);
		assert.deepStrictEqual(now(planned(...ALL, phase('accepting'), end('not_done'))), ['problems', '2 problems']);
	});

	test('a run that was stopped, failed, or left a task open never passed', () => {
		const good = [met('R1'), met('R2')];
		for (const state of ['stopped', 'error'] as const) {
			assert.deepStrictEqual(now(planned(...ALL, ...good, end(state))), ['not_run', 'Not run']);
			assert.deepStrictEqual(now(planned(...ALL, phase('accepting'), ...good, end(state))), ['stopped', 'Not finished']);
		}
		assert.deepStrictEqual(now(planned(...done('T1', 'T2'), { e: 'task_state', task: 'T3', state: 'failed' }, phase('accepting'), ...good, end('not_done'))), ['problems', '1 problem']);
		assert.strictEqual(shape(planned(...done('T1', 'T2'), { e: 'task_state', task: 'T3', state: 'failed' })).look['T3>Run tests again'], 'completion not_met');
	});

	test('one task with one step is not checked twice, and the graph says so; a run without a check does not look checked', () => {
		const job = newJob('J1', '2026-12-27T00:00:00.000Z', 'request');
		add(job, task('T1'), phase('working'), ...done('T1'), end('done'));
		assert.deepStrictEqual(now(job), ['not_needed', 'Not needed']);
		assert.deepStrictEqual(now(planned(...ALL, met('R1'), met('R2'), end('done'))), ['not_run', 'Not run']);
	});

	test('Continue: what the check of before found does not count for the new round', () => {
		const job = planned(...ALL, phase('accepting'), met('R1'), met('R2'), end('done'));
		add(job, { e: 'start', id: 'J1', round: 2, request: 'request' }, phase('working'));
		assert.deepStrictEqual(now(job), ['waiting', 'Not started']);
		add(job, end('not_done'));
		assert.deepStrictEqual(now(job), ['not_run', 'Not run']);
	});

	const TWO = [...ALL, phase('accepting'), phase('accepting'), task('T4', ['unknown'], 'acceptance'), task('T5', ['unknown'], 'acceptance'), phase('working')];

	test('a run whose check added tasks: they come out of it, and one more check stands behind them', () => {
		const job = planned(...TWO, ...runs('T4'));
		const { boxes, lines } = shape(job);
		assert.deepStrictEqual(boxes.slice(3), ['Run tests again', 'Final check', 'T4', 'T5', 'Run tests again 2', 'Final check 2']);
		assert.deepStrictEqual(lines.filter(l => !l.startsWith('T1')), ['Final check>T4', 'Final check>T5', 'Run tests again 2>Final check 2', 'Run tests again>Final check', 'T2>Run tests again', 'T3>Run tests again', 'T4>T5', 'T5>Run tests again 2']);
		assert.deepStrictEqual([now(job), now(job, true, 1), endBoxNow(job, { kind: 'check', n: 0 }, true).second], [['added', 'Added 2 tasks'], ['waiting', 'Not started'], 'T4, T5']);
		add(job, ...done('T4'), ...runs('T5'), ...done('T5'), phase('accepting'), task('T6', [], 'acceptance'), phase('working'), ...done('T6'), phase('accepting'), met('R1'), met('R2'), end('done'));
		assert.deepStrictEqual([shape(job).boxes.slice(-4), now(job, false, 1), now(job, false, 2)], [['Final check 2', 'T6', 'Run tests again 3', 'Final check 3'], ['added', 'Added 1 task'], ['passed', 'Passed']]);
	});

	test('no line closes a circle: a task that waits for an added one, one made to correct a result, a split added one', () => {
		const job = planned(...TWO, { e: 'split', task: 'T4', join: '' }, { ...task('T4.1') as object, parent: 'T4' } as JobEventInput, task('T6', [], 'repair'), need('T3', 'T5'));
		const { boxes, look } = shape(job);
		const at = (id: string) => boxes.indexOf(id);
		Object.keys(look).map(l => l.split('>')).forEach(([a, b]) => assert.ok(at(a) >= 0 && at(a) < at(b), `${a}>${b}`));
		assert.ok(look['T3>Run tests again 2'] && look['T6>Run tests again 2'] && look['Final check>T4.1'], Object.keys(look).join());
	});

	suite('the tests of all tasks run again', () => {
		const NOTE = (n: number): JobEventInput => ({ e: 'note', progress: true, text: `The tests of all finished tasks run once more: ${n}.` });
		const SAID = (text: string): JobEventInput => ({ e: 'note', progress: true, text });
		const COMPARE: JobEventInput = { e: 'asks', role: 'verifier', what: COMPARES };
		const step = (t: string, what: string): JobEventInput[] => [
			{ e: 'plan', task: t, v: 1, by: 'program' }, { e: 'step', id: `${t}/S1`, title: 'S', expected: [] }, { e: 'case', id: `${t}/S1/C1`, covers: '', what, how: 'command', kind: 'new', command: what, by: 'verifier' },
			{ e: 'attempt', on: `${t}/S1`, n: 1, start: 'first' }, { e: 'result', task: t, text: 'done', files: [{ path: `${t}.ts`, change: 'changed' }] }
		];
		const tries = (t: string): JobEventInput => ({ e: 'trying', on: `${t}/S1`, n: 1, id: `${t}/S1/C1` });
		const TESTED = [...step('T1', 'One works'), ...step('T2', 'Two works'), ...ALL, phase('accepting')];
		const box = (job: IJob, live = !job.end) => endBoxNow(job, { kind: 'tests', n: 0 }, live);

		test('while they run: which one of how many; the final check has not begun; then the other way round', () => {
			const job = planned(...TESTED, NOTE(2), tries('T1'), { e: 'trying', on: 'T1/S1', n: 1 }, tries('T2'));
			assert.deepStrictEqual([box(job).label, now(job), shape(job).look['Run tests again>Final check']], ['Running test 2 of 2', ['waiting', 'Not started'], 'completion open']);
			assert.deepStrictEqual([box(job, false).label, now(job, false)], ['Interrupted', ['waiting', 'Not started']]);
			add(job, SAID('None of these 2 tests failed.'), COMPARE);
			assert.deepStrictEqual([box(job).state, box(job).label, box(job).second, now(job), shape(job).look['Run tests again>Final check']], ['passed', 'All passed', '2 tests', ['checking', 'Checking'], 'completion met']);
			assert.deepStrictEqual(box(job).tests, [{ task: 'T1', lines: ['Passed: One works'] }, { task: 'T2', lines: ['Passed: Two works'] }]);
		});

		test('one failed: which one, and which task repairs it; without such a task it is red', () => {
			const said = SAID('Of these 2 tests, 1 failed. One did not run again: it passed before.');
			const job = planned(...TESTED, NOTE(2), tries('T1'), tries('T2'), said, COMPARE, { ...task('T4', [], 'acceptance') as object, broke: ['T1/S1/C1'] } as unknown as JobEventInput, phase('working'));
			const { state, label, second, tests, detail } = box(job);
			assert.deepStrictEqual([state, label, second, tests![0].lines], ['repaired', '1 of 2 failed', 'Repair: T4', ['Failed: One works']]);
			assert.match(detail, /did not run again.*T4 repairs it\.$/);
			assert.strictEqual(box(planned(...TESTED, NOTE(2), tries('T1'), said, COMPARE, phase('writing'))).state, 'problems');
			assert.strictEqual(box(planned(...TESTED, NOTE(2), SAID('None of these 2 tests failed. 1 gave no result.'), COMPARE)).state, 'unsure');
		});

		test('nothing to run is said, a run that ended before or meanwhile never passed', () => {
			assert.deepStrictEqual(box(planned(...ALL, phase('accepting'), COMPARE)).label, 'Not needed');
			assert.deepStrictEqual(box(planned(...ALL, end('stopped'))).label, 'Not run');
			const job = planned(...TESTED, NOTE(2), tries('T1'), end('stopped'));
			assert.deepStrictEqual([box(job).label, now(job)], ['Not finished', ['not_run', 'Not run']]);
			// what did not run, or was stopped, let nothing through: no green line behind it
			assert.strictEqual(shape(job).look['Run tests again>Final check'], 'completion open');
			const early = planned({ e: 'task_state', task: 'T3', state: 'cancelled' }, end('stopped'));
			assert.deepStrictEqual([shape(early).look['T3>Run tests again'], shape(early).look['Run tests again>Final check']], ['completion open', 'completion open']);
		});

		test('an old record that cannot tell the tests from the check, and a job of one task: only the final check', () => {
			assert.deepStrictEqual(shape(planned(...TESTED, met('R1'), met('R2'), end('done'))).boxes.slice(3), ['Final check']);
			const job = newJob('J1', '2026-12-27T00:00:00.000Z', 'request');
			add(job, task('T1'));
			assert.deepStrictEqual(shape(job).boxes, ['T1', 'Final check']);
		});
	});

	suite('tasks that change the same files', () => {
		test('one line from the one before, dashed; it stays when both are done', () => {
			const job = newJob('J1', '2026-12-27T00:00:00.000Z', 'request');
			add(job, task('T1', ['a.ts']), task('T2', ['a.ts']), task('T3', ['src/b.ts']), task('T4', ['a.ts']), phase('working'), ...runs('T1', 'T3'));
			const lines = ['Run tests again>Final check', 'T1>T2', 'T2>T4', 'T3>Run tests again', 'T4>Run tests again'];
			assert.deepStrictEqual([shape(job).lines, shape(job).look['T1>T2']], [lines, 'logical open']);
			add(job, ...done('T1'), ...runs('T2'));
			assert.deepStrictEqual([shape(job).lines, shape(job).look['T1>T2'], shape(job).look['T2>T4']], [lines, 'logical met', 'logical open']);
			add(job, ...done('T2'), ...runs('T4'), ...done('T4'));
			assert.deepStrictEqual(shape(job).lines, lines);
		});

		test('none when a need says it already, or when they were worked on at the same time', () => {
			const job = newJob('J1', '2026-12-27T00:00:00.000Z', 'request');
			add(job, task('T1', ['a.ts']), task('T2', ['a.ts']), need('T1', 'T2'), task('T3', ['c.ts']), task('T4', ['c.ts']), phase('working'), ...runs('T3', 'T4'), ...done('T3', 'T4'));
			assert.deepStrictEqual(shape(job).lines, ['Run tests again>Final check', 'T1>Run tests again', 'T2>T1', 'T3>Run tests again', 'T4>Run tests again']);
		});

		test('60 tasks whose files nobody knows: drawing them again takes no time', () => {
			const job = newJob('J1', '2026-12-27T00:00:00.000Z', 'request');
			add(job, ...Array.from({ length: 60 }, (_, i) => task(`T${i + 1}`, ['unknown'])));
			assert.strictEqual(shape(job).lines.length, 61);
			const at = performance.now();
			layoutJobGraph(job, { direction: 'down', across: 3 });
			assert.ok(performance.now() - at < 60, String(performance.now() - at));
		});
	});

	suite('drawn', () => {
		function newHost(): HTMLElement {
			const el = mainWindow.document.createElement('div');
			el.className = 'monaco-workbench';
			el.style.cssText = 'position: absolute; left: 0; top: 0; width: 900px;';
			mainWindow.document.body.append(el);
			store.add({ dispose: () => el.remove() });
			return el;
		}
		const FOUND = [...ALL, phase('accepting'), met('R1'), { e: 'req_state', id: 'R2', state: 'not_met', missing: 'The page is green in T3.' } satisfies JobEventInput, end('not_done')];

		test('its box: a name, a state in words and colour, no number of a task; the filter and the keys know it', () => {
			const host = newHost();
			const picked: (string | undefined)[] = [];
			const view = store.add(new JobGraphView(host, { compact: true, onSelect: id => picked.push(id) }));
			view.draw(planned(...FOUND), { running: false });
			const box = host.querySelector<HTMLElement>('[data-check="Final check"]')!;
			assert.deepStrictEqual([box.className, box.children[0].textContent, box.children[1].textContent, box.dataset.task], ['job-node job-node-check job-tone-bad', 'Final check', '1 problem', undefined]);
			assert.match(box.getAttribute('aria-label')!, /^Final check\. 1 problem\. .*After Run tests again$/);
			box.click();
			assert.deepStrictEqual(picked, ['Final check']);
			view.draw(planned(...FOUND), { filter: 'completed' });
			assert.ok(host.querySelector('[data-check="Final check"]')!.classList.contains('job-dim'));
		});

		/** `id`: what was picked is remembered by job. */
		const viewOf = (id: string, more: Partial<IJobViewHost> = {}) => {
			const host = newHost();
			const view = store.add(new JobView(host, { place: 'tab', callText: () => undefined, copy: () => { }, ...more }));
			const job = newJob(id, '2026-12-27T00:00:00.000Z', 'request');
			const events = add(job, ...PLAN, ...FOUND);
			view.draw({ job, events, version: events.length, running: false });
			host.querySelector<HTMLElement>('[data-mode="graph"]')!.click();
			host.querySelector<HTMLElement>('[data-check="Final check"]')!.click();
			return host;
		};

		test('a click shows the report: which requirement, what was asked for, what is there; no button as long as nothing fixes it', () => {
			const host = viewOf('J11');
			const report = host.querySelector('.job-graph-area .job-detail')!;
			for (const said of ['Final check', '1 problem', 'R2 The page is blue', 'Asked for', 'Found', 'The page is green in']) {
				assert.ok(report.textContent!.includes(said), `${said}: ${report.textContent}`);
			}
			assert.ok(!report.textContent!.includes('The page has a title') && !report.querySelector('.acc-btn'));
			host.querySelector<HTMLElement>('[data-mode="tree"]')!.click();
		});

		test('the button for the user to decide gives the requirements', () => {
			const asked: (readonly string[])[] = [];
			const host = viewOf('J12', { fixProblems: r => asked.push(r) });
			host.querySelector<HTMLElement>('.job-graph-area .job-detail .acc-btn')!.click();
			assert.deepStrictEqual(asked, [['R2']]);
			host.querySelector<HTMLElement>('[data-mode="tree"]')!.click();
		});

		test('the phone gets the same box and the same report, nothing protected in it; two hidden paths are not one file', async () => {
			const job = newJob('J1', '2026-12-27T00:00:00.000Z', 'request');
			const events = add(job, ...PLAN, task('T4', ['/p/Vault/a.ts']), task('T5', ['/p/Vault/b.ts']), ...done('T4', 'T5'), ...ALL, phase('accepting'), met('R1'), { e: 'req_state', id: 'R2', state: 'not_met', missing: 'It is green in /p/Vault/a.ts' }, end('not_done'));
			const w = { job, events, running: false, protectedCalls: new Set<number>(), callText: async () => undefined };
			const safe = (t: string) => t.replace(/\/p\/Vault\/\w\.ts/g, '[protected]');
			const g = await webGraphOfJob(w, { width: 360 }, safe);
			const box = g.graph!.boxes.at(-1)!;
			assert.deepStrictEqual([box.id, box.title, box.check, box.lines, box.tone, g.graph!.boxes[0].check], ['Final check', '', true, ['1 problem'], 'bad', undefined]);
			assert.strictEqual(g.graph!.lines.filter(l => l.kind === 'logical').length, 0);
			const report = await webGraphOfJob(w, { task: 'Final check' }, safe);
			const words = (p: WebPart): string => typeof p === 'string' ? p : (p.n ?? []).map(words).join(' ');
			const text = report.task!.parts.map(words).join(' ');
			assert.ok(text.includes('It is green in [protected]') && text.includes('The page is blue') && !/Vault/.test(JSON.stringify([g, report])), text);
			assert.ok((await webGraphOfJob(w, { task: 'Final check 2' }, safe)).none);
		});
	});
});
