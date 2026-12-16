/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NODE_BADGE_OFFSET_ABOVE, NODE_BADGE_TOP_ROW_MARGIN, nodeBadgeGoesBelow } from '../../common/workflowNodeBadgePlacement.js';

suite('UI-157 node badge placement', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a node far below the top row keeps its badge above', () => {
		assert.strictEqual(nodeBadgeGoesBelow(300, 1, 42), false);
	});

	test('a node at the very top puts its badge below (100%)', () => {
		// node at y = 20 on screen: badge would start at -14, top row ends at 42
		assert.strictEqual(nodeBadgeGoesBelow(20, 1, 42), true);
	});

	test('boundary: just enough room above stays above, one pixel less goes below', () => {
		const edge = 42 + NODE_BADGE_TOP_ROW_MARGIN + NODE_BADGE_OFFSET_ABOVE;
		assert.strictEqual(nodeBadgeGoesBelow(edge, 1, 42), false);
		assert.strictEqual(nodeBadgeGoesBelow(edge - 1, 1, 42), true);
	});

	test('the offset scales with zoom', () => {
		// at 50% the badge is only 17px above the node
		assert.strictEqual(nodeBadgeGoesBelow(70, 0.5, 42), false);
		assert.strictEqual(nodeBadgeGoesBelow(70, 1, 42), true);
		// at 150% it is 51px above
		assert.strictEqual(nodeBadgeGoesBelow(90, 1.5, 42), true);
		assert.strictEqual(nodeBadgeGoesBelow(100, 1.5, 42), false);
	});

	test('a lower top row (zoom capsule on the second row) needs more room', () => {
		assert.strictEqual(nodeBadgeGoesBelow(100, 1, 42), false);
		assert.strictEqual(nodeBadgeGoesBelow(100, 1, 82), true);
	});

	test('no top row or bad numbers: stays above', () => {
		assert.strictEqual(nodeBadgeGoesBelow(0, 1, undefined), false);
		assert.strictEqual(nodeBadgeGoesBelow(Number.NaN, 1, 42), false);
		assert.strictEqual(nodeBadgeGoesBelow(20, 0, 42), true);
	});
});
