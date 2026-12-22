/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { decodeBase64 } from '../../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { planAnyAgentWebRequest } from '../../common/anyagentWebRequests.js';
import { IWebVoiceStatus, parseWebVoiceRequest, WEB_VOICE_MAX_UPLOADS, WEB_VOICE_NO_MODEL, WEB_VOICE_PART_MAX_BASE64, webVoiceMimeType, webVoiceResult, WebVoiceUploads } from '../../common/anyagentWebVoice.js';

const decode = (b64: string) => decodeBase64(b64).buffer;
const flush = () => new Promise(r => setTimeout(r, 0));

suite('UI-198: voice input of the web chat (chat.transcribe)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the request is checked: upload id, parts, audio type, base64 size', () => {
		assert.deepStrictEqual(parseWebVoiceRequest({ action: 'part', upload_id: 'up_12345678', index: 0, total: 2, mime_type: 'audio/mp4;codecs=mp4a.40.2', data: 'AAAA', extra: 1 }), { ok: true, request: { action: 'part', uploadId: 'up_12345678', index: 0, total: 2, mimeType: 'audio/mp4', data: 'AAAA' } });
		assert.deepStrictEqual(parseWebVoiceRequest({ action: 'status', upload_id: 'up_12345678' }), { ok: true, request: { action: 'status', uploadId: 'up_12345678' } });
		const err = (p: Record<string, unknown>) => { const r = parseWebVoiceRequest(p); return r.ok ? '' : r.error; };
		assert.match(err({ action: 'part', upload_id: 'x', index: 0, total: 1, mime_type: 'audio/webm', data: 'AAAA' }), /upload_id/);
		assert.match(err({ action: 'part', upload_id: 'up_12345678', index: 2, total: 2, mime_type: 'audio/webm', data: 'AAAA' }), /1 to 20 parts/);
		assert.match(err({ action: 'part', upload_id: 'up_12345678', index: 0, total: 1, mime_type: 'video/mp4', data: 'AAAA' }), /cannot be transcribed/);
		assert.match(err({ action: 'part', upload_id: 'up_12345678', index: 0, total: 1, mime_type: 'audio/webm', data: 'A'.repeat(WEB_VOICE_PART_MAX_BASE64 + 4) }), /not valid/);
		assert.match(err({ action: 'delete', upload_id: 'up_12345678' }), /action must be/);
		assert.strictEqual(webVoiceMimeType('audio/webm;codecs=opus'), 'audio/webm');
		assert.strictEqual(planAnyAgentWebRequest('chat.transcribe', { action: 'status', upload_id: 'up_12345678' }).kind, 'voice');
		assert.strictEqual(planAnyAgentWebRequest('chat.transcribe', { action: 'status' }).kind, 'error');
	});

	test('the parts are put together in order; the last one starts the transcription; the result is handed out once', async () => {
		const seen: { audio: number[]; mime: string }[] = [];
		const uploads = new WebVoiceUploads(async (audio, mime, onProgress) => {
			seen.push({ audio: [...audio], mime });
			onProgress(1, 2);
			return { status: 'done', text: 'hello there' };
		});
		// "AQID" = 1 2 3, "BAUG" = 4 5 6
		assert.deepStrictEqual(uploads.part({ action: 'part', uploadId: 'u1_abcdefgh', index: 1, total: 2, mimeType: 'audio/webm', data: 'BAUG' }, decode), { status: 'receiving', received: 1 });
		assert.strictEqual(uploads.status('u1_abcdefgh').status, 'receiving');
		assert.strictEqual(uploads.part({ action: 'part', uploadId: 'u1_abcdefgh', index: 0, total: 2, mimeType: 'audio/webm', data: 'AQID' }, decode).status, 'transcribing');
		await flush();
		assert.deepStrictEqual(seen, [{ audio: [1, 2, 3, 4, 5, 6], mime: 'audio/webm' }]);
		assert.deepStrictEqual(uploads.status('u1_abcdefgh'), { status: 'done', text: 'hello there' });
		assert.deepStrictEqual(uploads.status('u1_abcdefgh'), { status: 'unknown' }, 'dropped after it was read');
		assert.strictEqual(uploads.size, 0);
	});

	test('a part of another type, too many recordings, and cancel', () => {
		const uploads = new WebVoiceUploads(() => new Promise<IWebVoiceStatus>(() => { }));
		uploads.part({ action: 'part', uploadId: 'u1_abcdefgh', index: 0, total: 2, mimeType: 'audio/webm', data: 'AQID' }, decode);
		assert.throws(() => uploads.part({ action: 'part', uploadId: 'u1_abcdefgh', index: 1, total: 2, mimeType: 'audio/mp4', data: 'AQID' }, decode), /does not belong/);
		for (let i = 2; i <= WEB_VOICE_MAX_UPLOADS; i++) {
			uploads.part({ action: 'part', uploadId: `u${i}_abcdefgh`, index: 0, total: 2, mimeType: 'audio/webm', data: 'AQID' }, decode);
		}
		assert.throws(() => uploads.part({ action: 'part', uploadId: 'u9_abcdefgh', index: 0, total: 2, mimeType: 'audio/webm', data: 'AQID' }, decode), /still transcribing other recordings/);
		uploads.cancel('u1_abcdefgh');
		assert.strictEqual(uploads.size, WEB_VOICE_MAX_UPLOADS - 1);
	});

	test('old unfinished recordings are dropped; a failing transcription gives the plain sentence and the original error', async () => {
		let now = 0;
		const uploads = new WebVoiceUploads(async () => { throw new Error('socket hang up'); }, () => now);
		uploads.part({ action: 'part', uploadId: 'old_abcdefgh', index: 0, total: 2, mimeType: 'audio/webm', data: 'AQID' }, decode);
		now = 11 * 60_000;
		assert.strictEqual(uploads.status('old_abcdefgh').status, 'unknown');
		uploads.part({ action: 'part', uploadId: 'bad_abcdefgh', index: 0, total: 1, mimeType: 'audio/webm', data: 'AQID' }, decode);
		await flush();
		await flush();
		assert.deepStrictEqual(uploads.status('bad_abcdefgh'), { status: 'done', text: '', error: 'Could not transcribe the recording. Original error: socket hang up' });
	});

	test('the result words: no voice model, nothing recognized, an error with partial text', () => {
		assert.deepStrictEqual(webVoiceResult({ text: '' }, false), { status: 'done', text: '', error: WEB_VOICE_NO_MODEL, code: 'no_voice_model' });
		assert.strictEqual(WEB_VOICE_NO_MODEL, 'Set a voice model in AnyAgent on your computer (Settings > Voice & Audio Models).');
		assert.deepStrictEqual(webVoiceResult({ text: ' hi ' }, true), { status: 'done', text: 'hi' });
		assert.deepStrictEqual(webVoiceResult({ text: '' }, true), { status: 'done', text: '', error: 'No speech was recognized in the recording.' });
		assert.deepStrictEqual(webVoiceResult({ text: '', error: '401 bad key' }, true), { status: 'done', text: '', error: 'Could not transcribe the recording. Original error: 401 bad key' });
		assert.deepStrictEqual(webVoiceResult({ text: 'part one', error: 'Part 2 of 2 failed' }, true), { status: 'done', text: 'part one', error: 'Part 2 of 2 failed' });
	});
});
