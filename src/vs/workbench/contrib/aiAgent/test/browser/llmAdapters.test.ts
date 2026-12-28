/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentEffort, AgentLoopEvent, IAgentLoopProvider } from '../../common/agentLoop.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

const has = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

/*
 * CI-140: the provider adapters: the reasoning strength reaches each provider's request in its own parameter, a
 * rejected parameter is corrected without a notice (CI-273), Anthropic thinking blocks and Gemini thought signatures are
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

	test('OpenAI reasoning models: the lowest / middle / highest reasoning_effort of the model; Model default sends nothing', async () => {
		for (const [e, level] of [['low', 'low'], ['medium', 'medium'], ['high', 'xhigh']] as const) {
			const { body } = await run(p('openai', 'gpt-5.5', 'https://api.openai.com/v1'), e, [{ text: 'ok' }]);
			assert.strictEqual(body().reasoning_effort, level);
		}
		const { body } = await run(p('openai', 'gpt-5.5'), 'default', [{ text: 'ok' }]);
		assert.ok(!has(body(), 'reasoning_effort'));
	});

	test('OpenAI non-reasoning model (gpt-4o, unknown): nothing sent, no notice', async () => {
		const { body, result } = await run(p('openai', 'gpt-4o'), 'high', [{ text: 'ok' }]);
		assert.ok(!has(body(), 'reasoning_effort'));
		assert.deepStrictEqual(result.notices, []);
	});

	test('custom-openai: an unknown model gets nothing (one request); a known one its level', async () => {
		for (const e of ['low', 'medium', 'high'] as const) {
			const { transport, result } = await run(p('custom-openai', 'my-model', 'http://127.0.0.1:9/v1'), e, [{ text: 'answer' }]);
			assert.strictEqual(transport.requests.length, 1);
			assert.ok(!/reasoning|thinking|effort/.test(JSON.stringify(transport.requests[0].body)));
			assert.deepStrictEqual(result.notices, []);
		}
		const { body } = await run(p('custom-openai', 'gpu-llm', 'http://127.0.0.1:9/v1'), 'high', [{ text: 'answer' }]);
		assert.strictEqual(body().reasoning_effort, 'xhigh');
	});

	test('AI-37: what a compatible server calls "reasoning" is the thinking too; with both names it is there once; it is never sent back', async () => {
		for (const thinkingAs of [['reasoning_content'], ['reasoning'], ['reasoning', 'reasoning_content']]) {
			const { events, transport, result } = await run(p('custom-openai', 'gpu-llm', 'http://127.0.0.1:9/v1'), 'default', [
				{ thinking: 'I should read the ticket.', thinkingAs, tools: [{ name: 'anyagent_get_ticket_data', args: { ticket_id: 'X-1' } }] }, { text: 'done' }
			]);
			assert.deepStrictEqual([events.filter(e => e.kind === 'thinking').map(e => e.text), result.finalText], [['I should read the ticket.'], 'done'], thinkingAs.join());
			assert.ok(!JSON.stringify(transport.requests[1].body).includes('I should read'), thinkingAs.join());
		}
	});

	test('Alibaba Cloud (aliyun) older Qwen: enable_thinking + thinking_budget 1024 / 8192 / 24576; newer: reasoning_effort; endpoint of the credential', async () => {
		const budgets = { low: 1024, medium: 8192, high: 24576 } as const;
		for (const e of ['low', 'medium', 'high'] as const) {
			const { body, transport } = await run(p('aliyun', 'qwen3.7-flash', 'https://dashscope-us.aliyuncs.com/compatible-mode/v1'), e, [{ text: 'ok', thinking: 'hmm' }]);
			assert.strictEqual(body().enable_thinking, true);
			assert.strictEqual(body().thinking_budget, budgets[e]);
			assert.strictEqual(transport.requests[0].url, 'https://dashscope-us.aliyuncs.com/compatible-mode/v1/chat/completions');
		}
		const { body } = await run(p('aliyun', 'qwen3.8-flash', 'https://dashscope-us.aliyuncs.com/compatible-mode/v1'), 'high', [{ text: 'ok' }]);
		assert.strictEqual(body().reasoning_effort, 'xhigh');
		assert.ok(!has(body(), 'enable_thinking') && !has(body(), 'thinking_budget'), 'never both');
	});

	test('Anthropic newer models: thinking adaptive + output_config.effort; older: thinking budget below max_tokens; claude-3-5: nothing', async () => {
		const a = await run(p('anthropic', 'claude-opus-5-5'), 'low', [{ text: 'ok' }]);
		assert.deepStrictEqual(a.body().thinking, { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } });
		assert.deepStrictEqual(a.body().output_config, { effort: 'low' });
		assert.strictEqual(a.transport.requests[0].headers['x-api-key'], KEY);
		const b = await run(p('anthropic', 'claude-haiku-4-5-20251001'), 'high', [{ text: 'ok' }]);
		assert.deepStrictEqual(b.body().thinking, { type: 'enabled', budget_tokens: 24576 });
		assert.ok((b.body().max_tokens as number) > 24576);
		assert.ok(!has(b.body(), 'output_config'));
		const c = await run(p('anthropic', 'claude-3-5-sonnet-20241022'), 'medium', [{ text: 'ok' }]);
		assert.ok(!has(c.body(), 'thinking'));
		assert.deepStrictEqual(c.result.notices, []);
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

	test('AI-81: Claude refuses: the run ends with the reason, nothing is asked again and no call of that reply is run', async () => {
		const model = p('anthropic', 'claude-opus-5-5'), details = { type: 'refusal', category: 'cyber', explanation: 'This request was declined because it could enable cyber harm.' };
		const a = await run(model, 'medium', [{ refused: details }]);
		assert.deepStrictEqual([a.transport.requests.length, a.result.stopReason, a.result.finalText, a.result.unreachable], [1, 'error', '', undefined]);
		assert.strictEqual(a.result.error, `The model "claude-opus-5-5" refused to answer this request: This request was declined because it could enable cyber harm.\n\nOriginal error: {"stop_reason":"refusal","stop_details":${JSON.stringify(details)}}`);
		// (it had begun, and asked for a tool)
		const b = await run(model, 'medium', [{ text: 'First I read', tools: [{ name: 'anyagent_get_ticket_data', args: { ticket_id: 'X-1' } }], refused: null }]);
		assert.deepStrictEqual([b.transport.requests.length, b.result.stopReason, b.result.finalText, b.result.toolCalls, b.events.some(e => e.kind === 'tool_call')], [1, 'error', '', 0, false]);
		assert.strictEqual(b.result.error, 'The model "claude-opus-5-5" refused to answer this request.\n\nOriginal error: {"stop_reason":"refusal","stop_details":null}');
	});

	test('AI-81: what Claude wrote until it refused is paid for, so it counts; also a first try without an answer', async () => {
		const model = p('anthropic', 'claude-opus-4-8'), read = { tools: [{ name: 'anyagent_get_ticket_data', args: { ticket_id: 'X-1' } }] };
		const a = await run(model, 'high', [{ ...read, usage: { input: 1000, output: 20, cached: 900 } }, { text: 'Now', refused: null, usage: { input: 1500, output: 400, cached: 1400 } }]);
		assert.deepStrictEqual([a.result.usage, a.events.filter(e => e.kind === 'usage').map(e => e.usage.input)], [{ input: 2500, output: 420, cached: 2300 }, [1000, 1500]]);
		assert.deepStrictEqual(a.events.flatMap(e => e.kind === 'usage' ? [e.failed] : []), [undefined, true]);
		assert.deepStrictEqual(a.result.usageByModel, { 'claude-opus-4-8': a.result.usage });
		const b = await run(model, 'high', [{ thinking: 'long', cutOff: true, usage: { input: 1000, output: 5000 } }, { text: 'Now', refused: null, usage: { input: 1000, output: 1, cached: 900 } }]);
		assert.deepStrictEqual([b.transport.requests.length, b.result.stopReason, b.result.usage], [2, 'error', { input: 2000, output: 5001, cached: 900 }]);
		const c = await run(model, 'high', [{ thinking: 'long', cutOff: true, usage: { input: 1000, output: 5000 } }, { status: 400, error: 'bad' }]);
		assert.deepStrictEqual([c.result.stopReason, c.result.usage], ['error', { input: 1000, output: 5000 }]);
		// (before the first word only some of them are paid for; the tokens are told all the same)
		const early = async (category: string | null) => (await run(model, 'high', [{ refused: { type: 'refusal', category }, usage: { input: 1000, output: 0 } }])).result.usage.input;
		assert.deepStrictEqual([await early('cyber'), await early(null), await early('reasoning_extraction')], [0, 0, 1000]);
	});

	test('Gemini 2.5 flash-lite: thinkingBudget; Gemini 3: thinkingLevel (3-pro has no MEDIUM: Standard is its default HIGH); never both', async () => {
		const a = await run(p('gemini', 'gemini-2.5-flash-lite'), 'medium', [{ text: 'ok' }]);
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
