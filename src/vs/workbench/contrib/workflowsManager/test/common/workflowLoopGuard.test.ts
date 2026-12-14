/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { LOOP_STALL_LIMIT, LoopStallTracker, loopConditionFingerprint, loopConditionVariables, loopStalledMessage } from '../../common/workflowLoopGuard.js';

suite('CI-157 loop stall guard', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the variables a loop\'s conditions read', () => {
		assert.deepStrictEqual(loopConditionVariables(['counter < 3', 'counter >= 3']), ['counter']);
		assert.deepStrictEqual(loopConditionVariables(['@attempt < max_tries and status != "done"']), ['attempt', 'max_tries', 'status']);
		assert.deepStrictEqual(loopConditionVariables(['item.status == \'open\'', 'rows[0] is None']), ['item', 'rows']);
		assert.deepStrictEqual(loopConditionVariables(['not finished', undefined, '']), ['finished']);
	});

	test('no guard for conditions that call a function or read no variable', () => {
		assert.strictEqual(loopConditionVariables(['CHECK_STATUS() == "done"', 'x < 3']), undefined);
		assert.strictEqual(loopConditionVariables(['len(items) > 0']), undefined);
		assert.strictEqual(loopConditionVariables(['yes', 'no', 'always']), undefined);
		assert.strictEqual(loopConditionVariables(['"literal (x)" == "y"']), undefined);
	});

	test('fingerprints change with any condition variable, also inside lists / objects', () => {
		const a = loopConditionFingerprint(['c', 'items'], { c: 1, items: [1] });
		assert.strictEqual(a, loopConditionFingerprint(['c', 'items'], { c: 1, items: [1], other: 9 }));
		assert.notStrictEqual(a, loopConditionFingerprint(['c', 'items'], { c: 2, items: [1] }));
		assert.notStrictEqual(a, loopConditionFingerprint(['c', 'items'], { c: 1, items: [1, 2] }));
		const cyc: Record<string, unknown> = {};
		cyc.self = cyc;
		assert.ok(loopConditionFingerprint(['cyc'], { cyc }).startsWith('cyc='));
	});

	test('the tracker stops a loop only after LOOP_STALL_LIMIT finishes in a row without a change', () => {
		const t = new LoopStallTracker(4);
		assert.strictEqual(t.record('dec', 'c=1'), 1);
		assert.strictEqual(t.record('dec', 'c=1'), 2);
		assert.strictEqual(t.record('dec', 'c=2'), 1, 'a change starts the count over');
		assert.strictEqual(t.record('other', 'c=2'), 1, 'each loop node counts on its own');
		for (let i = 0; i < 3; i++) {
			t.record('dec', 'c=2');
		}
		assert.strictEqual(t.isStalled('dec'), true);
		assert.strictEqual(t.isStalled('other'), false);
		assert.strictEqual(new LoopStallTracker().limit, LOOP_STALL_LIMIT);
	});

	test('the stop message is plain and names the variables', () => {
		assert.strictEqual(loopStalledMessage('Again?', ['counter'], 200),
			'The loop at \'Again?\' ran 200 times without its condition variable (counter) changing, so it would never end. The run was stopped. Make a card or a node variable operation change counter inside the loop.');
		assert.match(loopStalledMessage('L', ['a', 'b'], 5), /without any of its condition variables \(a, b\) changing/);
	});
});
