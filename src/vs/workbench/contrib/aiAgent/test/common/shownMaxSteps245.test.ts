/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AI_AGENT_DEFAULTS, effectiveAiAgentConfig, formatRunStatusLine, shownAiAgentMaxSteps } from '../../common/aiAgentConfig.js';

/*
 * CI-245 (ANYAG-1005): the step limit a run view shows comes from the card's real limit (its own, its template's, then
 * AI_AGENT_DEFAULTS), never a number written in the view: no limit, no "of N".
 */
suite('CI-245 the step limit a run view shows', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('no setting: the default (No limit) -> 0, and the status line has no "of N"', () => {
		assert.strictEqual(AI_AGENT_DEFAULTS.agentMaxSteps, 0);
		assert.strictEqual(shownAiAgentMaxSteps({}), 0);
		assert.strictEqual(formatRunStatusLine({ step: 3, maxSteps: shownAiAgentMaxSteps({}), toolCalls: 1, durationMs: 2000, tokens: 10 }).startsWith('Step 3 · '), true);
	});

	test('the card\'s own limit, the ticket\'s over the template\'s, 0 = No limit, the same as a run uses', () => {
		assert.strictEqual(shownAiAgentMaxSteps({ agentMaxSteps: 60 }), 60);
		assert.strictEqual(shownAiAgentMaxSteps({ agentMaxSteps: 60 }, { agentMaxSteps: 5 }), 5);
		assert.strictEqual(shownAiAgentMaxSteps({ agentMaxSteps: 60 }, { agentMaxSteps: 0 }), 0);
		assert.strictEqual(shownAiAgentMaxSteps({ agentMaxSteps: 0 }), 0);
		assert.strictEqual(formatRunStatusLine({ step: 3, maxSteps: shownAiAgentMaxSteps({ agentMaxSteps: 60 }), toolCalls: 1, durationMs: 2000, tokens: 10 }).startsWith('Step 3 of 60 · '), true);
		for (const [t, k] of [[{ agentMaxSteps: 7 }, {}], [{}, { agentMaxSteps: 12 }], [{ agentMaxSteps: 0.4 }, {}]] as const) {
			assert.strictEqual(shownAiAgentMaxSteps(t, k), effectiveAiAgentConfig(t, k).agentMaxSteps ?? 0);
		}
	});
});
