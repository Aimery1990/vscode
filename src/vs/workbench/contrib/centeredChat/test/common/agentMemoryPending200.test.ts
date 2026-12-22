/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { planAnyAgentWebRequest } from '../../../anyagentWeb/common/anyagentWebRequests.js';
import { newChatMemoryFolderName, parsePendingChatMemory, settingsFromPending } from '../../common/agentMemoryLocation.js';

/*
 * UI-200 (ANYAG-0957): a new web chat picks its memory place before its first message: the website keeps the choice
 * (pending) and sends it with the first message; the computer applies it when it makes the chat.
 */
suite('UI-200 memory choice before the first message', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the pending choice is checked; the folder name comes from the draft id', () => {
		assert.strictEqual(newChatMemoryFolderName('d_1766400000_ab12cd'), 'new-chat-ab12cd');
		assert.deepStrictEqual(parsePendingChatMemory({ draft_id: 'd_ab12cd', choice: { kind: 'folder', path: '~/Notes/ai', x: 1 } }), { draftId: 'd_ab12cd', choice: { kind: 'folder', path: '~/Notes/ai' } });
		assert.deepStrictEqual(parsePendingChatMemory({ draft_id: 'd_ab12cd', choice: { kind: 'workspace', workspace: 'X' } }), { draftId: 'd_ab12cd' });
		assert.deepStrictEqual(parsePendingChatMemory({ draft_id: 'd_ab12cd' }), { draftId: 'd_ab12cd' });
		// what the web request plan passes on to the chat (already read) is read the same: the first message keeps the choice
		const planned = planAnyAgentWebRequest('chat.send', { text: 'hi', memory: { draft_id: 'd_ab12cd', choice: { kind: 'folder', path: '~/N' } } });
		assert.deepStrictEqual(parsePendingChatMemory((planned as { memory?: unknown }).memory), { draftId: 'd_ab12cd', choice: { kind: 'folder', path: '~/N' } });
		assert.strictEqual(parsePendingChatMemory({ draft_id: '../x' }), undefined);
		assert.strictEqual(parsePendingChatMemory(undefined), undefined);
		assert.deepStrictEqual(settingsFromPending({ draftId: 'd_ab12cd' }, { kind: 'folder', path: '/home/u/Notes/ai' }), { folder: 'new-chat-ab12cd', choice: { kind: 'folder', path: '/home/u/Notes/ai' } });
		assert.deepStrictEqual(settingsFromPending({ draftId: 'd_ab12cd' }, undefined), { folder: 'new-chat-ab12cd' });
	});

	test('web requests: chat.send carries the pending choice of a new chat only; memory.chat with a draft id looks or picks only', () => {
		const send = planAnyAgentWebRequest('chat.send', { text: 'hi', memory: { draft_id: 'd_ab12cd', choice: { kind: 'folder', path: '~/N' } } });
		assert.deepStrictEqual(send, { kind: 'chatSend', text: 'hi', sessionId: undefined, memory: { draftId: 'd_ab12cd', choice: { kind: 'folder', path: '~/N' } } });
		const cont = planAnyAgentWebRequest('chat.send', { text: 'hi', session_id: 's1', memory: { draft_id: 'd_ab12cd' } });
		assert.strictEqual((cont as { memory?: unknown }).memory, undefined);
		assert.deepStrictEqual(planAnyAgentWebRequest('memory.chat', { draft_id: 'd_ab12cd', action: 'preview' }), { kind: 'memoryChat', sessionId: '', draftId: 'd_ab12cd', action: 'preview', args: {} });
		assert.deepStrictEqual(planAnyAgentWebRequest('memory.chat', { draft_id: 'd_ab12cd', action: 'location', kind: 'folder', path: '~/N', new_folder: 'ai', create: true }), { kind: 'memoryChat', sessionId: '', draftId: 'd_ab12cd', action: 'location', args: { kind: 'folder', path: '~/N', new_folder: 'ai', create: true } });
		assert.strictEqual(planAnyAgentWebRequest('memory.chat', { draft_id: 'd_ab12cd', action: 'deleteAll' }).kind, 'error');
	});
});
