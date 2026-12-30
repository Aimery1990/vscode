/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { closedPartNames, foldText, IFindPlace, keepFind, placesIn } from '../../common/ticketPageFind.js';

suite('Ticket page find (UI-262)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('upper and lower case are the same, and a place in the folded text is a place in the text', () => {
		const text = 'Reader:\u00a0修慢声音 İSTANBUL reader\nREADER';
		const folded = foldText(text);
		assert.strictEqual(folded.length, text.length);
		assert.deepStrictEqual(placesIn(folded, foldText('READER')).map(at => text.slice(at, at + 6)), ['Reader', 'reader', 'READER']);
		assert.deepStrictEqual(placesIn(folded, foldText('reader: 修')), [0]);
		assert.deepStrictEqual([placesIn('aaaa', 'aa'), placesIn('aaaa', 'a', 3), placesIn('aaaa', '')], [[0, 2], [0, 1, 2], []]);
	});

	test('the current find stays the same one after the page was drawn anew', () => {
		const a = {}, b = {}, c = {};
		const before: IFindPlace[] = [{ node: a, at: 0, card: 'one' }, { node: a, at: 9, card: 'one' }, { node: b, at: 4, card: 'two' }];
		// text above it was added: the same place has another number
		assert.strictEqual(keepFind(before, 2, [{ node: c, at: 0, card: 'zero' }, ...before]), 3);
		// all elements are new: the second of card "one" is still the second of card "one"
		const anew = [{ node: {}, at: 0, card: 'zero' }, { node: {}, at: 0, card: 'one' }, { node: {}, at: 9, card: 'one' }, { node: {}, at: 4, card: 'two' }];
		assert.deepStrictEqual([keepFind(before, 1, anew), keepFind(before, 2, anew)], [2, 3]);
		// its card is gone; nothing is found any more; nothing was current
		assert.deepStrictEqual([keepFind(before, 2, anew.slice(0, 2)), keepFind(before, 1, []), keepFind(before, -1, anew)], [1, -1, -1]);
	});

	test('the closed parts are named once, with how many there are', () => {
		assert.strictEqual(closedPartNames(['All steps (12)', 'Model use', 'All steps (3)', '']), 'All steps (2), Model use, Other');
	});
});
