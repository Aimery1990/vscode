/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Event } from '../../../../../base/common/event.js';
import { IRequestOptions } from '../../../../../base/parts/request/common/request.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IMainProcessService } from '../../../../../platform/ipc/common/mainProcessService.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { cardThinkingStates } from '../../../aiAgent/common/cardThinking.js';
import { AgentEffort } from '../../../aiAgent/common/agentLoop.js';
import { accountSecretKey, accountStorageKey } from '../../../customModules/common/anyagentAccountData.js';
import { promptCardSettings } from '../../../customModules/common/promptCardSettings.js';
import { AgentCredentialService } from '../../browser/agentCredentialService.js';
import { IPromptHistoryMessage } from '../../common/agentsManager.js';

/* CI-273: the requests of an AI Prompt card (executePrompt) with and without a thinking strength. */
suite('CI-273 AI Prompt card requests', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const CREDS = [
		{ id: 'own', name: 'Own', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', isEnabled: true, cachedModels: ['gpu-llm', 'their-model'] },
		{ id: 'claude', name: 'C', providerId: 'anthropic', isEnabled: true },
		{ id: 'gem', name: 'G', providerId: 'gemini', isEnabled: true },
		{ id: 'oai', name: 'O', providerId: 'openai', isEnabled: true }
	];
	interface ISent { url: string; body: Record<string, unknown> }

	async function service(reply: (sent: ISent) => { status: number; text: string }) {
		const storage = store.add(new InMemoryStorageService());
		const secrets = new TestSecretStorageService();
		storage.store(accountStorageKey('workbench.agentsManager.credentials', storage), JSON.stringify(CREDS), StorageScope.PROFILE, StorageTarget.USER);
		for (const c of CREDS) {
			await secrets.set(`${accountSecretKey('credential', storage)}:${c.id}`, 'sk-test');
		}
		const sent: ISent[] = [];
		const channel = {
			call: async (_command: string, args: [IRequestOptions]) => {
				const s: ISent = { url: args[0].url ?? '', body: JSON.parse(args[0].data ?? '{}') };
				sent.push(s);
				const r = reply(s);
				return [{ statusCode: r.status, headers: {} }, VSBuffer.fromString(r.text)];
			}
		};
		const s = store.add(new AgentCredentialService(storage, secrets,
			{ onDidChangeIdentity: Event.None, identity: undefined } as unknown as IAnyAgentIdentityService,
			{ getChannel: () => channel } as unknown as IMainProcessService));
		return { s, sent };
	}
	const HISTORY: IPromptHistoryMessage[] = [{ role: 'user', content: 'Q1' }, { role: 'assistant', content: 'A1' }];
	const sse = (text: string) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\ndata: [DONE]\n\n`;
	const plain = (s: ISent) => ({
		status: 200, text: s.url.includes('anthropic') ? JSON.stringify({ content: [{ type: 'text', text: 'ok' }] })
			: s.url.includes('google') ? JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] })
				: s.body.stream ? sse('ok') : JSON.stringify({ choices: [{ message: { content: 'ok' } }] })
	});

	test('an older card without a value sends exactly the request from before this setting (first question and a follow-up)', async () => {
		const strength = promptCardSettings({ targetProvider: 'custom-openai', targetModel: 'gpu-llm' }, { userPrompt: 'Q' }, false).thinking;
		assert.strictEqual(strength, 'default');
		// the bodies as they were before CI-273, written out
		const expected: Record<string, [model: string, body: object, next: object]> = {
			own: ['gpu-llm', { model: 'gpu-llm', messages: [{ role: 'user', content: 'Q2' }] }, { model: 'gpu-llm', messages: [{ role: 'user', content: 'Q1' }, { role: 'assistant', content: 'A1' }, { role: 'user', content: 'Q2' }] }],
			oai: ['gpt-5.5', { model: 'gpt-5.5', messages: [{ role: 'user', content: 'Q2' }] }, { model: 'gpt-5.5', messages: [{ role: 'user', content: 'Q1' }, { role: 'assistant', content: 'A1' }, { role: 'user', content: 'Q2' }] }],
			claude: ['claude-opus-5-6', { model: 'claude-opus-5-6', max_tokens: 8192, messages: [{ role: 'user', content: 'Q2' }] }, { model: 'claude-opus-5-6', max_tokens: 8192, messages: [{ role: 'user', content: 'Q1' }, { role: 'assistant', content: 'A1' }, { role: 'user', content: 'Q2' }] }],
			gem: ['gemini-4-neon', { contents: [{ parts: [{ text: 'Q2' }] }] }, { contents: [{ role: 'user', parts: [{ text: 'Q1' }] }, { role: 'model', parts: [{ text: 'A1' }] }, { role: 'user', parts: [{ text: 'Q2' }] }] }]
		};
		for (const [cred, [model, first, next]] of Object.entries(expected)) {
			const providerId = CREDS.find(c => c.id === cred)!.providerId;
			for (const thinking of [undefined, strength] as (AgentEffort | undefined)[]) {
				const { s, sent } = await service(plain);
				await s.executePrompt(model, 'Q2', undefined, providerId, cred, undefined, thinking);
				await s.executePrompt(model, 'Q2', undefined, providerId, cred, HISTORY, thinking);
				assert.strictEqual(JSON.stringify(sent.map(x => x.body)), JSON.stringify([first, next]), cred);
			}
		}
	});

	test('each strength in every round; the answer is the same shape', async () => {
		const { s, sent } = await service(plain);
		for (const [e, level] of [['low', 'low'], ['medium', 'high'], ['high', 'xhigh']] as const) {
			sent.length = 0;
			assert.deepStrictEqual(await s.executePrompt('gpu-llm', 'Q2', 'SYS', 'custom-openai', 'own', undefined, e), { success: true, text: 'ok' });
			await s.executePrompt('gpu-llm', 'Q2', undefined, 'custom-openai', 'own', HISTORY, e);
			assert.deepStrictEqual(sent.map(x => x.body.reasoning_effort), [level, level]);
			assert.deepStrictEqual(sent[0].body.messages, [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'Q2' }]);
			assert.deepStrictEqual(sent[1].body.messages, [{ role: 'user', content: 'Q1' }, { role: 'assistant', content: 'A1' }, { role: 'user', content: 'Q2' }]);
		}
	});

	test('an unknown model: one request without any thinking field, the same as without a strength', async () => {
		for (const e of ['low', 'medium', 'high'] as const) {
			const { s, sent } = await service(plain);
			assert.strictEqual((await s.executePrompt('their-model', 'Q', undefined, 'custom-openai', 'own', undefined, e)).success, true);
			assert.strictEqual(JSON.stringify(sent.map(x => x.body)), JSON.stringify([{ model: 'their-model', messages: [{ role: 'user', content: 'Q' }] }]));
		}
	});

	test('a server that cannot take this way of asking still answers (without a strength); a wrong key is an error without the key', async () => {
		const odd = await service(x => x.body.stream ? { status: 400, text: '{"error":{"message":"stream is not allowed"}}' } : plain(x));
		assert.deepStrictEqual(await odd.s.executePrompt('gpu-llm', 'Q', undefined, 'custom-openai', 'own', undefined, 'high'), { success: true, text: 'ok' });
		const denied = await service(() => ({ status: 401, text: '{"error":{"message":"bad key sk-test"}}' }));
		const r = await denied.s.executePrompt('gpu-llm', 'Q', undefined, 'custom-openai', 'own', undefined, 'high');
		assert.ok(!r.success && !r.error!.includes('sk-test'), r.error);
		assert.strictEqual(denied.sent.length, 1);
	});

	test('AnyAgent\'s tools report what a strength really uses', async () => {
		await service(plain);
		const card = (type: string, model: string, strength: string) => ({ type, label: `${type} ${model}`, targetProvider: 'custom-openai', targetModel: model, targetCredentialId: 'own', ...(type === 'ai_agent' ? { agentEffort: strength } : { promptThinking: strength }) });
		assert.deepStrictEqual(cardThinkingStates([card('ai_agent', 'gpu-llm', 'high'), card('prompt', 'their-model', 'deep'), card('prompt', 'gpu-llm', 'default'), { type: 'python' }]), [
			{ card: 'ai_agent gpu-llm', saved: 'high', used: 'Deep: "xhigh"' },
			{ card: 'prompt their-model', saved: 'high', used: 'Model default' }
		]);
	});

	test('CI-306: one rule for every model: refused, blocked or without an answer is an error, and it is asked once', async () => {
		const own = 'custom-openai', chat = (c: object) => ({ choices: [c] });
		for (const [providerId, cred, model, reply, status, says] of [
			['anthropic', 'claude', 'claude-opus-5-6', { content: [{ type: 'text', text: 'A part' }], stop_reason: 'refusal', stop_details: { explanation: 'Not this: max_tokens.' } }, 200, 'refused to answer this request: Not this: max_tokens.'],
			['openai', 'oai', 'gpt-6.1-sol', chat({ message: { content: null, refusal: 'I cannot.' }, finish_reason: 'stop' }), 200, 'refused to answer this request: I cannot.'],
			['gemini', 'gem', 'gemini-4-neon', { promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }, 200, 'refused to answer this request.'],
			['gemini', 'gem', 'gemini-4-neon', { candidates: [{ finishReason: 'SAFETY', content: { parts: [{ text: 'A part' }] } }] }, 200, 'refused to answer this request.'],
			[own, 'own', 'kimi-k2', chat({ message: { content: 'A part' }, finish_reason: 'content_filter' }), 200, 'refused to answer this request.'],
			[own, 'own', 'some-new-model', { error: { code: 'data_inspection_failed', message: 'Input data may contain inappropriate content.' } }, 400, 'refused to answer this request: Input data may contain inappropriate content.'],
			[own, 'own', 'some-new-model', chat({ message: { content: '' }, finish_reason: 'stop' }), 200, 'sent no answer.'],
			[own, 'own', 'some-new-model', { odd: true }, 200, 'sent no answer.'],
			['anthropic', 'claude', 'claude-opus-5-6', { content: [], stop_reason: 'end_turn' }, 200, 'sent no answer.'],
			['gemini', 'gem', 'gemini-4-neon', { candidates: [{ finishReason: 'STOP' }] }, 200, 'sent no answer.']
		] as const) {
			const { s, sent } = await service(() => ({ status, text: JSON.stringify(reply) }));
			const r = await s.executePrompt(model, 'Q', 'SYS', providerId, cred);
			assert.ok(!r.success && r.noAnswer && r.text === undefined, JSON.stringify(r));
			assert.ok(r.error!.startsWith(`The model "${model}" ${says}\n\nOriginal error: {`), r.error);
			assert.strictEqual(sent.length, 1, model);
		}
	});

	test('CI-306: ordinary words that say no are an answer; a remark beside an answer too', async () => {
		for (const message of [{ content: 'Sorry, I cannot help: content policy.' }, { content: 'Here it is.', refusal: 'image_1' }]) {
			const { s } = await service(() => ({ status: 200, text: JSON.stringify({ choices: [{ message, finish_reason: 'stop' }] }) }));
			assert.deepStrictEqual(await s.executePrompt('their-model', 'Q', undefined, 'custom-openai', 'own'), { success: true, text: message.content });
		}
	});
});
