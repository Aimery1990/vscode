/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	buildMemoryIndex, buildMemoryPromptBlock, capMemoryIndexLines, closeMemoryNames, findSecretInMemory, formatChatSource, IMemoryFileAccess,
	MEMORY_INDEX_MAX_LINES, MemoryFolderStore, memoryIndexLine, normalizeMemoryName, parseChatSource, parseMemoryFile, serializeMemoryFile
} from '../../common/agentMemory.js';

/** A folder tree in a map: path -> text. */
function mapFiles(): IMemoryFileAccess & { readonly map: Map<string, string> } {
	const map = new Map<string, string>();
	return {
		map,
		async readText(file) { return map.get(file.path); },
		async writeText(file, text) { map.set(file.path, text); },
		async delete(file) { map.delete(file.path); },
		async listFileNames(folder) {
			const prefix = folder.path.endsWith('/') ? folder.path : `${folder.path}/`;
			return [...map.keys()].filter(k => k.startsWith(prefix) && !k.slice(prefix.length).includes('/')).map(k => k.slice(prefix.length));
		}
	};
}

suite('CI-161 long-term memory store', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const folder = URI.file('/home/me/.anyagent/memory');
	let clock = 0;
	const now = () => new Date(2026, 11, 14, 21, 30, clock++);

	test('names: lower case, "-" between words, at most 60 characters', () => {
		assert.strictEqual(normalizeMemoryName('Favourite Test Colour'), 'favourite-test-colour');
		assert.strictEqual(normalizeMemoryName('  reply_in.chinese.md '), 'reply-in-chinese');
		assert.strictEqual(normalizeMemoryName('!!!'), '');
		assert.ok(normalizeMemoryName('x'.repeat(100)).length <= 60);
	});

	test('a memory file: front matter + body round-trips; a file without front matter is all body', () => {
		const m = { name: 'reply-in-english', description: 'Reply in English: always', type: 'preference' as const, created: '2026-12-14 21:30:00', updated: '2026-12-14 21:31:00', source: formatChatSource({ sessionId: 'session_1', title: 'Plan "the" week', date: '2026-12-14' }), body: 'Reply in English.\n\nWhy: the user asked.' };
		const text = serializeMemoryFile(m);
		assert.ok(text.startsWith('---\nname: reply-in-english\n'));
		const p = parseMemoryFile(text);
		assert.deepStrictEqual({ ...p }, { name: m.name, description: m.description, type: m.type, created: m.created, updated: m.updated, source: m.source, body: m.body });
		assert.deepStrictEqual(parseChatSource(p.source!), { sessionId: 'session_1', title: 'Plan the week', date: '2026-12-14' });
		assert.strictEqual(parseChatSource('Memory panel'), undefined);
		assert.deepStrictEqual(parseMemoryFile('Just a note\n'), { body: 'Just a note' });
		assert.strictEqual(parseMemoryFile('---\r\nname: x\r\ndescription: d\r\n---\r\nbody\r\n').body, 'body');
	});

	test('index: one line per memory, newest first; at most 200 lines in the prompt', () => {
		assert.strictEqual(memoryIndexLine({ name: 'a', description: 'two\nlines' }), '- [a](a.md) — two lines');
		const idx = buildMemoryIndex('user', [{ name: 'old', description: 'o', updated: '2026-12-01 00:00:00' }, { name: 'new', description: 'n', updated: '2026-12-14 00:00:00' }]);
		const lines = idx.split('\n').filter(l => l.startsWith('- ['));
		assert.deepStrictEqual(lines, ['- [new](new.md) — n', '- [old](old.md) — o']);
		assert.ok(idx.startsWith('# Shared memory (all chats)'));
		const many = Array.from({ length: 250 }, (_, i) => `- [m${i}](m${i}.md) — d`);
		const capped = capMemoryIndexLines(many);
		assert.strictEqual(capped.length, MEMORY_INDEX_MAX_LINES);
		assert.match(capped[capped.length - 1], /51 more memories are not listed here; call anyagent_memory_list/);
		assert.strictEqual(capMemoryIndexLines(many.slice(0, 200)).length, 200);
		const block = buildMemoryPromptBlock(true, [{ label: 'User memory', scope: 'user', folder: '/u', memories: many.map((_, i) => ({ name: `m${i}`, description: 'd', updated: '' })) }]);
		assert.strictEqual(block.split('\n').filter(l => l.startsWith('- [')).length, 199);
	});

	test('secrets are refused, ordinary notes are not', () => {
		for (const s of ['my key is sk-proj-abcdefghijklmnop1234', 'AKIAABCDEFGHIJKLMNOP', 'password: hunter22', 'api key = abc123xyz!', 'ghp_abcdefghijklmnopqrstuvwxyz0123', 'Bearer abcdefghijklmnopqrstuvwxyz', 'token: 9f8e7d6c5b4a', '-----BEGIN RSA PRIVATE KEY-----', 'x 3f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a']) {
			assert.ok(findSecretInMemory(s), s);
		}
		for (const s of ['My favourite test colour is teal-42', 'Reply in English, no emoji', 'The token is valid for one hour', 'Never save passwords', 'Use the component-issues-tracker-for-agents-and-workflows page']) {
			assert.strictEqual(findSecretInMemory(s), undefined, s);
		}
	});

	test('close names for "not found"', () => {
		assert.deepStrictEqual(closeMemoryNames('favourite-colour', ['favourite-test-colour', 'reply-in-english', 'favorite-colour']), ['favorite-colour', 'favourite-test-colour']);
		assert.deepStrictEqual(closeMemoryNames('zzz', ['reply-in-english']), []);
	});

	test('store: add writes the file and the index; add of the same name updates; update keeps omitted fields; delete removes both', async () => {
		const files = mapFiles();
		const store = new MemoryFolderStore('user', folder, files, now);
		const a = await store.write({ action: 'add', name: 'Favourite test colour', description: 'Favourite test colour is teal-42', type: 'preference', body: 'teal-42', source: 'test' });
		assert.ok(a.ok && a.done === 'added');
		const file = files.map.get('/home/me/.anyagent/memory/favourite-test-colour.md')!;
		assert.match(file, /^---\nname: favourite-test-colour\ndescription: Favourite test colour is teal-42\ntype: preference\ncreated: 2026-12-14 21:30:\d\d\nupdated: .*\nsource: test\n---\nteal-42\n$/);
		assert.match(files.map.get('/home/me/.anyagent/memory/MEMORY.md')!, /^- \[favourite-test-colour\]\(favourite-test-colour\.md\) — Favourite test colour is teal-42$/m);

		const again = await store.write({ action: 'add', name: 'favourite-test-colour', description: 'Favourite test colour is teal-43', body: 'teal-43' });
		assert.ok(again.ok && again.done === 'updated' && /instead of adding a duplicate/.test(again.note || ''));
		assert.strictEqual((await store.list()).length, 1);
		const m = await store.read('favourite-test-colour');
		assert.strictEqual(m?.type, 'preference');
		assert.strictEqual(m?.source, 'test');
		assert.strictEqual(m?.body, 'teal-43');
		assert.strictEqual(m?.created, (a.ok ? a.memory.created : ''));

		const up = await store.write({ action: 'update', name: 'favourite-test-colour', type: 'fact' });
		assert.ok(up.ok && up.memory.body === 'teal-43' && up.memory.type === 'fact');

		await store.write({ action: 'add', name: 'reply-in-english', description: 'Reply in English', body: 'Reply in English.' });
		assert.strictEqual(files.map.get('/home/me/.anyagent/memory/MEMORY.md')!.split('\n').filter(l => l.startsWith('- [')).length, 2);

		const del = await store.write({ action: 'delete', name: 'favourite-test-colour' });
		assert.ok(del.ok && del.done === 'deleted');
		assert.strictEqual(files.map.has('/home/me/.anyagent/memory/favourite-test-colour.md'), false);
		assert.doesNotMatch(files.map.get('/home/me/.anyagent/memory/MEMORY.md')!, /favourite-test-colour/);
	});

	test('store: errors write nothing (secret, unknown type, update / delete of a missing memory with close names, empty)', async () => {
		const files = mapFiles();
		const store = new MemoryFolderStore('workspace', URI.file('/ws/.agents/memory'), files, now);
		const secret = await store.write({ action: 'add', name: 'deploy-key', body: 'The deploy key is sk-proj-abcdefghijklmnop1234' });
		assert.ok(!secret.ok && /^Not saved: the memory looks like it contains an API key/.test(secret.error) && !secret.error.includes('abcdefghijklmnop'));
		assert.strictEqual(files.map.size, 0);
		const badType = await store.write({ action: 'add', name: 'x', body: 'y', type: 'mood' });
		assert.ok(!badType.ok && /Unknown type "mood"/.test(badType.error));
		await store.write({ action: 'add', name: 'favourite-test-colour', body: 'teal-42' });
		const missing = await store.write({ action: 'delete', name: 'favourite-colour' });
		assert.ok(!missing.ok && /No workspace memory named "favourite-colour"\. Nothing was deleted\. Close names: favourite-test-colour\./.test(missing.error));
		const upd = await store.write({ action: 'update', name: 'nope', body: 'x' });
		assert.ok(!upd.ok && /Use action "add"/.test(upd.error));
		const empty = await store.write({ action: 'add', name: 'empty' });
		assert.ok(!empty.ok && /empty/.test(empty.error));
		const noName = await store.write({ action: 'add', name: '  ', body: 'x' });
		assert.ok(!noName.ok);
		assert.deepStrictEqual([...files.map.keys()].sort(), ['/ws/.agents/memory/MEMORY.md', '/ws/.agents/memory/favourite-test-colour.md']);
	});

	test('store: hand-written files are listed (the index file is not a memory)', async () => {
		const files = mapFiles();
		files.map.set('/m/MEMORY.md', '# old index');
		files.map.set('/m/note.md', 'A plain note without front matter');
		files.map.set('/m/sub/deeper.md', 'not listed');
		const store = new MemoryFolderStore('user', URI.file('/m'), files, now);
		const list = await store.list();
		assert.deepStrictEqual(list.map(m => [m.name, m.description, m.type]), [['note', 'A plain note without front matter', 'fact']]);
		assert.strictEqual(await store.readRaw('note'), 'A plain note without front matter');
	});

	test('the system prompt block: rules + both indexes with their scope; off = one line, no index', () => {
		const on = buildMemoryPromptBlock(true, [
			{ label: 'User memory', scope: 'user', folder: '/u', memories: [{ name: 'reply-in-english', description: 'Reply in English', updated: '2026-12-14 00:00:00' }] },
			{ label: 'Workspace memory of "Demo" (workspace_id DEMO)', scope: 'workspace', folder: '/ws/.agents/memory', memories: [] }
		], 'For Workspace memory pass workspace_id "DEMO".');
		assert.match(on, /=== LONG-TERM MEMORY ===/);
		assert.match(on, /User memory \(scope "shared", folder \/u, 1 memory\):\n- \[reply-in-english\]\(reply-in-english\.md\) — Reply in English/);
		assert.match(on, /Workspace memory of "Demo" \(workspace_id DEMO\) \(scope "workspace", folder \/ws\/\.agents\/memory, 0 memories\):\n\(none yet\)/);
		assert.match(on, /anyagent_memory_read/);
		assert.match(on, /"remember \.\.\.", "from now on \.\.\."/);
		assert.match(on, /"forget \.\.\."/);
		assert.match(on, /update it \(action "update" with its name\) instead of adding a second one/);
		const off = buildMemoryPromptBlock(false, []);
		assert.match(off, /LONG-TERM MEMORY \(OFF\)/);
		assert.doesNotMatch(off, /- \[/);
	});
});
