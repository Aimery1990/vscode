/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ISignInAttemptOptions, runSignInAttempt } from '../../common/signInAttempt.js';

suite('Sign-in modal — CI-116 sign-in attempt', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let disposables: DisposableStore;
	let changed: Emitter<void>;
	let signedIn: boolean;

	setup(() => {
		disposables = store.add(new DisposableStore());
		changed = disposables.add(new Emitter<void>());
		signedIn = false;
	});

	function options(start: () => Promise<unknown>, more: Partial<ISignInAttemptOptions> = {}): ISignInAttemptOptions {
		return {
			providerLabel: 'Google',
			start,
			isSignedIn: async () => signedIn,
			onDidChangeSessions: changed.event,
			token: CancellationToken.None,
			confirmGraceMs: 20,
			timeoutMs: 2000,
			...more
		};
	}

	test('signed in once the provider has a session (command resolves after the session was added)', async () => {
		const result = await runSignInAttempt(options(async () => { signedIn = true; changed.fire(); }));
		assert.deepStrictEqual(result, { kind: 'signedIn' });
	});

	test('signed in when the session shows up shortly after the command returned', async () => {
		const result = runSignInAttempt(options(async () => { setTimeout(() => { signedIn = true; changed.fire(); }, 5); }, { confirmGraceMs: 200 }));
		assert.deepStrictEqual(await result, { kind: 'signedIn' });
	});

	test('the command fails: failed, with the reason', async () => {
		const result = await runSignInAttempt(options(async () => { throw new Error('Authentication failed: access_denied'); }));
		assert.deepStrictEqual(result, { kind: 'failed', message: 'Google sign-in failed: Authentication failed: access_denied' });
	});

	test('the command returns without a session (it swallowed its error): failed, not signed in', async () => {
		const result = await runSignInAttempt(options(async () => undefined));
		assert.strictEqual(result.kind, 'failed');
		assert.ok(result.kind === 'failed' && /did not complete/.test(result.message));
	});

	test('nothing happens in time (browser sign-in abandoned): failed (timed out)', async () => {
		const never = new DeferredPromise<void>();
		const result = await runSignInAttempt(options(() => never.p, { timeoutMs: 20 }));
		assert.ok(result.kind === 'failed' && /timed out/.test(result.message));
	});

	test('cancel: cancelled, even while the command is still running', async () => {
		const cts = disposables.add(new CancellationTokenSource());
		const never = new DeferredPromise<void>();
		const result = runSignInAttempt(options(() => never.p, { token: cts.token }));
		cts.cancel();
		assert.deepStrictEqual(await result, { kind: 'cancelled' });
	});

	test('a provider that cannot answer is not a confirmation', async () => {
		const result = await runSignInAttempt(options(async () => undefined, { isSignedIn: async () => { throw new Error('No authentication provider'); } }));
		assert.strictEqual(result.kind, 'failed');
	});
});
