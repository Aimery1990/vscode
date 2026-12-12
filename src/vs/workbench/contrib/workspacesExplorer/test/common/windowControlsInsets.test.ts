/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { computeWindowControlsInsets, MAC_TRAFFIC_LIGHTS_WIDTH, NO_WINDOW_CONTROLS_INSETS } from '../../common/windowControlsInsets.js';

suite('CI-139 room for the window buttons over the fullscreen player', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('macOS controls overlay: traffic lights on the left', () => {
		assert.deepStrictEqual(computeWindowControlsInsets({ x: 78, y: 0, width: 1522, height: 35 }, 1600, true, 35), { left: 78, right: 0, height: 35 });
	});

	test('Windows / Linux controls overlay: buttons on the right, no gap on the left', () => {
		assert.deepStrictEqual(computeWindowControlsInsets({ x: 0, y: 0, width: 1462, height: 29 }, 1600, false, 35), { left: 0, right: 138, height: 29 });
	});

	test('overlay covering the whole width (native fullscreen, controls hidden): no room needed', () => {
		assert.deepStrictEqual(computeWindowControlsInsets({ x: 0, y: 0, width: 1600, height: 35 }, 1600, false, 35), NO_WINDOW_CONTROLS_INSETS);
	});

	test('no overlay: macOS custom title bar falls back to the title bar width, others need nothing', () => {
		assert.deepStrictEqual(computeWindowControlsInsets(undefined, 1600, true, 35), { left: MAC_TRAFFIC_LIGHTS_WIDTH, right: 0, height: 35 });
		assert.deepStrictEqual(computeWindowControlsInsets(undefined, 1600, false, 35), NO_WINDOW_CONTROLS_INSETS);
		assert.deepStrictEqual(computeWindowControlsInsets({ x: 0, y: 0, width: 0, height: 0 }, 1600, true, 35), { left: MAC_TRAFFIC_LIGHTS_WIDTH, right: 0, height: 35 });
	});

	test('a nonsense reading is ignored', () => {
		assert.deepStrictEqual(computeWindowControlsInsets({ x: 1200, y: 0, width: 100, height: 35 }, 1600, false, 35), NO_WINDOW_CONTROLS_INSETS);
	});
});
