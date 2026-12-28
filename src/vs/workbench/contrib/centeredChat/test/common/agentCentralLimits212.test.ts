/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { wrapUpDue } from '../../../aiAgent/common/agentLongRun.js';
import { agentCentralMaxSteps } from '../../common/agentCentralLimits.js';
import { AGENT_CENTRAL_WRAP_UP } from '../../common/agentCentralConclusion.js';
import { AgentCentralProgress } from '../../common/agentCentralProgress.js';

suite('CI-212, AI-18: the limit of an Agent Central answer', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the user\'s own server: none; any other model: 300 model replies', () => {
		assert.deepStrictEqual([agentCentralMaxSteps(true), agentCentralMaxSteps(false)], [Number.POSITIVE_INFINITY, 300]);
	});

	test('the number for automated tests takes the place of the 300, never of "no limit"', () => {
		assert.deepStrictEqual([agentCentralMaxSteps(false, '9'), agentCentralMaxSteps(true, '9')], [9, Number.POSITIVE_INFINITY]);
		assert.deepStrictEqual(['', undefined, 'abc', '-3', '0', '2.5'].map(v => agentCentralMaxSteps(false, v)), Array(6).fill(300));
	});

	test('without a limit no wrap-up comes, however long it takes; with the 300 it comes at 255', () => {
		const at = (steps: number, maxSteps: number) => wrapUpDue({ steps, maxSteps, tokens: 1e9, lastStepTokens: 1e6, elapsedMs: 48 * 3600_000, avgStepMs: 60_000 }, AGENT_CENTRAL_WRAP_UP);
		assert.deepStrictEqual([at(5000, agentCentralMaxSteps(true)), at(254, agentCentralMaxSteps(false)), at(255, agentCentralMaxSteps(false))], [undefined, undefined, 'steps']);
	});

	test('the status line without a step limit; the web gets 0 for "no limit"', () => {
		const p = new AgentCentralProgress(Number.POSITIVE_INFINITY, () => 1000, 0);
		p.handle({ kind: 'step_start', step: 41 });
		assert.ok(p.metaText().startsWith('Step 41 · no step limit (own server) · '), p.metaText());
		assert.strictEqual(p.toWeb().step_limit, 0);
		const q = new AgentCentralProgress(40, () => 1000, 0);
		q.handle({ kind: 'step_start', step: 3 });
		assert.ok(q.metaText().startsWith('Step 3 / 40 · '), q.metaText());
		assert.strictEqual(q.toWeb().step_limit, 40);
	});
});
