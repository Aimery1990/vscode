/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { AgentMemoryService } from '../../browser/agentMemoryService.js';
import { ChatMemoryController, IChatMemorySession } from '../../browser/agentChatMemory.js';
import { formatChatSource, MEMORY_USER_ROOT_STORAGE_KEY } from '../../common/agentMemory.js';
import { StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';

/*
 * CI-222 (ANYAG-0944): the desktop memory service and the chat memory controller on an in-memory disk: the per-chat
 * folder, the location rules (default / linked workspace / choice / folder), the "now goes to" line with move / copy /
 * leave, delete all of a chat, the custom folder checks and the resolveWorkspace fix (never the first workspace).
 */
suite('CI-222 chat memory location (service + controller)', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function setup() {
		const ds = store.add(new DisposableStore());
		const files = ds.add(new FileService(new NullLogService()));
		ds.add(files.registerProvider(Schemas.file, ds.add(new InMemoryFileSystemProvider())));
		await files.writeFile(URI.file('/home/u/Notes/keep.txt'), VSBuffer.fromString('x'));
		await files.writeFile(URI.file('/home/u/a-file.txt'), VSBuffer.fromString('x'));
		await files.writeFile(URI.file('/ws1/.agents/README.md'), VSBuffer.fromString('# WS1'));
		await files.writeFile(URI.file('/ws2/.agents/README.md'), VSBuffer.fromString('# WS2'));
		const storage = ds.add(new TestStorageService());
		storage.store(MEMORY_USER_ROOT_STORAGE_KEY, '/home/u/.anyagent/accounts/me@example.com/memory', StorageScope.APPLICATION, StorageTarget.MACHINE);
		const path = { userHome: () => URI.file('/home/u') } as unknown as IPathService;
		const workspaces = {
			getWorkspaces: async () => [{ id: 'w1', name: 'First', uri: URI.file('/ws1'), code: 'FIRST' }, { id: 'w2', name: 'Demo', uri: URI.file('/ws2'), code: 'DEMOW', isCurrent: false }],
			resolveWorkspaceCode: async () => ''
		} as unknown as IWorkspacesExplorerService;
		const env = { userRoamingDataHome: URI.file('/home/u/Library/AnyAgent/User') } as unknown as IWorkbenchEnvironmentService;
		const product = { dataFolderName: '.anyagent-dev' } as unknown as IProductService;
		const memory = ds.add(new AgentMemoryService(files, storage, path, workspaces, env, product));
		const sessions: IChatMemorySession[] = [];
		let linked: string | undefined;
		let saves = 0;
		const ctl = new ChatMemoryController(memory, { session: id => sessions.find(s => s.id === id), linkedWorkspace: () => linked, save: () => { saves++; } });
		const exists = async (p: string) => files.exists(URI.file(p));
		const read = async (p: string) => (await files.readFile(URI.file(p))).value.toString();
		return { files, memory, sessions, ctl, exists, read, link: (w: string | undefined) => { linked = w; }, saves: () => saves };
	}
	const chat = (id: string, title: string): IChatMemorySession => ({ id, title, messages: [{}] });

	test('resolveWorkspace: no id -> an error (never the first workspace); a code / name finds it', async () => {
		const t = await setup();
		const none = await t.memory.resolveWorkspace(undefined);
		assert.strictEqual(none.ok, false);
		assert.match(!none.ok ? none.error : '', /No workspace is linked to this chat/);
		assert.strictEqual((await t.memory.resolveWorkspace('current')).ok, false);
		const demo = await t.memory.resolveWorkspace('DEMOW');
		assert.ok(demo.ok && demo.target.folder.path === '/ws2');
		const s = await t.memory.storeFor('workspace', undefined, { sessionId: 's', title: 't' });
		assert.strictEqual(s.ok, false, 'no linked workspace: no Workspace memory');
		const w = await t.memory.write('workspace', { action: 'add', name: 'x', body: 'y' });
		assert.strictEqual(w.ok, false);
		assert.strictEqual(await t.exists('/ws1/.agents/memory/x.md'), false, 'nothing written to the first workspace');
	});

	test('two chats: two separate folders (slug + short id), one file per memory, each with its own MEMORY.md', async () => {
		const t = await setup();
		t.sessions.push(chat('session_1766300000000_ab12c', 'Plan the week'), chat('session_1766300000001_zz9x8', 'Café ideas!'));
		const a = await t.ctl.resolve('session_1766300000000_ab12c');
		const b = await t.ctl.resolve('session_1766300000001_zz9x8');
		assert.ok(a.ok && b.ok);
		assert.strictEqual(a.ok && a.label, 'This chat');
		assert.strictEqual(a.ok && a.store.folder.path, '/home/u/.anyagent/accounts/me@example.com/memory/chats/plan-the-week-0ab12c');
		assert.strictEqual(b.ok && b.store.folder.path, '/home/u/.anyagent/accounts/me@example.com/memory/chats/cafe-ideas-1zz9x8');
		await t.memory.writeIn(a.ok ? a.store : undefined!, { action: 'add', name: 'one', body: 'first' });
		await t.memory.writeIn(a.ok ? a.store : undefined!, { action: 'add', name: 'two', body: 'second' });
		await t.memory.writeIn(b.ok ? b.store : undefined!, { action: 'add', name: 'three', body: 'third' });
		assert.ok(await t.exists('/home/u/.anyagent/accounts/me@example.com/memory/chats/plan-the-week-0ab12c/one.md'));
		assert.ok(await t.exists('/home/u/.anyagent/accounts/me@example.com/memory/chats/plan-the-week-0ab12c/two.md'));
		assert.match(await t.read('/home/u/.anyagent/accounts/me@example.com/memory/chats/cafe-ideas-1zz9x8/MEMORY.md'), /- \[three\]/);
		// Shared does not list the chats' folders
		assert.deepStrictEqual((await t.memory.storeFolder('user', t.memory.userFolder()).list()).map(m => m.name), []);
		// the folder name is fixed with the chat (a rename keeps it)
		assert.strictEqual(t.sessions[0].memory?.folder, 'plan-the-week-0ab12c');
		(t.sessions[0] as { title: string }).title = 'Renamed';
		const again = await t.ctl.resolve('session_1766300000000_ab12c');
		assert.ok(again.ok && again.store.folder.path.endsWith('/plan-the-week-0ab12c'));
	});

	test('memories accumulate by place: the base, two workspaces (one file in each), Shared; nothing moves; places are kept', async () => {
		const t = await setup();
		const s = chat('session_x_aaaa1', 'Stocks');
		t.sessions.push(s);
		const base = await t.ctl.resolve(s.id);
		await t.memory.writeIn(base.ok ? base.store : undefined!, { action: 'add', name: 'buy-rule', body: 'Buy on Mondays.' });
		t.link('DEMOW');
		const ref = t.ctl.ref(s.id)!;
		const read: string[] = [];
		const block = await t.memory.buildChatPromptBlock(ref, w => { read.push(w); t.ctl.notePlace(s.id, w); });
		assert.deepStrictEqual(read, ['DEMOW']);
		assert.match(block, /Workspaces of this chat: DEMOW\./);
		const demo = await t.memory.storeFor('workspace', 'DEMOW', ref);
		const first = await t.memory.storeFor('workspace', 'FIRST', ref);
		assert.ok(demo.ok && first.ok);
		await t.memory.writeIn(demo.ok ? demo.store : undefined!, { action: 'add', name: 'both', body: 'x' });
		await t.memory.writeIn(first.ok ? first.store : undefined!, { action: 'add', name: 'both', body: 'x' });
		t.ctl.notePlace(s.id, 'FIRST');
		assert.ok(await t.exists('/home/u/.anyagent/accounts/me@example.com/memory/chats/stocks-xaaaa1/buy-rule.md'), 'the earlier memory stays where it was saved');
		assert.ok(await t.exists('/ws2/.agents/memory/both.md') && await t.exists('/ws1/.agents/memory/both.md'));
		assert.deepStrictEqual(s.memory?.places?.map(p => p.workspace), ['DEMOW', 'FIRST']);
		assert.deepStrictEqual(t.ctl.connectedWorkspaces(s.id), ['DEMOW', 'FIRST']);
		const groups = await t.ctl.groups(s.id);
		assert.deepStrictEqual(groups.map(g => `${g.key}|${g.label}|${g.here ? 'base' : ''}${g.linked ? 'linked' : ''}`), ['chat|This chat|base', 'shared|Shared (all chats)|', 'workspace:DEMOW|Workspace DEMOW|linked', 'workspace:FIRST|Workspace FIRST|']);
	});

	test('disconnect a workspace / Shared / one memory: not read or written for this chat, files stay; reconnect', async () => {
		const t = await setup();
		const s = chat('session_y_bbbb2', 'Disc');
		t.sessions.push(s);
		t.ctl.notePlace(s.id, 'DEMOW');
		const ref0 = t.ctl.ref(s.id)!;
		const demo = await t.memory.storeFor('workspace', 'DEMOW', ref0);
		await t.memory.writeIn(demo.ok ? demo.store : undefined!, { action: 'add', name: 'ws-note', body: 'WS-NOTE' });
		t.ctl.setPlaceDisconnected(s.id, 'workspace:DEMOW', true);
		const ref = t.ctl.ref(s.id)!;
		assert.strictEqual((await t.memory.storeFor('workspace', 'DEMOW', ref)).ok, false);
		const block = await t.memory.buildChatPromptBlock(ref);
		assert.ok(!block.includes('ws-note'));
		assert.match(block, /Disconnected from this chat by the user \(never read or save there\): Workspace DEMOW/);
		assert.ok(await t.exists('/ws2/.agents/memory/ws-note.md'), 'files stay');
		assert.deepStrictEqual(t.ctl.connectedWorkspaces(s.id), []);
		assert.ok((await t.ctl.groups(s.id)).find(g => g.key === 'workspace:DEMOW')?.disconnected);
		assert.throws(() => t.ctl.setPlaceDisconnected(s.id, 'chat', true), /cannot be disconnected/);
		t.ctl.setPlaceDisconnected(s.id, 'workspace:DEMOW', false);
		assert.strictEqual((await t.memory.storeFor('workspace', 'DEMOW', t.ctl.ref(s.id)!)).ok, true);
		// one memory
		const base = await t.ctl.resolve(s.id);
		const st = base.ok ? base.store : undefined!;
		await t.memory.writeIn(st, { action: 'add', name: 'keep-off', body: 'OFF-BODY' });
		t.ctl.setMemoryOff(s.id, st, 'keep-off', true);
		const b2 = await t.memory.buildChatPromptBlock(t.ctl.ref(s.id)!);
		assert.ok(!b2.includes('keep-off'));
		assert.ok(await t.exists(`${st.folder.path}/keep-off.md`));
		assert.ok((await t.ctl.groups(s.id))[0].memories.find(m => m.name === 'keep-off')?.off);
		t.ctl.setMemoryOff(s.id, st, 'keep-off', false);
		assert.match(await t.memory.buildChatPromptBlock(t.ctl.ref(s.id)!), /keep-off/);
		// Shared
		t.ctl.setPlaceDisconnected(s.id, 'shared', true);
		assert.match(await t.memory.buildChatPromptBlock(t.ctl.ref(s.id)!), /Shared memory is disconnected from this chat/);
	});

	test('custom folder as the base: checks (too wide, app data, a file, protected-free), new folder needs a confirm; writes go there', async () => {
		const t = await setup();
		const bad = async (p: string, re: RegExp) => { const r = await t.memory.checkCustomFolder(p); assert.ok(!r.ok && re.test(r.error), `${p}: ${JSON.stringify(r)}`); };
		await bad('relative/path', /not a full folder path/);
		await bad('/', /too wide/);
		await bad('~', /too wide/);
		await bad('~/.anyagent/accounts/me@example.com/workflows', /inside AnyAgent's own data/);
		await bad('~/Library/AnyAgent/User/x', /inside AnyAgent's own data/);
		await bad('~/.anyagent-dev/x', /inside AnyAgent's own data/);
		await bad('~/a-file.txt', /is a file/);
		const okMem = await t.memory.checkCustomFolder('~/.anyagent/accounts/me@example.com/memory/mine');
		assert.ok(okMem.ok, 'the account\'s memory folder is fine');
		const existing = await t.memory.checkCustomFolder('~/Notes');
		assert.deepStrictEqual(existing, { ok: true, path: '/home/u/Notes', exists: true });
		const fresh = await t.memory.checkCustomFolder('~/Notes/ai/../ai');
		assert.deepStrictEqual(fresh, { ok: true, path: '/home/u/Notes/ai', exists: false });
		await t.memory.createFolder('/home/u/Notes/ai');
		const s = chat('session_f_99999', 'Folder chat');
		t.sessions.push(s);
		await t.ctl.setChoice(s.id, { kind: 'folder', path: '/home/u/Notes/ai' });
		const r = await t.ctl.resolve(s.id);
		assert.ok(r.ok && r.label === '~/Notes/ai' && r.store.scope === 'folder');
		await t.memory.writeIn(r.ok ? r.store : undefined!, { action: 'add', name: 'n', body: 'b' });
		assert.ok(await t.exists('/home/u/Notes/ai/n.md'));
	});

	test('delete this chat\'s memories: per place (exact files) or all; other chats\' memories stay', async () => {
		const t = await setup();
		const s = chat('session_d_11111', 'Delete me');
		t.sessions.push(s);
		const own = await t.ctl.resolve(s.id);
		await t.memory.writeIn(own.ok ? own.store : undefined!, { action: 'add', name: 'a', body: 'a' });
		await t.memory.writeIn(own.ok ? own.store : undefined!, { action: 'add', name: 'b', body: 'b' });
		t.ctl.notePlace(s.id, 'DEMOW');
		const ws = await t.memory.storeFor('workspace', 'DEMOW', t.ctl.ref(s.id));
		await t.memory.writeIn(ws.ok ? ws.store : undefined!, { action: 'add', name: 'mine', body: 'm', source: formatChatSource({ sessionId: s.id, title: 'Delete me', date: '2026-12-21' }) });
		await t.memory.writeIn(ws.ok ? ws.store : undefined!, { action: 'add', name: 'other', body: 'o', source: formatChatSource({ sessionId: 'session_other', title: 'Other', date: '2026-12-21' }) });
		assert.deepStrictEqual(await t.ctl.chatMemoryFiles(s.id, 'workspace:DEMOW'), ['/ws2/.agents/memory/mine.md']);
		assert.strictEqual(await t.ctl.countChatMemories(s.id), 3);
		assert.strictEqual(await t.ctl.deleteChatMemories(s.id, 'workspace:DEMOW'), 1);
		assert.strictEqual(await t.exists('/ws2/.agents/memory/mine.md'), false);
		assert.ok(await t.exists('/ws2/.agents/memory/other.md'));
		assert.strictEqual(await t.ctl.deleteChatMemories(s.id), 2);
		assert.strictEqual(await t.ctl.countChatMemories(s.id), 0);
		assert.ok(await t.exists('/ws2/.agents/memory/other.md'));
	});

	test('the chat prompt block: this chat first, Shared, private only counted; the web folder browser hides app data', async () => {
		const t = await setup();
		const s = chat('session_p_22222', 'Private chat');
		t.sessions.push(s);
		const r = await t.ctl.resolve(s.id);
		const st = r.ok ? r.store : undefined!;
		await t.memory.writeIn(st, { action: 'add', name: 'bank', body: 'SECRET-BANK-NAME-XYZ' });
		await t.memory.writeIn(st, { action: 'add', name: 'colour', body: 'teal' });
		await st.setPrivate('bank', true);
		const block = await t.memory.buildChatPromptBlock(t.ctl.ref(s.id)!);
		assert.match(block, /Anything else, or when unsure: this chat's base memory, now This chat \(\/home\/u\/\.anyagent\/accounts\/me@example\.com\/memory\/chats\/private-chat-p22222\)/);
		assert.match(block, /- \[colour\]\(colour\.md\)/);
		assert.match(block, /\(1 private memory: names not shown\)/);
		assert.ok(!block.includes('bank') && !block.includes('SECRET-BANK'));
		assert.match(block, /No workspace is linked to this chat/);
		const cards = await t.memory.loadPromptScopes('DEMOW');
		assert.ok(cards.scopes.every(x => x.memories.every(m => !m.private)));
		await t.files.createFolder(URI.file('/home/u/.anyagent'));
		await t.files.createFolder(URI.file('/home/u/Documents'));
		const list = await t.memory.listFoldersForWeb();
		assert.strictEqual(list.path, '~');
		assert.deepStrictEqual(list.folders.map(f => f.name), ['Documents', 'Library', 'Notes'].filter(n => n !== 'Library'));
		const inside = await t.memory.listFoldersForWeb('~/Notes');
		assert.strictEqual(inside.parent, '~');
		await assert.rejects(() => t.memory.listFoldersForWeb('/etc'), /home folder/);
	});

	test('UI-200: a new chat (no message) has a provisional "new-chat-<id>" folder; using it keeps it after the first message', async () => {
		const t = await setup();
		const s: IChatMemorySession = { id: 'session_9_abcdef', title: 'New Conversation', messages: [] };
		t.sessions.push(s);
		const r = await t.ctl.resolve(s.id);
		assert.ok(r.ok && r.store.folder.path.endsWith('/chats/new-chat-abcdef'));
		assert.strictEqual(s.memory, undefined, 'nothing kept before the user uses it');
		t.ctl.pinFolder(s.id);
		assert.strictEqual((s as IChatMemorySession).memory?.folder, 'new-chat-abcdef');
		(s.messages as unknown[]).push({});
		(s as { title: string }).title = 'Plan the week';
		const after = await t.ctl.resolve(s.id);
		assert.ok(after.ok && after.store.folder.path.endsWith('/chats/new-chat-abcdef'), 'the path the user saw stays');
		// not used before the first message: the readable slug as before
		const s2: IChatMemorySession = { id: 'session_9_zzzzzz', title: 'Plan the month', messages: [{}] };
		t.sessions.push(s2);
		const r2 = await t.ctl.resolve(s2.id);
		assert.ok(r2.ok && r2.store.folder.path.endsWith('/chats/plan-the-month-zzzzzz'));
		// a choice made before the first message is kept (the folder name too)
		const s3: IChatMemorySession = { id: 'session_9_cccccc', title: 'New Conversation', messages: [] };
		t.sessions.push(s3);
		await t.ctl.setChoice(s3.id, { kind: 'folder', path: '/home/u/Notes' });
		assert.deepStrictEqual(s3.memory, { folder: 'new-chat-cccccc', choice: { kind: 'folder', path: '/home/u/Notes' } });
	});
});
