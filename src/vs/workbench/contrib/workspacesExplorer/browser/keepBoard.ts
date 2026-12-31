/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isHTMLElement } from '../../../../base/browser/dom.js';

/** Classes of the moment, set by the mouse. */
const OF_THE_MOMENT = ['dragging', 'drop-target'];

/** What an element is about: a ticket, a column, a group, a record..., else its kind. */
function keyOf(node: Node): string {
	return isHTMLElement(node) ? `${node.nodeName}|${node.classList.item(0) ?? ''}|${subjectOf(node) ?? ''}` : node.nodeName;
}

function subjectOf({ dataset: d }: HTMLElement): string | undefined {
	return d.keep ?? d.key ?? d.ticketId ?? d.status ?? d.category ?? d.recordId ?? d.moduleId ?? d.workspace ?? d.id ?? d.template;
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
	if (shown.nodeName === 'INPUT') {
		const box = shown as HTMLInputElement, other = next as HTMLInputElement;
		// the box with the cursor holds what the person is typing
		if (box.value !== other.value && shown.ownerDocument.activeElement !== shown) {
			box.value = other.value;
		}
		box.checked = other.checked;
		box.indeterminate = other.indeterminate;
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
	// what is in the right order among each other is not touched: moving an element ends its focus and its scrolled place
	const at = new Map([...shown.childNodes].map((child, i): [Node, number] => [child, i]));
	const stay = new Set(inOrder(wanted.filter(child => at.has(child)), child => at.get(child)!));
	let before: Node | null = null;
	for (const child of wanted.reverse()) {
		if (!stay.has(child)) {
			shown.insertBefore(child, before);
		}
		before = child;
	}
}

/** The most items whose places already rise from one to the next. */
function inOrder<T>(items: readonly T[], place: (item: T) => number): T[] {
	const ends: { readonly item: T; readonly previous: unknown }[] = [];
	for (const item of items) {
		let low = 0, high = ends.length;
		while (low < high) {
			const middle = (low + high) >> 1;
			if (place(ends[middle].item) < place(item)) {
				low = middle + 1;
			} else {
				high = middle;
			}
		}
		ends[low] = { item, previous: ends[low - 1] };
	}
	const result: T[] = [];
	for (let end = ends.at(-1); end; end = end.previous as typeof end | undefined) {
		result.push(end.item);
	}
	return result;
}

const HANDLERS = ['onclick', 'oncontextmenu', 'onkeydown', 'onchange', 'oninput', 'ondragstart', 'ondragend'] as const;

/**
 * UI-265: draws the content of `parent` anew without replacing what stays the same: `draw` gets an empty element that is not
 * on screen. What is shown does the new things when it is clicked. Returns the element that is on screen for a drawn one.
 */
export function drawKeeping(parent: HTMLElement, draw: (next: HTMLElement) => void): <T extends HTMLElement>(drawn: T) => T {
	const next = parent.cloneNode(false) as HTMLElement;
	draw(next);
	const putBack = holdPlace(parent), focused = parent.ownerDocument.activeElement;
	const onScreen = new Map<HTMLElement, HTMLElement>();
	const take = <K extends typeof HANDLERS[number]>(shown: HTMLElement, drawn: HTMLElement, handler: K) => { shown[handler] = drawn[handler]; };
	takeOverTree(parent, next, (shown, drawn) => {
		onScreen.set(drawn, shown);
		if (drawn !== next) {
			HANDLERS.forEach(handler => take(shown, drawn, handler));
		}
	});
	putBack();
	if (focused && isHTMLElement(focused) && parent.contains(focused) && parent.ownerDocument.activeElement !== focused) {
		focused.focus({ preventScroll: true }); // its row went to another place
	}
	return <T extends HTMLElement>(drawn: T) => (onScreen.get(drawn) ?? drawn) as T;
}

/** Whoever has scrolled down goes on to see the same rows, also when others came or went above them. */
function holdPlace(parent: HTMLElement): () => void {
	let scroller: HTMLElement | null = parent;
	while (scroller && !scroller.scrollTop) {
		scroller = scroller.parentElement;
	}
	if (!scroller) {
		return () => { };
	}
	const box = scroller, view = box.getBoundingClientRect(), seen = new Map<HTMLElement, number>();
	const visit = (element: Element) => {
		const rect = element.getBoundingClientRect();
		if (!isHTMLElement(element) || rect.bottom <= view.top || rect.top >= view.bottom) {
			return;
		}
		if (subjectOf(element) !== undefined) {
			seen.set(element, rect.top);
		}
		[...element.children].forEach(visit);
	};
	visit(parent);
	box.style.setProperty('overflow-anchor', 'none');
	return () => {
		// a row that itself went to another place says nothing: as far as most of them have moved
		const moved = new Map<number, number>();
		seen.forEach((top, element) => {
			if (element.isConnected) {
				const by = Math.round(element.getBoundingClientRect().top - top);
				moved.set(by, (moved.get(by) ?? 0) + 1);
			}
		});
		const [by] = [...moved].sort((a, b) => b[1] - a[1])[0] ?? [0];
		if (by) {
			box.scrollTop += by;
		}
	};
}
