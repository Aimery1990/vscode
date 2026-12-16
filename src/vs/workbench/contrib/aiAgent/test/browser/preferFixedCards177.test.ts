/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { PREFER_FIXED_CARDS_GUIDE, PREFER_FIXED_CARDS_RULE, PREFER_FIXED_CARDS_TEMPLATE_RULE, WHAT_I_ADDED_HEADING, WORKFLOW_BUILD_GUIDANCE, WORKFLOW_BUILD_GUIDE } from '../../../workflowsManager/common/workflowAiCanvas.js';
import { workflowRulesForAi } from '../../../workflowsManager/common/workflowAiContext.js';
import { AI_AGENT_SHORTEST_WAY, buildAiAgentSystemPrompt } from '../../browser/aiAgentCardRunner.js';
import { effectiveAiAgentConfig } from '../../common/aiAgentConfig.js';

/**
 * CI-177 (ANYAG-0782): the AI uses the model (AI Prompt / AI Agent card) only where a step needs written language or
 * open judgement; a fixed card does the rest. The always-sent texts stay short (CI-173); the examples are on demand.
 */
suite('CI-177 prefer fixed cards over AI cards', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the always-sent building rules hold the one-sentence principle and stay short', () => {
		assert.ok(WORKFLOW_BUILD_GUIDANCE.includes(PREFER_FIXED_CARDS_RULE));
		assert.match(PREFER_FIXED_CARDS_RULE, /only where a step needs written language or open judgement/);
		assert.match(PREFER_FIXED_CARDS_RULE, /fewer tokens, less cost and risk/);
		assert.ok(PREFER_FIXED_CARDS_RULE.length < 260, `${PREFER_FIXED_CARDS_RULE.length} characters`);
		assert.ok(PREFER_FIXED_CARDS_TEMPLATE_RULE.length < 260, `${PREFER_FIXED_CARDS_TEMPLATE_RULE.length} characters`);
		assert.ok(WORKFLOW_BUILD_GUIDANCE.length < 2600, `${WORKFLOW_BUILD_GUIDANCE.length} characters`);
	});

	test('the answer names each AI card used and why a fixed card could not do it', () => {
		const answerRule = WORKFLOW_BUILD_GUIDANCE.slice(WORKFLOW_BUILD_GUIDANCE.indexOf(WHAT_I_ADDED_HEADING));
		assert.match(answerRule, /each AI Prompt \/ AI Agent card you used and why a fixed card could not do it/);
		assert.match(WORKFLOW_BUILD_GUIDE, /IN THE ANSWER.*every AI Prompt \/ AI Agent card you used and why a fixed card could not do it/);
	});

	test('the on-demand build guide has the examples, for workflows and templates', () => {
		assert.ok(WORKFLOW_BUILD_GUIDE.includes(PREFER_FIXED_CARDS_GUIDE));
		for (const re of [/MODEL ONLY WHERE NEEDED \(workflow steps and template cards alike\)/, /formatting or joining values into a text -> Python .* or Display with \{variables\}, not AI Prompt/, /checking that a file exists or tests pass -> Shell, then a link condition \(in a template: Shell \+ Check\), not AI Agent/, /creating one ticket per item of a list -> Create Tickets .*not AI Agent/, /counting, filtering or sorting data -> Python/]) {
			assert.match(PREFER_FIXED_CARDS_GUIDE, re);
		}
		assert.ok(workflowRulesForAi().some(r => /an AI Prompt card only for text a person reads/.test(r)));
	});

	test('the AI Agent card\'s own prompt tells it to take the shortest way, with or without tools', () => {
		const base = { config: effectiveAiAgentConfig({}, {}), cardLabel: 'AI Agent', ticket: { id: 'P177-0001', folder: '/ws/P177-0001' }, workspace: { folder: '/ws', code: 'P177' }, instructions: '' };
		for (const tools of [['anyagent_get_ticket_data'], []]) {
			const prompt = buildAiAgentSystemPrompt(base, tools);
			assert.ok(prompt.includes(AI_AGENT_SHORTEST_WAY));
		}
		assert.match(AI_AGENT_SHORTEST_WAY, /prefer one tool call or script over many reasoning turns, and stop as soon as the goal is met/);
	});
});
