/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { chatNoteDescription } from '../../../reader/common/readerNotes.js';
import { findMediaField, parseWebMediaRequest } from '../../common/anyagentWebMedia.js';
import { isReaderCard, readerNotesForWeb, readerShown, readerValueOf, readingId, readingWithId } from '../../common/anyagentWebReader.js';

suite('AnyAgent Web reader (CI-335)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const field = { id: 'book', label: 'Book', type: 'reader', readerFileName: 'start.pdf', readerPage: 2 };
	const clip = { fileName: '20260114-a.wav', text: 'A quick fox.', createdAt: 20, source: 'b.pdf', page: 3 };

	test('the web names the card and a reading by its id, never a file', () => {
		const of = { workspace_id: 'W', ticket_id: 'W-1', card_id: 'book' };
		const variant = `reading-${readingId(clip)}`;
		assert.deepStrictEqual(parseWebMediaRequest('media.piece', { ...of, variant, path: '/etc/passwd' }), { ok: true, request: { workspaceId: 'W', ticketId: 'W-1', cardId: 'book', action: 'piece', variant, offset: 0 } });
		assert.deepStrictEqual(['reading-', 'reading-../../a.wav', `reading-${readingId(clip)}/..`].map(v => parseWebMediaRequest('media.piece', { ...of, variant: v }).ok), [false, false, false]);
		assert.deepStrictEqual([findMediaField([field], 'BOOK') === field, isReaderCard(field), isReaderCard({ type: 'tts' })], [true, true, false]);
		const value = { audioClips: [clip, { fileName: '', text: 'no sound' }] };
		assert.deepStrictEqual([readingWithId(value, readingId(clip)), readingWithId(value, readingId(value.audioClips[1])), readingWithId({}, 'x')], [clip, undefined, undefined]);
	});

	test('the document is the one the card shows: its website, its file, else the first file', () => {
		const files = ['notes.docx', 'c.md', 'b.pdf', 'a.txt'];
		const site = { url: 'https://example.com/a', title: 'A' };
		assert.deepStrictEqual([
			readerShown({ fileName: 'b.pdf' }, files), readerShown({ fileName: 'gone.pdf' }, files), readerShown({ fileName: '../x.pdf' }, files), readerShown({}, ['notes.docx']),
			readerShown({ fileName: 'b.pdf', websites: [site], websiteUrl: site.url }, files), readerShown({ fileName: 'b.pdf', websites: [site] }, files)
		], [
			{ file: 'b.pdf', doc: 'pdf' }, { file: 'a.txt', doc: 'text' }, { file: 'a.txt', doc: 'text' }, undefined, { website: site }, { file: 'b.pdf', doc: 'pdf' }
		]);
		assert.deepStrictEqual([readerValueOf(field, undefined), readerValueOf(field, '{"fileName":"b.pdf"}')].map(v => [v.fileName, v.page]), [['start.pdf', 2], ['b.pdf', undefined]]);
	});

	test('notes and readings like the card draws them: by time, without the quote marks and the source line, masked', () => {
		const entry = (id: string, createdAt: number, more = {}) => ({ uri: URI.file(`/t/${id}`), id, title: `Title ${id}`, excerpt: 'x', createdAt, ...more });
		const notes = [
			{ entry: entry('N-3', 30, { fromChat: true, source: 'b.pdf' }), body: chatNoteDescription([{ role: 'user', text: '**Why?**' }], 'b.pdf') },
			{ entry: entry('N-1', 10, { source: 'b.pdf', page: 4 }), body: '> The SECRET cat\n\n(Source: b.pdf, page 4)\n\n## My notes\nmine' },
			{ entry: entry('N-2', 21), body: '> A quick fox.\n\n## Answer from the chat\nIt is red.\n\n## My notes\n' }
		];
		const out = readerNotesForWeb(notes, [{ ...clip, noteTicket: notes[2].entry.uri.toString() }, { fileName: '', text: 'failed', createdAt: 40, fallbackReason: 'No model.' }], t => t.replaceAll('SECRET', '***'));
		assert.deepStrictEqual(out, [
			{ id: 'N-1', title: 'Title N-1', text: 'The *** cat', mine: 'mine', source: 'b.pdf', page: 4 },
			{ id: readingId(clip), text: 'A quick fox.', sound: `reading-${readingId(clip)}`, answer: 'It is red.', source: 'b.pdf', page: 3 },
			{ id: 'N-3', title: 'Title N-3', text: '**You**\n\n**Why?**', markdown: true, source: 'b.pdf' },
			{ id: readingId({ fileName: '', text: 'failed', createdAt: 40 }), text: 'failed', problem: 'No model.' }
		]);
		const big = readerNotesForWeb([{ entry: entry('N-1', 1), body: 'x'.repeat(1_000_001) }, { entry: entry('N-2', 2), body: 'small' }], [], t => t);
		assert.deepStrictEqual(big.map(n => n.text.slice(0, 27)), ['There is too much text in t', 'small']);
	});
});
