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

	test('CI-306: a refusal of Claude is an error with its reason, asked once, also after a part of an answer', async () => {
		const details = { category: 'cyber', explanation: 'Not allowed: max_tokens and other words.' };
		for (const [content, stop_details, says] of [
			[[], details, ': Not allowed: max_tokens and other words.\n'],
			[[{ type: 'text', text: 'Here is a part' }], details, ': Not allowed: max_tokens and other words.\n'],
			[[], null, '.\n']
		] as const) {
			const { s, sent } = await service(() => ({ status: 200, text: JSON.stringify({ model: 'claude-opus-5-6', content, stop_reason: 'refusal', stop_details }) }));
			const r = await s.executePrompt('claude-opus-5-6', 'Q', undefined, 'anthropic', 'claude');
			assert.deepStrictEqual(r, { success: false, refused: true, error: `The model "claude-opus-5-6" refused to answer this request${says}\nOriginal error: ${JSON.stringify({ stop_reason: 'refusal', stop_details })}` });
			assert.strictEqual(sent.length, 1);
		}
	});
});
