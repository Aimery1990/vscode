/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import Severity from '../../../base/common/severity.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { NotificationsPosition } from '../../common/notifications.js';
import { computeToastSideOffset, getToastAutoHideDelay, TOAST_AUTO_HIDE_MS, TOAST_EDGE_GAP } from '../../browser/parts/notifications/notificationsToastPolicy.js';

suite('Notifications Toast Policy (UI-120)', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	suite('auto hide', () => {

		test('plain info hides after 5 s', () => {
			assert.strictEqual(getToastAutoHideDelay({ severity: Severity.Info, sticky: false, hasPrimaryActions: false }), TOAST_AUTO_HIDE_MS.info);
			assert.strictEqual(TOAST_AUTO_HIDE_MS.info, 5000);
		});

		test('plain warning hides after 8 s', () => {
			assert.strictEqual(getToastAutoHideDelay({ severity: Severity.Warning, sticky: false, hasPrimaryActions: false }), TOAST_AUTO_HIDE_MS.warning);
			assert.strictEqual(TOAST_AUTO_HIDE_MS.warning, 8000);
		});

		test('errors stay until closed', () => {
			assert.strictEqual(getToastAutoHideDelay({ severity: Severity.Error, sticky: false, hasPrimaryActions: false }), undefined);
			assert.strictEqual(getToastAutoHideDelay({ severity: Severity.Error, sticky: false, hasPrimaryActions: true }), undefined);
		});

		test('notifications with buttons stay until answered', () => {
			assert.strictEqual(getToastAutoHideDelay({ severity: Severity.Info, sticky: false, hasPrimaryActions: true }), undefined);
			assert.strictEqual(getToastAutoHideDelay({ severity: Severity.Warning, sticky: false, hasPrimaryActions: true }), undefined);
		});

		test('sticky notifications stay', () => {
			assert.strictEqual(getToastAutoHideDelay({ severity: Severity.Info, sticky: true, hasPrimaryActions: false }), undefined);
		});
	});

	suite('side offset', () => {

		const width = 1600;
		const rightSideBar = { left: 1200, width: 400 };
		const leftSideBar = { left: 48, width: 300 };

		test('no side bar keeps the normal corner', () => {
			assert.deepStrictEqual(computeToastSideOffset(NotificationsPosition.BOTTOM_RIGHT, width, undefined), { right: TOAST_EDGE_GAP });
			assert.deepStrictEqual(computeToastSideOffset(NotificationsPosition.TOP_RIGHT, width, undefined), { right: TOAST_EDGE_GAP });
			assert.deepStrictEqual(computeToastSideOffset(NotificationsPosition.BOTTOM_LEFT, width, undefined), { left: TOAST_EDGE_GAP });
		});

		test('right-hand side bar moves right toasts to its left edge', () => {
			assert.deepStrictEqual(computeToastSideOffset(NotificationsPosition.BOTTOM_RIGHT, width, rightSideBar), { right: 400 + TOAST_EDGE_GAP });
			assert.deepStrictEqual(computeToastSideOffset(NotificationsPosition.TOP_RIGHT, width, rightSideBar), { right: 400 + TOAST_EDGE_GAP });
		});

		test('right-hand side bar does not move left toasts', () => {
			assert.deepStrictEqual(computeToastSideOffset(NotificationsPosition.BOTTOM_LEFT, width, rightSideBar), { left: TOAST_EDGE_GAP });
		});

		test('left-hand side bar moves left toasts to its right edge, not right toasts', () => {
			assert.deepStrictEqual(computeToastSideOffset(NotificationsPosition.BOTTOM_LEFT, width, leftSideBar), { left: 348 + TOAST_EDGE_GAP });
			assert.deepStrictEqual(computeToastSideOffset(NotificationsPosition.BOTTOM_RIGHT, width, leftSideBar), { right: TOAST_EDGE_GAP });
		});

		test('a side bar that fills almost the whole window keeps the normal corner', () => {
			assert.deepStrictEqual(computeToastSideOffset(NotificationsPosition.BOTTOM_RIGHT, width, { left: 100, width: 1500 }), { right: TOAST_EDGE_GAP });
		});

		test('a hidden (zero width) side bar keeps the normal corner', () => {
			assert.deepStrictEqual(computeToastSideOffset(NotificationsPosition.BOTTOM_RIGHT, width, { left: 1600, width: 0 }), { right: TOAST_EDGE_GAP });
		});
	});
});
