/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IToolImpl, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { formatChatSource, IAgentMemoryService, IChatMemoryRef, IMemoryCallContext, IMemoryChange, IMemoryChatSource, IMemoryFileAccess, MemoryFolderStore, MemoryScope } from '../../common/agentMemory.js';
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
		const stores: Record<MemoryScope, MemoryFolderStore> = {
			user: new MemoryFolderStore('user', URI.file('/u/memory'), files), workspace: new MemoryFolderStore('workspace', URI.file('/ws/.agents/memory'), files),
			chat: new MemoryFolderStore('chat', URI.file('/u/memory/chats/colours-ion9ab'), files), folder: new MemoryFolderStore('folder', URI.file('/notes/ai'), files)
		};
		const contexts = new Map<string, IMemoryCallContext>();
		const ws = { folder: URI.file('/ws'), name: 'WS', code: 'WS' };
		const svc: IAgentMemoryService & { setOn(v: boolean): void; map: Map<string, string> } = {
			_serviceBrand: undefined,
			map,
			onDidChange: Event.None,
			isEnabled: () => enabled,
			notifyChanged: () => { },
			setEnabled: v => { enabled = v; },
			setOn: v => { enabled = v; },
			userFolder: () => stores.user.folder,
			chatsFolder: () => URI.file('/u/memory/chats'),
			storeFolder: (scope, folder) => new MemoryFolderStore(scope, folder, files),
			// CI-222: no workspace without an id (never one picked by itself)
			resolveWorkspace: async id => id ? { ok: true, target: ws } : { ok: false, error: 'No workspace is linked to this chat, so there is no Workspace memory.' },
			store: async scope => ({ ok: true, store: stores[scope], workspace: scope === 'workspace' ? ws : undefined }),
			storeFor: async (scope: string, workspaceId: string | undefined, ref: IChatMemoryRef | undefined) => {
				const sc = scope === 'user' ? 'shared' : scope;
				if (sc === 'shared') { return { ok: true, store: stores.user, label: 'Shared' }; }
				if (sc === 'chat') { return ref ? { ok: true, store: ref.settings?.choice?.kind === 'folder' ? stores.folder : stores.chat, label: ref.settings?.choice?.kind === 'folder' ? '/notes/ai' : 'This chat' } : { ok: false, error: 'There is no chat here, so there is no chat memory.' }; }
				if (sc === 'workspace') {
					const id = (workspaceId || ref?.workspace || '').toUpperCase();
					if (!id) { return { ok: false, error: 'No workspace is linked to this chat, so there is no Workspace memory.' }; }
					if (ref?.settings?.places?.some(p => p.workspace === id && p.disconnected)) { return { ok: false, error: `Workspace ${id} is disconnected from this chat.` }; }
					const st = id === 'WS' ? stores.workspace : new MemoryFolderStore('workspace', URI.file(`/${id.toLowerCase()}/.agents/memory`), files);
					return { ok: true, store: st, label: `Workspace ${id}`, workspace: { ...ws, code: id } };
				}
				return { ok: false, error: `Unknown scope "${scope}".` };
			},
			resolveChatLocation: async () => ({ ok: false, error: 'not used' }),
			buildChatPromptBlock: async () => '',
			checkCustomFolder: async () => ({ ok: false, error: 'not used' }),
			createFolder: async () => { },
			listFoldersForWeb: async () => ({ path: '~', folders: [], hidden: 0 }),
			setCallContext: (id, c) => { if (c) { contexts.set(id, c); if (c.chat) { sources.set(id, c.chat); } } else { contexts.delete(id); } },
			callContext: id => contexts.get(id),
			write: (scope, req, _ws, chat) => stores[scope].write(chat ? { ...req, source: formatChatSource(chat) } : req),
			writeIn: (store, req, chat) => store.write(chat ? { ...req, source: formatChatSource(chat) } : req),
			buildPromptBlock: async () => '',
			loadPromptScopes: async () => ({ enabled: true, scopes: [] }),
			setChatSourceForCall: (id, s) => { if (s) { sources.set(id, s); } else { sources.delete(id); } },
			chatSourceForCall: id => sources.get(id),
			noteChangeForCall: (id, c) => { changes.set(id, c); },
			takeChangeForCall: id => { const c = changes.get(id); changes.delete(id); return c; },
			takeChangesForCall: id => { const c = changes.get(id); changes.delete(id); return c ? [c] : []; },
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
		assert.match(a.message, /^Saved memory "favourite-test-colour" in Shared \(\/u\/memory\/favourite-test-colour\.md\)\.$/);
		assert.strictEqual(a.data.memory.source, 'Agent Central chat "Colours" 2026-12-14 (session: session_9)');

		await call(write, { action: 'add', scope: 'workspace', workspace_id: 'WS', name: 'ticket-prefix', description: 'Tickets start with WS', type: 'fact', body: 'WS-' }, 'c2');
		const l = await call(list, { workspace_id: 'WS' });
		assert.deepStrictEqual(l.data.memories.map((m: { scope: string; name: string }) => `${m.scope}/${m.name}`), ['shared/favourite-test-colour', 'workspace/ticket-prefix']);
		const first = l.data.memories[0];
		assert.deepStrictEqual(Object.keys(first).sort(), ['description', 'name', 'scope', 'source', 'source_chat_session_id', 'type', 'updated']);
		assert.strictEqual((await call(list, { scope: 'workspace', workspace_id: 'WS' })).data.count, 1);
		assert.ok((await call(list, { scope: 'nope' })).error);

		const r = await call(read, { name: 'favourite-test-colour' });
		assert.strictEqual(r.data.memory.body, 'teal-42');
		assert.strictEqual(r.data.memory.scope, 'shared');
		assert.strictEqual(r.data.memory.source_chat_session_id, 'session_9');
		const nf = await call(read, { name: 'favourite-colour', scope: 'user' });
		assert.match(nf.error!, /No memory named "favourite-colour" in Shared\. Close names: favourite-test-colour\./);
		assert.deepStrictEqual(nf.data.close_names, ['favourite-test-colour']);

		const u = await call(write, { action: 'add', scope: 'user', name: 'favourite-test-colour', body: 'teal-43' }, 'c3');
		assert.strictEqual(u.data.done, 'updated');
		assert.match(u.data.note, /instead of adding a duplicate/);
		const d = await call(write, { action: 'delete', scope: 'user', name: 'favourite-test-colour' }, 'c4');
		assert.strictEqual(d.data.done, 'deleted');
		assert.match(d.message, /^Deleted memory "favourite-test-colour" from Shared/);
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

	test('CI-222: in a chat the default scope is "chat" (its own folder); Shared only when asked; the step label says where', async () => {
		const svc = fakeService();
		const write = new MemoryWriteTool(svc), list = new MemoryListTool(svc);
		const ref: IChatMemoryRef = { sessionId: 'session_9', title: 'Colours' };
		svc.setCallContext('k1', { ref, chat: { sessionId: 'session_9', title: 'Colours', date: '2026-12-21' } });
		const a = await call(write, { action: 'add', name: 'likes-teal', body: 'The user likes teal.' }, 'k1');
		assert.strictEqual(a.error, undefined);
		assert.strictEqual(a.data.file, '/u/memory/chats/colours-ion9ab/likes-teal.md');
		assert.strictEqual(a.data.where, 'This chat');
		assert.strictEqual(svc.takeChangeForCall('k1')!.label, 'This chat');
		assert.ok(svc.map.has('/u/memory/chats/colours-ion9ab/MEMORY.md'), 'each folder has its own index');
		// two memories of one turn are two files
		svc.setCallContext('k2', { ref });
		await call(write, { action: 'add', name: 'short-answers', body: 'Short answers.' }, 'k2');
		assert.ok(svc.map.has('/u/memory/chats/colours-ion9ab/short-answers.md'));
		svc.setCallContext('k3', { ref });
		const shared = await call(write, { action: 'add', scope: 'shared', name: 'reply-english', body: 'Reply in English.' }, 'k3');
		assert.strictEqual(shared.data.file, '/u/memory/reply-english.md');
		svc.setCallContext('k4', { ref });
		const l = await call(list, {}, 'k4');
		assert.deepStrictEqual(l.data.memories.map((m: { scope: string; name: string }) => `${m.scope}/${m.name}`).sort(), ['chat/likes-teal', 'chat/short-answers', 'shared/reply-english']);
		// a custom folder the user picked
		const inFolder: IChatMemoryRef = { sessionId: 'session_9', title: 'Colours', settings: { choice: { kind: 'folder', path: '/notes/ai' } } };
		svc.setCallContext('k5', { ref: inFolder });
		assert.strictEqual((await call(write, { action: 'add', name: 'in-folder', body: 'x' }, 'k5')).data.file, '/notes/ai/in-folder.md');
	});

	test('CI-222: "workspace" without a workspace_id and with no linked workspace goes to the base (never the first workspace); outside a chat "chat" is an error', async () => {
		const svc = fakeService();
		const write = new MemoryWriteTool(svc);
		svc.setCallContext('w1', { ref: { sessionId: 's', title: 't' } });
		const r = await call(write, { action: 'add', scope: 'workspace', name: 'x', body: 'y' }, 'w1');
		// a memory is always stored: no workspace -> this chat's base memory, with a note
		assert.strictEqual(r.data.file, '/u/memory/chats/colours-ion9ab/x.md');
		assert.match(r.data.notes[0], /^No workspace is linked to this chat.*Saved to this chat's base memory instead\./);
		assert.ok(!svc.map.has('/ws/.agents/memory/x.md'));
		svc.setCallContext('w2', { ref: { sessionId: 's', title: 't', workspace: 'WS' } });
		assert.strictEqual((await call(write, { action: 'add', scope: 'workspace', name: 'x', body: 'y' }, 'w2')).data.file, '/ws/.agents/memory/x.md');
		assert.match((await call(write, { action: 'add', scope: 'chat', name: 'x', body: 'y' }, 'none')).error!, /no chat here/);
		assert.match((await call(write, { action: 'add', name: 'x', body: 'y' }, 'none2')).error!, /^Give the scope/);
	});

	test('CI-222: private memories are only counted by list; read by name refuses; private read asks the user (no ask: refused; once / denied)', async () => {
		const svc = fakeService();
		const list = new MemoryListTool(svc), read = new MemoryReadTool(svc);
		const chat = new MemoryFolderStore('chat', URI.file('/u/memory/chats/colours-ion9ab'), { readText: async f => svc.map.get(f.path), writeText: async (f, t) => { svc.map.set(f.path, t); }, delete: async f => { svc.map.delete(f.path); }, listFileNames: async d => [...svc.map.keys()].filter(k => k.startsWith(`${d.path}/`) && !k.slice(d.path.length + 1).includes('/')).map(k => k.slice(d.path.length + 1)) });
		await chat.write({ action: 'add', name: 'bank-name', body: 'PRIVATE-BANK-XYZ' });
		await chat.write({ action: 'add', name: 'open-note', body: 'open' });
		assert.ok((await chat.setPrivate('bank-name', true)).ok);
		assert.match(svc.map.get('/u/memory/chats/colours-ion9ab/bank-name.md')!, /\nprivate: true\n/);
		assert.doesNotMatch(svc.map.get('/u/memory/chats/colours-ion9ab/MEMORY.md')!, /bank-name/);
		assert.match(svc.map.get('/u/memory/chats/colours-ion9ab/MEMORY.md')!, /1 private memory is not listed here\./);
		const ref: IChatMemoryRef = { sessionId: 'session_9', title: 'Colours' };
		svc.setCallContext('p1', { ref });
		const l = await call(list, { scope: 'chat' }, 'p1');
		assert.deepStrictEqual(l.data.memories.map((m: { name: string }) => m.name), ['open-note']);
		assert.strictEqual(l.data.private_count, 1);
		assert.ok(!JSON.stringify(l.data).includes('bank-name'));
		svc.setCallContext('p2', { ref });
		assert.match((await call(read, { name: 'bank-name' }, 'p2')).error!, /is a private memory/);
		svc.setCallContext('p3', { ref });
		assert.match((await call(read, { private: true, reason: 'the user asks for the bank' }, 'p3')).error!, /only be opened by the user/);
		let asked = '';
		svc.setCallContext('p4', { ref, askPrivate: async (label, n, why) => { asked = `${label}|${n}|${why}`; return false; } });
		assert.match((await call(read, { private: true, reason: 'bank' }, 'p4')).error!, /did not allow/);
		assert.strictEqual(asked, 'This chat|1|bank');
		svc.setCallContext('p5', { ref, askPrivate: async () => true });
		const ok = await call(read, { private: true, reason: 'bank' }, 'p5');
		assert.strictEqual(ok.data.memories[0].body, 'PRIVATE-BANK-XYZ');
		// allowed for this chat: no new question
		svc.setCallContext('p6', { ref: { ...ref, settings: { privateAllowed: true } }, askPrivate: async () => { throw new Error('asked again'); } });
		assert.strictEqual((await call(read, { private: true, reason: 'bank' }, 'p6')).data.memories.length, 1);
	});

	test('CI-222: workspace_id "A, B" writes one file in each workspace; a disconnected workspace goes to the base; places noted', async () => {
		const svc = fakeService();
		const write = new MemoryWriteTool(svc), read = new MemoryReadTool(svc);
		const places: string[] = [];
		const ref: IChatMemoryRef = { sessionId: 's', title: 't', settings: { places: [{ workspace: 'OFF', disconnected: true, at: 1 }] } };
		svc.setCallContext('r1', { ref, notePlace: w => places.push(w) });
		const r = await call(write, { action: 'add', workspace_id: 'WS, DEMOW', name: 'both', body: 'about both' }, 'r1');
		assert.deepStrictEqual(r.data.files, ['/ws/.agents/memory/both.md', '/demow/.agents/memory/both.md']);
		assert.deepStrictEqual(svc.takeChangesForCall('r1').length, 1, 'the fake keeps one; the service keeps each');
		assert.deepStrictEqual(places, ['WS', 'DEMOW']);
		svc.setCallContext('r2', { ref });
		const off = await call(write, { action: 'add', workspace_id: 'OFF', name: 'n', body: 'b' }, 'r2');
		assert.strictEqual(off.data.file, '/u/memory/chats/colours-ion9ab/n.md');
		assert.match(off.data.notes[0], /disconnected/);
		assert.ok(!svc.map.has('/off/.agents/memory/n.md'));
		svc.setCallContext('r3', { ref });
		assert.match((await call(read, { name: 'n', scope: 'workspace', workspace_id: 'OFF' }, 'r3')).error!, /disconnected/);
	});
});
