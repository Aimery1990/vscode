/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-265: a part of the canvas that is drawn anew in the background is compared with the one that is shown: the shown
 * elements stay (with the mouse, the cursor and the selected text in them) and only what differs is put right.
 */

/** Elements nobody can use (no clicks, no text to type): they may come and go inside an element that stays. */
const COMES_AND_GOES = 'capsule-run-icon';
/** Classes of the moment, set by the mouse. */
const OF_THE_MOMENT = ['hovered'];

const isElement = (n: Node): n is Element => n.nodeType === 1;

function goesAlone(node: Node | undefined): boolean {
	return !!node && isElement(node) && node.classList.contains(COMES_AND_GOES);
}

/** The pairs (shown, new) of a tree with the same build; undefined when it is built differently. */
function pairsOf(shown: Node, next: Node, pairs: [Node, Node][], changes: (() => void)[]): boolean {
	if (shown.nodeType !== next.nodeType || shown.nodeName !== next.nodeName) {
		return false;
	}
	pairs.push([shown, next]);
	const own = [...shown.childNodes], other = [...next.childNodes];
	let i = 0;
	for (const child of other) {
		while (goesAlone(own[i]) && !goesAlone(child)) {
			const gone = own[i++];
			changes.push(() => gone.remove());
		}
		if (goesAlone(child) && !goesAlone(own[i])) {
			const at = own[i];
			changes.push(() => shown.insertBefore(child, at ?? null));
			continue;
		}
		if (!own[i] || !pairsOf(own[i], child, pairs, changes)) {
			return false;
		}
		i++;
	}
	for (; i < own.length; i++) {
		const gone = own[i];
		if (!goesAlone(gone)) {
			return false;
		}
		changes.push(() => gone.remove());
	}
	return true;
}

/** Makes `shown` look like `next` without replacing any element. False (and nothing done): it is built differently. */
export function takeOverLook(shown: Element, next: Element): boolean {
	return takeOverAll([[shown, next]]);
}

/** {@link takeOverLook} for several elements that belong together: all of them or none. */
export function takeOverAll(elements: readonly (readonly [Element, Element])[]): boolean {
	const pairs: [Node, Node][] = [], changes: (() => void)[] = [];
	if (!elements.every(([shown, next]) => pairsOf(shown, next, pairs, changes))) {
		return false;
	}
	for (const [own, other] of pairs) {
		if (!isElement(own) || !isElement(other)) {
			if (own.nodeValue !== other.nodeValue) {
				own.nodeValue = other.nodeValue;
			}
			continue;
		}
		const moment = OF_THE_MOMENT.filter(c => own.classList.contains(c));
		for (const { name } of [...own.attributes]) {
			if (!other.hasAttribute(name)) {
				own.removeAttribute(name);
			}
		}
		for (const { name, value } of [...other.attributes]) {
			const wanted = name === 'class' && moment.length ? [value, ...moment].join(' ') : value;
			if (own.getAttribute(name) !== wanted) {
				own.setAttribute(name, wanted);
			}
		}
	}
	changes.forEach(change => change());
	return true;
}

/** Puts `elements` into `parent` in this order; `before` are those that were there: the ones not needed go, the others are moved only when they have to. */
export function placeKept(parent: Element, before: readonly Element[], elements: readonly Element[]): void {
	const wanted = new Set(elements);
	before.filter(e => !wanted.has(e)).forEach(e => e.remove());
	const there = before.filter(e => wanted.has(e) && e.parentElement === parent);
	let next = 0;
	for (const element of elements) {
		if (element === there[next]) {
			next++;
			continue;
		}
		const at = there.indexOf(element);
		if (at >= 0) {
			there.splice(at, 1);
		}
		parent.insertBefore(element, there[next] ?? null);
	}
}

type Field = HTMLInputElement | HTMLTextAreaElement;

/** Draws the content of `parent` anew and puts back where the person is: the scrolled places, the box with the cursor and what is typed in it. */
export function drawInPlace(parent: HTMLElement, draw: () => void): void {
	const all = () => {
		// eslint-disable-next-line no-restricted-syntax
		return [...parent.querySelectorAll<HTMLElement>('*')];
	};
	const kind = (e: Element) => `${e.nodeName}.${e.classList.item(0) ?? ''}`;
	/** The n-th element of its kind. */
	const placeOf = (e: Element, list: Element[]) => ({ kind: kind(e), n: list.filter(o => kind(o) === kind(e)).indexOf(e) });
	const list = all();
	const scrolled = [parent, ...list].filter(e => e.scrollTop || e.scrollLeft).map(e => ({ place: e === parent ? undefined : placeOf(e, list), top: e.scrollTop, left: e.scrollLeft }));
	const active = parent.ownerDocument.activeElement;
	const field = active && active !== parent && parent.contains(active) ? active as Field : undefined;
	const focus = field && { place: placeOf(field, list), value: field.value, start: field.selectionStart, end: field.selectionEnd };
	draw();
	const now = all();
	const find = (p: { kind: string; n: number } | undefined) => p ? now.filter(e => kind(e) === p.kind)[p.n] : parent;
	for (const s of scrolled) {
		const e = find(s.place);
		if (e) {
			e.scrollTop = s.top;
			e.scrollLeft = s.left;
		}
	}
	const target = focus && find(focus.place) as Field | undefined;
	if (focus && target) {
		if (typeof focus.value === 'string' && target.value !== focus.value && target.nodeName !== 'SELECT') {
			target.value = focus.value;
		}
		target.focus({ preventScroll: true });
		if (typeof focus.start === 'number') {
			target.setSelectionRange(focus.start, focus.end);
		}
	}
}
