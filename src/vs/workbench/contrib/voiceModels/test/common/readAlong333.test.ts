/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isReadingOver, loudness, readingKey } from '../../common/readAlong.js';

suite('Read along (CI-333)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const level = (db: number, seconds: number) => new Array<number>(Math.round(seconds * 10)).fill(db);
	/** After how many seconds the recording of `levels` ends by itself. */
	const endsAt = (levels: number[], sentence = 2) => { for (let n = 1; n <= levels.length; n++) { if (isReadingOver(levels.slice(0, n), sentence)) { return n / 10; } } return undefined; };

	test('a recording ends 1.5 s after the last word, not in a short pause', () => {
		assert.strictEqual(endsAt([...level(-60, 1), ...level(-25, 1), ...level(-60, 0.8), ...level(-25, 1), ...level(-60, 5)]), 5.3);
	});

	test('also with the noise of a bus; digital silence before the microphone starts does not count', () => {
		assert.strictEqual(endsAt([...level(-100, 0.5), ...level(-38, 1), ...level(-20, 2), ...level(-38, 5)]), 5);
	});

	test('nothing said: it ends after 8 s; noise without an end: after the longest time', () => {
		assert.strictEqual(endsAt(level(-60, 20)), 8);
		assert.strictEqual(endsAt(level(-100, 20)), 11); // not measured: the longest time
		assert.strictEqual(endsAt([...level(-60, 1), ...level(-20, 30)], 4), 17);
	});

	test('loudness and key', () => {
		assert.deepStrictEqual([Math.round(loudness(new Float32Array(100))), Math.round(loudness(new Float32Array(100).fill(0.1))), readingKey('seg@1.20')], [-100, -20, 'read:seg@1.20']);
	});
});
