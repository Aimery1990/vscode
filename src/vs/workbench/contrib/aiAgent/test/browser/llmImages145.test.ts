/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentImage, IAgentLoopProvider, IMAGES_NOT_SUPPORTED_NOTICE, isImageRejection } from '../../common/agentLoop.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

/*
 * UI-145: images attached in Agent Central reach the model in each provider's own format, with the current user
 * message only; a model that refuses images gets the message once more without them and a notice; the image data is
 * not counted as text when the request is fitted to the model's limit.
 */
suite('UI-145 images in model requests', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const IMG: IAgentImage = { name: 'shot.png', mimeType: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUg' };
	const IMG2: IAgentImage = { name: 'b.jpg', mimeType: 'image/jpeg', base64: '/9j/4AAQSkZJRg' };
	const p = (providerId: string, model: string, baseUrl?: string): IAgentLoopProvider => ({ providerId, model, apiKey: 'k-123456', baseUrl });
	async function run(provider: IAgentLoopProvider, replies: ScriptedReply[], images: IAgentImage[] = [IMG, IMG2], maxInputChars?: number) {
		const transport = new FakeLlmTransport(replies);
		const result = await runAgentLoop(transport, {
			provider, systemPrompt: 'SYS', userMessage: 'What is in these?', userImages: images,
			history: [{ role: 'user', text: 'earlier question' }, { role: 'assistant', text: 'earlier answer' }],
			tools: [], effort: 'default', maxSteps: 3, maxInputChars
		}, { invokeTool: async () => ({ text: 'x' }) }, CancellationToken.None);
		return { result, transport };
	}
	const lastOf = (arr: unknown) => (arr as Record<string, unknown>[])[(arr as unknown[]).length - 1];

	test('OpenAI-compatible (aliyun): text + image_url data URLs in the current user message; history stays text', async () => {
		const { transport } = await run(p('aliyun', 'qwen-vl-max', 'http://127.0.0.1:9/v1'), [{ text: 'ok' }]);
		const msgs = transport.requests[0].body.messages as Record<string, unknown>[];
		assert.strictEqual(msgs[1].content, 'earlier question');
		assert.deepStrictEqual(lastOf(msgs).content, [
			{ type: 'text', text: 'What is in these?' },
			{ type: 'image_url', image_url: { url: `data:image/png;base64,${IMG.base64}` } },
			{ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${IMG2.base64}` } }
		]);
	});

	test('Anthropic: base64 image blocks before the text', async () => {
		const { transport } = await run(p('anthropic', 'claude-opus-5-5'), [{ text: 'ok' }]);
		const content = lastOf(transport.requests[0].body.messages).content as Record<string, unknown>[];
		assert.deepStrictEqual(content[0], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: IMG.base64 } });
		// CI-191: the end of the request is a prompt-cache breakpoint
		assert.deepStrictEqual(content[2], { type: 'text', text: 'What is in these?', cache_control: { type: 'ephemeral' } });
	});

	test('Gemini: inline_data parts after the text', async () => {
		const { transport } = await run(p('gemini', 'gemini-3-pro'), [{ text: 'ok' }]);
		const parts = lastOf(transport.requests[0].body.contents).parts as Record<string, unknown>[];
		assert.deepStrictEqual(parts, [{ text: 'What is in these?' }, { inline_data: { mime_type: 'image/png', data: IMG.base64 } }, { inline_data: { mime_type: 'image/jpeg', data: IMG2.base64 } }]);
	});

	test('Responses API fallback keeps the images (input_text + input_image)', async () => {
		const { transport } = await run(p('openai', 'gpt-5-pro'), [{ status: 400, error: 'This model is only supported in v1/responses' }, { text: 'ok' }]);
		const content = lastOf(transport.requests[1].body.input).content as Record<string, unknown>[];
		assert.deepStrictEqual(content[0], { type: 'input_text', text: 'What is in these?' });
		assert.deepStrictEqual(content[1], { type: 'input_image', image_url: `data:image/png;base64,${IMG.base64}` });
	});

	test('a model without image input: sent once more as text only, with the plain notice', async () => {
		for (const provider of [p('aliyun', 'qwen-plus', 'http://127.0.0.1:9/v1'), p('anthropic', 'claude-x'), p('gemini', 'gemini-x')]) {
			const { transport, result } = await run(provider, [{ status: 400, error: 'The model does not support image input.' }, { text: 'answer' }]);
			assert.strictEqual(result.stopReason, 'done', provider.providerId);
			assert.deepStrictEqual(result.notices, [IMAGES_NOT_SUPPORTED_NOTICE], provider.providerId);
			const second = JSON.stringify(transport.requests[1].body);
			assert.ok(!second.includes(IMG.base64), provider.providerId);
			assert.ok(second.includes('What is in these?'), provider.providerId);
		}
	});

	test('image data is not counted as text: a large image does not shorten the history', async () => {
		const big: IAgentImage = { name: 'big.png', mimeType: 'image/png', base64: 'A'.repeat(200_000) };
		const { result, transport } = await run(p('aliyun', 'qwen-vl-max', 'http://127.0.0.1:9/v1'), [{ text: 'ok' }], [big], 50_000);
		assert.deepStrictEqual(result.notices, []);
		assert.strictEqual((transport.requests[0].body.messages as Record<string, unknown>[])[1].content, 'earlier question');
	});

	test('no images: the user message stays a plain string', async () => {
		// CI-191: a model without explicit cache markers (qwen-plus gets a marked text block instead)
		const { transport } = await run(p('aliyun', 'qwen-vl-max', 'http://127.0.0.1:9/v1'), [{ text: 'ok' }], []);
		assert.strictEqual(lastOf(transport.requests[0].body.messages).content, 'What is in these?');
	});

	test('isImageRejection: image / vision errors of 400-type statuses only', () => {
		assert.ok(isImageRejection(400, 'Invalid content type. image_url is only supported by certain models.'));
		assert.ok(isImageRejection(undefined, 'model does not support vision'));
		assert.ok(!isImageRejection(401, 'image'));
		assert.ok(!isImageRejection(400, 'Unrecognized request argument supplied: reasoning_effort'));
	});
});
