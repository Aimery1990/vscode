/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isHTMLElement, isHTMLInputElement, isHTMLTextAreaElement } from '../../../../base/browser/dom.js';
import { stringHash } from '../../../../base/common/hash.js';
import { equals } from '../../../../base/common/objects.js';

/*
 * UI-264: a ticket page is not drawn anew when its data changes. The new page is built beside the old one, and only the
 * cards and rows that were built differently take the place of the old ones; everything else stays the same element.
 */

/** How a part of the page was built (its own changes since then, e.g. a filled card, do not count). */
interface IBuilt {
	readonly key: string;
	readonly sign: string;
	/** Has cards or rows inside, which are compared one by one; `attributes` are its own. */
	readonly isGroup: boolean;
	readonly attributes: ReadonlyMap<string, string>;
	/** What the card holds besides its elements. */
	readonly data?: string;
}

const built = new WeakMap<Element, IBuilt>();

export interface IPagePatchHost {
	/** The data behind a card (its value and settings) in the page's memory, as text. */
	dataOf(card: HTMLElement): string | undefined;
	/** In use now (it plays, runs, or the user types in it): not replaced. */
	isBusy(old: HTMLElement): boolean;
	/** Must be drawn anew even when it was built the same way (e.g. an edit box is open in it). */
	isStale(old: HTMLElement): boolean;
	/** The card saved its present data itself and shows it: that alone is no reason to draw it anew. */
	showsOwnSave(old: HTMLElement): boolean;
	/** `old` left the page. */
	onRemoved(old: HTMLElement): void;
}

export interface IPagePatch {
	readonly added: HTMLElement[];
	/** Changed, but in use: to be done later. */
	readonly putOff: HTMLElement[];
	/** The old element that stays for a newly built one. */
	readonly kept: Map<HTMLElement, HTMLElement>;
}

const isCard = (el: HTMLElement) => el.classList.contains('section-card');
const isGroupName = (el: HTMLElement) => el.classList.contains('sidebar');

/** The name of a part, the same after it was built anew. */
export function partName(el: HTMLElement): string {
	return el.getAttribute('data-component-id') || el.getAttribute('data-field-id') || el.getAttribute('data-field-key') || el.id || `${el.tagName}.${el.classList.item(0) ?? ''}`;
}

const attributesOf = (el: Element) => new Map([...el.attributes].map(a => [a.name, a.value]));

/** The texts of the boxes are not in the markup. */
function boxValues(el: Element): string {
	let text = '';
	for (const child of el.children) {
		if (isHTMLInputElement(child) || isHTMLTextAreaElement(child) || child.tagName === 'SELECT') {
			text += `\n${(child as HTMLInputElement).value}${(child as HTMLInputElement).checked}`;
		}
		text += boxValues(child);
	}
	return text;
}

function hasCards(el: HTMLElement): boolean {
	for (const child of el.children) {
		if (isHTMLElement(child) && (isCard(child) || isGroupName(child) || hasCards(child))) {
			return true;
		}
	}
	return false;
}

/** Remembers how the parts of a page were built. To be called before anything is filled in or put on the screen. */
export function rememberBuilt(content: Iterable<Node | string>, dataOf: (card: HTMLElement) => string | undefined): void {
	const names = new Map<string, number>();
	for (const el of content) {
		if (!isHTMLElement(el)) {
			continue;
		}
		const name = partName(el);
		const n = names.get(name) ?? 0;
		names.set(name, n + 1);
		const isGroup = !isCard(el) && (isGroupName(el) || hasCards(el));
		const text = isGroup ? '' : el.outerHTML + boxValues(el);
		built.set(el, { key: `${name} ${n}`, sign: `${text.length} ${stringHash(text, 0)} ${stringHash(text, 7)}`, isGroup, attributes: attributesOf(el), data: isGroup ? undefined : dataOf(el) });
		if (isGroup) {
			rememberBuilt(el.children, dataOf);
		}
	}
}

/** Puts what changed into `parent`; `content` was built and remembered. */
export function patchPage(parent: HTMLElement, content: Iterable<Node | string>, host: IPagePatchHost): IPagePatch {
	const patch: IPagePatch = { added: [], putOff: [], kept: new Map() };
	patchChildren(parent, content, host, patch);
	return patch;
}

function patchChildren(parent: HTMLElement, content: Iterable<Node | string>, host: IPagePatchHost, patch: IPagePatch): void {
	const old = new Map<string, HTMLElement>();
	for (const el of parent.children) {
		const was = built.get(el);
		if (was && isHTMLElement(el)) {
			old.set(was.key, el);
		}
	}
	const next: HTMLElement[] = [];
	for (const fresh of content) {
		const now = isHTMLElement(fresh) ? built.get(fresh) : undefined;
		if (!now || !isHTMLElement(fresh)) {
			continue; // (white space between the parts)
		}
		const el = old.get(now.key);
		const was = el && built.get(el);
		if (!el || !was || was.isGroup !== now.isGroup || el.tagName !== fresh.tagName) {
			next.push(fresh);
			patch.added.push(fresh);
			continue;
		}
		if (now.isGroup) {
			putAttributes(el, was.attributes, now.attributes);
			built.set(el, now);
			patchChildren(el, fresh.children, host, patch);
		} else {
			const isStale = host.isStale(el);
			const data = host.dataOf(el);
			const isShown = data !== was.data && data !== undefined && data === now.data && host.showsOwnSave(el);
			if (isStale || !isShown && (was.sign !== now.sign || was.data !== now.data || data !== was.data)) {
				if (isStale || !host.isBusy(el)) {
					next.push(fresh);
					patch.added.push(fresh);
					continue;
				}
				patch.putOff.push(el);
			}
		}
		old.delete(now.key);
		next.push(el);
		patch.kept.set(fresh, el);
	}
	const stays = new Set(next);
	for (const el of [...parent.children]) {
		if (built.has(el) && isHTMLElement(el) && !stays.has(el)) {
			host.onRemoved(el);
			el.remove();
		}
	}
	// (an element that stays is moved only when the order is another one: a moved element stops playing)
	let at = firstBuilt(parent.firstElementChild);
	let last: HTMLElement | undefined;
	for (const el of next) {
		if (el === at) {
			at = firstBuilt(at.nextElementSibling);
		} else if (at) {
			parent.insertBefore(el, at);
		} else if (last) {
			last.after(el);
		} else {
			parent.appendChild(el);
		}
		last = el;
	}
}

/** The next part that belongs to the built page (others were added to it later, e.g. the Board). */
function firstBuilt(el: Element | null): HTMLElement | undefined {
	for (; el; el = el.nextElementSibling) {
		if (built.has(el) && isHTMLElement(el)) {
			return el;
		}
	}
	return undefined;
}

/** Only what was built differently: a class or style set later stays. */
function putAttributes(el: HTMLElement, was: ReadonlyMap<string, string>, now: ReadonlyMap<string, string>): void {
	for (const [name, value] of now) {
		if (was.get(name) === value) {
			continue;
		}
		if (name === 'class') {
			const before = new Set((was.get(name) ?? '').split(/\s+/)), after = new Set(value.split(/\s+/));
			el.classList.remove(...[...before].filter(c => c && !after.has(c)));
			el.classList.add(...[...after].filter(c => c && !before.has(c)));
		} else {
			el.setAttribute(name, value);
		}
	}
	for (const name of was.keys()) {
		if (!now.has(name)) {
			el.removeAttribute(name);
		}
	}
}

type Plain = Record<string, unknown>;
const isPlain = (v: unknown): v is Plain => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/**
 * Gives `old` the content of `next` and returns it, so what holds `old` (the handlers of a card that stays) sees and
 * saves the present data. An entry of a list is recognized by its `id`. What is no plain data is taken as it is.
 */
export function takeOver<T>(old: T | undefined, next: T): T;
export function takeOver(old: unknown, next: unknown): unknown {
	if (old === next) {
		return old;
	}
	if (Array.isArray(old) && Array.isArray(next)) {
		const idOf = (v: unknown) => isPlain(v) && typeof v.id === 'string' ? v.id : undefined;
		const byId = new Map(old.map(v => [idOf(v), v]));
		const items = next.map((v, i) => {
			const id = idOf(v);
			return id !== undefined ? takeOver(byId.get(id), v) : idOf(old[i]) === undefined ? takeOver(old[i], v) : v;
		});
		old.splice(0, old.length, ...items);
		return old;
	}
	if (isPlain(old) && isPlain(next)) {
		for (const key of Object.keys(old)) {
			if (!Object.prototype.hasOwnProperty.call(next, key)) {
				delete old[key];
			}
		}
		for (const key of Object.keys(next)) {
			old[key] = takeOver(old[key], next[key]);
		}
		return old;
	}
	return equals(old, next) ? old : next;
}
