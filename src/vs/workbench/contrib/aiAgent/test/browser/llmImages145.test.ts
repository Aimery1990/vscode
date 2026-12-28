/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentImage, IAgentLoopProvider, IMAGES_NOT_SUPPORTED_NOTICE, isImageRejection } from '../../common/agentLoop.js';
import { PICTURE_REFUSED_NOTICE } from '../../common/pictures.js';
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

	// ----- AI-35: pictures that tools give -----

	const tool = { name: 'look', description: 'look', inputSchema: { type: 'object', properties: {} } };
	/** The model calls look(name) once for every name, then answers. `reply`: what the server says instead to its n-th request. */
	async function looking(provider: IAgentLoopProvider, names: readonly string[], refusals: Readonly<Record<number, ScriptedReply>> = {}, userImages: IAgentImage[] = []) {
		const calls = names.map((name, i): ScriptedReply => ({ tools: [{ name: 'look', args: { name }, id: `c${i}` }] }));
		const replies: ScriptedReply[] = [];
		const answers = [...calls, { text: 'done' }];
		for (let n = 0; answers.length; n++) {
			replies.push(refusals[n] ?? answers.shift()!);
		}
		const transport = new FakeLlmTransport(replies);
		const steps: object[] = [];
		const result = await runAgentLoop(transport, { provider, systemPrompt: 'SYS', userMessage: 'Look', userImages, tools: [tool], effort: 'default', maxSteps: 30 }, {
			invokeTool: async call => ({ text: `text of ${call.args.name}`, images: [{ name: String(call.args.name), mimeType: 'image/png', base64: `DATA-${call.args.name}` }] }),
			onEvent: e => { if (e.kind === 'tool_result') { steps.push(e.outcome); } }
		}, CancellationToken.None);
		const sent = (n: number) => { const text = JSON.stringify(transport.requests[n].body); return [...new Set([...text.matchAll(/DATA-(\w+)/g)].map(m => m[1]))]; };
		return { transport, result, steps, sent, texts: JSON.stringify(transport.requests[transport.requests.length - 1].body) };
	}
	const local = p('custom-openai', 'gpu-llm', 'http://127.0.0.1:9/v1');

	test('AI-35 a picture of a tool follows its result in every format; who hears of the step gets no picture', async () => {
		const chat = await looking(local, ['a']);
		const messages = chat.transport.requests[1].body.messages as Record<string, unknown>[];
		assert.deepStrictEqual(messages.slice(-2), [
			{ role: 'tool', tool_call_id: 'c0', content: 'text of a' },
			{ role: 'user', content: [{ type: 'text', text: 'a:' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,DATA-a' } }] }
		]);
		assert.deepStrictEqual(chat.steps, [{ text: 'text of a' }]);
		const anthropic = lastOf((await looking(p('anthropic', 'claude-opus-5-5'), ['a'])).transport.requests[1].body.messages).content as Record<string, unknown>[];
		assert.deepStrictEqual(anthropic.map(b => b.type), ['tool_result', 'text', 'image']);
		const gemini = lastOf((await looking(p('gemini', 'gemini-3-pro'), ['a'])).transport.requests[1].body.contents).parts as Record<string, unknown>[];
		assert.deepStrictEqual(gemini.map(b => Object.keys(b)[0]), ['functionResponse', 'text', 'inline_data']);
		const responses = lastOf((await looking(p('openai', 'gpt-5-pro'), ['a'], { 0: { status: 400, error: 'This model is only supported in v1/responses' } })).transport.requests[2].body.input).content as Record<string, unknown>[];
		assert.deepStrictEqual(responses, [{ type: 'input_text', text: 'a:' }, { type: 'input_image', image_url: 'data:image/png;base64,DATA-a' }]);
	});

	test('AI-35 older pictures leave the conversation, seldom, and it says so in their place', async () => {
		for (const provider of [local, p('anthropic', 'claude-x'), p('gemini', 'gemini-x')]) {
			const r = await looking(provider, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
			assert.deepStrictEqual([6, 7, 8].map(r.sent), [['a', 'b', 'c', 'd', 'e', 'f'], ['e', 'f', 'g'], ['e', 'f', 'g', 'h']], provider.providerId);
			assert.ok(r.texts.includes('[a is not in this conversation any more: look at it again when you need it.]'), provider.providerId);
		}
	});

	test('AI-35 a model that takes no pictures: once more without them, the AI is told that it saw nothing, and none is sent again', async () => {
		for (const provider of [local, p('anthropic', 'claude-x'), p('gemini', 'gemini-x')]) {
			const r = await looking(provider, ['a', 'b'], { 1: { status: 400, error: 'gpu-llm is not a multimodal model' } });
			assert.deepStrictEqual([r.result.stopReason, r.result.notices, r.transport.requests.map((_, n) => r.sent(n))], ['done', [PICTURE_REFUSED_NOTICE], [[], ['a'], [], []]], provider.providerId);
			assert.ok(r.texts.includes('nobody has seen a.') && r.texts.includes('nobody has seen b.'), provider.providerId);
		}
	});

	test('AI-35 a model that takes only so many: the newest ones; one it does not take, after others: only that one is left out', async () => {
		const few = await looking(local, ['a', 'b', 'c', 'd'], { 2: { status: 400, error: 'At most 1 image(s) may be provided in one prompt.' } });
		assert.deepStrictEqual([few.result.notices, few.transport.requests.map((_, n) => few.sent(n))], [[], [[], ['a'], ['a', 'b'], ['b'], ['c'], ['d']]]);
		const one = await looking(local, ['a', 'b', 'c'], { 2: { status: 400, error: 'The image is too small.' } });
		assert.deepStrictEqual([one.result.notices, one.transport.requests.map((_, n) => one.sent(n))], [[], [[], ['a'], ['a', 'b'], ['a'], ['a', 'c']]]);
		assert.ok(one.texts.includes('the model did not take b: HTTP 400') && one.texts.includes('The image is too small.'));
		// the pictures of the user stay
		const beside = await looking(local, ['a', 'b'], { 2: { status: 400, error: 'At most 2 image(s) may be provided in one prompt.' } }, [IMG]);
		assert.deepStrictEqual([beside.result.notices, beside.sent(3), beside.texts.includes(IMG.base64)], [[], ['b'], true]);
	});

	test('isImageRejection: image / vision errors of 400-type statuses only', () => {
		assert.ok(isImageRejection(400, 'Invalid content type. image_url is only supported by certain models.'));
		assert.ok(isImageRejection(undefined, 'model does not support vision'));
		assert.ok(!isImageRejection(401, 'image'));
		assert.ok(!isImageRejection(400, 'Unrecognized request argument supplied: reasoning_effort'));
	});
});
