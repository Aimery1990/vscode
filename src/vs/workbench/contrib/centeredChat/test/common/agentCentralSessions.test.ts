/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { hasChatMessages, parseSavedSessions, serializeSessions, sessionsWithMessages } from '../../common/agentCentralSessions.js';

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
