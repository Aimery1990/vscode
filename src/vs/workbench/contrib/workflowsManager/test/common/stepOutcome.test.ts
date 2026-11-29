/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { countStepOutcomes, describeStepCounts, SKIPPED_DISABLED_BADGE, skippedBadgeText, stepSkipReason } from '../../common/stepOutcome.js';

suite('CI-78 step outcomes', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a skipped step has a reason; a step that ran has none', () => {
		assert.strictEqual(stepSkipReason({ status: 'skipped', skipReason: 'disabled' }), 'disabled');
		assert.strictEqual(stepSkipReason({ status: 'skipped', details: { skipped: true, disabled: true } }), 'disabled');
		assert.strictEqual(stepSkipReason({ status: 'skipped' }), 'not run');
		assert.strictEqual(stepSkipReason({ status: 'success', details: { skipped: true, disabled: true } }), undefined);
		assert.strictEqual(skippedBadgeText('disabled'), 'Skipped (disabled)');
		assert.strictEqual(SKIPPED_DISABLED_BADGE, 'Skipped (disabled)');
		assert.strictEqual(skippedBadgeText('voice note off'), 'Skipped (voice note off)');
	});

	test('counts: skipped is neither a success nor a failure', () => {
		const c = countStepOutcomes([
			{ status: 'success' }, { status: 'success' }, { status: 'success' }, { status: 'success' }, { status: 'success' },
			{ status: 'skipped', skipReason: 'disabled' }, { status: 'skipped', skipReason: 'disabled' }
		]);
		assert.deepStrictEqual(c, { total: 7, succeeded: 5, failed: 0, ignored: 0, skipped: { disabled: 2 }, skippedTotal: 2 });
		assert.strictEqual(describeStepCounts(c), '7 steps: 5 succeeded, 2 skipped (disabled)');
		assert.strictEqual(describeStepCounts(countStepOutcomes([{ status: 'success' }, { status: 'success', failureIgnored: true }, { status: 'failed' }])), '3 steps: 1 succeeded, 1 failed, 1 failed (ignored)');
		assert.strictEqual(describeStepCounts(countStepOutcomes([{ status: 'success' }])), '1 step: 1 succeeded');
		assert.strictEqual(describeStepCounts(countStepOutcomes(undefined)), '0 steps: 0 succeeded');
		// the Title / Description entries of a run are not cards
		assert.strictEqual(describeStepCounts(countStepOutcomes([{ fieldId: 'title', status: 'success' }, { fieldId: 'description', status: 'success' }, { fieldId: 'git_1', status: 'skipped', skipReason: 'disabled' }])), '1 step: 0 succeeded, 1 skipped (disabled)');
	});
});
