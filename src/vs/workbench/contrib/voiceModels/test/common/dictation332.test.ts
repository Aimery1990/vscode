/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { dictationSavedElsewhere, noteDictationSavedElsewhere, onDictationSavedElsewhere } from '../../common/dictationElsewhere.js';
import { dictationAnswer, IDictationUnit, isAtUnitEnd, mergeDictation, unitOnPlay } from '../../common/dictation.js';
import { currentLineIndex } from '../../common/subtitles.js';

suite('Dictation rules shared with the phone (CI-332)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const units: IDictationUnit[] = [[0, 2], [3, 5], [6, 8]].map(([start, end]) => ({ key: `seg@${start}.00`, start, end, reference: 'a b' }));
	const at = (n: number, text = 'a') => ({ text, correct: 1, total: 2, score: 0.5, at: n });

	test('Play after a stop goes to the next unit, elsewhere to the unit at that time, inside it stays', () => {
		assert.deepStrictEqual([unitOnPlay(units, 0, 1.97, true), unitOnPlay(units, 0, 1.97, false), unitOnPlay(units, 0, 1, true), unitOnPlay(units, 0, 4, true), unitOnPlay(units, 2, 7.97, true), unitOnPlay(units, 2, 1, true)],
			[{ index: 1, seek: 3 }, { index: 0 }, undefined, { index: 1 }, { index: 2 }, { index: 0 }]);
		assert.deepStrictEqual([isAtUnitEnd(units[0], 1.96), isAtUnitEnd(units[0], 1.975)], [false, true]);
	});

	test('the current line stays during a short pause only', () => {
		assert.deepStrictEqual([1, 2.5, 2.9, 3, 99].map(t => currentLineIndex(units.map(u => ({ start: u.start, end: u.end, text: 'x' })), t)), [0, 0, -1, 1, -1]);
	});

	test('of two answers for a unit the newer one counts', () => {
		assert.deepStrictEqual(mergeDictation({ a: at(5, 'pc'), b: at(5, 'pc') }, { a: at(6, 'phone'), b: at(4, 'phone'), c: at(1, 'phone') }), { a: at(6, 'phone'), b: at(5, 'pc'), c: at(1, 'phone') });
		assert.deepStrictEqual(dictationAnswer('The cat sat', 'the cat', 9), { text: 'the cat', correct: 2, total: 3, score: 0.667, at: 9 });
	});

	test('an open card hears of answers saved elsewhere, and one opened later finds them', () => {
		const folder = URI.file('/w/T-332');
		const heard: string[] = [];
		const d = onDictationSavedElsewhere(folder, 'My Lesson', a => heard.push(...Object.keys(a)));
		noteDictationSavedElsewhere(folder, 'my_lesson', { x: at(1) }, '');
		d.dispose();
		noteDictationSavedElsewhere(folder, 'My Lesson', { y: at(2) }, '');
		assert.deepStrictEqual([heard, Object.keys(dictationSavedElsewhere(folder, 'My Lesson')), dictationSavedElsewhere(folder, 'Other')], [['x'], ['x', 'y'], {}]);
	});
});
