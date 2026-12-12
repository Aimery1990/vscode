/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentEffort, AgentLoopEvent, IAgentLoopProvider } from '../../common/agentLoop.js';
import { EFFORT_NOT_SUPPORTED_NOTICE } from '../../common/agentEffort.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

const has = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

/*
 * CI-140: the provider adapters: the reasoning strength reaches each provider's request in its own parameter, a
 * rejected parameter is dropped once with a visible notice, Anthropic thinking blocks and Gemini thought signatures are
 * sent back unchanged, and the Gemini key is a header (never in the URL).
 */
suite('CI-140 provider adapters and reasoning strength', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const KEY = 'test-key-abcdef123456';
	const tools = [{ name: 'anyagent_get_ticket_data', description: 'read', inputSchema: { type: 'object', properties: {} } }];
	async function run(provider: IAgentLoopProvider, effort: AgentEffort, replies: ScriptedReply[]) {
		const transport = new FakeLlmTransport(replies);
		const events: AgentLoopEvent[] = [];
		const result = await runAgentLoop(transport, { provider, systemPrompt: 'SYS', userMessage: 'GOAL', tools, effort, maxSteps: 5 }, {
			invokeTool: async c => ({ text: JSON.stringify({ ok: true, id: c.args.ticket_id ?? null }) }),
			onEvent: e => events.push(e)
		}, CancellationToken.None);
		return { result, transport, events, body: (n = 0) => transport.requests[n].body };
	}
	const p = (providerId: string, model: string, baseUrl?: string): IAgentLoopProvider => ({ providerId, model, apiKey: KEY, baseUrl });

	test('OpenAI reasoning models: reasoning_effort low / medium / high; Model default sends nothing', async () => {
		for (const e of ['low', 'medium', 'high'] as const) {
			const { body } = await run(p('openai', 'gpt-5.5', 'https://api.openai.com/v1'), e, [{ text: 'ok' }]);
			assert.strictEqual(body().reasoning_effort, e);
		}
		const { body } = await run(p('openai', 'gpt-5.5'), 'default', [{ text: 'ok' }]);
		assert.ok(!has(body(), 'reasoning_effort'));
	});

	test('OpenAI non-reasoning model (gpt-4o): nothing sent, a notice says it ran with its default', async () => {
		const { body, result } = await run(p('openai', 'gpt-4o'), 'high', [{ text: 'ok' }]);
		assert.ok(!has(body(), 'reasoning_effort'));
		assert.deepStrictEqual(result.notices, [EFFORT_NOT_SUPPORTED_NOTICE]);
	});

	test('custom-openai: reasoning_effort; rejected -> sent again once without it, with the notice', async () => {
		const { transport, result } = await run(p('custom-openai', 'my-model', 'http://127.0.0.1:9/v1'), 'high', [
			{ status: 400, error: 'Unrecognized request argument supplied: reasoning_effort' },
			{ text: 'answer' }
		]);
		assert.strictEqual(transport.requests[0].body.reasoning_effort, 'high');
		assert.ok(!has(transport.requests[1].body, 'reasoning_effort'));
		assert.strictEqual(result.stopReason, 'done');
		assert.deepStrictEqual(result.notices, [EFFORT_NOT_SUPPORTED_NOTICE]);
	});

	test('Alibaba Cloud (aliyun) Qwen: enable_thinking + thinking_budget 1024 / 8192 / 24576, endpoint of the credential', async () => {
		const budgets = { low: 1024, medium: 8192, high: 24576 } as const;
		for (const e of ['low', 'medium', 'high'] as const) {
			const { body, transport } = await run(p('aliyun', 'qwen3.8-flash', 'https://dashscope-us.aliyuncs.com/compatible-mode/v1'), e, [{ text: 'ok', thinking: 'hmm' }]);
			assert.strictEqual(body().enable_thinking, true);
			assert.strictEqual(body().thinking_budget, budgets[e]);
			assert.strictEqual(transport.requests[0].url, 'https://dashscope-us.aliyuncs.com/compatible-mode/v1/chat/completions');
		}
	});

	test('Anthropic newer models: thinking adaptive + output_config.effort; older: thinking budget below max_tokens; claude-3-5: nothing + notice', async () => {
		const a = await run(p('anthropic', 'claude-opus-5-5'), 'low', [{ text: 'ok' }]);
		assert.deepStrictEqual(a.body().thinking, { type: 'adaptive' });
		assert.deepStrictEqual(a.body().output_config, { effort: 'low' });
		assert.strictEqual(a.transport.requests[0].headers['x-api-key'], KEY);
		const b = await run(p('anthropic', 'claude-sonnet-4-5-20250929'), 'high', [{ text: 'ok' }]);
		assert.deepStrictEqual(b.body().thinking, { type: 'enabled', budget_tokens: 24576 });
		assert.ok((b.body().max_tokens as number) > 24576);
		assert.ok(!has(b.body(), 'output_config'));
		const c = await run(p('anthropic', 'claude-3-5-sonnet-20241022'), 'medium', [{ text: 'ok' }]);
		assert.ok(!has(c.body(), 'thinking'));
		assert.deepStrictEqual(c.result.notices, [EFFORT_NOT_SUPPORTED_NOTICE]);
	});

	test('Anthropic: thinking blocks (with signature) are sent back unchanged with the tool turn', async () => {
		const { transport, result, events } = await run(p('anthropic', 'claude-opus-5-5'), 'medium', [
			{ thinking: 'I should read the ticket.', signature: 'SIG-123', tools: [{ name: 'anyagent_get_ticket_data', args: { ticket_id: 'X-1' }, id: 'toolu_1' }] },
			{ text: 'Done.' }
		]);
		assert.strictEqual(result.stopReason, 'done');
		const messages = transport.requests[1].body.messages as { role: string; content: { type: string; thinking?: string; signature?: string; id?: string; tool_use_id?: string }[] }[];
		assert.deepStrictEqual(messages[1].content.map(b => b.type), ['thinking', 'tool_use']);
		assert.strictEqual(messages[1].content[0].thinking, 'I should read the ticket.');
		assert.strictEqual(messages[1].content[0].signature, 'SIG-123');
		assert.strictEqual(messages[2].content[0].type, 'tool_result');
		assert.strictEqual(messages[2].content[0].tool_use_id, 'toolu_1');
		assert.ok(events.some(e => e.kind === 'thinking' && e.text === 'I should read the ticket.'));
	});

	test('Gemini 2.5: thinkingBudget; Gemini 3: thinkingLevel (3-pro has no MEDIUM -> HIGH); never both', async () => {
		const a = await run(p('gemini', 'gemini-2.5-flash'), 'medium', [{ text: 'ok' }]);
		assert.deepStrictEqual((a.body().generationConfig as { thinkingConfig: object }).thinkingConfig, { thinkingBudget: 8192 });
		const b = await run(p('gemini', 'gemini-3.1-pro-preview'), 'medium', [{ text: 'ok' }]);
		assert.deepStrictEqual((b.body().generationConfig as { thinkingConfig: object }).thinkingConfig, { thinkingLevel: 'MEDIUM' });
		const c = await run(p('gemini', 'gemini-3-pro-preview'), 'medium', [{ text: 'ok' }]);
		assert.deepStrictEqual((c.body().generationConfig as { thinkingConfig: object }).thinkingConfig, { thinkingLevel: 'HIGH' });
		const d = await run(p('gemini', 'gemini-3-flash-preview'), 'default', [{ text: 'ok' }]);
		assert.ok(!has(d.body(), 'generationConfig'));
	});

	test('Gemini: the key is a header, never in the URL; the thoughtSignature part is sent back unchanged', async () => {
		const { transport, result } = await run(p('gemini', 'gemini-3-flash-preview'), 'low', [
			{ tools: [{ name: 'anyagent_get_ticket_data', args: { ticket_id: 'X-1' }, signature: 'GSIG' }] },
			{ text: 'Done.' }
		]);
		assert.strictEqual(result.stopReason, 'done');
		const r0 = transport.requests[0];
		assert.ok(!r0.url.includes(KEY) && !/[?&]key=/.test(r0.url), r0.url);
		assert.match(r0.url, /:streamGenerateContent\?alt=sse$/);
		assert.strictEqual(r0.headers['x-goog-api-key'], KEY);
		const contents = transport.requests[1].body.contents as { role: string; parts: { functionCall?: object; thoughtSignature?: string; functionResponse?: { name: string } }[] }[];
		assert.deepStrictEqual(contents.map(c => c.role), ['user', 'model', 'user']);
		assert.strictEqual(contents[1].parts[0].thoughtSignature, 'GSIG');
		assert.ok(contents[1].parts[0].functionCall);
		assert.strictEqual(contents[2].parts[0].functionResponse!.name, 'anyagent_get_ticket_data');
	});

	test('OpenAI Responses fallback: reasoning items go back with the tool outputs; reasoning.effort sent', async () => {
		const { transport, result } = await run(p('openai', 'gpt-5-pro'), 'high', [
			{ status: 400, error: 'This model is only supported in v1/responses and not in v1/chat/completions.' },
			{ thinking: 'plan', tools: [{ name: 'anyagent_get_ticket_data', args: {}, id: 'fc_1' }] },
			{ text: 'Done.' }
		]);
		assert.strictEqual(result.stopReason, 'done');
		assert.ok(transport.requests[1].url.endsWith('/responses'));
		assert.deepStrictEqual(transport.requests[1].body.reasoning, { effort: 'high' });
		const input = transport.requests[2].body.input as { type?: string; role?: string }[];
		assert.deepStrictEqual(input.map(i => i.type ?? i.role), ['user', 'reasoning', 'function_call', 'function_call_output']);
	});
});
