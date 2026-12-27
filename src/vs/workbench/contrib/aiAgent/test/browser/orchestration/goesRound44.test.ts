/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { RUN_COMMAND_TOOL } from '../../../common/codingTools.js';
import { SUBMIT_STEP_TOOL } from '../../../common/orchestration/workerText.js';
import { act, EngineBench, IScript, planOf, proof, read, say, WorkTurn, write } from './engineBench.js';

/*
 * AI-44: the work of a step is looked at in between when its own runs show the same failure again and again, not because it
 * takes many model turns. Until then one line now and then says how the worker hands it in.
 */
suite('AI-44 when the work is looked at in between', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const reads = (n: number): WorkTurn[] => Array.from({ length: n }, () => act(read('b.txt')));
	const check = () => act({ name: RUN_COMMAND_TOOL, args: { command: 'has a.txt red' } });
	/** A change and the check after it. */
	const tries = (n: number, text = (i: number) => `\nFAIL the door is open - ${i} cm`): WorkTurn[] => Array.from({ length: n }, (_, i) => [act(write('a.txt', text(i))), check()]).flat();

	async function run(work: WorkTurn[], script: Partial<IScript> = {}) {
		const b = disposables.add(new EngineBench({ 'a.txt': 'white', 'b.txt': 'white' }, { cases: () => ({ cases: [proof('a.txt says red', 'has a.txt red')] }), work: { T1: work }, ...script }));
		await b.run();
		return b;
	}
	const looks = (b: EngineBench) => b.story('report').filter(l => l !== 'report text');
	const REMINDER = 'If all of the task is done, reply with the result now; else just go on, and write nothing about how far you are.';
	/** In which turns of the worker the reminder was the newest thing it read. */
	const reminded = (b: EngineBench) => b.asked.filter(a => a.by === 'T1').flatMap((a, i) => a.text.includes(REMINDER) ? [i] : []);

	test('the same failure after four changes: the tests of the step run, the Judge reads why it was looked at, and what it says to do reaches the worker', async () => {
		const judge = () => ({ decision: 'retry', why: 'The door stays shut', evidence: ['C1'], progress: 'same', next: 'Look at the hinge first' });
		const b = await run([...tries(4), act(write('a.txt', 'red')), say('It is red.')], { judge });
		assert.deepStrictEqual([looks(b), b.count('judge'), b.store.job.tasks[0].state], [['report checkpoint'], 1, 'completed'], b.story().join('\n'));
		assert.ok(b.readBy('judge').includes('It is looked at now, because the same failure came 4 times, each time after another change: '), b.readBy('judge'));
		assert.ok(b.readBy('T1').includes('Look at the hinge first'), b.readBy('T1', 8));
	});

	test('three times, or without a change in between, or something else each time: nobody looks', async () => {
		const end = [act(write('a.txt', 'red')), say('It is red.')];
		const same = await run([...tries(3), ...Array.from({ length: 5 }, check), ...end]);
		const other = await run([...tries(5, i => `\nFAIL ${['door', 'roof', 'wall', 'lamp', 'step'][i]} is there`), ...end]);
		assert.deepStrictEqual([looks(same), looks(other)], [[], []], same.story().join('\n'));
	});

	test('a run that writes what it printed into a file of the project changes nothing; a change with a ticket tool is one', async () => {
		const EDIT = 'anyagent_edit_components';
		const run = async (n: number, edits: boolean) => {
			const work = Array.from({ length: n }, (_, i) => [...(edits ? [act({ name: EDIT, args: { ticket: 'DEMO-0001', n: i } })] : []), act({ name: RUN_COMMAND_TOOL, args: { command: 'node check.mjs > result.txt; cat result.txt' } })]).flat();
			let runs = 0;
			const b: EngineBench = disposables.add(new EngineBench({ 'a.txt': 'white' }, { cases: () => ({ cases: [proof('a.txt says red', 'has a.txt red')] }), work: { T1: [...work, act(write('a.txt', 'red')), say('It is red.')] } }, {
				changes: c => c.name === EDIT ? 'other' : 'files',
				worker: () => ({
					invokeTool: async call => call.name === EDIT ? { text: '{"success":true}', made: ['ticket DEMO-0001'] }
						: call.name === RUN_COMMAND_TOOL ? { text: JSON.stringify({ success: true, exit_code: 0, status: 'succeeded', stdout: `run ${++runs}\nFAIL the door is open` }), changedFiles: ['/p/result.txt'] } : b.invoke(call),
					onEvent: () => { }, repeated: () => undefined, approachChanged: () => { }, bind: () => { }, readLast: () => [], dispose: () => { }
				})
			}));
			await b.run();
			return b;
		};
		const [same, changed] = [await run(8, false), await run(4, true)];
		assert.deepStrictEqual([looks(same), looks(changed)], [[], ['report checkpoint']], changed.story().join('\n'));
	});

	test('the fourth failure and the report in one turn: the work is judged once', async () => {
		const report = { name: SUBMIT_STEP_TOOL, args: { result: 'It is red.' } };
		const plan = act({ name: 'submit_plan', args: { steps: [{ title: 'Paint', why: 'x', expected: ['a.txt says red'], files: ['a.txt'] }] } });
		const b = await run([plan, ...tries(3), act(write('a.txt', '\nFAIL the door is open'), { name: RUN_COMMAND_TOOL, args: { command: 'has a.txt red' } }, report), act(write('a.txt', 'red')), act(report), say('It is red.')], {
			planner: () => planOf([{ title: 'Paint', done_when: ['a.txt says red'], changes: ['a.txt'], size: 'large' }]),
			judge: () => ({ decision: 'retry', why: 'The door stays shut', evidence: ['C1'], progress: 'same', next: 'Look at the hinge first' })
		});
		assert.deepStrictEqual([looks(b), b.count('judge'), b.store.job.tasks[0].state], [['report tool', 'report tool'], 1, 'completed'], b.story().join('\n'));
	});

	test('the reminder is one line at the 40th turn; it comes again only when something was changed since, and nothing is tested for it', async () => {
		const b = await run([act(write('a.txt', 'rose')), ...reads(100), act(write('a.txt', 'red')), ...reads(30), say('It is red.')]);
		assert.deepStrictEqual([reminded(b), looks(b), b.commands.length], [[40, 120], [], 2], b.story().join('\n'));
	});

	test('who has changed nothing yet is not reminded', async () => {
		assert.deepStrictEqual(reminded(await run([...reads(90), act(write('a.txt', 'red')), say('It is red.')])), []);
	});
});
