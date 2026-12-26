/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AGENT_WORK_GUIDE, ANYAGENT_TERMS, anyAgentTermsFor } from '../../../common/componentTools.js';
import { IJobSource } from '../../../common/orchestration/jobPrompts.js';
import { act, EngineBench, IScript, planOf, proof, say, write } from './engineBench.js';

/*
 * AI-13: who plans and checks knows what things are called in AnyAgent. "Design me a flow" was planned, tested and accepted
 * as a folder of documents, because only the Executor was told that a flow is a Workflow ticket.
 */

const TERMS: IJobSource = { kind: 'terms', name: 'Where the work is done: AnyAgent', text: ANYAGENT_TERMS };
const HEADING = '=== WHAT THINGS ARE CALLED HERE (it asks for nothing) ===';
const FLOW = 'A flow, process or pipeline (steps in order, or work the user will repeat) is a Workflow ticket';
const [, , FILES] = ANYAGENT_TERMS.split('\n').map(l => l.slice(2));

suite('AI-13 what things are called in AnyAgent', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const bench = (script: IScript, known: readonly IJobSource[], request = 'Make a.txt red and b.txt blue') =>
		disposables.add(new EngineBench({}, script, { request, gather: async () => known }));

	/** Two tasks; the first one is wrong at first, so that every role is asked. */
	const SCRIPT: IScript = {
		planner: () => planOf([{ title: 'Make it red', done_when: ['a.txt says red'] }, { title: 'Make it blue', done_when: ['b.txt says blue'] }]),
		cases: user => ({ cases: user.includes('a.txt says red') && !user.includes('Expected:\n- b.txt') ? [proof('a.txt says red', 'has a.txt red')] : [proof('b.txt says blue', 'has b.txt blue')] }),
		judge: () => ({ causes: ['executor: wrong word'], progress: 'none', decision: 'retry', why: 'It says green', evidence: ['C1'], next: 'Write red' }),
		work: { T1: [act(write('a.txt', 'green')), say('It is red.'), act(write('a.txt', 'red')), say('It is red now.')], T2: [act(write('b.txt', 'blue')), say('It is blue.')] }
	};

	test('the Planner, the Verifier and the Judge are told; without the terms nobody reads a word of it', async () => {
		const b = bench(SCRIPT, [TERMS]);
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.files.get('a.txt'), b.files.get('b.txt')], ['done', 'red', 'blue']);
		assert.ok(b.readBy('planner', 0).includes(`--- Where the work is done: AnyAgent ---\n${ANYAGENT_TERMS}`), b.readBy('planner', 0));
		for (const role of ['cases', 'judge', 'accept']) {
			assert.ok(b.count(role) > 0, role);
			assert.ok(b.readBy(role, 0).includes(`${HEADING}\n${ANYAGENT_TERMS}`), `${role}: ${b.readBy(role, 0)}`);
		}
		// it is no document of the request: nothing in it has to be done
		assert.ok(!/(DOCUMENT|PART OF THE REQUEST:) Where the work is done/.test(b.asked.map(a => a.text).join('\n')));
		assert.strictEqual(b.count('scope'), 0);

		const without = bench(SCRIPT, []);
		await without.run();
		const read = without.asked.map(a => a.text).join('\n');
		assert.deepStrictEqual([read.includes(HEADING), read.includes(FLOW), read.includes('Where the work is done')], [false, false, false]);
	});

	/** One file that is only read, and what the one who reads it shows for it. */
	const readOnly = (evidence: string, more: IScript): IScript => ({
		planner: () => planOf([{ title: 'Make it red', done_when: ['a.txt reads well'], changes: ['a.txt'] }]),
		cases: () => ({ cases: [{ covers: 'a.txt reads well', what: 'It reads well', how: 'look', kind: 'new', look: 'a.txt' }] }),
		check: user => ({ results: user.includes('C1') ? [{ id: 'C1', got: 'pass', why: 'It does', evidence }] : [], false_claim: '', wrong_language: false }),
		...more
	});

	test('who only reads the finished work is told too', async () => {
		const b = bench(readOnly('red', { work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } }), [TERMS], 'Make a.txt red');
		assert.strictEqual((await b.run()).stopReason, 'done');
		assert.ok(b.readBy('check', 0).includes(`${HEADING}\n${ANYAGENT_TERMS}`), b.readBy('check', 0));
	});

	test('a sentence of it is no limit and no wish of the user; what the user said himself stays', async () => {
		const own = 'Do not touch c.txt';
		const plan = (constraints: readonly string[], quote: string): IScript => ({
			planner: () => ({ ...planOf([{ title: 'Make it red', done_when: ['a.txt says red'] }]), constraints, requirements: [{ id: 'R1', title: 'Red', quote, done_when: ['a.txt says red'] }] }),
			cases: () => ({ cases: [proof('a.txt says red', 'has a.txt red')] }),
			work: { T1: [act(write('a.txt', 'red')), say('It is red.')] }
		});
		const b = bench(plan([FILES, own], FLOW), [TERMS], `Make a.txt red. ${own}.`);
		const { job } = await b.run();
		assert.deepStrictEqual([job.constraints, job.requirements.map(r => r.quote)], [[own], [undefined]]);
		// (the same words from the user are his)
		const said = bench(plan([FILES], 'Make a.txt red'), [TERMS], `Make a.txt red. ${FILES}`);
		assert.deepStrictEqual((await said.run()).job.constraints, [FILES]);
	});

	test('what the terms say proves nothing and asks for nothing at the end', async () => {
		const met = { id: 'R1', state: 'met', why: 'All is there', missing: '', untested: '' };
		const b = bench({ ...SCRIPT, accept: () => ({ requirements: [met], left_out: [{ what: 'a Workflow ticket', quote: FLOW }], changed: [] }) }, [TERMS]);
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.count('accept'), r.job.tasks.length], ['done', 1, 2], 'no task is made to put it right');

		const shown = async (evidence: string) => {
			const { job } = await bench(readOnly(evidence, {
				judge: () => ({ causes: ['executor: not shown'], progress: 'none', decision: 'abort', why: 'Nothing shows it', evidence: ['C1'] }),
				work: { T1: Array.from({ length: 12 }, (_, i) => i % 2 ? say('It is red.') : act(write('a.txt', `red${i || ''}`))) }
			}), [TERMS], 'Make a.txt red').run();
			return job.tasks[0].steps[0].attempts[0].check.find(c => c.id.endsWith('C1'))?.got;
		};
		assert.strictEqual(await shown('red'), 'pass');
		assert.notStrictEqual(await shown(FLOW), 'pass', 'words that every run is told are no evidence');
	});

	test('only a run that can make a ticket or a flow gets them, and they say the same as the guide of the Executor', () => {
		const forTools = (...tools: string[]) => anyAgentTermsFor(t => tools.includes(t));
		assert.deepStrictEqual([
			forTools('anyagent_create_ticket', 'anyagent_read_file'), forTools('anyagent_edit_workflow'), forTools('anyagent_read_file', 'anyagent_write_file', 'anyagent_run_command'), forTools('anyagent_get_ticket_data'), forTools()
		], [ANYAGENT_TERMS, ANYAGENT_TERMS, undefined, undefined, undefined]);
		assert.ok(ANYAGENT_TERMS.includes(FLOW) && /A flow, process or pipeline [^:]*: create a Workflow ticket/.test(AGENT_WORK_GUIDE));
		assert.ok(ANYAGENT_TERMS.length < 800, `${ANYAGENT_TERMS.length}`);
	});
});
