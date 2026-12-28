/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { overlayHostOf } from '../../../../browser/overlayHost.js';
import { IPermissionAnswer, IPermissionRequest } from '../../common/permissionRequest.js';
import { openAllowAccessDialog, openPermissionRequestDialog, permissionRequests } from '../../browser/permissionRequests.js';

/*
 * CI-233 (ANYAG-0986): the AnyAgent dialogs over the window are mounted inside the workbench container (where the
 * theme colours are set), not on the body, so they have their background in dark and light. They close on Escape and
 * on a click on the dim area (not on clicks inside); closing never answers a waiting request.
 */
suite('CI-233 overlay dialogs: inside the workbench container, Escape and outside click close them', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const doc = mainWindow.document;
	let workbench: HTMLElement | undefined;
	const created: HTMLElement[] = [];

	setup(() => {
		// a stand-in for the `.monaco-workbench` container that holds the theme colours
		workbench = doc.createElement('div');
		workbench.className = 'monaco-workbench ci233-test-workbench';
		workbench.style.setProperty('--vscode-editorWidget-background', 'rgb(1, 2, 3)');
		doc.body.appendChild(workbench);
	});

	teardown(() => {
		for (const el of created.splice(0)) {
			el.remove();
		}
		workbench?.remove();
		workbench = undefined;
	});

	const allowAccessDialog = () => workbench!.getElementsByClassName('anyagent-allow-access-dialog')[0] as HTMLElement | undefined;
	const requestDialog = () => workbench!.getElementsByClassName('anyagent-permission-dialog')[0] as HTMLElement | undefined;
	const escape = (target: EventTarget) => target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
	const clickOn = (el: HTMLElement) => {
		el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
	};

	test('overlayHostOf: the workbench container of the window; the body when there is none', () => {
		assert.strictEqual(overlayHostOf(mainWindow), workbench);
		assert.strictEqual(overlayHostOf(doc), workbench);
		workbench!.remove();
		const hasOther = Array.from(doc.body.children).some(c => c.classList.contains('monaco-workbench'));
		if (!hasOther) {
			assert.strictEqual(overlayHostOf(mainWindow), doc.body);
		}
		doc.body.appendChild(workbench!);
	});

	test('the Allow access dialog is inside the workbench container, takes its theme background, closes on Escape', () => {
		openAllowAccessDialog('ci233-no-such-call');
		const overlay = allowAccessDialog();
		assert.ok(overlay, 'mounted inside the .monaco-workbench container');
		created.push(overlay);
		assert.strictEqual(overlay.parentElement, workbench);
		const panel = overlay.firstElementChild as HTMLElement;
		assert.strictEqual(mainWindow.getComputedStyle(panel).backgroundColor, 'rgb(1, 2, 3)', 'the theme colour applies');
		// a click inside the panel does not close it
		clickOn(panel);
		assert.ok(overlay.isConnected, 'a click inside keeps it open');
		escape(panel);
		assert.ok(!overlay.isConnected, 'Escape closes it');
	});

	test('the Allow access dialog closes on a click on the dim area and on Escape with the focus outside it', () => {
		openAllowAccessDialog('ci233-no-such-call');
		const overlay = allowAccessDialog()!;
		created.push(overlay);
		clickOn(overlay);
		assert.ok(!overlay.isConnected, 'a click on the dim area closes it');
		openAllowAccessDialog('ci233-no-such-call');
		const again = allowAccessDialog()!;
		created.push(again);
		escape(doc.body);
		assert.ok(!again.isConnected, 'Escape with the focus on the page closes it');
	});

	test('the permission request dialog: inside the workbench, Escape / dim-area click only close it, the request keeps waiting', async () => {
		const request: IPermissionRequest = {
			id: 'ci233-req', key: 'ci233-card', asker: 'card', who: 'AI Agent "CI-233"', action: 'Read /tmp/ci233', kind: 'once', missing: '',
			sentence: 'AI Agent "CI-233" wants to read /tmp/ci233.', tool: 'anyagent_read_file', args: '{}', alwaysLabel: '', alwaysTitle: '', offerAll: false
		};
		const got: { answer?: IPermissionAnswer } = {};
		const waiting = permissionRequests.ask(request, CancellationToken.None).then(a => { got.answer = a; });
		try {
			openPermissionRequestDialog(request);
			const overlay = requestDialog()!;
			assert.ok(overlay && overlay.parentElement === workbench, 'mounted inside the .monaco-workbench container');
			created.push(overlay);
			const panel = overlay.firstElementChild as HTMLElement;
			assert.strictEqual(mainWindow.getComputedStyle(panel).backgroundColor, 'rgb(1, 2, 3)');
			clickOn(panel);
			assert.ok(overlay.isConnected, 'a click inside keeps it open');
			escape(panel);
			assert.ok(!overlay.isConnected, 'Escape closes it');
			await Promise.resolve();
			assert.ok(permissionRequests.isWaiting(request.id) && !got.answer, 'closing does not answer the request');

			openPermissionRequestDialog(request);
			const again = requestDialog()!;
			created.push(again);
			clickOn(again);
			assert.ok(!again.isConnected, 'a click on the dim area closes it');
			await Promise.resolve();
			assert.ok(permissionRequests.isWaiting(request.id) && !got.answer, 'closing does not answer the request');

			// answered elsewhere: an open dialog goes away
			openPermissionRequestDialog(request);
			const third = requestDialog()!;
			created.push(third);
			permissionRequests.answer(request.id, { answer: 'deny' });
			await waiting;
			assert.ok(!third.isConnected && (got.answer as IPermissionAnswer | undefined)?.answer === 'deny');
		} finally {
			permissionRequests.answer(request.id, { answer: 'cancelled' });
		}
	});
});
