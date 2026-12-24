/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { noteDescription } from '../../browser/readerContextMenu.js';
import { parseNoteMeta, parseTicketMetaFields, firstExcerptLine, pageMentionIn, stripTicketFrontMatter } from '../../browser/readerNotesView.js';

suite('UI-178 Reader note helpers', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('noteDescription is the quote, the source line and an empty My notes section', () => {
		const text = noteDescription('The quick brown fox', 'fox.pdf', 3);
		assert.ok(text.startsWith('> The quick brown fox'), 'starts with the quote');
		assert.ok(text.includes('(Source: fox.pdf, page 3)'), 'has the source line');
		assert.ok(text.endsWith('## My notes\n'), 'ends with the empty notes section');
	});

	test('noteDescription without a file name has only the quote line', () => {
		const text = noteDescription('Hello');
		assert.ok(text.startsWith('> Hello'));
		assert.ok(!text.includes('(Source:'));
	});

	test('parseNoteMeta reads the real ticket file: a note is one with the Ticket Type field', () => {
		// the real format of a ticket folder (README.md / ticket.md), no workspace code assumed
		const meta = parseNoteMeta('# ABC-0001\n\n- **Ticket Type**: note\n- **Title**: My reading note\n');
		assert.ok(meta);
		assert.strictEqual(meta!.isNote, true);
		assert.strictEqual(meta!.title, 'ABC-0001'); // the heading line is the fallback title
	});

	test('parseTicketMetaFields reads Type, ID and Title of a real ticket file', () => {
		const fields = parseTicketMetaFields('# X-9\n\n- **Workspace ID**: X-0000\n- **Ticket ID**: X-9\n- **Ticket Type**: note\n- **Title**: Chapter notes\n');
		assert.ok(fields);
		assert.strictEqual(fields!.type, 'note');
		assert.strictEqual(fields!.id, 'X-9');
		assert.strictEqual(fields!.title, 'Chapter notes');
	});

	test('parseTicketMetaFields is undefined for a file without the fields', () => {
		assert.strictEqual(parseTicketMetaFields('just some text\nno fields at all\n'), undefined);
	});

	test('parseNoteMeta is not a note without the Ticket Type field', () => {
		const meta = parseNoteMeta('# Some task\n- **Ticket Type**: task\n');
		assert.ok(meta);
		assert.strictEqual(meta!.isNote, false);
	});

	test('parseNoteMeta keeps the first page mention only', () => {
		const meta = parseNoteMeta('# n\nFrom a.pdf, page 2\nand page 9 later\n');
		assert.ok(meta);
		assert.strictEqual(meta!.page, 2);
	});

	test('firstExcerptLine takes the first quote line', () => {
		assert.strictEqual(firstExcerptLine('> first quote\n> second quote\nplain'), 'first quote');
		assert.strictEqual(firstExcerptLine('no quotes here'), '');
	});

	test('pageMentionIn finds the first page number', () => {
		assert.strictEqual(pageMentionIn('From book.pdf, page 7'), 7);
		assert.strictEqual(pageMentionIn('no page mention'), undefined);
	});

	test('stripTicketFrontMatter removes the leading metadata block', () => {
		assert.strictEqual(stripTicketFrontMatter('---\nmeta: here\n---\nBody text'), 'Body text');
		assert.strictEqual(stripTicketFrontMatter('  Body only  '), 'Body only');
	});
});