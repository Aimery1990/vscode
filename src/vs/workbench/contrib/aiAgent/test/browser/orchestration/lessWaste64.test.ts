/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IJobHost } from '../../../browser/orchestration/jobHost.js';
import { IJob, planSteps } from '../../../common/orchestration/jobModel.js';
import { historyLine, isLeftToTheEnd, jobSummaryLine, taskNow, uncheckedPoints } from '../../../common/orchestration/jobText.js';
import { act, EngineBench, IScript, planOf, proof, say, write } from './engineBench.js';

/**
 * AI-64: a real run had done what was asked for after 6 tasks and 424 minutes, and then worked 424 minutes more: its last
 * check made 8 tasks, and it ran the same slow tests up to four times each time. Now one round of work comes after it.
 */
suite('AI-64 less waste', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const bench = (script: IScript, over: Partial<IJobHost> = {}, earlier?: EngineBench) => disposables.add(new EngineBench(earlier ? Object.fromEntries(earlier.files) : {}, script, over, earlier?.store.events));
	const judged = (decision: string, more: object = {}) => ({ progress: 'none', decision, why: 'It is not there', causes: [], next: '', wrong_cases: [], ...more });
	const allGood = (user: string) => ({ results: [...user.matchAll(/^((?:\S+\/)?C\d+): /gm)].map(m => ({ id: m[1], got: 'pass', why: 'It is so', evidence: 'write_file b.txt' })), false_claim: '', wrong_language: false });
	const states = (job: IJob) => job.requirements.map(r => r.state);
	/** Writes a.txt, b.txt … as tasks, each with a test for its word. */
	const words = (names: readonly string[]) => planOf(names.map(n => ({ title: `Write ${n}`, done_when: [`${n}.txt says red`], changes: [`${n}.txt`] })));
	const redIn = (user: string) => ({ cases: [proof('It says red', `has ${/- (\w+\.txt) says red/.exec(user)?.[1] ?? 'b.txt'} red`)] });

	test('one round of work comes after the planned tasks, then the run ends and says what is open; Continue may start another one', async () => {
		let n = 0;
		const script: IScript = {
			planner: () => words(['a', 'b']), cases: redIn,
			accept: () => ({ requirements: [{ id: 'R1', state: 'partly', why: '', missing: `page${++n} colour${n}`, quote: 'Make it red', untested: '' }], left_out: [] }),
			work: Object.fromEntries(['a', 'b', 'a', 'a', 'a'].map((f, i) => [`T${i + 1}`, [act(write(`${f}.txt`, `red ${i}`)), say('Done.')]]))
		};
		const b = bench(script);
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.story('task').length, b.count('accept'), r.job.requirements[0].missing], ['no_progress', 3, 2, 'page2 colour2'], b.story().join('\n'));
		assert.ok(r.finalText.includes('page2 colour2'), r.finalText);

		const later = bench(script, {}, b);
		const l = await later.run();
		assert.deepStrictEqual([l.stopReason, l.job.tasks.length], ['no_progress', 4], later.story().join('\n'));
	});

	test('a step is sent back twice, a new plan is one of the two, then it is taken with what is open: nobody is sent for a test that never passed, and nothing is called done', async () => {
		const b = bench({
			planner: () => words(['a', 'b']), cases: redIn, judge: (_u, n) => judged('retry', { next: `Write it, way ${n}` }),
			work: { T1: ['one', 'two', 'three', 'four'].flatMap(w => [act(write('a.txt', w)), say('It is red.')]), T2: [act(write('b.txt', 'red')), say('It is red.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual([b.story('judge').slice(0, 3), b.story('task').length, r.job.tasks[0].steps[0].state, r.stopReason === 'done', states(r.job)], [
			['judge: retry, none', 'judge: replan, stagnation', 'rule: continue, none'], 2, 'replaced', false, ['partly']
		], b.story().join('\n'));
		assert.ok(/It says red[^\n]*it did not pass/.test(uncheckedPoints(r.job).join('\n')) && /It says red/.test(r.finalText), `${uncheckedPoints(r.job)}\n---\n${r.finalText}`);
		// (nor does it look like it: not the calm green of what only could not be checked)
		const { label, group } = taskNow(r.job, r.job.tasks[0]);
		const step = planSteps(r.job.tasks[0])[0];
		assert.deepStrictEqual([label, group, jobSummaryLine(r.job)], ['Not all done', 'partly', '1 of 2 tasks done, 1 not all done']);
		assert.ok(b.store.events.some(e => e.e === 'step_state' && e.id === step.id && /not all done: It says red/i.test(historyLine(r.job, e)?.text ?? '')));
	});

	test('one task that could not do it: Continue works on it once more', async () => {
		const script = (work: IScript['work']): IScript => ({ planner: () => words(['a']), cases: redIn, check: allGood, judge: (_u, n) => judged('retry', { next: `Write it, way ${n}` }), work });
		const b = bench(script({ T1: ['one', 'two', 'three'].flatMap(w => [act(write('a.txt', w)), say('It is red.')]) }));
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, states(r.job), b.story('attempt').length], ['no_progress', ['partly'], 3], b.story().join('\n'));

		const later = bench(script({ T2: [act(write('a.txt', 'red')), say('It is red.')] }), {}, b);
		const l = await later.run();
		assert.deepStrictEqual([l.stopReason, states(l.job), l.job.tasks.map(t => t.steps.at(-1)!.state)], ['done', ['met'], ['accepted', 'accepted']], later.story().join('\n'));
	});

	test('only a line that is read is not as the Judge wants it: "continue" is open to it, and the step is taken with that', async () => {
		let told = '';
		const b = bench({
			planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red', 'The readme says why'], changes: ['a.txt'] }]),
			cases: () => ({ cases: [proof('a.txt says red', 'has a.txt red'), { covers: 'The readme says why', what: 'The readme says why', kind: 'new', how: 'look' }] }),
			check: user => ({ results: [...user.matchAll(/^((?:\S+\/)?C\d+): /gm)].map(m => ({ id: m[1], got: 'fail', why: 'Nothing about it is in the readme', evidence: '' })), false_claim: '', wrong_language: false }),
			judge: user => (told = user, judged('continue', { why: 'What was asked for is there' })), work: { T1: [act(write('a.txt', 'red')), say('It is red.')] }
		});
		const r = await b.run();
		assert.ok(/^- continue: /m.test(told), told);
		assert.deepStrictEqual([planSteps(r.job.tasks[0])[0].attempts.length, planSteps(r.job.tasks[0])[0].state], [1, 'unproven'], b.story().join('\n'));
	});

	/** The test of a.txt takes `ms`, and gives `at(run)`. */
	async function slow(ms: number, at: (n: number, sec: number) => 'pass' | 'fail' | 'stopped', more: Partial<IScript> = {}) {
		const ran: string[] = [];
		let n = 0;
		const b: EngineBench = bench({
			planner: () => words(['a', 'b', 'c']), cases: redIn, check: allGood,
			work: { T1: [act(write('a.txt', 'red')), say('Red.'), act(write('a.txt', 'red 2')), say('Red.')], T2: [act(write('b.txt', 'red')), say('Red.')], T3: [act(write('c.txt', 'red')), say('Red.')], T4: [act(write('b.txt', 'red 2')), say('Red.')] },
			...more
		}, {
			runCheck: async (command, sec) => {
				const [, file] = command.split(' ');
				const has = !!b.files.get(file)?.includes('red');
				const got = file === 'a.txt' && has ? at(n++, sec) : has ? 'pass' : 'fail';
				if (has) {
					ran.push(`${b.store.job.phase === 'accepting' ? 'end' : 'step'} ${file} ${sec} ${got}`);
				}
				return { exitCode: got === 'pass' ? 0 : got === 'fail' ? 1 : 124, output: got, changed: [], ms: file === 'a.txt' ? ms : 1, ...(got === 'stopped' ? { timedOut: true } : {}) };
			}
		});
		const r = await b.run();
		return { b, r, ran };
	}

	test('a test that is stopped at a step runs with more time at the end, and the step is as good as it says then', async () => {
		const { b, r, ran } = await slow(120_000, n => n ? 'pass' : 'stopped', { judge: () => judged('retry', { next: 'Finish it' }) });
		const step = planSteps(r.job.tasks[0])[0];
		assert.deepStrictEqual([r.stopReason, step.state, states(r.job), ran.filter(x => x.includes('a.txt'))], ['done', 'accepted', ['met'], ['step a.txt 120 stopped', 'end a.txt 300 pass']], b.story().join('\n'));
		assert.ok(b.store.events.some(e => e.e === 'got' && isLeftToTheEnd(e)), 'it was said that it did not run at the step');

		// (what it shows there counts, also when it fails)
		const bad = await slow(120_000, n => n ? 'fail' : 'stopped', { judge: () => judged('retry', { next: 'Finish it' }) });
		assert.deepStrictEqual([bad.r.stopReason === 'done', states(bad.r.job), planSteps(bad.r.job.tasks[0])[0].state], [false, ['partly'], 'unproven'], bad.b.story().join('\n'));
	});

	test('after the round of repairs a slow test they have nothing to do with does not run again, and that is said', async () => {
		let n = 0;
		const accept = () => ({ requirements: [{ id: 'R1', state: n++ ? 'met' : 'partly', why: '', missing: n > 1 ? '' : 'the second line of b', quote: n > 1 ? '' : 'Make it red', untested: '' }], left_out: [] });
		const { b, r, ran } = await slow(30_000, () => 'pass', { accept });
		assert.deepStrictEqual([r.stopReason, r.job.tasks.length, ran.filter(x => x.includes('a.txt'))], ['done', 4, ['step a.txt 120 pass', 'end a.txt 120 pass']], b.story().join('\n'));
		assert.ok(b.story('note').includes('note: One slow test is not run again after the last repairs: it passed before, and the repairs changed nothing that belongs to it.'), b.story('note').join('\n'));

		n = 0;
		const fast = await slow(1_000, () => 'pass', { accept });
		assert.deepStrictEqual(fast.ran.filter(x => x.includes('a.txt')).length, 3, fast.b.story().join('\n'));
	});

	test('what the run changed though nobody asked for it stands under the answer, also when the answer keeps silent about it', async () => {
		const b = bench({
			planner: () => words(['a', 'b']), cases: redIn, writer: () => 'Both are red.',
			accept: () => ({ requirements: [{ id: 'R1', state: 'met', why: '', missing: '', quote: '', untested: '' }], left_out: [], changed: [{ what: 'A page has fifty lines', was: 'ten a page' }] }),
			work: { T1: [act(write('a.txt', 'red\nfifty a page')), say('Red.')], T2: [act(write('b.txt', 'red')), say('Red.')] }
		}, {});
		b.files.set('a.txt', 'ten a page');
		const r = await b.run();
		assert.deepStrictEqual([r.job.tasks.length, r.finalText], [2, 'Both are red.\n\nChanged though nobody asked for it, and left as it is:\n- A page has fifty lines (before the work: ten a page)'], b.story().join('\n'));
	});
});
