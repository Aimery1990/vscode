/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { wrapUpDue, wrapUpNotice } from '../../../aiAgent/common/agentLongRun.js';
import { AGENT_CENTRAL_OWN_SERVER_TIME_LIMIT_MS, AGENT_CENTRAL_WEB_OWN_SERVER_TIME_LIMIT_MS, AGENT_CENTRAL_WEB_TIMEOUT_MS, agentCentralLimits, agentCentralTimeLimitMessage, testTimeLimitMsOf, timeLimitWords } from '../../common/agentCentralLimits.js';
import { AGENT_CENTRAL_WRAP_UP, needsConclusionCall, wrapUpRowLabel } from '../../common/agentCentralConclusion.js';
import { AgentCentralProgress } from '../../common/agentCentralProgress.js';
import { AGENT_CENTRAL_CODING_MAX_STEPS, AGENT_CENTRAL_MAX_STEPS } from '../../common/agentCentralTools.js';

suite('CI-212 Agent Central limits with a model on the user\'s own server', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('not own server: the step limits as before, no time limit', () => {
		assert.deepStrictEqual(agentCentralLimits({ ownServer: false, coding: false }), { maxSteps: AGENT_CENTRAL_MAX_STEPS });
		assert.deepStrictEqual(agentCentralLimits({ ownServer: false, coding: true }), { maxSteps: AGENT_CENTRAL_CODING_MAX_STEPS });
		assert.deepStrictEqual(agentCentralLimits({ ownServer: false, coding: false, web: true, testTimeLimitMs: 5000 }), { maxSteps: AGENT_CENTRAL_MAX_STEPS });
	});

	test('own server: no step limit, a 60 minute time limit (web: before the web stops the reply)', () => {
		assert.strictEqual(AGENT_CENTRAL_OWN_SERVER_TIME_LIMIT_MS, 60 * 60_000);
		assert.deepStrictEqual(agentCentralLimits({ ownServer: true, coding: false }), { maxSteps: Number.POSITIVE_INFINITY, timeLimitMs: AGENT_CENTRAL_OWN_SERVER_TIME_LIMIT_MS });
		assert.deepStrictEqual(agentCentralLimits({ ownServer: true, coding: true }), { maxSteps: Number.POSITIVE_INFINITY, timeLimitMs: AGENT_CENTRAL_OWN_SERVER_TIME_LIMIT_MS });
		const web = agentCentralLimits({ ownServer: true, coding: false, web: true });
		assert.strictEqual(web.maxSteps, Number.POSITIVE_INFINITY);
		assert.ok(web.timeLimitMs === AGENT_CENTRAL_WEB_OWN_SERVER_TIME_LIMIT_MS && web.timeLimitMs < AGENT_CENTRAL_WEB_TIMEOUT_MS);
		assert.deepStrictEqual(agentCentralLimits({ ownServer: true, coding: false, testTimeLimitMs: 45000 }), { maxSteps: Number.POSITIVE_INFINITY, timeLimitMs: 45000 });
	});

	test('the test time limit from the env value', () => {
		assert.strictEqual(testTimeLimitMsOf('45'), 45000);
		assert.strictEqual(testTimeLimitMsOf(''), undefined);
		assert.strictEqual(testTimeLimitMsOf(undefined), undefined);
		assert.strictEqual(testTimeLimitMsOf('abc'), undefined);
		assert.strictEqual(testTimeLimitMsOf('-3'), undefined);
	});

	test('the wrap-up comes near the time limit (not the step limit) and the tools go off', () => {
		const at = (elapsedMs: number, steps: number) => wrapUpDue({ steps, maxSteps: Number.POSITIVE_INFINITY, tokens: 0, lastStepTokens: 0, elapsedMs, timeLimitMs: 60 * 60_000, avgStepMs: elapsedMs / steps }, AGENT_CENTRAL_WRAP_UP);
		assert.strictEqual(at(10 * 60_000, 500), undefined, 'no step limit: 500 steps are fine');
		assert.strictEqual(at(52 * 60_000, 600), 'time');
		assert.strictEqual(wrapUpRowLabel(wrapUpNotice('time')), 'Close to the time limit: asked the AI to stop reading and answer');
		assert.strictEqual(wrapUpRowLabel(wrapUpNotice('steps')), 'Close to the step limit: asked the AI to stop reading and answer');
	});

	test('stopped at the time limit with nothing written: the conclusion call', () => {
		assert.strictEqual(needsConclusionCall('timeout', '> **AI Invoking Tool:** `x`\n> done'), true);
		assert.strictEqual(needsConclusionCall('timeout', 'The answer.'), false);
		assert.strictEqual(needsConclusionCall('max_steps', ''), true);
		assert.strictEqual(needsConclusionCall('cancelled', ''), false);
	});

	test('the time limit line (English and Chinese)', () => {
		assert.strictEqual(timeLimitWords(60 * 60_000), '60 minutes');
		assert.strictEqual(timeLimitWords(45000), '45 seconds');
		assert.strictEqual(agentCentralTimeLimitMessage(60 * 60_000, true), '**I stopped at the time limit of 60 minutes** (own server: no step limit), so the answer above is from what I read so far. Say "continue" and I will go on from here.');
		assert.ok(agentCentralTimeLimitMessage(45000, false).startsWith('**I stopped at the time limit of 45 seconds** (own server: no step limit) before I finished.'));
		// allow-any-unicode-next-line
		assert.ok(agentCentralTimeLimitMessage(60 * 60_000, true, true).includes('60 分钟'));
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
