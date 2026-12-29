/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { bufferToStream, VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { createLlmAdapter } from '../../browser/llmProviders/createLlmAdapter.js';
import { paidFor, RefusedError } from '../../browser/llmProviders/llmHttp.js';
import { ReplyEnd } from '../../common/replyEnd.js';

/* CI-306: one rule for every model: a refused or blocked reply is an error. */
suite('CI-306 a reply that was refused', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const refused = (pieces: object[], hasAnswer = false) => {
		const end = new ReplyEnd();
		pieces.forEach(p => end.read(p));
		return end.refused('any-model', hasAnswer);
	};

	test('the word that says why it ended decides, whatever server or model it is', () => {
		for (const piece of [
			{ stop_reason: 'refusal', stop_details: null },
			{ delta: { stop_reason: 'refusal' } },
			{ choices: [{ finish_reason: 'content_filter' }] },
			{ choices: [{ finish_reason: 'sensitive' }] },
			{ choices: [{ finish_reason: 'a_new_safety_stop' }] },
			{ candidates: [{ finishReason: 'PROHIBITED_CONTENT' }] },
			{ promptFeedback: { blockReason: 'OTHER' } },
			{ status: 'incomplete', incomplete_details: { reason: 'content_filter' } }
		]) {
			assert.ok(refused([piece])?.startsWith('The model "any-model" refused to answer this request.\n\nOriginal error: {'), JSON.stringify(piece));
			assert.ok(refused([piece], true), `also after a part of an answer: ${JSON.stringify(piece)}`);
		}
	});

	test('an ordinary end is none, also one nobody has heard of; the words of an answer are never judged', () => {
		for (const piece of [
			...['stop', 'length', 'tool_calls', 'eos', null].map(finish_reason => ({ choices: [{ finish_reason, message: { content: 'I refuse. Content policy, safety filter.', refusal: null } }] })),
			...['end_turn', 'max_tokens', 'tool_use', 'stop_sequence', 'model_context_window_exceeded'].map(stop_reason => ({ stop_reason, content: [{ type: 'text', text: 'I refuse' }] })),
			...['STOP', 'MAX_TOKENS'].map(finishReason => ({ candidates: [{ finishReason }] })),
			{ incomplete_details: { reason: 'max_output_tokens' } }, { incomplete_details: null }, {}, null, 'text'
		]) {
			assert.strictEqual(refused([piece as object], true), undefined, JSON.stringify(piece));
			assert.strictEqual(refused([piece as object], false), undefined, JSON.stringify(piece));
		}
	});

	test('its reason is told, from whatever field it came; a remark beside an answer is no refusal', () => {
		assert.strictEqual(refused([{ delta: { stop_reason: 'refusal', stop_details: { explanation: 'Not this.' } } }]), 'The model "any-model" refused to answer this request: Not this.\n\nOriginal error: {"stop_reason":"refusal","stop_details":{"explanation":"Not this."}}');
		assert.ok(refused([{ candidates: [{ finishReason: 'SAFETY', finishMessage: 'Too dangerous.' }] }])?.includes('request: Too dangerous.'));
		assert.ok(refused([{ output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'I cannot.' }] }] }])?.includes('request: I cannot.'));
		const said = [{ choices: [{ delta: { refusal: 'I am ' } }] }, { choices: [{ delta: { refusal: 'sorry.' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }];
		assert.ok(refused(said)?.includes('request: I am sorry.'));
		assert.strictEqual(refused(said, true), undefined);
	});

	test('in an AI Agent run: every API ends with the same error, asked once, nothing of it is run, its cost is known', async () => {
		const call = { index: 0, id: 'c', type: 'function', function: { name: 'x', arguments: '{}' } };
		const sse = (...pieces: object[]) => pieces.map(p => `data: ${JSON.stringify(p)}\n\n`).join('');
		for (const [providerId, model, body] of [
			['custom-openai', 'kimi-k2', sse({ choices: [{ delta: { content: 'A part' } }] }, { choices: [{ delta: { tool_calls: [call] } }] }, { choices: [{ delta: {}, finish_reason: 'content_filter' }] }, { choices: [], usage: { prompt_tokens: 100, completion_tokens: 7 } })],
			['openai', 'gpt-4o', sse({ choices: [{ delta: { refusal: 'No.' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }, { choices: [], usage: { prompt_tokens: 100, completion_tokens: 7 } })],
			['gemini', 'gemini-4-neon', sse({ promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 7 } })],
			['gemini', 'gemini-4-neon', sse({ candidates: [{ content: { parts: [{ text: 'A part' }] } }] }, { candidates: [{ finishReason: 'SPII' }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 7 } })],
			['anthropic', 'claude-opus-4-8', sse({ type: 'message_start', message: { usage: { input_tokens: 100 } } }, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'A' } }, { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'refusal', stop_details: null }, usage: { output_tokens: 7 } })]
		] as const) {
			let asked = 0;
			const adapter = createLlmAdapter({
				transport: { request: async () => { asked++; return { res: { statusCode: 200, headers: {} }, stream: bufferToStream(VSBuffer.fromString(body)) }; } },
				provider: { providerId, model, apiKey: 'k', baseUrl: 'http://127.0.0.1:9/v1' }, systemPrompt: '', userMessage: 'Q', history: [], tools: [], effort: 'default'
			});
			await assert.rejects(adapter.runTurn({ token: CancellationToken.None, onText: () => { }, onThinking: () => { }, onNotice: () => { } }), err => {
				assert.ok(err instanceof RefusedError && err.message.startsWith(`The model "${model}" refused to answer this request`), String(err));
				assert.deepStrictEqual(paidFor(err), { input: 100, output: 7 }, model);
				return true;
			});
			assert.strictEqual(asked, 1, model);
		}
	});
});
