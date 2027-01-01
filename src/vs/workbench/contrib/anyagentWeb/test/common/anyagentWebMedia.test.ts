/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { hasKey } from '../../../../../base/common/types.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { checkWebMediaPath, findMediaField, looksLikeMedia, mediaOfCard, parseWebMediaRequest, soundCopyName, webMediaFileError, webMediaVersion } from '../../common/anyagentWebMedia.js';

suite('AnyAgent Web media (CI-332)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const of = { workspace_id: 'W', ticket_id: 'W-1', card_id: 'video' };

	test('a request names the card, never a file', () => {
		assert.deepStrictEqual(parseWebMediaRequest('media.info', { ...of, path: '/etc/passwd' }), { ok: true, request: { workspaceId: 'W', ticketId: 'W-1', cardId: 'video', action: 'info', sound: false } });
		assert.deepStrictEqual(parseWebMediaRequest('media.piece', { ...of, variant: 'sound', offset: 5, version: 'abc' }), { ok: true, request: { workspaceId: 'W', ticketId: 'W-1', cardId: 'video', action: 'piece', variant: 'sound', offset: 5, version: 'abc' } });
		assert.deepStrictEqual([{ ...of, card_id: '' }, { ...of, variant: 'x' }, { ...of, offset: -1 }, { ...of, offset: 1.5 }].map(p => parseWebMediaRequest('media.piece', p).ok), [false, false, false, false]);
	});

	test('the card plays the ticket\'s file, else its own', () => {
		const field = { id: 'video', label: 'My Video', type: 'media_player', mediaFilePath: '/a/template.mp4', mediaFileName: 'Template', mediaPlaybackRate: 1.5 };
		assert.strictEqual(findMediaField([{ id: 'video', type: 'text' }, field], 'my video'), field);
		assert.strictEqual(findMediaField([{ id: 'video', type: 'text' }], 'video'), undefined);
		assert.deepStrictEqual([
			mediaOfCard(field, undefined), mediaOfCard(field, 'None'), mediaOfCard(field, 'attachments/b.mp3'),
			mediaOfCard(field, JSON.stringify({ mediaFilePath: '/x/c.mp4', mediaFileName: 'C', mediaPlaybackRate: 9 })),
			mediaOfCard(field, JSON.stringify({ filePath: '/x/old.mp4' })), mediaOfCard(field, JSON.stringify({ mediaFilePath: '' }))
		], [
			{ path: '/a/template.mp4', name: 'Template', rate: 1.5 }, { path: '/a/template.mp4', name: 'Template', rate: 1.5 }, { path: 'attachments/b.mp3', name: 'b.mp3', rate: 1.5 },
			{ path: '/x/c.mp4', name: 'C', rate: 2 }, { path: '/x/old.mp4', name: 'Template', rate: 1.5 }, { path: '', name: 'Template', rate: 1.5 }
		]);
	});

	test('only sound and video files are sent', () => {
		const check = (path: string) => checkWebMediaPath({ path, name: path, rate: 1 });
		assert.deepStrictEqual([check('/x/a.MP4'), check('/x/a.mp3')], [{ kind: 'video', mime: 'video/mp4' }, { kind: 'audio', mime: 'audio/mpeg' }]);
		assert.deepStrictEqual([check(''), check('/x/.env'), check('/x/id_rsa'), check('/x/notes.txt')].map(c => hasKey(c, { error: true })), [true, true, true, true]);
		assert.deepStrictEqual([{ isFile: true, isLink: false, size: 5 }, { isFile: true, isLink: true, size: 5 }, { isFile: false, isLink: false, size: 5 }, { isFile: true, isLink: false, size: 0 }, { isFile: true, isLink: false, size: 3e9 }].map(f => !!webMediaFileError('a', f)), [false, true, true, true, true]);
		const bytes = (s: string) => Uint8Array.from(s, c => c.charCodeAt(0));
		assert.deepStrictEqual(['\0\0\0\x20ftypisom', 'ID3\x04', 'RIFF1234WAVE', 'OggS', '\x1a\x45\xdf\xa3', '\xff\xfb'].map(s => looksLikeMedia(bytes(s))), [true, true, true, true, true, true]);
		assert.deepStrictEqual(['PASSWORD=secret', 'RIFF1234WEBP', '\x89PNG', ''].map(s => looksLikeMedia(bytes(s))), [false, false, false, false]);
	});

	test('a changed file has another version, which does not show its path', () => {
		const v = webMediaVersion('/Users/me/a.mp4', 10, 20);
		assert.match(v, /^[0-9a-f]{20}$/);
		assert.strictEqual(new Set([v, webMediaVersion('/Users/me/b.mp4', 10, 20), webMediaVersion('/Users/me/a.mp4', 11, 20), webMediaVersion('/Users/me/a.mp4', 10, 21)]).size, 4);
		assert.strictEqual(soundCopyName('lesson 3.mp4'), 'lesson 3 (sound).m4a');
	});
});
