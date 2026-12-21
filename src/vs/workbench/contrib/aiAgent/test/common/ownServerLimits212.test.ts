/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { aiAgentLimitsSetByCard, effectiveAiAgentConfig, IAiAgentConfig, withOwnServerLimits } from '../../common/aiAgentConfig.js';

suite('CI-212 AI Agent card limits with a model on the user\'s own server', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const run = (template: IAiAgentConfig, ticket: IAiAgentConfig, ownServer: boolean) => {
		const resolved = effectiveAiAgentConfig(template, ticket);
		return withOwnServerLimits(resolved, aiAgentLimitsSetByCard(template, ticket), ownServer);
	};

	test('nothing set: steps and tokens have no limit, the time limit keeps its default', () => {
		const c = run({}, {}, true);
		assert.strictEqual(c.agentMaxSteps, undefined);
		assert.strictEqual(c.agentMaxTokens, undefined);
		assert.strictEqual(c.agentTimeLimitSec, 1200);
	});

	test('a number the user typed on the card (or its template) stays', () => {
		const c = run({ agentMaxTokens: 500000 }, { agentMaxSteps: 6 }, true);
		assert.strictEqual(c.agentMaxSteps, 6);
		assert.strictEqual(c.agentMaxTokens, 500000);
		assert.strictEqual(c.agentTimeLimitSec, 1200);
		// the ticket's own time limit is kept too
		assert.strictEqual(run({}, { agentTimeLimitSec: 90 }, true).agentTimeLimitSec, 90);
	});

	test('not own server: the usual limits, unchanged', () => {
		const set = { agentMaxSteps: 40, agentMaxTokens: 800000 };
		assert.deepStrictEqual(withOwnServerLimits(set, {}, false), set);
		assert.deepStrictEqual(withOwnServerLimits(set, undefined, false), set);
	});

	test('own server drops a step or token limit that came only from a default', () => {
		// e.g. a default of 40 steps (CI-170 times): the card set nothing, so with an own-server key there is no limit
		const fromDefault = { agentMaxSteps: 40, agentMaxTokens: 800000, agentTimeLimitSec: 1200 };
		assert.deepStrictEqual(withOwnServerLimits(fromDefault, {}, true), { agentMaxSteps: undefined, agentMaxTokens: undefined, agentTimeLimitSec: 1200 });
		assert.deepStrictEqual(withOwnServerLimits(fromDefault, { agentMaxSteps: 40 }, true), { agentMaxSteps: 40, agentMaxTokens: undefined, agentTimeLimitSec: 1200 });
	});

	test('the limits the card holds: the ticket\'s value wins over the template\'s; 0 is "No limit" and counts as set', () => {
		assert.deepStrictEqual(aiAgentLimitsSetByCard({ agentMaxSteps: 50 }, { agentMaxSteps: 7 }), { agentMaxSteps: 7, agentMaxTokens: undefined });
		assert.deepStrictEqual(aiAgentLimitsSetByCard({ agentMaxSteps: 50 }, {}), { agentMaxSteps: 50, agentMaxTokens: undefined });
		assert.deepStrictEqual(aiAgentLimitsSetByCard({}, { agentMaxTokens: 0 }), { agentMaxSteps: undefined, agentMaxTokens: 0 });
		assert.deepStrictEqual(aiAgentLimitsSetByCard({}, {}), { agentMaxSteps: undefined, agentMaxTokens: undefined });
	});
});
