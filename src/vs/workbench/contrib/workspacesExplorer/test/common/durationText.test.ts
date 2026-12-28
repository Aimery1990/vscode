/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { durationText } from '../../common/durationText.js';

suite('UI-247: durations for people', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('never milliseconds', () => {
		assert.deepStrictEqual([undefined, -1, NaN, 0, 49, 420, 9949, 9950, 59400, 59600, 120000, 2756646, 3600000, 3725000].map(durationText),
			['', '', '', '0 s', '0 s', '0.4 s', '9.9 s', '10 s', '59 s', '1 min', '2 min', '45 min 57 s', '1 h', '1 h 2 min']);
	});
});
