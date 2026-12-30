/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener, getWindow, isHTMLElement, isHTMLInputElement, isHTMLTextAreaElement } from '../../../../base/browser/dom.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';

/*
 * UI-264: a page that has to be drawn again is emptied, drawn, and filled by its cards one after the other: it flickered
 * and stood at the top for a moment. Until the new page stands still, a picture of the old one (a copy of its elements,
 * which cannot be clicked) lies over it.
 */

export interface IPageCover {
	/** The new page is drawn: the cover goes as soon as it has stopped growing. */
	lift(): void;
}

/** The page has not changed its height for this long. */
const QUIET_MS = 120;
const MAX_MS = 1500;

export function coverPage(root: HTMLElement, page: HTMLElement): IPageCover {
	const win = getWindow(root), store = new DisposableStore();
	const cover = page.cloneNode(false) as HTMLElement;
	cover.classList.add('ticket-page-cover');
	cover.setAttribute('aria-hidden', 'true');
	cover.setAttribute('inert', '');
	const at = page.getBoundingClientRect(), from = root.getBoundingClientRect();
	Object.assign(cover.style, { position: 'absolute', zIndex: '4', pointerEvents: 'none', top: `${at.top - from.top}px`, left: `${at.left - from.left}px`, width: `${at.width}px`, height: `${at.height}px`, overflow: 'hidden auto' });
	const scrolled: [HTMLElement, number, number][] = [[cover, page.scrollTop, page.scrollLeft]];
	const copy = (source: Node, into: Node) => {
		for (const child of source.childNodes) {
			const twin = child.cloneNode(false);
			if (isHTMLElement(child) && isHTMLElement(twin)) {
				if (/^(AUDIO|VIDEO|IFRAME|WEBVIEW)$/.test(child.tagName)) {
					twin.removeAttribute('src');
				}
				if (child.scrollTop || child.scrollLeft) {
					scrolled.push([twin, child.scrollTop, child.scrollLeft]);
				}
			}
			into.appendChild(twin);
			copy(child, twin);
			if ((isHTMLInputElement(child) && isHTMLInputElement(twin)) || (isHTMLTextAreaElement(child) && isHTMLTextAreaElement(twin))) {
				twin.value = child.value;
			}
			if (isHTMLInputElement(child) && isHTMLInputElement(twin)) {
				twin.checked = child.checked;
			}
		}
	};
	copy(page, cover);
	root.appendChild(cover);
	for (const [el, top, left] of scrolled) {
		el.scrollTop = top;
		el.scrollLeft = left;
	}
	store.add(toDisposable(() => cover.remove()));
	// the user does something: the real page, at once
	for (const type of ['wheel', 'keydown', 'pointerdown']) {
		store.add(addDisposableListener(root, type, () => store.dispose(), true));
	}
	const last = win.setTimeout(() => store.dispose(), MAX_MS);
	store.add(toDisposable(() => win.clearTimeout(last)));
	return {
		lift: () => {
			let height = -1, since = 0;
			const look = () => {
				if (store.isDisposed) {
					return;
				}
				const now = win.performance.now();
				if (page.scrollHeight !== height) {
					height = page.scrollHeight;
					since = now;
				}
				if (now - since >= QUIET_MS) {
					store.dispose();
				} else {
					win.requestAnimationFrame(look);
				}
			};
			look();
		}
	};
}
