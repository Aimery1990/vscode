/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

// DEMOW-0159 card 8: a website in the left column of a Reader card, next to the files it already reads.
//
// The page itself is the program's own browser (a Chromium view of the integrated browser: platform
// browserView, the same one the Browser tab and the Browser card use) - NOT an iframe, so pages that do not allow
// being framed still show, and no new dependency is added. What this file adds is only the Reader entry:
//   - a row above the page (Back, Forward, Reload and the address box) and the four action buttons for a selected
//     passage (Ask AI, Make note, Read aloud, Make ticket - the same four the PDF selection menu has);
//   - the page is placed over the box the card gives it and follows that box: it moves when the ticket page is
//     scrolled and it is re-sized when the two columns change (a sash drag, the one-press wider / narrower, a
//     window resize);
//   - it gives way to everything that comes over it (a menu, a dropdown, a quick input, a dialog, a notification),
//     so those are never covered by the page;
//   - it is hidden when the card is not on screen (another tab, a closed ticket) and comes back where it was when
//     the card is shown again - the page is not loaded a second time;
//   - only http and https addresses open; anything else gets one plain sentence. A page that does not load shows one
//     plain sentence first and the original error after it.
// The text of the page is MATERIAL only (see readerMaterial.ts): it answers a question, it gives no permission.

import * as DOM from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { getZoomFactor } from '../../../../base/browser/browser.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { IPlaywrightService } from '../../../../platform/browserView/common/playwrightService.js';
import { BrowserViewStorageScope, IBrowserViewService, ipcBrowserViewChannelName } from '../../../../platform/browserView/common/browserView.js';
// the overlay watcher of the program's own browser (the one the Browser tab uses), so the page of a card gives way to a
// menu, a dropdown, a quick input or a dialog instead of covering it; it lives in the electron-browser part of the
// Browser contribution, which is where the page of a card is placed
// eslint-disable-next-line local/code-layering, local/code-import-patterns
import { BrowserOverlayManager } from '../../browserView/electron-browser/overlayManager.js';
import { readerWebsiteAddressOf, readerWebsiteCanonical, readerWebsiteLabel } from '../common/reader.js';

/** The four actions a selection in a web page offers - the same four the PDF selection menu has. */
export type ReaderWebsiteAction = 'ask' | 'note' | 'read' | 'ticket';

/** The four buttons above the page, in the order they stand. */
export const READER_WEBSITE_ACTIONS: ReadonlyArray<{ readonly id: ReaderWebsiteAction; readonly label: string }> = [
	{ id: 'ask', label: 'Ask AI' },
	{ id: 'note', label: 'Make note' },
	{ id: 'read', label: 'Read aloud' },
	{ id: 'ticket', label: 'Make ticket' }
];

/** The corner radius of the page in the card (the document view's box uses the same rounded corners). */
const READER_WEBSITE_CORNER_RADIUS = 6;
/** How often the selection of the page is looked at while the card is on screen (the four buttons follow it). */
const READER_SELECTION_WATCH_MS = 900;
/** The page text the card gives its chat at most (a very long page is cut, the whole page never goes in). */
const READER_PAGE_TEXT_TIMEOUT_MS = 12_000;
/** How long a browser view stays alive after the last card that wanted it went away: a card that comes back within
 *  this time finds its page where it was instead of loading it again (DEMOW-0159 card 8, item 4). */
const READER_VIEW_GRACE_MS = 30_000;

export interface IReaderWebsiteViewOptions {
	readonly instantiationService: IInstantiationService;
	readonly logService: ILogService;
	readonly notificationService: INotificationService;
	/** The card this website belongs to: its browser view and its page reader are kept per card. */
	readonly cardId: string;
	/** The address to open right away (the address the card saved); undefined: the box is empty and the user types. */
	readonly url?: string;
	/** The address of the page changed (a navigation, a new address): the card saves it with its value. */
	onUrlChange?: (url: string) => void;
	/** The title of the page changed: the card saves it with its value (the File dropdown names the website by it). */
	onTitleChange?: (title: string) => void;
	/** One of the four buttons was pressed with the text selected in the page. */
	onAction?: (action: ReaderWebsiteAction, text: string) => void;
	/** True while the card is on screen; a card that is not on screen keeps its page hidden (not re-loaded). */
	isShown?: () => boolean;
	/** Where Back goes when the page has no history of its own: the page the card was left on before the user showed a
	 *  file, or the first website of the card. Empty: Back says the page is the first one. */
	fallbackUrl?: () => string;
}

/** The browser views the Reader cards opened, by view key: how many live cards want it now and the timer that
 *  destroys it once the last card went away. A card that comes back within the grace time keeps the page. */
const readerBrowserViews = new Map<string, { live: number; dropTimer?: ReturnType<typeof setTimeout> }>();

/** The key of the browser view of one card: the same card always gets the same page (its place survives a re-open). */
function viewKeyOf(cardId: string): string {
	let hash = 2166136261;
	for (let i = 0; i < cardId.length; i++) {
		hash ^= cardId.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return `reader-${(hash >>> 0).toString(36)}`;
}

function messageOf(err: unknown): string {
	const message = (err as Error | undefined)?.message;
	return message || String(err);
}

/**
 * DEMOW-0159 card 8: the website part of a Reader card. The card gives its left column to this view
 * (`show()`), the page is then placed over `pageHost` and follows it. `open()` opens one address; the four buttons
 * above the page act on the selected text. The view knows nothing about notes, tickets or the chat: it only reports
 * what happened (onUrlChange / onTitleChange / onAction) and the card decides what to do with it.
 */
export class ReaderWebsiteView extends Disposable {

	private readonly element: HTMLElement;
	private readonly urlInput: HTMLInputElement;
	private readonly messageRow: HTMLElement;
	private readonly pageHost: HTMLElement;
	private readonly actionButtons = new Map<ReaderWebsiteAction, HTMLButtonElement>();
	private readonly backBtn: HTMLButtonElement;
	private readonly forwardBtn: HTMLButtonElement;

	private readonly browserViewService: IBrowserViewService;
	private readonly playwrightService: IPlaywrightService;
	private readonly overlayManager: BrowserOverlayManager;
	/** The listeners of the page shown now (navigation, title, load state); disposed with the view. */
	private readonly pageStore = new DisposableStore();
	/** The key of this card's browser view (set from the card id in the constructor). */
	private readonly viewKey: string;

	private created = false;
	/** True once this view was counted as one card that wants its browser view (so it is counted only once). */
	private counted = false;
	private shown = false;
	private pageVisible = false;
	private currentUrl = '';
	private currentTitle = '';
	/** The first address this card opened (Back has nowhere to go in the page then and takes this one). */
	private firstUrl = '';
	private selectedText = '';
	private selectionTimer: ReturnType<typeof setInterval> | undefined;
	private layoutTimer: ReturnType<typeof setTimeout> | undefined;
	private layoutTries = 0;
	/** DEMOW-0159 card 8b: true while the page is hidden because no part of its box is visible (the card is scrolled
	 *  far past the website); doLayout shows it again when the box comes back. */
	private pageLayoutHidden = false;
	/** DEMOW-0159 card 8b: true while the page of this card is still loading. The Source button of a note waits for it
	 *  before it looks for the passage, so the passage is looked for on the page that is loaded and not on the one that
	 *  is still there. */
	private pageLoading = false;
	/** DEMOW-0159 card 8b: the sentence about the passage of a note that is not on the page any more, kept while the page
	 *  of this card loads: the end of a load must not take it away again (open() and revealText() clear it). */
	private revealMessage: string | undefined;
	private selectionBusy = false;

	constructor(parent: HTMLElement, private readonly options: IReaderWebsiteViewOptions) {
		super();

		const parts = options.instantiationService.invokeFunction(accessor => ({
			browserViewService: ProxyChannel.toService<IBrowserViewService>(accessor.get(IMainProcessService).getChannel(ipcBrowserViewChannelName)),
			playwrightService: accessor.get(IPlaywrightService)
		}));
		this.browserViewService = parts.browserViewService;
		this.playwrightService = parts.playwrightService;
		// the same card always gets the same page: its place survives a re-open of the ticket
		this.viewKey = viewKeyOf(options.cardId);

		// --- the row above the page: Back, Forward, Reload, the address box, the four action buttons ---------
		this.element = DOM.append(parent, DOM.$('div.reader-website'));
		const bar = DOM.append(this.element, DOM.$('div.reader-website-bar'));

		const backButton = DOM.append(bar, DOM.$('button.reader-website-nav', { type: 'button', title: 'Back', 'aria-label': 'Back' }) as HTMLButtonElement);
		DOM.append(backButton, DOM.$('span')).className = ThemeIcon.asClassName(Codicon.arrowLeft);
		this.backBtn = backButton;
		this._register(DOM.addDisposableListener(backButton, DOM.EventType.CLICK, () => { void this.goBack(); }));

		const forwardButton = DOM.append(bar, DOM.$('button.reader-website-nav', { type: 'button', title: 'Forward', 'aria-label': 'Forward' }) as HTMLButtonElement);
		DOM.append(forwardButton, DOM.$('span')).className = ThemeIcon.asClassName(Codicon.arrowRight);
		this.forwardBtn = forwardButton;
		this._register(DOM.addDisposableListener(forwardButton, DOM.EventType.CLICK, () => { void this.goForward(); }));

		const reloadButton = DOM.append(bar, DOM.$('button.reader-website-nav', { type: 'button', title: 'Reload', 'aria-label': 'Reload' }) as HTMLButtonElement);
		DOM.append(reloadButton, DOM.$('span')).className = ThemeIcon.asClassName(Codicon.refresh);
		this._register(DOM.addDisposableListener(reloadButton, DOM.EventType.CLICK, () => { void this.reload(); }));

		this.urlInput = DOM.append(bar, DOM.$('input.reader-website-url', {
			type: 'text',
			spellcheck: 'false',
			placeholder: 'Type a web address, for example en.wikipedia.org',
			'aria-label': 'Web address'
		}) as HTMLInputElement);
		// Enter opens what is typed; `en.wikipedia.org` needs no https:// (readerWebsiteAddressOf adds it)
		this._register(DOM.addDisposableListener(this.urlInput, DOM.EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if (e.key !== 'Enter') {
				return;
			}
			e.preventDefault();
			void this.open(this.urlInput.value);
		}));

		// the four action buttons (text buttons: an unfamiliar feature gets a word, not only an icon). They are grey
		// while the page has no selected text and do nothing then.
		const actions = DOM.append(bar, DOM.$('div.reader-website-actions'));
		for (const action of READER_WEBSITE_ACTIONS) {
			const button = DOM.append(actions, DOM.$('button.reader-website-action', { type: 'button', title: `${action.label} the text selected in the page` }) as HTMLButtonElement);
			DOM.append(button, DOM.$('span', undefined, action.label));
			button.disabled = true;
			this.actionButtons.set(action.id, button);
			this._register(DOM.addDisposableListener(button, DOM.EventType.CLICK, () => {
				const text = this.selectedText.trim();
				if (!text) {
					return; // nothing selected: the button is grey and does nothing
				}
				this.options.onAction?.(action.id, text);
			}));
		}

		// --- the plain sentence line (an address that is not a web address, a page that did not open, a passage
		// that is not on the page any more): one sentence first, the original error after it when there is one -----
		this.messageRow = DOM.append(this.element, DOM.$('div.reader-website-message'));
		DOM.hide(this.messageRow);

		// --- the box the page is placed over ------------------------------------------------------------------
		this.pageHost = DOM.append(this.element, DOM.$('div.reader-website-page'));
		DOM.hide(this.element);

		// the page gives way to everything that comes over it (a menu, a quick input, a dialog, a notification)
		this.overlayManager = this._register(new BrowserOverlayManager(mainWindow));
		this._register(this.overlayManager.onDidChangeOverlayState(() => { void this.applyVisibility(); }));

		// the page follows the card: a scroll of the ticket page or a new width of its box moves and re-sizes it
		this._register(DOM.addDisposableListener(mainWindow, 'scroll', () => this.scheduleLayout(), true));
		const observer = typeof mainWindow.ResizeObserver === 'function' ? new mainWindow.ResizeObserver(() => this.scheduleLayout()) : undefined;
		observer?.observe(this.pageHost);
		this._register({ dispose: () => observer?.disconnect() });

		if (options.url) {
			this.urlInput.value = options.url;
			void this.open(options.url);
		}
	}

	get domNode(): HTMLElement {
		return this.element;
	}

	/** The address of the page shown now (empty before anything was opened). */
	get url(): string {
		return this.currentUrl;
	}

	/** The title of the page shown now (the title the page gave itself; empty before it named itself). */
	get title(): string {
		return this.currentTitle;
	}

	/** The text selected in the page (empty while nothing is selected). */
	get selection(): string {
		return this.selectedText;
	}

	/** Shows the website in the left column: the address box and the four buttons come with it. */
	show(): void {
		this.shown = true;
		DOM.show(this.element);
		void this.applyVisibility();
		this.scheduleLayout();
	}

	/** Hides the website in the left column (a file of the card is shown instead): the page is only hidden, it is not
	 *  loaded again, so coming back to it needs no reload and keeps its place. */
	hide(): void {
		this.shown = false;
		DOM.hide(this.element);
		void this.applyVisibility();
	}

	/** Puts the address box in front of the user (the Open website button). */
	focusAddress(): void {
		this.urlInput.focus();
		this.urlInput.select();
	}

	/**
	 * Opens one address in the left column. `en.wikipedia.org` needs no scheme (it gets `https://`); a scheme of its
	 * own is kept as written; anything that is not an http / https web address gets one plain sentence in the row
	 * above the page and nothing is opened. A page that does not load shows one plain sentence and the original error
	 * after it. Resolves to true when the address can be opened.
	 */
	async open(raw: string): Promise<boolean> {
		const at = readerWebsiteAddressOf(raw);
		if (!at.url) {
			this.showMessage(at.message ?? 'Type a web address to open here.');
			return false;
		}
		this.urlInput.value = at.url;
		this.showMessage('');
		this.revealMessage = undefined;
		this.firstUrl ||= at.url;
		try {
			await this.ensureView(at.url);
			// the page is shown now: Back and Forward are there for it (a page with nothing before it says so when Back is
			// pressed, so the two buttons are never left grey by an answer of the page that cannot be trusted)
			this.backBtn.disabled = false;
			this.forwardBtn.disabled = false;
			return true;
		} catch (err) {
			// DEMOW-0159 card 8b: one plain sentence in the card first, then the original error (the UI rules).
			// No notification in the corner: the card row already says it, so the same error is not reported twice.
			this.showMessage(`The website did not open. Original error: ${messageOf(err)}`);
			this.options.logService.warn(`[Reader] Website ${at.url} did not open: ${messageOf(err)}`);
			return false;
		}
	}

	/** Goes back in the history of this page (a link the user pressed opens in this same column, never a new tab).
	 *  The page is asked first; a page that has no page of its own before goes to the address the card was left on (or to
	 *  the first website of the card), and when there is none of those either one plain sentence says so. */
	async goBack(): Promise<void> {
		if (!this.created) {
			return;
		}
		const before = readerWebsiteCanonical(this.currentUrl);
		try {
			await this.browserViewService.goBack(this.viewKey);
		} catch (err) {
			this.options.logService.warn(`[Reader] The page did not go back: ${messageOf(err)}`);
		}
		// the page went back when its address changed (a link the user pressed is a navigation of its own)
		if (await this.waitUrlChange(before)) {
			return;
		}
		// the page has no page of its own before: the address the card was left on, else the first one it opened
		const candidates = [this.options.fallbackUrl?.() ?? '', this.firstUrl];
		const other = candidates.find(at => at && readerWebsiteCanonical(at) !== before);
		if (other) {
			await this.open(other);
			return;
		}
		this.showMessage('This page is the first one this card opened, so there is nothing to go back to.');
	}

	/** Waits until the address of the page is another than `before` (a navigation of the page), at most a moment. */
	private async waitUrlChange(before: string, tries = 20): Promise<boolean> {
		for (let i = 0; i < tries; i++) {
			if (readerWebsiteCanonical(this.currentUrl) !== before) {
				return true;
			}
			await new Promise(resolve => setTimeout(resolve, 100));
		}
		return false;
	}

	/** DEMOW-0159 card 8b: waits until the page of this card is done loading (at most a few seconds), so a passage is
	 *  looked for on the page that is shown and not on the page that is still there while it loads. */
	private async waitPageLoaded(tries = 60): Promise<void> {
		for (let i = 0; i < tries && this.pageLoading; i++) {
			await new Promise(resolve => setTimeout(resolve, 100));
		}
	}

	/** Goes forward in the history of this page. */
	async goForward(): Promise<void> {
		if (!this.created) {
			return;
		}
		try {
			await this.browserViewService.goForward(this.viewKey);
		} catch (err) {
			this.options.notificationService.error(`The page did not go forward. Original error: ${messageOf(err)}`);
		}
	}

	/** Loads the page shown now again. */
	async reload(): Promise<void> {
		if (!this.created) {
			return;
		}
		try {
			await this.browserViewService.reload(this.viewKey);
		} catch (err) {
			this.options.notificationService.error(`The page did not reload. Original error: ${messageOf(err)}`);
		}
	}

	/** The card was shown or hidden (another tab, a closed ticket): the page follows, without loading again. */
	refreshVisibility(): void {
		void this.applyVisibility();
		this.scheduleLayout();
	}

	/** The two columns changed (a sash drag, the one-press wider / narrower, a window resize): the page follows. */
	scheduleLayout(): void {
		if (this.layoutTimer !== undefined) {
			clearTimeout(this.layoutTimer);
		}
		this.layoutTimer = setTimeout(() => {
			this.layoutTimer = undefined;
			void this.doLayout();
		}, 0);
	}

	/** The text of the page as it is shown now (for the chat of the card). Empty when the page has no text or does
	 *  not answer in time; the page is then only named, never invented. */
	async pageText(): Promise<string> {
		if (!this.created) {
			return '';
		}
		try {
			const result = await withTimeout(
				this.playwrightService.invokeFunctionRaw<string>(`reader-${this.viewKey}`, this.viewKey,
					'async (page) => String((await page.evaluate(() => document.body?.innerText ?? \'\')) || \'\')'),
				READER_PAGE_TEXT_TIMEOUT_MS
			);
			return typeof result === 'string' ? result : '';
		} catch (err) {
			this.options.logService.warn(`[Reader] The text of ${this.currentUrl} was not read: ${messageOf(err)}`);
			return '';
		}
	}

	/**
	 * Scrolls the page to the passage a note was made from (the Source button of a note card) and centers it.
	 * DEMOW-0159 card 8b: the passage is looked for across text nodes, so it is found when the selection ran over a
	 * link, a bold run, a line break or any other inline split of the page text - the old search only looked inside
	 * one text node and stopped at the top of the page with "The page changed" for a passage that was still there.
	 * When the page really changed and does not hold that passage any more, the page stays at its top and one plain
	 * sentence says so. Resolves to true when the passage was found.
	 */
	async revealText(passage: string): Promise<boolean> {
		const text = (passage ?? '').replace(/\s+/g, ' ').trim();
		if (!this.created) {
			return false;
		}
		if (!text) {
			return true; // nothing to look for: the page stays where it is
		}
		this.revealMessage = undefined;
		// the Source button of a note opens the address of its page first: the page of this card may still be loading, so
		// the passage is looked for on the page that is loaded and not on the one that is still there
		await this.waitPageLoaded();
		try {
			const found = await withTimeout(
				this.playwrightService.invokeFunctionRaw<string>(`reader-${this.viewKey}`, this.viewKey,
					`async (page, needle) => page.evaluate((needle) => {
						const norm = s => String(s).toLowerCase().replace(/\\s+/g, ' ');
						// a normalized index back to the index in the original text of a node (whitespace collapsed)
						const mapBack = (s, i) => {
							let j = 0, k = 0, sawSpace = false;
							while (k < i && j < s.length) {
								const ch = s[j];
								if (/\\s/.test(ch)) { if (!sawSpace) { k++; sawSpace = true; } } else { k++; sawSpace = false; }
								j++;
							}
							return j;
						};
						const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
						const parts = [];
						let node;
						while ((node = walker.nextNode())) {
							const value = norm(node.textContent || '');
							if (value) { parts.push({ node, value }); }
						}
						// the passage may cross node boundaries (a link, a bold run, a line break splits the text);
						// try both joins of the node texts: with no separator (a word split mid-word) and with a
						// single space (separate blocks)
						for (const sep of ['', ' ']) {
							const starts = [];
							let full = '';
							for (const p of parts) { starts.push(full.length); full += p.value + sep; }
							const at = full.indexOf(needle);
							if (at < 0) { continue; }
							let si = 0;
							for (let i = 0; i < parts.length; i++) { if (starts[i] <= at) { si = i; } }
							let ei = si;
							for (let i = 0; i < parts.length; i++) { if (starts[i] <= at + needle.length - 1) { ei = i; } }
							const sp = parts[si], ep = parts[ei];
							const so = String(sp.node.textContent || ''), eo = String(ep.node.textContent || '');
							const range = document.createRange();
							range.setStart(sp.node, Math.min(mapBack(so, at - starts[si]), so.length));
							range.setEnd(ep.node, Math.min(mapBack(eo, at + needle.length - 1 - starts[ei]), eo.length));
							const r = range.getBoundingClientRect();
							if (r.height <= 0) {
								(sp.node.parentElement || document.body).scrollIntoView({ block: 'center' });
							} else if (r.top < 0 || r.bottom > window.innerHeight) {
								window.scrollBy(0, r.top - (window.innerHeight - Math.min(r.height, window.innerHeight)) / 2);
							}
							return 'found';
						}
						window.scrollTo(0, 0);
						return 'missing';
					}, needle)`, text.toLowerCase().slice(0, 120)),
				READER_PAGE_TEXT_TIMEOUT_MS
			);
			if (found === 'missing') {
				// the page really changed: one plain sentence, kept until the next address is opened or another passage is
				// looked for (the end of the load of this page must not take it away)
				this.revealMessage = 'The page changed, so the passage of this note is not on it any more. The page is at its top now.';
				this.showMessage(this.revealMessage);
				return false;
			}
			this.revealMessage = undefined;
			this.showMessage('');
			this.scheduleLayout();
			return true;
		} catch (err) {
			this.options.logService.warn(`[Reader] The passage of a note was not shown: ${messageOf(err)}`);
			return false;
		}
	}

	override dispose(): void {
		if (this.layoutTimer !== undefined) {
			clearTimeout(this.layoutTimer);
			this.layoutTimer = undefined;
		}
		this.stopSelectionWatch();
		this.pageStore.dispose();
		// the page is only hidden here: a card that comes back (a re-draw of the page, another tab) finds it where it
		// was. The browser view itself is destroyed once no live card wants it any more.
		this.shown = false;
		this.pageVisible = false;
		if (this.created) {
			void this.browserViewService.setVisible(this.viewKey, false).catch(() => { });
		}
		const entry = this.counted ? readerBrowserViews.get(this.viewKey) : undefined;
		if (entry) {
			entry.live = Math.max(0, entry.live - 1);
			if (entry.live === 0 && entry.dropTimer === undefined) {
				entry.dropTimer = setTimeout(() => {
					readerBrowserViews.delete(this.viewKey);
					// the page reader no longer has to reach it either (a card that comes back tracks it again)
					void this.playwrightService.stopTrackingPage(this.viewKey).catch(() => { });
					void this.browserViewService.destroyBrowserView(this.viewKey).catch(() => { });
				}, READER_VIEW_GRACE_MS);
			}
		}
		super.dispose();
	}

	// --- internals ------------------------------------------------------------------------------------------

	/** Makes the browser view of this card if it is not there yet, wires its listeners and shows the page. */
	private async ensureView(url: string): Promise<void> {
		const entry = readerBrowserViews.get(this.viewKey) ?? { live: 0 };
		if (entry.dropTimer !== undefined) {
			clearTimeout(entry.dropTimer);
			entry.dropTimer = undefined;
		}
		if (!this.counted) {
			entry.live += 1;
			this.counted = true;
		}
		readerBrowserViews.set(this.viewKey, entry);

		if (!this.created) {
			await this.browserViewService.getOrCreateBrowserView(this.viewKey, {
				owner: { mainWindowId: mainWindow.vscodeWindowId },
				sessionOptions: { scope: BrowserViewStorageScope.Global },
				initialState: { url }
			});
			this.created = true;
			this.wireListeners();
			// the text of the page is read through the program's own page reader (IPlaywrightService): it only reaches a
			// page that is tracked, so this page of the card is tracked here (a card that reads files never tracks one)
			void this.playwrightService.startTrackingPage(this.viewKey)
				.catch(err => this.options.logService.warn(`[Reader] The page of the card was not readied for its text: ${messageOf(err)}`));
			this.currentUrl = url;
		} else if (readerWebsiteCanonical(this.currentUrl) !== readerWebsiteCanonical(url)) {
			// the view is there already and its page shows another page: the address typed in the box is opened in this
			// same page (never a new tab). A page that already shows this address is left as it is: no reload.
			await this.browserViewService.loadURL(this.viewKey, url);
			this.currentUrl = url;
		}
		this.options.onUrlChange?.(url);
		await this.applyVisibility();
		this.scheduleLayout();
	}

	/** The listeners of the page: a navigation (the address box and the Back / Forward buttons follow it), the title
	 *  of the page (the File dropdown names the website by it) and a load that did not work (one plain sentence and
	 *  the original error). */
	private wireListeners(): void {
		const id = this.viewKey;
		this.pageStore.add(this.browserViewService.onDynamicDidNavigate(id)(event => {
			// the address of the page in one shape (a trailing slash makes the same page a different entry otherwise)
			this.currentUrl = readerWebsiteCanonical(event.url) || this.currentUrl;
			// the address box shows where the page is now (a link the user pressed in the page changes it)
			this.urlInput.value = this.currentUrl;
			if (event.title && event.title !== this.currentTitle) {
				this.currentTitle = event.title;
				this.options.onTitleChange?.(event.title);
			}
			this.options.onUrlChange?.(this.currentUrl);
			this.scheduleLayout();
		}));
		this.pageStore.add(this.browserViewService.onDynamicDidChangeTitle(id)(event => {
			if (event.title && event.title !== this.currentTitle) {
				this.currentTitle = event.title;
				this.options.onTitleChange?.(event.title);
			}
		}));
		this.pageStore.add(this.browserViewService.onDynamicDidChangeLoadingState(id)(event => {
			this.pageLoading = event.loading;
			if (event.error) {
				// one plain sentence first, then the original error (the UI rules)
				this.showMessage(`The page did not open. ${event.error.errorCode}: ${event.error.errorDescription}`);
			} else if (this.revealMessage === undefined) {
				// the sentence about the passage of a note stays while the page of that note loads (DEMOW-0159 card 8b)
				this.showMessage('');
			}
			this.scheduleLayout();
		}));
	}

	/** Shows the page only while the card is on screen and nothing covers it; hides it (without loading it again)
	 *  otherwise. While it is shown the selection of the page is watched, so the four buttons know when they can act. */
	private async applyVisibility(): Promise<void> {
		if (!this.created) {
			return;
		}
		const wanted = this.shown && (this.options.isShown?.() ?? true) && this.overlayManager.getOverlappingOverlays(this.pageHost).length === 0;
		if (wanted === this.pageVisible) {
			return;
		}
		this.pageVisible = wanted;
		// what the box of the page does with the page now, so a check of the program can see it (a data attribute of the
		// box: no look of the card changes, and the page itself is not asked)
		this.pageHost.dataset.readerPageVisible = String(wanted);
		if (wanted) {
			this.scheduleLayout();
			this.startSelectionWatch();
		} else {
			this.stopSelectionWatch();
		}
		try {
			await this.browserViewService.setVisible(this.viewKey, wanted);
		} catch (err) {
			this.options.logService.warn(`[Reader] The page of the card was not shown or hidden: ${messageOf(err)}`);
		}
	}

	/** Places the page over its box (viewport coordinates, the way the program's own browser places it) and keeps the
	 *  box measured: a box that has no size yet is looked at again on the next frames.
	 *  DEMOW-0159 card 8b: the page is laid out in the part of the box that is REALLY visible now - the box cut by
	 *  every ancestor that clips (the card's own scrolling area, the workbench parts) and by the window itself - so a
	 *  scrolled ticket never lets the page cover the tab bar, the window top, the status bar, another card or a side
	 *  panel. When no part of the box is visible (the card is scrolled far past the website) the page is only hidden,
	 *  not re-loaded: scrolling back shows it where it was. The height of the view is the visible height, the width
	 *  stays the box's own width whenever the box fits the window, so the content of the page does not re-flow while
	 *  the card scrolls. */
	private async doLayout(): Promise<void> {
		if (!this.created || !this.pageVisible) {
			return;
		}
		const hostRect = this.pageHost.getBoundingClientRect();
		if ((hostRect.width <= 0 || hostRect.height <= 0) && this.layoutTries < 3) {
			this.layoutTries += 1;
			setTimeout(() => void this.doLayout(), 16);
			return;
		}
		this.layoutTries = 0;
		const rect = this.visiblePageRect(hostRect);
		// what the layout does now, so a check of the program can see it (data attributes of the box, like
		// `readerPageVisible` above: no look of the card changes, and the page itself is not asked)
		this.pageHost.dataset.readerLayoutRect = rect
			? `${Math.round(rect.x)},${Math.round(rect.y)},${Math.round(rect.width)},${Math.round(rect.height)}`
			: 'none';
		this.pageHost.dataset.readerLayoutHidden = String(!rect);
		if (!rect) {
			// no part of the box is visible: the page is hidden (it keeps its place, it is not re-loaded)
			if (!this.pageLayoutHidden) {
				this.pageLayoutHidden = true;
				try {
					await this.browserViewService.setVisible(this.viewKey, false);
				} catch (err) {
					this.options.logService.warn(`[Reader] The page of the card was not hidden while the card scrolled past it: ${messageOf(err)}`);
				}
			}
			return;
		}
		if (this.pageLayoutHidden) {
			this.pageLayoutHidden = false;
			try {
				await this.browserViewService.setVisible(this.viewKey, true);
			} catch (err) {
				this.options.logService.warn(`[Reader] The page of the card was not shown again while the card scrolled back: ${messageOf(err)}`);
			}
		}
		try {
			await this.browserViewService.layout(this.viewKey, {
				windowId: mainWindow.vscodeWindowId,
				x: Math.round(rect.x),
				y: Math.round(rect.y),
				width: Math.round(rect.width),
				height: Math.round(rect.height),
				zoomFactor: getZoomFactor(mainWindow),
				cornerRadius: READER_WEBSITE_CORNER_RADIUS
			});
		} catch (err) {
			this.options.logService.warn(`[Reader] The page of the card was not laid out: ${messageOf(err)}`);
		}
	}

	/** The part of the page box that is really visible now (DEMOW-0159 card 8b): the box itself cut by the window
	 *  and by every ancestor that clips its content (a computed overflow that is not `visible`), so the page never
	 *  draws outside the card. undefined when no part of the box is visible. */
	private visiblePageRect(hostRect: { left: number; top: number; width: number; height: number }): { x: number; y: number; width: number; height: number } | undefined {
		let rect = { x: hostRect.left, y: hostRect.top, width: hostRect.width, height: hostRect.height };
		const cut = (r: { left: number; top: number; width: number; height: number }): void => {
			const left = Math.max(rect.x, r.left);
			const top = Math.max(rect.y, r.top);
			const right = Math.min(rect.x + rect.width, r.left + r.width);
			const bottom = Math.min(rect.y + rect.height, r.top + r.height);
			rect = { x: left, y: top, width: right - left, height: bottom - top };
		};
		// the window itself (the tab bar and the status bar live inside it; the workbench parts below clip too)
		cut({ left: 0, top: 0, width: mainWindow.innerWidth, height: mainWindow.innerHeight });
		// every ancestor that clips: from the page box up to the top of the document
		let node: HTMLElement | null = this.pageHost.parentElement;
		while (node) {
			let overflow: string | undefined;
			try {
				overflow = mainWindow.getComputedStyle(node).overflow;
			} catch {
				overflow = undefined; // no style here (a stand-in node): the box itself is the clip
			}
			if (overflow !== 'visible') {
				const r = node.getBoundingClientRect();
				cut({ left: r.left, top: r.top, width: r.width, height: r.height });
			}
			node = node.parentElement;
		}
		return rect.width > 0 && rect.height > 0 ? rect : undefined;
	}

	/** Looks at the selection of the page while it is shown, so the four buttons are grey exactly while nothing is
	 *  selected. One call runs at a time; a page that does not answer leaves the buttons as they were. */
	private startSelectionWatch(): void {
		if (this.selectionTimer !== undefined) {
			return;
		}
		const tick = () => {
			if (this.selectionBusy || !this.created || !this.pageVisible) {
				return;
			}
			this.selectionBusy = true;
			void this.browserViewService.getSelectedText(this.viewKey)
				.then(text => {
					const next = (text ?? '').trim();
					if (next !== this.selectedText) {
						this.selectedText = next;
						this.updateActionButtons();
					}
				})
				.catch(err => this.options.logService.warn(`[Reader] The selection of the page was not read: ${messageOf(err)}`))
				.finally(() => { this.selectionBusy = false; });
		};
		tick();
		this.selectionTimer = mainWindow.setInterval(tick, READER_SELECTION_WATCH_MS);
	}

	private stopSelectionWatch(): void {
		if (this.selectionTimer !== undefined) {
			mainWindow.clearInterval(this.selectionTimer);
			this.selectionTimer = undefined;
		}
	}

	private updateActionButtons(): void {
		const has = !!this.selectedText.trim();
		for (const button of this.actionButtons.values()) {
			button.disabled = !has;
		}
	}

	private showMessage(text: string): void {
		const value = (text ?? '').trim();
		if (!value) {
			DOM.hide(this.messageRow);
			DOM.clearNode(this.messageRow);
			return;
		}
		DOM.clearNode(this.messageRow);
		DOM.append(this.messageRow, DOM.$('span', undefined, value));
		DOM.show(this.messageRow);
	}
}

/** The name a website stands under (the File dropdown, the source line of a note): its title with its address. */
export function websiteLabelOf(title: string | undefined, url: string | undefined): string {
	return readerWebsiteLabel(title, url);
}

/** Waits for a promise, at most `ms`; a promise that does not answer in time is answered with `undefined`. */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), ms); })
		]);
	} finally {
		if (timer !== undefined) {
			clearTimeout(timer);
		}
	}
}