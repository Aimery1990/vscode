/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { groupPdfTextLines, IPdfTextBox, PdfDrawnWidths, pdfFlowingText, pdfLineAt, splitPdfTextItem } from '../../common/readerPdfText.js';

suite('Reader: the text of a PDF page', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const half = (_font: string | undefined, text: string) => ({ width: text.length * 500 });
	const shape = (items: ReturnType<typeof splitPdfTextItem>) => items.map(i => [i.str, Math.round(i.transform![4] * 100) / 100, Math.round(i.transform![5] * 100) / 100, Math.round(i.width! * 100) / 100, i.hasEOL]);

	test('a justified line: the blanks take what the words leave over', () => {
		// 10 pt, every letter 5 wide: the words take 15 + 10 + 20, the two blanks share the other 20
		const item = { str: 'the of fox.', width: 65, height: 10, transform: [10, 0, 0, 10, 100, 700], hasEOL: true };
		assert.deepStrictEqual(shape(splitPdfTextItem(item, half)), [
			['the', 100, 700, 15, false], [' ', 115, 700, 10, false], ['of', 125, 700, 10, false], [' ', 135, 700, 10, false], ['fox.', 145, 700, 20, true]
		]);
	});

	test('a line that runs upwards, and runs that stay whole', () => {
		const up = { str: 'a b', width: 15, height: 10, transform: [0, 10, -10, 0, 50, 60], hasEOL: false };
		assert.deepStrictEqual(shape(splitPdfTextItem(up, half)), [['a', 50, 60, 5, false], [' ', 50, 65, 5, false], ['b', 50, 70, 5, false]]);
		const drawn = (_font: string | undefined, text: string) => ({ width: text.length * 500, blankBefore: text === 'b' ? 300 : undefined });
		const known = { str: 'a b c', width: 30, height: 10, transform: [10, 0, 0, 10, 0, 0], hasEOL: false };
		assert.deepStrictEqual(shape(splitPdfTextItem(known, drawn)).map(p => p[3]), [5, 3, 5, 12, 5]); // one blank is known, the other takes the rest
		for (const item of [{ ...up, str: 'word' }, { ...up, dir: 'rtl' }, { ...up, width: 0 }, { ...up, transform: undefined }]) {
			assert.deepStrictEqual(splitPdfTextItem(item, half), [item]);
		}
	});

	test('a run tighter than its font says: everything shrinks alike', () => {
		const item = { str: 'aaaa bbbb', width: 36, height: 10, transform: [10, 0, 0, 10, 0, 0], hasEOL: false };
		assert.deepStrictEqual(shape(splitPdfTextItem(item, half)).map(p => p[3]), [16, 4, 16]);
	});

	test('the widths the words were drawn with: letter spacing, kerning, a ligature', () => {
		const sign = (unicode: string, width: number) => ({ unicode, width });
		const widths = new PdfDrawnWidths({
			fnArray: [37, 44, 10, 33, 44, 11, 44],
			argsArray: [
				['f1', 10],
				// allow-any-unicode-next-line
				[[sign('o', 500), sign('ﬃ', 800), 40, sign('ce', 900), -250, sign('a', 500), sign(' ', 250), sign('b', 500)]],
				null,
				[2],
				[[sign('t', 300), sign('o', 500), -100, sign('t', 300)]],
				null,
				[[sign('t', 300), sign('o', 500)]],
			]
		});
		const ask = (word: string) => { const drawn = widths.next(word); return drawn && [drawn.width, drawn.blankBefore]; };
		assert.deepStrictEqual(['office', 'a', 'missing', 'b', 'to', 't', 'to'].map(ask), [[2160, undefined], [500, 250], undefined, [500, 250], [1000, undefined], [300, 300], [800, undefined]]);
	});

	const box = (left: number, top: number, right: number, bottom: number): IPdfTextBox => ({ left, top, right, bottom });
	// two columns; in the left one a paragraph ends with a short line
	const page = groupPdfTextLines([
		box(10, 10, 60, 20), box(63, 10, 100, 20), // one line of two pieces
		box(10, 24, 100, 34),
		box(10, 38, 40, 48), // the short line
		box(10, 52, 100, 62),
		box(150, 10, 240, 20), box(150, 21, 240, 37)
	]);
	const at = (x: number, y: number) => pdfLineAt(page, x, y)?.from;

	test('pieces side by side are one line, two columns are not', () => {
		assert.deepStrictEqual(page.map(l => [l.from, l.to]), [[0, 1], [2, 2], [3, 3], [4, 4], [5, 5], [6, 6]]);
	});

	test('a point that is on no text means the closest line', () => {
		assert.deepStrictEqual([at(50, 12), at(50, 21), at(50, 23.5)], [0, 0, 2]); // on a line, and between two lines
		assert.strictEqual(at(80, 43), 3); // beside the short line
		assert.strictEqual(at(5, 30), 2); // in the left margin
		assert.strictEqual(at(260, 30), 6); // in the right margin
		assert.deepStrictEqual([at(50, 1), at(50, 200)], [0, 4]); // over and under the text
		assert.strictEqual(pdfLineAt([], 1, 1), undefined);
	});

	test('a passage over several lines becomes one flowing text', () => {
		assert.strictEqual(pdfFlowingText(' one two\nthree \n\n four '), 'one two three four');
		// allow-any-unicode-next-line
		assert.strictEqual(pdfFlowingText('中文第一\n行文字\nend'), '中文第一行文字 end');
	});
});
