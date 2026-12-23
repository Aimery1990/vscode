/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { noteDescription } from '../../browser/readerContextMenu.js';
import { parseNoteMeta, stripTicketFrontMatter } from '../../browser/readerNotesView.js';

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

	test('parseNoteMeta reads the Title, the quote excerpt and the page', () => {
		const meta = parseNoteMeta('# My note\nType: note\n> First line of the quote\nFrom book.pdf, page 7\n');
		assert.ok(meta);
		assert.strictEqual(meta!.title, 'My note');
		assert.strictEqual(meta!.excerpt, 'First line of the quote');
		assert.strictEqual(meta!.page, 7);
		assert.strictEqual(meta!.isNote, true);
	});

	test('parseNoteMeta takes the Title: line over the heading', () => {
		const meta = parseNoteMeta('Title: Chosen title\n# Heading title\n');
		assert.ok(meta);
		assert.strictEqual(meta!.title, 'Chosen title');
	});

	test('parseNoteMeta needs a title', () => {
		assert.strictEqual(parseNoteMeta('no title at all\njust text\n'), undefined);
	});

	test('parseNoteMeta keeps the first page mention only', () => {
		const meta = parseNoteMeta('# n\nFrom a.pdf, page 2\nand page 9 later\n');
		assert.ok(meta);
		assert.strictEqual(meta!.page, 2);
	});

	test('stripTicketFrontMatter removes the leading metadata block', () => {
		assert.strictEqual(stripTicketFrontMatter('---\nmeta: here\n---\nBody text'), 'Body text');
		assert.strictEqual(stripTicketFrontMatter('  Body only  '), 'Body only');
	});
});