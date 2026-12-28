/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isHTMLElement } from '../../base/browser/dom.js';
import { mainWindow } from '../../base/browser/window.js';

/**
 * CI-233: where an overlay (dialog, popup, menu, tooltip drawn with `position: fixed`) of a window goes: the
 * workbench container (`.monaco-workbench`, a child of the body in the main and in auxiliary windows), because the
 * theme colours (the `--vscode-*` CSS variables) are set on it and not on the body. The body only when the window has
 * no workbench container (a bare page, a test).
 */
export function overlayHostOf(target: Window | Document = mainWindow): HTMLElement {
	const body = (isDocument(target) ? target : target.document).body;
	for (const child of Array.from(body.children)) {
		if (isHTMLElement(child) && child.classList.contains('monaco-workbench')) {
			return child;
		}
	}
	return body;
}

function isDocument(target: Window | Document): target is Document {
	return (target as Document).nodeType === 9 /* DOCUMENT_NODE */;
}

/** The open overlays that close on Escape, the last one on top. */
const escapeStack: HTMLElement[] = [];

/**
 * CI-233: the overlay closes on Escape (pressed inside it, or anywhere for the top one when the focus is in no overlay) and on a click on its dim area outside `panel` (a press and
 * release both outside the panel; a click inside or a text selection dragged out of it does not close it). `onClose`
 * runs once, when one of those or the returned function closes it; it only removes the overlay (it must not answer or
 * cancel anything the overlay asks). The listeners go away when the overlay is closed.
 */
export function closeOnEscapeAndOutsideClick(overlay: HTMLElement, panel: HTMLElement, onClose: () => void = () => overlay.remove()): () => void {
	const win = overlay.ownerDocument.defaultView ?? mainWindow;
	let closed = false;
	let downOutside = false;
	const close = () => {
		if (closed) {
			return;
		}
		closed = true;
		win.removeEventListener('keydown', onWindowKey, true);
		overlay.removeEventListener('keydown', onKey);
		overlay.removeEventListener('mousedown', onDown);
		overlay.removeEventListener('click', onClick);
		const i = escapeStack.indexOf(overlay);
		if (i >= 0) {
			escapeStack.splice(i, 1);
		}
		onClose();
	};
	const outside = (e: Event) => !panel.contains(e.target as Node | null);
	const onKey = (e: KeyboardEvent) => {
		if (e.key !== 'Escape' || e.defaultPrevented) {
			// (a control inside that uses Escape itself, e.g. closing its dropdown, prevents the default)
			return;
		}
		if (!overlay.isConnected) {
			close();
			return;
		}
		const inside = overlay.contains(e.target as Node | null);
		// the key on the window: only when the focus is not inside an overlay (it is then handled by that overlay) and
		// this overlay is the top one
		if (!inside && (escapeStack.some(o => o.isConnected && o.contains(e.target as Node | null)) || escapeStack.filter(o => o.isConnected).pop() !== overlay)) {
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		close();
	};
	const onWindowKey = (e: KeyboardEvent) => {
		if (!overlay.contains(e.target as Node | null)) {
			onKey(e);
		}
	};
	const onDown = (e: MouseEvent) => { downOutside = outside(e); };
	const onClick = (e: MouseEvent) => {
		if (downOutside && outside(e)) {
			e.stopPropagation();
			close();
		}
		downOutside = false;
	};
	escapeStack.push(overlay);
	win.addEventListener('keydown', onWindowKey, true);
	overlay.addEventListener('keydown', onKey);
	overlay.addEventListener('mousedown', onDown);
	overlay.addEventListener('click', onClick);
	return close;
}
