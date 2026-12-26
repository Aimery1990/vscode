/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { PLAN_NOW } from '../../../common/orchestration/workerText.js';
import { act, EngineBench, IScript, planOf, proof, read, say, WorkTurn, write } from './engineBench.js';

/*
 * AI-36: when a long piece of work is looked at in between. (Seen in a real run: 86 looks that nobody asked for, one every 5
 * to 21 turns, because each turn sends the whole conversation and that was long; four hours of tests.)
 */
suite('AI-36 long work', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const reads = (n: number): WorkTurn[] => Array.from({ length: n }, () => act(read('a.txt')));

	async function run(work: WorkTurn[], script: Partial<IScript> = {}) {
		const b: EngineBench = disposables.add(new EngineBench({ 'a.txt': 'white' }, { cases: () => ({ cases: [proof('a.txt says red', 'has a.txt red')] }), work: { T1: work }, ...script }));
		// (a whole conversation in every turn, as a model with much room sends it)
		b.input = 1_000_000;
		await b.run();
		return b;
	}
	const reports = (b: EngineBench) => b.store.events.flatMap(e => e.e === 'report' ? [`${e.by} ${e.n}`] : e.e === 'got' && e.id.endsWith('C1') ? [e.got] : []);

	test('the length of the conversation is no reason for a look: 39 turns of a million tokens each go on without one', async () => {
		assert.deepStrictEqual(reports(await run([act(write('a.txt', 'red')), ...reads(38), say('It is red.')])), ['text 1', 'pass']);
	});

	test('40 turns without a report are: the work is tested and goes on, and the next look comes after 40 more', async () => {
		assert.deepStrictEqual(reports(await run([act(write('a.txt', 'red')), ...reads(39), say('It is red.')])), ['checkpoint 1', 'pass', 'text 2', 'pass']);
		const b = await run([...reads(40), act(write('a.txt', 'red')), ...reads(39), say('It is red.')]);
		assert.deepStrictEqual(reports(b), ['checkpoint 1', 'checkpoint 2', 'pass', 'text 3', 'pass']);
	});

	test('who reads for the plan is told to make it after 40 turns, not because the files are long', async () => {
		const planner = () => planOf([{ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'], size: 'large' }]);
		const plan = act({ name: 'submit_plan', args: { steps: [{ title: 'Paint a.txt', why: 'It is asked for', expected: ['a.txt says red'], files: [], gives: [] }] } });
		const told = async (n: number) => {
			const b = await run([...reads(n), plan, act(write('a.txt', 'red')), say('It is red.')], { planner });
			return [b.readBy('T1').includes(PLAN_NOW), b.files.get('a.txt'), b.store.job.tasks[0].state];
		};
		assert.deepStrictEqual([await told(39), await told(40)], [[false, 'red', 'completed'], [true, 'red', 'completed']]);
	});
});
