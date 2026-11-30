/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { attachmentOpenKind, isPlainAttachmentName } from '../../common/ticketAttachmentOpen.js';

suite('ticketAttachmentOpen (CI-97)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('images, PDF, audio / video of the media preview and text-like files open in an editor tab', () => {
		for (const n of ['0085-2-subworkflow-page.png', 'a.JPG', 'b.jpeg', 'c.gif', 'd.webp', 'e.svg', 'f.avif', 'invoice.pdf', 'r.PDF', 'voice.wav', 'v.mp3', 'clip.mp4', 'c.webm', 'notes.txt', 'r.md', 'data.json', 't.csv', 'run.log', 'x.yaml', 's.py', 'subtitles_x.json']) {
			assert.strictEqual(attachmentOpenKind(n), 'editor', n);
		}
	});

	test('documents, archives, other media and unknown types open with the default app', () => {
		for (const n of ['cv.docx', 'sheet.xlsx', 'deck.pptx', 'a.zip', 'movie.mov', 'song.m4a', 'noext', '.hidden', 'x.unknownext']) {
			assert.strictEqual(attachmentOpenKind(n), 'external', n);
		}
	});

	test('only plain file names are opened', () => {
		assert.strictEqual(isPlainAttachmentName('0085-2-subworkflow-page.png'), true);
		assert.strictEqual(isPlainAttachmentName('my file (1).png'), true);
		for (const n of ['', '.', '..', '../x.png', 'a/b.png', 'a\\b.png', 'x\u0000.png', '/etc/passwd']) {
			assert.strictEqual(isPlainAttachmentName(n), false, JSON.stringify(n));
		}
	});
});
