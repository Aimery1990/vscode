/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
// the material of a Reader card is plain choice about text (browser/readerMaterial.ts): it knows no DOM and reads no
// file, so a stand-in card and a stand-in PDF are enough to check what the chat is given
import { MATERIAL_NO_TEXT, MATERIAL_PROTECTED_SENTENCE, MATERIAL_READ_PAGES_MAX, makeReaderMaterialProvider, materialContextOf, materialFileOf, materialLabelOf, materialToolText, materialWindowOf, readPagesOf, splitIntoParts } from '../../browser/readerMaterial.js';
// the check the Reader card uses for a protected location is the one the program already has (its pure part), with the
// workspace folder and the workspace code of the card (DEMOW-0159 card 6, A)
import { EMPTY_PROTECTION_STATE, grantUntil, projectOfPath, protectedGrantFor, withGrant } from '../../../aiAgent/common/agentProtection.js';

// Minimal tdd shell (the same one the notes suite uses): under a bare `node --test` only `describe` / `test` exist, so
// the missing `suite` / hooks are filled in from there. A runner that already provides them keeps its own.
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
	// no `node:test` here (a browser test page): the runner's own globals are used
}

suite('UI-178 Reader material: what the chat of a Reader card is given (DEMOW-0159)', () => {
	if (typeof ensureNoDisposablesAreLeakedInTestSuite === 'function') {
		ensureNoDisposablesAreLeakedInTestSuite();
	}

	test('a 40-page book on page 5 gives the pages 4, 5 and 6 (never page 30 in one piece)', () => {
		const window = materialWindowOf(40, 'pdf', { fileName: 'book.pdf', page: 5 });
		assert.deepStrictEqual(window.map(i => i + 1), [4, 5, 6], 'the page in view with the one before and after');
		assert.ok(!window.map(i => i + 1).includes(30), 'the rest of the book is not in the window');
	});

	test('a page before the first and after the last page stays inside the file', () => {
		assert.deepStrictEqual(materialWindowOf(3, 'pdf', { page: 1 }).map(i => i + 1), [1, 2]);
		assert.deepStrictEqual(materialWindowOf(3, 'pdf', { page: 3 }).map(i => i + 1), [2, 3]);
	});

	test('a PDF of five pages on page 5 names the file, the page and the pages around it', () => {
		const file = { units: ['one', 'two', 'three', 'four', 'five'], noText: false };
		const context = materialContextOf(file, 'book.pdf', 'pdf', { fileName: 'book.pdf', page: 5 });
		assert.strictEqual(context.label, 'book.pdf, page 5', 'the chip names the file and the page');
		assert.ok(context.promptText.includes('book.pdf'));
		// a five-page file: page 5 sits in the second half, so the pages 4 and 5 are the ones around it (page 6 does not exist)
		assert.ok(context.promptText.includes('--- page 4 ---') && context.promptText.includes('--- page 5 ---'));
		assert.ok(!context.promptText.includes('--- page 6 ---'), 'no page past the end of the file');
		assert.strictEqual(context.notice, undefined, 'a PDF with words has nothing to say');
	});

	test('a file of two pages on page 2 gives the two pages, with no page before the first', () => {
		const context = materialContextOf({ units: ['one', 'two'], noText: false }, 'a.pdf', 'pdf', { page: 2 });
		assert.ok(context.promptText.includes('--- page 1 ---') && context.promptText.includes('--- page 2 ---'));
		assert.ok(!context.promptText.includes('--- page 3 ---'), 'no page past the end of the file');
	});

	test('a page without any words is still named as a page without text', () => {
		const context = materialContextOf({ units: ['', 'two', 'three'], noText: false }, 'book.pdf', 'pdf', { page: 1 });
		assert.ok(context.promptText.includes('(no text on this page)'));
	});

	test('a PDF of pictures only says the one plain sentence', () => {
		const context = materialContextOf({ units: ['', '', ''], noText: true }, 'scan.pdf', 'pdf', { page: 2 });
		assert.ok(context.promptText.includes(MATERIAL_NO_TEXT));
		assert.strictEqual(context.notice, MATERIAL_NO_TEXT, 'the user is told the same in one sentence');
		assert.strictEqual(materialLabelOf('scan.pdf', 'pdf', { page: 2 }), 'scan.pdf, page 2');
	});

	test('a short text file goes whole, a long one gives the parts around the place being read', async () => {
		const short = await materialFileOf('b.md', new TextEncoder().encode('# b\n\nA short file.\n'), 'markdown');
		assert.strictEqual(short.units.length, 1);
		assert.ok(materialContextOf(short, 'b.md', 'markdown', { fileName: 'b.md' }).promptText.includes('the whole file, it is short'));

		const parts = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of a long markdown file about the material of this card.`).join('\n\n');
		const long = splitIntoParts(parts);
		assert.ok(long.length > 1 && long.every(p => /^Paragraph \d/.test(p) && p.endsWith('.')), 'a long file is split into whole parts, each one starts and ends on its own paragraph');
		assert.strictEqual(long.join(' ').replace(/\s+/g, ' '), parts.replace(/\s+/g, ' ').trim(), 'no word of the file is lost and none is said twice');
		assert.ok(materialContextOf({ units: long, noText: false }, 'b.md', 'markdown', { fraction: 0.5 }).promptText.includes('--- part 2 of ' + long.length + ' ---'), 'the part in the middle of the file is the one being read');
		assert.strictEqual(materialLabelOf('b.md', 'markdown', { fileName: 'b.md', fraction: 0.5 }), 'b.md', 'a file without pages is named by its file only');
	});

	test('a file with paragraphs of different lengths puts the middle of the window near the middle of the text (DEMOW-0164)', () => {
		// no full stop inside a paragraph: the parts end at the blank lines between the paragraphs, so the parts have
		// very different lengths and a part counted by number is not the part at half of the text
		const S = 'the file explains one idea of the material and then adds a second idea that follows from the first one, with a small example that shows the point';
		const units = splitIntoParts([6, 13, 5, 11, 4, 9, 15, 7, 12, 3, 8, 10].map(n => S.repeat(n) + '.').join('\n\n'));
		assert.ok(units.length > 3 && new Set(units.map(u => u.length)).size > 2, 'the uneven paragraphs make several unequal parts');
		const window = materialWindowOf(units.length, 'markdown', { fileName: 'a.md', fraction: 0.5 }, units);
		const middle = window[1] ?? window[window.length - 1]; // the part in view is the second of the three
		const joined = units.join('\n\n');
		const startShare = units.slice(0, middle).join('\n\n').length / joined.length;
		assert.ok(Math.abs(startShare - 0.5) <= 0.05, `the middle part starts at ${Math.round(startShare * 100)}% of the text, near the asked 50%`);
		// the old count-based choice (Math.round(fraction * (total - 1))) starts further from the middle of the text
		const oldStart = units.slice(0, Math.round(0.5 * (units.length - 1))).join('\n\n').length / joined.length;
		assert.ok(Math.abs(oldStart - 0.5) > Math.abs(startShare - 0.5), `the count-based middle starts at ${Math.round(oldStart * 100)}%, further from 50% than the window by text position`);
	});

	test('a PDF with a page that cannot be read holds no text for the AI', async () => {
		const file = await materialFileOf('x.pdf', new Uint8Array([1]), 'pdf', async () => ({ numPages: 2, getPage: async () => { throw new Error('no page here'); } }));
		assert.strictEqual(file.noText, true);
	});

	test('a search names the pages that hold the term, a miss says so and does not invent a page', () => {
		const file = { units: ['a calm page', 'Insurance covers the cargo', 'another page'], noText: false };
		const found = materialToolText(file, 'book.pdf', 'pdf', { action: 'search', term: 'insurance' });
		assert.ok(found.includes('page 2'), 'the page that holds it is named');
		assert.ok(/action "read"/.test(found), 'the tool says to read that page before answering');

		const miss = materialToolText(file, 'book.pdf', 'pdf', { action: 'search', term: 'submarine' });
		assert.ok(miss.includes('does not contain "submarine"'));
		assert.ok(miss.includes('do not invent a page'));
	});

	test('a read returns the text of the pages it was asked for and nothing else', () => {
		const file = { units: ['page one text', 'Insurance covers the voyage and the cargo.', 'page three text'], noText: false };
		const text = materialToolText(file, 'book.pdf', 'pdf', { action: 'read', pages: [2] });
		assert.ok(text.includes('--- page 2 ---'));
		assert.ok(text.includes('Insurance covers the voyage and the cargo.'));
		assert.ok(!text.includes('page one text'), 'only the pages asked for');
	});

	test('a read without a page, and a search without a term, say what is missing', () => {
		const file = { units: ['one', 'two'], noText: false };
		assert.ok(materialToolText(file, 'b.md', 'markdown', { action: 'read' }).includes('No page was given'));
		assert.ok(materialToolText(file, 'b.md', 'markdown', { action: 'search' }).includes('No term was given'));
	});

	test('the pages of a read stay in the file and at most four of them', () => {
		assert.deepStrictEqual(readPagesOf([1, 2, 3, 4, 5, 99, 'x'], 6), [0, 1, 2, 3]);
		assert.strictEqual(MATERIAL_READ_PAGES_MAX, 4);
	});

	test('a card with no file open sends no material; a card with a file sends its material and its tool', async () => {
		const bytes = new TextEncoder().encode('# b\n\nMARK-B-TEXT of the short file.\n');
		const make = (fileName: string | undefined) => makeReaderMaterialProvider({
			position: () => (fileName ? { fileName, fraction: 0 } : {}),
			read: async () => bytes,
			kindOf: name => name.endsWith('pdf') ? 'pdf' : name.endsWith('md') ? 'markdown' : 'text'
		});
		assert.strictEqual(await make(undefined).send(), undefined, 'no file open: no material');

		const send = await make('b.md').send();
		assert.ok(send, 'a file open: the chat gets the material');
		assert.strictEqual(send!.label, 'b.md');
		assert.ok(send!.promptText.includes('MARK-B-TEXT'));
		assert.ok((await send!.run({ action: 'search', term: 'MARK-B' })).includes('part 1 of 1'));
		assert.strictEqual(await make('notes.xyz').send().then(s => s?.label), 'notes.xyz', 'a file of another kind is still the material');
	});

	test('the label of a file with no name is empty (no chip is drawn then)', () => {
		assert.strictEqual(materialLabelOf('', 'pdf', { page: 3 }), '');
	});

	test('a long file without pages sends the parts the screen shows, with the part before and after (DEMOW-0159 card 6, C)', () => {
		// the file of the request: 200 paragraphs, the first 100 a few words, the last 100 several lines
		const text = [
			...Array.from({ length: 100 }, (_, i) => `Short line ${i + 1}.`),
			...Array.from({ length: 100 }, (_, i) => `Paragraph ${i + 1} of the long half of this file: it holds several lines of words that explain one idea after another and give a small example of it.`)
		].join('\n\n');
		const units = splitIntoParts(text);
		assert.ok(units.length > 1, 'the file is split into parts');
		// what the screen shows: the parts whose rendered lines (one line plus the lines their words wrap into) fall in
		// the band of the screen (a part of unequal length is not the middle of the file by its number alone)
		const lines = units.map(u => 1 + u.length / 80);
		const total = lines.reduce((n, l) => n + l, 0);
		const viewTop = 0.55;
		const viewBottom = 0.65;
		const expected: number[] = [];
		let offset = 0;
		for (let i = 0; i < units.length; i++) {
			if (offset + lines[i] > viewTop * total && offset < viewBottom * total) {
				expected.push(i + 1);
			}
			offset += lines[i];
		}
		assert.ok(expected.length >= 1, 'the band of the screen holds parts of the file');
		const context = materialContextOf({ units, noText: false }, 'long.md', 'markdown', { fileName: 'long.md', viewTop, viewBottom });
		const shown = [...context.promptText.matchAll(/--- part (\d+) of \d+ ---/g)].map(m => Number(m[1]));
		for (const n of expected) {
			assert.ok(shown.includes(n), `the part ${n} is on the screen and goes to the model`);
		}
		assert.ok(shown.includes(expected[0] - 1) && shown.includes(expected[expected.length - 1] + 1), 'the part before and the part after the ones on the screen go too');
		assert.ok(shown.length <= expected.length + 2, 'the rest of the file is not sent');
	});

	test('a file in a protected location sends its one sentence and no text of the file (DEMOW-0159 card 6, A)', async () => {
		const bytes = new TextEncoder().encode('# b\n\nMARK-B-PROTECTED text of the file.\n');
		const send = await makeReaderMaterialProvider({
			position: () => ({ fileName: 'b.md', fraction: 0 }),
			read: async () => bytes,
			kindOf: () => 'markdown',
			isProtected: async () => true
		}).send();
		assert.ok(send, 'the file is still named as the material of this question');
		assert.strictEqual(send!.label, 'b.md');
		assert.ok(send!.promptText.includes(MATERIAL_PROTECTED_SENTENCE));
		assert.ok(!send!.promptText.includes('MARK-B-PROTECTED'), 'no text of the file goes to the model');
		assert.strictEqual(send!.notice, MATERIAL_PROTECTED_SENTENCE, 'the user is told the same in one sentence');
		assert.strictEqual(await send!.run({ action: 'search', term: 'MARK-B' }), MATERIAL_PROTECTED_SENTENCE, 'the reader_material tool reads nothing of it either');
	});

	test('a file whose protected check fails is treated as protected: no text of it goes to the model (DEMOW-0159 card 7)', async () => {
		// the check that a file is in a protected location can throw (no such service, a path that cannot be looked at).
		// Then the file counts as protected: the question carries the one plain sentence and none of its text.
		const bytes = new TextEncoder().encode('# b\n\nMARK-B-THROWS text of the file.\n');
		const send = await makeReaderMaterialProvider({
			position: () => ({ fileName: 'b.md', fraction: 0 }),
			read: async () => bytes,
			kindOf: () => 'markdown',
			isProtected: async () => { throw new Error('the check broke'); }
		}).send();
		assert.ok(send, 'the file is still named as the material of this question');
		assert.strictEqual(send!.label, 'b.md');
		assert.ok(send!.promptText.includes(MATERIAL_PROTECTED_SENTENCE));
		assert.ok(!send!.promptText.includes('MARK-B-THROWS'), 'no text of the file goes to the model when the check fails');
		assert.strictEqual(send!.notice, MATERIAL_PROTECTED_SENTENCE);
		assert.strictEqual(await send!.run({ action: 'search', term: 'MARK-B' }), MATERIAL_PROTECTED_SENTENCE, 'the reader_material tool reads nothing of it either');
	});

	test('a file the check cannot run on still keeps its name and kind in the label (DEMOW-0159 card 7)', async () => {
		const bytes = new TextEncoder().encode('# b\n\nMARK-B-THROWS-2 text of the file.\n');
		const send = await makeReaderMaterialProvider({
			position: () => ({ fileName: 'b.md' }),
			read: async () => bytes,
			kindOf: () => 'markdown',
			isProtected: () => Promise.reject(new Error('no such service'))
		}).send();
		assert.ok(send && send.label === 'b.md' && send.promptText.includes('Material: b.md'));
	});

	test('a file the user allowed keeps its text and its tool (DEMOW-0159 card 6, A)', async () => {
		const bytes = new TextEncoder().encode('# b\n\nMARK-B-ALLOWED text of the file.\n');
		const send = await makeReaderMaterialProvider({
			position: () => ({ fileName: 'b.md', fraction: 0 }),
			read: async () => bytes,
			kindOf: () => 'markdown',
			isProtected: async () => false
		}).send();
		assert.ok(send && send.promptText.includes('MARK-B-ALLOWED'), 'an allowed file goes with its text as before');
		assert.ok((await send!.run({ action: 'search', term: 'MARK-B' })).includes('part 1 of 1'));
	});

	test('the protected check of a Reader card carries its workspace, so a grant the user made is found (DEMOW-0159 card 6, A)', () => {
		// the card asks the check the program already has with the workspace folder and the workspace code (the way the
		// program's own runs ask it), so a grant of "a workspace" and a grant of "a project folder" both cover the file
		const flavor = { windows: false, caseInsensitive: true, home: '/tmp' } as const;
		const file = '/ws/Reader Card/RFW-0001/attachments/book.pdf';
		const project = projectOfPath(file, ['/ws/Reader Card'], flavor);
		assert.strictEqual(project, '/ws/Reader Card', 'the workspace folder is the project of the file');
		const now = Date.now();
		const state = withGrant(withGrant(EMPTY_PROTECTION_STATE, { id: 'a', type: 'protected', entry: 'e1', project: '', length: '15m', until: grantUntil('15m', now), at: now, level: 'read', workspace: 'RFW' }, flavor), { id: 'b', type: 'protected', entry: 'e2', project: '/ws/Reader Card', length: '15m', until: grantUntil('15m', now), at: now, level: 'read' }, flavor);
		assert.ok(protectedGrantFor(state, 'e1', project, now, flavor, 'read', 'RFW'), 'a grant of a workspace is found with the workspace code');
		assert.ok(protectedGrantFor(state, 'e2', project, now, flavor, 'read'), 'a grant of a project folder is found with the workspace folder');
		assert.strictEqual(protectedGrantFor(EMPTY_PROTECTION_STATE, 'e1', project, now, flavor, 'read', 'RFW'), undefined, 'without a grant the file is still protected');
	});
});