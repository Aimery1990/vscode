/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { conversationTurns, IAgentHistoryMessage, IAgentLoopProvider } from '../../common/agentLoop.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

/*
 * CI-146 (ANYAG-0632): the earlier turns of a conversation reach every provider before the current message
 * (OpenAI chat, OpenAI Responses, Anthropic, Gemini), alternating user / assistant.
 */
suite('CI-146 conversation history in the agent loop', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const history: IAgentHistoryMessage[] = [
		{ role: 'user', text: 'Just draw the flow first.' },
		{ role: 'assistant', text: 'Drew the skeleton. [I used these tools: anyagent_edit_workflow]' }
	];
	const p = (providerId: string, model: string, baseUrl?: string): IAgentLoopProvider => ({ providerId, model, apiKey: 'k-123456', baseUrl });
	async function run(provider: IAgentLoopProvider, replies: ScriptedReply[], h: readonly IAgentHistoryMessage[] = history) {
		const transport = new FakeLlmTransport(replies);
		const result = await runAgentLoop(transport, { provider, systemPrompt: 'SYS', userMessage: 'Now fill it in with real components.', history: h, tools: [], effort: 'default', maxSteps: 3 }, {
			invokeTool: async () => ({ text: '{}' })
		}, CancellationToken.None);
		return { result, transport };
	}

	test('conversationTurns: joins same-role turns, drops a leading answer and empty turns, ends with the message', () => {
		assert.deepStrictEqual(conversationTurns([
			{ role: 'assistant', text: 'orphan answer' },
			{ role: 'user', text: 'a' },
			{ role: 'user', text: 'b' },
			{ role: 'assistant', text: '' },
			{ role: 'assistant', text: 'c' }
		], 'now'), [
			{ role: 'user', text: 'a\n\nb' },
			{ role: 'assistant', text: 'c' },
			{ role: 'user', text: 'now' }
		]);
		assert.deepStrictEqual(conversationTurns(undefined, 'only'), [{ role: 'user', text: 'only' }]);
		assert.deepStrictEqual(conversationTurns([{ role: 'user', text: 'q' }], 'q2'), [{ role: 'user', text: 'q\n\nq2' }]);
	});

	test('OpenAI chat (also Alibaba Cloud / custom): system, the earlier turns, then the message', async () => {
		const { transport } = await run(p('custom-openai', 'm', 'http://127.0.0.1:9/v1'), [{ text: 'ok' }]);
		const msgs = transport.requests[0].body.messages as { role: string; content: string }[];
		assert.deepStrictEqual(msgs.map(m => m.role), ['system', 'user', 'assistant', 'user']);
		assert.strictEqual(msgs[1].content, 'Just draw the flow first.');
		assert.match(msgs[2].content, /Drew the skeleton/);
		assert.strictEqual(msgs[3].content, 'Now fill it in with real components.');
	});

	test('OpenAI Responses fallback: the earlier turns are in input', async () => {
		const { transport } = await run(p('openai', 'gpt-5-pro'), [
			{ status: 400, error: 'This model is only supported in v1/responses and not in v1/chat/completions.' },
			{ text: 'ok' }
		]);
		const input = transport.requests[1].body.input as { role: string; content: string }[];
		assert.deepStrictEqual(input.map(m => m.role), ['user', 'assistant', 'user']);
		assert.strictEqual(input[2].content, 'Now fill it in with real components.');
	});

	test('Anthropic: user / assistant / user', async () => {
		const { transport } = await run(p('anthropic', 'claude-opus-5-5'), [{ text: 'ok' }]);
		const msgs = transport.requests[0].body.messages as { role: string; content: string }[];
		assert.deepStrictEqual(msgs.map(m => m.role), ['user', 'assistant', 'user']);
		assert.strictEqual(msgs[0].content, 'Just draw the flow first.');
	});

	test('Gemini: user / model / user', async () => {
		const { transport } = await run(p('gemini', 'gemini-3-flash-preview'), [{ text: 'ok' }]);
		const contents = transport.requests[0].body.contents as { role: string; parts: { text: string }[] }[];
		assert.deepStrictEqual(contents.map(c => c.role), ['user', 'model', 'user']);
		assert.match(contents[1].parts[0].text, /Drew the skeleton/);
	});

	test('no history: the request is the same as before (system + the message)', async () => {
		const { transport } = await run(p('custom-openai', 'm', 'http://127.0.0.1:9/v1'), [{ text: 'ok' }], []);
		assert.deepStrictEqual((transport.requests[0].body.messages as { role: string }[]).map(m => m.role), ['system', 'user']);
	});
});
