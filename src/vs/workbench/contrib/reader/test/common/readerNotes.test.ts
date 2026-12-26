/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	InMemoryNoteFileService,
	readNoteChildren,
	readNoteBodyText,
	readNoteMeta,
	parseNoteMeta,
	parseTicketMetaFields,
	firstExcerptLine,
	firstNonEmptyLine,
	pageMentionIn,
	stripTicketFrontMatter,
	IReaderNoteEntry
} from '../../common/readerNotes.js';

/**
 * Node unit tests of the note reading logic (A2, B5). They run the pure functions in
 * `common/readerNotes.ts` with real ticket file content (no DOM), using an in-memory file service.
 *
 * The fixtures are the real files of a note child ticket the app actually creates, under an `ABC-`
 * ticket code, so nothing assumes a `DEMOW-` prefix: a note is a folder whose real ticket file
 * carries `- **Ticket Type**: note`, the title comes from the real `- **Title**: ...` field and the
 * body from the real `- **Description**: ...` field (`<br>` tokens decoded, `@file(...)` refs resolved).
 *
 * The suite runs both under the project's mocha (`--ui=tdd`, where `suite` / `test` are globals) and
 * under a bare `node --test` (where `describe` / `test` are the globals), so the suite wrapper falls
 * back to `describe` when `suite` is not there.
 */

// The suite runs under the project's mocha (`--ui=tdd`, where `suite` / `test` are globals) and under
// a bare `node --test`. Under mocha `suite` is used as it is; under a bare node the suite and its test
// wrapper come from `node:test`, taken with a dynamic import (the file keeps the repo's import rules,
// which allow only vs/... imports). `ensureNoDisposablesAreLeakedInTestSuite` is called only when it
// is there, and the hooks it needs are provided by the runner.
const tdd = await import('node:test');
const suiteFn: (name: string, body: () => void) => void =
	typeof suite === 'function' ? suite : (name: string, body: () => void) => tdd.describe(name, body);
const testFn: (name: string, body: () => void | Promise<void>) => void =
	typeof test === 'function' ? test : (name: string, body: () => void | Promise<void>) => { void tdd.test(name, body); };
// a bare `node --test` run has no `setup` hook, which ensureNoDisposablesAreLeakedInTestSuite calls; the
// hooks are taken from node:test and only the missing ones are provided, so mocha keeps its own and the
// assignment does not recurse into itself
const g = globalThis as Record<string, unknown>;
g['setup'] ??= (body: () => void | Promise<void>): void => { tdd.before(body); };
g['suiteSetup'] ??= (body: () => void | Promise<void>): void => { tdd.before(body); };
g['suiteTeardown'] ??= (body: () => void | Promise<void>): void => { tdd.after(body); };
g['teardown'] ??= (body: () => void | Promise<void>): void => { tdd.afterEach(body); };

suiteFn('UI-178 Reader notes from real ticket files', () => {
	// the disposable-leak check is optional: it runs under mocha and stays quiet under a bare node
	if (typeof ensureNoDisposablesAreLeakedInTestSuite === 'function') {
		ensureNoDisposablesAreLeakedInTestSuite();
	}

	testFn('readNoteChildren finds a Note child by its real Ticket Type field (ABC- prefix, not DEMOW-)', async () => {
		const root = URI.file('/tmp/reader-test/workspace');
		const note = URI.joinPath(root, 'ABC-0117');
		const task = URI.joinPath(root, 'ABC-0118');
		const files = new InMemoryNoteFileService({
			// the real ticket.md of a note (the fields the Workspaces engine writes)
			[note.path + '/.agents/ticket.md']: [
				'# ABC-0117', '', '## Overview', '',
				'- **Workspace ID**: ABC-0000',
				'- **Ticket ID**: ABC-0117',
				'- **Ticket Path**: ABC-0117',
				'- **Ticket Type**: note',
				'- **Type Definition**: A Note stores unstructured research, memos, and knowledge-base items.',
				'', '### Profile Data',
				'- **Created By**: User',
				'- **Owner Account**: autotest',
				'- **Ticket Code**: ABC', '',
				'- **Status**: Todo', '- **Priority**: Medium', ''
			].join('\n'),
			// the real README.md of the note: the Title and Description fields (one line, `<br>` tokens)
			[note.path + '/.agents/README.md']: [
				'# ABC-0117', '',
				'- **Workspace ID**: ABC-0000',
				'- **Ticket ID**: ABC-0117',
				'- **Ticket Path**: ABC-0117',
				'- **Ticket Type**: note',
				'- **Title**: Chapter one reading note',
				'- **Description**: The first quoted line<br>The second line<br>From fox.txt, page 3', ''
			].join('\n'),
			// a task child is not a note (it must not show in the list)
			[task.path + '/.agents/ticket.md']: '# ABC-0118\n\n- **Ticket Type**: task\n',
			[task.path + '/.agents/README.md']: '# ABC-0118\n\n- **Ticket Type**: task\n- **Title**: A task child\n',
			// an unrelated folder without any ticket file is not a note either
			[root.path + '/plain-folder/readme.txt']: 'not a ticket',
		});

		const notes = await readNoteChildren(root, files);

		assert.strictEqual(notes.length, 1, 'only the note child is listed');
		const entry = notes[0];
		assert.strictEqual(entry.id, 'ABC-0117', 'the id is the folder name, no workspace code assumed');
		assert.strictEqual(entry.title, 'Chapter one reading note', 'the title comes from the real - **Title**: field');
		assert.strictEqual(entry.excerpt, 'The first quoted line', 'the excerpt is the first line of the description');
		assert.strictEqual(entry.page, 3, 'the page comes from the description (From ..., page 3)');
		assert.ok(URI.isUri(entry.uri) && entry.uri.path.endsWith('ABC-0117'));
	});

	testFn('readNoteMeta returns undefined for a folder that is not a note', async () => {
		const task = URI.file('/tmp/reader-test/workspace/ABC-0118');
		const files = new InMemoryNoteFileService({
			[task.path + '/.agents/ticket.md']: '# ABC-0118\n\n- **Ticket Type**: task\n- **Title**: A task\n',
		});
		const meta = await readNoteMeta(task, files);
		assert.strictEqual(meta, undefined, 'a task child is not a note');
	});

	testFn('readNoteBodyText decodes the real Description field (one line with <br> tokens)', async () => {
		const note = URI.file('/tmp/reader-test/workspace/ABC-0117');
		const files = new InMemoryNoteFileService({
			[note.path + '/.agents/README.md']: '# ABC-0117\n\n- **Ticket Type**: note\n- **Title**: A note\n- **Description**: First line of the note<br>Second line<br>Third\n',
		});
		const entry: IReaderNoteEntry = { uri: note, id: 'ABC-0117', title: 'A note', excerpt: '' };
		const body = await readNoteBodyText(entry, files);
		assert.strictEqual(body, 'First line of the note\nSecond line\nThird', 'the <br> tokens become real line breaks');
	});

	testFn('readNoteBodyText resolves the @file(.agents/fields/...) Description form', async () => {
		const note = URI.file('/tmp/reader-test/workspace/ABC-0120');
		// the real form a long Description is stored in: the field value is a reference whose value file
		// holds the text (the reference format needs a 64 hex digit sha256 and the UTF-16 char count, see
		// workspacesExplorer/common/ticketFieldStore.ts). The fixture really writes that field file, so
		// readNoteBodyText has a body to read instead of falling back to the reference line.
		const value = '> The quote from the doc<br>## My notes'; // exactly 39 characters, like a real note body
		const sha = 'a'.repeat(64);
		assert.strictEqual(value.length, 39, 'the fixture body is about 39 characters');
		const files = new InMemoryNoteFileService({
			[note.path + '/.agents/README.md']: `# ABC-0120\n\n- **Ticket Type**: note\n- **Title**: A long note\n- **Description**: @file(.agents/fields/description.txt) sha256:${sha} chars:${value.length}\n`,
			// the field file the reference points at (the source of truth for the body)
			[note.path + '/.agents/fields/description.txt']: value
		});
		const entry: IReaderNoteEntry = { uri: note, id: 'ABC-0120', title: 'A long note', excerpt: '' };
		const body = await readNoteBodyText(entry, files);
		assert.strictEqual(body, value, 'the reference is replaced by the field file content');
		assert.ok(!body.startsWith('@file('), 'the raw reference line is not shown as the body');
	});

	testFn('readNoteBodyText falls back to the reference line when the field file cannot be read', async () => {
		const note = URI.file('/tmp/reader-test/workspace/ABC-0122');
		// only the ticket file exists: the field file the Description references is not written, so the
		// body falls back to the reference line instead of an empty note
		const reference = '@file(.agents/fields/missing.txt) sha256:' + 'b'.repeat(64) + ' chars:12';
		const files = new InMemoryNoteFileService({
			[note.path + '/.agents/README.md']: `# ABC-0122\n\n- **Ticket Type**: note\n- **Title**: A note without its field file\n- **Description**: ${reference}\n`
		});
		const entry: IReaderNoteEntry = { uri: note, id: 'ABC-0122', title: 'A note without its field file', excerpt: '' };
		const body = await readNoteBodyText(entry, files);
		assert.ok(body.startsWith('@file(.agents/fields/missing.txt)'), `the raw reference stays when the field file is missing, got: ${body}`);
	});

	testFn('readNoteBodyText falls back to the excerpt when the note has no description', async () => {
		const note = URI.file('/tmp/reader-test/workspace/ABC-0121');
		const files = new InMemoryNoteFileService({
			[note.path + '/.agents/README.md']: '# ABC-0121\n\n- **Ticket Type**: note\n- **Title**: Empty note\n- **Description**: None\n',
		});
		const entry: IReaderNoteEntry = { uri: note, id: 'ABC-0121', title: 'Empty note', excerpt: 'fallback line' };
		const body = await readNoteBodyText(entry, files);
		assert.strictEqual(body, 'fallback line', 'the excerpt is shown when the Description is None');
	});

	testFn('parseNoteMeta reads the real ticket file: a note is one with the Ticket Type field', () => {
		const meta = parseNoteMeta('# ABC-0001\n\n- **Ticket Type**: note\n- **Title**: My reading note\n');
		assert.ok(meta);
		assert.strictEqual(meta!.isNote, true);
		assert.strictEqual(meta!.title, 'My reading note'); // the real - **Title**: field is the title
	});

	testFn('parseNoteMeta is not a note without the Ticket Type field', () => {
		const meta = parseNoteMeta('# Some task\n- **Ticket Type**: task\n');
		assert.ok(meta);
		assert.strictEqual(meta!.isNote, false);
	});

	testFn('parseTicketMetaFields reads Type, ID and Title of a real ticket file', () => {
		const fields = parseTicketMetaFields('# X-9\n\n- **Workspace ID**: X-0000\n- **Ticket ID**: X-9\n- **Ticket Type**: note\n- **Title**: Chapter notes\n');
		assert.ok(fields);
		assert.strictEqual(fields!.type, 'note');
		assert.strictEqual(fields!.id, 'X-9');
		assert.strictEqual(fields!.title, 'Chapter notes');
	});

	testFn('parseTicketMetaFields is undefined for a file without the fields', () => {
		assert.strictEqual(parseTicketMetaFields('just some text\nno fields at all\n'), undefined);
	});

	testFn('firstExcerptLine and firstNonEmptyLine pick the right first line', () => {
		assert.strictEqual(firstExcerptLine('> first quote\n> second quote\nplain'), 'first quote');
		assert.strictEqual(firstExcerptLine('no quotes here'), '');
		assert.strictEqual(firstNonEmptyLine('\n\n  a note line  \nmore'), 'a note line');
		assert.strictEqual(firstNonEmptyLine(''), '');
	});

	testFn('pageMentionIn and stripTicketFrontMatter behave on real bodies', () => {
		assert.strictEqual(pageMentionIn('From book.pdf, page 7'), 7);
		assert.strictEqual(pageMentionIn('no page mention'), undefined);
		assert.strictEqual(stripTicketFrontMatter('---\nmeta: here\n---\nBody text'), 'Body text');
		assert.strictEqual(stripTicketFrontMatter('  Body only  '), 'Body only');
	});
});
