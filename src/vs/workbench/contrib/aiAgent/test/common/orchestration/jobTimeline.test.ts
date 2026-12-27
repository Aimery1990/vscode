/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { deliveryText, runShortfall, thingsToLookAt } from '../../../common/deliveryState.js';
import { finalEvalLines, IIntentEntry, IIntentStepEntry, IIntentTimeline, notDoneItems, overallProgress, planOfCappedRun, readIntentTimeline, stepChain, timelineText } from '../../../common/intentPlan.js';
import { applyJobEvent, IJob, JobEventInput, JobPhase, newJob, TaskState } from '../../../common/orchestration/jobModel.js';
import { timelineOfJob } from '../../../common/orchestration/jobTimeline.js';
import { webStepsOf } from '../../../common/webSteps.js';
import { bigJob, edit, PlayedJob, read, run, secondRound, smallJob } from './jobSamples.js';

suite('Agent engine: a job as the timeline of the older readers', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const big = () => store.add(bigJob());

	const steps = (t: IIntentTimeline) => t.entries.filter((e): e is IIntentStepEntry => e.k === 'step');
	const rowsOf = (t: IIntentTimeline, from = 0) => webStepsOf(t, () => undefined, !t.ended, { from }, x => x).rows ?? [];
	/** "1 met forward continue", "aside: why" */
	const entry = (e: IIntentEntry) => e.k === 'step' ? [e.no, e.state === 'ok' ? '' : e.state, e.verdict, e.progress?.level, e.decision?.kind].filter(x => x).join(' ')
		: e.k === 'done' ? 'done' : `${e.split ? `split ${e.split}` : e.aside ? 'aside' : e.capped ? 'given up' : e.note ?? (e.back ? `back ${e.back}` : 'new way')}: ${[e.approach, e.why].filter(x => x).join(' / ')}`;
	const entriesOf = (t: IIntentTimeline, item: number) => t.entries.filter(e => e.item === item).map(entry);

	/** What the readers take for granted; the text of each thing that is not so. */
	function problems(t: IIntentTimeline): string[] {
		const items = t.items.map(i => i.n);
		const nos = steps(t).map(e => e.no!);
		const texts = [timelineText(t), ...finalEvalLines(t).map(l => l.text), ...steps(t).flatMap(e => stepChain(t, e).map(l => `${l.label}: ${l.text}`)), deliveryText(t) ?? '', JSON.stringify(t)].join('\n');
		return [
			readIntentTimeline(JSON.parse(JSON.stringify(t))) ? '' : 'not read',
			items.some((n, i) => n !== i + 1) ? `items ${items}` : '',
			[...t.order].sort((a, b) => a - b).join() === items.join() ? '' : `order ${t.order}`,
			nos.some((n, i) => i > 0 && n <= nos[i - 1]) ? `steps ${nos}` : '',
			t.entries.some(e => !items.includes(e.item) || (e.k === 'replan' && e.split?.some(n => !items.includes(n)))) ? 'an entry of no item' : '',
			steps(t).some(e => e.same ? !steps(t).find(x => x.no === e.group)?.why : !e.why || !e.expect) ? 'a step without a reason or an expectation' : '',
			(t.final !== undefined) !== !!t.ended ? 'final' : '',
			t.ended && t.items.some(i => i.state === 'active' || i.state === 'aside') ? 'it ended and works' : '',
			...(texts.match(/undefined|NaN|\bT\d+(?:\.\d+)*\b|\/S\d|\b[CR]\d+\b/g) ?? []).map(x => `the text has ${x}`)
		].filter(x => x);
	}

	test('at every moment of small and large jobs the readers get what they need; the steps the web has already keep their places', () => {
		const first = big();
		const wrong: string[] = [];
		for (const j of [store.add(smallJob()), first, store.add(secondRound(first))]) {
			const job = newJob('job-1', '', '');
			let seen: (number | undefined)[] = [];
			for (const ev of j.events) {
				applyJobEvent(job, ev);
				const t = timelineOfJob(job);
				const now = rowsOf(t).map(r => r.no);
				wrong.push(...problems(t).map(p => `${ev.at} ${ev.e}: ${p}`), ...(seen.some((no, i) => now[i] !== no) ? [`${ev.at}: rows ${seen} became ${now}`] : []));
				seen = now;
			}
		}
		assert.deepStrictEqual(wrong, []);
	});

	test('a large job with an open question', () => {
		const t = timelineOfJob(big().job);
		assert.deepStrictEqual(t.items.map(i => [i.title, i.state]), [
			['Read the weather from the service', 'unchecked'], ['Show the weather on the page', 'open'], ['Write the day into the file', 'done'], ['Drop the days before the last 7', 'done'], ['Keep the last 7 days', 'done'],
			['Write the guide', 'open'], ['Find out whether the service needs a key', 'answered'], ['Say in the guide where the key goes', 'done']
		]);
		assert.deepStrictEqual([1, 2, 3, 6, 7, 8].map(n => entriesOf(t, n)), [
			['1 not none', '3 not none fix', '4 met forward', '5 met forward', '6 met forward continue', '7 not none fix', 'wentBack: the files are as they were before this attempt',
				'new way: The word comes from the field "main" of the answer / There is no list of the codes', '8 partly forward continue', 'done'],
			['9 not none', 'aside: Only the user knows which of the two addresses the page is for'],
			['split 3,4: ', '2 met forward continue', 'done'], [], ['12 met forward continue', 'done'], []
		]);
		const [weather, page, day, , , , , key] = t.items;
		assert.deepStrictEqual([weather.made, weather.unchecked, page.evidence, day.first, day.evidence, key.noChange, key.evidence], [
			{ changes: ['weather.js'], checks: ['node test/weather.mjs', 'npm test', 'node test/degrees.mjs 27', 'node test/sky.mjs'], found: [] }, 'The word is easy to understand (Nobody can say here how people read it)', undefined,
			{ title: 'Keep the last 7 days', doneWhen: 'data/days.json has at most 7 days' }, 'saveDay() in src/save.js writes the day.', 'the service needs no key', 'Not needed: the service needs no key'
		]);
		assert.deepStrictEqual([overallProgress(t).text, runShortfall(t), notDoneItems(t), planOfCappedRun(t)], ['5 of 8 items done', 'Done conditionally', [], undefined]);
		// UI-243: the points it speaks of, one line each, with the name of the task
		assert.ok(thingsToLookAt(t).includes(`${weather.title}: The word is easy to understand (Nobody can say here how people read it)`), thingsToLookAt(t).join('\n'));
		weather.uncheckedPoints = ['one', 'two'];
		assert.deepStrictEqual(thingsToLookAt(t).slice(0, 2), [`${weather.title}: one`, `${weather.title}: two`]);
		assert.deepStrictEqual(thingsToLookAt({ ...t, ended: undefined }), []);
	});

	test('the chain of a step: the reason and the check of its attempt, what is not known is left out', () => {
		const t = timelineOfJob(big().job);
		const chain = (no: number) => stepChain(t, steps(t).find(e => e.no === no)!).map(l => `${l.label}: ${l.text}`);
		assert.deepStrictEqual([chain(3), chain(5)], [[
			'Reason: Ask the service', 'Expected: the service answers with the weather of the office', 'Action: Edit file src/weather.js', 'Result: The address of the service is wrong', 'Check: not met',
			'Progress: Changed: weather.js (the AI said: no progress)', 'Decision: Fix: Try again: Take the address from config/service.json'
		], [
			'Reason: The address is there (same as above)', 'Expected: the service answers with the weather of the office (same as above)', 'Action: Edit file src/weather.js', 'Result: Changed weather.js (auto)', 'Check: met', 'Progress: Changed: weather.js'
		]]);
	});

	test('the second round: the question is answered, everything is done', () => {
		const t = timelineOfJob(store.add(secondRound(big())).job);
		assert.deepStrictEqual([overallProgress(t).text, runShortfall(t), entriesOf(t, 2).slice(-3), entriesOf(t, 6)], ['7 of 8 items done', 'Done conditionally', ['aside: Only the user knows which of the two addresses the page is for', '13 met forward continue', 'done'], ['14 met forward continue', 'done']]);
	});

	// ----- one task in every state -----

	/** One task with one step of one test; `o` plays the rest. */
	function one(o: (j: PlayedJob) => void, output: 'change' | 'answer' = 'change'): IJob {
		const j = store.add(new PlayedJob('Do it'));
		j.add({ e: 'req', id: 'R1', title: 'It works', doneWhen: [] }, { e: 'task', id: 'T1', title: 'Do it', why: 'So', serves: ['R1'], output, doneWhen: ['it is there'], size: 'small', by: 'plan' }, { e: 'plan', task: 'T1', v: 1, by: 'program' },
			{ e: 'step', id: 'T1/S1', title: 'Do it', why: 'So', expected: ['it is there'] }, { e: 'case', id: 'T1/S1/C1', covers: 'it is there', what: 'It is there', how: 'command', kind: 'new', command: 'npm test', by: 'verifier' });
		o(j);
		return j.job;
	}
	const state = (task: TaskState, why?: string): JobEventInput => ({ e: 'task_state', task: 'T1', state: task, why });

	test('the state of a task, while the job runs and when it is over', () => {
		const states = (['draft', 'ready', 'queued', 'analyzing', 'running', 'blocked', 'completed', 'failed', 'cancelled'] as const satisfies readonly TaskState[]).map(s => [false, true].flatMap(end => [false, true].map(begun =>
			timelineOfJob(one(j => j.add(...(begun ? [state('running')] : []), state(s), ...(end ? [{ e: 'end' as const, state: 'stopped' as const }] : [])))).items[0].state)));
		const notBegun = ['open', 'aside', 'open', 'open'];
		assert.deepStrictEqual(states, [notBegun, notBegun, notBegun, ['active', 'active', 'open', 'open'], ['active', 'active', 'open', 'open'], notBegun,
			['done', 'done', 'done', 'done'], ['failed', 'failed', 'failed', 'failed'], ['open', 'open', 'open', 'open']]);
		assert.strictEqual(timelineOfJob(one(j => j.add(state('completed')), 'answer')).items[0].state, 'answered');
		assert.strictEqual(timelineOfJob(one(j => j.add({ e: 'blocker', task: 'T1', kind: 'aside', what: 'no server' }, state('blocked')))).items[0].state, 'aside');
	});

	test('a job without tasks, in every phase, and one that ended before it began', () => {
		const empty = { v: 1, items: [], order: [], entries: [] };
		const job = newJob('j', '', 'Do it');
		assert.deepStrictEqual((['planning', 'working', 'accepting', 'writing'] as const satisfies readonly JobPhase[]).map(phase => timelineOfJob({ ...job, phase })), Array.from({ length: 4 }, () => empty));
		const over = timelineOfJob({ ...job, end: { state: 'error', at: '', why: 'No model' }, requirements: [{ id: 'R1', title: 'It works', doneWhen: [], state: 'not_met' }] });
		assert.deepStrictEqual([over.items, over.ended, over.final?.items, runShortfall(over)], [[], true, [], undefined]);
	});

	test('a step is open until it is judged, also when another task goes on; then the check is what the tests say', () => {
		const judged = (got: 'pass' | 'fail' | 'unclear' | 'not_run' | undefined, ...judge: ['rule' | 'judge', 'progress' | 'partial' | 'none' | 'regression', 'continue' | 'retry' | 'abort', string]) => {
			const t = timelineOfJob(one(j => j.attempt('T1/S1', 1, { calls: [edit('a.ts')], ...(got ? { got: { 1: got } } : {}), judge })));
			return entriesOf(t, 1);
		};
		assert.deepStrictEqual([
			judged('pass', 'rule', 'progress', 'continue', 'a'), judged('fail', 'judge', 'none', 'retry', 'a'), judged('fail', 'judge', 'regression', 'abort', 'a'), judged('not_run', 'rule', 'progress', 'continue', 'a'),
			judged(undefined, 'judge', 'partial', 'continue', 'a'), judged(undefined, 'rule', 'progress', 'continue', 'a')
		], [['1 met forward continue'], ['1 not none fix'], ['1 not back', 'given up: a'], ['1 forward continue'], ['1 partly little continue'], ['1 forward continue']], 'a test that did not run is never "met"');

		const t = timelineOfJob(one(j => {
			j.add({ e: 'task', id: 'T2', title: 'Beside', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' }, { e: 'plan', task: 'T2', v: 1, by: 'program' }, { e: 'step', id: 'T2/S1', title: 'Beside', expected: ['x'] });
			j.attempt('T1/S1', 1, { calls: [read('a.ts')] });
			j.attempt('T2/S1', 1, { calls: [read('b.ts'), read('c.ts')] });
		}));
		assert.deepStrictEqual(steps(t).map(e => stepChain(t, e).find(l => l.part === 'check')?.text), ['not checked yet', 'not checked yet', 'not checked yet']);
	});

	test('the reason of a new try is what the decision before asked for; a task that was given up is so once', () => {
		const t = timelineOfJob(one(j => {
			j.attempt('T1/S1', 1, { calls: [edit('a.ts')], got: { 1: 'fail' }, judge: ['judge', 'none', 'retry', 'C1 fails', { next: 'Make C1 pass' }] });
			j.attempt('T1/S1', 2, { calls: [edit('a.ts'), edit('b.ts', 'It is there now')], got: { 1: 'fail' }, judge: ['judge', 'none', 'abort', 'No way'] });
			j.add(state('failed', 'No way'));
		}));
		assert.deepStrictEqual([steps(t).map(e => [e.why, e.same]), entriesOf(t, 1)], [
			[['So', undefined], ['Make "It is there" pass', undefined], ['It is there now', undefined]], ['1 not none fix', '2 not none', '3 not none', 'given up: No way']
		]);
		const back = timelineOfJob(one(j => {
			j.attempt('T1/S1', 1, { calls: [edit('a.ts')], judge: ['judge', 'blocked', 'block', 'No key yet'] });
			j.add({ e: 'plan', task: 'T1', v: 2, by: 'planner', why: 'There is a key now', differs: 'Use it' });
		}));
		assert.deepStrictEqual(entriesOf(back, 1), ['1 not none', 'aside: No key yet', 'back return: Use it / There is a key now']);
	});

	test('a call that never ended, one that failed, one that was not run, and an attempt that was interrupted', () => {
		const t = timelineOfJob(one(j => {
			j.attempt('T1/S1', 1, { calls: [run('npm test', 'failed'), { ...edit('a.ts'), state: 'blocked', outcome: {} }] });
			j.begin('T1/S1', 1, edit('b.ts'));
			j.add({ e: 'end', state: 'stopped' });
		}));
		assert.deepStrictEqual(steps(t).map(e => [e.state, e.got, e.progress]), [
			['failed', 'Failed: run command npm test', { level: 'unknown', why: 'it was interrupted', auto: true }], ['blocked', 'Not run: edit file a.ts', { level: 'unknown', why: 'it was interrupted', auto: true }],
			['failed', 'Interrupted: edit file b.ts', { level: 'unknown', why: 'it was interrupted', auto: true }]
		]);
	});

	test('what the final check missed is one more item, unless a task for it is open anyway', () => {
		const ended = (task: TaskState) => {
			const t = timelineOfJob(one(j => j.add({ e: 'req', id: 'R2', title: 'It is fast', doneWhen: [] }, state('running'), state(task, 'No server'), { e: 'req_state', id: 'R1', state: 'partly', missing: 'the page' },
				{ e: 'req_state', id: 'R2', state: 'not_met' }, { e: 'end', state: 'not_done' })));
			assert.deepStrictEqual(problems(t), []);
			return [t.items.map(i => `${i.title} [${i.state}]`), runShortfall(t), t.final?.done];
		};
		assert.deepStrictEqual([ended('completed'), ended('failed')], [
			[['Do it [done]', 'Also asked for: the page; It is fast [open]'], 'Finished, not all done', false], [['Do it [failed]', 'Also asked for: It is fast [open]'], 'Finished, not all done', false]
		]);
	});

	test('names instead of ids, a file once, and short texts: this is saved with every run', () => {
		const long = 'x'.repeat(5000);
		const j = store.add(new PlayedJob(long));
		j.add({ e: 'req', id: 'R1', title: 'It works', doneWhen: [] }, { e: 'req', id: 'R2', title: 'It is fast', doneWhen: [] });
		const task = (id: string): JobEventInput => ({ e: 'task', id, title: `Task ${id === 'T1' ? 'A' : 'B'}`, why: 'T1 (Task A) needs it for R1', serves: [], output: 'change', doneWhen: Array.from({ length: 50 }, () => long), size: 'small', by: 'plan' });
		j.add(task('T1'), task('T2'), { e: 'plan', task: 'T1', v: 1, by: 'program' }, { e: 'step', id: 'T1/S1', title: 'Do it', why: 'So', expected: [long, long] },
			{ e: 'case', id: 'T1/S1/C1', covers: '', what: 'It is there', how: 'command', kind: 'new', command: long, by: 'verifier' });
		j.attempt('T1/S1', 1, { calls: [{ ...edit('a.ts', `C1 and R1 need it ${long}`), outcome: { made: ['/p/a.ts', 'a.ts'] } }], report: long, got: { 1: 'fail' }, judge: ['judge', 'none', 'replan', 'C1 fails', { next: 'Make C1 pass, T2 waits' }] });
		j.add({ e: 'plan', task: 'T1', v: 2, by: 'program', why: 'C1 fails', differs: long }, { e: 'step', id: 'T1/S2', title: 'Do it', expected: ['x'] });
		j.attempt('T1/S2', 1, { calls: [edit('a.ts')] });
		j.add({ e: 'task_state', task: 'T1', state: 'failed', why: 'C1 fails' }, { e: 'task_state', task: 'T2', state: 'failed', why: 'Needs T1 (Task A), which was not finished' }, { e: 'req_state', id: 'R2', state: 'not_met', missing: 'T2 for R2' }, { e: 'end', state: 'not_done' });
		const t = timelineOfJob(j.job);
		assert.deepStrictEqual(problems(t), []);
		assert.deepStrictEqual([steps(t)[0].why?.slice(0, 40), t.items[2].title, steps(t)[0].verdictWhy, steps(t)[0].decision, steps(t)[0].madeWhat, steps(t)[1].why, t.items[0].made?.changes, t.items.map(i => i.evidence), t.items[1].whyHere], [
			'"It is there" and "It works" need it xxx', 'Also asked for: "Task B" for "It is fast"', '"It is there" fails', { kind: 'change', approach: 'Make "It is there" pass, "Task B" waits' }, 'a.ts', 'Do it', ['a.ts'], ['"It is there" fails', 'Needs "Task A", which was not finished', undefined], '"Task A" needs it for "It works"'
		]);
		assert.ok(JSON.stringify(t).length < 8000, String(JSON.stringify(t).length));
	});
});
