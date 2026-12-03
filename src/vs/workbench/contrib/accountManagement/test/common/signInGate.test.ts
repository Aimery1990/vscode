/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AnyAgentIdentityState } from '../../common/anyagentIdentity.js';
import { decideSignInGate } from '../../common/signInGate.js';

suite('AnyAgent sign-in gate — CI-114 readiness decision', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const ready = { extensionsRegistered: true, trustInitialized: true };

	test('signed in: hide, whatever else is still loading', () => {
		for (const extensionsRegistered of [true, false]) {
			for (const trustInitialized of [true, false]) {
				assert.strictEqual(decideSignInGate({ identityState: 'signedIn', extensionsRegistered, trustInitialized }), 'hide');
			}
		}
	});

	test('resolving: wait (never show the modal while the account is unknown)', () => {
		assert.strictEqual(decideSignInGate({ identityState: 'resolving', ...ready }), 'wait');
		assert.strictEqual(decideSignInGate({ identityState: 'resolving', extensionsRegistered: false, trustInitialized: false }), 'wait');
	});

	test('signed out but the extensions are not registered yet: wait', () => {
		assert.strictEqual(decideSignInGate({ identityState: 'signedOut', extensionsRegistered: false, trustInitialized: true }), 'wait');
	});

	test('signed out but workspace trust is not initialized yet (Restricted Mode not settled): wait', () => {
		assert.strictEqual(decideSignInGate({ identityState: 'signedOut', extensionsRegistered: true, trustInitialized: false }), 'wait');
	});

	test('signed out once everything is known: show', () => {
		assert.strictEqual(decideSignInGate({ identityState: 'signedOut', ...ready }), 'show');
	});

	test('a startup sequence of a signed-in user never shows the modal', () => {
		const steps: [AnyAgentIdentityState, boolean, boolean][] = [
			['resolving', false, false], ['resolving', true, false], ['resolving', true, true], ['signedIn', true, true]
		];
		const decisions = steps.map(([identityState, extensionsRegistered, trustInitialized]) => decideSignInGate({ identityState, extensionsRegistered, trustInitialized }));
		assert.deepStrictEqual(decisions, ['wait', 'wait', 'wait', 'hide']);
	});
});
