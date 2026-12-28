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

	test('the look after the round judges again what was open, also when no task was for it; what it finds missing then is said, and nobody is sent for it', async () => {
		const requirements = ['The word', 'The tests', 'The notes'].map((title, i) => ({ id: `R${i + 1}`, title, quote: '', done_when: [`${title} are there`] }));
		const run = async (...looks: readonly object[][]) => {
			const b = bench({
				planner: () => planOf(['a', 'b'].map((n, i) => ({ title: `Write ${n}`, for: i ? ['R2', 'R3'] : ['R1'], done_when: [`${n}.txt says red`], changes: [`${n}.txt`] })), { requirements }), cases: redIn, check: allGood,
				accept: (_u, n) => ({ requirements: looks[Math.min(n, looks.length - 1)].map((r, i) => ({ id: `R${i + 1}`, state: 'met', why: '', missing: '', quote: '', untested: '', ...r })), left_out: [] }),
				work: { T1: [act(write('a.txt', 'red')), say('Red.')], T2: [act(write('b.txt', 'red')), say('Red.')], T3: [act(write('a.txt', 'red 2')), say('Red.')] }
			});
			const r = await b.run();
			return { b, all: [r.stopReason, r.job.tasks.length, states(r.job)], answer: r.finalText };
		};
		const lacks = { state: 'partly', missing: 'the second word', quote: 'Make it red' };
		const again = await run([lacks, { state: 'partly' }, {}], [lacks, { state: 'partly' }, {}], [{}, {}, {}]);
		assert.deepStrictEqual(again.all, ['done', 3, ['met', 'met', 'met']], again.b.story().join('\n'));

		const later = await run([lacks, {}, {}], [{}, { state: 'partly' }, { state: 'partly', missing: 'the notes still say blue' }], [{}, {}, { state: 'partly', missing: 'the notes still say blue' }]);
		assert.deepStrictEqual([later.all, later.answer.includes('the notes still say blue')], [['no_progress', 3, ['met', 'met', 'partly']], true], `${later.b.story().join('\n')}\n${later.answer}`);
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
		const { b, r, ran } = await slow(120_000, n => n ? 'pass' : 'stopped', { judge: (_u, n) => judged(n ? 'continue' : 'retry', { next: 'Finish it' }) });
		const step = planSteps(r.job.tasks[0])[0];
		assert.deepStrictEqual([r.stopReason, step.state, states(r.job), ran.filter(x => x.includes('a.txt'))], ['done', 'accepted', ['met'], ['step a.txt 120 stopped', 'end a.txt 300 pass']], b.story().join('\n'));
		assert.ok(b.store.events.some(e => e.e === 'got' && isLeftToTheEnd(e)), 'it was said that it did not run at the step');

		// (what it shows there counts, also when it fails)
		const bad = await slow(120_000, n => n ? 'fail' : 'stopped', { judge: (_u, n) => judged(n ? 'continue' : 'retry', { next: 'Finish it' }) });
		assert.deepStrictEqual([bad.r.stopReason === 'done', states(bad.r.job), planSteps(bad.r.job.tasks[0])[0].state], [false, ['partly'], 'unproven'], bad.b.story().join('\n'));
	});

	test('after the round of repairs the slow tests run once more', async () => {
		let n = 0;
		const accept = () => ({ requirements: [{ id: 'R1', state: n++ ? 'met' : 'partly', why: '', missing: n > 1 ? '' : 'the second line of b', quote: n > 1 ? '' : 'Make it red', untested: '' }], left_out: [] });
		const { b, r, ran } = await slow(30_000, k => k < 2 ? 'pass' : 'fail', { accept });
		assert.deepStrictEqual([r.stopReason === 'done', r.job.tasks.length, states(r.job), ran.filter(x => x.includes('a.txt'))], [false, 4, ['partly'], ['step a.txt 120 pass', 'end a.txt 120 pass', 'end a.txt 120 fail']], b.story().join('\n'));
	});

	test('a test that is stopped again at the end: that is what is said, no longer that it runs at the end', async () => {
		const { b, r } = await slow(120_000, () => 'stopped', { judge: (_u, n) => judged(n ? 'continue' : 'retry', { next: 'Finish it' }) });
		const said = uncheckedPoints(r.job).join('\n');
		assert.ok(/It was stopped after 300 seconds/.test(said) && !/runs with all other tests/.test(said), `${said}\n${b.story().join('\n')}`);
	});

	test('a test that passed at its step and gives no result any more after the round: the step and the answer say so', async () => {
		let n = 0;
		const accept = () => ({ requirements: [{ id: 'R1', state: n++ ? 'met' : 'partly', why: '', missing: n > 1 ? '' : 'the second line of b', quote: n > 1 ? '' : 'Make it red', untested: '' }], left_out: [] });
		const { b, r } = await slow(30_000, k => k < 2 ? 'pass' : 'stopped', { accept });
		assert.deepStrictEqual([r.job.tasks.length, planSteps(r.job.tasks[0])[0].state], [4, 'unproven'], b.story().join('\n'));
		assert.ok(/It says red \(has a\.txt red\) \(It was stopped after/.test(r.finalText), r.finalText);
	});

	test('a failure stays one when the test gives no result at the end', async () => {
		const { b, r } = await slow(1, k => k < 4 ? 'fail' : 'stopped', { judge: () => judged('retry', { next: 'Finish it' }), work: { T1: [1, 2, 3].flatMap(i => [act(write('a.txt', `red ${i}`)), say('Red.')]), T2: [act(write('b.txt', 'red')), say('Red.')], T3: [act(write('c.txt', 'red')), say('Red.')] } });
		assert.deepStrictEqual([r.stopReason === 'done', states(r.job), taskNow(r.job, r.job.tasks[0]).label], [false, ['partly'], 'Not all done'], b.story().join('\n'));
	});

	const plan = (...lines: readonly string[]) => act({ name: 'submit_plan', args: { steps: lines.map(l => ({ title: l, why: 'It is needed', files: ['a.txt'], expected: [l], gives: [] })) } });
	const byLine = (user: string) => ({ cases: [...(/Expected:\n((?:- .*\n?)+)/.exec(user)?.[1] ?? '').matchAll(/- ((\w\.\w+) says (\w+))/g)].map(m => proof(m[1], `has ${m[2]} ${m[3]}`)) });

	test('the last step breaks what an earlier one had made, and is taken after two corrections: that earlier step is not all done, the task after it hears of it, and the answer says it', async () => {
		const b = bench({
			planner: () => planOf([{ title: 'Paint', done_when: ['a.txt says red', 'a.txt says big'], changes: ['a.txt'], size: 'large' }, { title: 'Write b', done_when: ['b.txt says red'], changes: ['b.txt'], needs: [{ on: 'T1', what: 'the paint', kind: 'data' }] }]),
			cases: byLine, check: allGood, judge: (_u, n) => judged('retry', { next: `Both words, way ${n}` }),
			work: { T1: [plan('a.txt says red', 'a.txt says big'), act(write('a.txt', 'red')), say('red'), ...[1, 2, 3].flatMap(i => [act(write('a.txt', `big ${i}`)), say('big')])], T2: [act(write('b.txt', 'red')), say('red')], T3: [4, 5, 6].flatMap(i => [act(write('a.txt', `big ${i}`)), say('red')]) }
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason === 'done', planSteps(r.job.tasks[0]).map(s => s.state), taskNow(r.job, r.job.tasks[0]).label, states(r.job)], [false, ['unproven', 'accepted'], 'Not all done', ['partly']], b.story().join('\n'));
		assert.ok(/a\.txt says red[^\n]*it did not pass/.test(r.finalText), r.finalText);
		assert.ok(/Not all of it is done: a\.txt says red[^\n]*it did not pass/.test(b.readBy('T2')), b.readBy('T2'));
	});

	test('what was left out belongs to a requirement: the run is not done when it is still not there after the round', async () => {
		const b = bench({
			planner: () => words(['a', 'b']), cases: redIn,
			accept: () => ({ requirements: [{ id: 'R1', state: 'met', why: '', missing: '', quote: '', untested: '' }], left_out: [{ what: 'The red word in c.txt', quote: 'Make it red' }] }),
			judge: (_u, n) => judged('abort', { why: `No, ${n}` }),
			work: { T1: [act(write('a.txt', 'red')), say('Red.')], T2: [act(write('b.txt', 'red')), say('Red.')], T3: [act(write('b.txt', 'blue')), say('Red.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual([r.job.tasks.length, r.job.tasks[2]?.serves, r.stopReason === 'done'], [3, ['R1'], false], b.story().join('\n'));
	});

	test('the slow test of the last step of a task that was split runs at the end as well, and after the round', async () => {
		let n = 0;
		const ran: string[] = [];
		const part = (n: string) => ({ title: `Write ${n}`, why: 'Half of it', done_when: [`${n}.txt says red`], changes: [`${n}.txt`], gives: [], needs: [] });
		const b: EngineBench = bench({
			planner: () => planOf([{ title: 'Both files', done_when: ['c.txt says red'], size: 'large' }]), cases: byLine, check: allGood, judge: (_u, k) => judged(k ? 'continue' : 'retry', { next: 'Once more' }),
			accept: () => ({ requirements: [{ id: 'R1', state: n++ ? 'met' : 'partly', why: '', missing: n > 1 ? '' : 'the second line of a', quote: n > 1 ? '' : 'Make it red', untested: '' }], left_out: [] }),
			work: {
				T2: [act(write('a.txt', 'red 2')), say('Red.')],
				T1: [act({ name: 'split_task', args: { why: 'They have nothing to do with each other', parts: [part('a'), part('b')], join: 'Write c' } }), act(write('c.txt', 'red')), say('Red.'), act(write('c.txt', 'red 2')), say('Red.')],
				'T1.1': [act(write('a.txt', 'red')), say('Red.')], 'T1.2': [act(write('b.txt', 'red')), say('Red.')]
			}
		}, {
			options: { maxWorkers: 1, verifyAnswersByReading: false },
			runCheck: async command => {
				const has = !!b.files.get(command.split(' ')[1])?.includes('red');
				const stopped = has && command.includes('c.txt') && ran.push(b.store.job.phase) === 1;
				return { exitCode: stopped ? 124 : has ? 0 : 1, output: '', changed: [], ms: command.includes('c.txt') ? 60_000 : 1, ...(stopped ? { timedOut: true } : {}) };
			}
		});
		const r = await b.run();
		assert.deepStrictEqual([ran, r.stopReason, planSteps(r.job.tasks[0]).map(s => s.state)], [['working', 'accepting', 'accepting'], 'done', ['accepted']], b.story().join('\n'));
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
