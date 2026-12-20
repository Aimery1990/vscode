/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildAgentCentralHistory } from '../../common/agentCentralHistory.js';
import { centralCheckContext, centralCheckGoesOnLine, centralCheckMissingLine, withoutCheckLines } from '../../common/agentCentralCompletionCheck.js';

/*
 * CI-196 (ANYAG-0856): Agent Central's completion check (by meaning) replaced the CI-172 claim sentence patterns and the
 * CI-173 stall patterns: what the check sees, the lines it adds to an answer, and that these lines never reach the history.
 */
suite('CI-196 Agent Central completion check', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the context: the chat rule, and the last two turns (cut)', () => {
		assert.strictEqual(centralCheckContext([]), 'This is a chat: the goal is the user\'s last message. A question needs only an answer.');
		const ctx = centralCheckContext([{ role: 'user', text: 'old' }, { role: 'user', text: 'Build the V-model flow.' }, { role: 'assistant', text: 'x'.repeat(2000) }]);
		assert.ok(!ctx.includes('old'));
		assert.match(ctx, /Earlier in the chat:\nUser: Build the V-model flow\.\nAI: x{1500} \.\.\. \[cut\]$/);
	});

	test('the lines in the answer, and the history leaves them out', () => {
		const goesOn = centralCheckGoesOnLine({ done: false, missing: 'the links between the phases.', reason: 'r' });
		assert.strictEqual(goesOn, '*(AnyAgent check: this may be missing: the links between the phases. The AI goes on.)*');
		const missing = centralCheckMissingLine({ done: false, missing: '', reason: 'No node was linked' });
		assert.strictEqual(missing, '*(AnyAgent check: the check thinks this may be missing: No node was linked)*');
		const answer = `Building it.\n\n${goesOn}\n\nDone: 8 phases linked.\n\n${missing}`;
		assert.strictEqual(withoutCheckLines(answer).replace(/\n{3,}/g, '\n\n').trim(), 'Building it.\n\nDone: 8 phases linked.');
		const history = buildAgentCentralHistory([{ role: 'user', content: 'Build it' }, { role: 'assistant', content: answer }]);
		assert.ok(!JSON.stringify(history).includes('AnyAgent check'));
	});
});
