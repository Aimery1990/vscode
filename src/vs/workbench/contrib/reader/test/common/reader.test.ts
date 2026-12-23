/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	audioSlug,
	buildAskAiPrompt,
	makeNoteTitle,
	parseReaderCardValue,
	quoteSelection,
	readerAudioFileName,
	readerAudioRelativePath,
	readerKindForFileName,
	readerSourceLabel,
	stringifyReaderCardValue,
	READER_AUDIO_PREFIX,
	READER_MAX_QUOTE,
} from '../../common/reader.js';

suite('UI-178 Reader helpers', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('readerKindForFileName maps the supported documents', () => {
		assert.strictEqual(readerKindForFileName('paper.pdf'), 'pdf');
		assert.strictEqual(readerKindForFileName('PAPER.PDF'), 'pdf');
		assert.strictEqual(readerKindForFileName('notes.md'), 'markdown');
		assert.strictEqual(readerKindForFileName('notes.markdown'), 'markdown');
		assert.strictEqual(readerKindForFileName('plain.txt'), 'text');
		assert.strictEqual(readerKindForFileName('photo.png'), 'unknown');
		assert.strictEqual(readerKindForFileName(undefined), 'unknown');
	});

	test('readerSourceLabel names the document and the page', () => {
		assert.strictEqual(readerSourceLabel('a.pdf', 3), '(Source: a.pdf, page 3)');
		assert.strictEqual(readerSourceLabel('a.pdf'), '(Source: a.pdf)');
		assert.strictEqual(readerSourceLabel('a.pdf', 0), '(Source: a.pdf)');
		assert.strictEqual(readerSourceLabel(''), '');
	});

	test('buildAskAiPrompt quotes the selection and leaves room for the question', () => {
		const prompt = buildAskAiPrompt('line one\nline two', 'chapter1.pdf', 2);
		assert.strictEqual(prompt, '> line one\n> line two\n(Source: chapter1.pdf, page 2)\n');
		assert.ok(prompt.endsWith('\n'), 'the prompt ends with an empty line for the user question');
	});

	test('quoteSelection cuts a long selection and keeps it a quote', () => {
		const long = 'a'.repeat(READER_MAX_QUOTE + 50);
		const quote = quoteSelection(long);
		assert.ok(quote.startsWith('> '));
		assert.ok(quote.endsWith('...'));
		assert.strictEqual(quote.length, READER_MAX_QUOTE + 5);
		assert.strictEqual(quoteSelection('   '), '');
	});

	test('makeNoteTitle takes the first line and cuts it', () => {
		assert.strictEqual(makeNoteTitle('First line\nsecond line'), 'First line second line');
		const long = 'x'.repeat(90);
		const title = makeNoteTitle(long);
		assert.strictEqual(title.length, 60);
		assert.ok(title.endsWith('…'));
		assert.strictEqual(makeNoteTitle(''), 'Untitled note');
	});

	test('readerAudioFileName is a wav with a readable slug', () => {
		const at = new Date(2026, 0, 14, 9, 30, 5).getTime();
		assert.strictEqual(readerAudioFileName('Hello there, world!', at), '20260114-093005-hello-there-world.wav');
		assert.strictEqual(readerAudioFileName('', at), `20260114-093005-audio.wav`);
		assert.ok(audioSlug('A'.repeat(80)).length <= 40);
	});

	test('readerAudioRelativePath points into the ticket attachments', () => {
		assert.strictEqual(readerAudioRelativePath('/tmp/x/a.wav'), `${READER_AUDIO_PREFIX}a.wav`);
		assert.strictEqual(readerAudioRelativePath('a.wav'), 'attachments/reader-audio/a.wav');
	});

	test('a card value survives a write and a read', () => {
		const value = {
			filePath: 'attachments/paper.pdf',
			fileName: 'paper.pdf',
			kind: 'pdf' as const,
			page: 4,
			zoom: 120,
			audioClips: [{ fileName: 'a.wav', text: 'hello', source: 'paper.pdf', createdAt: 1 }],
		};
		const parsed = parseReaderCardValue(stringifyReaderCardValue(value));
		assert.deepStrictEqual(parsed, value);
	});

	test('a broken card value gives an empty card back', () => {
		assert.deepStrictEqual(parseReaderCardValue('not json'), {});
		assert.deepStrictEqual(parseReaderCardValue(''), {});
		assert.deepStrictEqual(parseReaderCardValue(undefined), {});
		assert.deepStrictEqual(parseReaderCardValue('[1,2]'), {});
		assert.deepStrictEqual(parseReaderCardValue({ kind: 'weird', page: -3, audioClips: 'no' }).kind, undefined);
	});
});
