/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IChatModelCredential, modelsOfCredential, resolveChatModel, sameChatModel, webChatModels } from '../../common/agentCentralChatSettings.js';

const cheap: IChatModelCredential = { id: 'k1', name: 'Cheap key', providerId: 'openai', cachedModels: ['cheap-a', 'cheap-b'] };
const paid: IChatModelCredential = { id: 'k2', name: 'Paid key', providerId: 'anthropic', cachedModels: ['paid-x', 'paid-y'] };
const off: IChatModelCredential = { id: 'k3', name: 'Off key', providerId: 'gemini', cachedModels: ['off-1'], isEnabled: false };
const creds = [cheap, paid, off];

suite('Agent Central: one rule for the model of a chat (CI-240)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the chat\'s own model wins over the last pick and the Default Model', () => {
		assert.deepStrictEqual(resolveChatModel({ credentialId: 'k2', modelId: 'paid-y' }, creds, { credentialId: 'k1', modelId: 'cheap-a' }, { credentialId: 'k1', modelId: 'cheap-b' }), { credentialId: 'k2', modelId: 'paid-y' });
	});

	test('a chat without its own model gets the last pick, then the Default Model, then the first key', () => {
		assert.deepStrictEqual(resolveChatModel(undefined, creds, { credentialId: 'k2', modelId: 'paid-x' }, undefined), { credentialId: 'k2', modelId: 'paid-x' });
		assert.deepStrictEqual(resolveChatModel(undefined, creds, undefined, { credentialId: 'k2', modelId: 'paid-y' }), { credentialId: 'k2', modelId: 'paid-y' });
		assert.deepStrictEqual(resolveChatModel(undefined, creds, undefined, { providerId: 'anthropic', modelId: 'paid-y' }), { credentialId: 'k2', modelId: 'paid-y' });
		assert.deepStrictEqual(resolveChatModel(undefined, creds, undefined, undefined), { credentialId: 'k1', modelId: 'cheap-a' });
	});

	test('a model that is gone (deleted model, turned-off key) is never used', () => {
		assert.deepStrictEqual(resolveChatModel({ credentialId: 'k2', modelId: 'removed' }, creds, { credentialId: 'k1', modelId: 'cheap-b' }, undefined), { credentialId: 'k1', modelId: 'cheap-b' });
		assert.deepStrictEqual(resolveChatModel({ credentialId: 'k3', modelId: 'off-1' }, creds, undefined, undefined), { credentialId: 'k1', modelId: 'cheap-a' });
		// the last pick's key still exists but its model is gone: that key's Default Model, else its first model
		assert.deepStrictEqual(resolveChatModel(undefined, creds, { credentialId: 'k2', modelId: 'gone' }, { credentialId: 'k2', modelId: 'paid-y' }), { credentialId: 'k2', modelId: 'paid-y' });
		assert.deepStrictEqual(resolveChatModel(undefined, creds, { credentialId: 'k2', modelId: 'gone' }, undefined), { credentialId: 'k2', modelId: 'paid-x' });
		assert.strictEqual(resolveChatModel(undefined, [off], undefined, undefined), undefined);
	});

	test('UI-273: a speech model is not offered, and a chat that has one goes on with the Default Model', () => {
		const openai: IChatModelCredential = { id: 'k4', name: 'OpenAI', providerId: 'openai', cachedModels: ['tts-1', 'gpt-5.4', 'whisper-1', 'text-embedding-3-small'] };
		const speech: IChatModelCredential = { id: 'k5', name: 'Speech only', providerId: 'custom', cachedModels: ['whisper-large-v3-turbo'] };
		const whisper = { credentialId: 'k4', modelId: 'whisper-1' };
		assert.deepStrictEqual([
			modelsOfCredential(openai), modelsOfCredential(speech),
			webChatModels([openai, speech], undefined).providers.map(p => p.name),
			resolveChatModel(whisper, [speech, openai, cheap], whisper, { credentialId: 'k1', modelId: 'cheap-b' }),
			resolveChatModel(whisper, [speech, openai, cheap], whisper, undefined),
			resolveChatModel(undefined, [speech], undefined, undefined)
		], [
			['gpt-5.4'], [], ['OpenAI'], { credentialId: 'k1', modelId: 'cheap-b' }, { credentialId: 'k4', modelId: 'gpt-5.4' }, undefined
		]);
	});

	test('the website gets the same model as "current" that the computer sends with', () => {
		const own = { credentialId: 'k2', modelId: 'paid-y' };
		const used = resolveChatModel(own, creds, { credentialId: 'k1', modelId: 'cheap-a' }, undefined);
		const forWeb = webChatModels(creds, used);
		assert.deepStrictEqual(forWeb.current, { credential_id: 'k2', model_id: 'paid-y' });
		assert.deepStrictEqual(forWeb.providers.map(p => p.credential_id), ['k1', 'k2']);
		assert.ok(sameChatModel(used, own));
		assert.ok(!sameChatModel(used, { credentialId: 'k1', modelId: 'cheap-a' }));
		assert.ok(!sameChatModel(undefined, own));
	});
});
