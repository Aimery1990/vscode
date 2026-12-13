/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import Severity from '../../../../base/common/severity.js';
import { NotificationsPosition } from '../../../common/notifications.js';

/**
 * How long a toast stays on screen before it hides by itself (UI-120).
 * The notification itself is kept in the notification center either way.
 */
export const TOAST_AUTO_HIDE_MS = {
	info: 5000,
	warning: 8000
} as const;

/**
 * Smallest width the editor area must keep for toasts to move out of the way
 * of the secondary side bar. Below that (for example when the side bar is
 * maximized) toasts keep their normal corner.
 */
export const TOAST_MIN_FREE_WIDTH = 320;

/** Gap between toasts and the window / side bar edge. */
export const TOAST_EDGE_GAP = 3;

export interface IToastPolicyItem {
	readonly severity: Severity;
	readonly sticky: boolean;
	readonly hasPrimaryActions: boolean;
}

/**
 * Returns after how many milliseconds a toast hides by itself, or `undefined`
 * when it must stay until the user handles it:
 * - errors stay until they are closed,
 * - anything with buttons (a choice to make) stays until it is answered,
 * - sticky notifications (running progress, expanded) stay,
 * - plain info hides after 5 s, plain warnings after 8 s.
 */
export function getToastAutoHideDelay(item: IToastPolicyItem): number | undefined {
	if (item.sticky || item.hasPrimaryActions || item.severity === Severity.Error) {
		return undefined;
	}
	return item.severity === Severity.Warning ? TOAST_AUTO_HIDE_MS.warning : TOAST_AUTO_HIDE_MS.info;
}

export interface IToastSideOffset {
	/** Distance from the right window edge, when toasts sit on the right. */
	readonly right?: number;
	/** Distance from the left window edge, when toasts sit on the left. */
	readonly left?: number;
}

/**
 * Computes where the toast stack sits so that it never covers the secondary
 * side bar (where the AnyAgent chat is docked). `sideBar` is the page box of
 * the visible secondary side bar, or `undefined` when it is hidden.
 *
 * Toasts on the right move to the left edge of a right-hand side bar; toasts
 * on the left move to the right edge of a left-hand side bar. When too little
 * room would be left, the normal corner is kept.
 */
export function computeToastSideOffset(position: NotificationsPosition, windowWidth: number, sideBar: { readonly left: number; readonly width: number } | undefined): IToastSideOffset {
	const onRight = position !== NotificationsPosition.BOTTOM_LEFT;
	if (!sideBar || sideBar.width <= 0) {
		return onRight ? { right: TOAST_EDGE_GAP } : { left: TOAST_EDGE_GAP };
	}

	const sideBarRight = sideBar.left + sideBar.width;
	const sideBarOnRight = sideBar.left + sideBar.width / 2 > windowWidth / 2;

	if (onRight && sideBarOnRight) {
		if (sideBar.left >= TOAST_MIN_FREE_WIDTH) {
			return { right: Math.max(TOAST_EDGE_GAP, windowWidth - sideBar.left + TOAST_EDGE_GAP) };
		}
		return { right: TOAST_EDGE_GAP };
	}

	if (!onRight && !sideBarOnRight) {
		if (windowWidth - sideBarRight >= TOAST_MIN_FREE_WIDTH) {
			return { left: sideBarRight + TOAST_EDGE_GAP };
		}
		return { left: TOAST_EDGE_GAP };
	}

	return onRight ? { right: TOAST_EDGE_GAP } : { left: TOAST_EDGE_GAP };
}
