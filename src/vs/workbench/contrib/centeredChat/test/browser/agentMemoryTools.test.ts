/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IToolImpl, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { formatChatSource, IAgentMemoryService, IMemoryChange, IMemoryChatSource, IMemoryFileAccess, MemoryFolderStore, MemoryScope } from '../../common/agentMemory.js';
import { MemoryListTool, MemoryReadTool, MemoryWriteTool } from '../../browser/agentMemoryTools.js';

/*
 * CI-161: the three memory tools on a fake memory service (both scopes in a map): list / read / write, memory off,
 * not found with close names, the chat source of a write from a chat.
 */
suite('CI-161 memory tools', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function fakeService() {
		const map = new Map<string, string>();
		const files: IMemoryFileAccess = {
			async readText(f) { return map.get(f.path); },
			async writeText(f, t) { map.set(f.path, t); },
			async delete(f) { map.delete(f.path); },
			async listFileNames(dir) { const p = `${dir.path}/`; return [...map.keys()].filter(k => k.startsWith(p) && !k.slice(p.length).includes('/')).map(k => k.slice(p.length)); }
		};
		let enabled = true;
		const sources = new Map<string, IMemoryChatSource>();
		const changes = new Map<string, IMemoryChange>();
		const stores: Record<MemoryScope, MemoryFolderStore> = { user: new MemoryFolderStore('user', URI.file('/u/memory'), files), workspace: new MemoryFolderStore('workspace', URI.file('/ws/.agents/memory'), files) };
		const svc: IAgentMemoryService & { setOn(v: boolean): void; map: Map<string, string> } = {
			_serviceBrand: undefined,
			map,
			onDidChange: Event.None,
			isEnabled: () => enabled,
			notifyChanged: () => { },
			setEnabled: v => { enabled = v; },
			setOn: v => { enabled = v; },
			userFolder: () => stores.user.folder,
			resolveWorkspace: async () => ({ ok: true, target: { folder: URI.file('/ws'), name: 'WS', code: 'WS' } }),
			store: async scope => ({ ok: true, store: stores[scope], workspace: scope === 'workspace' ? { folder: URI.file('/ws'), name: 'WS', code: 'WS' } : undefined }),
			write: (scope, req, _ws, chat) => stores[scope].write(chat ? { ...req, source: formatChatSource(chat) } : req),
			buildPromptBlock: async () => '',
			loadPromptScopes: async () => ({ enabled: true, scopes: [] }),
			setChatSourceForCall: (id, s) => { if (s) { sources.set(id, s); } else { sources.delete(id); } },
			chatSourceForCall: id => sources.get(id),
			noteChangeForCall: (id, c) => { changes.set(id, c); },
			takeChangeForCall: id => { const c = changes.get(id); changes.delete(id); return c; },
			undo: c => new MemoryFolderStore(c.scope, URI.file(c.folder), files).undo(c)
		};
		return svc;
	}
	const call = async (tool: IToolImpl, parameters: Record<string, unknown>, callId = 'c1') => {
		const r: IToolResult = await tool.invoke({ callId, toolId: 'x', parameters, context: undefined }, async () => 0, { report() { } }, CancellationToken.None);
		const text = r.content.map(c => c.kind === 'text' ? c.value : '').join('');
		return { error: r.toolResultError ? String(r.toolResultError) : undefined, data: JSON.parse(text), message: typeof r.toolResultMessage === 'string' ? r.toolResultMessage : '' };
	};

	test('write add / list / read / update / delete; the chat of the call becomes the source', async () => {
		const svc = fakeService();
		const write = new MemoryWriteTool(svc), list = new MemoryListTool(svc), read = new MemoryReadTool(svc);
		svc.setChatSourceForCall('c1', { sessionId: 'session_9', title: 'Colours', date: '2026-12-14' });
		const a = await call(write, { action: 'add', scope: 'user', name: 'Favourite test colour', description: 'The favourite test colour is teal-42', type: 'preference', body: 'teal-42', source: 'ignored in a chat' });
		assert.strictEqual(a.error, undefined);
		assert.strictEqual(a.data.done, 'added');
		assert.strictEqual(a.data.file, '/u/memory/favourite-test-colour.md');
		assert.strictEqual(a.data.index_file, '/u/memory/MEMORY.md');
		assert.match(a.message, /^Saved memory "favourite-test-colour" in User memory \(\/u\/memory\/favourite-test-colour\.md\)\.$/);
		assert.strictEqual(a.data.memory.source, 'Agent Central chat "Colours" 2026-12-14 (session: session_9)');

		await call(write, { action: 'add', scope: 'workspace', name: 'ticket-prefix', description: 'Tickets start with WS', type: 'fact', body: 'WS-' }, 'c2');
		const l = await call(list, {});
		assert.deepStrictEqual(l.data.memories.map((m: { scope: string; name: string }) => `${m.scope}/${m.name}`), ['user/favourite-test-colour', 'workspace/ticket-prefix']);
		const first = l.data.memories[0];
		assert.deepStrictEqual(Object.keys(first).sort(), ['description', 'name', 'scope', 'source', 'source_chat_session_id', 'type', 'updated']);
		assert.strictEqual((await call(list, { scope: 'workspace' })).data.count, 1);
		assert.ok((await call(list, { scope: 'nope' })).error);

		const r = await call(read, { name: 'favourite-test-colour' });
		assert.strictEqual(r.data.memory.body, 'teal-42');
		assert.strictEqual(r.data.memory.scope, 'user');
		assert.strictEqual(r.data.memory.source_chat_session_id, 'session_9');
		const nf = await call(read, { name: 'favourite-colour', scope: 'user' });
		assert.match(nf.error!, /No memory named "favourite-colour" in User memory\. Close names: favourite-test-colour\./);
		assert.deepStrictEqual(nf.data.close_names, ['favourite-test-colour']);

		const u = await call(write, { action: 'add', scope: 'user', name: 'favourite-test-colour', body: 'teal-43' }, 'c3');
		assert.strictEqual(u.data.done, 'updated');
		assert.match(u.data.note, /instead of adding a duplicate/);
		const d = await call(write, { action: 'delete', scope: 'user', name: 'favourite-test-colour' }, 'c4');
		assert.strictEqual(d.data.done, 'deleted');
		assert.match(d.message, /^Deleted memory "favourite-test-colour" from User memory/);
		assert.strictEqual(svc.map.has('/u/memory/favourite-test-colour.md'), false);
	});

	test('refusals: secret, bad action / scope; memory off: list and read say so, write refuses', async () => {
		const svc = fakeService();
		const write = new MemoryWriteTool(svc), list = new MemoryListTool(svc), read = new MemoryReadTool(svc);
		const s = await call(write, { action: 'add', scope: 'user', name: 'k', body: 'my api key = sk-proj-ABCDEFGHIJKLMNOP1234' });
		assert.match(s.error!, /^Not saved: the memory looks like it contains/);
		assert.strictEqual(s.data.success, false);
		assert.ok(!JSON.stringify(s.data).includes('ABCDEFGHIJKLMNOP'));
		assert.match((await call(write, { action: 'rename', scope: 'user', name: 'k' })).error!, /Unknown action/);
		assert.match((await call(write, { action: 'add', scope: 'global', name: 'k', body: 'x' })).error!, /Unknown scope/);
		assert.strictEqual(svc.map.size, 0);

		svc.setOn(false);
		const l = await call(list, {});
		assert.strictEqual(l.error, undefined);
		assert.strictEqual(l.data.memory_off, true);
		assert.match(l.data.message, /^Memory is off/);
		assert.strictEqual((await call(read, { name: 'x' })).data.memory_off, true);
		const w = await call(write, { action: 'add', scope: 'user', name: 'x', body: 'y' });
		assert.match(w.error!, /^Not saved\. Memory is off/);
		assert.strictEqual(svc.map.size, 0);
	});

	test('CI-162: every write keeps its change for the chat (old and new file); Undo puts the memory back (add, update, delete)', async () => {
		const svc = fakeService();
		const write = new MemoryWriteTool(svc);
		const idx = () => svc.map.get('/u/memory/MEMORY.md') || '';
		await call(write, { action: 'add', scope: 'user', name: 'reply-short', description: 'Short replies', type: 'preference', body: 'Reply in short sentences.' }, 'a1');
		const added = svc.takeChangeForCall('a1')!;
		assert.deepStrictEqual([added.scope, added.folder, added.name, added.done, added.before], ['user', '/u/memory', 'reply-short', 'added', undefined]);
		assert.strictEqual(added.after, svc.map.get('/u/memory/reply-short.md'));
		assert.strictEqual(svc.takeChangeForCall('a1'), undefined, 'taken once');

		await call(write, { action: 'update', scope: 'user', name: 'reply-short', body: 'Reply in one sentence.' }, 'u1');
		const updated = svc.takeChangeForCall('u1')!;
		assert.strictEqual(updated.done, 'updated');
		assert.strictEqual(updated.before, added.after);
		assert.ok((await svc.undo(updated)).ok);
		assert.match(svc.map.get('/u/memory/reply-short.md')!, /Reply in short sentences\./);
		assert.match(idx(), /- \[reply-short\]\(reply-short\.md\) — Short replies/);

		await call(write, { action: 'delete', scope: 'user', name: 'reply-short' }, 'd1');
		const deleted = svc.takeChangeForCall('d1')!;
		assert.strictEqual(deleted.done, 'deleted');
		assert.strictEqual(svc.map.has('/u/memory/reply-short.md'), false);
		assert.doesNotMatch(idx(), /reply-short/);
		assert.deepStrictEqual(await svc.undo(deleted), { ok: true, result: 'restored' });
		assert.match(svc.map.get('/u/memory/reply-short.md')!, /Reply in short sentences\./);
		assert.match(idx(), /reply-short/, 'MEMORY.md resynced');

		// the add is undone: the file was put back exactly as the add left it, so removing it is allowed
		assert.deepStrictEqual(await svc.undo(added), { ok: true, result: 'removed' });
		assert.strictEqual(svc.map.has('/u/memory/reply-short.md'), false);
		assert.doesNotMatch(idx(), /reply-short/);

		// a failed write keeps no change
		await call(write, { action: 'add', scope: 'user', name: 'k', body: 'password: Hunter2024!' }, 'f1');
		assert.strictEqual(svc.takeChangeForCall('f1'), undefined);
	});
});
