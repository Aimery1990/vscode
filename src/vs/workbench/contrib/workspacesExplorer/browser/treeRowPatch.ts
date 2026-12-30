/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-265: how the Workspaces tree takes over a change. The tree on screen is compared with the wanted one by keys: a node
 * that is wanted as it is stays the same element, a changed one is changed inside itself (so a drag, a pressed mouse
 * button, the keyboard focus and the pointer on it survive), only new ones are put in and only gone ones are taken out.
 */

/** The key of a node among its siblings. */
export const SYNC_KEY = 'data-sync-key';
/** A node that only holds others: it stays, and its children are compared. */
export const SYNC_CONTAINER = 'data-sync-container';
/** What a node shows: equal means nothing to do. */
export const VISUAL_SIG = 'data-visual-sig';
/** What the event handlers of a node depend on: only with an equal one a node can be changed inside itself. */
export const KEEP_SIG = 'data-keep-sig';
/** The opacity of a row that is not being dragged. */
export const REST_OPACITY = 'data-rest-opacity';
/** A row that is being dragged. */
export const DRAGGING = 'data-dragging';
/** An element whose handlers belong to what it shows: it is replaced when that changes. */
export const OWN_HANDLERS = 'data-own-handlers';

const kindOf = (el: Element) => `${el.tagName}.${el.classList.item(0) ?? ''}`;

function syncAttributes(live: Element, wanted: Element): void {
	for (const { name } of Array.from(live.attributes)) {
		if (!wanted.hasAttribute(name)) {
			live.removeAttribute(name);
		}
	}
	for (const { name, value } of Array.from(wanted.attributes)) {
		if (live.getAttribute(name) !== value) {
			live.setAttribute(name, value);
		}
	}
}

/** Whether a node can be changed into the wanted one and keep its handlers. */
function canBecome(live: ChildNode, want: ChildNode): boolean {
	if (live.nodeType !== want.nodeType) {
		return false;
	}
	if (live.nodeType !== 1) {
		return true;
	}
	const [a, b] = [live as Element, want as Element];
	return a.hasAttribute(OWN_HANDLERS) || b.hasAttribute(OWN_HANDLERS) ? a.isEqualNode(b) : kindOf(a) === kindOf(b);
}

/** Makes the content of `live` that of `wanted`; every element that can stay stays, with its handlers. */
export function patchContent(live: Element, wanted: Element): void {
	let at: ChildNode | null = live.firstChild;
	const drop = (from: ChildNode | null, to: ChildNode | null) => {
		while (from && from !== to) {
			const next: ChildNode | null = from.nextSibling;
			from.remove();
			from = next;
		}
	};
	for (const want of Array.from(wanted.childNodes)) {
		let stays = at;
		while (stays && !canBecome(stays, want)) {
			stays = stays.nextSibling;
		}
		if (!stays) {
			live.insertBefore(want, at);
			continue;
		}
		drop(at, stays);
		if (!stays.isEqualNode(want)) {
			if (want.nodeType === 1) {
				syncAttributes(stays as Element, want as Element);
				patchContent(stays as Element, want as Element);
			} else {
				stays.nodeValue = want.nodeValue;
			}
		}
		at = stays.nextSibling;
	}
	drop(at, null);
}

/** Changes a row inside itself; false when its handlers depend on something that has changed. */
export function patchNode(live: HTMLElement, wanted: HTMLElement): boolean {
	const keep = live.getAttribute(KEEP_SIG);
	if (keep === null || keep !== wanted.getAttribute(KEEP_SIG)) {
		return false;
	}
	const rest = wanted.getAttribute(REST_OPACITY);
	if (rest !== null) {
		live.setAttribute(REST_OPACITY, rest);
		if (!live.hasAttribute(DRAGGING)) {
			live.style.opacity = rest;
		}
	}
	if (live.title !== wanted.title) {
		live.title = wanted.title;
	}
	patchContent(live, wanted);
	live.setAttribute(VISUAL_SIG, wanted.getAttribute(VISUAL_SIG) ?? '');
	return true;
}

/** Moving an element in the document resets the scroll position of everything in it. */
function insertKeepingScroll(parent: HTMLElement, node: HTMLElement, before: Element | null): void {
	const scrolled: [Element, number][] = [];
	const note = (el: Element) => {
		if (el.scrollTop) {
			scrolled.push([el, el.scrollTop]);
		}
		Array.from(el.children).forEach(note);
	};
	if (node.isConnected) {
		note(node);
	}
	parent.insertBefore(node, before);
	for (const [el, top] of scrolled) {
		el.scrollTop = top;
	}
}

/** The indexes of a longest rising run: these stay where they are, the others are moved. */
export function longestRising(values: readonly number[]): Set<number> {
	const [tails, before]: [number[], number[]] = [[], []];
	values.forEach((v, i) => {
		let [lo, hi] = [0, tails.length];
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (values[tails[mid]] < v) { lo = mid + 1; } else { hi = mid; }
		}
		before[i] = lo ? tails[lo - 1] : -1;
		tails[lo] = i;
	});
	const result = new Set<number>();
	for (let i = tails.at(-1) ?? -1; i >= 0; i = before[i]) {
		result.add(i);
	}
	return result;
}

/**
 * Makes the children of `live` those of `wanted`. `onStay(live, wanted)`: this element stays (as it is, or changed inside
 * itself) and stands for the wanted one from now on.
 */
export function reconcileChildren(live: HTMLElement, wanted: HTMLElement, onStay: (live: HTMLElement, wanted: HTMLElement) => void): void {
	const want = Array.from(wanted.children) as HTMLElement[];
	const keys = new Set(want.map(n => n.getAttribute(SYNC_KEY)).filter(k => !!k));
	const had = new Map<string, HTMLElement>();
	for (const child of Array.from(live.children) as HTMLElement[]) {
		const key = child.getAttribute(SYNC_KEY);
		if (!key || !keys.has(key) || had.has(key)) {
			child.remove();
		} else {
			had.set(key, child);
		}
	}
	const place = new Map(Array.from(live.children).map((el, i) => [el, i] as const));
	const next = want.map(node => {
		const existing = had.get(node.getAttribute(SYNC_KEY) ?? '');
		if (!existing) {
			return node;
		}
		if (node.getAttribute(SYNC_CONTAINER) === '1') {
			reconcileChildren(existing, node, onStay);
			return existing;
		}
		const sig = existing.getAttribute(VISUAL_SIG);
		if (sig !== null && sig === node.getAttribute(VISUAL_SIG) || patchNode(existing, node)) {
			onStay(existing, node);
			return existing;
		}
		place.delete(existing);
		existing.replaceWith(node);
		return node;
	});
	const staying = next.filter(n => place.has(n));
	const rising = longestRising(staying.map(n => place.get(n)!));
	const fixed = new Set(staying.filter((_n, i) => rising.has(i)));
	for (let i = next.length - 1, after: Element | null = null; i >= 0; after = next[i--]) {
		if (!fixed.has(next[i]) && (next[i].parentElement !== live || next[i].nextElementSibling !== after)) {
			insertKeepingScroll(live, next[i], after);
		}
	}
}
