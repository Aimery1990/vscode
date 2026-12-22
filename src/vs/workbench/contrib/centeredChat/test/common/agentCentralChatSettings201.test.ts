/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { chatWorkspace, chatWorkspacePromptBlock, modelsOfCredential, parseWebModelChoice, parseWebWorkspaceChoice, validChatModel, webChatModels, workspaceCodeOf } from '../../common/agentCentralChatSettings.js';
import { planAnyAgentWebRequest } from '../../../anyagentWeb/common/anyagentWebRequests.js';

const creds = [
	{ id: 'k1', name: 'My Qwen', providerId: 'aliyun', cachedModels: ['qwen-max', 'qwen-flash'] },
	{ id: 'k2', name: 'OpenAI', providerId: 'openai' },
	{ id: 'k3', name: 'Off', providerId: 'custom', cachedModels: ['m'], isEnabled: false }
];

suite('UI-201: a chat\'s model and workspace (shared by the computer and AnyAgent Web)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the model list is the computer picker\'s: each enabled key with its models; the chat\'s model', () => {
		assert.deepStrictEqual(modelsOfCredential(creds[1]), ['gpt-4o', 'gpt-4o-mini', 'gpt-4-turbo', 'o1', 'o3-mini']);
		assert.deepStrictEqual(webChatModels(creds, { credentialId: 'k1', modelId: 'qwen-flash' }), {
			providers: [
				{ credential_id: 'k1', name: 'My Qwen', provider: 'aliyun', models: ['qwen-max', 'qwen-flash'] },
				{ credential_id: 'k2', name: 'OpenAI', provider: 'openai', models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4-turbo', 'o1', 'o3-mini'] }
			],
			current: { credential_id: 'k1', model_id: 'qwen-flash' }
		});
		assert.strictEqual(webChatModels([], undefined).current, undefined);
	});

	test('a model from the website must be an enabled key and one of its models', () => {
		assert.deepStrictEqual(parseWebModelChoice({ credential_id: 'k1', model_id: 'qwen-max' }, creds), { ok: true, choice: { credentialId: 'k1', modelId: 'qwen-max' } });
		assert.deepStrictEqual(parseWebModelChoice(undefined, creds), { ok: true });
		assert.deepStrictEqual(parseWebModelChoice({ credential_id: 'k3', model_id: 'm' }, creds), { ok: false, error: 'This AI provider is not set up in AnyAgent on the computer any more.' });
		assert.deepStrictEqual(parseWebModelChoice({ credential_id: 'k1', model_id: 'gpt-4o' }, creds), { ok: false, error: 'The model gpt-4o is not in the list of My Qwen.' });
		assert.deepStrictEqual(validChatModel({ credentialId: 'k1', modelId: 'gone' }, creds), undefined, 'a model removed from the key: the default again');
		assert.deepStrictEqual(validChatModel({ credentialId: 'k2', modelId: 'o1' }, creds), { credentialId: 'k2', modelId: 'o1' });
	});

	test('the workspace: a code or None; unset follows the focus; the AI is told', () => {
		assert.deepStrictEqual(parseWebWorkspaceChoice('demow-0000'), { ok: true, choice: 'DEMOW' });
		assert.deepStrictEqual(parseWebWorkspaceChoice(''), { ok: true, choice: '' });
		assert.deepStrictEqual(parseWebWorkspaceChoice(null), { ok: true, choice: '' });
		assert.deepStrictEqual(parseWebWorkspaceChoice(undefined), { ok: true });
		assert.strictEqual(parseWebWorkspaceChoice('../x').ok, false);
		assert.strictEqual(workspaceCodeOf('U201'), 'U201');
		assert.strictEqual(chatWorkspace('U201', () => 'OTHER'), 'U201');
		assert.strictEqual(chatWorkspace('', () => 'OTHER'), undefined, 'None: no workspace even with a ticket in focus');
		assert.strictEqual(chatWorkspace(undefined, () => 'OTHER'), 'OTHER');
		assert.match(chatWorkspacePromptBlock('U201'), /^=== THIS CHAT'S WORKSPACE ===\nThis chat is about the workspace U201\. Use it \(workspace_id "U201"\)/);
		assert.strictEqual(chatWorkspacePromptBlock(undefined), '');
	});

	test('the relay methods: chat.models reads, chat.settings needs a chat and something to change, chat.send carries them', () => {
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.models', { session_id: 's1', x: 1 }), { kind: 'chatModels', sessionId: 's1' });
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.models', {}), { kind: 'chatModels' });
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.settings', { session_id: 's1', model: { credential_id: 'k1', model_id: 'qwen-max', extra: 1 }, workspace: null }), { kind: 'chatSettings', sessionId: 's1', settings: { model: { credential_id: 'k1', model_id: 'qwen-max' }, workspace: '' } });
		assert.strictEqual(planAnyAgentWebRequest('chat.settings', { session_id: 's1' }).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('chat.settings', { workspace: 'U201' }).kind, 'error');
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.send', { text: 'hi', workspace: 'U201', model: { credential_id: 'k1', model_id: 'qwen-max' } }), { kind: 'chatSend', text: 'hi', sessionId: undefined, settings: { model: { credential_id: 'k1', model_id: 'qwen-max' }, workspace: 'U201' } });
	});
});
