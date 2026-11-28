/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { shouldShowSignedInSuccess, SIGNED_IN_SUCCESS_HOLD_MS, SignedInSuccessHold } from '../../common/signedInSuccess.js';

suite('AnyAgent identity — UI-42 signed-in success moment', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let clock: sinon.SinonFakeTimers;

	setup(() => {
		clock = sinon.useFakeTimers();
	});

	teardown(() => {
		clock.restore();
	});

	test('shown only on resolving -> signedIn while the resolving placeholder is visible', () => {
		assert.strictEqual(shouldShowSignedInSuccess('resolving', 'signedIn', true), true);
		assert.strictEqual(shouldShowSignedInSuccess('resolving', 'signedIn', false), false);
		assert.strictEqual(shouldShowSignedInSuccess('signedIn', 'signedIn', true), false);
		assert.strictEqual(shouldShowSignedInSuccess('signedOut', 'signedIn', true), false);
		assert.strictEqual(shouldShowSignedInSuccess(undefined, 'signedIn', true), false);
		assert.strictEqual(shouldShowSignedInSuccess('resolving', 'signedOut', true), false);
	});

	test('the hold lasts 500 ms, then runs onEnd once', () => {
		assert.strictEqual(SIGNED_IN_SUCCESS_HOLD_MS, 500);
		const hold = store.add(new SignedInSuccessHold());
		let ended = 0;
		assert.strictEqual(hold.isActive, false);
		hold.start(() => ended++);
		assert.strictEqual(hold.isActive, true);
		clock.tick(499);
		assert.strictEqual(hold.isActive, true);
		assert.strictEqual(ended, 0);
		clock.tick(1);
		assert.strictEqual(hold.isActive, false);
		assert.strictEqual(ended, 1);
		clock.tick(1000);
		assert.strictEqual(ended, 1);
	});

	test('work started at the same time is not delayed (loading runs in parallel)', async () => {
		const hold = store.add(new SignedInSuccessHold());
		let loaded = false;
		hold.start(() => { });
		const load = Promise.resolve().then(() => { loaded = true; });
		await load;
		assert.strictEqual(loaded, true);
		assert.strictEqual(hold.isActive, true, 'content stays hidden until the hold ends');
		clock.tick(SIGNED_IN_SUCCESS_HOLD_MS);
		assert.strictEqual(hold.isActive, false);
	});

	test('cancel stops the hold without onEnd; restart resets the time', () => {
		const hold = store.add(new SignedInSuccessHold(500));
		let ended = 0;
		hold.start(() => ended++);
		clock.tick(200);
		hold.cancel();
		assert.strictEqual(hold.isActive, false);
		clock.tick(1000);
		assert.strictEqual(ended, 0);

		hold.start(() => ended++);
		clock.tick(400);
		hold.start(() => ended += 10);
		clock.tick(400);
		assert.strictEqual(ended, 0);
		clock.tick(100);
		assert.strictEqual(ended, 10);
	});

	test('dispose clears a pending hold', () => {
		const hold = new SignedInSuccessHold();
		let ended = 0;
		hold.start(() => ended++);
		hold.dispose();
		clock.tick(1000);
		assert.strictEqual(ended, 0);
		assert.strictEqual(hold.isActive, false);
	});
});
