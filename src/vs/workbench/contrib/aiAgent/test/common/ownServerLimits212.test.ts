/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { aiAgentLimitsSetByCard, effectiveAiAgentConfig, IAiAgentConfig, IAiAgentLimitsSetByCard, withOwnServerLimits } from '../../common/aiAgentConfig.js';

suite('CI-212 AI Agent card limits with a model on the user\'s own server', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const run = (template: IAiAgentConfig, ticket: IAiAgentConfig, ownServer: boolean) => {
		const resolved = effectiveAiAgentConfig(template, ticket);
		return withOwnServerLimits(resolved, aiAgentLimitsSetByCard(template, ticket), ownServer);
	};

	const limits = (c: IAiAgentLimitsSetByCard) => [c.agentMaxSteps, c.agentTimeLimitSec, c.agentMaxTokens];

	test('nothing set: no limit at all on the own server (AI-18: no time limit either), 2 hours on a paid model', () => {
		assert.deepStrictEqual(limits(run({}, {}, true)), [undefined, undefined, undefined]);
		assert.deepStrictEqual(limits(run({}, {}, false)), [undefined, 7200, undefined]);
	});

	test('a number the user typed on the card (or its template) stays', () => {
		const c = run({ agentMaxTokens: 500000 }, { agentMaxSteps: 6 }, true);
		assert.strictEqual(c.agentMaxSteps, 6);
		assert.strictEqual(c.agentMaxTokens, 500000);
		assert.strictEqual(c.agentTimeLimitSec, undefined);
		// a time limit is kept too, also the 1200 s of an older card
		assert.strictEqual(run({}, { agentTimeLimitSec: 90 }, true).agentTimeLimitSec, 90);
		assert.strictEqual(run({ agentTimeLimitSec: 1200 }, {}, true).agentTimeLimitSec, 1200);
	});

	test('not own server: the usual limits, unchanged', () => {
		const set = { agentMaxSteps: 40, agentMaxTokens: 800000 };
		assert.deepStrictEqual(withOwnServerLimits(set, {}, false), set);
		assert.deepStrictEqual(withOwnServerLimits(set, undefined, false), set);
	});

	test('own server drops a limit that came only from a default', () => {
		// e.g. a default of 40 steps (CI-170 times): the card set nothing, so with an own-server key there is no limit
		const fromDefault = { agentMaxSteps: 40, agentMaxTokens: 800000, agentTimeLimitSec: 1200 };
		assert.deepStrictEqual(withOwnServerLimits(fromDefault, {}, true), { agentMaxSteps: undefined, agentMaxTokens: undefined, agentTimeLimitSec: undefined });
		assert.deepStrictEqual(withOwnServerLimits(fromDefault, { agentMaxSteps: 40, agentTimeLimitSec: 1200 }, true), { agentMaxSteps: 40, agentMaxTokens: undefined, agentTimeLimitSec: 1200 });
	});

	test('the limits the card holds: the ticket\'s value wins over the template\'s; 0 is "No limit" and counts as set', () => {
		const set = (template: IAiAgentConfig, ticket: IAiAgentConfig) => limits(aiAgentLimitsSetByCard(template, ticket));
		assert.deepStrictEqual(set({ agentMaxSteps: 50, agentTimeLimitSec: 600 }, { agentMaxSteps: 7 }), [7, 600, undefined]);
		assert.deepStrictEqual(set({ agentMaxSteps: 50 }, {}), [50, undefined, undefined]);
		assert.deepStrictEqual(set({ agentTimeLimitSec: 600 }, { agentMaxTokens: 0, agentTimeLimitSec: 0 }), [undefined, 0, 0]);
		assert.deepStrictEqual(set({}, {}), [undefined, undefined, undefined]);
	});
});
