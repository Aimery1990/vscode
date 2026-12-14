/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { hasChatMessages, lastUsedAt, parseSavedSessions, pickSessionToOpen, serializeSessions, sessionsByRecentUse, sessionsWithMessages } from '../../common/agentCentralSessions.js';

interface ITestSession {
	id: string;
	messages: { role: string; content: string }[];
}

suite('Agent Central keeps only conversations with messages (UI-127)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const empty1: ITestSession = { id: 'e1', messages: [] };
	const full1: ITestSession = { id: 'f1', messages: [{ role: 'user', content: 'a' }] };
	const empty2: ITestSession = { id: 'e2', messages: [] };
	const full2: ITestSession = { id: 'f2', messages: [{ role: 'user', content: 'b' }, { role: 'assistant', content: 'c' }] };

	test('a conversation counts only with at least one message', () => {
		assert.strictEqual(hasChatMessages(empty1), false);
		assert.strictEqual(hasChatMessages(full1), true);
		assert.strictEqual(hasChatMessages(undefined), false);
		assert.strictEqual(hasChatMessages({} as ITestSession), false);
	});

	test('the list keeps the order and drops the empty ones', () => {
		assert.deepStrictEqual(sessionsWithMessages([empty1, full1, empty2, full2]).map(s => s.id), ['f1', 'f2']);
	});

	test('saving writes only conversations with messages', () => {
		const saved = JSON.parse(serializeSessions([empty1, full1, empty2, full2]));
		assert.deepStrictEqual(saved.map((s: ITestSession) => s.id), ['f1', 'f2']);
		assert.strictEqual(serializeSessions([empty1]), '[]');
	});

	test('loading drops empty ones saved by older versions and survives bad data', () => {
		assert.deepStrictEqual(parseSavedSessions<ITestSession>(JSON.stringify([empty1, full1, empty2, full2])).map(s => s.id), ['f1', 'f2']);
		assert.deepStrictEqual(parseSavedSessions('not json'), []);
		assert.deepStrictEqual(parseSavedSessions('{"a":1}'), []);
		assert.deepStrictEqual(parseSavedSessions(undefined), []);
		assert.deepStrictEqual(parseSavedSessions('[null, 3]'), []);
	});
});

interface IUseSession {
	id: string;
	createdAt: number;
	updatedAt: number;
	messages: { role: string; content: string }[];
}

suite('Agent Central opens on the chat used last; History by last use (UI-131)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const m = [{ role: 'user', content: 'x' }];
	// stored newest-created first (like the app), but the oldest one was used last
	const created3: IUseSession = { id: 'c3', createdAt: 3000, updatedAt: 3500, messages: m };
	const empty: IUseSession = { id: 'e', createdAt: 9000, updatedAt: 9000, messages: [] };
	const created2: IUseSession = { id: 'c2', createdAt: 2000, updatedAt: 2500, messages: m };
	const created1: IUseSession = { id: 'c1', createdAt: 1000, updatedAt: 8000, messages: m };
	const all = [created3, empty, created2, created1];

	test('last use is the last message time, else the creation time', () => {
		assert.strictEqual(lastUsedAt(created1), 8000);
		assert.strictEqual(lastUsedAt({ id: 'x', createdAt: 5, messages: [] }), 5);
		assert.strictEqual(lastUsedAt({ id: 'x', messages: [] }), 0);
	});

	test('History lists the chats with messages, the one used last first', () => {
		assert.deepStrictEqual(sessionsByRecentUse(all).map(s => s.id), ['c1', 'c3', 'c2']);
	});

	test('equal times keep the stored order', () => {
		const a = { id: 'a', createdAt: 1, updatedAt: 10, messages: m };
		const b = { id: 'b', createdAt: 1, updatedAt: 10, messages: m };
		assert.deepStrictEqual(sessionsByRecentUse([a, b]).map(s => s.id), ['a', 'b']);
		assert.deepStrictEqual(sessionsByRecentUse([b, a]).map(s => s.id), ['b', 'a']);
	});

	test('opens the active chat when it still exists', () => {
		assert.strictEqual(pickSessionToOpen(all, 'c2')?.id, 'c2');
	});

	test('without an active id (New Chat cleared it) opens the chat used last, not the first stored one', () => {
		assert.strictEqual(pickSessionToOpen(all, undefined)?.id, 'c1');
		assert.strictEqual(pickSessionToOpen(all, '')?.id, 'c1');
	});

	test('an active id of a deleted or empty chat falls back to the chat used last', () => {
		assert.strictEqual(pickSessionToOpen(all, 'gone')?.id, 'c1');
		assert.strictEqual(pickSessionToOpen(all, 'e')?.id, 'c1');
	});

	test('no saved chat: nothing to open (a new chat is started)', () => {
		assert.strictEqual(pickSessionToOpen([empty], undefined), undefined);
		assert.strictEqual(pickSessionToOpen([], 'c1'), undefined);
	});
});
