/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentEffort, IAgentLoopProvider } from '../../../aiAgent/common/agentLoop.js';
import { runAgentLoop } from '../../../aiAgent/browser/agentLoopEngine.js';
import { FakeLlmTransport, ScriptedReply } from '../../../aiAgent/test/browser/fakeLlmTransport.js';
import { AGENT_CENTRAL_BUILD_MAX_STEPS, AgentCentralRepeatedReads, isAgentCentralReadTool } from '../../common/agentCentralRepeatReads.js';
import { agentCentralStepLimitMessage } from '../../common/agentCentralHistory.js';
import { AGENT_CENTRAL_MAX_STEPS } from '../../common/agentCentralTools.js';

/*
 * CI-167 (ANYAG-0744): Agent Central building a workflow: a repeated read (same tool, same arguments, nothing changed
 * since) is not run again; once it builds, the step limit is 60 (CI-170); the limit message says what is saved and to say continue.
 */
suite('CI-167 Agent Central repeated reads and build step limit', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('read tools; a repeated read is refused once, runs the third time; a change call resets', () => {
		assert.ok(isAgentCentralReadTool('anyagent_list_custom_modules') && isAgentCentralReadTool('anyagent_get_workflow'));
		assert.ok(!isAgentCentralReadTool('anyagent_edit_workflow'));
		const r = new AgentCentralRepeatedReads();
		assert.strictEqual(r.check('anyagent_list_custom_modules', { module_id: 'v-doc', workspace_id: 'SYN' }, 1), undefined);
		r.done('anyagent_list_custom_modules');
		// another argument (or order) is another read; the same arguments in another order are the same read
		assert.strictEqual(r.check('anyagent_list_custom_modules', { module_id: 'other' }, 2), undefined);
		assert.match(r.check('anyagent_list_custom_modules', { workspace_id: 'SYN', module_id: 'v-doc' }, 3)!, /^Not run again: you already called anyagent_list_custom_modules with the same arguments at step 1/);
		assert.strictEqual(r.check('anyagent_list_custom_modules', { workspace_id: 'SYN', module_id: 'v-doc' }, 4), undefined);
		// a change makes earlier reads stale
		const r2 = new AgentCentralRepeatedReads();
		r2.check('anyagent_get_workflow', { ticket_id: 'SYN-0001' }, 1);
		r2.done('anyagent_get_workflow');
		r2.done('anyagent_edit_workflow');
		assert.strictEqual(r2.check('anyagent_get_workflow', { ticket_id: 'SYN-0001' }, 3), undefined);
		// change tools are never refused
		assert.strictEqual(r2.check('anyagent_edit_workflow', { ticket_id: 'SYN-0001' }, 4), undefined);
	});

	test('building raises the step limit to 60; the limit message offers to continue', async () => {
		assert.strictEqual(AGENT_CENTRAL_BUILD_MAX_STEPS, 60);
		const r = new AgentCentralRepeatedReads();
		assert.strictEqual(r.stepLimit(AGENT_CENTRAL_MAX_STEPS), 40);
		r.done('anyagent_edit_workflow');
		assert.ok(r.isBuilding);
		assert.strictEqual(r.stepLimit(AGENT_CENTRAL_MAX_STEPS), 60);
		const m = agentCentralStepLimitMessage(60, true);
		assert.match(m, /I stopped after 60 steps/);
		assert.match(m, /What I built so far is saved/);
		assert.match(m, /Say "continue"/);
		// the loop reads the limit before every step
		const provider: IAgentLoopProvider = { providerId: 'custom-openai', model: 'm', apiKey: 'k-123456', baseUrl: 'http://127.0.0.1:1/v1' };
		const replies: ScriptedReply[] = Array.from({ length: 70 }, (_, k) => ({ tools: [{ name: k === 0 ? 'anyagent_edit_workflow' : 'anyagent_get_workflow', args: { k } }] }));
		const loop = new AgentCentralRepeatedReads();
		const result = await runAgentLoop(new FakeLlmTransport(replies), { provider, systemPrompt: 'S', userMessage: 'U', tools: [{ name: 'anyagent_edit_workflow', description: 'e', inputSchema: { type: 'object' } }, { name: 'anyagent_get_workflow', description: 'g', inputSchema: { type: 'object' } }], effort: 'default' as AgentEffort, maxSteps: 20 }, {
			invokeTool: async c => { loop.done(c.name); return { text: 'ok' }; },
			stepLimit: () => loop.stepLimit(20)
		}, CancellationToken.None);
		assert.strictEqual(result.stopReason, 'max_steps');
		assert.strictEqual(result.steps, 60);
	});
});
