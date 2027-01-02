/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2027 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { AccountSignInModal, signInCommandOf } from '../../browser/accountSignInModal.js';

suite('UI-283 the sign-in window', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('UI-286: only Google has a sign-in to offer', () => {
		assert.deepStrictEqual(['google', 'github', 'microsoft', 'apple'].map(signInCommandOf), ['anyagent.google.login', undefined, undefined, undefined]);
	});

	test('only Google is offered; Terms and Privacy Statement open their pages in the browser', async () => {
		const host = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(host);
		const opened: unknown[] = [];
		const modal = store.add(new AccountSignInModal(
			new class extends mock<ICommandService>() { },
			new class extends mock<IAuthenticationService>() { },
			new class extends mock<ILayoutService>() { override readonly activeContainer = host; },
			new class extends mock<IOpenerService>() { override async open(target: unknown, options: unknown) { opened.push([target, options]); return true; } }
		));
		try {
			await modal.show(true);
			const links = Array.from(host.getElementsByTagName('a'));
			links.forEach(a => a.click());
			const outside = { openExternal: true, skipValidation: true };
			assert.deepStrictEqual({
				buttons: Array.from(host.getElementsByTagName('button')).map(b => b.textContent?.trim()),
				links: links.map(a => [a.textContent, a.getAttribute('href')]),
				opened,
				agree: links[0].parentElement?.textContent
			}, {
				buttons: ['Continue with Google'],
				links: [['Terms', 'https://urbay.ai/terms/'], ['Privacy Statement', 'https://urbay.ai/privacy/']],
				opened: [['https://urbay.ai/terms/', outside], ['https://urbay.ai/privacy/', outside]],
				agree: 'By continuing, you agree to Any Agent\'s Terms and Privacy Statement.'
			});
		} finally {
			host.remove();
		}
	});
});
