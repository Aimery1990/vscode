/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { LatestPassRunner } from '../../common/latestPass.js';

suite('LatestPassRunner — CI-116 stale active-user passes', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	/** A pass that answers `answer` when `gate` completes and applies it to `state` only while latest. */
	function pass(state: { user: string; applied: string[] }, answer: string, gate: DeferredPromise<void>) {
		return async (isLatest: () => boolean) => {
			await gate.p;
			if (isLatest()) {
				state.user = answer;
				state.applied.push(answer);
			}
		};
	}

	test('an older, slower pass cannot overwrite the answer of a newer one', async () => {
		const runner = new LatestPassRunner();
		const state = { user: '', applied: [] as string[] };
		const slow = new DeferredPromise<void>();
		const fast = new DeferredPromise<void>();
		const first = runner.run(pass(state, '', slow)); // startup: provider not ready yet -> "nobody"
		const second = runner.run(pass(state, 'alice@x.com', fast)); // provider registered -> account found
		fast.complete();
		await second;
		assert.strictEqual(state.user, 'alice@x.com');
		slow.complete();
		await first;
		assert.strictEqual(state.user, 'alice@x.com', 'the stale "nobody" answer is dropped');
		assert.deepStrictEqual(state.applied, ['alice@x.com']);
	});

	test('the promise of a dropped pass settles only after the newer pass applied (init promises see the real state)', async () => {
		const runner = new LatestPassRunner();
		const state = { user: '', applied: [] as string[] };
		const a = new DeferredPromise<void>();
		const b = new DeferredPromise<void>();
		const init = runner.run(pass(state, 'old', a));
		runner.run(pass(state, 'bob@x.com', b));
		let initDone = false;
		init.then(() => { initDone = true; });
		a.complete();
		await new Promise(r => setTimeout(r, 0));
		assert.strictEqual(initDone, false, 'still waiting for the newer pass');
		b.complete();
		await init;
		assert.strictEqual(state.user, 'bob@x.com');
	});

	test('a single pass applies; a later pass replaces it normally', async () => {
		const runner = new LatestPassRunner();
		const state = { user: '', applied: [] as string[] };
		const g1 = new DeferredPromise<void>();
		g1.complete();
		await runner.run(pass(state, 'a@x.com', g1));
		const g2 = new DeferredPromise<void>();
		g2.complete();
		await runner.run(pass(state, '', g2)); // signed out later
		assert.deepStrictEqual(state.applied, ['a@x.com', '']);
	});

	test('an error of the latest pass is reported; an error of a dropped pass is not', async () => {
		const runner = new LatestPassRunner();
		const failingOld = runner.run(async () => { await Promise.resolve(); throw new Error('old'); });
		const ok = runner.run(async () => { });
		await ok;
		await failingOld; // does not reject: superseded
		await assert.rejects(runner.run(async () => { throw new Error('latest'); }), /latest/);
	});
});
