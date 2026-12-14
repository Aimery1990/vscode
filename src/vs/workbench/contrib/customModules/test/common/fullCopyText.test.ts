/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { DISPLAY_MAX_CHARS, DISPLAY_SHORTENED_MARKER, FULL_COPY_HINT, copyableText, isStoredTruncated, pickFullText, shortenForDisplay } from '../../common/fullCopyText.js';

suite('fullCopyText (CI-153)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const long = 'a'.repeat(50000) + 'END_MARKER_CI153';

	test('the hint is plain English', () => {
		assert.strictEqual(FULL_COPY_HINT, 'Shown shortened. Copy gets the full text.');
	});

	test('shortenForDisplay keeps short text and cuts long text', () => {
		assert.deepStrictEqual(shortenForDisplay('hello'), { text: 'hello', shortened: false, fullLength: 5 });
		assert.deepStrictEqual(shortenForDisplay(''), { text: '', shortened: false, fullLength: 0 });
		const shown = shortenForDisplay(long);
		assert.strictEqual(shown.shortened, true);
		assert.strictEqual(shown.fullLength, long.length);
		assert.strictEqual(shown.text, long.slice(0, DISPLAY_MAX_CHARS) + DISPLAY_SHORTENED_MARKER);
		assert.ok(!shown.text.includes('END_MARKER_CI153'));
		assert.strictEqual(shortenForDisplay('abcdef', 3).text, 'abc' + DISPLAY_SHORTENED_MARKER);
		assert.strictEqual(shortenForDisplay(long, Number.POSITIVE_INFINITY).text, long);
	});

	test('shortenForDisplay does not split a surrogate pair', () => {
		const text = 'ab\u{1F600}cd';
		const shown = shortenForDisplay(text, 3);
		assert.strictEqual(shown.text, 'ab' + DISPLAY_SHORTENED_MARKER);
	});

	test('copyableText: strings as they are, objects as pretty JSON', () => {
		assert.strictEqual(copyableText(long), long);
		assert.strictEqual(copyableText(undefined), '');
		assert.strictEqual(copyableText(null), '');
		assert.strictEqual(copyableText(42), '42');
		assert.strictEqual(copyableText(false), 'false');
		assert.strictEqual(copyableText({ a: [1] }), '{\n  "a": [\n    1\n  ]\n}');
	});

	test('isStoredTruncated recognises the old cut notes', () => {
		assert.ok(isStoredTruncated('abc ... [truncated]'));
		assert.ok(isStoredTruncated('abc\n... [truncated]'));
		assert.ok(isStoredTruncated('abc... [truncated]'));
		assert.ok(isStoredTruncated('abc\n… [truncated: 8000 bytes in total, first 3072 kept]'));
		assert.ok(isStoredTruncated('abc\n... (truncated)'));
		assert.ok(!isStoredTruncated('a normal answer about [truncated] things.'));
		assert.ok(!isStoredTruncated(undefined));
		assert.ok(!isStoredTruncated(''));
	});

	test('pickFullText prefers a complete value', () => {
		const cut = long.slice(0, 3000) + ' ... [truncated]';
		assert.strictEqual(pickFullText(cut, long), long);
		assert.strictEqual(pickFullText(long, cut), long);
		assert.strictEqual(pickFullText(undefined, '', cut), cut);
		assert.strictEqual(pickFullText(undefined, { x: 1 }), '{\n  "x": 1\n}');
		assert.strictEqual(pickFullText(), '');
	});
});
