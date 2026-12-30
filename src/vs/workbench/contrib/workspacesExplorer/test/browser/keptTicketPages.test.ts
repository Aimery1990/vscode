/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { pagesToGiveUp } from '../../browser/keptTicketPages.js';

suite('Kept ticket pages (UI-264)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const hidden = [3, 1, 4, 2].map(shownAt => ({ shownAt }));
	const given = (max: number, busy: number[] = []) => pagesToGiveUp(hidden, p => busy.includes(p.shownAt), max).map(p => p.shownAt);

	test('the pages left longest ago go, only above the limit', () => {
		assert.deepStrictEqual([given(4), given(2), given(0)], [[], [2, 1], [4, 3, 2, 1]]);
	});

	test('a busy page is never given up', () => {
		assert.deepStrictEqual([given(2, [1]), given(0, [1, 4])], [[2], [3, 2]]);
	});
});
