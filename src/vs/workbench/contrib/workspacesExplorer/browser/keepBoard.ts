/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isHTMLElement } from '../../../../base/browser/dom.js';

/** Classes of the moment, set by the mouse. */
const OF_THE_MOMENT = ['dragging', 'drop-target'];

/** What an element is about: a card, a column, a group, else its kind. */
function keyOf(node: Node): string {
	if (!isHTMLElement(node)) {
		return node.nodeName;
	}
	const { ticketId, status, category } = node.dataset;
	return `${node.nodeName}|${node.classList.item(0) ?? ''}|${ticketId ?? status ?? category ?? ''}`;
}

/**
 * UI-265: makes the shown element look like the newly drawn `next`: what is about the same thing stays the very element it
 * is (with its scrolled place, focus and selected text), only what differs is put right. `onKept` gets every pair.
 */
export function takeOverTree(shown: Node, next: Node, onKept: (shown: HTMLElement, next: HTMLElement) => void): void {
	if (!isHTMLElement(shown) || !isHTMLElement(next)) {
		if (shown.nodeValue !== next.nodeValue) {
			shown.nodeValue = next.nodeValue;
		}
		return;
	}
	onKept(shown, next);
	const moment = OF_THE_MOMENT.filter(c => shown.classList.contains(c));
	for (const { name } of [...shown.attributes]) {
		if (!next.hasAttribute(name)) {
			shown.removeAttribute(name);
		}
	}
	for (const { name, value } of [...next.attributes]) {
		const wanted = name === 'class' && moment.length ? [value, ...moment].join(' ') : value;
		if (shown.getAttribute(name) !== wanted) {
			shown.setAttribute(name, wanted);
		}
	}
	if (shown.nodeName === 'INPUT' && (shown as HTMLInputElement).value !== (next as HTMLInputElement).value) {
		(shown as HTMLInputElement).value = (next as HTMLInputElement).value;
	}
	const own = new Map<string, ChildNode[]>();
	shown.childNodes.forEach(child => own.set(keyOf(child), [...own.get(keyOf(child)) ?? [], child]));
	const wanted = [...next.childNodes].map(child => {
		const same = own.get(keyOf(child))?.shift();
		if (same) {
			takeOverTree(same, child, onKept);
		}
		return same ?? child;
	});
	own.forEach(rest => rest.forEach(child => child.remove()));
	wanted.forEach((child, i) => {
		const at = shown.childNodes[i];
		if (at === child) {
			return;
		}
		if (at && at === wanted[i + 1] || child.parentNode !== shown) {
			shown.insertBefore(child, at ?? null);
			return;
		}
		// the element at this place belongs further down: it is moved, `child` stays if it is the next one
		while (shown.childNodes[i] !== child) {
			shown.appendChild(shown.childNodes[i]);
		}
	});
}
