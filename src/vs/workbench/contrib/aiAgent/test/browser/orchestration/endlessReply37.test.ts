/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { endlessReplyMessage } from '../../../common/agentLoop.js';
import { act, EngineBench, IScript, planOf, proof, say, write } from './engineBench.js';

/** AI-37: a reply that goes round, of the Executor and of a role, in a whole job. */
suite('AI-37 endless replies in a job', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const ROUND = 'I will check the window again. '.repeat(3000);
	const WORD = endlessReplyMessage('').slice(0, 40);
	const run = async (script: IScript) => {
		const b: EngineBench = disposables.add(new EngineBench({ 'a.txt': 'white' }, script, { transport: { live: true, request: (o, t) => b.server.request(o, t) } }));
		return { b, r: await b.run() };
	};

	test('the Executor: the file of such a call is not written, it goes on with the same step', async () => {
		const { b, r } = await run({ work: { T1: [act(write('a.txt', ROUND)), act(write('a.txt', 'red')), say('It is red.')] } });
		assert.deepStrictEqual([r.stopReason, b.files.get('a.txt'), b.readBy('T1', 1).includes(WORD), b.story('action', 'report', 'judge')], ['done', 'red', true, ['write_file ok', 'report text', 'rule: continue, progress']]);
	});

	test('a role: it is asked once more though it has one turn only, and then its reply is used', async () => {
		const plan = planOf([{ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'] }]);
		const { b, r } = await run({ planner: (_u, n) => n ? plan : ROUND, cases: (_u, n) => n > 1 ? { cases: [proof('a.txt says red', 'has a.txt red')] } : ROUND, work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } });
		// (twice in a row: what the second one said before it went round could not be used, and that is asked for once more as ever)
		assert.deepStrictEqual([r.stopReason, b.count('planner'), b.count('cases'), b.readBy('planner', 1).includes(WORD), b.readBy('cases', 2).includes('Your reply could not be used: there is no JSON object in it.')], ['done', 2, 3, true, true]);
	});
});
