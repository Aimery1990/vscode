/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { planAnyAgentWebRequest } from '../../../anyagentWeb/common/anyagentWebRequests.js';
import { IPermissionRequest, permissionNoteText } from '../../../aiAgent/common/permissionRequest.js';
import { parseWebPrivateChoice, webPermissionAnswer, webPermissionRequest } from '../../common/agentCentralWebPermission.js';
import { buildMemoryIndex, buildMemoryPromptBlock, describeMemoryChange, parseMemoryFile, serializeMemoryFile } from '../../common/agentMemory.js';
import {
	addChatMemoryPlace, chatMemoryChipText, chatMemoryFolderName, chatMemoryLocationKey, chatMemoryLocationLabel, checkCustomFolderPath, IChatMemorySettings, isMemoryOff, isPlaceDisconnected, memoryOffKey, workspaceIdsOf, cleanFolderPath, effectiveChatMemoryLocation,
	isPlainFolderName, memorySavedNote, webFolderListing
} from '../../common/agentMemoryLocation.js';

/*
 * CI-222 (ANYAG-0944): the pure rules of a chat's memory location, private memories, and the web requests.
 */
suite('CI-222 memory location rules', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the chat folder name: a readable slug + a short id; empty / "New chat" titles become "chat"', () => {
		assert.strictEqual(chatMemoryFolderName('Plan the week!', 'session_1766_ab12c'), 'plan-the-week-6ab12c');
		assert.strictEqual(chatMemoryFolderName('New chat', 'session_9_zzzzz'), 'chat-9zzzzz');
		assert.strictEqual(chatMemoryFolderName('', 'x'), 'chat-x');
		assert.ok(chatMemoryFolderName('a'.repeat(200), 's_1').length <= 48);
	});

	test('base location: the choice (folder) or This chat; places; labels, keys, workspace ids', () => {
		assert.deepStrictEqual(effectiveChatMemoryLocation(undefined, 'T', 's_abcdef'), { kind: 'chat', folderName: 't-abcdef' });
		assert.deepStrictEqual(effectiveChatMemoryLocation({ choice: { kind: 'folder', path: '/home/u/Notes' } }, 'T', 's'), { kind: 'folder', path: '/home/u/Notes' });
		assert.deepStrictEqual(effectiveChatMemoryLocation({ folder: 'kept-name-123456' }, 'Renamed', 's'), { kind: 'chat', folderName: 'kept-name-123456' });
		assert.strictEqual(chatMemoryLocationLabel({ kind: 'folder', path: '/home/u/Notes/ai' }, '/home/u'), '~/Notes/ai');
		assert.strictEqual(chatMemoryLocationKey({ kind: 'folder', path: '/a' }), 'folder:/a');
		assert.strictEqual(chatMemoryChipText('This chat'), 'Memory: This chat');
		assert.strictEqual(chatMemoryChipText('This chat', ['DEMOW', 'FIRST']), 'Memory: This chat + DEMOW, FIRST');
		assert.deepStrictEqual(workspaceIdsOf('DEMOW, first ,demow'), ['DEMOW', 'first']);
		assert.deepStrictEqual(workspaceIdsOf(['A', 'B']), ['A', 'B']);
		assert.deepStrictEqual(workspaceIdsOf(undefined), []);
		const st: IChatMemorySettings = {};
		assert.ok(addChatMemoryPlace(st, 'demow', 1));
		assert.ok(!addChatMemoryPlace(st, 'DEMOW', 2), 'once');
		st.places![0].disconnected = true;
		assert.ok(isPlaceDisconnected(st, 'demow'));
		st.offMemories = [memoryOffKey('/a/', 'x')];
		assert.ok(isMemoryOff(st, '/a', 'x') && !isMemoryOff(st, '/a', 'y'));
		assert.strictEqual(memorySavedNote('added', 'This chat', 'a.md'), 'Saved to This chat: a.md');
		assert.strictEqual(memorySavedNote('deleted', 'Workspace DEMOW', 'a.md'), 'Deleted from Workspace DEMOW: a.md');
		assert.strictEqual(describeMemoryChange({ scope: 'chat', done: 'added', label: 'This chat' }), 'added to This chat');
		assert.strictEqual(describeMemoryChange({ scope: 'user', done: 'updated' }), 'updated in Shared memory');
	});

	test('custom folder path checks (pure part)', () => {
		const rules = { home: '/Users/me', appData: ['/Users/me/.anyagent', '/Users/me/Library/Application Support/AnyAgent'], allowedInside: ['/Users/me/.anyagent/accounts/me@x.com/memory'], ignoreCase: true };
		assert.strictEqual(cleanFolderPath('~/a/./b/../c/', '/Users/me'), '/Users/me/a/c');
		assert.strictEqual(cleanFolderPath('rel', '/Users/me'), undefined);
		assert.deepStrictEqual(checkCustomFolderPath('~/Notes/ai', rules), { ok: true, path: '/Users/me/Notes/ai' });
		assert.match((checkCustomFolderPath('/', rules) as { error: string }).error, /too wide/);
		assert.match((checkCustomFolderPath('/Users', rules) as { error: string }).error, /too wide/);
		assert.match((checkCustomFolderPath('~/.ANYAGENT/x', rules) as { error: string }).error, /AnyAgent's own data/);
		assert.match((checkCustomFolderPath('~/Library/Application Support/AnyAgent/User', rules) as { error: string }).error, /AnyAgent's own data/);
		assert.ok(checkCustomFolderPath('~/.anyagent/accounts/me@x.com/memory/extra', rules).ok);
		assert.ok(isPlainFolderName('My notes'));
		assert.ok(!isPlainFolderName('../x') && !isPlainFolderName('.hidden') && !isPlainFolderName('a/b') && !isPlainFolderName(''));
	});

	test('web folder listing: folders only, no dot folders, hidden ones counted not named, never above home', () => {
		const l = webFolderListing('/Users/me', [{ name: 'b', isDirectory: true }, { name: 'A', isDirectory: true }, { name: '.ssh', isDirectory: true }, { name: 'f.txt', isDirectory: false }, { name: 'Secret', isDirectory: true }], '/Users/me', p => p.endsWith('/Secret'));
		assert.deepStrictEqual(l, { path: '~', folders: [{ name: 'A', path: '~/A' }, { name: 'b', path: '~/b' }], hidden: 1 });
		assert.strictEqual(webFolderListing('/Users/me/A/B', [], '/Users/me', () => false).parent, '~/A');
	});

	test('private: front matter round-trip; not in the index or the prompt (only counted)', () => {
		const text = serializeMemoryFile({ name: 'pin-hint', description: 'd', type: 'fact', created: 'c', updated: 'u', source: 's', body: 'PRIVATE-BODY', private: true });
		assert.match(text, /\nprivate: true\n---/);
		assert.strictEqual(parseMemoryFile(text).private, true);
		assert.strictEqual(parseMemoryFile(text.replace('private: true\n', '')).private, undefined);
		const idx = buildMemoryIndex('chat', [{ name: 'pin-hint', description: 'd', updated: 'u', private: true }, { name: 'open', description: 'o', updated: 'u' }]);
		assert.ok(!idx.includes('pin-hint'));
		assert.match(idx, /^# Memory of one chat/);
		assert.match(idx, /1 private memory is not listed here\./);
		const block = buildMemoryPromptBlock(true, [{ label: 'This chat', scope: 'chat', folder: '/c', memories: [{ name: 'pin-hint', description: 'd', updated: 'u', private: true }, { name: 'open', description: 'o', updated: 'u' }] }], undefined, { chat: { label: 'This chat', folder: '/c' } });
		assert.ok(!block.includes('pin-hint'));
		assert.match(block, /This chat \(scope "chat", folder \/c, 1 memory\):\n- \[open\]\(open\.md\) — o\n- \(1 private memory: names not shown\)/);
		assert.match(block, /Memory: This chat" under the input/);
	});

	test('web requests: memory.chat actions pass only their parameters; folders.list; memory.delete by group', () => {
		assert.deepStrictEqual(planAnyAgentWebRequest('memory.chat', { session_id: 's1', action: 'location', kind: 'folder', path: '~/Notes', create: true, extra: 1 }), { kind: 'memoryChat', sessionId: 's1', action: 'location', args: { kind: 'folder', path: '~/Notes', create: true } });
		assert.strictEqual(planAnyAgentWebRequest('memory.chat', { session_id: 's1', action: 'location', kind: 'workspace', workspace: 'DEMOW' }).kind, 'error');
		assert.deepStrictEqual(planAnyAgentWebRequest('memory.chat', { session_id: 's1', action: 'disconnect', group: 'workspace:DEMOW', x: 1 }), { kind: 'memoryChat', sessionId: 's1', action: 'disconnect', args: { group: 'workspace:DEMOW' } });
		assert.deepStrictEqual(planAnyAgentWebRequest('memory.chat', { session_id: 's1', action: 'reconnect', group: 'chat', name: 'a' }), { kind: 'memoryChat', sessionId: 's1', action: 'reconnect', args: { group: 'chat', name: 'a' } });
		assert.deepStrictEqual(planAnyAgentWebRequest('memory.chat', { session_id: 's1', action: 'deleteAll', group: 'shared' }), { kind: 'memoryChat', sessionId: 's1', action: 'deleteAll', args: { group: 'shared', confirm: false } });
		assert.strictEqual(planAnyAgentWebRequest('memory.chat', { session_id: 's1', action: 'earlier' }).kind, 'error');
		assert.deepStrictEqual(planAnyAgentWebRequest('memory.chat', { session_id: 's1', action: 'private', group: 'chat', name: 'x', private: true }), { kind: 'memoryChat', sessionId: 's1', action: 'private', args: { group: 'chat', name: 'x', private: true } });
		assert.strictEqual(planAnyAgentWebRequest('memory.chat', { session_id: 's1', action: 'private', group: '../x', name: 'x' }).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('memory.chat', { action: 'deleteAll' }).kind, 'error');
		assert.deepStrictEqual(planAnyAgentWebRequest('folders.list', { path: '~/Notes', x: 1 }), { kind: 'foldersList', path: '~/Notes' });
		assert.deepStrictEqual(planAnyAgentWebRequest('folders.list', {}), { kind: 'foldersList' });
		assert.deepStrictEqual(planAnyAgentWebRequest('memory.delete', { session_id: 's1', group: 'workspace:DEMOW', name: 'a' }), { kind: 'memoryDelete', group: 'workspace:DEMOW', name: 'a', sessionId: 's1' });
		assert.deepStrictEqual(planAnyAgentWebRequest('memory.list', { session_id: 's1' }), { kind: 'memoryList', sessionId: 's1' });
	});

	test('a private memory request: the website gets "Allow…" (PIN) and Don\'t allow; no plain Allow once; the note says "for this chat"', () => {
		const r: IPermissionRequest = { id: 'r1', key: 'central:s1', asker: 'central', who: 'Agent Central', kind: 'private', missing: 'This chat', label: 'your PIN or Touch ID', heading: 'Private memories', action: 'Read 2 private memories in This chat', sentence: 'Agent Central wants to read 2 private memories in This chat.', tool: 'anyagent_memory_read', args: '{}', alwaysLabel: '', alwaysTitle: '', offerAll: false };
		const w = webPermissionRequest(r, undefined, 0, t => t);
		assert.deepStrictEqual(w.buttons.map(b => b.action), ['access', 'deny']);
		assert.strictEqual(w.icon, 'lock');
		assert.strictEqual(webPermissionAnswer(r, 'once'), undefined);
		assert.deepStrictEqual(webPermissionAnswer(r, 'deny'), { answer: 'deny' });
		assert.strictEqual(parseWebPrivateChoice({ duration: 'chat' }), 'chat');
		assert.strictEqual(parseWebPrivateChoice({ duration: 'always' }), undefined);
		assert.strictEqual(permissionNoteText(r, { answer: 'always' }), 'Read 2 private memories in This chat: Allowed for this chat by you.');
		assert.strictEqual(permissionNoteText(r, { answer: 'once' }), 'Read 2 private memories in This chat: Allowed once by you.');
	});
});
