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

	test('the tracker stops a loop only after LOOP_STALL_LIMIT stalled rounds in a row', () => {
		const t = new LoopStallTracker(4);
		assert.strictEqual(t.record('dec', ['c'], 'c=1'), 0, 'the first round has nothing to compare with');
		assert.strictEqual(t.record('dec', ['c'], 'c=1'), 1);
		assert.strictEqual(t.record('dec', ['c'], 'c=2'), 0, 'a changed value starts the count over');
		assert.strictEqual(t.record('other', ['c'], 'c=2'), 0, 'each loop node counts on its own');
		for (let i = 0; i < 4; i++) {
			t.record('dec', ['c'], 'c=2');
		}
		assert.strictEqual(t.isStalled('dec'), true);
		assert.strictEqual(t.isStalled('other'), false);
		assert.strictEqual(new LoopStallTracker().limit, LOOP_STALL_LIMIT);
	});

	test('a polling loop whose card sets status = "pending" every round is never stopped (300 rounds)', () => {
		const t = new LoopStallTracker();
		const names = loopConditionVariables(['status == "pending"', 'status != "pending"'])!;
		assert.deepStrictEqual(names, ['status']);
		for (let round = 0; round < 300; round++) {
			t.noteAssigned(['status']); // the card output: the same value every round
			const same = t.record('poll', names, loopConditionFingerprint(names, { status: 'pending' }));
			assert.strictEqual(same, 0, `round ${round}`);
		}
		assert.strictEqual(t.isStalled('poll'), false);
	});

	test('a counter nothing assigns is stopped after LOOP_STALL_LIMIT rounds', () => {
		const t = new LoopStallTracker();
		const names = loopConditionVariables(['counter < 3', 'counter >= 3'])!;
		let same = 0;
		let rounds = 0;
		while (same < t.limit && rounds < 1000) {
			t.noteAssigned(['other_var']); // something else in the loop is assigned: does not count
			same = t.record('dec', names, loopConditionFingerprint(names, { counter: 0 }));
			rounds++;
		}
		assert.strictEqual(same, LOOP_STALL_LIMIT);
		assert.strictEqual(rounds, LOOP_STALL_LIMIT + 1);
		assert.strictEqual(t.isStalled('dec'), true);
	});

	test('an assignment of one of several condition variables resets the count', () => {
		const t = new LoopStallTracker(3);
		const names = ['a', 'b'];
		t.record('n', names, 'x');
		t.record('n', names, 'x');
		t.noteAssigned(['@b']);
		assert.strictEqual(t.record('n', names, 'x'), 0);
	});

	test('the stop message is plain and names the variables', () => {
		assert.strictEqual(loopStalledMessage('Again?', ['counter'], 200),
			'The loop at \'Again?\' ran 200 times without its condition variable (counter) changing, so it would never end. The run was stopped. Make a card or a node variable operation change counter inside the loop.');
		assert.match(loopStalledMessage('L', ['a', 'b'], 5), /without any of its condition variables \(a, b\) changing/);
	});
});
