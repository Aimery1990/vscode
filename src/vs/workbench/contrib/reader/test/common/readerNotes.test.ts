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
	noteBodySections,
	noteCardText,
	pageMentionIn,
	sourceNameIn,
	splitMyNotesSection,
	stripTicketFrontMatter,
	IReaderNoteEntry,
	chatNoteDescription,
	chatNoteTitle,
	chatNoteWithText,
	readChatNote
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

// Minimal tdd shell: the compiled file is an ES module that calls the tdd globals `suite` / `test` and
// the shared helper's `setup`. Under the project's mocha (`--ui=tdd`) they are all there and nothing is
// touched; under a bare `node --test` the missing ones come from `node:test` (a dynamic import, so the
// file keeps the repo's import rules, which allow only vs/... imports). Only what is missing is
// defined, so a runner that already provides a global keeps its own. The import is wrapped in try / catch:
// a browser runner (no `node:test`) keeps the tdd globals its page provides and the fallback is skipped.
try {
	const nodeTest = await import('node:test');
	const g = globalThis as Record<string, unknown>;
	g['suite'] ??= (name: string, body: () => void): void => { nodeTest.describe(name, body); };
	g['test'] ??= (name: string, body: () => void | Promise<void>): void => { void nodeTest.test(name, body); };
	// the hooks ensureNoDisposablesAreLeakedInTestSuite uses
	g['setup'] ??= (body: () => void | Promise<void>): void => { nodeTest.before(body); };
	g['suiteSetup'] ??= (body: () => void | Promise<void>): void => { nodeTest.before(body); };
	g['suiteTeardown'] ??= (body: () => void | Promise<void>): void => { nodeTest.after(body); };
	g['teardown'] ??= (body: () => void | Promise<void>): void => { nodeTest.afterEach(body); };
} catch {
	// no `node:test` here (a browser test page): the runner's own `suite` / `test` globals are used
}

suite('UI-178 Reader notes from real ticket files', () => {
	// the disposable-leak check is optional: it runs under mocha and stays quiet under a bare node
	if (typeof ensureNoDisposablesAreLeakedInTestSuite === 'function') {
		ensureNoDisposablesAreLeakedInTestSuite();
	}

	test('readNoteChildren finds a Note child by its real Ticket Type field (ABC- prefix, not DEMOW-)', async () => {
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

	test('readNoteMeta returns undefined for a folder that is not a note', async () => {
		const task = URI.file('/tmp/reader-test/workspace/ABC-0118');
		const files = new InMemoryNoteFileService({
			[task.path + '/.agents/ticket.md']: '# ABC-0118\n\n- **Ticket Type**: task\n- **Title**: A task\n',
		});
		const meta = await readNoteMeta(task, files);
		assert.strictEqual(meta, undefined, 'a task child is not a note');
	});

	test('readNoteBodyText decodes the real Description field (one line with <br> tokens)', async () => {
		const note = URI.file('/tmp/reader-test/workspace/ABC-0117');
		const files = new InMemoryNoteFileService({
			[note.path + '/.agents/README.md']: '# ABC-0117\n\n- **Ticket Type**: note\n- **Title**: A note\n- **Description**: First line of the note<br>Second line<br>Third\n',
		});
		const entry: IReaderNoteEntry = { uri: note, id: 'ABC-0117', title: 'A note', excerpt: '' };
		const body = await readNoteBodyText(entry, files);
		assert.strictEqual(body, 'First line of the note\nSecond line\nThird', 'the <br> tokens become real line breaks');
	});

	test('readNoteBodyText resolves the @file(.agents/fields/...) Description form', async () => {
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

	test('readNoteBodyText falls back to the reference line when the field file cannot be read', async () => {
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

	test('readNoteBodyText falls back to the excerpt when the note has no description', async () => {
		const note = URI.file('/tmp/reader-test/workspace/ABC-0121');
		const files = new InMemoryNoteFileService({
			[note.path + '/.agents/README.md']: '# ABC-0121\n\n- **Ticket Type**: note\n- **Title**: Empty note\n- **Description**: None\n',
		});
		const entry: IReaderNoteEntry = { uri: note, id: 'ABC-0121', title: 'Empty note', excerpt: 'fallback line' };
		const body = await readNoteBodyText(entry, files);
		assert.strictEqual(body, 'fallback line', 'the excerpt is shown when the Description is None');
	});

	test('parseNoteMeta reads the real ticket file: a note is one with the Ticket Type field', () => {
		const meta = parseNoteMeta('# ABC-0001\n\n- **Ticket Type**: note\n- **Title**: My reading note\n');
		assert.ok(meta);
		assert.strictEqual(meta!.isNote, true);
		assert.strictEqual(meta!.title, 'My reading note'); // the real - **Title**: field is the title
	});

	test('parseNoteMeta is not a note without the Ticket Type field', () => {
		const meta = parseNoteMeta('# Some task\n- **Ticket Type**: task\n');
		assert.ok(meta);
		assert.strictEqual(meta!.isNote, false);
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

	test('firstExcerptLine and firstNonEmptyLine pick the right first line', () => {
		assert.strictEqual(firstExcerptLine('> first quote\n> second quote\nplain'), 'first quote');
		assert.strictEqual(firstExcerptLine('no quotes here'), '');
		assert.strictEqual(firstNonEmptyLine('\n\n  a note line  \nmore'), 'a note line');
		assert.strictEqual(firstNonEmptyLine(''), '');
	});

	test('pageMentionIn and stripTicketFrontMatter behave on real bodies', () => {
		assert.strictEqual(pageMentionIn('From book.pdf, page 7'), 7);
		assert.strictEqual(pageMentionIn('no page mention'), undefined);
		assert.strictEqual(stripTicketFrontMatter('---\nmeta: here\n---\nBody text'), 'Body text');
		assert.strictEqual(stripTicketFrontMatter('  Body only  '), 'Body only');
	});

	test('sourceNameIn reads the source of the note quote, both forms the app writes', () => {
		// the line Make note writes: `(Source: a.txt)`
		assert.strictEqual(sourceNameIn('> Line 1: the quick brown\n(Source: a.txt)\n\n## My notes'), 'a.txt');
		// the page form of the design: `From fox.pdf, page 3`
		assert.strictEqual(sourceNameIn('From fox.pdf, page 3\nand more'), 'fox.pdf');
		// a body with no source names none
		assert.strictEqual(sourceNameIn('just my own words'), undefined);
	});

	test('sourceNameIn keeps the brackets of a website address', () => {
		// the source line of a website note: the title with its address, the address ends with `)`
		assert.strictEqual(
			sourceNameIn('> A passage.\\n(Source: Reader Home - http://127.0.0.1:8080/wiki/Reader_(book))\\n'),
			'Reader Home - http://127.0.0.1:8080/wiki/Reader_(book)',
			'the closing bracket of the address is part of the source'
		);
		// a file source with a page keeps the old form: only the file name is read back
		assert.strictEqual(sourceNameIn('(Source: b.md, page 1)'), 'b.md');
	});

	// DEMOW-0159 (Notes cards, items 6 and 7): what a card draws of the note body
	test('noteCardText drops the > prefix and the standalone source line', () => {
		const body = '> Plain line 40.\n> Plain line 41.\n\n(Source: c.txt)\n\n## My notes\n';
		const shown = noteCardText(body);
		assert.strictEqual(shown, 'Plain line 40.\nPlain line 41.\n\n## My notes', 'the quote starts at the left edge, the source line is out');
		assert.ok(!shown.includes('>'), 'no > prefix is left');
		assert.ok(!/c\.txt/.test(shown), 'the file name is not on the card');
	});

	test('noteCardText keeps the user words and an empty body stays empty', () => {
		assert.strictEqual(noteCardText('My own words only'), 'My own words only');
		assert.strictEqual(noteCardText('(Source: b.md)'), '', 'a body that is only the source line shows nothing');
		assert.strictEqual(noteCardText(''), '');
	});

	test('noteCardText drops a source line whose address ends with a bracket', () => {
		const body = '> A passage of the page.\n\n(Source: Reader Home - http://127.0.0.1:8080/wiki/Reader_(book))\n\n## My notes\n';
		const shown = noteCardText(body);
		assert.strictEqual(shown, 'A passage of the page.\n\n## My notes', 'the source line is out even when the address ends with `)`');
		assert.ok(!/http/.test(shown), 'the address of the source line is not on the card');
	});

	test('noteCardText drops every level of a nested quote', () => {
		assert.strictEqual(noteCardText('>> deeper'), 'deeper', 'a nested quote starts at the left edge too');
		assert.strictEqual(noteCardText('>> nested\n> one\nplain'), 'nested\none\nplain');
	});

	test('noteCardText leaves a code block as written', () => {
		const shown = noteCardText('```\n> ls -la\n\n\nx\n```\n> quote line');
		assert.ok(shown.includes('> ls -la'), 'the > inside the code block is the user text and stays');
		assert.ok(shown.includes('\n\n\nx\n'), 'blank lines inside the code block stay as written');
		assert.ok(shown.endsWith('> quote line'.replace('> ', '')), 'the quote outside the block loses its prefix');
	});

	// DEMOW-0159 (Notes cards, item 5): the sections a voice card shows of its note
	test('noteBodySections finds the answer and the My notes words', () => {
		const body = [
			'> A second old recording with a note of its own.',
			'(Source: book.pdf, page 4)',
			'## My notes',
			'Words I wrote under my reading.',
			'(Source: book.pdf, page 4)'
		].join('\n');
		const sections = noteBodySections(body);
		assert.strictEqual(sections.myNotes, 'Words I wrote under my reading.', 'the user words, without the source line');
		assert.strictEqual(sections.answer, undefined, 'no answer section in this note');
	});

	test('noteBodySections finds an Add to note answer and an empty My notes section', () => {
		const body = [
			'> The quote',
			'(Source: a.txt)',
			'## Answer from the chat',
			'',
			'This is a local test answer from the fake service.',
			'## My notes',
			''
		].join('\n');
		const sections = noteBodySections(body);
		assert.strictEqual(sections.answer, 'This is a local test answer from the fake service.');
		assert.strictEqual(sections.myNotes, undefined, 'an empty My notes section has no words');
	});

	test('noteBodySections of a note without sections shows nothing', () => {
		const sections = noteBodySections('> Only a quote\n(Source: a.txt)\n');
		assert.strictEqual(sections.answer, undefined);
		assert.strictEqual(sections.myNotes, undefined);
	});

	test('noteBodySections keeps a sub-heading inside its section', () => {
		const one = noteBodySections('## My notes\n### Draft\nidea under the heading');
		assert.strictEqual(one.myNotes, '### Draft\nidea under the heading', 'the sub-heading and its words stay in My notes');
		const both = noteBodySections('## Answer from the chat\n### Part one\nanswer words\n## My notes\n### Draft\nidea');
		assert.strictEqual(both.answer, '### Part one\nanswer words');
		assert.strictEqual(both.myNotes, '### Draft\nidea');
	});

	// --------------------------------------------------------------------------------------------
	// The fixtures below are the REAL files of the note ticket the app created while T3 was worked on
	// (probe run in the real app, workspace code `RDR`, note `RDR-0002`): the note is listed, its title
	// comes from the real Title field, its excerpt from the first line of the real Description field.
	// --------------------------------------------------------------------------------------------

	test('readNoteChildren lists the real note ticket the app created (RDR- prefix, not DEMOW-)', async () => {
		const root = URI.file('/tmp/reader-test/workspace');
		const note = URI.joinPath(root, 'RDR-0002');
		const files = new InMemoryNoteFileService({
			// the real `.agents/README.md` of the note the app made (verbatim, `<br>` tokens and all)
			[note.path + '/.agents/README.md']: [
				'# RDR-0002', '',
				'- **Workspace ID**: RDR-0000',
				'- **Ticket ID**: RDR-0002',
				'- **Ticket Path**: RDR-0001/RDR-0002',
				'- **Ticket Type**: note',
				'- **Title**: My own note title',
				'- **Description**: > Line 1: the quick brown<br>(Source: a.txt)<br><br>## My notes',
				'- **Ego MDs Paths**:',
				'  - [README.md](RDR-0001/RDR-0002/.agents/README.md)', ''
			].join('\n'),
			// the real `.agents/ticket.md` of that note (Overview + Profile Data; the app writes both files)
			[note.path + '/.agents/ticket.md']: [
				'# RDR-0002', '', '## Overview', '',
				'- **Workspace ID**: RDR-0000',
				'- **Ticket ID**: RDR-0002',
				'- **Ticket Path**: RDR-0001/RDR-0002',
				'- **Ticket Type**: note',
				'- **Type Definition**: A Note stores unstructured research, memos, and knowledge-base items.',
				'', '### Profile Data',
				'- **Created By**: User',
				'- **Ticket Code**: RDR', '',
				'- **Status**: Todo', '- **Priority**: Medium', ''
			].join('\n'),
		});

		const notes = await readNoteChildren(root, files);
		assert.strictEqual(notes.length, 1, 'the real note ticket is listed');
		const entry = notes[0];
		assert.strictEqual(entry.id, 'RDR-0002', 'the id is the folder name');
		assert.strictEqual(entry.title, 'My own note title', 'the title is the real Title field the user typed');
		assert.strictEqual(entry.excerpt, 'Line 1: the quick brown', 'the excerpt is the quote line of the real Description');
		assert.strictEqual(entry.source, 'a.txt', 'the source comes from the real (Source: a.txt) line');
		assert.strictEqual(entry.page, undefined, 'no page in this body');
	});

	// --------------------------------------------------------------------------------------------
	// The two fixtures below are the VERBATIM files of the note ticket the real app wrote (probe run,
	// workspace code `RDR`, note `RDR-0002`): `.agents/README.md` and `.agents/ticket.md` exactly as
	// they came out of the app, with the Ego MDs Paths lines the app adds. Nothing is invented here:
	// a note is a folder whose real ticket file carries `- **Ticket Type**: note`.
	// --------------------------------------------------------------------------------------------

	test('readNoteMeta reads the verbatim README.md and ticket.md the app wrote for a note', async () => {
		const note = URI.file('/tmp/reader-test/workspace/RDR-0002');
		const files = new InMemoryNoteFileService({
			// verbatim `.agents/README.md` of the note the app created (the Title the user typed, the
			// Description on one line with `<br>` tokens, the Ego MDs Paths block the app adds)
			[note.path + '/.agents/README.md']: [
				'# RDR-0002', '',
				'- **Workspace ID**: RDR-0000',
				'- **Ticket ID**: RDR-0002',
				'- **Ticket Path**: RDR-0001/RDR-0002',
				'- **Ticket Type**: note',
				'- **Title**: My own note title',
				'- **Description**: > Line 1: the quick brown<br>(Source: a.txt)<br><br>## My notes',
				'- **Ego MDs Paths**:',
				'  - [instruction.md](RDR-0001/RDR-0002/.agents/instruction.md)',
				'  - [README.md](RDR-0001/RDR-0002/.agents/README.md)',
				'  - [ticket.md](RDR-0001/RDR-0002/.agents/ticket.md)',
				'  - [worklog.md](RDR-0001/RDR-0002/.agents/worklog.md)', ''
			].join('\n'),
			// verbatim `.agents/ticket.md` of the same note (the app writes Overview + Profile Data there)
			[note.path + '/.agents/ticket.md']: [
				'# RDR-0002', '', '## Overview', '',
				'- **Workspace ID**: RDR-0000',
				'- **Ticket ID**: RDR-0002',
				'- **Ticket Path**: RDR-0001/RDR-0002',
				'- **Ticket Type**: note',
				'- **Type Definition**: A Note stores unstructured research, memos, and knowledge-base items.',
				'', '### Profile Data',
				'- **Created By**: User',
				'- **Owner Account**: autotest',
				'- **Created At**: 2026-12-26 04:52',
				'- **Ticket Code**: RDR',
				'- **Last Updated At**: 2026-12-26 04:52',
				'- **Last Updated By**: User',
				'', '### Self Defined Data (If any)',
				'- **Self Defined Data Structure**: None',
				'- **Self Defined Data Value**: None',
				'', '- **Current AI Agent**: None',
				'- **Status**: Todo',
				'- **Priority**: Medium',
				'- **Ego MDs Paths**:',
				'  - [instruction.md](RDR-0001/RDR-0002/.agents/instruction.md)',
				'  - [README.md](RDR-0001/RDR-0002/.agents/README.md)',
				'  - [ticket.md](RDR-0001/RDR-0002/.agents/ticket.md)',
				'  - [worklog.md](RDR-0001/RDR-0002/.agents/worklog.md)',
				'', '### Link',
				'- **Link To**: None',
				'- **Linked By**: None', ''
			].join('\n')
		});

		const meta = await readNoteMeta(note, files);
		assert.ok(meta, 'the verbatim note folder is read as a note');
		assert.strictEqual(meta!.id, 'RDR-0002');
		assert.strictEqual(meta!.title, 'My own note title', 'the title is the real - **Title**: field of the README');
		assert.strictEqual(meta!.excerpt, 'Line 1: the quick brown', 'the excerpt is the first quote line of the real Description');
		assert.strictEqual(meta!.source, 'a.txt', 'the source is read from the real (Source: a.txt) line');

		// the body of that note, read from the real Description field of the real README
		const body = await readNoteBodyText(meta!, files);
		assert.ok(body.startsWith('> Line 1: the quick brown'), 'the body starts with the quote the note holds');
		assert.ok(body.includes('## My notes'), 'the body keeps the My notes section the app wrote');
		assert.ok(!body.includes('# RDR-0002'), 'the heading of the ticket file is not part of the body');
	});

	// --- DEMOW-0159 (Notes cards): the card list sorts by the note's creation time, and a card shows the user's
	//     own words under `## My notes` only when there are some ---

	test('splitMyNotesSection splits the note body at its My notes heading (DEMOW-0159)', () => {
		const withOwn = splitMyNotesSection('> The quote from the doc\nA second line of the note\n## My notes\nMy own words here.');
		assert.strictEqual(withOwn.main, '> The quote from the doc\nA second line of the note', 'the part before the heading is the note text');
		assert.strictEqual(withOwn.myNotes, 'My own words here.', 'the part under the heading is the user\'s own words');

		const without = splitMyNotesSection('> The quote from the doc\nA second line of the note');
		assert.strictEqual(without.main, '> The quote from the doc\nA second line of the note', 'a body without the heading is the whole note text');
		assert.strictEqual(without.myNotes, undefined, 'no My notes title is shown when there are no own words');

		const emptySection = splitMyNotesSection('> The quote from the doc\n## My notes\n');
		assert.strictEqual(emptySection.myNotes, undefined, 'an empty My notes section shows no title either');
		assert.strictEqual(emptySection.main, '> The quote from the doc', 'its text stays the note text');

		const hashes = splitMyNotesSection('Text\n### My notes\nMine.');
		assert.strictEqual(hashes.myNotes, 'Mine.', 'any heading level up to h6 works');

		const empty = splitMyNotesSection('   ');
		assert.strictEqual(empty.main, '', 'an empty body gives an empty note text and no My notes');
		assert.strictEqual(empty.myNotes, undefined, 'an empty body has no My notes');
	});

	test('readNoteChildren gives every note its creation time from the real Created At field (DEMOW-0159)', async () => {
		const root = URI.file('/tmp/reader-test/workspace-cards');
		const old = URI.joinPath(root, 'ABC-0201');
		const newer = URI.joinPath(root, 'ABC-0202');
		const noDate = URI.joinPath(root, 'ABC-0203');
		const files = new InMemoryNoteFileService({
			[old.path + '/.agents/ticket.md']: ['# ABC-0201', '', '- **Ticket Type**: note', '- **Created At**: 2026-01-01 09:00', ''].join('\n'),
			[old.path + '/.agents/README.md']: '# ABC-0201\n\n- **Ticket Type**: note\n- **Title**: The long note\n- **Created At**: 2026-01-01 09:00\n- **Description**: The long note text (Source: book.pdf, page 5)\n',
			[newer.path + '/.agents/ticket.md']: ['# ABC-0202', '', '- **Ticket Type**: note', '- **Created At**: 2026-01-03 09:00', ''].join('\n'),
			[newer.path + '/.agents/README.md']: '# ABC-0202\n\n- **Ticket Type**: note\n- **Title**: A note with my own words\n- **Created At**: 2026-01-03 09:00\n- **Description**: The quote<br>## My notes<br>My own words.\n',
			[noDate.path + '/.agents/ticket.md']: ['# ABC-0203', '', '- **Ticket Type**: note', ''].join('\n'),
			[noDate.path + '/.agents/README.md']: '# ABC-0203\n\n- **Ticket Type**: note\n- **Title**: A note without a Created At\n',
		});

		const notes = await readNoteChildren(root, files);
		assert.strictEqual(notes.length, 3, 'all three note children are listed');
		assert.strictEqual(notes[0].createdAt, Date.parse('2026-01-01 09:00'), 'the creation time is the real Created At field');
		assert.strictEqual(notes[1].createdAt, Date.parse('2026-01-03 09:00'), 'a newer note has a later time');
		assert.ok(notes[0].createdAt! < notes[1].createdAt!, 'the card list can sort the notes by it, earliest first');
		assert.strictEqual(notes[2].createdAt, 0, 'a note without the Created At field falls back to the folder modification time (0 in the in-memory file service)');
		assert.strictEqual(notes[1].source, undefined, 'a note without a source mention has no source');
	});

	test('readNoteBodyText of a note with My notes gives the split card text (DEMOW-0159)', async () => {
		const note = URI.file('/tmp/reader-test/workspace-cards/ABC-0202');
		const files = new InMemoryNoteFileService({
			[note.path + '/.agents/README.md']: '# ABC-0202\n\n- **Ticket Type**: note\n- **Title**: A note with my own words\n- **Description**: The quote from b.md<br>## My notes<br>My own words.\n',
		});
		const entry: IReaderNoteEntry = { uri: note, id: 'ABC-0202', title: 'A note with my own words', excerpt: '' };
		const split = splitMyNotesSection(await readNoteBodyText(entry, files));
		assert.strictEqual(split.main, 'The quote from b.md', 'the card body holds the note text only');
		assert.strictEqual(split.myNotes, 'My own words.', 'the card shows the user\'s own words under it when expanded');
	});

	test('card 10: a note made of chat messages keeps every message whole, in the order given, with who said it', async () => {
		const question = '> a quote\n(Source: other.md, page 2)\n\nWhat is on page 3?', answer = '# An answer\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n## My notes\nnot mine';
		const text = chatNoteDescription([{ role: 'user', text: question }, { role: 'assistant', text: answer }], 'my (new) book.pdf', 5);
		const chat = readChatNote(text)!;
		assert.deepStrictEqual([chat.source, chat.page, chat.text], ['my (new) book.pdf', 5, `**You**\n\n${question}\n\n---\n\n**AI**\n\n${answer}`]);
		const folder = URI.file('/tmp/reader-test/chat-notes'), note = URI.joinPath(folder, 'ABC-0301');
		const files = new InMemoryNoteFileService({ [note.path + '/.agents/README.md']: `# ABC-0301\n\n- **Ticket Type**: note\n- **Title**: Chat\n- **Description**: ${text.replace(/\n/g, '<br>')}\n` });
		const [entry] = await readNoteChildren(folder, files);
		assert.deepStrictEqual([entry.fromChat, entry.source, entry.page], [true, 'my (new) book.pdf', 5], 'the pages and sources inside the messages are not the source of the note');
	});

	test('card 10: without an open file there is no source; an edit keeps the first line', () => {
		const chat = readChatNote(chatNoteDescription([{ role: 'assistant', text: 'See page 9. (Source: x.md)' }]))!;
		assert.deepStrictEqual([chat.source, chat.page], [undefined, undefined]);
		const made = readChatNote(chatNoteDescription([{ role: 'user', text: 'Hi' }], 'b.md'))!;
		assert.deepStrictEqual([made.source, made.page], ['b.md', undefined]);
		assert.deepStrictEqual(readChatNote(chatNoteWithText(made.head, 'Changed')), { head: made.head, source: 'b.md', page: undefined, text: 'Changed' });
		assert.strictEqual(readChatNote('> a quote\n(Source: b.md)'), undefined);
	});

	test('card 10: the title is the first line of the first message, without its marks', () => {
		assert.deepStrictEqual([chatNoteTitle([{ text: '\n## The **first** line\nmore' }]), chatNoteTitle([{ text: '> a quote' }]), chatNoteTitle([{ text: '' }])], ['The first line', 'a quote', 'Untitled note']);
	});
});
