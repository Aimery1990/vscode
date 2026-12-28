/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import {
	ANYAGENT_WEB_MAX_MESSAGE_BYTES, DEFAULT_ANYAGENT_WEB_SERVER_URL, effectiveAnyAgentWebServerUrl, LEGACY_DEFAULT_ANYAGENT_WEB_SERVER_URL, anyAgentWebApproveUrl, anyAgentWebRetryDelay, encodeAnyAgentWebResponse, parseAnyAgentWebServerMessage, parseAnyAgentWebServerUrl,
	readAnyAgentWebDeviceRequest, readAnyAgentWebDeviceRequestPoll
} from '../../common/anyagentWeb.js';

suite('AnyAgent Web connection: addresses, retries and messages (ANYAG-0573)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('CI-184: the default is urbay.ai; a stored old default moves to it, custom addresses are kept', () => {
		assert.strictEqual(DEFAULT_ANYAGENT_WEB_SERVER_URL, 'https://urbay.ai/anyagent');
		assert.strictEqual(LEGACY_DEFAULT_ANYAGENT_WEB_SERVER_URL, 'https://aimery.link/anyagent');
		for (const stored of [undefined, '', '  ', 'https://aimery.link/anyagent', 'https://aimery.link/anyagent/', ' HTTPS://Aimery.link/anyagent ']) {
			assert.strictEqual(effectiveAnyAgentWebServerUrl(stored), 'https://urbay.ai/anyagent', String(stored));
		}
		for (const custom of ['https://urbay.ai/anyagent', 'http://127.0.0.1:3050/anyagent', 'https://my.example.com/anyagent', 'https://aimery.link/anyagent-test']) {
			assert.strictEqual(effectiveAnyAgentWebServerUrl(custom), custom);
		}
		// the new default is a valid server address
		assert.strictEqual(parseAnyAgentWebServerUrl(DEFAULT_ANYAGENT_WEB_SERVER_URL).ok, true);
	});

	test('the socket and connect-request addresses come from the server address', () => {
		const aimery = {
			ok: true, serverUrl: 'https://aimery.link/anyagent', requestUrl: 'https://aimery.link/anyagent/api/device-requests', pollUrl: 'https://aimery.link/anyagent/api/device-requests/poll',
			socketUrl: 'wss://aimery.link/anyagent/ws/device', unpairUrl: 'https://aimery.link/anyagent/api/device/unpair', host: 'aimery.link'
		};
		assert.deepStrictEqual(parseAnyAgentWebServerUrl('https://aimery.link/anyagent'), aimery);
		// trailing slash, query and hash are dropped
		assert.deepStrictEqual(parseAnyAgentWebServerUrl('  https://aimery.link/anyagent/?x=1#y '), aimery);
		// a local dev server: http -> ws, with the port
		assert.deepStrictEqual(parseAnyAgentWebServerUrl('http://127.0.0.1:3050/anyagent'), {
			ok: true, serverUrl: 'http://127.0.0.1:3050/anyagent', requestUrl: 'http://127.0.0.1:3050/anyagent/api/device-requests', pollUrl: 'http://127.0.0.1:3050/anyagent/api/device-requests/poll',
			socketUrl: 'ws://127.0.0.1:3050/anyagent/ws/device', unpairUrl: 'http://127.0.0.1:3050/anyagent/api/device/unpair', host: '127.0.0.1:3050'
		});
		assert.strictEqual((parseAnyAgentWebServerUrl('http://localhost:3050') as { socketUrl: string }).socketUrl, 'ws://localhost:3050/ws/device');
	});

	test('wrong server addresses are refused in plain words; http only for this computer', () => {
		for (const bad of ['', 'aimery.link', 'ftp://aimery.link/anyagent', 'http://aimery.link/anyagent', 'https://user:pw@aimery.link/anyagent']) {
			const r = parseAnyAgentWebServerUrl(bad);
			assert.ok(!r.ok && r.error.length > 0, bad);
		}
	});

	test('connect request (ANYAG-0580): the answer is read; the poll secret is kept apart; the code shows as ABCD-EFGH', () => {
		const server = 'https://aimery.link/anyagent';
		const body = { request_id: 'r-1', poll_secret: 'S'.repeat(43), user_code: 'abcd-efgh', approve_url: 'https://aimery.link/anyagent/#/approve/ABCD-EFGH', expires_at: 1_900_000_000_000 };
		assert.deepStrictEqual(readAnyAgentWebDeviceRequest(200, body, server), {
			ok: true, requestId: 'r-1', pollSecret: 'S'.repeat(43), userCode: 'ABCD-EFGH', approveUrl: 'https://aimery.link/anyagent/#/approve/ABCD-EFGH', expiresAt: 1_900_000_000_000
		});
		assert.strictEqual(readAnyAgentWebDeviceRequest(200, { ...body, user_code: 'ABC' }, server).ok, false);
		assert.strictEqual(readAnyAgentWebDeviceRequest(200, { ...body, poll_secret: undefined }, server).ok, false);
		assert.match(readAnyAgentWebDeviceRequest(429, {}, server).error!, /Too many tries/);
		assert.match(readAnyAgentWebDeviceRequest(500, undefined, server).error!, /answered 500/);
	});

	test('the allow page is only opened on the server\'s own address', () => {
		const server = 'https://aimery.link/anyagent';
		const own = 'https://aimery.link/anyagent/#/approve/ABCD-EFGH';
		assert.strictEqual(anyAgentWebApproveUrl(server, 'ABCD-EFGH', own), own);
		assert.strictEqual(anyAgentWebApproveUrl('http://127.0.0.1:3050/anyagent', 'ABCD-EFGH', 'http://127.0.0.1:3050/anyagent/#/approve/ABCD-EFGH'), 'http://127.0.0.1:3050/anyagent/#/approve/ABCD-EFGH');
		for (const other of ['https://evil.example/anyagent/#/approve/ABCD-EFGH', 'https://aimery.link/other/#/approve/X', 'javascript:alert(1)', 'https://u:p@aimery.link/anyagent/', 'not a url', 42, undefined]) {
			assert.strictEqual(anyAgentWebApproveUrl(server, 'ABCD-EFGH', other), own, String(other));
		}
	});

	test('poll answers: pending, approved (token once), denied, expired; network-ish errors keep polling', () => {
		assert.deepStrictEqual(readAnyAgentWebDeviceRequestPoll(200, { ok: true, status: 'pending' }), { state: 'pending' });
		assert.deepStrictEqual(readAnyAgentWebDeviceRequestPoll(200, { ok: true, status: 'approved', device_id: 'd1', device_token: 'T' }), { state: 'approved', deviceId: 'd1', deviceToken: 'T' });
		assert.strictEqual(readAnyAgentWebDeviceRequestPoll(200, { ok: true, status: 'approved', device_id: 'd1' }).state, 'failed');
		assert.deepStrictEqual(readAnyAgentWebDeviceRequestPoll(200, { ok: true, status: 'denied' }), { state: 'denied' });
		assert.deepStrictEqual(readAnyAgentWebDeviceRequestPoll(410, { ok: false, status: 'expired' }), { state: 'expired' });
		assert.strictEqual(readAnyAgentWebDeviceRequestPoll(404, { ok: false, status: 'unknown' }).state, 'failed');
		assert.strictEqual(readAnyAgentWebDeviceRequestPoll(429, {}).state, 'pending');
		assert.strictEqual(readAnyAgentWebDeviceRequestPoll(502, undefined).state, 'pending');
		assert.strictEqual(readAnyAgentWebDeviceRequestPoll(200, { status: 'whatever' }).state, 'failed');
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
