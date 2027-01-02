/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { hasKey } from '../../../../../base/common/types.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { checkWebMediaPath, findMediaField, isTtsCard, looksLikeMedia, mediaOfCard, parseWebMediaRequest, readDictationAnswers, readTtsDictation, soundCopyName, subtitlesForWeb, ttsDictationFile, ttsOfCard, webMediaFileError, webMediaVersion, webSubtitlesFile } from '../../common/anyagentWebMedia.js';

suite('AnyAgent Web media (CI-332)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const of = { workspace_id: 'W', ticket_id: 'W-1', card_id: 'video' };

	test('a request names the card, never a file', () => {
		assert.deepStrictEqual(parseWebMediaRequest('media.info', { ...of, path: '/etc/passwd' }), { ok: true, request: { workspaceId: 'W', ticketId: 'W-1', cardId: 'video', action: 'info', sound: false } });
		assert.deepStrictEqual(parseWebMediaRequest('media.piece', { ...of, variant: 'sound', offset: 5, version: 'abc' }), { ok: true, request: { workspaceId: 'W', ticketId: 'W-1', cardId: 'video', action: 'piece', variant: 'sound', offset: 5, version: 'abc' } });
		assert.deepStrictEqual([{ ...of, card_id: '' }, { ...of, variant: 'x' }, { ...of, offset: -1 }, { ...of, offset: 1.5 }, { ...of, length: 0 }].map(p => parseWebMediaRequest('media.piece', p).ok), [false, false, false, false, false]);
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

	test('dictation answers from the phone: only whole, sensible ones; a clock ahead counts as now', () => {
		const a = { text: 'the cat', correct: 2, total: 3, score: 0.667, at: 50 };
		assert.deepStrictEqual(readDictationAnswers({ 'seg@1.20': { ...a, more: 1 }, 's5@10.00': { ...a, at: 900 }, 'read:seg@1.20': a }, 100), { 'seg@1.20': a, 's5@10.00': { ...a, at: 100 }, 'read:seg@1.20': a });
		assert.deepStrictEqual([undefined, {}, { __proto__x: a }, { 'seg@1.2': a }, { 'seg@1.20': { ...a, correct: 4 } }, { 'seg@1.20': { ...a, score: 2 } }, { 'seg@1.20': { ...a, text: ' ' } }, { 'seg@1.20': { ...a, text: 'x'.repeat(6000) } }, { 'seg@1.20': 5 }].map(x => readDictationAnswers(x, 100)), new Array(9).fill(undefined));
		assert.strictEqual(parseWebMediaRequest('media.dictation', { ...of, answers: { 'seg@1.20': a } }).ok, true);
	});

	test('the subtitles of a card: off, not made, ready with the card\'s settings, for another file', () => {
		const field = { mediaSubtitlesEnabled: true, mediaSubtitleDisplayMode: 'scroll', mediaDictationSeconds: 7 };
		const value = { subtitlesFile: 'attachments/subtitles_lesson.json', dictationUnit: 'seconds', dictation: { 'seg@1.00': { text: 'a', correct: 1, total: 1, score: 1, at: 5 } } };
		const doc = { version: 1 as const, mediaName: 'a.mp4', mediaSize: 10, provider: '', model: '', createdAt: 0, segments: [{ start: 1, end: 2, text: 'a' }] };
		assert.deepStrictEqual([webSubtitlesFile(field, value), webSubtitlesFile({}, value), webSubtitlesFile(field, { subtitlesFile: '../secret.json' }), webSubtitlesFile(field, {})], ['attachments/subtitles_lesson.json', undefined, undefined, undefined]);
		assert.deepStrictEqual([subtitlesForWeb({}, value, doc, {}), subtitlesForWeb(field, value, undefined, {})], [{ state: 'off' }, { state: 'none' }]);
		const ready = { state: 'ready', segments: doc.segments, mode: 'scroll', unit: 'seconds', seconds: 7, autoPause: true, answers: value.dictation };
		assert.deepStrictEqual(subtitlesForWeb(field, value, doc, { name: 'a.mp4', sizeBytes: 10 }), ready);
		const notes = [{ name: 'a.mp4', sizeBytes: 11 }, { name: 'b.mp4' }].map(m => { const s = subtitlesForWeb(field, value, doc, m); return s.state === 'ready' ? s.note : undefined; });
		assert.deepStrictEqual(notes.map(n => /changed since|extracted from "a\.mp4"/.exec(n ?? '')?.[0]), ['changed since', 'extracted from "a.mp4"']);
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

	test('an Audio / TTS card: its own sound with the text that was read, else the template\'s sound with the template\'s text', () => {
		const field = { id: 'listen', label: 'Listen', type: 'TTS', defaultContent: 'Salut.', ttsAudioDataUrl: 'data:audio/wav;base64,AA', ttsPlaybackRate: 0.8 };
		assert.deepStrictEqual([findMediaField([field], 'listen') === field, isTtsCard(field), isTtsCard({ type: 'media_player' })], [true, true, false]);
		const own = { audioRelativePath: 'attachments/a.mp3', text: 'Bonjour {name}.', ttsPlaybackRate: 1.5 };
		assert.deepStrictEqual(ttsOfCard(field, JSON.stringify({ ...own, lastSynthesizedText: 'Bonjour Claire.' })), { path: 'attachments/a.mp3', template: undefined, rate: 1.5, label: 'Listen', text: 'Bonjour Claire.' });
		assert.strictEqual(ttsOfCard(field, JSON.stringify(own)).text, '', 'a text with a {variable} is not what is heard');
		// (the ticket's own text was not read yet: the template's sound reads the template's text)
		assert.deepStrictEqual(ttsOfCard(field, JSON.stringify({ text: 'Another text.' })), { path: '', template: field.ttsAudioDataUrl, rate: 0.8, label: 'Listen', text: 'Salut.' });
		assert.strictEqual(ttsOfCard(field, 'None').text, 'Salut.');
	});

	test('the dictation answers of an Audio / TTS card belong to one sound of one ticket', () => {
		const answers = { 'seg@1.00': { text: 'a', correct: 1, total: 1, score: 1, at: 5 } };
		const json = JSON.stringify({ version: 1, ticket: 'W-1', sound: 'abc', dictation: answers });
		assert.deepStrictEqual([readTtsDictation(json, 'W-1', 'abc'), readTtsDictation(json, 'W-1', 'new'), readTtsDictation(json, 'W-2', 'abc'), readTtsDictation('{', 'W-1', 'abc')], [answers, {}, {}, {}]);
		assert.strictEqual(ttsDictationFile('Listen 1/../x'), 'attachments/dictation_listen_1____x.json');
	});

	test('a changed file has another version, which does not show its path', () => {
		const v = webMediaVersion('/Users/me/a.mp4', 10, 20);
		assert.match(v, /^[0-9a-f]{20}$/);
		assert.strictEqual(new Set([v, webMediaVersion('/Users/me/b.mp4', 10, 20), webMediaVersion('/Users/me/a.mp4', 11, 20), webMediaVersion('/Users/me/a.mp4', 10, 21)]).size, 4);
		assert.strictEqual(soundCopyName('lesson 3.mp4'), 'lesson 3 (sound).m4a');
	});
});
