/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IJobHost } from '../../../browser/orchestration/jobHost.js';
import { act, EngineBench, IScript, planOf, proof, read, say, WorkTurn, write } from './engineBench.js';

/*
 * AI-37: "go on" is only said while something moves. (Seen in a real run: three tests of a step ran out of time at eleven
 * looks. Nothing had failed, so the program itself said "go on" at eight of them, and the step went round for hours.)
 */
suite('AI-37 going on only while something moves', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const DONE = 'a.txt says red', SEEN = 'the window shows it';
	const cases = () => ({ cases: [proof(DONE, 'has a.txt red'), proof(SEEN, 'hangs a.txt red')] });
	const planner = () => ({ goal: 'g', requirements: [{ title: 'Red', done_when: [DONE, SEEN] }], tasks: [{ title: 'Make it red', done_when: [DONE, SEEN], changes: ['a.txt'], serves: [1] }] });
	/** So many looks: at each the file was changed a little. */
	const looks = (n: number, from = 0): WorkTurn[] => Array.from({ length: n * 40 }, (_, i) => act(i % 40 ? read('a.txt') : write('a.txt', `red ${from + i / 40}`)));
	const judge = (decision: string, more: object = {}) => ({ causes: ['executor: the window never opens'], progress: 'none', decision, why: 'It never ends', evidence: ['C2'], next: 'Close the window at the end', wrong_cases: [], expected: [], keep: true, question: '', ...more });

	let b0: EngineBench;
	/** This command fails before the work, never ends on work that is red, and passes at last. */
	const slow = (hangs: string): Partial<IJobHost> => ({
		runCheck: async command => {
			const text = b0.files.get('a.txt')!;
			const timedOut = text.includes('red') && !text.includes('at last');
			return command === hangs ? { exitCode: timedOut ? 124 : text.includes('red') ? 0 : 1, output: 'waiting', timedOut, changed: [], ms: 1 } : { ...b0['runCheck'](command), ms: 1 };
		}
	});
	/** What a test gave at each check; `left`: it was not run again. */
	const got = (b: EngineBench, id: string) => b.store.events.flatMap(e => e.e === 'got' && e.id === `T1/S1/${id}` ? [e.why?.startsWith('Not run again') ? 'left' : e.got] : []);

	async function run(work: WorkTurn[], script: Partial<IScript>, over: Partial<IJobHost> = {}) {
		const b: EngineBench = b0 = disposables.add(new EngineBench({ 'a.txt': 'white' }, { planner, cases, work: { T1: work }, ...script }, over));
		const r = await b.run();
		return { b, r, story: b.story('judge') };
	}

	test('a test that never gives a result: the program says "go on" once, the Judge at most twice more, then its "go on" takes the step', async () => {
		const asked: string[] = [];
		const { b, r, story } = await run([...looks(4), say('It is red.')], {
			// (a Judge that would go on for ever)
			judge: user => { asked.push(user); return judge(/^- continue:/m.test(user) ? 'continue' : 'retry', { next: `Close the window, idea ${asked.length}` }); }
		});
		assert.deepStrictEqual(story, ['rule: continue, partial', 'judge: continue, none', 'judge: continue, stagnation', 'judge: continue, stagnation'], b.story().join('\n'));
		const fact = (n: number) => /No result again: C2[^,]*, (\d+) times in a row \(It was stopped after \d+ seconds\)(, so it was not run at this look)?/.exec(asked[n])?.slice(1);
		assert.deepStrictEqual([fact(0), fact(1), fact(2)], [['2', undefined], ['2', ', so it was not run at this look'], ['3', undefined]]);
		const means = (n: number) => /^- continue: (.*)$/m.exec(asked[n])?.[1];
		assert.deepStrictEqual([means(0), means(1), means(2)], ['go on working in the same way', 'go on working in the same way', 'the step is taken now as it is, and the user reads what was not checked']);
		// at the first two looks, and at the last one, where the step is taken: never on what an earlier look said
		assert.deepStrictEqual(got(b, 'C2'), ['not_run', 'not_run', 'left', 'not_run'], b.story().join('\n'));
		const [task] = b.store.job.tasks;
		assert.deepStrictEqual([r.stopReason, task.state, task.steps.length, task.steps[0].state, /^Not checked: the window shows it .*It was stopped after 120 seconds/.test(task.steps[0].stateWhy ?? '')], ['done', 'completed', 1, 'unproven', true], task.steps[0].stateWhy);
		assert.ok(asked[1].includes('now: NOT RUN (Not run again at this look: it gave no result 2 times in a row (It was stopped after 120 seconds). It runs when the step is reported)'), asked[1]);
	});

	test('what was left out at looks runs when the step is reported, also when nothing was changed since', async () => {
		const { b, r } = await run([...looks(3), ...Array.from({ length: 3 }, () => act(read('a.txt'))), say('It is red.')], { judge: user => judge(/^- continue:/m.test(user) ? 'continue' : 'retry') });
		assert.deepStrictEqual([r.stopReason, got(b, 'C2'), got(b, 'C1')], ['done', ['not_run', 'not_run', 'left', 'not_run'], ['pass', 'pass', 'pass', 'pass']], b.story().join('\n'));
		assert.strictEqual(b.commands.filter(c => c.startsWith('hangs')).length, 4, b.commands.join('\n'));
		assert.match(b.store.job.tasks[0].steps[0].stateWhy ?? '', /^Not checked: .*It was stopped after 120 seconds/);
	});

	test('a correction is seen at the first look after the work was sent back', async () => {
		let asks = 0;
		const { b, r } = await run([...looks(3), act(write('a.txt', 'red at last')), ...Array.from({ length: 39 }, () => act(read('a.txt'))), say('It is red.')], { judge: () => judge(asks++ ? 'retry' : 'continue') }, slow('hangs a.txt red'));
		assert.deepStrictEqual([r.stopReason, b.store.job.tasks[0].steps[0].state, got(b, 'C2')], ['done', 'accepted', ['not_run', 'not_run', 'left', 'pass', 'pass']], b.story().join('\n'));
	});

	test('a test that builds the program always runs, or the others would try the old one', async () => {
		const builds = 'npm run compile && has a.txt red';
		const { b } = await run([...looks(4), say('It is red.')], { cases: () => ({ cases: [proof(DONE, 'has a.txt red'), proof(SEEN, builds)] }), judge: user => judge(/^- continue:/m.test(user) ? 'continue' : 'retry') }, slow(builds));
		assert.deepStrictEqual(got(b, 'C2').slice(0, 4), ['not_run', 'not_run', 'not_run', 'not_run'], b.story().join('\n'));
	});

	test('the test can be looked at in another way: it is written anew, and the step ends', async () => {
		const corrected = { covers: SEEN, what: 'The file shows it', kind: 'new', how: 'command', command: 'has a.txt red', replaces: 'C2' };
		const { b, r, story } = await run([...looks(3), say('It is red.')], {
			cases: user => user.includes('WRONG') || user.includes('wrong') && user.includes('It takes too long') ? { cases: [corrected] } : cases(),
			judge: () => judge('revise', { causes: ['verifier: It takes too long'], wrong_cases: [{ id: 'C2', why: 'It takes too long', quote: '' }] })
		});
		assert.deepStrictEqual([r.stopReason, story, b.store.job.tasks[0].state], ['done', ['rule: continue, partial', 'judge: revise, none', 'rule: continue, progress', 'rule: continue, progress'], 'completed'], b.story().join('\n'));
	});

	test('nobody can test it here: it is told to finish, the step is taken, and the user reads what was not checked', async () => {
		const { b, r, story } = await run([...looks(2), say('It is red.')], { judge: () => judge('retry', { causes: ['environment: no window can open here'], next: 'Finish it and report' }) });
		const [step] = b.store.job.tasks[0].steps;
		assert.deepStrictEqual([r.stopReason, story, step.state, /^Not checked: .*It was stopped after/.test(step.stateWhy ?? '')], ['done', ['rule: continue, partial', 'judge: retry, none', 'rule: continue, stagnation'], 'unproven', true], b.story().join('\n'));
	});

	// ----- what an independent look at the first version of this rule found -----

	const reads = (n: number) => Array.from({ length: n }, () => act(read('a.txt')));
	const only = () => planOf([{ title: 'Make it red', done_when: [DONE], changes: ['a.txt'] }]);
	const ends = (b: EngineBench) => b.store.job.tasks.flatMap(t => [t.state, ...t.steps.map(s => `${s.id} ${s.state} ${s.attempts.length}`)]);

	test('a command changed something that is no file: nothing is taken on what the tests said before it', async () => {
		// (the Executor stops the server the test asks; no file of the project changes)
		const b: EngineBench = disposables.add(new EngineBench({ 'a.txt': 'white', server: 'none' }, {
			cases: () => ({ cases: [proof('a.txt says red', 'has a.txt red && has server up')] }), judge: () => judge('retry'),
			work: { T1: [act(write('server', 'up')), act(write('a.txt', 'red')), ...reads(38), act(write('server', 'down')), ...reads(39), act(write('server', 'up')), say('It is red.')] }
		}, {
			worker: () => ({
				invokeTool: async call => { const r = b.invoke(call); return call.args.path === 'server' ? { text: 'Done.' } : r; },
				onEvent: () => { }, repeated: () => undefined, approachChanged: () => { }, bind: () => { }, readLast: () => [], dispose: () => { }
			}),
			changes: call => call.name === 'write_file' ? call.args.path === 'server' ? 'other' : 'files' : undefined
		}));
		await b.run();
		assert.deepStrictEqual([b.story('judge'), got(b, 'C1'), ends(b)], [['rule: continue, progress', 'judge: retry, regression', 'rule: continue, progress'], ['pass', 'fail', 'pass'], ['completed', 'T1/S1 accepted 3']], b.story().join('\n'));
	});

	test('a look after a report was sent back: the text of the report is no open test, so nobody is asked', async () => {
		const { b, story } = await run([act(write('a.txt', 'blue')), say('It is red.'), ...looks(1), say('It is red at last.')], { planner: only, cases: () => ({ cases: [proof(DONE, 'has a.txt red')] }), judge: () => judge('retry') });
		assert.deepStrictEqual([story, ends(b)], [['judge: retry, none', 'rule: continue, progress', 'rule: continue, progress'], ['completed', 'T1/S1 accepted 3']], b.story().join('\n'));
	});

	test('what waited because another test had failed is no test "without a result again"', async () => {
		const asked: string[] = [];
		const { b } = await run([act(write('a.txt', 'blue')), say('It is red.'), act(write('a.txt', 'green')), say('It is red now.'), act(write('a.txt', 'red')), say('It is red at last.')], {
			cases: () => ({ cases: [proof(DONE, 'has a.txt red'), { covers: SEEN, what: 'It looks red', kind: 'new', how: 'look' }] }), judge: user => { asked.push(...user.includes('=== THE TEST REPORT') ? [user] : []); return judge('retry', { evidence: ['C1'], next: `Write red, not ${asked.length > 1 ? 'green' : 'blue'}` }); }
		});
		assert.deepStrictEqual([asked.length, asked.map(a => a.includes('Not looked at: a test that runs failed first')), asked.map(a => a.includes('No result again'))], [2, [true, true], [false, false]], b.story().join('\n'));
	});

	test('a test of an earlier step that gives no result does not hold up the step after it', async () => {
		const steps = [{ title: 'A', why: 'x', expected: [DONE, SEEN], files: ['a.txt'] }, { title: 'B', why: 'x', expected: ['b.txt says red'], files: ['b.txt'] }];
		const { b, story } = await run([
			act({ name: 'submit_plan', args: { steps } }), act(write('a.txt', 'red')), act({ name: 'submit_step_result', args: { result: 'a is red' } }),
			...Array.from({ length: 80 }, (_, i) => act(i % 40 ? read('b.txt') : write('b.txt', `red ${i}`))), say('Both are red.')
		], {
			planner: () => planOf([{ title: 'Make both red', done_when: [DONE, SEEN, 'b.txt says red'], size: 'large' }]),
			cases: user => /=== THE STEP[^]*b\.txt says red/.test(user) && !/=== THE STEP[^=]*a\.txt says red/.test(user) ? { cases: [proof('b.txt says red', 'has b.txt red')] } : cases()
		});
		assert.deepStrictEqual([story, b.count('judge'), ends(b)[0], ends(b).slice(1).map(s => s.split(' ')[0])], [['rule: continue, partial', 'rule: continue, progress', 'rule: continue, progress'], 0, 'completed', ['T1/S1', 'T1/S2']], b.story().join('\n'));
	});

	test('long work that is right, with a test nobody can run: it is taken in the end and never given up for that test', async () => {
		const asked: string[] = [];
		const { b, r, story } = await run([...looks(4), say('It is red.')], { judge: user => { asked.push(user); return judge(/^- retry:/m.test(user) ? 'retry' : 'continue', { causes: ['environment: no window can open here'], next: `Still missing: part ${'abcdefgh'[asked.length]}. Then report the step` }); } });
		assert.deepStrictEqual([r.stopReason, story, ends(b), got(b, 'C2')], ['done', ['rule: continue, partial', 'judge: retry, none', 'judge: retry, stagnation', 'judge: continue, stagnation'], ['completed', 'T1/S1 unproven 4'], ['not_run', 'not_run', 'not_run', 'not_run']], b.story().join('\n'));
		assert.match(b.store.job.tasks[0].stateWhy ?? '', /^Not checked: the window shows it .*It was stopped after 120 seconds/);
	});

	test('the work is not finished at that look: the Judge sends it back, and it is not taken', async () => {
		let asks = 0;
		const { b, story } = await run([...looks(4), act(write('a.txt', 'red at last')), say('It is red.')], { judge: () => judge(asks++ < 2 ? 'continue' : 'retry', { next: 'The part that closes the window is missing: write it' }) }, slow('hangs a.txt red'));
		assert.deepStrictEqual([story, ends(b)], [['rule: continue, partial', 'judge: continue, none', 'judge: continue, stagnation', 'judge: retry, stagnation', 'rule: continue, progress'], ['completed', 'T1/S1 accepted 5']], b.story().join('\n'));
	});

	test('nothing at all can be tested: at the last look the Judge takes the step with "continue", and reads that this is what it does', async () => {
		const asked: string[] = [];
		const { b, r, story } = await run([...looks(4), say('It is red.')], {
			cases: () => ({ cases: [proof(SEEN, 'hangs a.txt red')] }), planner: () => planOf([{ title: 'Make it red', done_when: [SEEN], changes: ['a.txt'] }]),
			judge: user => { asked.push(user); return judge('continue', { why: 'Nobody can open a window here' }); }
		});
		const means = (n: number) => /^- continue: (.*)$/m.exec(asked[n])?.[1];
		assert.deepStrictEqual([r.stopReason, new Set(story), means(0), means(asked.length - 1), asked.at(-1)!.includes('Nobody can test it here: continue; the step is taken now as it is'), ends(b)[0], ends(b)[1].split(' ')[1]], [
			'done', new Set(['judge: continue, none', 'judge: continue, stagnation']), 'go on working in the same way', 'the step is taken now as it is, and the user reads what was not checked', true, 'completed', 'unproven'
		], b.story().join('\n'));
	});

	test('a correction that was made after "go on" is seen at the last look, and the step is taken as proven', async () => {
		const { b, story } = await run([...looks(2), ...Array.from({ length: 120 }, (_, i) => act(i % 40 ? read('a.txt') : write('a.txt', `red at last ${i}`))), say('It is red.')], { judge: () => judge('continue') }, slow('hangs a.txt red'));
		assert.deepStrictEqual([story, got(b, 'C2'), ends(b)], [['rule: continue, partial', 'judge: continue, none', 'judge: continue, stagnation', 'rule: continue, progress', 'rule: continue, progress'], ['not_run', 'not_run', 'left', 'pass', 'pass'], ['completed', 'T1/S1 accepted 5']], b.story().join('\n'));
	});

	test('the Executor falls silent after everything passed: the step is taken, whether it changes something each time or not', async () => {
		for (const each of [false, true]) {
			const { b, story } = await run([act(write('a.txt', 'red')), ...Array.from({ length: 8 }, (_, i) => i % 3 === 2 && each ? act(write('a.txt', `red ${i}`)) : say('')), say('It is red.')], { cases: () => ({ cases: [proof(DONE, 'has a.txt red'), proof(SEEN, 'lacks a.txt white')] }) });
			assert.deepStrictEqual([story, ends(b), b.count('judge')], [['rule: continue, progress', 'rule: continue, progress'], ['completed', 'T1/S1 accepted 2'], 0], b.story().join('\n'));
		}
	});

	test('a conversation that ended without a word: the next one begins with what was decided, as one attempt and not two', async () => {
		const { b } = await run([act(write('a.txt', 'blue')), say(''), say(''), act(write('a.txt', 'red')), say('It is red.')], { planner: only, cases: () => ({ cases: [proof(DONE, 'has a.txt red')] }), judge: () => judge('retry', { next: 'Write the word red' }) });
		assert.deepStrictEqual([b.story('attempt'), b.asked.filter(a => a.by === 'T1' && a.text.includes('Write the word red')).length > 0, ends(b)], [['attempt T1/S1#1 first', 'attempt T1/S1#2 retry'], true, ['completed', 'T1/S1 accepted 2']], b.story().join('\n'));
	});

	test('the Judge gives no usable reply: work of which nothing failed goes on, and is not sent another way', async () => {
		const { b, r } = await run([...looks(4), say('It is red.')], { judge: () => 'I cannot say.' });
		const said = b.store.events.flatMap(e => e.e === 'judge' ? [`${e.by} ${e.decision}${e.next ? `: ${e.next}` : ''}`] : []);
		assert.deepStrictEqual([r.stopReason, said, ends(b)], ['done', ['rule continue', 'program continue', 'program continue', 'program continue'], ['completed', 'T1/S1 unproven 4']], b.story().join('\n'));
	});

	test('all tests passed, it was told to finish, and it only goes on reading: the step is taken', async () => {
		const { b, story } = await run([act(write('a.txt', 'red')), ...Array.from({ length: 79 }, () => act(read('a.txt'))), say('It is red.')], { cases: () => ({ cases: [proof(DONE, 'has a.txt red'), proof(SEEN, 'lacks a.txt white')] }) });
		assert.deepStrictEqual([story, b.store.job.tasks[0].steps[0].state, b.count('judge')], [['rule: continue, progress', 'rule: continue, progress'], 'accepted', 0], b.story().join('\n'));
	});
});
