/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isAnyAgentSourceBuild } from '../../common/anyagentIdentity.js';
import { usableSignInProviders } from '../../common/signInProviders.js';

const PROVIDERS = [
	{ id: 'google', command: 'anyagent.google.login' },
	{ id: 'github' },
	{ id: 'microsoft' },
	{ id: 'apple' }
];

suite('AnyAgent sign-in screen — CI-183 only usable providers in an installed app', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('an installed app shows only the providers that can sign in (Google)', () => {
		const installed = isAnyAgentSourceBuild({ isBuilt: true }, { anyagentPackaged: true, commit: 'abc' });
		assert.deepStrictEqual(usableSignInProviders(PROVIDERS, installed).map(p => p.id), ['google']);
	});

	test('a source build keeps every configured button', () => {
		const source = isAnyAgentSourceBuild({ isBuilt: false }, {});
		assert.deepStrictEqual(usableSignInProviders(PROVIDERS, source).map(p => p.id), ['google', 'github', 'microsoft', 'apple']);
	});
});
