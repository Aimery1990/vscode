/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { AGENT_CENTRAL_SESSIONS_STORAGE_KEY } from '../../common/agentCentralSessions.js';
import { AGENT_CENTRAL_DELETED_SESSIONS_STORAGE_KEY, AgentCentralSessionStore, DELETED_SESSIONS_KEPT, IAgentCentralSessionStorage, ISyncSession, mergeSessionInto, messageKeys, parseDeletedChats, profileSessionStorage, sameSavedContent, syncWithOtherWindows, withDeletedChat } from '../../common/agentCentralSessionSync.js';

interface IMsg { id?: string; role: 'user' | 'assistant'; content: string; timestamp: string; memoryChanges?: { name: string; undone?: boolean }[] }
interface IChat extends ISyncSession { id: string; title: string; createdAt: number; updatedAt: number; messages: IMsg[]; customTitle?: string; model?: { credentialId: string; modelId: string } }

/** The profile storage every window of the account shares; `listeners` are the windows' storage listeners. */
class SharedStorage {
	sessions: string | undefined;
	deleted: string | undefined;
	private readonly listeners: { from: object; fn: () => void }[] = [];
	/** writes reach the other windows only on flush (like storage events arriving later) when `delayed` */
	delayed = false;
	private pending: (() => void)[] = [];
	listen(from: object, fn: () => void): void { this.listeners.push({ from, fn }); }
	access(from: object): IAgentCentralSessionStorage {
		const notify = () => {
			const run = () => this.listeners.filter(l => l.from !== from).forEach(l => l.fn());
			if (this.delayed) { this.pending.push(run); } else { run(); }
		};
		return {
			readSessions: () => this.sessions,
			writeSessions: v => { this.sessions = v; notify(); },
			readDeleted: () => this.deleted,
			writeDeleted: v => { this.deleted = v; notify(); }
		};
	}
	flush(): void {
		while (this.pending.length) {
			this.pending.shift()!();
		}
	}
}

let clock = 1000;
const now = () => ++clock;

function window(shared: SharedStorage): AgentCentralSessionStore<IChat> {
	const id = {};
	const store = new AgentCentralSessionStore<IChat>(shared.access(id), now);
	shared.listen(id, () => store.syncFromStorage());
	store.load();
	return store;
}

function chat(id: string, ...texts: string[]): IChat {
	return { id, title: id, createdAt: clock, updatedAt: clock, messages: texts.map((t, i) => ({ id: `${id}-m${i}`, role: i % 2 ? 'assistant' : 'user', content: t, timestamp: '10:00' })) };
}

function add(store: AgentCentralSessionStore<IChat>, chatId: string, text: string, role: 'user' | 'assistant' = 'user'): void {
	const s = store.sessions.find(x => x.id === chatId)!;
	s.messages.push({ id: `${chatId}-${text}`, role, content: text, timestamp: '10:01' });
	s.updatedAt = now();
	store.save(chatId);
}

function saved(shared: SharedStorage): IChat[] {
	return JSON.parse(shared.sessions || '[]');
}

function texts(list: readonly IChat[], id: string): string[] {
	return (list.find(s => s.id === id)?.messages ?? []).map(m => m.content);
}

suite('Agent Central chats in two windows lose no message (CI-240)', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('two windows with their own storage service (the app\'s profile storage, changes passed on as external)', () => {
		const ds = disposables.add(new DisposableStore());
		const keyOf = (base: string) => `${base}.acct1`;
		const s1 = ds.add(new InMemoryStorageService());
		const s2 = ds.add(new InMemoryStorageService());
		// what the main process does: a window's change reaches the other window as an external change
		const relay = (from: InMemoryStorageService, to: InMemoryStorageService) => ds.add(from.onDidChangeValue(StorageScope.PROFILE, undefined, ds)(e => {
			if (!e.external) {
				to.storeAll([{ key: e.key, value: from.get(e.key, StorageScope.PROFILE), scope: StorageScope.PROFILE, target: StorageTarget.USER }], true);
			}
		}));
		relay(s1, s2);
		relay(s2, s1);
		s1.store(keyOf(AGENT_CENTRAL_SESSIONS_STORAGE_KEY), JSON.stringify([chat('old', 'hello')]), StorageScope.PROFILE, StorageTarget.USER);
		const a = new AgentCentralSessionStore<IChat>(profileSessionStorage(s1, keyOf), now);
		const b = new AgentCentralSessionStore<IChat>(profileSessionStorage(s2, keyOf), now);
		const shownInB: string[][] = [];
		ds.add(syncWithOtherWindows(s1, keyOf, a, () => { }));
		ds.add(syncWithOtherWindows(s2, keyOf, b, ids => shownInB.push(ids)));
		a.load();
		b.load();
		// A starts a chat (e.g. the website's, answered in A), then B goes on in its old chat
		a.sessions.unshift(chat('web', 'from the phone', 'reply'));
		a.save('web');
		assert.deepStrictEqual(shownInB, [['web']], 'B shows the new chat at once');
		add(b, 'old', 'B again');
		a.delete('web');
		const final = JSON.parse(s1.get(keyOf(AGENT_CENTRAL_SESSIONS_STORAGE_KEY), StorageScope.PROFILE) || '[]') as IChat[];
		assert.deepStrictEqual(final.map(x => x.id), ['old']);
		assert.deepStrictEqual(texts(final, 'old'), ['hello', 'B again']);
		assert.deepStrictEqual(b.sessions.map(x => x.id), ['old']);
		assert.strictEqual(s2.get(keyOf(AGENT_CENTRAL_SESSIONS_STORAGE_KEY), StorageScope.PROFILE), s1.get(keyOf(AGENT_CENTRAL_SESSIONS_STORAGE_KEY), StorageScope.PROFILE));
		assert.deepStrictEqual(parseDeletedChats(s2.get(keyOf(AGENT_CENTRAL_DELETED_SESSIONS_STORAGE_KEY), StorageScope.PROFILE)).map(d => d.id), ['web']);
	});

	test('a new chat of window A stays when window B saves its own list (the old overwrite)', () => {
		const shared = new SharedStorage();
		shared.sessions = JSON.stringify([chat('old', 'hello', 'hi')]);
		const a = window(shared);
		const b = window(shared);
		a.sessions.unshift(chat('fromA', 'A asks'));
		a.save('fromA');
		add(b, 'old', 'B says more');
		assert.deepStrictEqual(saved(shared).map(s => s.id).sort(), ['fromA', 'old']);
		assert.deepStrictEqual(texts(saved(shared), 'old'), ['hello', 'hi', 'B says more']);
		assert.deepStrictEqual(texts(b.sessions, 'fromA'), ['A asks'], 'B shows A\'s new chat');
	});

	test('both windows add to the same chat at the same moment: every message is kept, both end the same', () => {
		const shared = new SharedStorage();
		shared.sessions = JSON.stringify([chat('c', 'q1', 'a1')]);
		const a = window(shared);
		const b = window(shared);
		shared.delayed = true; // neither window has seen the other's save yet
		add(a, 'c', 'from A');
		add(b, 'c', 'from B (web reply)', 'assistant');
		shared.flush();
		shared.flush();
		const final = texts(saved(shared), 'c');
		assert.deepStrictEqual([...final].sort(), ['a1', 'from A', 'from B (web reply)', 'q1'].sort());
		assert.deepStrictEqual(texts(a.sessions, 'c'), final);
		assert.deepStrictEqual(texts(b.sessions, 'c'), final);
		assert.ok(sameSavedContent(a.sessions, b.sessions));
	});

	test('the windows do not save back and forth once they agree', () => {
		const shared = new SharedStorage();
		shared.sessions = JSON.stringify([chat('c', 'q1')]);
		const a = window(shared);
		const b = window(shared);
		shared.delayed = true;
		add(a, 'c', 'x');
		add(b, 'c', 'y');
		const pending = (shared as unknown as { pending: unknown[] }).pending;
		let rounds = 0;
		while (pending.length && rounds < 10) {
			shared.flush();
			rounds++;
		}
		assert.ok(rounds < 10, 'the windows stop saving');
		assert.strictEqual(pending.length, 0);
		assert.deepStrictEqual(a.syncFromStorage(), []);
		assert.deepStrictEqual(b.syncFromStorage(), []);
		assert.deepStrictEqual([...texts(saved(shared), 'c')].sort(), ['q1', 'x', 'y']);
	});

	test('a chat deleted in one window is not brought back by the other', () => {
		const shared = new SharedStorage();
		shared.sessions = JSON.stringify([chat('keep', 'k'), chat('gone', 'g')]);
		const a = window(shared);
		const b = window(shared);
		a.delete('gone');
		assert.deepStrictEqual(b.sessions.map(s => s.id), ['keep']);
		add(b, 'keep', 'more');
		assert.deepStrictEqual(saved(shared).map(s => s.id), ['keep']);
		assert.deepStrictEqual(parseDeletedChats(shared.deleted).map(d => d.id), ['gone']);
	});

	test('a delete while the other window saves at the same moment still wins', () => {
		const shared = new SharedStorage();
		shared.sessions = JSON.stringify([chat('keep', 'k'), chat('gone', 'g')]);
		const a = window(shared);
		const b = window(shared);
		shared.delayed = true;
		a.delete('gone');
		add(b, 'keep', 'more'); // b still has 'gone' in memory and has not seen the delete
		shared.flush();
		shared.flush();
		assert.deepStrictEqual(saved(shared).map(s => s.id), ['keep']);
		assert.deepStrictEqual(texts(saved(shared), 'keep'), ['k', 'more']);
		assert.deepStrictEqual(b.sessions.map(s => s.id), ['keep']);
	});

	test('the settings of a chat changed last win; the messages of both stay', () => {
		const shared = new SharedStorage();
		shared.sessions = JSON.stringify([chat('c', 'q')]);
		const a = window(shared);
		const b = window(shared);
		shared.delayed = true;
		add(a, 'c', 'from A');
		const s = b.sessions[0];
		s.model = { credentialId: 'k2', modelId: 'paid-model' };
		b.save('c'); // later than A's save
		shared.flush();
		shared.flush();
		for (const list of [saved(shared), a.sessions, b.sessions]) {
			assert.deepStrictEqual(list[0].model, { credentialId: 'k2', modelId: 'paid-model' });
			assert.deepStrictEqual(list[0].messages.map(m => m.content), ['q', 'from A']);
		}
	});

	test('the merge keeps the objects the open chat holds (an Undo changes the saved message)', () => {
		const mine: IChat = chat('c', 'q', 'answer');
		mine.messages[1].memoryChanges = [{ name: 'pref' }];
		const held = mine.messages[1].memoryChanges![0];
		const held2 = mine.messages;
		const other: IChat = JSON.parse(JSON.stringify(mine));
		other.messages[1].memoryChanges![0].undone = true;
		other.messages.push({ id: 'n', role: 'user', content: 'new', timestamp: '10:02' });
		other.changedAt = (mine.changedAt ?? 0) + 5000;
		assert.strictEqual(mergeSessionInto(mine, other), true);
		assert.strictEqual(mine.messages, held2);
		assert.strictEqual(mine.messages[1].memoryChanges![0], held);
		assert.strictEqual(held.undone, true);
		assert.deepStrictEqual(mine.messages.map(m => m.content), ['q', 'answer', 'new']);
	});

	test('older messages without an id are told apart by their text; the same text twice stays twice', () => {
		const keys = messageKeys([{ role: 'user', content: 'hi', timestamp: '9:00' }, { role: 'user', content: 'hi', timestamp: '9:00' }, { id: 'x', role: 'user', content: 'hi', timestamp: '9:00' }]);
		assert.strictEqual(new Set(keys).size, 3);
		const mine: IChat = { id: 'c', title: 'c', createdAt: 1, updatedAt: 1, messages: [{ role: 'user', content: 'hi', timestamp: '9:00' }] };
		const other: IChat = { id: 'c', title: 'c', createdAt: 1, updatedAt: 2, messages: [{ role: 'user', content: 'hi', timestamp: '9:00' }, { role: 'user', content: 'hi', timestamp: '9:00' }] };
		mergeSessionInto(mine, other);
		assert.strictEqual(mine.messages.length, 2);
	});

	test('the list of deleted chats keeps the newest ids only', () => {
		let list = parseDeletedChats('not json');
		assert.deepStrictEqual(list, []);
		for (let i = 0; i < DELETED_SESSIONS_KEPT + 5; i++) {
			list = withDeletedChat(list, `c${i}`, i);
		}
		assert.strictEqual(list.length, DELETED_SESSIONS_KEPT);
		assert.strictEqual(list[list.length - 1].id, `c${DELETED_SESSIONS_KEPT + 4}`);
		assert.strictEqual(list[0].id, 'c5');
	});

	test('a new chat without messages stays in its window only', () => {
		const shared = new SharedStorage();
		const a = window(shared);
		const b = window(shared);
		a.sessions.unshift({ id: 'draft', title: 'New', createdAt: 1, updatedAt: 1, messages: [] });
		a.save();
		assert.deepStrictEqual(saved(shared), []);
		assert.deepStrictEqual(b.sessions, []);
		assert.deepStrictEqual(a.sessions.map(s => s.id), ['draft']);
	});
});
