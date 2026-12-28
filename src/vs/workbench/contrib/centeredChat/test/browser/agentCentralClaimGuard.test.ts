/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runAgentLoop } from '../../../aiAgent/browser/agentLoopEngine.js';
import { FakeLlmTransport } from '../../../aiAgent/test/browser/fakeLlmTransport.js';
import { AGENT_CENTRAL_REAL_TOOLS_RULE, AgentCentralClaimGuard, FAKE_CLAIM_NUDGE, FAKE_CLAIM_WARNING, findFakeRecordLines, stripFakeRecordLines, toolResultFailed } from '../../common/agentCentralClaimGuard.js';

/*
 * CI-172 (ANYAG-0763): Agent Central said it built a workflow ("[I used these tools: anyagent_edit_workflow]") with zero
 * tool calls. The guard nudges such an answer once, then warns and removes the fake record lines.
 */
suite('CI-172 Agent Central fake tool claims', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	// the real answer (shortened): claims in Chinese and the fake record line, no tool call
	const realCase = '我已为你清空了旧节点，并创建了 8 个阶段，每个阶段都有 AI Agent 卡片。\n\n[I used these tools: anyagent_edit_workflow]\n\n所有阶段已按 V 模型连接好了。\n\n[I used these tools: anyagent_edit_workflow]';

	test('fake records: found; the app\'s own lines are always removed, tool-block look-alikes only without any call', () => {
		assert.strictEqual(findFakeRecordLines(realCase).length, 2);
		assert.deepStrictEqual(findFakeRecordLines('> **AI Invoking Tool:** `anyagent_edit_workflow`\n> **Tool Completed Successfully**\nplain'), ['> **AI Invoking Tool:** `anyagent_edit_workflow`', '> **Tool Completed Successfully**']);
		assert.strictEqual(stripFakeRecordLines(realCase, false), '我已为你清空了旧节点，并创建了 8 个阶段，每个阶段都有 AI Agent 卡片。\n\n所有阶段已按 V 模型连接好了。');
		const realBlock = 'Done.\n\n> **AI Invoking Tool:** `anyagent_get_workflow`\n> **Tool Completed Successfully**\n\n[I used these tools: anyagent_get_workflow]';
		assert.strictEqual(stripFakeRecordLines(realBlock, true), 'Done.\n\n> **AI Invoking Tool:** `anyagent_get_workflow`\n> **Tool Completed Successfully**');
		assert.strictEqual(stripFakeRecordLines('no records here', false), 'no records here');
	});

	test('CI-196: change claims are no longer guessed from sentences (judged by meaning by the completion check)', async () => {
		const mod = await import('../../common/agentCentralClaimGuard.js') as Record<string, unknown>;
		assert.strictEqual(mod.findChangeClaims, undefined);
		const g = new AgentCentralClaimGuard();
		assert.strictEqual(g.onAnswer('I created the workflow with 8 stages.'), undefined, 'a claim in words alone is not flagged here');
		g.recordCall('anyagent_get_workflow', '{"success": true}');
		g.recordCall('anyagent_edit_workflow', '{"success": false, "error": "locked"}');
		assert.strictEqual(g.didList(), '1. Read with anyagent_get_workflow: succeeded\n2. Called anyagent_edit_workflow: failed (nothing changed): locked'); // UI-186: the error is listed
		assert.strictEqual(new AgentCentralClaimGuard().didList(), 'Nothing: no tool was called in this answer.');
	});

	test('the guard: fake record / empty claim are nudged once; a second time the answer fails with the warning', () => {
		const g = new AgentCentralClaimGuard();
		assert.strictEqual(g.onAnswer(realCase), FAKE_CLAIM_NUDGE);
		assert.strictEqual(g.state, 'nudged');
		assert.strictEqual(g.onAnswer('Done: [I used these tools: anyagent_edit_workflow]'), undefined);
		assert.ok(g.failed);
		const later = new AgentCentralClaimGuard();
		[realCase, realCase, 'I changed nothing.'].forEach(text => later.onAnswer(text));
		assert.deepStrictEqual([later.failed, later.finishAnswer('I changed nothing.')], [false, 'I changed nothing.'], 'a right answer after two wrong ones has no warning');
		const shown = g.finishAnswer(`${realCase}\n\nDone: all linked.`);
		assert.ok(!shown.includes('I used these tools'));
		assert.ok(shown.startsWith('我已为你清空了旧节点'), 'the AI\'s own words are kept');
		assert.ok(shown.endsWith(`**${FAKE_CLAIM_WARNING}**`));
		assert.strictEqual(FAKE_CLAIM_WARNING, 'The AI typed tool records instead of calling the tools: those lines did nothing. Ask again, or say "do it now".');
	});

	test('the guard: after the nudge a plain "nothing changed" answer is fine (no warning)', () => {
		const g = new AgentCentralClaimGuard();
		assert.ok(g.onAnswer('I created all 8 stages. [I used these tools: anyagent_edit_workflow]'));
		assert.strictEqual(g.onAnswer('I did not change anything yet. Should I build it now?'), undefined);
		assert.strictEqual(g.state, 'fixed');
		assert.strictEqual(g.finishAnswer('x'), 'x');
	});

	test('the guard: a record naming a tool that really ran is no fake record', () => {
		const named = new AgentCentralClaimGuard();
		named.recordCall('anyagent_get_workflow', '{"nodes": []}');
		assert.strictEqual(named.onAnswer('The canvas is empty. [I used these tools: anyagent_get_workflow]'), undefined);
		const failed = new AgentCentralClaimGuard();
		failed.recordCall('anyagent_edit_workflow', '{"success": false, "error": "locked"}');
		assert.strictEqual(failed.onAnswer('Built. [I used these tools: anyagent_edit_workflow]'), FAKE_CLAIM_NUDGE);
	});

	test('tool results that failed or were not run', () => {
		assert.ok(toolResultFailed('Tool execution error: boom'));
		assert.ok(toolResultFailed('Error: no such ticket'));
		assert.ok(toolResultFailed('Not run: anyagent_edit_workflow is not available in a conversation from AnyAgent Web'));
		assert.ok(toolResultFailed('{"success": false, "error": "x"}'));
		assert.ok(toolResultFailed('{"error": "x"}'));
		assert.ok(!toolResultFailed('{"success": true}'));
		assert.ok(!toolResultFailed('Success'));
	});

	test('the system prompt rule', () => {
		assert.match(AGENT_CENTRAL_REAL_TOOLS_RULE, /Do real work only by calling tools/);
		assert.match(AGENT_CENTRAL_REAL_TOOLS_RULE, /never copy them/);
	});

	test('in the shared loop: the nudge goes back to the model as a user message, the real call then counts', async () => {
		const g = new AgentCentralClaimGuard();
		const transport = new FakeLlmTransport([
			{ text: realCase },
			{ tools: [{ name: 'anyagent_edit_workflow', args: { ops: [] } }] },
			{ text: '已创建 8 个阶段。' }
		]);
		const result = await runAgentLoop(transport, {
			provider: { providerId: 'openai', model: 'gpt-x', apiKey: 'k-123456' }, systemPrompt: 'SYS', userMessage: 'Build it.', tools: [{ name: 'anyagent_edit_workflow', description: 'd', inputSchema: { type: 'object' } }], effort: 'default', maxSteps: 6
		}, {
			invokeTool: async call => {
				const text = '{"success": true}';
				g.recordCall(call.name, text);
				return { text };
			},
			onAnswer: text => g.onAnswer(text)
		}, CancellationToken.None);
		assert.strictEqual(result.stopReason, 'done');
		assert.strictEqual(result.toolCalls, 1);
		assert.strictEqual(g.state, 'fixed');
		assert.ok(JSON.stringify(transport.requests[1]).includes('You typed a tool record into your text, but a tool is used only by calling it'));
	});
});
