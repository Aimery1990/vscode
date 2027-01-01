/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NOT_ALLOWED_FROM_WEB, planAnyAgentWebRequest } from '../../common/anyagentWebRequests.js';
import {
	checkWebAudioOffset, checkWebAudioPath, IWebAudioFileFacts, looksLikeAudio, markTemplateSounds, parseTemplateSound, WEB_AUDIO_CHUNK_BYTES, WEB_AUDIO_MAX_BYTES, webAudioFileRefusal, webAudioPiece
} from '../../common/anyagentWebAudio.js';

const bytes = (...xs: (number | string)[]) => new Uint8Array(xs.flatMap(x => typeof x === 'string' ? [...x].map(c => c.charCodeAt(0)) : [x]));
const FILE: IWebAudioFileFacts = { folderIsLink: false, folderIsDirectory: true, isLink: false, isFile: true, size: 1000 };

suite('AnyAgent Web: TTS card sound (UI-171)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('tts.audio takes the workspace, the ticket, the sound file in attachments/ and an offset; nothing else', () => {
		assert.deepStrictEqual(planAnyAgentWebRequest('tts.audio', { workspace_id: 'W-0000', ticket_id: 'W-0001', path: 'attachments/tts_material_and_audio.mp3', offset: 2097152, extra: 'x' }), {
			kind: 'ttsAudio', workspaceId: 'W-0000', ticketId: 'W-0001', audio: { path: 'attachments/tts_material_and_audio.mp3', name: 'tts_material_and_audio.mp3', mime: 'audio/mpeg' }, offset: 2097152
		});
		const first = planAnyAgentWebRequest('tts.audio', { workspace_id: 'W-0000', ticket_id: 'W-0001', path: ' attachments/a.WAV ' });
		assert.deepStrictEqual(first.kind === 'ttsAudio' && [first.offset, first.audio.mime, first.audio.path], [0, 'audio/wav', 'attachments/a.WAV']);
		assert.strictEqual(planAnyAgentWebRequest('tts.audio', { ticket_id: 'W-0001', path: 'attachments/a.mp3' }).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('tts.audio', { workspace_id: 'W-0000', path: 'attachments/a.mp3' }).kind, 'error');
		for (const m of ['tts.write', 'tts.delete', 'getAttachment', 'TTS.AUDIO', 'tts']) {
			assert.deepStrictEqual(planAnyAgentWebRequest(m, {}), { kind: 'error', error: NOT_ALLOWED_FROM_WEB }, m);
		}
	});

	test('path escapes, other folders, other tickets and absolute paths are refused', () => {
		const refused = [
			'../W-0002/attachments/a.mp3', 'attachments/../a.mp3', 'attachments/../../W-0002/attachments/a.mp3', '/etc/a.mp3', '/Users/x/attachments/a.mp3',
			'C:/x/a.mp3', 'c:a.mp3', '\\\\server\\share\\a.mp3', 'attachments\\a.mp3', 'attachments/sub/a.mp3', 'attachments/./a.mp3', './attachments/a.mp3',
			'.agents/a.mp3', 'W-0002/attachments/a.mp3', 'attachments/', 'attachments', 'a.mp3', 'attachments//a.mp3', 'attachments/.hidden.mp3',
			'attachments/a.mp3\u0000.txt', 'file:///etc/a.mp3', 'attachments/' + 'x'.repeat(300) + '.mp3'
		];
		for (const p of refused) {
			const r = checkWebAudioPath(p);
			assert.strictEqual(r.ok, false, p);
			assert.ok(!r.ok && /attachments folder|too long/.test(r.error), `${p}: ${!r.ok && r.error}`);
			assert.strictEqual(planAnyAgentWebRequest('tts.audio', { workspace_id: 'W-0000', ticket_id: 'W-0001', path: p }).kind, 'error', p);
		}
		for (const p of [undefined, null, '', '  ', 42, ['attachments/a.mp3'], { path: 'attachments/a.mp3' }]) {
			const r = checkWebAudioPath(p);
			assert.ok(!r.ok && /path is missing/.test(r.error), String(p));
		}
	});

	test('only sound file endings are taken', () => {
		for (const [name, mime] of [['a.mp3', 'audio/mpeg'], ['a.wav', 'audio/wav'], ['a.opus', 'audio/ogg'], ['a.ogg', 'audio/ogg'], ['a.aac', 'audio/aac'], ['a.m4a', 'audio/mp4'], ['a.flac', 'audio/flac'], ['a.webm', 'audio/webm'], ['tts x.MP3', 'audio/mpeg']]) {
			const r = checkWebAudioPath(`attachments/${name}`);
			assert.deepStrictEqual(r.ok && r.value.mime, mime, name);
		}
		for (const name of ['notes.txt', 'ticket.md', 'key.pem', 'a.mp3.txt', 'a.png', 'a.mp4', 'mp3', 'a.', 'a.html']) {
			const r = checkWebAudioPath(`attachments/${name}`);
			assert.ok(!r.ok && /^Only sound files \(mp3, wav, opus, ogg, aac, m4a, flac, webm\) can be played from the web/.test(r.error), name);
		}
	});

	test('links, folders that are links, non-files, empty files and files over 25 MB are refused', () => {
		assert.strictEqual(webAudioFileRefusal('a.mp3', FILE), undefined);
		assert.strictEqual(webAudioFileRefusal('a.mp3', { ...FILE, size: WEB_AUDIO_MAX_BYTES }), undefined);
		assert.match(webAudioFileRefusal('a.mp3', { ...FILE, isLink: true }) || '', /"a\.mp3" is a link to somewhere else/);
		assert.match(webAudioFileRefusal('a.mp3', { ...FILE, folderIsLink: true }) || '', /attachments folder of this ticket is a link/);
		assert.match(webAudioFileRefusal('a.mp3', { ...FILE, folderIsDirectory: false }) || '', /not a folder/);
		assert.match(webAudioFileRefusal('a.mp3', { ...FILE, isFile: false }) || '', /is not a file/);
		assert.match(webAudioFileRefusal('a.mp3', { ...FILE, size: 0 }) || '', /is empty/);
		assert.strictEqual(webAudioFileRefusal('a.mp3', { ...FILE, size: WEB_AUDIO_MAX_BYTES + 1 }), 'The sound file "a.mp3" is too large to play on the web (25 MB; the limit is 25 MB). Play it on the computer.');
		assert.match(webAudioFileRefusal('a.mp3', { ...FILE, size: 40 * 1024 * 1024 }) || '', /\(40 MB; the limit is 25 MB\)/);
	});

	test('the content must look like sound (MP3, WAV, Ogg, FLAC, AAC, M4A, WebM)', () => {
		assert.ok(looksLikeAudio(bytes('ID3', 4, 0, 0)));
		assert.ok(looksLikeAudio(bytes(0xff, 0xfb, 0x90, 0x64)));
		assert.ok(looksLikeAudio(bytes(0xff, 0xf1, 0x50, 0x80)));
		assert.ok(looksLikeAudio(bytes('RIFF', 36, 0, 0, 0, 'WAVEfmt ')));
		assert.ok(looksLikeAudio(bytes('OggS', 0)));
		assert.ok(looksLikeAudio(bytes('fLaC')));
		assert.ok(looksLikeAudio(bytes(0, 0, 0, 0x20, 'ftypM4A ')));
		assert.ok(looksLikeAudio(bytes(0x1a, 0x45, 0xdf, 0xa3)));
		for (const head of [bytes('hello world'), bytes('{"key": 1}'), bytes(0x89, 'PNG'), bytes('RIFF', 0, 0, 0, 0, 'AVI '), bytes('-----BEGIN'), bytes()]) {
			assert.strictEqual(looksLikeAudio(head), false);
		}
	});

	test('pieces of 2 MB; an offset past the end is refused', () => {
		assert.deepStrictEqual(checkWebAudioOffset(undefined), { ok: true, value: 0 });
		assert.deepStrictEqual(checkWebAudioOffset('2097152'), { ok: true, value: 2097152 });
		for (const bad of [-1, 1.5, '1e3', 'x', NaN, Infinity, {}]) {
			assert.strictEqual(checkWebAudioOffset(bad).ok, false, String(bad));
		}
		assert.deepStrictEqual(webAudioPiece(1000, 0), { ok: true, value: { offset: 0, length: 1000, done: true } });
		const size = WEB_AUDIO_CHUNK_BYTES * 2 + 5;
		assert.deepStrictEqual(webAudioPiece(size, 0), { ok: true, value: { offset: 0, length: WEB_AUDIO_CHUNK_BYTES, done: false } });
		assert.deepStrictEqual(webAudioPiece(size, WEB_AUDIO_CHUNK_BYTES * 2), { ok: true, value: { offset: WEB_AUDIO_CHUNK_BYTES * 2, length: 5, done: true } });
		assert.strictEqual(webAudioPiece(1000, 1000).ok, false);
		assert.ok(WEB_AUDIO_CHUNK_BYTES * 4 / 3 < 5 * 1024 * 1024 - 4096, 'one piece in base64 fits in a relay message');
	});

	test('CI-336: the sound saved in the template', () => {
		assert.deepStrictEqual(parseTemplateSound('data:audio/wav;base64,UklG'), { name: 'sound.wav', mime: 'audio/wav', base64: 'UklG' });
		assert.deepStrictEqual(parseTemplateSound('data:audio/mpeg;base64,SUQz'), { name: 'sound.mp3', mime: 'audio/mpeg', base64: 'SUQz' });
		assert.deepStrictEqual([undefined, '', 'attachments/a.mp3', 'data:text/html;base64,PGI+', 'data:audio/constructor;base64,AAAA', 'data:audio/wav,x'].map(parseTemplateSound), [undefined, undefined, undefined, undefined, undefined, undefined]);
		const ticket = { schema_definition: { fields: [{ id: 'a', type: 'tts' }, { id: 'b', type: 'tts' }, { id: 'c', type: 'text' }] } };
		markTemplateSounds(ticket, { schema_definition: { fields: [{ id: 'a', type: 'tts', ttsAudioDataUrl: 'data:audio/wav;base64,UklG' }, { id: 'b', type: 'tts' }, { id: 'c', type: 'text', ttsAudioDataUrl: 'data:audio/wav;base64,UklG' }] } });
		assert.deepStrictEqual(ticket.schema_definition.fields, [{ id: 'a', type: 'tts', ttsTemplateSound: true }, { id: 'b', type: 'tts' }, { id: 'c', type: 'text' }]);
	});
});
