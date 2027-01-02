/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ATTACHMENT_TEXT_MAX, attachmentsPromptBlock, dragHasFiles, imageMimeType, isTextAttachment, imageSaveName, pastedFileName, screenshotFileName, sentAttachmentsShown, splitDataUrl, VOICE_NOTE_NOT_SENT_TEXT } from '../../common/agentCentralAttachments.js';

suite('UI-145 Agent Central attachments (paste / drop)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('pasted clipboard images are numbered; real file names are kept', () => {
		assert.strictEqual(pastedFileName('image.png', 'image/png', 1), 'Pasted image 1.png');
		assert.strictEqual(pastedFileName('', 'image/jpeg', 2), 'Pasted image 2.jpg');
		assert.strictEqual(pastedFileName('Screenshot 2026-12-15 at 10.00.00.png', 'image/png', 3), 'Screenshot 2026-12-15 at 10.00.00.png');
	});

	test('image and text detection by type or name', () => {
		assert.strictEqual(imageMimeType('a.PNG', ''), 'image/png');
		assert.strictEqual(imageMimeType('x', 'image/webp'), 'image/webp');
		assert.strictEqual(imageMimeType('report.pdf', 'application/pdf'), undefined);
		assert.ok(isTextAttachment('notes.md', ''));
		assert.ok(isTextAttachment('x', 'text/plain'));
		assert.ok(!isTextAttachment('a.zip', 'application/zip'));
	});

	test('splitDataUrl and dragHasFiles', () => {
		assert.deepStrictEqual(splitDataUrl('data:image/png;base64,AAAA'), { mimeType: 'image/png', base64: 'AAAA' });
		assert.deepStrictEqual(splitDataUrl('data:;base64,QQ=='), { mimeType: 'application/octet-stream', base64: 'QQ==' });
		assert.strictEqual(splitDataUrl('blob:xyz'), undefined);
		assert.ok(dragHasFiles(['text/plain', 'Files']));
		assert.ok(!dragHasFiles(['text/uri-list']));
		assert.ok(!dragHasFiles(undefined));
	});

	test('the message part lists every attachment (numbered, one per line) and carries text file content', () => {
		const block = attachmentsPromptBlock([
			{ name: 'shot.png', size: 2048, image: true },
			{ name: 'notes.txt', size: 5, text: 'hello' },
			{ name: 'data.zip', size: 3000 }
		]);
		assert.strictEqual(block, [
			'Attached files:',
			'1. shot.png (image, sent with this message)',
			'2. notes.txt (text file, content below)',
			'3. data.zip (2.9 KB; its content is not sent, only its name)',
			'',
			'--- notes.txt ---',
			'hello',
			'--- end of notes.txt ---'
		].join('\n'));
		assert.strictEqual(attachmentsPromptBlock([]), '');
		const long = attachmentsPromptBlock([{ name: 'big.log', size: 1, text: 'x'.repeat(ATTACHMENT_TEXT_MAX + 10) }]);
		assert.ok(long.includes('... (10 more characters not sent)'));
	});
});

suite('UI-191 voice notes in a sent message', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a voice note gets no "Attached:" line; a failed one gets the muted line once', () => {
		const file = { name: 'notes.txt' };
		const audioFile = { name: 'song.mp3', isAudio: true };
		const voice = { name: 'Voice Note 10:00:00.webm', isVoiceNote: true };
		assert.deepStrictEqual(sentAttachmentsShown([file, audioFile]), { listed: [file, audioFile] });
		assert.deepStrictEqual(sentAttachmentsShown([voice, file, voice]), { listed: [file], voiceNoteNotSent: VOICE_NOTE_NOT_SENT_TEXT });
		assert.deepStrictEqual(sentAttachmentsShown([]), { listed: [] });
		assert.strictEqual(VOICE_NOTE_NOT_SENT_TEXT, 'Voice note not transcribed \u2014 only your typed text was sent to the AI.');
	});

	test('CI-358: the name of a screenshot and the name offered when a picture is saved', () => {
		assert.strictEqual(screenshotFileName(new Date(2027, 0, 2, 2, 40, 12)), 'Screenshot 2027-01-02 at 02.40.12.png');
		assert.deepStrictEqual([
			imageSaveName('Screenshot 2027-01-02 at 02.40.12.png', 'image/png'),
			imageSaveName('photo.JPEG', 'image/jpeg'),
			imageSaveName('big.png', 'image/jpeg'),
			imageSaveName('a/b', 'image/png'),
			imageSaveName('', 'image/unknown')
		], ['Screenshot 2027-01-02 at 02.40.12.png', 'photo.JPEG', 'big.jpg', 'a-b.png', 'Picture']);
	});
});
