/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { act, EngineBench, IScript, proof, read, say, WorkTurn, write } from './engineBench.js';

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

	async function run(work: WorkTurn[], script: Partial<IScript>) {
		const b: EngineBench = disposables.add(new EngineBench({ 'a.txt': 'white' }, { planner, cases, work: { T1: work }, ...script }));
		const r = await b.run();
		return { b, r, story: b.story('judge') };
	}

	test('a test that never gives a result: the program says "go on" once, the Judge at most twice more, then the way changes', async () => {
		const asked: string[] = [];
		const { b, story } = await run([...looks(5), say('It is red.')], {
			// (a Judge that would go on for ever)
			judge: user => { asked.push(user); return judge(/^- continue:/m.test(user) ? 'continue' : 'retry', { next: `Close the window, idea ${asked.length}` }); }
		});
		assert.deepStrictEqual(story.slice(0, 5), ['rule: continue, partial', 'judge: continue, none', 'judge: continue, stagnation', 'judge: retry, stagnation', 'judge: retry, stagnation'], b.story().join('\n'));
		const fact = (n: number) => /No result again: C2[^,]*, (\d+) times in a row \(It was stopped after \d+ seconds/.exec(asked[n])?.[1];
		assert.deepStrictEqual([fact(0), fact(1), fact(2)], ['2', '3', '4']);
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

	test('all tests passed, it was told to finish, and it only goes on reading: the step is taken', async () => {
		const { b, story } = await run([act(write('a.txt', 'red')), ...Array.from({ length: 79 }, () => act(read('a.txt'))), say('It is red.')], { cases: () => ({ cases: [proof(DONE, 'has a.txt red'), proof(SEEN, 'lacks a.txt white')] }) });
		assert.deepStrictEqual([story, b.store.job.tasks[0].steps[0].state, b.count('judge')], [['rule: continue, progress', 'rule: continue, progress'], 'accepted', 0], b.story().join('\n'));
	});
});
