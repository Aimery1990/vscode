/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { JobEvent } from '../../../common/orchestration/jobModel.js';
import { PLAN_NOW, SUBMIT_STEP_TOOL } from '../../../common/orchestration/workerText.js';
import { act, EngineBench, IScript, planOf, proof, read, say, WorkTurn, write } from './engineBench.js';

/*
 * AI-36: when a long piece of work is looked at in between. (Seen in a real run: 86 looks that nobody asked for, one every 5
 * to 21 turns, because each turn sends the whole conversation and that was long; four hours of tests.)
 */
suite('AI-36 long work', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const reads = (n: number): WorkTurn[] => Array.from({ length: n }, () => act(read('a.txt')));

	function bench(work: WorkTurn[], script: Partial<IScript> = {}, before?: EngineBench) {
		const b: EngineBench = disposables.add(new EngineBench(before ? Object.fromEntries(before.files) : { 'a.txt': 'white', 'b.txt': 'white' }, { cases: () => ({ cases: [proof('a.txt says red', 'has a.txt red')] }), work: { T1: work }, ...script }, {}, before?.store.events));
		// (a whole conversation in every turn, as a model with much room sends it)
		b.input = 1_000_000;
		b.kept.push(...before?.kept ?? []);
		return b;
	}
	async function run(work: WorkTurn[], script?: Partial<IScript>, before?: EngineBench) {
		const b = bench(work, script, before);
		await b.run();
		return b;
	}
	/** Every report with the calls the worker had made by then, and what the test said. */
	const reports = (b: EngineBench) => b.store.events.flatMap((e, i, all) => e.e === 'report' ? [`${e.by} after ${all.slice(0, i).filter(x => x.e === 'action' && x.state !== 'running').length}`] : e.e === 'got' && e.id.endsWith('C1') ? [e.got] : []);

	test('the length of the conversation is no reason for a look: 39 turns of a million tokens each go on without one', async () => {
		assert.deepStrictEqual(reports(await run([act(write('a.txt', 'red')), ...reads(38), say('It is red.')])), ['text after 39', 'pass']);
	});

	test('AI-44: 200 turns without a report are: the work is tested and goes on; when all of it passed the next look comes after 40 more and takes it', async function () {
		// (900 turns: slow when six groups of tests run at once)
		this.timeout(30000);
		assert.deepStrictEqual(reports(await run([act(write('a.txt', 'red')), ...reads(198), say('It is red.')])), ['text after 199', 'pass']);
		assert.deepStrictEqual(reports(await run([act(write('a.txt', 'red')), ...reads(199), say('It is red.')])), ['checkpoint after 200', 'pass', 'text after 200', 'pass']);
		assert.deepStrictEqual(reports(await run([...reads(200), act(write('a.txt', 'red')), ...reads(245), say('It is red.')])), ['checkpoint after 200', 'checkpoint after 400', 'pass', 'checkpoint after 440', 'pass']);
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

	test('work that is stopped before the first look: Continue knows what it changed', async () => {
		const eye = { covers: 'a.txt says red', what: 'Open a.txt: it says red', kind: 'new', how: 'look' };
		const cases = () => ({ cases: [proof('a.txt says red', 'has a.txt red'), eye] });
		const check = (user: string) => ({ results: [...user.matchAll(/^(C\d+): /gm)].map(m => ({ id: m[1], got: 'pass', why: 'It is red', evidence: '+red' })), false_claim: '', wrong_language: false });
		const first: EngineBench = bench([act(write('a.txt', 'red')), ...reads(30), () => { first.stop.cancel(); return act(read('a.txt')); }], { cases, check });
		await first.run();
		const of = (b: EngineBench) => b.store.job.tasks[0].steps[0].attempts.map(a => a.files.map(f => `${f.path} ${f.change}`));
		assert.deepStrictEqual([reports(first), of(first)], [[], [['a.txt changed']]]);
		// (else the reader sees b.txt alone, and the task does not count as one that changed a.txt)
		const next = await run([act(write('b.txt', 'red')), say('It is red.')], { cases, check }, first);
		assert.deepStrictEqual([of(next)[0], next.store.job.tasks[0].files.map(f => f.path).sort(), next.readBy('check').includes('a.txt')], [['a.txt changed'], ['a.txt', 'b.txt'], true]);
	});

	test('AnyAgent itself is ended in the middle of the work: Continue knows what it changed all the same', async () => {
		let left: readonly JobEvent[] = [];
		const first: EngineBench = bench([act(write('a.txt', 'red')), ...reads(5), () => { left = [...first.store.events]; first.stop.cancel(); return act(read('a.txt')); }]);
		await first.run();
		assert.deepStrictEqual(left.filter(e => e.e === 'changed' || e.e === 'end').map(e => e.e), ['changed']);
		const next: EngineBench = disposables.add(new EngineBench(Object.fromEntries(first.files), { cases: () => ({ cases: [proof('a.txt says red', 'has a.txt red')] }), work: { T1: [act(write('b.txt', 'red')), say('It is red.')] } }, {}, left));
		next.kept.push(...first.kept);
		await next.run();
		assert.deepStrictEqual(next.store.job.tasks[0].files.map(f => f.path).sort(), ['a.txt', 'b.txt']);
	});

	test('when everything is accepted nobody is told to plan any more, however many turns there were', async () => {
		const planner = () => planOf([{ title: 'Make both red', done_when: ['a.txt says red'], changes: ['a.txt', 'b.txt'], size: 'large' }]);
		const step = (name: string) => ({ title: `Paint ${name}`, why: 'It is asked for', expected: [`${name} says red`], files: [], gives: [] });
		const cases = (user: string) => ({ cases: [/^=== THE STEP[^\n]*\nPaint b/m.test(user) ? proof('b.txt says red', 'has b.txt red') : proof('a.txt says red', 'has a.txt red')] });
		const report = act({ name: SUBMIT_STEP_TOOL, args: { result: 'It is red.' } });
		// (the last step is reported in the 40th turn of its attempt)
		const b = await run([act({ name: 'submit_plan', args: { steps: [step('a.txt'), step('b.txt')] } }), act(write('a.txt', 'red')), report, act(write('b.txt', 'red')), ...reads(38), report, say('Both are red.')], { planner, cases });
		assert.deepStrictEqual([b.readBy('T1').includes(PLAN_NOW), b.store.job.tasks[0].plans.length, b.store.job.tasks[0].state], [false, 1, 'completed'], b.story().slice(-12).join('\n'));
	});
});
