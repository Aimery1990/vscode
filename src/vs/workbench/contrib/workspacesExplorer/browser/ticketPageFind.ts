/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/ticketPageFind.css';
import { $, addDisposableListener, append, getActiveElement, getWindow, isHTMLElement, isHTMLInputElement, isHTMLTextAreaElement, reset } from '../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { SimpleFindWidget } from '../../codeEditor/browser/find/simpleFindWidget.js';
import { closedPartNames, FIND_LIMIT, foldText, IFindPlace, keepFind, placesIn } from '../common/ticketPageFind.js';

/*
 * UI-262: find in a ticket page, as a browser does it. Reads the page only: what is found is painted over it (the CSS
 * highlights and a layer of its own), no element of a card is changed. A closed part that has its text on the page is
 * opened by its own button when the user goes to a find in it.
 */

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** Text that is read in one go: a paragraph, a cell, a button; or what is in a text box. */
interface IBlock {
	readonly card: string;
	readonly control?: Control;
	readonly folded: string;
	readonly pieces: readonly { readonly node: Text; readonly from: number }[];
}

interface IFind extends IFindPlace {
	readonly node: Text | Control;
	readonly el: HTMLElement;
	readonly control?: Control;
	/** Inside running text only. */
	readonly range?: Range;
	readonly length: number;
}

/** 'open': on the page; a list: these buttons show it; undefined: not a part the user can open. */
type Way = 'open' | readonly (() => void)[] | undefined;

const INLINE = new Set(['SPAN', 'A', 'B', 'STRONG', 'EM', 'I', 'U', 'S', 'CODE', 'MARK', 'SMALL', 'SUB', 'SUP', 'LABEL', 'ABBR', 'KBD', 'FONT', 'Q', 'CITE', 'VAR', 'SAMP', 'TIME']);
const NO_TEXT = new Set(['STYLE', 'SCRIPT', 'TEMPLATE', 'NOSCRIPT', 'TITLE', 'DESC', 'AUDIO', 'VIDEO']);
/** (never what is typed in a password box) */
const TEXT_INPUTS = new Set(['text', 'search', 'url', 'email', 'number', 'tel', 'date', 'time', 'datetime-local']);
const FRAMES = new Set(['IFRAME', 'WEBVIEW', 'OBJECT', 'EMBED']);

let pages = 0;

/** The first element in `root` that matches. */
export function firstIn(root: Element, match: (el: HTMLElement) => boolean): HTMLElement | undefined {
	for (const child of root.children) {
		const hit = isHTMLElement(child) && match(child) ? child : firstIn(child, match);
		if (hit) {
			return hit;
		}
	}
	return undefined;
}

export interface ITicketPageFindHost {
	readonly root: HTMLElement;
	readonly page: HTMLElement;
	/** The page moves now because the user asked for it. */
	beforeMove(): void;
	/** Shows the Attributes at the right of the page. */
	openAttributes(): void;
}

class TicketFindWidget extends SimpleFindWidget {
	constructor(
		private readonly owner: { search(query: string): boolean; go(previous: boolean): void; closed(): void; where(): { resultIndex: number; resultCount: number } },
		@IContextViewService contextViewService: IContextViewService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IHoverService hoverService: IHoverService,
		@IKeybindingService keybindingService: IKeybindingService,
		@IConfigurationService configurationService: IConfigurationService,
		@IAccessibilityService accessibilityService: IAccessibilityService
	) {
		super({ checkImeCompletionState: true, showResultCount: true, matchesLimit: FIND_LIMIT }, contextViewService, contextKeyService, hoverService, keybindingService, configurationService, accessibilityService);
		this._register(addDisposableListener(this.getFindInputDomNode(), 'keydown', e => {
			if (e.key === 'Enter' && !e.isComposing) {
				e.preventDefault();
				e.stopPropagation();
				this.find(e.shiftKey);
			}
		}));
	}

	get query(): string {
		return this.inputValue;
	}

	find(previous: boolean): void {
		this.owner.go(previous);
		void this.updateResultCount();
	}

	findFirst(): void { }

	override hide(animated = true): void {
		if (this.isVisible()) {
			super.hide(animated);
			this.owner.closed();
		}
	}

	protected _onInputChanged(): boolean {
		return this.owner.search(this.inputValue);
	}

	protected async _getResultCount(): Promise<{ resultIndex: number; resultCount: number } | undefined> {
		return this.owner.where();
	}

	protected _onFocusTrackerFocus(): void { }
	protected _onFocusTrackerBlur(): void { }
	protected _onFindInputFocusTrackerFocus(): void { }
	protected _onFindInputFocusTrackerBlur(): void { }
}

export class TicketPageFind extends Disposable {
	private readonly widget: TicketFindWidget;
	private readonly names: { readonly all: string; readonly now: string };
	private readonly layer: HTMLElement;
	private readonly boxMark: HTMLElement;
	private readonly wordMark: HTMLElement;
	private readonly cardMark: HTMLElement;
	private readonly note: HTMLElement;
	private readonly refresher = this._register(new RunOnceScheduler(() => this.refresh(), 250));
	/** While the user types, a closed part is opened only when they paused. */
	private readonly shower = this._register(new RunOnceScheduler(() => this.show(this.finds[this.index]), 350));
	private readonly settler = this._register(new RunOnceScheduler(() => this.bring(this.finds[this.index]), 150));
	private readonly cardMarkEnd = this._register(new RunOnceScheduler(() => this.markedCard(undefined), 1600));
	private readonly observer: MutationObserver;
	private isOpen = false;
	private blocks: readonly IBlock[] | undefined;
	private closed: { readonly name: string; open(): void }[] = [];
	private finds: readonly IFind[] = [];
	private index = -1;
	private shownCard: HTMLElement | undefined;
	private focusBefore: HTMLElement | undefined;
	/** How long the last search took, reading the page included (for the checks). */
	lastMs = 0;

	constructor(private readonly host: ITicketPageFindHost, @IInstantiationService instantiationService: IInstantiationService) {
		super();
		const { root, page } = host;
		const n = ++pages;
		this.names = { all: `ticket-find-${n}`, now: `ticket-find-now-${n}` };
		// (each page has names of its own: two tickets side by side do not paint over each other)
		append(root, $('style', undefined, `::highlight(${this.names.all}) { background-color: var(--vscode-editor-findMatchHighlightBackground); }
::highlight(${this.names.now}) { background-color: var(--vscode-editor-findMatchBackground); color: var(--vscode-editor-findMatchForeground, inherit); }`));
		this.boxMark = $('div.ticket-find-box');
		this.wordMark = $('div.ticket-find-word');
		this.cardMark = $('div.ticket-find-card');
		this.layer = append(root, $('div.ticket-find-marks', { 'aria-hidden': 'true' }, this.boxMark, this.wordMark, this.cardMark));
		this.widget = this._register(instantiationService.createInstance(TicketFindWidget, {
			search: query => this.search(query),
			go: previous => this.go(previous),
			closed: () => this.end(),
			where: () => ({ resultIndex: this.index, resultCount: this.finds.length })
		}));
		this.widget.getDomNode().classList.add('ticket-find');
		append(root, this.widget.getDomNode());
		this.note = append(root, $('div.ticket-find-note', { role: 'status' }));
		this.observer = new (getWindow(root).MutationObserver)(() => this.changed());
		this._register(toDisposable(() => { this.observer.disconnect(); this.paint([]); }));
		this._register(addDisposableListener(page, 'input', () => this.changed()));
		this._register(addDisposableListener(root, 'scroll', () => this.placeMarks(), { capture: true, passive: true }));
		this._register(addDisposableListener(page, 'wheel', () => this.settler.cancel(), { passive: true }));
		this._register(addDisposableListener(page, 'keydown', e => {
			const el = e.target;
			if (e.key === 'Escape' && this.isOpen && !e.defaultPrevented && !(isHTMLElement(el) && (isHTMLInputElement(el) || isHTMLTextAreaElement(el)))) {
				this.widget.hide();
			}
		}));
	}

	open(): void {
		const { page, root } = this.host;
		if (!this.isOpen) {
			const active = getActiveElement();
			this.focusBefore = isHTMLElement(active) && page.contains(active) ? active : undefined;
			this.isOpen = true;
			this.blocks = undefined;
			this.observer.observe(page, { childList: true, characterData: true, subtree: true });
			root.classList.add('ticket-find-open');
		}
		this.layout();
		this.widget.reveal();
		if (this.widget.query && !this.finds.length) {
			this.search(this.widget.query);
			void this.widget.updateResultCount();
		}
	}

	/** Another ticket is shown, or none. */
	leave(): void {
		if (this.isOpen) {
			this.focusBefore = undefined;
			this.isOpen = false;
			this.widget.hide(false);
		}
		this.markedCard(undefined);
	}

	layout(): void {
		const { page } = this.host;
		// (the component toolbox may stand at the right of the page)
		const right = Math.max(0, (page.parentElement?.clientWidth ?? 0) - page.offsetLeft - page.offsetWidth);
		this.widget.getDomNode().style.right = `${right + 18}px`;
		this.note.style.right = `${right + 28}px`;
		// the count is always there, also on a narrow page
		this.widget.layout(Number.MAX_SAFE_INTEGER);
		this.placeMarks();
	}

	/** Scrolls to a card and marks it for a moment. */
	toCard(card: HTMLElement): void {
		const { page } = this.host;
		this.host.beforeMove();
		page.scrollTop += card.getBoundingClientRect().top - page.getBoundingClientRect().top - 12;
		this.markedCard(card);
		this.cardMarkEnd.schedule();
	}

	private end(): void {
		const wasOpen = this.isOpen;
		this.isOpen = false;
		this.observer.disconnect();
		for (const s of [this.refresher, this.shower, this.settler]) {
			s.cancel();
		}
		this.blocks = undefined;
		this.closed = [];
		this.finds = [];
		this.index = -1;
		this.paint([]);
		this.placeMarks();
		this.drawNote();
		this.host.root.classList.remove('ticket-find-open');
		if (wasOpen) {
			const { page } = this.host;
			const to = this.focusBefore?.isConnected && this.focusBefore.getClientRects().length ? this.focusBefore : page;
			if (to === page && !page.hasAttribute('tabindex')) {
				page.tabIndex = -1;
			}
			to.focus({ preventScroll: true });
		}
		this.focusBefore = undefined;
		lastWord = undefined;
	}

	// ----- searching

	private changed(): void {
		this.blocks = undefined;
		if (this.isOpen && this.widget.query && !this.refresher.isScheduled()) {
			this.refresher.schedule();
		}
	}

	private search(query: string): boolean {
		const from = this.finds[this.index];
		const top = from?.el.isConnected && this.wayTo(from.el, new Map()) === 'open' ? rectOf(from).top : this.host.page.getBoundingClientRect().top;
		const ways = new Map<Element, Way>();
		this.finds = this.look(query, ways);
		// from where the user is, and what can be seen before what is closed
		const isBelow = (f: IFind) => this.wayTo(f.el, ways) === 'open' && rectOf(f).bottom > top;
		const seen = this.finds.findIndex(isBelow);
		this.index = seen >= 0 ? seen : this.finds.findIndex(f => this.wayTo(f.el, ways) === 'open');
		if (this.index < 0 && this.finds.length) {
			this.index = 0;
		}
		this.paint(this.finds);
		this.drawNote();
		this.settler.cancel();
		if (seen >= 0 || this.wayTo(this.finds[this.index]?.el, ways) === 'open') {
			this.shower.cancel();
			this.bring(this.finds[this.index]);
		} else {
			this.placeMarks();
			this.shower.schedule();
		}
		return this.finds.length > 0;
	}

	/** The page changed: the same find stays the current one, and nothing moves. */
	private refresh(): void {
		if (!this.isOpen || !this.widget.query) {
			return;
		}
		const before = this.finds, index = this.index;
		this.finds = this.look(this.widget.query, new Map());
		this.index = keepFind(before, index, this.finds);
		if (this.index < 0 && this.finds.length) {
			this.index = 0;
		}
		this.paint(this.finds);
		this.placeMarks();
		if (before[index] && !before[index].el.isConnected) {
			// (a box that was drawn anew stands at its beginning again)
			this.bring(this.finds[this.index], true);
		}
		this.drawNote();
		if (before.length !== this.finds.length || index !== this.index) {
			void this.widget.updateResultCount();
		}
	}

	private go(previous: boolean): void {
		if (!this.blocks) {
			this.refresher.cancel();
			this.refresh();
		}
		const n = this.finds.length;
		if (!n) {
			return;
		}
		// (typed, and Enter at once: the find that was still closed is the one to show)
		if (!this.shower.isScheduled()) {
			this.index = (this.index + (previous ? -1 : 1) + n) % n;
		}
		this.shower.cancel();
		this.paint(this.finds);
		this.show(this.finds[this.index]);
	}

	private look(query: string, ways: Map<Element, Way>): IFind[] {
		const started = performance.now();
		const wanted = foldText(query);
		const finds: IFind[] = [];
		if (wanted) {
			this.blocks ??= this.read();
			for (const b of this.blocks) {
				const { control, card } = b;
				if (control) {
					// (what is typed changes no element, so it is read each time)
					for (const at of placesIn(foldText(textOfControl(control)), wanted, FIND_LIMIT - finds.length)) {
						if (this.wayTo(control, ways)) {
							finds.push({ node: control, el: control, control, at, card, length: wanted.length });
						}
					}
					continue;
				}
				for (const from of placesIn(b.folded, wanted, FIND_LIMIT - finds.length)) {
					const first = pieceAt(b, from), last = pieceAt(b, from + wanted.length - 1);
					const el = first.node.parentElement;
					if (!el || !this.wayTo(el, ways) || first !== last && (!isOneLine(first.node, last.node) || this.wayTo(last.node.parentElement, ways) !== this.wayTo(el, ways))) {
						continue;
					}
					const range = el.ownerDocument.createRange();
					range.setStart(first.node, from - first.from);
					range.setEnd(last.node, from + wanted.length - last.from);
					finds.push({ node: first.node, el, at: from - first.from, card, range, length: wanted.length });
				}
				if (finds.length >= FIND_LIMIT) {
					break;
				}
			}
		}
		this.lastMs = performance.now() - started;
		return finds;
	}

	/** Reads the texts of the page, in the order of the page. */
	private read(): IBlock[] {
		const blocks: IBlock[] = [];
		const closed: { name: string; open(): void }[] = [];
		let pieces: { node: Text; from: number }[] = [], text = '';
		let card = '';
		const flush = () => {
			if (text.trim()) {
				blocks.push({ card, folded: foldText(text), pieces });
			}
			pieces = [];
			text = '';
		};
		const walk = (el: Element) => {
			for (const child of el.childNodes) {
				if (child.nodeType === Node.TEXT_NODE) {
					const node = child as Text;
					if (node.data) {
						pieces.push({ node, from: text.length });
						text += node.data;
					}
				} else if (child.nodeType === Node.ELEMENT_NODE) {
					const e = child as HTMLElement;
					const tag = e.tagName.toUpperCase();
					if (INLINE.has(tag)) {
						walk(e);
						continue;
					}
					flush();
					if (NO_TEXT.has(tag) || e.classList.contains('worklog-preview-content') || e.classList.contains('python-code-textarea')) {
						// (what is on the page twice is searched once: a long log entry has a preview, and the code of a Python
						// card is typed in a box without a colour that lies over the coloured code)
					} else if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
						if (tag !== 'INPUT' || TEXT_INPUTS.has((e as HTMLInputElement).type)) {
							blocks.push({ card, control: e as Control, folded: '', pieces: [] });
						}
					} else if (FRAMES.has(tag)) {
						if (e.getClientRects().length) {
							closed.push({ name: 'Embedded page', open: () => { } });
						}
					} else {
						const outer = card;
						if (e.classList.contains('section-card')) {
							card = cardKey(e) || outer;
						}
						if (tag === 'DETAILS' && !(e as HTMLDetailsElement).open && isNotDrawn(e)) {
							closed.push({ name: nameOfClosed(e), open: () => openDetails(e) });
						} else if (e.classList.contains('worklog-paging')) {
							const older = () => firstIn(e, b => b.classList.contains('worklog-show-older-btn'));
							if (older()) {
								// (each click shows ten more)
								closed.push({ name: 'Older work log entries', open: () => { for (let i = 0, b = older(); b && i < 500; i++, b = older()) { b.click(); } } });
							}
						}
						walk(e);
						flush();
						card = outer;
					}
				}
			}
		};
		walk(this.host.page);
		flush();
		this.closed = closed;
		return blocks;
	}

	// ----- what is closed

	/** How the user gets to see `el`. */
	private wayTo(el: Element | null | undefined, ways: Map<Element, Way>): Way {
		const { page } = this.host;
		if (!el || el === page) {
			return el ? 'open' : undefined;
		}
		const known = ways.get(el);
		if (known || ways.has(el)) {
			return known;
		}
		const parent = el.parentElement;
		const outer = this.wayTo(parent, ways);
		let way = outer;
		if (outer) {
			const own = parent?.tagName === 'DETAILS' && !(parent as HTMLDetailsElement).open && el.tagName !== 'SUMMARY' ? () => openDetails(parent)
				: getWindow(el).getComputedStyle(el).display === 'none' ? this.opener(el) ?? 'none' : undefined;
			if (own) {
				way = own === 'none' ? undefined : [...(outer === 'open' ? [] : outer), own];
			}
		}
		ways.set(el, way);
		return way;
	}

	/** The button that shows a hidden part. */
	private opener(el: Element): (() => void) | undefined {
		const { classList } = el;
		if (classList.contains('sidebar')) {
			return () => this.host.openAttributes();
		}
		const isClosedToggle = (b: HTMLElement) => b.getAttribute('aria-expanded') === 'false' && !b.hasAttribute('aria-haspopup');
		const before = el.previousElementSibling;
		const button = classList.contains('worklog-full-content') ? el.parentElement && firstIn(el.parentElement, b => b.classList.contains('worklog-expand-toggle-btn'))
			: classList.contains('tts-speech-text-body') ? el.parentElement?.closest('.section-card') && firstIn(el.parentElement.closest('.section-card')!, b => b.classList.contains('tts-toggle-speech-text-btn'))
				: classList.contains('ssh-panel-body') ? before?.firstElementChild
					: isHTMLElement(before) ? isClosedToggle(before) ? before : firstIn(before, isClosedToggle) : undefined;
		return isHTMLElement(button) ? () => button.click() : undefined;
	}

	private show(find: IFind | undefined): void {
		if (!find) {
			return;
		}
		const way = this.wayTo(find.el, new Map());
		if (way && way !== 'open') {
			this.host.beforeMove();
			way.forEach(open => open());
			// (a part that was opened may be drawn anew)
			this.settler.schedule();
		}
		this.bring(find);
	}

	private drawNote(): void {
		const n = this.isOpen && this.widget.query ? this.closed.length : 0;
		this.note.classList.toggle('shown', n > 0);
		if (!n) {
			return;
		}
		const words = n === 1 ? localize('ticketFind.closed1', "1 closed part is not searched") : localize('ticketFind.closed', "{0} closed parts are not searched", n);
		const names = closedPartNames(this.closed.map(c => c.name));
		if (this.note.title === names && this.note.firstElementChild?.textContent === words) {
			return;
		}
		this.note.title = names;
		const button = $('button.ticket-find-open-parts', { type: 'button', title: localize('ticketFind.openTitle', "Open these parts and search them too: {0}", names) }, localize('ticketFind.openParts', "Open and search"));
		button.onclick = e => {
			e.stopPropagation();
			this.host.beforeMove();
			this.closed.forEach(c => c.open());
			this.changed();
		};
		reset(this.note, $('span', undefined, words), button);
	}

	// ----- the marks

	private paint(finds: readonly IFind[]): void {
		const win = getWindow(this.host.root);
		const { highlights } = win.CSS;
		const now = finds[this.index];
		const others = finds.flatMap(f => f.range && f !== now ? [f.range] : []);
		if (others.length) {
			highlights.set(this.names.all, new win.Highlight(...others));
		} else {
			highlights.delete(this.names.all);
		}
		if (now?.range) {
			const h = new win.Highlight(now.range);
			h.priority = 1;
			highlights.set(this.names.now, h);
		} else {
			highlights.delete(this.names.now);
		}
	}

	/** Scrolls to a find, and only when it cannot be seen. The keyboard focus stays in the find box. `isPageStill`: only in the boxes of the page. */
	private bring(find: IFind | undefined, isPageStill = false): void {
		if (!find || !find.el.isConnected) {
			return;
		}
		const { page } = this.host;
		if (find.control && !isSelect(find.control)) {
			const word = wordIn(find.control, find.at, find.length);
			const c = find.control;
			if (word.top < c.scrollTop || word.top + word.height > c.scrollTop + c.clientHeight) {
				c.scrollTop = word.top - (c.clientHeight - word.height) / 2;
			}
			if (word.left < c.scrollLeft || word.left + word.width > c.scrollLeft + c.clientWidth) {
				c.scrollLeft = word.left - c.clientWidth / 3;
			}
		}
		for (let box = find.control ? find.el.parentElement : find.el; box; box = box.parentElement) {
			const isPage = box === page;
			if (isPage && isPageStill) {
				break;
			}
			const style = isPage ? undefined : getWindow(box).getComputedStyle(box);
			if (isPage || style && style.overflowY !== 'visible' && style.overflowY !== 'clip' && style.display !== 'inline') {
				const r = rectOf(find), b = box.getBoundingClientRect();
				// (the find box covers the top of the page)
				const top = b.top + (isPage ? 48 : 0), bottom = b.top + box.clientHeight - (isPage ? 12 : 0);
				if (r.height && box.scrollHeight > box.clientHeight + 1 && (r.top < top || r.bottom > bottom)) {
					if (isPage) {
						this.host.beforeMove();
					}
					box.scrollTop += r.top - b.top - Math.max(0, (box.clientHeight - r.height) / 2);
				}
				if (r.width && box.scrollWidth > box.clientWidth + 1 && !isPage && (r.left < b.left || r.right > b.left + box.clientWidth)) {
					box.scrollLeft += r.left - b.left - box.clientWidth / 3;
				}
			}
			if (isPage) {
				break;
			}
		}
		this.placeMarks();
	}

	private markedCard(card: HTMLElement | undefined): void {
		this.shownCard = card;
		this.placeMarks();
	}

	/** Puts the marks that lie over the page: around a text box and the word in it, and around a card. */
	private placeMarks(): void {
		const { page } = this.host;
		const control = this.finds[this.index]?.control;
		const base = this.layer.getBoundingClientRect(), view = page.getBoundingClientRect();
		const put = (mark: HTMLElement, r: { left: number; top: number; right: number; bottom: number } | undefined) => {
			mark.style.display = r && r.right > r.left && r.bottom > r.top ? 'block' : 'none';
			if (r) {
				Object.assign(mark.style, { left: `${r.left - base.left}px`, top: `${r.top - base.top}px`, width: `${r.right - r.left}px`, height: `${r.bottom - r.top}px` });
			}
		};
		if (!control && !this.shownCard) {
			put(this.boxMark, undefined);
			put(this.wordMark, undefined);
			put(this.cardMark, undefined);
			return;
		}
		Object.assign(this.layer.style, { width: `${view.right - base.left}px` });
		const box = control?.isConnected ? control.getBoundingClientRect() : undefined;
		put(this.boxMark, box);
		const word = control && box && !isSelect(control) ? rectOf(this.finds[this.index]) : undefined;
		put(this.wordMark, word && box ? { left: Math.max(word.left, box.left), top: Math.max(word.top, box.top), right: Math.min(word.right, box.right), bottom: Math.min(word.bottom, box.bottom) } : undefined);
		put(this.cardMark, this.shownCard?.isConnected ? this.shownCard.getBoundingClientRect() : undefined);
	}
}

/** The name of a card that is the same after the page was drawn anew. */
export function cardKey(card: Element): string {
	return card.getAttribute('data-field-id') || card.getAttribute('data-field-key') || card.getAttribute('data-field-label') || card.getAttribute('data-section') || '';
}

function isSelect(control: Control): control is HTMLSelectElement {
	return control.tagName === 'SELECT';
}

function textOfControl(control: Control): string {
	return isSelect(control) ? control.selectedOptions[0]?.text ?? '' : control.value;
}

function pieceAt(b: IBlock, at: number): IBlock['pieces'][number] {
	let i = b.pieces.length - 1;
	while (i > 0 && b.pieces[i].from > at) {
		i--;
	}
	return b.pieces[i];
}

/** Whether two texts stand in the same running text (and not in two boxes beside each other). */
function isOneLine(a: Text, b: Text): boolean {
	const win = getWindow(a);
	const range = a.ownerDocument.createRange();
	range.setStart(a, 0);
	range.setEnd(b, b.length);
	const common = range.commonAncestorContainer;
	for (const text of [a, b]) {
		for (let el = text.parentElement; el && el !== common; el = el.parentElement) {
			if (!/^inline(-block)?$/.test(win.getComputedStyle(el).display)) {
				return false;
			}
		}
	}
	return true;
}

/** A closed part whose content is made only when it is opened. */
function isNotDrawn(details: HTMLElement): boolean {
	return Array.from(details.children).every(c => c.tagName === 'SUMMARY' || !c.textContent?.trim());
}

/** With its own row, as the user does it: what is open belongs to the card, and it would close again what it does not know. */
function openDetails(details: HTMLElement): void {
	const summary = Array.from(details.children).find(c => c.tagName === 'SUMMARY');
	if (isHTMLElement(summary) && !(details as HTMLDetailsElement).open) {
		summary.click();
	}
}

function nameOfClosed(details: HTMLElement): string {
	if (details.classList.contains('ai-agent-step')) {
		return 'Steps of a run';
	}
	const summary = Array.from(details.children).find(c => c.tagName === 'SUMMARY');
	const title = summary && firstIn(summary, el => el.classList.contains('job-title'));
	const text = ((title ?? summary)?.textContent ?? '').replace(/\s+/g, ' ').trim();
	return text.length > 40 ? `${text.slice(0, 39)}\u2026` : text;
}

function rectOf(find: IFind): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
	const { control } = find;
	if (!control) {
		return find.range?.getClientRects()[0] ?? find.el.getBoundingClientRect();
	}
	const box = control.getBoundingClientRect();
	if (isSelect(control) || !box.height) {
		return box;
	}
	const w = wordIn(control, find.at, find.length);
	const left = box.left + control.clientLeft + w.left - control.scrollLeft, top = box.top + control.clientTop + w.top - control.scrollTop;
	return { left, top, right: left + w.width, bottom: top + w.height, width: w.width, height: w.height };
}

const COPIED = ['font', 'letter-spacing', 'word-spacing', 'line-height', 'tab-size', 'text-indent', 'text-transform', 'text-align', 'direction', 'padding', 'overflow-wrap', 'word-break'] as const;
let lastWord: { control: Control; value: string; at: number; length: number; width: number; r: { left: number; top: number; width: number; height: number } } | undefined;

/** Where a word stands in a text box, from the top left of all of its text: measured in a copy of the box, since a text box does not tell. */
function wordIn(control: HTMLInputElement | HTMLTextAreaElement, at: number, length: number): { left: number; top: number; width: number; height: number } {
	const { value, clientWidth: width } = control;
	if (lastWord && lastWord.control === control && lastWord.value === value && lastWord.at === at && lastWord.length === length && lastWord.width === width) {
		return lastWord.r;
	}
	const style = getWindow(control).getComputedStyle(control);
	const isLine = isHTMLInputElement(control);
	const text = control.ownerDocument.createTextNode(value);
	const copy = $('div', undefined, text);
	for (const name of COPIED) {
		copy.style.setProperty(name, style.getPropertyValue(name));
	}
	Object.assign(copy.style, { position: 'fixed', left: '0', top: '0', visibility: 'hidden', boxSizing: 'border-box', border: 'none', width: isLine ? 'max-content' : `${width}px`, whiteSpace: isLine ? 'pre' : style.whiteSpace });
	const host = control.closest('.entity-detail-root') ?? control.ownerDocument.body;
	host.appendChild(copy);
	const range = control.ownerDocument.createRange();
	range.setStart(text, Math.min(at, value.length));
	range.setEnd(text, Math.min(at + length, value.length));
	const w = range.getClientRects()[0], c = copy.getBoundingClientRect();
	const r = w ? { left: w.left - c.left, top: w.top - c.top + (isLine ? Math.max(0, (control.clientHeight - c.height) / 2) : 0), width: w.width, height: w.height } : { left: 0, top: 0, width: 0, height: 0 };
	copy.remove();
	lastWord = { control, value, at, length, width, r };
	return r;
}
