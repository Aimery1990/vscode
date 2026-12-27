/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { act, EngineBench, planOf, proof, say, write } from './engineBench.js';

/* AI-58: a sentence that can be read in two ways is read in one way by everybody: who does the work, who tests it, who decides, and who looks at all of it at the end. */
suite('AI-58 one reading for everybody', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const plan = (unclear: readonly object[]) => () => planOf([
		{ title: 'Make a red', done_when: ['a.txt says red'], changes: ['a.txt'] },
		{ title: 'Describe b', done_when: ['b.txt names the red'], changes: ['b.txt'] }
	], { unclear });
	const work = { T1: [act(write('a.txt', 'blue')), say('Done'), act(write('a.txt', 'red')), say('Done')], T2: [act(write('b.txt', 'a is red')), say('Done')] };
	const roles = ['T1', 'cases', 'judge', 'check', 'accept'];

	async function readBy(unclear: readonly object[]) {
		const b = store.add(new EngineBench({}, {
			planner: plan(unclear), work,
			cases: user => user.includes('b.txt names') ? { cases: [{ covers: 'b.txt names the red', what: 'b.txt names it', kind: 'new', how: 'look' }] } : { cases: [proof('a.txt says red', 'has a.txt red')] },
			check: () => ({ results: [{ id: 'C1', got: 'pass', why: 'It names it', evidence: 'a is red' }], false_claim: '', wrong_language: false }),
			judge: () => ({ decision: 'retry', why: 'It is blue', next: 'Write red', cause: 'work', progress: 'none', keep: true })
		}));
		assert.strictEqual((await b.run()).stopReason, 'done', b.story().join('\n'));
		return Object.fromEntries(roles.map(r => [r, b.readBy(r, 0)]));
	}

	test('what is taken for granted is told to all of them, in the same words', async () => {
		const read = await readBy([{ question: 'Which red?', assume: 'the plain word "red"' }, { question: 'In which folder?' }]);
		for (const role of roles) {
			assert.strictEqual(read[role].split('Which red? We take: the plain word "red"').length, 2, `${role}:\n${read[role]}`);
			assert.strictEqual(/judge it this way/.test(read[role]), role !== 'T1', role);
			assert.ok(!read[role].includes('In which folder?') || role === 'T1', role);
		}
	});

	test('nothing was unclear: no word of it', async () => {
		for (const [role, text] of Object.entries(await readBy([]))) {
			assert.ok(!/TAKEN FOR GRANTED|THE USER ANSWERED/.test(text), role);
		}
	});
});
