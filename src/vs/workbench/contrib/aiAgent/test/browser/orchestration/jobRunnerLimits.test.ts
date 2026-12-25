/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IJobHost } from '../../../browser/orchestration/jobHost.js';
import { JobEvent } from '../../../common/orchestration/jobModel.js';
import { act, EngineBench, IScript, planOf, proof, read, say, write } from './engineBench.js';

const judged = (decision: string, more: Record<string, unknown> = {}) => ({ causes: ['executor: the file does not say it'], progress: 'none', decision, why: 'The test shows it', evidence: ['C1'], next: 'Write red into a.txt', wrong_cases: [], expected: [], keep: true, question: '', ...more });
/** Two files, one task each; the test of a line is the line itself. */
const twoFiles = (more: Record<string, unknown> = {}) => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Write b', done_when: ['b.txt says red'], changes: ['b.txt'], ...more }]);
const byLine = (user: string) => ({ cases: [...(/Expected:\n((?:- .*\n?)+)/.exec(user)![1]).matchAll(/- ((\w\.txt) says (\w+))/g)].map(m => proof(m[1], `has ${m[2]} ${m[3]}`)) });
const step = (title: string, ...expected: string[]) => ({ title, why: 'It comes first', expected, files: [], gives: [] });
const plan = (...steps: object[]) => ({ name: 'submit_plan', args: { steps } });

suite('AI-07 the closed loop: limits, Stop, Continue, replies nobody can use', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const bench = (files: Record<string, string>, script: IScript, over?: Partial<IJobHost>, earlier?: readonly JobEvent[]) => disposables.add(new EngineBench(files, script, over, earlier));

	test('tests before the work: only one that does not work is written again; what else comes out odd, the program settles', async () => {
		const many = (user: string) => user.includes('nonsense') ? { cases: [proof('a.txt says red', 'has a.txt red', { replaces: 'C1' }), proof('a.txt says red', 'lacks a.txt white', { replaces: 'C1' })] }
			: { cases: [proof('a.txt says red', 'nonsense a.txt'), proof('', 'has b.txt blue', { kind: 'still' }), proof('b.txt says green', 'has b.txt green')] };
		const b = bench({ 'a.txt': 'white', 'b.txt': 'green' }, {
			planner: () => planOf([{ title: 'Make it red', done_when: ['a.txt says red', 'b.txt says green'], changes: ['a.txt'] }]), cases: many,
			check: user => ({ results: [...user.matchAll(/^(C\d+): /gm)].map(m => ({ id: m[1], got: 'pass', why: 'It says so', evidence: 'red' })), false_claim: '', wrong_language: false }),
			work: { T1: [act(write('a.txt', 'red')), say('a.txt is red.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual(b.story('case', 'case_before', 'case_out'), [
			'case T1/S1/C1 new command by verifier', 'case T1/S1/C2 still command by verifier', 'case T1/S1/C3 new command by verifier',
			'before T1/S1/C1 fail', 'before T1/S1/C2 fail', 'before T1/S1/C3 pass', 'out T1/S1/C1', 'case T1/S1/C4 new command by verifier', 'case T1/S1/C5 new command by verifier',
			'before T1/S1/C4 fail', 'before T1/S1/C5 fail', 'out T1/S1/C2', 'case T1/S1/C6 new look by program', 'case T1/S1/C7 new auto by program'
		]);
		assert.deepStrictEqual([r.stopReason, b.count('cases'), b.store.job.tasks[0].steps[0].cases.find(c => c.how === 'look')?.covers], ['done', 2, 'b.txt says green']);
		assert.ok(!b.readBy('cases', 1).includes('has b.txt'), b.readBy('cases', 1));
	});

	test('a worker that only reads and never gives a plan: it is told once, then the program plans, and the run comes to an end', async () => {
		let turns = 0;
		let same = 0;
		const b: EngineBench = bench({ 'a.txt': 'white' }, {
			planner: () => planOf([{ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'], size: 'large' }]),
			judge: () => 'I cannot say.',
			work: { T1: Array.from({ length: 200 }, () => () => { turns++; return act(read('a.txt')); }) }
		}, {
			worker: () => ({
				invokeTool: async call => { same++; return b.invoke(call); },
				onEvent: () => { }, repeated: () => same > 5 ? ['read_file a.txt (6 times)'] : undefined, approachChanged: () => { same = 0; }, bind: () => { }, readLast: () => [], dispose: () => { }
			})
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.story('plan')[0], b.store.job.tasks[0].state], ['no_progress', 'plan 1 of T1 by program', 'failed']);
		const read6 = (text: string) => b.asked.findIndex(a => a.by === 'T1' && a.text.includes(text));
		assert.deepStrictEqual([read6('Stop looking: the last calls brought nothing new') > 0, read6('You gave no plan, so the whole task is one step now.') > read6('Stop looking')], [true, true]);
		assert.ok(turns < 120, `${turns} turns`);
	});

	test('a new way for a large task: its worker makes a new plan with the reason before it, and does the work', async () => {
		const b = bench({ 'a.txt': 'white' }, {
			planner: () => planOf([{ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'], size: 'large' }]),
			cases: () => ({ cases: [proof('a.txt says red', 'has a.txt red')] }),
			judge: () => judged('replan', { next: 'Write the file anew', why: 'Painting over does not work' }),
			work: {
				T1: [
					act(plan(step('Paint a.txt', 'a.txt says red'))), act(write('a.txt', 'green')), say('It is painted.'),
					act(read('a.txt')), act({ name: 'submit_plan', args: { steps: [step('Write a.txt anew', 'a.txt says red')], differs: 'It is written anew' } }), act(write('a.txt', 'red')), say('It is written.')
				]
			}
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.count('judge'), b.count('T1'), b.files.get('a.txt')], ['done', 1, 7, 'red']);
		assert.deepStrictEqual(b.store.job.tasks[0].plans.map(p => [p.by, p.why, p.differs]), [['planner', undefined, undefined], ['planner', 'Painting over does not work', 'It is written anew']], b.story().join('\n'));
		for (const part of ['Way 1: Paint a.txt\n  Given up because: Painting over does not work', 'The new way: Write the file anew', 'Call submit_plan with steps for the new way']) {
			assert.ok(b.readBy('T1', 3).includes(part), b.readBy('T1', 3));
		}
	});

	test('Stop: nothing new begins, what is open is cancelled, the answer tells what is done', async () => {
		const b: EngineBench = bench({}, {
			planner: () => twoFiles(), cases: byLine,
			work: { T1: [act(write('a.txt', 'red')), say('a.txt is red.')], T2: [act(write('b.txt', 'red')), () => { b.stop.cancel(); return say('b.txt is red.'); }] }
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.store.job.tasks.map(t => t.state), b.story('end'), b.count('accept'), b.count('writer')], ['cancelled', ['completed', 'cancelled'], ['end stopped'], 0, 0]);
		assert.ok(r.open.length === 1 && r.open[0].includes('Write b'), r.open.join('\n'));
	});

	test('the last model turn: it is finished, what it reports is checked, and nothing new begins', async () => {
		const script = (): IScript => ({ planner: () => twoFiles(), cases: byLine, work: { T1: [act(write('a.txt', 'red')), say('a.txt is red.')], T2: [] } });
		const b = bench({}, script(), { limits: { maxSteps: 2 } });
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, r.steps, b.store.job.tasks.map(t => t.state), b.story('judge')], ['max_steps', 2, ['completed', 'cancelled'], ['rule: continue, progress']]);
		// one turn less: the report is missing, so the task is not done
		const less = bench({}, script(), { limits: { maxSteps: 1 } });
		const l = await less.run();
		assert.deepStrictEqual([l.stopReason, l.steps, less.store.job.tasks.map(t => t.state)], ['max_steps', 1, ['cancelled', 'cancelled']]);
	});

	test('a token limit: the run ends with it, no role asks after it', async () => {
		const b = bench({}, { planner: () => twoFiles(), cases: byLine, work: { T1: [act(write('a.txt', 'red')), say('a.txt is red.')], T2: [] } }, { limits: { maxSteps: Infinity, maxTotalTokens: 350 } });
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.store.job.tasks[1].state, b.count('accept'), b.count('writer')], ['token_budget', 'cancelled', 0, 0]);
		// (the requests that were on their way: the worker's, and the second look at the tests)
		assert.ok(r.usage.input + r.usage.output <= 350 + 2 * 110, JSON.stringify(r.usage));
	});

	test('Continue: what is done stays, the task that was at work goes on with its plan and reads where it was left', async () => {
		const script = (work: IScript['work']): IScript => ({ planner: () => twoFiles(), cases: byLine, work });
		const first: EngineBench = bench({}, script({ T1: [act(write('a.txt', 'red')), say('a.txt is red.')], T2: [act(write('b.txt', 'green')), () => { first.stop.cancel(); return say('nothing'); }] }));
		await first.run();
		const second = bench({ 'a.txt': 'red', 'b.txt': 'green' }, script({ T1: [], T2: [act(write('b.txt', 'red')), say('b.txt is red.')] }), { leftAt: task => `THE NOTES OF ${task}` }, first.store.events);
		const r = await second.run();
		assert.deepStrictEqual([r.stopReason, second.store.job.round, second.store.job.tasks.map(t => [t.state, t.plans.length, t.steps[0].attempts.map(a => a.start)]), second.count('planner')],
			['done', 2, [['completed', 1, ['first']], ['completed', 1, ['first', 'resume']]], 0]);
		assert.ok(second.readBy('T2', 0).includes('THE NOTES OF T2'), second.readBy('T2', 0));
		// the tests of before are used again, and the numbers of the calls go on
		assert.deepStrictEqual([second.count('cases'), r.toolCalls], [0, 1]);
		const nos = second.store.job.tasks.flatMap(t => t.steps.flatMap(s => s.attempts.flatMap(a => a.actions.map(x => x.no))));
		assert.strictEqual(new Set(nos).size, nos.length);
	});

	test('Continue after a run that was finished but not everything was reached: only the failed task is tried again, in a new way', async () => {
		const script = (over: Partial<IScript>): IScript => ({ planner: () => twoFiles(), cases: byLine, work: {}, ...over });
		const first = bench({}, script({
			judge: (_u, n) => judged(n < 2 ? 'retry' : 'abort', { progress: n < 2 ? 'none' : 'none' }),
			work: { T1: [act(write('a.txt', 'red')), say('a.txt is red.')], T2: [act(write('b.txt', 'green')), say('One'), act(write('b.txt', 'blue')), say('Two'), act(write('b.txt', 'pink')), say('Three'), act(write('b.txt', 'grey')), say('Four'), act(write('b.txt', 'gold')), say('Five'), act(write('b.txt', 'lime')), say('Six')] }
		}));
		const f = await first.run();
		assert.deepStrictEqual([f.stopReason, first.store.job.tasks.map(t => t.state)], ['no_progress', ['completed', 'failed']], first.story('attempt', 'got', 'judge', 'plan').join('\n'));
		const second = bench({ 'a.txt': 'red', 'b.txt': 'pink' }, script({ work: { T1: [], T2: [act(write('b.txt', 'red')), say('b.txt is red.')] } }), {}, first.store.events);
		const r = await second.run();
		assert.deepStrictEqual([r.stopReason, second.store.job.tasks.map(t => t.state)], ['done', ['completed', 'completed']], second.story('attempt', 'got', 'judge', 'plan', 'task_state').join('\n'));
		assert.ok(second.store.job.tasks[1].plans.length > first.store.job.tasks[1].plans.length, 'a new plan');
	});

	test('a Planner nobody can read, twice: the request is one task, and that is said', async () => {
		const b = bench({ 'a.txt': 'blue' }, { planner: () => 'I would do this first and then that.', work: { T1: [act(write('a.txt', 'red')), say('It is red.')] }, cases: () => ({ cases: [proof('', 'has a.txt red')] }) });
		const r = await b.run();
		assert.deepStrictEqual([b.count('planner'), b.store.job.tasks.length, r.stopReason, r.finalText], [2, 1, 'done', 'It is red.']);
		assert.ok(r.notices.some(n => n.startsWith('The request could not be split into tasks, so it is one task.')), r.notices.join('\n'));
	});

	test('a Verifier that writes no usable tests: the lines are read, and the result is not called tested', async () => {
		const b = bench({ 'a.txt': 'blue' }, { cases: () => ({ cases: 'none' }), work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } });
		const r = await b.run();
		assert.deepStrictEqual([b.count('cases'), b.store.job.tasks[0].steps[0].cases.map(c => c.how), r.stopReason], [2, ['look', 'auto'], 'done']);
		assert.ok(r.notices.some(n => n.startsWith('No test cases could be written for T1/S1')), r.notices.join('\n'));
	});

	test('a Judge nobody can read: the program decides by the facts, and the work goes on', async () => {
		const b = bench({ 'a.txt': 'blue' }, { judge: () => 'Hm, not good.', work: { T1: [act(write('a.txt', 'green')), say('Done.'), act(write('a.txt', 'red')), say('It is red.')] } });
		const r = await b.run();
		assert.deepStrictEqual([b.count('judge'), r.stopReason, b.store.job.tasks[0].steps[0].attempts.map(a => [a.judgment!.by, a.judgment!.decision])], [2, 'done', [['program', 'retry'], ['rule', 'continue']]]);
		assert.ok(b.readBy('T1', 2).includes('a.txt says: green'));
	});

	test('a test that changes files is no test: it is taken out, and what it did is undone', async () => {
		const b = bench({ 'a.txt': 'blue' }, { cases: (_u, n) => n ? { cases: [] } : { cases: [proof('a.txt says red', 'has a.txt red'), proof('a.txt says red', 'spoil a.txt')] }, work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } });
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.files.get('a.txt')], ['done', 'red'], b.story().join('\n'));
		assert.ok(b.story('case_out').includes('out T1/S1/C2'), b.story().join('\n'));
	});

	test('a large task: nothing is changed before there is a plan; step by step; what a later step breaks is seen', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			planner: () => planOf([{ title: 'Both files', done_when: ['a.txt says red', 'b.txt says red'], size: 'large' }]),
			cases: byLine, judge: () => judged('retry', { progress: 'regression', next: 'a.txt has to say red again' }),
			work: {
				T1: [
					act(write('a.txt', 'red')), act(plan(step('Write a', 'a.txt says red'), step('Write b', 'b.txt says red'))),
					act(write('a.txt', 'red')), say('a.txt is red.'), act(write('b.txt', 'red'), write('a.txt', 'white')), say('b.txt is red.'), act(write('a.txt', 'red')), say('Both are red.'), say('a.txt and b.txt say red now.')
				]
			}
		});
		const r = await b.run();
		assert.ok(b.readBy('T1', 1).includes('submit_plan'), b.readBy('T1', 1));
		assert.deepStrictEqual(b.story('step', 'attempt', 'judge', 'step_state').filter(x => !x.endsWith('checking') && !x.endsWith('running')), [
			'step T1/S1: a.txt says red', 'step T1/S2: b.txt says red', 'attempt T1/S1#1 first', 'rule: continue, progress', 'T1/S1 accepted',
			'attempt T1/S2#1 first', 'judge: retry, regression', 'attempt T1/S2#2 retry', 'rule: continue, progress', 'T1/S2 accepted'
		]);
		assert.deepStrictEqual([r.stopReason, r.finalText, b.files.get('a.txt')], ['done', 'a.txt and b.txt say red now.', 'red']);
	});

	test('a plan names the criteria of the task by their numbers: each is tested with the last step that names it, one nobody names with the last', async () => {
		const word = (w: string) => `a.txt says ${w}`;
		const numbered = (title: string, fulfils: unknown, ...expected: string[]) => ({ title, why: 'It is needed', fulfils, expected, files: ['a.txt'] });
		const b = bench({ 'a.txt': 'white' }, {
			planner: () => planOf([{ title: 'Write a', done_when: ['one', 'two', 'three', 'four'].map(word), changes: ['a.txt'], size: 'large' }]),
			cases: user => ({ cases: ['one', 'two', 'three', 'four', 'five'].map(word).filter(l => user.slice(user.indexOf('THE STEP ===')).split('=== FILE')[0].includes(`- ${l}`)).map(l => proof(l, `has a.txt ${l.slice(11)}`)) }),
			work: {
				T1: [
					act(plan(numbered('Nothing', []), numbered('Begin', [1]))), act(plan(numbered('Begin', [1, '2']), numbered('Go on', [2, 3, 9], word('five'), word('three')), numbered('End', []))),
					act(plan(numbered('Begin', [1, '2']), numbered('Go on', [2, 3, 9], word('five'), word('three')))),
					act(write('a.txt', 'one two')), act({ name: 'submit_step_result', args: { result: 'one', self_test: [] } }),
					act(write('a.txt', 'one two three four five')), act({ name: 'submit_step_result', args: { result: 'all', self_test: [] } }), say('All of it is there.')
				]
			}
		});
		const r = await b.run();
		assert.ok(b.readBy('T1', 0).includes('It is done when:\n1. a.txt says one\n2. a.txt says two') && b.readBy('T1', 1).includes('Step 1 has no "expected".'), b.readBy('T1', 1));
		assert.deepStrictEqual(b.story('step'), ['step T1/S1: a.txt says one', 'step T1/S2: a.txt says two / a.txt says three / a.txt says five / a.txt says four'], b.story().join('\n'));
		assert.ok(b.readBy('cases', 0).includes('What later steps do (not there yet when your tests run): Go on') && !b.readBy('cases', 1).includes('What later steps do'), b.readBy('cases', 0));
		assert.strictEqual(r.stopReason, 'done');
	});

	test('split_task: the parts are tasks of their own, and then they are put together', async () => {
		const b = bench({}, {
			planner: () => planOf([{ title: 'Both files', done_when: ['a.txt says red', 'b.txt says red'], size: 'large' }]), cases: byLine,
			work: {
				T1: [act({ name: 'split_task', args: { why: 'They have nothing to do with each other', parts: [{ title: 'Write a', why: 'Half of it', done_when: ['a.txt says red'], changes: ['a.txt'], gives: [], needs: [] }, { title: 'Write b', why: 'Half of it', done_when: ['b.txt says red'], changes: ['b.txt'], gives: [], needs: [] }], join: 'Look that both say the same' } }), act(read('a.txt'), read('b.txt')), say('Both say red.')],
				'T1.1': [act(write('a.txt', 'red')), say('a.txt is red.')], 'T1.2': [act(write('b.txt', 'red')), say('b.txt is red.')]
			}
		}, { options: { maxWorkers: 2, verifyAnswersByReading: false } });
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.store.job.tasks.map(t => [t.id, t.state])], ['done', [['T1', 'completed'], ['T1.1', 'completed'], ['T1.2', 'completed']]], b.story().join('\n'));
		assert.ok(b.readBy('T1').includes('a.txt is red.') && b.readBy('T1').includes('Look that both say the same'), b.readBy('T1'));
	});

	test('a worker that goes round in circles: the Judge looks at it, and the work goes on with what it says', async () => {
		let asked = 0;
		const b: EngineBench = bench({ 'a.txt': 'blue' }, { judge: () => judged('retry', { causes: ['executor: it only reads'], next: 'Stop reading, write red' }), work: { T1: [act(read('a.txt')), act(read('a.txt')), act(write('a.txt', 'red')), say('It is red.')] } }, {
			worker: () => ({
				invokeTool: async call => b.invoke(call), onEvent: () => { }, repeated: () => ++asked === 2 ? ['read_file a.txt, 2 times'] : undefined,
				approachChanged: () => { }, bind: () => { }, readLast: () => [], dispose: () => { }
			})
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.story('report', 'judge')], ['done', ['report stall', 'judge: retry, none', 'report text', 'rule: continue, progress']], b.story().join('\n'));
		assert.ok(b.readBy('T1', 2).includes('Stop reading, write red'), b.readBy('T1', 2));
	});

	test('the answer in the form the card asks for: it is the report, and it goes out only when the tests agree', async () => {
		const answer = (word: string) => ({ name: 'answer', args: { answer: { word } } });
		const b = bench({ 'a.txt': 'blue' }, { judge: () => judged('retry'), work: { T1: [act(write('a.txt', 'green')), act(answer('green')), act(write('a.txt', 'red')), act(answer('red'))] } }, { options: { maxWorkers: 1, verifyAnswersByReading: false, answerTool: 'answer' } });
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, r.answer, b.story('judge')], ['done', { word: 'red' }, ['judge: retry, none', 'rule: continue, progress']], b.story().join('\n'));
	});

	test('a commit that was asked for: the worker is told once what is not committed yet', async () => {
		let open = ['a.txt'];
		const b = bench({ 'a.txt': 'blue' }, { planner: () => planOf([{ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'] }], { commits: true }), work: { T1: [act(write('a.txt', 'red')), say('It is red.'), () => { open = []; return say('It is committed.'); }] } }, { notCommitted: async () => open });
		const r = await b.run();
		assert.ok(b.readBy('T1', 2).includes('a.txt'), b.readBy('T1', 2));
		assert.deepStrictEqual([r.stopReason, b.store.job.tasks[0].state, b.count('T1')], ['done', 'completed', 3]);
	});

	test('a defect in the host or a model that does not answer ends the run with the reason, never without an end', async () => {
		const defect = bench({ 'a.txt': 'blue' }, { work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } }, { runCheck: async () => { throw new Error('the disk is full'); } });
		const d = await defect.run();
		assert.deepStrictEqual([defect.story('end').length, d.stopReason !== 'done' || d.notices.join('\n').includes('the disk is full')], [1, true], `${d.stopReason}\n${defect.story().join('\n')}`);

		const gone = bench({}, { work: { T1: [] } }, { transport: { request: async () => ({ res: { statusCode: 401, headers: {} }, stream: (await import('../../../../../../base/common/buffer.js')).bufferToStream((await import('../../../../../../base/common/buffer.js')).VSBuffer.fromString('{"error":{"message":"bad key"}}')) }) } as IJobHost['transport'] });
		const g = await gone.run();
		assert.deepStrictEqual([g.stopReason, gone.story('end')], ['error', ['end error']], gone.story().join('\n'));
		assert.ok(g.error?.includes('bad key'), g.error);
	});
});
