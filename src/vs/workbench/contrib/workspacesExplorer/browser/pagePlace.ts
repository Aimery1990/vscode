/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { getWindow } from '../../../../base/browser/dom.js';
import { Disposable, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';

/*
 * UI-224: where a ticket page stands. The page is drawn first and its cards fill up later (an AI Agent card reads its
 * log), so a height in pixels alone is not enough: while the page is still short it cannot be reached, and it is another
 * card once a card above has changed. The place is therefore the card at the top edge and how far it is scrolled in, and
 * it is held while the page grows, until the user scrolls.
 */

export interface IPagePlace {
	readonly top: number;
	/** The card at the top edge of the page; undefined: above the first card. */
	readonly card?: string;
	/** How many pixels of the card are above the top edge. */
	readonly into?: number;
}

/** The page is held this long: by then the logs of its cards were read, also on a busy computer. */
const HOLD_MS = 20_000;
/** What stays visible of a card that got shorter than the place in it. */
const LEFT_OF_CARD = 40;

export function placeToText(place: IPagePlace): string {
	return JSON.stringify(place);
}

/** Also reads what was saved before UI-224: a number. */
export function placeFromText(text: string | undefined): IPagePlace | undefined {
	try {
		const v: unknown = JSON.parse(text ?? '');
		const { top, card, into } = (typeof v === 'number' ? { top: v } : v ?? {}) as Partial<IPagePlace>;
		return typeof top === 'number' && top >= 0 ? { top, ...(typeof card === 'string' && typeof into === 'number' ? { card, into } : {}) } : undefined;
	} catch {
		return undefined;
	}
}

/** `cards`: the cards of the page with a name that is the same after it was drawn anew. */
export function placeOf(page: HTMLElement, cards: ReadonlyMap<string, HTMLElement>): IPagePlace {
	const edge = page.getBoundingClientRect().top;
	const top = page.scrollTop;
	for (const [card, el] of cards) {
		const r = el.getBoundingClientRect();
		if (r.height && r.top <= edge && r.bottom > edge) {
			return { top, card, into: edge - r.top };
		}
	}
	return { top };
}

/** Puts a page back to a place and holds it there while its cards are being filled. */
export class PagePlaceHolder extends Disposable {
	private readonly hold = this._register(new MutableDisposable<IDisposable>());
	private place: IPagePlace | undefined;
	private set = -1;

	constructor(private readonly page: HTMLElement, private readonly cards: () => ReadonlyMap<string, HTMLElement>) {
		super();
	}

	/** The page is not yet where it was left, so where it stands now must not be saved. */
	get holding(): boolean {
		return !!this.hold.value;
	}

	/** The page was drawn anew. */
	restore(place: IPagePlace): void {
		this.place = place;
		const win = getWindow(this.page);
		const observer = new win.ResizeObserver(() => this.put());
		observer.observe(this.page);
		for (const el of this.page.children) {
			observer.observe(el);
		}
		const timer = win.setTimeout(() => this.release(), HOLD_MS);
		this.hold.value = toDisposable(() => {
			observer.disconnect();
			win.clearTimeout(timer);
		});
		this.put();
	}

	/** The user scrolls, or the page goes away. */
	release(): void {
		this.hold.clear();
		this.place = undefined;
	}

	/** The page was scrolled. True: by something else than this (a link to a card, a search), so the place is given up. */
	scrolled(): boolean {
		if (!this.holding) {
			return true;
		}
		const { scrollTop, scrollHeight, clientHeight } = this.page;
		// (at the end of the page: it got shorter, or is not long enough yet)
		if (Math.abs(scrollTop - this.set) <= 2 || Math.abs(scrollTop - this.target()) <= 2 || scrollTop >= scrollHeight - clientHeight - 2) {
			return false;
		}
		this.release();
		return true;
	}

	/** Again: something was drawn. */
	put(): void {
		if (!this.holding || !this.page.clientHeight) {
			return;
		}
		const to = this.target();
		if (Math.abs(this.page.scrollTop - to) > 1) {
			this.page.scrollTop = to;
		}
		this.set = this.page.scrollTop;
	}

	private target(): number {
		const { top = 0, card, into = 0 } = this.place ?? {};
		const r = card === undefined ? undefined : this.cards().get(card)?.getBoundingClientRect();
		return r?.height ? this.page.scrollTop + r.top - this.page.getBoundingClientRect().top + Math.min(into, Math.max(0, r.height - LEFT_OF_CARD)) : top;
	}
}
