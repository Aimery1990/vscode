/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
// the pure note functions live in common/readerNotes.ts, so this suite runs under a bare `node --test`
// too (the browser file would pull the whole workbench layer, and its CSS, into a Node run)
import { noteDescription, InMemoryNoteFileService, parseNoteMeta, parseTicketMetaFields, firstExcerptLine, firstNonEmptyLine, pageMentionIn, readNoteBodyText, readNoteChildren, stripTicketFrontMatter } from '../../common/readerNotes.js';

// Minimal tdd shell (the same one the common notes suite uses): the compiled file is an ES module that calls the
// tdd globals `suite` / `test`, which the project's mocha (`--ui=tdd`) provides. Under a bare `node --test` only
// `describe` / `test` / the hooks of `node:test` exist, so the missing ones are filled in from there (a dynamic
// import, so the file keeps the repo's import rules). A runner that already provides a global keeps its own.
try {
	const nodeTest = await import('node:test');
	const g = globalThis as Record<string, unknown>;
	g['suite'] ??= (name: string, body: () => void): void => { nodeTest.describe(name, body); };
	g['test'] ??= (name: string, body: () => void | Promise<void>): void => { void nodeTest.test(name, body); };
	g['setup'] ??= (body: () => void | Promise<void>): void => { nodeTest.before(body); };
	g['suiteSetup'] ??= (body: () => void | Promise<void>): void => { nodeTest.before(body); };
	g['suiteTeardown'] ??= (body: () => void | Promise<void>): void => { nodeTest.after(body); };
	g['teardown'] ??= (body: () => void | Promise<void>): void => { nodeTest.afterEach(body); };
} catch {
	// no `node:test` here (a browser test page): the runner's own `suite` / `test` globals are used
}

suite('UI-178 Reader note helpers', () => {
	// the disposable-leak check is optional: it runs under mocha and stays quiet under a bare node
	if (typeof ensureNoDisposablesAreLeakedInTestSuite === 'function') {
		ensureNoDisposablesAreLeakedInTestSuite();
	}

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
		assert.strictEqual(meta!.title, 'My reading note'); // the real - **Title**: field is the title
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

	test('firstNonEmptyLine takes the first non-empty line', () => {
		assert.strictEqual(firstNonEmptyLine('\n\n  a note line  \nmore'), 'a note line');
		assert.strictEqual(firstNonEmptyLine(''), '');
	});

	test('pageMentionIn finds the first page number', () => {
		assert.strictEqual(pageMentionIn('From book.pdf, page 7'), 7);
		assert.strictEqual(pageMentionIn('no page mention'), undefined);
	});

	test('stripTicketFrontMatter removes the leading metadata block', () => {
		assert.strictEqual(stripTicketFrontMatter('---\nmeta: here\n---\nBody text'), 'Body text');
		assert.strictEqual(stripTicketFrontMatter('  Body only  '), 'Body only');
	});

	// --------------------------------------------------------------------------------------------------
	// A2: a note is found by its real `- **Ticket Type**: note` field, whatever the workspace code is.
	// The fixtures below are the real files of a note child ticket that the app really created: the
	// fields of DEMOW-0063 (`.agents/ticket.md` and `.agents/README.md` of a note ticket) under an
	// `ABC-` ticket code, so nothing assumes a `DEMOW-` prefix.
	// --------------------------------------------------------------------------------------------------

	test('readNoteChildren finds a Note child by its real Ticket Type field (ABC- prefix workspace)', async () => {
		const root = URI.file('/tmp/reader-test/workspace');
		const note = URI.joinPath(root, 'ABC-0007');
		const task = URI.joinPath(root, 'ABC-0008');
		const files = new InMemoryNoteFileService({
			// the real ticket.md of a note (the fields the Workspaces engine writes, as in DEMOW-0063)
			[note.path + '/.agents/ticket.md']: [
				'# ABC-0007', '', '## Overview', '',
				'- **Workspace ID**: ABC-0000',
				'- **Ticket ID**: ABC-0007',
				'- **Ticket Path**: ABC-0007',
				'- **Ticket Type**: note',
				'- **Type Definition**: A Note stores unstructured research, memos, and knowledge-base items.',
				'', '### Profile Data',
				'- **Created By**: User',
				'- **Owner Account**: autotest',
				'- **Ticket Code**: ABC', '',
				'- **Status**: Todo', '- **Priority**: Medium', ''
			].join('\n'),
			// the real README.md of the note: the Title and Description fields (Description on one line, `<br>` tokens)
			[note.path + '/.agents/README.md']: [
				'# ABC-0007', '',
				'- **Workspace ID**: ABC-0000',
				'- **Ticket ID**: ABC-0007',
				'- **Ticket Path**: ABC-0007',
				'- **Ticket Type**: note',
				'- **Title**: TodoList Web App - 集成测试报告',
				'- **Description**: 测试报告第一段<br>第二段<br>From fox.txt, page 3', ''
			].join('\n'),
			// a task child is not a note (it must not show in the list)
			[task.path + '/.agents/ticket.md']: '# ABC-0008\n\n- **Ticket Type**: task\n',
			[task.path + '/.agents/README.md']: '# ABC-0008\n\n- **Ticket Type**: task\n- **Title**: A task child\n',
			// an unrelated folder without any ticket file is not a note either
			[root.path + '/plain-folder/readme.txt']: 'not a ticket',
		});

		const notes = await readNoteChildren(root, files);

		assert.strictEqual(notes.length, 1, 'only the note child is listed');
		const entry = notes[0];
		assert.strictEqual(entry.id, 'ABC-0007', 'the id is the folder name, no workspace code assumed');
		assert.strictEqual(entry.title, 'TodoList Web App - 集成测试报告', 'the title comes from the real - **Title**: field');
		assert.strictEqual(entry.excerpt, '测试报告第一段', 'the excerpt is the first line of the description');
		assert.strictEqual(entry.page, 3, 'the page comes from the description (From ..., page 3)');
		assert.ok(URI.isUri(entry.uri) && entry.uri.path.endsWith('ABC-0007'));
	});

	test('readNoteBodyText decodes the real Description field (one line with <br> tokens)', async () => {
		const note = URI.file('/tmp/reader-test/workspace/ABC-0007');
		const files = new InMemoryNoteFileService({
			[note.path + '/.agents/README.md']: '# ABC-0007\n\n- **Ticket Type**: note\n- **Title**: A note\n- **Description**: First line of the note<br>Second line<br>Third<br>\n'
		});

		const body = await readNoteBodyText({ uri: note, id: 'ABC-0007', title: 'A note', excerpt: '' }, files);

		assert.strictEqual(body, 'First line of the note\nSecond line\nThird', 'the <br> tokens become real line breaks');
	});

	test('readNoteBodyText resolves the @file(.agents/fields/...) Description form', async () => {
		const note = URI.file('/tmp/reader-test/workspace/ABC-0010');
		const files = new InMemoryNoteFileService({
			// the real form a long Description is stored in: a reference to the field file
			[note.path + '/.agents/README.md']: '# ABC-0010\n\n- **Ticket Type**: note\n- **Title**: A long note\n- **Description**: @file(.agents/fields/description.txt) sha256:abc chars:12\n',
			[note.path + '/.agents/fields/description.txt']: '> The referenced quote line<br>## My notes<br>'
		});

		const body = await readNoteBodyText({ uri: note, id: 'ABC-0010', title: 'A long note', excerpt: '' }, files);

		assert.strictEqual(body, '> The referenced quote line<br>## My notes<br>', 'the reference is replaced by the field file content, exactly as stored');
	});

	test('readNoteBodyText falls back to the excerpt when the note has no description', async () => {
		const note = URI.file('/tmp/reader-test/workspace/ABC-0009');
		const files = new InMemoryNoteFileService({
			[note.path + '/.agents/README.md']: '# ABC-0009\n\n- **Ticket Type**: note\n- **Title**: Empty note\n- **Description**: None\n'
		});

		const body = await readNoteBodyText({ uri: note, id: 'ABC-0009', title: 'Empty note', excerpt: 'fallback line' }, files);

		assert.strictEqual(body, 'fallback line', 'the excerpt is shown when the Description is None');
	});
});