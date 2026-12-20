/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { identityPlaceholderText, renderAnyAgentIdentityPlaceholder } from '../../browser/anyagentIdentityPlaceholder.js';

suite('One "Signing in…" placeholder for Workspaces and Agent Central (UI-182)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let parent: HTMLElement;
	setup(() => { parent = mainWindow.document.createElement('div'); });

	test('texts', () => {
		assert.strictEqual(identityPlaceholderText('resolving'), 'Signing in…');
		assert.strictEqual(identityPlaceholderText('signedOut'), 'Not signed in');
		assert.strictEqual(identityPlaceholderText('signedIn', 'a@example.invalid'), 'Signed in as a@example.invalid');
		assert.strictEqual(identityPlaceholderText('loading', undefined, 'Loading workspaces…'), 'Loading workspaces…');
	});

	test('resolving: spinner and "Signing in…", no button', () => {
		const el = renderAnyAgentIdentityPlaceholder(parent, 'resolving', { selector: 'div.x-placeholder', signInSelector: 'button.x-signin', onSignIn: () => { } });
		assert.ok(el.classList.contains('x-placeholder'));
		assert.strictEqual(el.getAttribute('role'), 'status');
		assert.ok(el.querySelector('.codicon-loading'));
		assert.strictEqual(el.querySelector('.anyagent-identity-placeholder-message')?.textContent, 'Signing in…');
		assert.strictEqual(el.querySelector('button'), null);
	});

	test('signed out: "Not signed in" and a Sign In button that signs in', () => {
		let clicks = 0;
		const el = renderAnyAgentIdentityPlaceholder(parent, 'signedOut', { selector: 'div.x-placeholder', signInSelector: 'button.x-signin', signInTooltip: 'Sign in to see your chats', onSignIn: () => clicks++ });
		assert.strictEqual(el.querySelector('.anyagent-identity-placeholder-message')?.textContent, 'Not signed in');
		const button = el.querySelector<HTMLButtonElement>('button.x-signin');
		assert.ok(button);
		assert.strictEqual(button.textContent, 'Sign In');
		assert.strictEqual(button.title, 'Sign in to see your chats');
		button.click();
		assert.strictEqual(clicks, 1);
	});

	test('signed in: check icon and the e-mail', () => {
		const el = renderAnyAgentIdentityPlaceholder(parent, 'signedIn', { selector: 'div.x-placeholder', email: 'a@example.invalid' });
		assert.ok(el.querySelector('.codicon-pass-filled'));
		assert.strictEqual(el.querySelector('.anyagent-identity-placeholder-message')?.textContent, 'Signed in as a@example.invalid');
	});
});
