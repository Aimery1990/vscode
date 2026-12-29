/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { timeout } from '../../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { JobView } from '../../../browser/orchestration/jobView.js';
import { CaseResult, JobEventInput, ONE_AI } from '../../../common/orchestration/jobModel.js';
import { countPoints, lastPoint, oneStep, pointsAtEnd, pointsOfJob } from '../../../common/orchestration/jobStages.js';
import { reasonBeside, wholeTexts } from '../../../common/orchestration/wholeTexts.js';
import { JobScript } from './jobView.test.js';
import { levelFaults, openAll } from './levels255.js';

const ON = 'T1/S1';
const LONG = 'The second reading in the same window begins by itself as soon as the first one is over, and the page shows the place it is at, also when the window is small and the list of the readings is closed';
const CUT = `${LONG.slice(0, 90)}...`;

suite('UI-254, UI-255: how a run came out, on every level, with whole texts', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let jobs = 0;

	/** Three requirements with two checks each; `rounds`: what each check gave, round by round ('' : not tried in it). */
	function run(end: 'done' | 'not_done' | 'stopped', ...rounds: readonly (readonly (CaseResult | '')[])[]): JobScript {
		const s = new JobScript(`levels ${++jobs}`, 'Read aloud', undefined, ONE_AI).add(1,
			{ e: 'task', id: 'T1', title: 'Read aloud', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' }, { e: 'plan', task: 'T1', v: 1, by: 'program' }, { e: 'step', id: ON, title: 'Read aloud', expected: [] },
			{ e: 'phase', phase: 'working' }, { e: 'task_state', task: 'T1', state: 'running' }, { e: 'step_state', id: ON, state: 'running' },
			{ e: 'stage', id: 'S1', title: 'Reading', needs: [] }, { e: 'stage', id: 'S2', title: 'Pause', needs: ['S1'] },
			...[1, 2, 3].map((n): JobEventInput => ({ e: 'req', id: `R${n}`, title: `Point ${n}`, quote: `Point ${n}`, doneWhen: [], stage: n < 3 ? 'S1' : 'S2' })),
			...[1, 2, 3, 4, 5, 6].map((n): JobEventInput => ({ e: 'case', id: `${ON}/C${n}`, covers: `Point ${Math.ceil(n / 2)}`, what: n === 1 ? CUT : `check ${n}`, how: 'look', kind: 'new', by: 'verifier' })));
		rounds.forEach((got, i) => s.add(1, { e: 'attempt', on: ON, n: i + 1, start: i ? 'retry' : 'first' },
			{ e: 'action', on: ON, n: i + 1, no: i * 2 + 1, tool: 'read_file', target: 'a.txt', said: 'I look at it.', state: 'ok', ms: 1 }, { e: 'action', on: ON, n: i + 1, no: i * 2 + 2, tool: 'run_command', target: 'npm test', state: 'failed', ms: 1 },
			{ e: 'report', on: ON, n: i + 1, by: 'text', text: 'done' }, { e: 'checking', on: ON, n: i + 1 },
			...got.flatMap((g, k): JobEventInput[] => g ? [{ e: 'got', on: ON, n: i + 1, id: `${ON}/C${k + 1}`, got: g, why: k ? `seen ${k + 1}` : `${LONG}. It stays at 0:00`, evidence: `line ${k + 1}` }] : []),
			{ e: 'judge', on: ON, n: i + 1, by: 'rule', progress: 'progress', decision: 'continue', why: 'x' }));
		return s.add(1, { e: 'step_state', id: ON, state: 'unproven' }, { e: 'task_state', task: 'T1', state: 'completed' }, { e: 'end', state: end, ...(end === 'done' ? {} : { why: 'Not all of it is done' }) });
	}

	function show(s: JobScript) {
		const el = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(el);
		store.add({ dispose: () => el.remove() });
		const copied: string[] = [];
		const view = store.add(new JobView(el, { place: 'card', copy: t => copied.push(t), callText: () => undefined }));
		view.draw(s.source(false));
		return { el, view, copied, texts: (q: string) => [...el.querySelectorAll(q)].map(x => x.textContent), click: (q: string) => el.querySelector<HTMLElement>(q)!.click() };
	}

	test('every level is as bad as the worst inside, and only what stands at the end counts', () => {
		const seen = [
			run('not_done', ['fail', 'pass', 'not_run', 'pass', 'pass', 'pass']),
			// (put right in the second round, which tried only what had failed)
			run('done', ['fail', 'pass', 'pass', 'pass', 'pass', 'pass'], ['pass', '', '', '', '', '']),
			run('done', ['pass', 'pass', 'unclear', 'not_run', 'pass', 'pass']),
			run('not_done', ['pass', 'pass', 'pass', 'pass', 'pass', 'pass'], ['pass', 'pass', 'pass', 'pass', 'fail', 'not_run']),
			run('stopped', ['pass', 'fail', 'pass', '', 'pass', 'pass'])
		].map(s => {
			const { el, texts } = show(s);
			const head = [...el.querySelector('.job-head .job-icon')!.classList].find(c => c.startsWith('job-tone'));
			const verdict = texts('.job-verdict')[0];
			openAll(el);
			return [head, verdict, ...texts('.job-stage > summary .job-aside'), levelFaults(el)];
		});
		assert.deepStrictEqual(seen, [
			['job-tone-bad', 'Checks:Show 1 failedShow 1 not checked4 passed', '1 failed1 not checked2 passed', '2 passed', []],
			['job-tone-ok', undefined, '4 passed', '2 passed', []],
			['job-tone-ok', 'Checks:Show 2 not checked4 passed', '2 not checked2 passed', '2 passed', []],
			['job-tone-bad', 'Checks:Show 1 failedShow 1 not checked4 passed', '4 passed', '1 failed1 not checked', []],
			['job-tone-bad', 'Checks:Show 1 failedShow 1 not checked4 passed', '1 failed1 not checked2 passed', '2 passed', []]
		]);
	});

	test('one click goes to what failed, the next one to the next, also from the line about the round before', () => {
		const { el, texts, click } = show(run('not_done', ['fail', 'fail', 'fail', 'pass', 'pass', 'pass'], ['pass', 'fail', 'fail', 'pass', 'unclear', 'pass']));
		const at = () => el.querySelector<HTMLElement>('.job-target')?.dataset.case;
		const link = '.job-verdict .job-tone-bad .acc-link';
		const went = [1, 2, 3].map(() => { click(link); return [at(), texts('.job-verdict .job-tone-bad')[0]]; });
		assert.deepStrictEqual(went, [[`${ON}/C2`, 'Show 2 failed (1 of 2)'], [`${ON}/C3`, 'Show 2 failed (2 of 2)'], [`${ON}/C2`, 'Show 2 failed (1 of 2)']]);
		openAll(el);
		assert.deepStrictEqual(texts('.job-change'), ['1 newly passed, 2 still fail, 1 could not be judged now']);
		click('.job-change .job-tone-warn .acc-link');
		assert.strictEqual(at(), `${ON}/C5`);
		// in every list what failed stands first, then what was not checked
		const order = [...el.querySelectorAll('.job-checks > .job-body, .job-cases')].map(x => [...x.children].filter(c => c.matches('.job-case')).map(c => (c as HTMLElement).dataset.got === 'fail' ? 0 : (c as HTMLElement).dataset.got === 'pass' ? 2 : 1));
		assert.ok(order.length > 3 && order.every(o => o.every((x, i) => !i || o[i - 1] <= x)), JSON.stringify(order));
	});

	test('UI-254: what was cut is whole when it is opened, and one button copies all of it', async () => {
		const s = run('not_done', ['fail', 'pass', 'pass', 'pass', 'pass', 'pass']);
		const { el, copied, click } = show(s);
		click('.job-verdict .acc-link');
		const row = '.job-cases > .job-case > ';
		if (!el.querySelector(`${row}summary .job-copy`)) {
			click(`${row}summary`);
		}
		const text = el.querySelector('.job-cases > .job-case')!.textContent!;
		assert.deepStrictEqual([text.includes(LONG), text.includes('...'), el.querySelectorAll('.job-cases > .job-case .job-copy').length], [true, false, 1]);
		click(`${row}summary .job-copy`);
		await timeout(0);
		assert.deepStrictEqual(copied.map(t => [t.includes(LONG), t.includes('It stays at 0:00'), t.includes('line 1'), t.includes('...')]), [[true, true, true, false]]);
	});

	test('a whole text is found only for its own beginning; a reason does not repeat the name', () => {
		const s = run('not_done', ['fail']);
		const whole = wholeTexts(s.job);
		assert.deepStrictEqual([whole('nothing to do here'), whole('another text...'), whole(`"${CUT}" did not pass`)], ['nothing to do here', 'another text...', `"${LONG}. It stays at 0:00" did not pass`]);
		assert.deepStrictEqual([reasonBeside(LONG, `${LONG}.`), reasonBeside('It plays', 'It stays at 0:00')], ['', 'It stays at 0:00']);
	});

	test('the numbers are the same wherever they are counted', () => {
		const { job } = run('not_done', ['fail', 'pass', 'not_run', 'pass', 'pass', 'pass'], ['pass', '', 'fail']);
		assert.deepStrictEqual([pointsOfJob(job), countPoints(pointsAtEnd(job).map(p => p.state)), lastPoint(oneStep(job)!, `${ON}/C1`)], [{ failed: 1, not_checked: 0, passed: 5 }, { failed: 1, not_checked: 0, passed: 5 }, 'passed']);
	});
});
