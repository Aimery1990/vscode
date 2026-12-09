/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ANYAGENT_WEB_MAX_MESSAGE_BYTES, anyAgentWebRetryDelay, encodeAnyAgentWebResponse, normalizePairingCode, parseAnyAgentWebServerMessage, parseAnyAgentWebServerUrl } from '../../common/anyagentWeb.js';

suite('AnyAgent Web connection: addresses, retries and messages (ANYAG-0573)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the socket and pairing addresses come from the server address', () => {
		assert.deepStrictEqual(parseAnyAgentWebServerUrl('https://aimery.link/anyagent'), {
			ok: true, serverUrl: 'https://aimery.link/anyagent', pairUrl: 'https://aimery.link/anyagent/api/devices/pair', socketUrl: 'wss://aimery.link/anyagent/ws/device', host: 'aimery.link'
		});
		// trailing slash, query and hash are dropped
		assert.deepStrictEqual(parseAnyAgentWebServerUrl('  https://aimery.link/anyagent/?x=1#y '), {
			ok: true, serverUrl: 'https://aimery.link/anyagent', pairUrl: 'https://aimery.link/anyagent/api/devices/pair', socketUrl: 'wss://aimery.link/anyagent/ws/device', host: 'aimery.link'
		});
		// a local dev server: http -> ws, with the port
		assert.deepStrictEqual(parseAnyAgentWebServerUrl('http://127.0.0.1:3050/anyagent'), {
			ok: true, serverUrl: 'http://127.0.0.1:3050/anyagent', pairUrl: 'http://127.0.0.1:3050/anyagent/api/devices/pair', socketUrl: 'ws://127.0.0.1:3050/anyagent/ws/device', host: '127.0.0.1:3050'
		});
		assert.strictEqual((parseAnyAgentWebServerUrl('http://localhost:3050') as { socketUrl: string }).socketUrl, 'ws://localhost:3050/ws/device');
	});

	test('wrong server addresses are refused in plain words; http only for this computer', () => {
		for (const bad of ['', 'aimery.link', 'ftp://aimery.link/anyagent', 'http://aimery.link/anyagent', 'https://user:pw@aimery.link/anyagent']) {
			const r = parseAnyAgentWebServerUrl(bad);
			assert.ok(!r.ok && r.error.length > 0, bad);
		}
	});

	test('pairing codes: 8 letters or digits, spaces and dashes ignored, upper-cased', () => {
		assert.strictEqual(normalizePairingCode('abcd-1234'), 'ABCD1234');
		assert.strictEqual(normalizePairingCode(' AB CD 12 34 '), 'ABCD1234');
		assert.strictEqual(normalizePairingCode('ABC123'), undefined);
		assert.strictEqual(normalizePairingCode('ABCD12345'), undefined);
		assert.strictEqual(normalizePairingCode('ABCD12_4'), undefined);
	});

	test('reconnect waits 1 s, 2 s, 4 s ... up to 60 s', () => {
		assert.deepStrictEqual([0, 1, 2, 3, 4, 5, 6, 7, 50].map(anyAgentWebRetryDelay), [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
		assert.strictEqual(anyAgentWebRetryDelay(-3), 1000);
	});

	test('server messages are read without throwing', () => {
		assert.deepStrictEqual(parseAnyAgentWebServerMessage('{"type":"welcome","deviceId":"d1"}'), { type: 'welcome', deviceId: 'd1' });
		assert.deepStrictEqual(parseAnyAgentWebServerMessage('{"type":"ping"}'), { type: 'ping' });
		assert.deepStrictEqual(parseAnyAgentWebServerMessage('{"type":"request","id":"r1","method":"getTicket","params":{"ticket_id":"A-1"}}'), { type: 'request', id: 'r1', method: 'getTicket', params: { ticket_id: 'A-1' } });
		assert.deepStrictEqual(parseAnyAgentWebServerMessage('{"type":"request","id":7,"method":"listWorkspaces"}'), { type: 'request', id: '7', method: 'listWorkspaces', params: {} });
		assert.deepStrictEqual(parseAnyAgentWebServerMessage('{"type":"request","id":"r2"}'), { type: 'invalid', reason: 'request without method', id: 'r2' });
		assert.strictEqual(parseAnyAgentWebServerMessage('{"type":"request","method":"x"}').type, 'invalid');
		assert.strictEqual(parseAnyAgentWebServerMessage('not json').type, 'invalid');
		assert.strictEqual(parseAnyAgentWebServerMessage('[1]').type, 'invalid');
		assert.deepStrictEqual(parseAnyAgentWebServerMessage('{"type":"news"}'), { type: 'other', messageType: 'news' });
	});

	test('answers: ok / error, and an answer over 5 MB becomes an error answer', () => {
		assert.deepStrictEqual(JSON.parse(encodeAnyAgentWebResponse('r1', { ok: true, result: { a: 1 } })), { type: 'response', id: 'r1', ok: true, result: { a: 1 } });
		assert.deepStrictEqual(JSON.parse(encodeAnyAgentWebResponse('r2', { ok: false, error: 'Not allowed from the web' })), { type: 'response', id: 'r2', ok: false, error: 'Not allowed from the web' });
		const big = encodeAnyAgentWebResponse('r3', { ok: true, result: 'x'.repeat(ANYAGENT_WEB_MAX_MESSAGE_BYTES) });
		assert.deepStrictEqual(JSON.parse(big), { type: 'response', id: 'r3', ok: false, error: 'The answer is too large to send (over 5 MB).' });
		// multi-byte text is counted in bytes
		const cjk = encodeAnyAgentWebResponse('r4', { ok: true, result: '中'.repeat(Math.ceil(ANYAGENT_WEB_MAX_MESSAGE_BYTES / 3) + 10) });
		assert.strictEqual(JSON.parse(cjk).ok, false);
	});
});
