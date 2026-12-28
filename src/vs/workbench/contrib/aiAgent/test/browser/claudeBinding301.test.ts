/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentEffort, IAgentLoopRequest } from '../../common/agentLoop.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { bindsThinking } from '../../browser/llmProviders/anthropicAdapter.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

suite('CI-301 Claude: a run that shortens its conversation goes on', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const tools = [{ name: 'anyagent_read_file', description: 'read', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } }];
	const call = (n: number): ScriptedReply => ({ thinking: `thought ${n}`, signature: `sig${n}`, tools: [{ name: 'anyagent_read_file', args: { path: `f${n}` }, id: `toolu_${n}` }] });
	const run = (transport: FakeLlmTransport, model: string, effort: AgentEffort = 'medium') => runAgentLoop(transport, { provider: { providerId: 'anthropic', model, apiKey: 'sk-test-301' }, systemPrompt: 'SYS', userMessage: 'GOAL', tools, effort, maxSteps: 9 } as IAgentLoopRequest, { invokeTool: async () => ({ text: 'ok' }) }, CancellationToken.None);
	const sent = (t: FakeLlmTransport) => t.requests.map(r => r.body as { thinking?: { type: string; block_binding?: object }; messages: { role: string; content: { type: string }[] }[] });

	test('which models check it', () => {
		assert.deepStrictEqual(['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-opus-5-5-20260901', 'claude-fable-5-1', 'claude-opus-6'].filter(m => !bindsThinking(m)), []);
		assert.deepStrictEqual(['claude-opus-5', 'claude-opus-5-20260301', 'claude-opus-4-8', 'claude-sonnet-4-6', 'claude-haiku-4-5-20251001', 'claude-3-5-sonnet-20241022', 'claude-fable-5', 'gpt-5.6'].filter(bindsThinking), []);
	});

	test('the setting is sent with and without a chosen strength, to these models only', async () => {
		const of = async (model: string, effort?: AgentEffort) => { const t = new FakeLlmTransport([{ text: 'ok' }]); await run(t, model, effort); return sent(t)[0].thinking; };
		const binding = { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } };
		assert.deepStrictEqual([await of('claude-opus-5-6'), await of('claude-opus-5-6', 'default'), (await of('claude-opus-4-8'))?.block_binding], [binding, binding, undefined]);
	});

	test('refused all the same: once more without the earlier thinking, and the run ends well', async () => {
		const t = new FakeLlmTransport([call(1), call(2), { status: 400, error: 'messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation.' }, { text: 'done' }]);
		const r = await run(t, 'claude-opus-5-6');
		assert.deepStrictEqual([r.stopReason, r.finalText], ['done', 'done']);
		const types = sent(t).at(-1)!.messages.filter(m => m.role === 'assistant').map(m => m.content.map(b => b.type));
		assert.deepStrictEqual(types, [['tool_use'], ['tool_use']]);
		assert.ok(sent(t).at(-1)!.thinking, 'it still thinks');
	});

	test('a server that does not know the setting: once more without it, the strength stays', async () => {
		const t = new FakeLlmTransport([{ status: 400, error: 'thinking.adaptive.block_binding: Extra inputs are not permitted' }, { text: 'ok' }]);
		const r = await run(t, 'claude-opus-5-6');
		assert.strictEqual(r.stopReason, 'done');
		assert.deepStrictEqual(sent(t)[1].thinking, { type: 'adaptive' });
		assert.deepStrictEqual(t.requests.map(q => (q.headers as Record<string, unknown>)['anthropic-beta']), ['thinking-binding-controls-2026-08-01', undefined]);
	});
});
