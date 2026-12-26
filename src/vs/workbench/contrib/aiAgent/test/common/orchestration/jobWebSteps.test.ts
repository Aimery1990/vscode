/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { JobCalls } from '../../../common/orchestration/jobCalls.js';
import { IWebJob, shortTitle, webStepsOfJob } from '../../../common/orchestration/jobWebSteps.js';
import { timelineOfJob } from '../../../common/orchestration/jobTimeline.js';
import { PROTECTED_NOT_RECORDED } from '../../../common/protectedRecord.js';
import { webStepsOf } from '../../../common/webSteps.js';
import { bigJob, PlayedJob, read, secondRound, smallJob } from './jobSamples.js';

suite('UI-223: all steps of a job for the phone', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const of = (j: PlayedJob, more: Partial<IWebJob> = {}): IWebJob => ({ job: j.job, events: j.events, running: !j.job.end, protectedCalls: new Set(), callText: async no => `text of ${no}`, ...more });
	const same = (t: string) => t;

	test('the same calls and the same number as on the computer, in all rounds; each says where it belongs', async () => {
		const first = store.add(bigJob());
		for (const j of [first, store.add(secondRound(first)), store.add(smallJob())]) {
			const calls = new JobCalls();
			j.events.forEach(e => calls.add(e));
			const got = await webStepsOfJob(of(j), {}, same);
			assert.deepStrictEqual([got.total, got.rows?.map(r => r.no)], [calls.count, calls.all().map(c => c.call.no)]);
			assert.ok(got.rows!.every(r => r.text && r.place), JSON.stringify(got.rows));
		}
	});

	test('UI-229: only the attempt that was taken although something could not be judged is done conditionally', async () => {
		const got = await webStepsOfJob(of(store.add(bigJob())), {}, same);
		assert.deepStrictEqual(got.results!.filter(r => r.conditional).map(r => [r.id.split('/a')[0], r.state]), [['T1/S3', 'done']]);
	});

	test('a call outside of the steps: while planning, and after the last step', async () => {
		const j = store.add(new PlayedJob('Read the files'));
		j.add({ e: 'task', id: 'T1', title: 'Read', why: 'asked', serves: [], output: 'answer', doneWhen: [], size: 'small', by: 'plan' }, { e: 'task_state', task: 'T1', state: 'analyzing' });
		j.begin('T1', 0, read('a.ts'))();
		j.add({ e: 'plan', task: 'T1', v: 1, by: 'planner' }, { e: 'step', id: 'T1/S1', title: 'Read b', why: 'it is needed', expected: [] });
		j.attempt('T1/S1', 1, { calls: [read('b.ts')], report: 'read' });
		j.add({ e: 'step_state', id: 'T1/S1', state: 'accepted' });
		j.begin('T1', 0, read('c.ts'))();
		assert.deepStrictEqual((await webStepsOfJob(of(j), {}, same)).rows!.map(r => [r.no, r.place]), [[1, 'Planning'], [2, 'the step'], [3, 'After the last step']]);
	});

	test('what touched a protected place: neither its target nor its text; a call nobody has looked at yet: only its tool', async () => {
		const j = store.add(new PlayedJob('Read the files'));
		j.begin('T1', 0, read('/secret/taxes.txt'))();
		j.begin('T1', 0, read('/secret/open.txt'));
		const w = of(j, { running: true, protectedCalls: new Set([1]), hideOpen: true, callText: async () => '/secret/ 184220' });
		const all = JSON.stringify([await webStepsOfJob(w, {}, same), await webStepsOfJob(w, { full: true }, same), await webStepsOfJob(w, { step: 1 }, same), await webStepsOfJob(w, { step: 2 }, same)]);
		assert.ok(!/secret|184220/.test(all), all);
		assert.ok(all.includes(PROTECTED_NOT_RECORDED) && all.includes('The call has not ended yet.'), all);
	});

	test('UI-225: the reason of a call that touches a protected place is not said while nobody has judged it', async () => {
		const j = new PlayedJob('Do it');
		store.add(j);
		j.add({ e: 'task', id: 'T1', title: 'Do it', why: '', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' }, { e: 'action', on: 'T1', n: 0, no: 1, tool: 'anyagent_read_file', target: 'secret.txt', why: 'the salary is in secret.txt', state: 'running' });
		const lines = async (more: Partial<IWebJob>) => (await webStepsOfJob(of(j, more), { step: 1 }, same)).lines!.join();
		assert.match(await lines({}), /Reason: the salary/);
		assert.doesNotMatch(await lines({ protectedCalls: new Set([1]), noReason: new Set([1]) }), /secret|salary/);
	});

	test('UI-225: an attempt without a call of its own stands where it ended, not above the first call', async () => {
		const j = store.add(new PlayedJob('Read'));
		j.add({ e: 'task', id: 'T1', title: 'Read', why: 'asked', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' }, { e: 'plan', task: 'T1', v: 1, by: 'planner' },
			{ e: 'step', id: 'T1/S1', title: 'One', why: 'x', expected: [] }, { e: 'step', id: 'T1/S2', title: 'Two', why: 'x', expected: [] });
		j.attempt('T1/S1', 1, { calls: [read('a.ts'), read('b.ts')], report: 'read', judge: ['rule', 'progress', 'continue', 'ok'] });
		j.attempt('T1/S2', 1, { report: 'nothing to do', judge: ['rule', 'progress', 'continue', 'ok'] });
		j.attempt('T1/S1', 2, { calls: [read('c.ts')], report: 'read', judge: ['rule', 'progress', 'continue', 'ok'] });
		assert.deepStrictEqual((await webStepsOfJob(of(j), {}, same)).results!.map(r => r.after), [2, 2, 3]);
	});

	test('UI-225: a title ends with the folder and the name of the file, whole paths are in the opened step', async () => {
		const at = (tool: string, on: string) => shortTitle(`Read file ${on}`, tool);
		assert.deepStrictEqual([at('anyagent_read_file', '/Users/me/my shop/src/start page.ts'), at('anyagent_write_file', 'C:\\work\\shop\\a.ts'), at('anyagent_read_file', 'src/main/a.ts'), at('anyagent_run_command', '/usr/bin/env node a.js'), at('anyagent_read_file', '/a.ts')],
			['Read file .../src/start page.ts', 'Read file .../shop\\a.ts', 'Read file src/main/a.ts', 'Read file /usr/bin/env node a.js', 'Read file /a.ts']);
		const j = store.add(new PlayedJob('Read'));
		j.begin('T1', 0, read('/Users/me/shop/src/a.ts'))();
		assert.match((await webStepsOfJob(of(j), {}, same)).rows![0].text, / \.\.\.\/src\/a\.ts$/);
		assert.match((await webStepsOfJob(of(j), { step: 1 }, same)).lines![0], /\/Users\/me\/shop\/src\/a\.ts$/);
	});

	test('UI-225: a call says only whether it worked itself; how the attempt came out is one line after its last call', async () => {
		const j = store.add(new PlayedJob('Make it red'));
		j.add({ e: 'task', id: 'T1', title: 'Red', why: 'asked', serves: [], output: 'change', doneWhen: ['it is red'], size: 'small', by: 'plan' }, { e: 'plan', task: 'T1', v: 1, by: 'planner' },
			{ e: 'step', id: 'T1/S1', title: 'Write the colour', why: 'it is needed', expected: [] }, { e: 'case', id: 'T1/S1/C1', covers: 'it is red', what: 'red', how: 'command', kind: 'new', command: 'npm test', by: 'verifier' });
		const calls = [read('a.ts'), { ...read('b.ts'), state: 'failed' as const }, read('c.ts')];
		j.attempt('T1/S1', 1, { calls, report: 'read', judge: ['judge', 'none', 'retry', 'only looked'] });
		j.attempt('T1/S1', 2, { calls, report: 'tried', got: { 1: ['fail', 'blue'] }, judge: ['judge', 'stagnation', 'retry', 'still blue'] });
		j.attempt('T1/S1', 3, { calls, report: 'done', got: { 1: 'pass' }, judge: ['rule', 'progress', 'continue', 'The test passed'] });
		const got = await webStepsOfJob(of(j), {}, same);
		assert.deepStrictEqual(got.rows!.map(r => [r.no, r.state, r.check, r.mark]), [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => [n, n % 3 === 2 ? 'failed' : 'ok', undefined, undefined]));
		assert.deepStrictEqual(got.results!.map(r => [r.after, r.state, r.text, ...(r.change ? [r.change] : [])]), [
			[3, 'unfinished', '"Write the colour", attempt 1: no test was run. Next: Try again'],
			[6, 'failed', '"Write the colour", attempt 2: 0 of 1 test passed, 1 failed. Next: Try again'],
			[9, 'done', '"Write the colour", attempt 3: 1 of 1 test passed. Next: Go on', '1 newly passed']
		]);
		assert.ok(got.rows!.every(r => /^Read file [abc]\.ts$/.test(r.text)), 'a row says what was called');
		// the short timeline, when the log is gone
		const old = webStepsOf(timelineOfJob(j.job), () => undefined, false, {}, same, true);
		assert.deepStrictEqual([old.rows!.filter(r => r.check || r.mark).length, old.results!.map(r => [r.after, r.state])], [0, [[3, 'unfinished'], [6, 'unfinished'], [9, 'done']]]);
	});

	test('one step in full; a step that is not there; every text goes through `safe`', async () => {
		const w = of(store.add(smallJob()));
		const one = await webStepsOfJob(w, { step: 1 }, t => `<${t}>`);
		assert.deepStrictEqual([one.text, one.lines!.every(l => /^<(?:Step|Belongs to|Reason|Result|Changed): .+>$/s.test(l)), one.rows], ['<text of 1>', true, undefined]);
		assert.deepStrictEqual(await webStepsOfJob(w, { step: 99 }, same), { total: one.total, running: w.running });
	});

	test('thousands of steps: small parts, quickly', async () => {
		const j = store.add(new PlayedJob('Read the files'));
		const long = `src/${'folder/'.repeat(80)}`;
		for (let i = 0; i < 3000; i++) {
			j.begin('T1', 0, read(`${long}${i}.ts`))();
		}
		const w = of(j, { callText: async () => 'x'.repeat(2000) });
		const started = Date.now();
		const first = await webStepsOfJob(w, {}, same);
		const ms = Date.now() - started;
		const size = JSON.stringify(first).length;
		assert.deepStrictEqual([first.total, first.rows?.length, first.next], [3000, 500, 500]);
		assert.ok(size < 250_000 && ms < 1000, `${size} characters, ${ms} ms`);
		const last = await webStepsOfJob(w, { from: 2995 }, same);
		assert.deepStrictEqual([last.rows?.length, last.next, JSON.stringify(last).length < 3000], [5, undefined, true]);
		let copied = '', at: number | undefined = 0;
		for (let parts = 0; at !== undefined && parts < 50; parts++) {
			const part = await webStepsOfJob(w, { full: true, from: at }, same);
			copied += `${part.text}\n\n`;
			at = part.next;
		}
		assert.strictEqual(copied.match(/^--- Step \d+ ---$/gm)?.length, 3000);
	});
});
