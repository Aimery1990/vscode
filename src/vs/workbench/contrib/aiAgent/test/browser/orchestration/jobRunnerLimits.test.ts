/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { bufferToStream, VSBuffer } from '../../../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IJobHost } from '../../../browser/orchestration/jobHost.js';
import { IAgentToolCall } from '../../../common/agentLoop.js';
import { wrapUpNotice } from '../../../common/agentLongRun.js';
import { RUN_COMMAND_TOOL } from '../../../common/codingTools.js';
import { JobEvent } from '../../../common/orchestration/jobModel.js';
import { act, EngineBench, IScript, planOf, proof, read, say, tool, WorkTurn, write } from './engineBench.js';

const judged = (decision: string, more: Record<string, unknown> = {}) => ({ causes: ['executor: the file does not say it'], progress: 'none', decision, why: 'The test shows it', evidence: ['C1'], next: 'Write red into a.txt', wrong_cases: [], expected: [], keep: true, question: '', ...more });
/** Two files, one task each; the test of a line is the line itself. */
const twoFiles = (more: Record<string, unknown> = {}) => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Write b', done_when: ['b.txt says red'], changes: ['b.txt'], ...more }]);
const byLine = (user: string) => ({ cases: [...(/Expected:\n((?:- .*\n?)+)/.exec(user)![1]).matchAll(/- ((\w\.txt) says (\w+))/g)].map(m => proof(m[1], `has ${m[2]} ${m[3]}`)) });
const step = (title: string, ...expected: string[]) => ({ title, why: 'It comes first', expected, files: [], gives: [] });
const plan = (...steps: object[]) => ({ name: 'submit_plan', args: { steps } });
/** Every call that ended: where it was made, the attempt, the tool and how it ended. */
const callsOf = (b: EngineBench) => b.store.events.flatMap(e => e.e === 'action' && e.state !== 'running' ? [`${e.on} ${e.n} ${e.tool} ${e.state}`] : []);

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
		}, { testsOf: async () => ({ files: [], commands: ['has b.txt blue'] }) });
		const r = await b.run();
		assert.deepStrictEqual(b.story('case', 'case_before', 'case_out'), [
			'case T1/S1/C1 new command by verifier', 'case T1/S1/C2 still command by verifier', 'case T1/S1/C3 new command by verifier',
			'before T1/S1/C1 fail', 'before T1/S1/C2 fail', 'before T1/S1/C3 pass', 'out T1/S1/C1', 'case T1/S1/C4 new command by verifier', 'case T1/S1/C5 new command by verifier',
			'before T1/S1/C4 fail', 'before T1/S1/C5 fail', 'out T1/S1/C2', 'case T1/S1/C6 new look by program', 'case T1/S1/C7 new auto by program'
		]);
		assert.deepStrictEqual([r.stopReason, b.count('cases'), b.store.job.tasks[0].steps[0].cases.find(c => c.how === 'look')?.covers], ['done', 2, 'b.txt says green']);
		assert.ok(!/^C[23] /m.test(b.readBy('cases', 1)), b.readBy('cases', 1));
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
		for (const part of ['Way 1: Paint a.txt\n  Given up because: Painting over does not work', 'The new way: Write the file anew', 'call submit_plan with steps for the new way']) {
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

	test('close to a limit: the worker is asked for its result, and the run says so', async () => {
		const b = bench({}, { planner: () => twoFiles(), cases: byLine, work: { T1: [act(write('a.txt', 'red')), say('a.txt is red.')], T2: [act(write('b.txt', 'red')), say('b.txt is red.')] } },
			{ limits: { maxSteps: 5 }, loop: { systemPrompt: 'THE WORKER', effort: 'default', tools: ['read_file', 'write_file'].map(tool), longRun: { wrapUp: { fraction: 0.5, reserveSteps: 1 } } } });
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, r.wrappedUp, r.notices.filter(n => n === wrapUpNotice('steps')).length], ['done', 'steps', 1], r.notices.join('\n'));
		assert.strictEqual((await bench({ 'a.txt': 'blue' }, { work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } }).run()).wrappedUp, undefined);
	});

	test('every call of the worker is in the list of calls, also one whose arguments nobody can read; each says what it is for', async () => {
		const why: (string | undefined)[] = [];
		const b: EngineBench = bench({ 'a.txt': 'blue' }, { work: { T1: [act({ name: 'write_file', args: '{"path": "a.txt", "content": ' as never }), act(write('a.txt', 'red')), say('It is red.')] } }, {
			worker: () => ({ invokeTool: async call => { why.push(call.why); return b.invoke(call); }, onEvent: () => { }, repeated: () => undefined, approachChanged: () => { }, bind: () => { }, readLast: () => [], dispose: () => { } })
		});
		await b.run();
		assert.deepStrictEqual(b.story('action'), ['write_file blocked', 'write_file ok']);
		assert.deepStrictEqual([b.store.events.flatMap(e => e.e === 'action' && e.notRun ? [`${e.on} ${e.no} ${e.notRun}`] : []), why], [['T1/S1 1 Not run: its arguments were not valid JSON'], ['Make it red']]);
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

	test('Continue after a run that was finished but not everything was reached: only what a test showed to be missing is worked on again', async () => {
		const script = (over: Partial<IScript>): IScript => ({ planner: () => twoFiles(), cases: byLine, work: {}, ...over });
		const first = bench({}, script({
			judge: () => judged('retry', { progress: 'none' }),
			work: { T1: [act(write('a.txt', 'red')), say('a.txt is red.')], T2: [act(write('b.txt', 'green')), say('One'), act(write('b.txt', 'blue')), say('Two'), act(write('b.txt', 'pink')), say('Three'), act(write('b.txt', 'grey')), say('Four'), act(write('b.txt', 'gold')), say('Five'), act(write('b.txt', 'lime')), say('Six')] }
		}));
		const f = await first.run();
		assert.deepStrictEqual([f.stopReason, first.store.job.tasks.map(t => t.state)], ['no_progress', ['completed', 'completed']], first.story('attempt', 'got', 'judge', 'plan').join('\n'));
		const second = bench({ 'a.txt': 'red', 'b.txt': 'pink' }, script({ work: { T1: [], T2: [], T3: [act(write('b.txt', 'red')), say('b.txt is red.')] } }), {}, first.store.events);
		const r = await second.run();
		assert.deepStrictEqual([r.stopReason, second.store.job.tasks.map(t => t.state)], ['done', ['completed', 'completed', 'completed']], second.story('attempt', 'got', 'judge', 'plan', 'task_state').join('\n'));
		const { title, repairs, why } = second.store.job.tasks[2];
		assert.deepStrictEqual([title.startsWith('Repair: '), repairs, why.startsWith('T2 could not do this: ')], [true, 'T2', true], why);
	});

	test('a Planner nobody can read, three times: the request is one task, and that is said', async () => {
		const b = bench({ 'a.txt': 'blue' }, { planner: () => 'I would do this first and then that.', work: { T1: [act(write('a.txt', 'red')), say('It is red.')] }, cases: () => ({ cases: [proof('', 'has a.txt red')] }) });
		const r = await b.run();
		assert.deepStrictEqual([b.count('planner'), b.store.job.tasks.length, r.stopReason, r.finalText], [3, 1, 'done', 'It is red.']);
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
		assert.deepStrictEqual([b.count('judge'), r.stopReason, b.store.job.tasks[0].steps[0].attempts.map(a => [a.judgment!.by, a.judgment!.decision])], [3, 'done', [['program', 'retry'], ['rule', 'continue']]]);
		assert.ok(b.readBy('T1', 2).includes('a.txt says: green'));
	});

	test('a test that changes files is no test: it is taken out, and what it did is undone', async () => {
		const b = bench({ 'a.txt': 'blue' }, { cases: (_u, n) => n ? { cases: [] } : { cases: [proof('a.txt says red', 'has a.txt red'), proof('a.txt says red', 'spoil a.txt')] }, work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } });
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.files.get('a.txt')], ['done', 'red'], b.story().join('\n'));
		assert.ok(b.story('case_out').includes('out T1/S1/C2'), b.story().join('\n'));
		assert.ok(notes(b).includes('The test T1/S1/C2 itself changed a.txt. It was put back to what it was before the test.'), notes(b));
	});

	const notes = (b: EngineBench) => b.store.events.flatMap(e => e.e === 'note' ? [e.text] : []).join('\n');
	const red = (over?: Partial<IJobHost>) => bench({ 'a.txt': 'blue', 'b.txt': 'b', 'c.txt': 'c' }, {
		cases: (_u, n) => n ? { cases: [] } : { cases: [proof('a.txt says red', 'has a.txt red')] }, work: { T1: [act(read('b.txt'), write('a.txt', 'red')), say('It is red.')] }
	}, over);

	test('the user saves files while a test runs, also one the run works on: they stay, and the test runs once more and counts', async () => {
		const b = red();
		let saved = 0;
		b.meanwhile = () => {
			if (b.files.get('a.txt') === 'red' && !saved++) {
				b.save('a.txt', 'red, and a line of the user');
				b.save('b.txt', 'b of the user');
				b.save('c.txt', undefined);
			}
		};
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.files.get('a.txt'), b.files.get('b.txt')], ['done', 'red, and a line of the user', 'b of the user'], b.story().join('\n'));
		assert.deepStrictEqual([b.story('case_out'), b.story('got')], [[], ['got T1/S1/C1 pass', 'got T1/S1/C2 pass']], b.story().join('\n'));
		assert.ok(notes(b).includes('a.txt, b.txt changed while the test T1/S1/C1 ran, and not when it ran once more. Nobody can tell who wrote that, so it was left as it is.'), notes(b));
		// (a deleted file is there again before the second run: only so it shows whether the test deletes it)
		assert.deepStrictEqual([b.files.get('c.txt'), notes(b).includes('c.txt was deleted while the test T1/S1/C1 ran, and not when it ran once more. Nobody can tell who did that, so it is there again.')], ['c', true]);
	});

	test('a test that deletes a file, or writes the same text every time, is found by its second run, and the save of the user beside it stays', async () => {
		const b = bench({ 'a.txt': 'blue', 'b.txt': 'b', 'c.txt': 'c' }, {
			cases: (_u, n) => n ? { cases: [] } : { cases: [proof('a.txt says red', 'has a.txt red'), proof('a.txt says red', 'drop b.txt')] }, work: { T1: [act(write('a.txt', 'red')), say('It is red.')] }
		});
		let saved = 0;
		b.meanwhile = command => {
			if (command === 'drop b.txt' && !saved++) {
				b.save('c.txt', 'c of the user');
			}
		};
		await b.run();
		assert.deepStrictEqual([b.files.get('a.txt'), b.files.get('b.txt'), b.files.get('c.txt')], ['red', 'b', 'c of the user'], b.story().join('\n'));
		assert.ok(b.story('case_out').includes('out T1/S1/C2'), b.story().join('\n'));
	});

	test('no copies (Agent Central): a test that changed files runs only once, and the user is told that they stay changed', async () => {
		const b = bench({ 'a.txt': 'blue', 'b.txt': 'b' }, {
			cases: (_u, n) => n ? { cases: [] } : { cases: [proof('a.txt says red', 'has a.txt red'), proof('a.txt says red', 'spoil b.txt', { kind: 'new' })] }, work: { T1: [act(write('a.txt', 'red')), say('It is red.')] }
		}, { points: undefined });
		await b.run();
		assert.ok(notes(b).includes('There is no copy to go back to, so it stays as it is now.'), notes(b));
		assert.deepStrictEqual([b.commands.filter(c => c === 'spoil b.txt').length, b.files.get('b.txt')], [1, 'SPOILED'], b.commands.join('\n'));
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
			cases: user => ({ cases: ['one', 'two', 'three', 'four', 'five'].map(word).filter(l => user.slice(user.indexOf('THE STEP ===')).split('\n=== ')[0].includes(`- ${l}`)).map(l => proof(l, `has a.txt ${l.slice(11)}`)) }),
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
		const [begin, goOn] = ['Begin', 'Go on'].map(title => b.asked.find(a => a.by === 'cases' && a.text.includes(`=== THE STEP ===\n${title}\n`))!.text);
		assert.ok(begin.includes('What later steps do (not there yet when your tests run): Go on') && !goOn.includes('What later steps do'), begin);
		assert.strictEqual(r.stopReason, 'done');
	});

	test('the tests of the later steps are written while the first one is worked on, and added and tried when their step begins', async () => {
		const step = (file: string, word: string) => ({ title: `Write ${file}`, why: 'It is needed', expected: [`${file} says ${word}`], files: [file] });
		// (a call that is asked once more reads only what was wrong)
		const theStep = (user: string) => /=== THE STEP ===\nWrite (\S+)/.exec(user)?.[1] ?? 'b.txt';
		const wanted: Record<string, string> = { 'a.txt': 'red', 'b.txt': 'green', 'new.txt': 'blue' };
		const steps = [step('a.txt', 'red'), step('b.txt', 'green'), step('new.txt', 'blue')];
		const done = act({ name: 'submit_step_result', args: { result: 'It says so', self_test: [] } });
		const asked: string[][] = [];
		const script = (cases: IScript['cases'], work: (b: () => EngineBench) => readonly WorkTurn[]): EngineBench => {
			const b: EngineBench = bench({ 'a.txt': 'white', 'b.txt': 'white' }, {
				planner: () => planOf([{ title: 'Write all', done_when: Object.keys(wanted).map(f => `${f} says ${wanted[f]}`), changes: Object.keys(wanted), size: 'large' }]), cases, work: { T1: work(() => b) }
			});
			return b;
		};
		const usual = (user: string) => ({ cases: [proof(`${theStep(user)} says ${wanted[theStep(user)]}`, `has ${theStep(user)} ${wanted[theStep(user)]}`)] });
		const work = (b: () => EngineBench): readonly WorkTurn[] => [
			act(plan(...steps)), act(write('a.txt', 'red')), () => { asked.push(b().asked.filter(a => a.by === 'cases').map(a => theStep(a.text)).sort()); return done; },
			act(write('b.txt', 'green')), done, () => { asked.push(b().asked.filter(a => a.by === 'cases').map(a => theStep(a.text)).sort()); return act(write('new.txt', 'blue')); }, done, say('All three are written.')
		];
		const b = script(usual, work);
		assert.strictEqual((await b.run()).stopReason, 'done', b.story().join('\n'));
		// what only makes a new file waits for its own step
		assert.deepStrictEqual([asked[0], b.count('cases')], [['a.txt', 'b.txt'], 3]);
		assert.deepStrictEqual(b.story('step_state', 'case', 'case_before').filter(l => l.includes('T1/S2')).slice(0, 3), ['T1/S2 running', 'case T1/S2/C1 new command by verifier', 'before T1/S2/C1 fail']);
		const forB = b.asked.find(a => a.by === 'cases' && theStep(a.text) === 'b.txt')!.text;
		assert.ok(/WHAT IS DONE BEFORE THIS STEP[^\n]*\nWrite a\.txt\n- a\.txt says red/.test(forB), forB);

		// what came back is of no use: the step asks again when it begins
		let n = 0;
		const again = script(user => theStep(user) === 'b.txt' && ++n <= 2 ? 'I do not know' : usual(user), work);
		assert.deepStrictEqual([(await again.run()).stopReason, n, again.story('got').filter(l => l.includes('T1/S2'))], ['done', 3, ['got T1/S2/C1 pass', 'got T1/S2/C1 pass']], again.story().join('\n'));
	});

	test('how something new is called stands in the plan: the tests, the worker, the Judge and whoever uses it later read it', async () => {
		const call = 'paint("a.txt") gives "red"';
		const step = (file: string, ...calledLike: string[]) => ({ title: `Write ${file}`, why: 'It is needed', expected: [`${file} says red`], files: [file], called_like: calledLike });
		const done = (result: string) => act({ name: 'submit_step_result', args: { result, self_test: [] } });
		const files = ['a.txt', 'b.txt', 'new.txt', 'c.txt'];
		const b = bench({ 'a.txt': 'white', 'b.txt': 'white', 'c.txt': 'white' }, {
			planner: () => planOf([
				{ title: 'Write three', done_when: files.slice(0, 3).map(f => `${f} says red`), changes: files.slice(0, 3), size: 'large', gives: ['the paint'] },
				{ title: 'Write c', done_when: ['c.txt says red'], changes: ['c.txt'], needs: [{ task: 'T1', what: 'the paint' }] }
			]),
			cases: byLine, judge: () => judged('retry'),
			work: {
				T1: [act(plan(step('a.txt', call), step('b.txt'), step('new.txt'))), act(write('a.txt', 'green')), done('It is green'), act(write('a.txt', 'red')), done('It is red'),
				act(write('b.txt', 'red')), done('b is red'), act(write('new.txt', 'red')), done('new is red'), say('All are red.')],
				T2: [act(write('c.txt', 'red')), say('c is red.')]
			}
		});
		assert.strictEqual((await b.run()).stopReason, 'done', b.story().join('\n'));
		assert.deepStrictEqual(b.store.job.tasks[0].steps.map(s => s.calledLike), [[call], undefined, undefined]);
		const parts = (text: string) => text.split('\n=== ').filter(p => p.includes(call)).map(p => p.split(/ ===|\(| \(/)[0].replace('=== ', ''));
		const tests = (file: string) => parts(b.asked.find(a => a.by === 'cases' && /Expected:\n- (\S+)/.exec(a.text.slice(a.text.indexOf('=== THE STEP ===')))?.[1] === file)!.text);
		assert.deepStrictEqual({
			own: tests('a.txt'), whileItIsMade: tests('b.txt'), whenItIsDone: tests('new.txt'), otherTask: tests('c.txt'), judge: parts(b.readBy('judge', 0)), worker: b.readBy('T1', 1).includes(`call it so):\n- ${call}`), nextWorker: parts(b.readBy('T2', 0))
		}, {
			own: ['THE STEP'], whileItIsMade: ['WHAT IS DONE BEFORE THIS STEP'], whenItIsDone: ['HOW WHAT IS THERE ALREADY IS CALLED'], otherTask: ['HOW WHAT IS THERE ALREADY IS CALLED'],
			judge: ['THE TASK AND THE STEP'], worker: true, nextWorker: ['HOW WHAT IS THERE ALREADY IS CALLED']
		});
	});

	test('before its step is tested, the worker hears once of a call without an import and of code nobody looked at that uses what is different', async () => {
		const files = { 'a.txt': 'white', 'src/dates.js': 'function days(b) {\n	return [b];\n}\nmodule.exports = { days };', 'src/list.js': `const { days } = require('./dates');\nshow(days(1));`, 'src/other.js': `const { days } = require('./dates');\ndays(2);` };
		const run = async (report: WorkTurn, ...look: WorkTurn[]) => {
			const b = bench(files, {
				planner: () => planOf([{ title: 'Write all', done_when: ['a.txt says red'], changes: ['a.txt', 'src/dates.js'] }]), cases: byLine,
				work: { T1: [...look, act(write('src/dates.js', 'function days(b) {\n	return [b, b];\n}\nmodule.exports = { days };')), act(write('src/new.js', `const { x } = require('./dates');\ndays(3);`)), act(write('a.txt', 'red')), report, report, say('It is red.')] }
			}, { usersOf: async paths => paths.includes('src/dates.js') ? ['src/list.js', 'src/other.js', 'src/new.js'] : [] });
			assert.strictEqual((await b.run()).stopReason, 'done', b.story().join('\n'));
			assert.strictEqual(b.story('attempt').length, 1, b.story().join('\n'));
			return b.readBy('T1', 4 + look.length);
		};
		const lacks = '- src/new.js calls days(), which src/dates.js has, but it does not import it';
		const uses = (file: string, line: string) => `- src/${file} uses days() of src/dates.js, which is different now, and nobody has looked at it yet:\n    2: ${line}`;
		const [tool, text, looked] = [await run(act({ name: 'submit_step_result', args: { result: 'red', self_test: [] } })), await run(say('It is red.')), await run(say('It is red.'), act(read('src/list.js')))];
		assert.deepStrictEqual([tool, text].map(t => [t.includes(lacks), t.includes(uses('list.js', 'show(days(1));')), t.includes(uses('other.js', 'days(2);'))]), [[true, true, true], [true, true, true]], tool);
		assert.deepStrictEqual([tool.includes('Then call submit_step_result again.'), text.includes('Then give your report again.'), looked.includes('src/list.js uses'), looked.includes('src/other.js uses')], [true, true, false, true]);
	});

	const runs = (command: string) => ({ name: RUN_COMMAND_TOOL, args: { command } });
	const build = runs('npm run build');
	/** A project that is built: `npm run build` copies a.js to out/a.js, and that is what the tests try. */
	const built = (work: readonly WorkTurn[], script: Partial<IScript> = {}, over: Partial<IJobHost> = {}) => {
		const tools = ['read_file', 'write_file', RUN_COMMAND_TOOL].map(tool);
		const b = bench({ 'a.js': 'blue', 'out/a.js': 'blue' }, {
			planner: () => planOf([{ title: 'Make it red', done_when: ['it is red'], changes: ['a.js'] }]), cases: () => ({ cases: [proof('it is red', 'has out/a.js red')] }), ...script, work: { T1: work }
		}, { loop: { systemPrompt: 'THE WORKER', effort: 'default', tools }, changes: call => call.name === 'write_file' || (call.name === RUN_COMMAND_TOOL && !call.args.background_id) ? 'files' : undefined, ...over });
		const { invoke } = b;
		b.invoke = call => {
			if (call.name !== RUN_COMMAND_TOOL) {
				return invoke.call(b, call);
			}
			if (call.args.command === build.args.command) {
				b.save('out/a.js', b.files.get('a.js'));
			}
			return { text: JSON.stringify({ success: true, status: 'succeeded', exit_code: 0, stdout: 'done' }) };
		};
		return b;
	};

	test('AI-28: a report about work that is newer than the built program: it is built first, and only then tested (once: it may be right that nothing has to be built)', async () => {
		const b = built([act(build), act(write('a.js', 'red')), say('It is red.'), act(build), say('It is red.')]);
		await b.run();
		assert.match(b.readBy('T1', 3), /a\.js changed after the program was built the last time \(npm run build\)[^]* Then give your report again\.$/);
		assert.deepStrictEqual([b.store.job.end?.state, b.story('attempt', 'judge'), b.commands], ['done', ['attempt T1/S1#1 first', 'rule: continue, progress'], ['has out/a.js red', 'has out/a.js red']]);

		// (it does not build: then it is tested as it is, and the Judge knows that the old program failed)
		const c = built([act(build), act(write('a.js', 'red')), say('It is red.'), say('It is red.'), act(build), say('It is red.')], { judge: () => judged('retry', { next: 'Build it' }) });
		await c.run();
		assert.match(c.readBy('judge'), /=== THE BUILT PROGRAM IS NOT THE WORK AS IT IS NOW ===\na\.js changed after the last build \(npm run build\)\./);
		assert.deepStrictEqual([c.store.job.end?.state, c.count('T1'), c.count('judge')], ['done', 6, 1]);
	});

	test('AI-34: a test builds the program and the build stops in the middle: the other tests come after it and say so, the Judge reads it, and it is built before the next test', async () => {
		const line = 'npm run build && has out/a.js red';
		let builds = 0;
		const b = built([act(write('a.js', 'red')), say('It is red.'), say('It is red now.'), act(build), say('It is built.')], {
			planner: () => planOf([{ title: 'Make it red', done_when: ['it is red', 'it is there'], changes: ['a.js'] }]),
			cases: () => ({ cases: [proof('it is there', 'has out/a.js e'), proof('it is there', 'grep -q e out/a.js'), proof('it is red', line)] }), judge: () => judged('retry', { next: 'Look at the build' })
		}, {
			runCheck: async command => {
				b.commands.push(command);
				if (command !== line) {
					return { exitCode: 0, output: 'ok', changed: [], ms: 1 };
				}
				const done = b.files.get('a.js') !== 'red' || ++builds > 1;
				b.save('out/a.js', done ? b.files.get('a.js') : 'half');
				return { exitCode: b.files.get('out/a.js') === 'red' ? 0 : 1, output: done ? 'done' : 'killed', changed: [], built: ['out/a.js'], build: done ? 'done' : 'half', ms: 1 };
			}
		});
		await b.run();
		assert.deepStrictEqual([b.store.job.end?.state, b.commands.slice(3), b.files.get('out/a.js')], ['done', [line, 'has out/a.js e', 'grep -q e out/a.js', line, 'has out/a.js e', 'grep -q e out/a.js'], 'red'], b.story().join('\n'));
		assert.match(b.readBy('judge'), /=== THE BUILT PROGRAM IS NOT THE WORK AS IT IS NOW ===\nThe last build was in a test \(npm run build && has out\/a\.js red\) and did not surely run to its end/);
		assert.strictEqual(b.readBy('judge').split('when this one uses the built program, that may be part old, part new').length, 3, 'also a test that only reads');
		assert.match(b.readBy('T1', 3), /^The last build was in a test .* Build it now and make sure that the build ends without an error/);
	});

	test('AI-31: after a way was given up something may be run to find out why, before there is a new plan', async () => {
		const step = (title: string) => ({ title, why: 'It is needed', expected: ['it is red'], files: ['a.js'], called_like: [] });
		const b = built([
			act(plan(step('Paint it'))), act(build), act(write('a.js', 'green')), act(build), say('It is painted.'),
			act(runs('node paint.js')), act(runs('node try.js')), act(write('a.js', 'red')), act({ name: 'submit_plan', args: { steps: [step('Write it anew')], differs: 'It is written anew: the paint was green' } }), act(write('a.js', 'red')), act(build), say('It is red.')
		], { planner: () => planOf([{ title: 'Make it red', done_when: ['it is red'], changes: ['a.js'], size: 'large' }]), judge: () => judged('replan', { next: 'Write it anew', why: 'Painting does not work' }) });
		const { invoke } = b;
		b.invoke = call => {
			if (call.args.command !== 'node paint.js') {
				return invoke.call(b, call);
			}
			b.save('a.js', 'blue');
			return { text: JSON.stringify({ success: true, status: 'succeeded', exit_code: 0, stdout: 'it paints blue' }), changedFiles: ['a.js'] };
		};
		await b.run();
		const replies = [6, 7, 8].map(n => b.readBy('T1', n));
		assert.match(replies[0], /it paints blue[^]*This changed a\.js\. There is no plan yet, so nothing is changed: it was put back\./);
		assert.match(replies[1], /"stdout":"done"\}$/);
		assert.match(replies[2], /Not run yet: this changes something, and there is no plan\./);
		assert.deepStrictEqual([b.store.job.end?.state, b.files.get('a.js'), b.store.job.tasks[0].plans.length], ['done', 'red', 2]);
	});

	test('AI-31: what a look for the cause changed goes back also when it was stopped, or ran in the background, looked at or not', async () => {
		const step = (title: string) => ({ title, why: 'It is needed', expected: ['it is red'], files: ['a.js'], called_like: [] });
		const look = async (calls: readonly IAgentToolCall['args'][], stopAt?: string) => {
			const b = built([
				act(plan(step('Paint it'))), act(build), act(write('a.js', 'green')), act(build), say('It is painted.'),
				...calls.map(args => act({ name: RUN_COMMAND_TOOL, args })), act({ name: 'submit_plan', args: { steps: [step('Write it anew')], differs: 'It is written anew: the paint was green' } }), act(write('a.js', 'red')), act(build), say('It is red.')
			], { planner: () => planOf([{ title: 'Make it red', done_when: ['it is red'], changes: ['a.js'], size: 'large' }]), judge: () => judged('replan', { next: 'Write it anew', why: 'Painting does not work' }) });
			const { invoke } = b;
			const seen: (string | undefined)[] = [];
			const ended: string[] = [];
			b.invoke = call => {
				const { command, background, background_id: id } = call.args;
				if (command !== 'node paint.js' && !id) {
					return invoke.call(b, call);
				}
				b.save('a.js', 'pink');
				if (stopAt !== undefined && command === stopAt) {
					b.stop.cancel();
				}
				if (id) {
					ended.push(`${id} ${call.args.stop ? 'stopped' : 'looked at'}`);
				}
				return { text: JSON.stringify({ success: true, status: background ? 'running' : 'succeeded', ...(background ? { background_id: 'bg1' } : { exit_code: 0 }), stdout: 'it paints pink' }, undefined, 2), ...(background ? {} : { changedFiles: ['a.js'] }) };
			};
			disposables.add(b.store.onDidAdd(e => { if (e.e === 'plan') { seen.push(b.files.get('a.js')); } }));
			await b.run();
			told.push(b.readBy('T1').includes('What still ran in the background to find the cause was stopped (bg1), and what it changed was put back (a.js).'));
			return [b.store.job.end?.state, b.files.get('a.js'), ...seen, ...ended];
		};
		const told: boolean[] = [];
		assert.deepStrictEqual({
			stopped: await look([{ command: 'node paint.js' }], 'node paint.js'),
			inBackground: await look([{ command: 'node paint.js', background: true }, { background_id: 'bg1' }]),
			neverLookedAt: await look([{ command: 'node paint.js', background: true }]),
			stoppedInBackground: await look([{ command: 'node paint.js', background: true }], 'node paint.js')
		}, {
			stopped: ['stopped', 'green', 'blue'], inBackground: ['done', 'red', 'blue', 'green', 'bg1 looked at'],
			neverLookedAt: ['done', 'red', 'blue', 'green', 'bg1 stopped'], stoppedInBackground: ['stopped', 'green', 'blue', 'bg1 stopped']
		});
		assert.deepStrictEqual(told, [false, false, true, false]);
	});

	test('a plan that makes new code and does not say how it is called comes back once', async () => {
		const step = (calledLike: unknown) => ({ title: 'Write it', why: 'It is needed', expected: ['a.txt says red'], files: ['a.txt', '`lib/sum.js` (new)', 'lib/sum.test.js'], called_like: calledLike });
		const run = async (second: unknown) => {
			const b = bench({ 'a.txt': 'white' }, {
				planner: () => planOf([{ title: 'Write all', done_when: ['a.txt says red'], changes: ['a.txt'], size: 'large' }]), cases: byLine,
				work: { T1: [act(plan(step([]))), act(plan(step(second))), act(write('a.txt', 'red')), act({ name: 'submit_step_result', args: { result: 'red', self_test: [] } }), say('It is red.')] }
			});
			assert.strictEqual((await b.run()).stopReason, 'done', b.story().join('\n'));
			assert.ok(b.readBy('T1', 1).includes('- Step 1 makes lib/sum.js, and its "called_like" is empty.'), b.readBy('T1', 1));
			return b.store.job.tasks[0].steps.map(s => s.calledLike);
		};
		assert.deepStrictEqual([await run([{ call: 'sum([1, 2])', gives: 3 }]), await run([])], [[['{"call":"sum([1, 2])","gives":3}']], [undefined]]);
	});

	test('a small task that makes a new code file for the code of another task plans first: only then somebody says how it is called', async () => {
		const sizes = async (files: Record<string, string>, changes: string[], second: object) => {
			const b = bench(files, {
				planner: () => planOf([{ title: 'Write it', done_when: ['a.txt says red'], changes }, { title: 'Use it', done_when: ['b.txt says red'], changes: ['use.js'], needs: ['T1'], ...second }]), cases: byLine,
				work: { T1: [say('I do nothing.')], T2: [say('I do nothing.')] }, judge: () => judged('abort', { why: 'It is not wanted' })
			});
			await b.run();
			return b.store.events.flatMap(e => e.e === 'task' && e.by === 'plan' ? [e.size] : []).join(' ');
		};
		assert.deepStrictEqual({
			made: await sizes({}, ['sum.js'], {}), saidAsNew: await sizes({}, ['README.md', '`lib/sum.py` (new)'], {}), usedSomewhere: await sizes({}, ['sum.js'], { changes: ['unknown'] }),
			thereAlready: await sizes({ 'sum.js': 'x' }, ['sum.js'], {}), notUsed: await sizes({}, ['sum.js'], { needs: [] }), noCode: await sizes({}, ['README.md'], {}),
			forAText: await sizes({}, ['sum.js'], { changes: ['README.md'] }), forAnAnswer: await sizes({}, ['sum.js'], { output: 'answer', changes: [] })
		}, { made: 'large small', saidAsNew: 'large small', usedSomewhere: 'large small', thereAlready: 'small small', notUsed: 'small small', noCode: 'small small', forAText: 'small small', forAnAnswer: 'small small' });
	});

	test('the tests of the next step are still being written when it begins: it waits for them, they are not asked for twice', async () => {
		const files = ['a.txt', 'b.txt', 'c.txt'];
		let calls = 0;
		const b: EngineBench = bench({ 'a.txt': 'white', 'b.txt': 'white', 'c.txt': 'white' }, {
			planner: () => planOf([{ title: 'Write all', done_when: files.map(f => `${f} says red`), changes: files, size: 'large' }]), cases: byLine,
			work: {
				T1: [act(plan(...files.map(f => ({ title: `Write ${f}`, why: 'It is needed', expected: [`${f} says red`], files: [f] })))),
				...files.flatMap(f => [act(write(f, 'red')), act({ name: 'submit_step_result', args: { result: `${f} is red`, self_test: [] } })]), say('All are red.')]
			}
		}, {
			transport: {
				request: async (o, t) => {
					if (String(o.data).includes('THE STEP ===\\nWrite b.txt') && String(o.data).includes('Write the test cases now')) {
						calls++;
						await new Promise<void>(done => disposables.add(b.store.onDidAdd(e => { if (e.e === 'attempt' && e.on === 'T1/S2') { setTimeout(done, 20); } })));
						if (t.isCancellationRequested) {
							throw new Error('Canceled');
						}
					}
					return b.server.request(o, t);
				}
			}
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, calls, b.count('cases'), b.store.events.filter(e => e.e === 'use' && e.error).length], ['done', 1, 3, 0], b.story().join('\n'));
	});

	test('a test of a file that does not say what must be in it: the file is read, that it is there proves nothing', async () => {
		const b = bench({ 'a.txt': 'blue' }, { cases: () => ({ cases: [{ covers: 'a.txt says red', what: 'The color is there', kind: 'new', how: 'file', file: 'a.txt', contains: '' }] }), work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } });
		assert.strictEqual((await b.run()).stopReason, 'done');
		assert.deepStrictEqual([b.story('case')[0], b.store.job.tasks[0].steps[0].cases[0].what, b.count('check') > 0], ['case T1/S1/C1 new look by verifier', 'a.txt: The color is there', true]);
	});

	test('a point of a change that asks something of the answer: the Verifier reads what the worker says', async () => {
		const said = 'The rule was missing. It is red now.';
		const b = bench({ 'a.txt': 'blue' }, {
			planner: () => planOf([{ title: 'Make it red', done_when: ['a.txt says red', 'the answer names the fault'], changes: ['a.txt'] }]),
			cases: () => ({ cases: [proof('a.txt says red', 'has a.txt red'), { covers: 'the answer names the fault', what: 'The answer names the fault', kind: 'new', how: 'look' }] }),
			check: user => ({ results: [...user.matchAll(/^(C\d+): /gm)].map(m => ({ id: m[1], got: 'pass', why: 'It says so', evidence: 'The rule was missing' })), false_claim: '', wrong_language: false }),
			work: { T1: [act(write('a.txt', 'red')), say(said)] }
		});
		const r = await b.run();
		assert.ok(b.readBy('check', 0).includes(`it proves nothing) ===\n${said}`), b.readBy('check', 0));
		assert.deepStrictEqual([r.stopReason, r.finalText, b.story('got').filter(l => l.includes('C2'))], ['done', said, ['got T1/S1/C2 pass']]);
	});

	test('tests that are still being written for a step that never begins: the call ends with the work', async () => {
		let open = 0;
		const b: EngineBench = bench({ 'a.txt': 'white', 'b.txt': 'white' }, {
			planner: () => planOf([{ title: 'Write both', done_when: ['a.txt says red', 'b.txt says red'], changes: ['a.txt', 'b.txt'], size: 'large' }]), cases: byLine,
			judge: () => judged('abort', { why: 'It cannot be done' }),
			work: { T1: [act(plan(...['a.txt', 'b.txt'].map(f => ({ title: `Write ${f}`, why: 'It is needed', expected: [`${f} says red`], files: [f] })))), act(write('a.txt', 'green')), act({ name: 'submit_step_result', args: { result: 'It is green', self_test: [] } })] }
		}, {
			transport: {
				request: async (o, t) => {
					if (String(o.data).includes('THE STEP ===\\nWrite b.txt')) {
						open++;
						await new Promise<void>(ended => disposables.add(t.onCancellationRequested(() => ended())));
						open--;
						throw new Error('Canceled');
					}
					return b.server.request(o, t);
				}
			}
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason === 'done', open, b.store.events.filter(e => e.e === 'use' && e.on === 'T1/S2').map(e => e.e === 'use' && e.error)], [false, 0, ['stopped']], b.story().join('\n'));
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
		assert.deepStrictEqual(callsOf(b).filter(c => c.startsWith('T1 ')), ['T1 0 split_task ok'], 'the split is a call one can look at');
	});

	test('the list of all calls has the calls of the engine too: the plan, a call nobody can read, one that is not allowed', async () => {
		const b = bench({ 'a.txt': 'white' }, {
			planner: () => planOf([{ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'], size: 'large' }]), cases: byLine,
			work: { T1: [act(read('a.txt')), act(write('a.txt', 'early')), act(plan(step('Paint a.txt', 'a.txt says red'))), act(write('a.txt', 'red')), say('It is red.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, callsOf(b), b.files.get('a.txt')], ['done', ['T1 0 read_file ok', 'T1 0 write_file blocked', 'T1 0 submit_plan ok', 'T1/S1 1 write_file ok'], 'red'], b.story().join('\n'));
		assert.deepStrictEqual(b.store.events.filter(e => e.e === 'action' && e.state !== 'running').map(e => e.e === 'action' && e.no), [1, 2, 3, 4], 'each one once, no number is missing');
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
		const calls = b.store.events.filter(e => e.e === 'action' && e.state !== 'running').map(e => e.e === 'action' && [e.no, e.tool, e.state]);
		assert.deepStrictEqual(calls, [[1, 'write_file', 'ok'], [2, 'answer', 'ok'], [3, 'write_file', 'ok'], [4, 'answer', 'ok']], 'each answer is a call one can look at');
	});

	test('the worker is told the tool that is really there for "I cannot go on"', async () => {
		const rules = async (cannotTool?: string) => {
			let system = '';
			const b: EngineBench = bench({ 'a.txt': 'blue' }, { work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } }, {
				options: { maxWorkers: 1, verifyAnswersByReading: false, ...(cannotTool ? { cannotTool } : {}) },
				transport: { request: (o, t) => { system ||= String(o.data).includes('HOW THIS WORK IS DONE') ? String(o.data) : ''; return b.server.request(o, t); } }
			});
			await b.run();
			return ['report_blocked', 'give_up'].filter(t => system.includes(t));
		};
		assert.deepStrictEqual([await rules(), await rules('give_up')], [['report_blocked'], ['give_up']]);
	});

	test('a worker that says nothing, also after it was asked: the user reads that, not that it repeated itself', async () => {
		const b = bench({ 'a.txt': 'blue' }, { work: { T1: Array.from({ length: 60 }, (_, i) => i % 3 ? say('') : act({ name: 'read_file', args: { path: 'a.txt' } })) }, judge: () => judged('retry') }, { options: { maxWorkers: 1, verifyAnswersByReading: false, writesStuckAnswer: true } });
		const r = await b.run();
		assert.ok(b.readBy('judge').includes('the worker stopped without an answer, also after it was asked to go on') && !b.readBy('judge').includes('only repeated what was already there'), b.readBy('judge'));
		assert.deepStrictEqual([r.stopReason, r.emptyAnswer], ['no_progress', true], b.story().slice(-10).join('\n'));
	});

	test('a key in the words of the provider is nowhere in the job', async () => {
		const refused = VSBuffer.fromString('{"error":{"message":"Incorrect API key provided: sk-proj-12345678"}}');
		const b: EngineBench = bench({ 'a.txt': 'blue' }, { work: {} }, {
			mask: t => t.replace(/sk-[\w-]+/g, '(key)'), maskSecrets: t => t.replace(/sk-[\w-]+/g, '(key)'),
			transport: { request: async (o, t) => String(o.data).includes('HOW THIS WORK IS DONE') ? { res: { statusCode: 401, headers: {} }, stream: bufferToStream(refused) } : b.server.request(o, t) }
		});
		const r = await b.run();
		assert.ok(r.error?.includes('Incorrect API key provided: (key)'), r.error);
		assert.ok(!JSON.stringify([b.store.events, r]).includes('sk-proj'), b.story().join('\n'));
	});

	test('the form the card asks for, given as a text: it is taken when it fits, else the worker is asked for it', async () => {
		const card = (...turns: WorkTurn[]) => bench({ 'a.txt': 'blue' }, { work: { T1: [act(write('a.txt', 'red')), ...turns] } }, { options: { maxWorkers: 1, verifyAnswersByReading: false, answerTool: 'answer' } });
		const fits = card(say('```json\n{ "word": "red" }\n```'));
		assert.deepStrictEqual([(await fits.run()).answer, fits.count('T1')], [{ word: 'red' }, 2]);
		const asked = card(say('It is red now.'), act({ name: 'answer', args: { answer: { word: 'red' } } }));
		assert.deepStrictEqual([(await asked.run()).answer, asked.readBy('T1', 2).includes('Give it by calling answer.')], [{ word: 'red' }, true]);
		// it never comes in that form: the run still ends
		const never = card(...Array.from({ length: 9 }, () => say('It is red now.')));
		const r = await never.run();
		assert.deepStrictEqual([r.answer, r.finalText.includes('It is red now.'), never.count('T1') < 9], [undefined, true, true]);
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

		const gone = bench({}, { work: { T1: [] } }, { transport: { request: async () => ({ res: { statusCode: 401, headers: {} }, stream: bufferToStream(VSBuffer.fromString('{"error":{"message":"bad key"}}')) }) } as IJobHost['transport'] });
		const g = await gone.run();
		assert.deepStrictEqual([g.stopReason, gone.story('end')], ['error', ['end error']], gone.story().join('\n'));
		assert.ok(g.error?.includes('bad key'), g.error);
	});
});
