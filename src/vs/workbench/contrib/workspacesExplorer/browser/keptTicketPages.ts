/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, getActiveElement, getWindow, isAncestor, isHTMLElement } from '../../../../base/browser/dom.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';

/*
 * UI-264: every open ticket tab keeps its own page. An editor group has one editor pane for all its tabs and takes it out
 * of the window when a tab of another kind is shown; the page was therefore drawn anew each time and a sound stopped.
 * The pages now stand in a layer of the group itself, over the place of the pane (`anchor`): leaving a tab only hides its
 * page. A page goes away with its tab.
 */

export interface IKeptPage extends IDisposable {
	/** The page came on the screen or left it: nothing works for a page that is not seen (a run of its ticket goes on). */
	setPageShown(isShown: boolean): void;
	layoutPage(): void;
	/** Something would be lost with the page: a run started on it, a text being edited, a sound. */
	readonly isPageBusy: boolean;
}

interface IKept<T extends IKeptPage> {
	readonly input: EditorInput;
	readonly page: T;
	readonly slot: HTMLElement;
	readonly store: DisposableStore;
	/** Where the parts of the page are scrolled to: lost when an element is hidden or moved. */
	readonly scrolled: Map<HTMLElement, { top: number; left: number }>;
	lastFocus?: HTMLElement;
	anchor?: HTMLElement;
	shownAt: number;
}

/** Hidden pages of one editor group; above it the page left longest ago goes (its place is remembered). */
export const MAX_HIDDEN_TICKET_PAGES = 12;

/** The hidden pages to give up: those left longest ago, never a busy one. */
export function pagesToGiveUp<T extends { readonly shownAt: number }>(hidden: readonly T[], isBusy: (page: T) => boolean, max = MAX_HIDDEN_TICKET_PAGES): T[] {
	return [...hidden].sort((a, b) => b.shownAt - a.shownAt).slice(max).filter(page => !isBusy(page));
}

export class KeptTicketPages<T extends IKeptPage> extends Disposable {

	private static readonly ofGroup = new WeakMap<IEditorGroup, KeptTicketPages<IKeptPage>>();

	/** The pages of an editor group. All callers of a group keep the same class of page. */
	static of<T extends IKeptPage>(group: IEditorGroup): KeptTicketPages<T> {
		let pages = KeptTicketPages.ofGroup.get(group);
		if (!pages) {
			pages = new KeptTicketPages<IKeptPage>(group);
			KeptTicketPages.ofGroup.set(group, pages);
		}
		return pages as KeptTicketPages<T>;
	}

	private readonly kept: IKept<T>[] = [];
	private shown: IKept<T> | undefined;
	private count = 0;

	private constructor(group: IEditorGroup) {
		super();
		this._register(group.onDidCloseEditor(e => {
			for (const k of this.kept.filter(k => k.input === e.editor)) {
				this.remove(k);
			}
		}));
		this._register(group.onWillDispose(() => {
			KeptTicketPages.ofGroup.delete(group);
			this.dispose();
		}));
		this._register(toDisposable(() => [...this.kept].forEach(k => this.remove(k))));
	}

	/** Shows the page of `input` over `anchor`; `create` draws it into its slot when the tab has none yet. */
	show(input: EditorInput, anchor: HTMLElement, create: (slot: HTMLElement) => T): { readonly page: T; readonly isNew: boolean } {
		let kept = this.kept.find(k => k.input === input) ?? this.kept.find(k => k.input.matches(input));
		if (this.shown && this.shown !== kept) {
			this.hide(this.shown.page);
		}
		const isNew = !kept;
		if (!kept) {
			const slot = $('div.kept-ticket-page');
			// (over the pane, which the group puts back behind the pages: a workflow editor has a background)
			slot.style.cssText = 'position: absolute; overflow: hidden; z-index: 1;';
			// (beside the pane, not in it: the group takes the pane out of the window)
			(this.paneOf(anchor)?.parentElement ?? anchor).appendChild(slot);
			const store = new DisposableStore();
			const scrolled: IKept<T>['scrolled'] = new Map();
			kept = { input, page: store.add(create(slot)), slot, store, scrolled, shownAt: 0 };
			const mine = kept;
			store.add(addDisposableListener(slot, 'scroll', e => {
				const el = e.target;
				if (isHTMLElement(el) && this.shown === mine && el.clientHeight) {
					scrolled.set(el, { top: el.scrollTop, left: el.scrollLeft });
				}
			}, true));
			store.add(addDisposableListener(slot, 'focusin', e => { mine.lastFocus = isHTMLElement(e.target) ? e.target : undefined; }));
			this.kept.push(kept);
		}
		kept.shownAt = ++this.count;
		kept.anchor = anchor;
		this.shown = kept;
		kept.slot.style.display = '';
		this.layout();
		this.putScrolled(kept);
		kept.page.setPageShown(true);
		for (const k of pagesToGiveUp(this.kept.filter(k => k !== kept), k => k.page.isPageBusy)) {
			this.remove(k);
		}
		return { page: kept.page, isNew };
	}

	/** Its tab is not the active one any more. */
	hide(page: T): void {
		const kept = this.shown;
		if (!kept || kept.page !== page) {
			return;
		}
		for (const el of kept.scrolled.keys()) {
			if (!el.isConnected) {
				kept.scrolled.delete(el);
			} else if (el.clientHeight) {
				kept.scrolled.set(el, { top: el.scrollTop, left: el.scrollLeft });
			}
		}
		page.setPageShown(false);
		this.shown = undefined;
		kept.anchor = undefined;
		kept.slot.style.display = 'none';
	}

	/** Puts the shown page over its anchor. */
	layout(): void {
		const { slot, anchor, page } = this.shown ?? {};
		const base = slot?.offsetParent ?? slot?.parentElement;
		if (!this.shown || !slot || !anchor || !base) {
			return;
		}
		const at = anchor.getBoundingClientRect(), from = base.getBoundingClientRect();
		if (!at.width || !at.height) {
			return; // (the group is not on the screen)
		}
		const box = { top: `${at.top - from.top - base.clientTop}px`, left: `${at.left - from.left - base.clientLeft}px`, width: `${at.width}px`, height: `${at.height}px` };
		if (slot.style.top !== box.top || slot.style.left !== box.left || slot.style.width !== box.width || slot.style.height !== box.height) {
			Object.assign(slot.style, box);
			page?.layoutPage();
		}
		this.putScrolled(this.shown);
	}

	/** The keyboard goes back to the text box it was in. */
	focus(page: T): void {
		const kept = this.shown;
		const el = kept?.lastFocus;
		if (kept?.page === page && el?.isConnected && isAncestor(el, kept.slot) && getActiveElement() !== el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {
			el.focus({ preventScroll: true });
		}
	}

	private paneOf(anchor: HTMLElement): HTMLElement | undefined {
		for (let el: HTMLElement | null = anchor; el; el = el.parentElement) {
			if (el.classList.contains('editor-instance')) {
				return el;
			}
		}
		return undefined;
	}

	private putScrolled(kept: IKept<T>): void {
		for (const [el, { top, left }] of kept.scrolled) {
			if (el.isConnected && el.clientHeight && (el.scrollTop !== top || el.scrollLeft !== left)) {
				el.scrollTop = top;
				el.scrollLeft = left;
			}
		}
	}

	private remove(kept: IKept<T>): void {
		if (this.shown === kept) {
			this.hide(kept.page);
		}
		const i = this.kept.indexOf(kept);
		if (i >= 0) {
			this.kept.splice(i, 1);
		}
		kept.store.dispose();
		kept.scrolled.clear();
		kept.slot.remove();
	}
}

/** Follows the size of an element: the page over it gets the same one. */
export function followAnchor(anchor: HTMLElement, onChange: () => void): IDisposable {
	const observer = new (getWindow(anchor).ResizeObserver)(onChange);
	observer.observe(anchor);
	return toDisposable(() => observer.disconnect());
}
