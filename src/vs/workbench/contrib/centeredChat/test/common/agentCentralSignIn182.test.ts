/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { StorageScope } from '../../../../../platform/storage/common/storage.js';
import { ANYAGENT_ACCOUNT_CURRENT_STORAGE_KEY, deriveAccountKey, getCurrentAnyAgentAccountKey, resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';
import { agentCentralPlaceholder, decideAgentCentralAccess } from '../../common/agentCentralSignIn.js';

suite('Agent Central shows chats only once the account is confirmed (UI-182)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const A = deriveAccountKey('a@example.invalid')!;
	const B = deriveAccountKey('b@example.invalid')!;

	teardown(() => resetCurrentAnyAgentAccountForTests());

	test('resolving: no chats, whatever account the window has', () => {
		assert.strictEqual(decideAgentCentralAccess('resolving', undefined, A), 'resolving');
		assert.strictEqual(decideAgentCentralAccess('resolving', undefined, undefined), 'resolving');
	});

	test('signed out (or sign-in failed): the signed-out state, even with a last account', () => {
		assert.strictEqual(decideAgentCentralAccess('signedOut', undefined, A), 'signedOut');
		assert.strictEqual(decideAgentCentralAccess('signedOut', undefined, undefined), 'signedOut');
		assert.strictEqual(decideAgentCentralAccess('signedIn', undefined, A), 'signedOut', 'signed in without an account key');
	});

	test('the confirmed account is the window\'s: its chats are shown', () => {
		assert.strictEqual(decideAgentCentralAccess('signedIn', A, A), 'allowed');
	});

	test('account switch: another account confirmed while the window still has the old one: never the old chats', () => {
		assert.strictEqual(decideAgentCentralAccess('signedIn', B, A), 'resolving');
		assert.strictEqual(decideAgentCentralAccess('signedIn', A, undefined), 'resolving');
	});

	test('root cause: at startup the window key is the LAST account until the sign-in is confirmed', () => {
		const storage = { get: (key: string, scope: StorageScope) => key === ANYAGENT_ACCOUNT_CURRENT_STORAGE_KEY && scope === StorageScope.APPLICATION ? A : undefined };
		resetCurrentAnyAgentAccountForTests();
		const windowKey = getCurrentAnyAgentAccountKey(storage as never);
		assert.strictEqual(windowKey, A, 'the stored last account is used before the identity is known');
		// that is why the chats must wait: nobody is confirmed yet
		assert.strictEqual(decideAgentCentralAccess('resolving', undefined, windowKey), 'resolving');
		// B signs in: still not A's chats
		assert.strictEqual(decideAgentCentralAccess('signedIn', B, windowKey), 'resolving');
		// A confirmed: A's chats
		assert.strictEqual(decideAgentCentralAccess('signedIn', A, windowKey), 'allowed');
		// the reloaded window for B has B's key
		setCurrentAnyAgentAccount(B);
		assert.strictEqual(decideAgentCentralAccess('signedIn', B, getCurrentAnyAgentAccountKey(storage as never)), 'allowed');
	});

	test('placeholder: Signing in / Not signed in / Signed in as (UI-42 hold) / none', () => {
		assert.strictEqual(agentCentralPlaceholder('resolving', false), 'resolving');
		assert.strictEqual(agentCentralPlaceholder('resolving', true), 'resolving');
		assert.strictEqual(agentCentralPlaceholder('signedOut', false), 'signedOut');
		assert.strictEqual(agentCentralPlaceholder('allowed', true), 'signedIn');
		assert.strictEqual(agentCentralPlaceholder('allowed', false), '');
	});
});
