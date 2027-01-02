/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { renderMarkdown } from '../../../../base/browser/markdownRenderer.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { readerKindForFileName, ReaderKind } from '../common/reader.js';
import { openPdfDocument, IPdfDocument, IPdfJsLib, IPdfPage } from './media/pdfjsLoader.js';
import { IMaterialPosition } from './readerMaterial.js';

// The view builds its DOM and measures it (the page hosts, the scrolling box, the line bands); the look of
// it - colours, the flex layout of the card - lives in `media/reader.css`, which the card entry
// (`readerWidget.ts`, loaded by `entityDetailEditor.ts` when a Reader card is opened) imports. This module
// stays free of the style sheet, so its unit test can be run with a bare `node --test` (Node's ESM loader
// knows .js but not .css) and under the project's browser runner alike.

/**
 * UI-178 Reader: the left column of a Reader card. It shows one document:
 * - PDF: page by page (canvas + a transparent selectable text layer, pdfjs 3.11.174) with a
 *   toolbar (previous / next page, page label, zoom - / +); the page label follows the scroll and
 *   pages far from the viewport have their canvas released again;
 * - Markdown (.md): rendered HTML (the source text stays selectable);
 * - plain text / anything else: a `<pre>` block, selectable.
 * A file is read through `IFileService`; the document bytes are kept only in memory.
 * Every open() puts its listeners in their own DisposableStore (B10): switching a document or
 * closing the card disposes the old listeners, so they never pile up.
 */

/** Where a selection happened, for the Reader context menu. */
export interface IReaderSelectionContext {
	/** Where the text is: the document (left), a note or the chat. */
	readonly place: 'document' | 'note' | 'chat';
	/** The selected text (trimmed). */
	readonly text: string;
	/** The 1-based PDF page of the selection, when the document is a PDF and the page is known. */
	readonly page?: number;
	/** The document name (for the source line). */
	readonly fileName?: string;
}

export interface IReaderDocumentViewOptions {
	readonly fileService: IFileService;
	/** Called when the page / zoom changes so the card can save them. */
	readonly onStateChange?: (state: { page?: number; zoom?: number }) => void;
	/** Called on a right-click in the text area with the selection context. */
	readonly onContextMenu?: (context: IReaderSelectionContext, x: number, y: number) => void;
}

/** Pages kept rendered around the page being read (the design keeps +/-2 around the current one). */
const PDF_PAGE_KEEP = 2;
/** Zoom steps of the toolbar buttons. */
const PDF_ZOOM_STEP = 0.2;
const PDF_ZOOM_MIN = 0.5;
const PDF_ZOOM_MAX = 3;
/** The page width used while the card is not laid out yet (the PDF opens before the column has a
 *  width): a readable default so the first pages are not tiny; the column-resize observer re-lays
 *  the pages to the real column width as soon as it is known (DEMOW-0133). */
const PDF_DEFAULT_PAGE_WIDTH = 560;

export class ReaderDocumentView extends Disposable {

	private readonly element: HTMLElement;
	private readonly content: HTMLElement;
	private readonly toolbar: HTMLElement;
	private readonly pageLabel: HTMLElement;
	private readonly disposables = new DisposableStore();
	/** The listeners of the document open now; disposed on every open / showEmpty (B10). */
	private readonly docDisposables = new DisposableStore();

	private readonly fileService: IFileService;
	private readonly options: IReaderDocumentViewOptions;

	private currentUri: URI | undefined;
	private kind: ReaderKind = 'unknown';

	// PDF state
	private pdfDoc: IPdfDocument | undefined;
	private pdfPage = 1;
	private pdfZoom = 1;
	private pdfRenderToken = 0;
	/** The page hosts of the open PDF, in page order (direct references, no selectors). */
	private pdfPageHosts: HTMLElement[] = [];
	/** The scroll container of the open PDF (set in openPdf, cleared in open/showEmpty). */
	private pdfHost: HTMLElement | undefined;
	/** True while the code moves scrollTop itself (stepPdfPageTo / setPdfZoom): the scroll listener
	 *  then must NOT recompute the page, so the two never fight over the page number (DEMOW-0126). */
	private pdfScrollGuard = false;
	/** True while a mouse drag is under way in the PDF view: the scroll handler then does NOT re-render
	 *  the pages, so a redraw cannot replace the nodes the selection lives on and drop it (DEMOW-0125). */
	private pdfDragUnderWay = false;
	/** DEMOW-0159 card 8b: the word span a PDF drag started on and whether it has moved to another word yet. The drag
	 *  sets the selection from the anchor word to the word under the pointer, so the selection only ever reaches the
	 *  word the pointer stands on (never a whole paragraph or page) and comes back smaller when the pointer does. */
	private pdfDragAnchor: HTMLElement | undefined;
	private pdfDragMoved = false;
	/** The pixel width one PDF page is drawn at right now (the column width at zoom 1, times the zoom
	 *  factor; DEMOW-0133). 0 before a PDF laid a page out. */
	private pdfPageWidth = 0;
	/** Debounce timer of the column-resize re-layout (DEMOW-0133 item 3). */
	private pdfLayoutTimer: ReturnType<typeof setTimeout> | undefined;
	/** The last column width the PDF layout followed, so a resize that did not change the width does
	 *  not re-layout (a redraw would replace the nodes a selection lives on, DEMOW-0125). */
	private pdfLastContentWidth = 0;

	constructor(parent: HTMLElement, options: IReaderDocumentViewOptions) {
		super();
		this.options = options;
		this.fileService = options.fileService;

		// the look of the view (its colours, the flex layout of the card) comes from `media/reader.css`,
		// which the card entry `readerWidget.ts` imports once; this module only builds and measures the DOM,
		// so its unit test runs under a bare `node --test` (Node's ESM loader knows .js but not .css).
		this.element = document.createElement('div');
		this.element.className = 'reader-document-view';
		// fixed height: a long document scrolls inside this box instead of stretching the card (A5). The view is a
		// flex item of the left column that takes the room it gets and never grows past it (`flex: 1 1 auto` with
		// `min-height: 0`, and `overflow: hidden`), so its own content box has the column's height. DEMOW-0159 card 8:
		// without that the column would clip a document taller than itself and the reading box inside (`content`, the
		// one that scrolls) would never get a height of its own - a scroll of the reading area then could not move it
		// and a wider / narrower column would put the reader back at the top of a page.
		this.element.style.display = 'flex';
		this.element.style.flexDirection = 'column';
		this.element.style.flex = '1 1 auto';
		this.element.style.height = '100%';
		this.element.style.minHeight = '0';
		this.element.style.overflow = 'hidden';
		parent.appendChild(this.element);
		this._register(this.disposables);
		// the document listeners live in their own store too; register it so view.dispose() releases them as well
		// (otherwise the disposable tracker reports this store as leaked in the unit tests)
		this._register(this.docDisposables);

		this.toolbar = document.createElement('div');
		this.toolbar.className = 'reader-doc-toolbar';
		this.toolbar.style.display = 'flex';
		this.toolbar.style.alignItems = 'center';
		this.toolbar.style.gap = '4px';
		this.toolbar.style.padding = '4px 8px';
		this.toolbar.style.borderBottom = '1px solid var(--vscode-panel-border)';
		this.toolbar.style.flexShrink = '0';
		this.element.appendChild(this.toolbar);

		this.pageLabel = document.createElement('span');
		this.pageLabel.className = 'reader-doc-page-label';
		this.pageLabel.style.display = 'none';
		this.pageLabel.style.fontSize = '11px';
		this.pageLabel.style.marginLeft = 'auto';
		this.toolbar.appendChild(this.pageLabel);

		this.content = document.createElement('div');
		this.content.className = 'reader-doc-content';
		this.content.style.position = 'relative';
		// the document scrolls inside the fixed-height view (A5: the card keeps its height).
		// Both axes scroll: a zoomed-in PDF page is wider than the column, so its right part is
		// reached with a horizontal scroll and the left edge is never cut (DEMOW-0133 item 2)
		this.content.style.flex = '1';
		this.content.style.minHeight = '0';
		this.content.style.overflow = 'auto';
		this.content.style.userSelect = 'text'; // a drag anywhere in the document picks up words (B2)
		this.content.style.setProperty('user-select', 'text', 'important');
		this.element.appendChild(this.content);

		// DEMOW-0133 item 3: when the card (and with it the left column) grows or shrinks, the open
		// PDF pages follow the new column width automatically. One observer for the whole view; the
		// handler only acts while a PDF is open. The fallback is a short interval while a PDF is open
		// (it stops itself once the column width stopped changing).
		const observer = typeof mainWindow.ResizeObserver === 'function' ? new mainWindow.ResizeObserver(() => this.onColumnResize()) : undefined;
		observer?.observe(this.element);
		let lastPollWidth = -1;
		let stablePolls = 0;
		const poll = mainWindow.setInterval(() => {
			if (!this.pdfHost || !this.content) {
				return; // no PDF open: the poll does nothing until one opens
			}
			const w = this.content.clientWidth;
			if (w !== lastPollWidth) {
				lastPollWidth = w;
				stablePolls = 0;
				this.onColumnResize();
			} else if (++stablePolls >= 20) {
				mainWindow.clearInterval(poll); // the column kept its size for a while: stop polling
			}
		}, 500);
		this._register(toDisposable(() => {
			observer?.disconnect();
			mainWindow.clearInterval(poll);
		}));
	}

	get domNode(): HTMLElement {
		return this.element;
	}

	/** Shows one document (reads it through the file service). `state` restores the saved PDF page and
	 *  zoom (DEMOW-0126 item 4: reopening the file goes back to the last page); it is optional, so a
	 *  caller without a saved state still gets page 1 at zoom 1. */
	async open(uri: URI, fileName?: string, state?: { page?: number; zoom?: number }): Promise<void> {
		this.currentUri = uri;
		this.kind = readerKindForFileName(fileName ?? uri.path);
		this.pdfRenderToken++; // a document switch cancels pages still rendering
		this.pdfHost = undefined;
		this.pdfPageHosts = [];
		// B10: the previous document's listeners go with it, so they never pile up
		this.docDisposables.clear();
		DOM.clearNode(this.content);
		// clear the old document's toolbar buttons so switching files does not pile them up (ticket
		// DEMOW-0127 item 1); the page label stays (openPdf shows it again for a PDF)
		for (const child of [...this.toolbar.children]) {
			if (child !== this.pageLabel) {
				child.remove();
			}
		}
		this.pageLabel.style.display = 'none';
		this.pdfScrollGuard = false; // a new document starts with the guard down (openPdf then sets page and zoom)
		this.pdfDragUnderWay = false; // a drag of the old document is over with it
		this.pdfDragAnchor = undefined;
		this.pdfDragMoved = false;
		this.pdfDoc = undefined;
		// a pending column-resize re-layout of a previous document is cancelled (DEMOW-0133)
		if (this.pdfLayoutTimer !== undefined) {
			clearTimeout(this.pdfLayoutTimer);
			this.pdfLayoutTimer = undefined;
		}
		try {
			const data = await this.fileService.readFile(uri);
			const bytes = data.value.buffer;
			switch (this.kind) {
				case 'pdf':
					await this.openPdf(bytes, state);
					break;
				case 'markdown':
					this.openMarkdown(new TextDecoder().decode(bytes));
					break;
				default:
					this.openText(new TextDecoder().decode(bytes));
					break;
			}
		} catch (err) {
			this.showError(`Could not open the file: ${(err as Error | undefined)?.message || String(err)}`);
		}
	}

	/** An empty state (no document imported yet). */
	showEmpty(message: string): void {
		this.currentUri = undefined;
		this.kind = 'unknown';
		this.pdfDoc = undefined;
		this.pdfHost = undefined;
		this.pdfPageHosts = [];
		this.pdfScrollGuard = false;
		this.docDisposables.clear();
		DOM.clearNode(this.content);
		this.pageLabel.style.display = 'none';
		const box = appendText(this.content, 'div.reader-doc-empty', message);
		box.style.padding = '16px';
		box.style.fontSize = '12px';
		// a pending column-resize re-layout of a previous PDF is cancelled (DEMOW-0133)
		if (this.pdfLayoutTimer !== undefined) {
			clearTimeout(this.pdfLayoutTimer);
			this.pdfLayoutTimer = undefined;
		}
	}

	/**
	 * DEMOW-0159 (Notes cards) item 5: the file a card's Source button points to is not in this ticket any more.
	 * One plain sentence says so in the document area (the UI rule: a plain sentence first, no raw error needed
	 * here because nothing failed).
	 */
	showMissingFile(fileName: string): void {
		this.showEmpty(`The file "${fileName}" is not in this ticket any more. Import it again, or pick another file above.`);
	}

	/**
	 * DEMOW-0159 (the chat understands the material): where the document shows NOW, for the material the Agent Central
	 * of this card sends with a question - the file being read and its page for a PDF, or how far down a Markdown / text
	 * file the reader is (0 = the top, 1 = the end). It only reads what the view already knows, so it is cheap and can
	 * be asked before every question. No file is open: an empty position (the chat then sends no material).
	 */
	materialPosition(): IMaterialPosition {
		const fileName = this.currentFileName();
		if (!fileName || this.kind === 'unknown') {
			return {};
		}
		if (this.kind === 'pdf') {
			return { fileName, page: this.pdfPage };
		}
		const box = this.content;
		const total = box?.scrollHeight ?? 0;
		const shown = box?.clientHeight ?? 0;
		const top = box?.scrollTop ?? 0;
		const span = total - shown;
		const fraction = span > 0 ? Math.min(1, Math.max(0, top / span)) : 0;
		if (total <= 0) {
			return { fileName, fraction };
		}
		// DEMOW-0159 card 6 (C): the band of the rendered text the screen shows now (0 = the very top of the file,
		// 1 = its very end), so the chat can send the parts being read and not only the middle of the file
		return { fileName, fraction, viewTop: top / total, viewBottom: (top + shown) / total };
	}

	private openText(text: string): void {
		const pre = appendTo(this.content, DOM.$('pre.reader-doc-text'));
		pre.textContent = text;
		pre.style.margin = '0';
		pre.style.padding = '12px';
		pre.style.whiteSpace = 'pre-wrap';
		pre.style.fontSize = '13px';
		pre.style.lineHeight = '1.5';
		// monospace so the text reads like plain text (A5 / design section 1)
		pre.style.fontFamily = 'var(--vscode-editor-font-family, monospace)';
		this.attachSelectionMenu(this.content, 'document');
	}

	private openMarkdown(markdown: string): void {
		const box = appendTo(this.content, DOM.$('div.reader-doc-markdown'));
		box.style.padding = '12px';
		try {
			// renderMarkdown puts the rendered HTML into `box` itself; appending rendered.element
			// a second time broke the layout and fell back to the plain source text (A3)
			renderMarkdown(new MarkdownString(markdown), {}, box);
		} catch {
			box.textContent = markdown; // a markdown that cannot be rendered still shows its text
		}
		this.attachSelectionMenu(box, 'document');
	}

	private async openPdf(bytes: Uint8Array, state?: { page?: number; zoom?: number }): Promise<void> {
		// DEMOW-0126 item 4: reopening a file goes back to the page and zoom the card saved; with no
		// saved state (a fresh import) it starts at page 1, zoom 1
		const savedPage = typeof state?.page === 'number' && Number.isFinite(state.page) ? Math.round(state.page) : 1;
		const savedZoom = typeof state?.zoom === 'number' && Number.isFinite(state.zoom) ? state.zoom : 1;
		this.pdfPage = Math.max(1, Math.min(savedPage, 999));
		this.pdfZoom = Math.max(PDF_ZOOM_MIN, Math.min(PDF_ZOOM_MAX, Math.round(savedZoom * 100) / 100));
		const host = appendTo(this.content, DOM.$('div.reader-pdf-pages'));
		this.pdfHost = host;
		host.style.display = 'flex';
		host.style.flexDirection = 'column';
		host.style.alignItems = 'stretch';
		host.style.boxSizing = 'border-box';
		// no gap / padding between pages: the page pitch is exactly the page height (DEMOW-0126),
		// so the page a scroll position sits on is a plain division, not a measurement

		const status = appendTo(host, DOM.$('div.reader-pdf-status', undefined, 'Loading the PDF...'));
		status.style.fontSize = '12px';
		const token = ++this.pdfRenderToken;
		try {
			const pdf = await openPdfDocument(bytes.slice());
			if (token !== this.pdfRenderToken) {
				return; // the card moved to another document while loading
			}
			this.pdfDoc = pdf;
			DOM.clearNode(host);
			this.buildPdfToolbar();
			this.pageLabel.style.display = 'inline-block';
			const total = pdf.numPages;
			// a page number far beyond the document (a saved state from a different file) is clamped, so
			// the label and the scroll position can never point past the last page
			this.pdfPage = Math.max(1, Math.min(this.pdfPage, total));
			this.pdfPageHosts = [];
			// the page size every host gets before it is rendered: the column width at zoom 1. Every host
			// gets this width up front, so the scroll size is right even while pages are released and the
			// page pitch stays one clean number for the whole document (DEMOW-0126, DEMOW-0133). While the
			// card is not laid out yet (clientWidth 0) a readable default width is used; the column-resize
			// observer then re-lays the pages to the real column width as soon as it is known (DEMOW-0133)
			const probeViewport = (await pdf.getPage(1)).getViewport({ scale: 1 });
			const columnWidth = this.content.clientWidth;
			const probeWidth = this.pdfPageWidthFor(columnWidth);
			const probeHeight = Math.floor(probeWidth * probeViewport.height / probeViewport.width);
			this.pdfPageWidth = probeWidth;
			this.pdfLastContentWidth = columnWidth;
			for (let i = 1; i <= total; i++) {
				const pageHost = appendTo(host, DOM.$('div.reader-pdf-page'));
				pageHost.dataset.page = String(i);
				pageHost.style.position = 'relative';
				pageHost.style.overflow = 'hidden'; // the page never spills out and gets cut (DEMOW-0121 item 1)
				pageHost.style.boxSizing = 'border-box';
				pageHost.style.width = String(probeWidth) + 'px'; // the page fills the column at zoom 1 and grows with the zoom (DEMOW-0133)
				pageHost.style.height = String(probeHeight) + 'px'; // a stable pitch for every page, rendered or not
				pageHost.style.userSelect = 'text'; // every drag inside the document picks up words (B2)
				pageHost.style.setProperty('user-select', 'text', 'important');
				this.pdfPageHosts.push(pageHost);
				this.docDisposables.add(DOM.addDisposableListener(pageHost, DOM.EventType.CONTEXT_MENU, e => {
					this.onPdfContextMenu(e as MouseEvent, i);
				}));
			}
			this.updatePageLabel();
			// render the pages around the saved page first (a reopened file shows the page it was left on),
			// then the first pages; the scroll guard keeps the program scroll from recomputing the page
			const first = Math.max(1, this.pdfPage - PDF_PAGE_KEEP);
			const last = Math.min(total, this.pdfPage + PDF_PAGE_KEEP);
			await this.renderPdfRange(host, pdf, first, last, token);
			if (this.pdfPage > 1) {
				this.stepPdfPageTo(this.pdfPage);
			} else {
				await this.renderPdfRange(host, pdf, 1, Math.min(total, 3), token);
			}
			// lazy-render the rest when the user scrolls near them, and keep the page label current.
			// The scroll listener is on `this.content` (the box that really scrolls, overflowY: auto),
			// not on `host`: scrollIntoView and wheel scrolling move `content`, so a listener on `host`
			// would never fire and the page label would stay on page 1.
			this.docDisposables.add(DOM.addDisposableListener(this.content, DOM.EventType.SCROLL, () => {
				// the render token of the PDF open NOW (a zoom or a column resize in between started a new
				// render with a newer token; the pages must still render after a scroll, DEMOW-0133)
				const liveToken = this.pdfRenderToken;
				// 1. move the page label to the page now in view (the label must follow the scroll),
				// 2. render the pages that are near the viewport,
				// 3. release the canvases far from the new current page.
				// A drag under way only SKIPS the releasing of the far canvases: the pages near the viewport
				// are still drawn, so a scroll during a drag shows a drawn page and not a blank one
				// (DEMOW-0138: a drag leaves a selection in the window, and the old code then re-rendered
				// nothing at all - every page scrolled to stayed empty until the drag ended).
				this.updateCurrentPageFromScroll();
				const dragUnderWay = this.isDragUnderWay();
				void this.renderVisiblePdfPages(host, pdf, liveToken).then(() => {
					// B3: release the canvases far from the current page (once per scroll, not from
					// renderPdfRange - that would recurse without end, ticket DEMOW-0120). While a drag is
					// under way the far canvases stay: releasing them replaces the nodes the selection lives
					// on and drops it (DEMOW-0125).
					if (!dragUnderWay) {
						this.releaseDistantPdfPages(host, liveToken);
					}
				});
			}, { passive: true }));
			// A real mouse drag over the pages sets the drag flag so the scroll handler does NOT release the
			// canvases it already drew mid-drag (a redraw would replace the nodes the selection lives on and
			// drop it, DEMOW-0125); the pages near the viewport are still drawn during the drag so a scroll
			// while dragging shows a drawn page and not a blank one (DEMOW-0138). DEMOW-0159 card 8b: what the
			// release picks up now follows the number of clicks (the event's `detail`): a SINGLE click leaves
			// the empty selection the browser makes for a click (no text is selected, an old selection goes);
			// a DOUBLE click picks the one WORD under the pointer; a TRIPLE click picks the whole LINE band.
			// A DRAG sets the selection from the word it started on to the word under the pointer (the whole word spans
			// between), so a drag from the middle of one word to the middle of another selects exactly the words between,
			// across lines too; a pointer in a gap or the page margin keeps the selection of the last word it was on.
			// None of the listeners calls stopPropagation; the press prevents the browser's own drag selection so the
			// word-snapped range below is the selection of the drag.
			this.docDisposables.add(DOM.addDisposableListener(host, DOM.EventType.MOUSE_DOWN, e => {
				this.pdfDragUnderWay = true;
				// DEMOW-0159 card 8b: the drag sets the selection itself (the anchor word to the word under the pointer),
				// so the browser's own character-by-character drag selection (which ends mid-word and can run past the
				// line) is not wanted: the default press action is prevented and the range is set while the pointer moves.
				(e as MouseEvent).preventDefault();
				// DEMOW-0159 card 8b: the word the drag starts on (the closest word of the line when the press is in the
				// blank of a line); a drag from the page margin without a line under it starts with no anchor and picks
				// one up when the pointer reaches a word
				this.pdfDragAnchor = pdfWordAtPoint(e.target, e.clientX, e.clientY);
				this.pdfDragMoved = false;
			}));
			this.docDisposables.add(DOM.addDisposableListener(host, DOM.EventType.MOUSE_MOVE, e => {
				// DEMOW-0159 card 8b: while the drag runs with the button pressed, the selection is set from the anchor
				// word to the word under the pointer (the whole spans between, the spaces of the lines included): the
				// selection only ever reaches the word the pointer stands on. A pointer in the gap between two lines or
				// in the page margin keeps the selection of the last word it was on - it does not jump to another line.
				const me = e as MouseEvent;
				if (!this.pdfDragUnderWay || !(me.buttons & 1)) {
					return; // no drag of this page is under way, or the button is not pressed: nothing to follow
				}
				const word = pdfWordAtPoint(e.target, me.clientX, me.clientY);
				if (!word) {
					return; // not on a line of the page: the selection stays where it was
				}
				if (!this.pdfDragAnchor || !this.pdfDragAnchor.isConnected) {
					this.pdfDragAnchor = word; // a redraw replaced the anchor node: the drag starts here again
				}
				// the drag always holds a selection while it runs: the anchor word up to the word under the pointer (the
				// same word when the pointer has not left it yet), so dragging within one word selects that word and a
				// drag that is still over the anchor word is a drag, not a click
				this.pdfDragMoved = true;
				selectSpanRange(this.pdfDragAnchor, word);
			}));
			// a press that starts in the document and is RELEASED outside it (over the notes pane, the chat or
			// the toolbar) never fires MOUSE_UP on `host`, so the drag flag would stay up for the rest of the
			// session and the far canvases would never be released again (DEMOW-0138). The window-level listener
			// ends the drag on any release; the pages then render once more through onPdfMouseUp. A release
			// outside the document has no word or line under it, so it only ends the drag.
			this.docDisposables.add(DOM.addDisposableListener(mainWindow, DOM.EventType.MOUSE_UP, e => {
				if (!this.pdfDragUnderWay) {
					return; // no drag of this document is under way
				}
				const detail = typeof (e as MouseEvent).detail === 'number' ? (e as MouseEvent).detail : 1;
				this.pdfDragUnderWay = false;
				if (detail >= 3) {
					// a triple click: the whole line band under the pointer
					const band = pdfBandAtPoint(e.target, e.clientX, e.clientY);
					if (band) {
						snapSelectionToBand(band);
					}
				} else if (detail === 2) {
					// a double click: the one word under the pointer (a press in the blank of a line takes the
					// closest word of that line, so the click still lands on a word)
					const word = pdfWordAtPoint(e.target, e.clientX, e.clientY);
					if (word) {
						snapSelectionToBand(word);
					}
				}
				// detail 1: a single click leaves nothing selected (the browser's click collapses the selection, an old
				// selection of the page goes); a drag keeps the word range the drag set while it ran
				if (detail === 1 && !this.pdfDragMoved) {
					try {
						mainWindow.getSelection()?.removeAllRanges();
					} catch { /* no selection here */ }
				}
				this.pdfDragAnchor = undefined;
				this.pdfDragMoved = false;
				this.onPdfMouseUp();
			}));
			// a right-click on a PDF page opens the Reader menu even without a selection: the line under
			// the pointer is selected first, so the four actions always have text to act on
			// (DEMOW-0134 item 3). The page number is the host's own, so the menu knows the page.
			this.docDisposables.add(DOM.addDisposableListener(host, DOM.EventType.CONTEXT_MENU, e => {
				const page = Number((e.currentTarget as HTMLElement).dataset.page || '1');
				this.onPdfContextMenu(e as MouseEvent, page);
			}));
		} catch (err) {
			if (token !== this.pdfRenderToken) {
				return;
			}
			DOM.clearNode(host);
			this.showError(`Could not render the PDF: ${(err as Error | undefined)?.message || String(err)}`);
		}
	}

	/** The PDF toolbar: previous page, next page, zoom out, zoom in (B1). */
	private buildPdfToolbar(): void {
		this.docDisposables.add(DOM.addDisposableListener(appendButton(this.toolbar, 'reader-pdf-prev', 'Previous page', 'chevron-up'), DOM.EventType.CLICK, () => this.stepPdfPage(-1)));
		this.docDisposables.add(DOM.addDisposableListener(appendButton(this.toolbar, 'reader-pdf-next', 'Next page', 'chevron-down'), DOM.EventType.CLICK, () => this.stepPdfPage(1)));
		this.docDisposables.add(DOM.addDisposableListener(appendButton(this.toolbar, 'reader-pdf-zoom-out', 'Zoom out', 'zoom-out'), DOM.EventType.CLICK, () => this.setPdfZoom(this.pdfZoom - PDF_ZOOM_STEP)));
		this.docDisposables.add(DOM.addDisposableListener(appendButton(this.toolbar, 'reader-pdf-zoom-in', 'Zoom in', 'zoom-in'), DOM.EventType.CLICK, () => this.setPdfZoom(this.pdfZoom + PDF_ZOOM_STEP)));
	}

	/** Steps the PDF one page up (-1) or down (1) and scrolls that page into view. */
	private stepPdfPage(delta: number): void {
		if (!this.pdfDoc) {
			return;
		}
		const total = this.pdfDoc.numPages;
		const target = Math.max(1, Math.min(this.pdfPage + delta, total));
		if (target === this.pdfPage && this.pdfPageHosts[target - 1]) {
			return;
		}
		this.stepPdfPageTo(target);
	}

	/** Scrolls the PDF view to a 1-based page with the SAME ruler the label uses (DEMOW-0126).
	 *  Deterministic positioning: the current page and its label are set FIRST, then scrollTop is
	 *  moved with a scroll guard, so the scroll event fired by the move does not recompute the page. */
	private stepPdfPageTo(target: number): void {
		if (!this.pdfDoc || !this.content) {
			return;
		}
		const pitch = this.pdfPageHeight();
		// set the current page and its label FIRST, under the guard: the scroll event fired by the
		// scrollTop change below recomputes nothing while the guard is up (DEMOW-0126)
		this.pdfScrollGuard = true;
		this.pdfPage = target;
		this.updatePageLabel();
		this.options.onStateChange?.({ page: target });
		if (pitch > 0) {
			this.content.scrollTop = (target - 1) * pitch;
		} else {
			// no page laid out yet: scrollIntoView is the only way to land on the page
			this.pdfPageHosts[target - 1]?.scrollIntoView({ block: 'start' });
		}
		// render callbacks finish after the scroll event, so clear the guard on the next macrotask
		setTimeout(() => {
			this.pdfScrollGuard = false;
		}, 0);
		// the page now in view must be drawn: a program scroll does not fire a scroll event on `content`
		// when the position does not change (a jump back to a page already at the top), so the pages around
		// the target are rendered here as well. Without this a page reached with the toolbar buttons (or a
		// jump from the notes list) stayed blank and its text layer was never built (DEMOW-0134).
		const host = this.pdfHost;
		const pdf = this.pdfDoc;
		const token = this.pdfRenderToken;
		if (host && pdf) {
			void this.renderVisiblePdfPages(host, pdf, token).then(() => {
				if (token === this.pdfRenderToken) {
					this.releaseDistantPdfPages(host, token);
				}
			});
		}
	}

	/** Jumps the PDF view to a 1-based page (the notes list "Go to page" calls this). */
	gotoPage(page: number): void {
		this.stepPdfPageTo(Math.max(1, Math.min(Math.round(page), this.pdfDoc?.numPages ?? 1)));
	}

	/** The current PDF page label text (for a check or the console to read the page after a jump). */
	get currentPageLabel(): string {
		return (this.pageLabel.textContent || '').trim();
	}

	/** Sets the PDF zoom and re-renders every page that is kept rendered. The page number stays as it
	 *  is while zooming (DEMOW-0126): the scroll guard keeps the scroll event fired by the re-render
	 *  from recomputing it, and after the redraw scrollTop is put back with the new pitch, so the
	 *  same page is still on screen. */
	private async setPdfZoom(zoom: number): Promise<void> {
		const clamped = Math.max(PDF_ZOOM_MIN, Math.min(PDF_ZOOM_MAX, Math.round(zoom * 100) / 100));
		if (clamped === this.pdfZoom || !this.pdfDoc) {
			return;
		}
		this.pdfZoom = clamped;
		this.options.onStateChange?.({ zoom: clamped });
		const host = this.pdfHost;
		const pdf = this.pdfDoc;
		const token = this.pdfRenderToken;
		// every host (rendered or not) gets the new zoom's page size (width = column x zoom factor,
		// height keeps the page ratio), so the page pitch stays the same for the whole document and all
		// pages stay reachable after a zoom (DEMOW-0126, DEMOW-0133)
		let zoomWidth = 0;
		let zoomPitch = 0;
		try {
			const probeViewport = (await pdf.getPage(1)).getViewport({ scale: 1 });
			const columnWidth = this.content?.clientWidth ?? 0;
			zoomWidth = this.pdfPageWidthFor(columnWidth);
			zoomPitch = Math.floor(zoomWidth * probeViewport.height / probeViewport.width);
			this.pdfPageWidth = zoomWidth;
			this.pdfLastContentWidth = this.content?.clientWidth ?? 0; // the zoom laid the pages at this column width
		} catch {
			zoomWidth = 0; // a page that cannot be measured keeps its old width
			zoomPitch = 0; // ... and its old height
		}
		this.pdfScrollGuard = true;
		// DEMOW-0159 card 8: where the reader is at BEFORE the new page size (the page in view and how far
		// down that page) is kept, so a Zoom in / Zoom out leaves them mid-page instead of at its top.
		const keepAnchor = this.pdfAnchor();
		for (const pageHost of this.pdfPageHosts) {
			DOM.clearNode(pageHost);
			delete pageHost.dataset.rendered;
			delete pageHost.dataset.rendering;
			if (zoomWidth > 0) {
				pageHost.style.width = String(zoomWidth) + 'px';
				pageHost.style.height = String(zoomPitch) + 'px';
			}
		}
		if (!host || !pdf) {
			this.pdfScrollGuard = false;
			return;
		}
		void this.renderPdfRange(host, pdf, Math.max(1, keepAnchor.page - PDF_PAGE_KEEP), Math.min(pdf.numPages, keepAnchor.page + PDF_PAGE_KEEP), token).then(() => {
			const pitch = this.pdfPageHeight();
			if (pitch > 0 && this.content) {
				this.content.scrollTop = this.pdfScrollTopFor(keepAnchor, pitch);
			}
			setTimeout(() => {
				this.pdfScrollGuard = false;
			}, 0);
		});
	}

	/** The page width multiplier of the current zoom: zoom 1 fills the column, and the page width is
	 *  the column width times the zoom, so every Zoom in / Zoom out click (a 0.2 step) makes the page
	 *  20% wider / narrower (DEMOW-0133 item 1). */
	private pdfZoomFactor(): number {
		return this.pdfZoom;
	}

	/** The page width of the current zoom at the given column width (a shared helper of openPdf,
	 *  setPdfZoom and relayoutPdfPages, so all three lay the pages out the same way, DEMOW-0133). */
	private pdfPageWidthFor(columnWidth: number): number {
		const boxWidth = columnWidth > 0 ? columnWidth - 4 : PDF_DEFAULT_PAGE_WIDTH;
		return Math.floor(boxWidth * this.pdfZoomFactor());
	}

	/** The column of the card changed its width (window wider / narrower, side panels opened or
	 *  closed): the open PDF pages re-layout to the new column width automatically (DEMOW-0133 item 3).
	 *  Debounced, because a drag-resize fires the observer many times and a redraw mid-selection would
	 *  drop it (DEMOW-0125). The current page and its scroll position are kept. */
	private onColumnResize(): void {
		if (!this.pdfHost || !this.pdfDoc) {
			return; // no PDF open: nothing to re-layout
		}
		const width = this.content?.clientWidth ?? 0;
		if (width <= 0 || width === this.pdfLastContentWidth) {
			return; // the width did not really change (a vertical scrollbar appearing, a height change)
		}
		if (this.pdfLayoutTimer !== undefined) {
			clearTimeout(this.pdfLayoutTimer);
		}
		this.pdfLayoutTimer = setTimeout(() => {
			this.pdfLayoutTimer = undefined;
			void this.relayoutPdfPages();
		}, 150);
	}

	/** Re-lays the open PDF pages to the column width as it is now: every host gets the new page size
	 *  (width = column width x zoom factor, height keeps the page ratio), the pages around the current
	 *  page render again, the scroll guard is up while the program scrolls so the page number does not
	 *  move, and the scroll position is put back on the same page with the new pitch. A pending re-render
	 *  of another document (token mismatch) does nothing (DEMOW-0133). */
	private async relayoutPdfPages(): Promise<void> {
		const host = this.pdfHost;
		const pdf = this.pdfDoc;
		if (!host || !pdf) {
			return;
		}
		const token = ++this.pdfRenderToken;
		let pageWidth = 0;
		let pitch = 0;
		try {
			const probeViewport = (await pdf.getPage(1)).getViewport({ scale: 1 });
			const columnWidth = this.content?.clientWidth ?? 0;
			pageWidth = this.pdfPageWidthFor(columnWidth);
			pitch = Math.floor(pageWidth * probeViewport.height / probeViewport.width);
			this.pdfPageWidth = pageWidth;
		} catch {
			pageWidth = 0; // a page that cannot be measured keeps its old size
			pitch = 0;
		}
		this.pdfLastContentWidth = this.content?.clientWidth ?? 0;
		if (token !== this.pdfRenderToken) {
			return; // the card moved to another document while the column was resizing
		}
		this.pdfScrollGuard = true;
		// DEMOW-0159 card 8: the place the reader is at BEFORE the new width - the page in view and how far down
		// that page the column stands - is kept and put back below with the new pitch, so a wider or narrower
		// column leaves the reader mid-page instead of at the top of the page.
		const keep = this.pdfAnchor();
		for (const pageHost of this.pdfPageHosts) {
			DOM.clearNode(pageHost);
			delete pageHost.dataset.rendered;
			delete pageHost.dataset.rendering;
			if (pageWidth > 0) {
				pageHost.style.width = String(pageWidth) + 'px';
				pageHost.style.height = String(pitch) + 'px';
			}
		}
		void this.renderPdfRange(host, pdf, Math.max(1, keep.page - PDF_PAGE_KEEP), Math.min(pdf.numPages, keep.page + PDF_PAGE_KEEP), token).then(() => {
			if (token !== this.pdfRenderToken) {
				return; // a document switch happened while the re-layout rendered
			}
			const newPitch = this.pdfPageHeight();
			if (newPitch > 0 && this.content) {
				this.content.scrollTop = this.pdfScrollTopFor(keep, newPitch);
			}
			// the page in view is the one the anchor names: the label says it while the guard is up
			this.pdfPage = keep.page;
			this.updatePageLabel();
			// the pages near the new scroll position render next (a column resize may have moved the
			// viewport to a page that is not among the ones rendered above)
			void this.renderVisiblePdfPages(host, pdf, token);
			setTimeout(() => {
				this.pdfScrollGuard = false;
			}, 0);
		});
	}

	/** Lays the transparent text layer of one page into `textLayer`: the Reader's own line-grouping layout
	 *  `renderTextLayerSafe` gives every text line of the page a full-width band, so a press and drag
	 *  anywhere on the line - on a word or in the blank beside it - picks up that line and nothing of the
	 *  next (DEMOW-0134). The loaded pdfjs library is still probed: a bundle that does not export its own
	 *  `renderTextLayer` keeps working through the same layout, and a page with no text items gets the
	 *  library's transparent layer over its canvas. Both paths set the container to absolute / inset 0 /
	 *  pointer-events auto with transparent spans and `--scale-factor` = viewport.scale, so the layer
	 *  covers the canvas of the same page (DEMOW-0125). Throws when the layer cannot be built; the
	 *  caller's catch shows a plain-language error. */
	private async layoutPdfTextLayer(
		page: IPdfPage,
		textLayer: HTMLElement,
		viewport: { width: number; height: number; scale: number; rawDims?: { pageWidth: number; pageHeight: number; pageX: number; pageY: number } },
	): Promise<void> {
		// the container carries the scale pdfjs reads for its layer; the words stay transparent over the canvas
		textLayer.style.position = 'absolute';
		textLayer.style.inset = '0';
		textLayer.style.overflow = 'hidden';
		textLayer.style.pointerEvents = 'auto';
		textLayer.style.setProperty('--scale-factor', String(viewport.scale));

		const pdfjs = (mainWindow as { pdfjsLib?: IPdfJsLib }).pdfjsLib;
		const textContent = await page.getTextContent();
		// DEMOW-0134: the Reader's own line-grouping layout is used for every PDF page. pdfjs' renderTextLayer
		// puts the word spans straight into the layer box with no line bands, so a press in the blank at the
		// left or right of a line lands on the box and selects no words at all; the Reader's layout gives every
		// line a full-width band, so a drag anywhere on the line - on a word or in the blank beside it -
		// selects that line and nothing of the next. The library is still probed: a bundle that does not
		// export renderTextLayer keeps working through the same layout (the fallback below).
		const scale = viewport.scale ?? 1;
		const textViewport = {
			width: viewport.width,
			height: viewport.height,
			scale,
			convertToViewportPoint: (x: number, y: number) => [x * scale, viewport.height - y * scale],
		};
		await renderTextLayerSafe(textContent, textLayer, textViewport);
		if (pdfjs && typeof pdfjs.renderTextLayer === 'function' && textLayer.children.length === 0) {
			// the layer is empty only when the page has no text items; the library's own layer is then used
			// so a page without words still gets a (transparent) layer over its canvas
			await pdfjs.renderTextLayer({
				textContentSource: textContent,
				container: textLayer,
				viewport: { width: viewport.width, height: viewport.height, scale, rawDims: viewport.rawDims },
			});
		}
	}

	private async renderPdfRange(host: HTMLElement, pdf: IPdfDocument, from: number, to: number, token: number): Promise<void> {
		for (let i = from; i <= to; i++) {
			const pageHost = this.pdfPageHosts[i - 1];
			if (!pageHost || pageHost.dataset.rendered === 'true' || pageHost.dataset.rendering === 'true') {
				continue;
			}
			pageHost.dataset.rendering = 'true';
			try {
				const page = await pdf.getPage(i);
				if (token !== this.pdfRenderToken || !pageHost.isConnected) {
					continue;
				}
				const viewport = page.getViewport({ scale: 1 });
				// the page is drawn at the page width the layout set for this zoom: the column width
				// times the zoom factor (DEMOW-0133 item 1). The canvas is rendered AT that size (the
				// scale is the page width over the PDF page width), so the text is crisp at every zoom;
				// a narrow column scales the page down instead of cutting it, and a zoomed-in page grows
				// past the column and scrolls sideways. The size is read AFTER the await above: a second
				// zoom (or a column resize) that started while this page was loading has already put the
				// new width on the host, and drawing at the width of the zoom that has since been replaced
				// would leave the page blank at the size the layout now uses (DEMOW-0138: two quick
				// Zoom in clicks leave a page whose text layer is there and whose canvas is not).
				const pageWidth = this.pdfPageWidth > 0 ? this.pdfPageWidth : Math.floor(viewport.width);
				const drawScale = pageWidth / viewport.width;
				// render at the display scale so the page is crisp (no upscale blur); the page ratio
				// stays the PDF page's, so the host height keeps the page pitch (DEMOW-0133)
				const renderScale = Math.max(0.1, drawScale);
				const renderViewport = page.getViewport({ scale: renderScale });
				// reserve a stable height for the page host: releasing the canvas later must not
				// collapse the layout, otherwise the scroll position jumps and fires a new scroll event
				pageHost.style.height = String(Math.floor(viewport.height * drawScale)) + 'px';
				// REUSE the page's canvas and text layer when they already exist (a redraw, e.g. after a
				// zoom or a scroll): the nodes stay in the DOM, so a drag under way when the redraw
				// finishes does not lose its selection to a replaced node. Only their CONTENT is rebuilt.
				// Found by walking the host's own children (direct references, no selectors).
				let canvas: HTMLCanvasElement | undefined;
				let textLayer: HTMLElement | undefined;
				for (const child of [...pageHost.children]) {
					if (DOM.isHTMLElement(child) && child.tagName === 'CANVAS') {
						canvas = child as HTMLCanvasElement;
					} else if (DOM.isHTMLElement(child) && child.classList.contains('reader-pdf-textlayer')) {
						textLayer = child;
					}
				}
				// A page that is drawn for the FIRST time gets its nodes only AFTER it is drawn (DEMOW-0138):
				// two zoom clicks in a row clear the hosts and start a new render while the first one is still
				// running, and a node put in the document before its render finishes would stay in the host of
				// the render that was replaced - a page whose text layer is there and whose canvas is not.
				const fresh = !canvas;
				if (!canvas) {
					canvas = DOM.$('canvas.reader-pdf-canvas') as HTMLCanvasElement;
				}
				canvas.width = Math.floor(renderViewport.width);
				canvas.height = Math.floor(renderViewport.height);
				canvas.style.width = String(canvas.width) + 'px';
				canvas.style.height = String(canvas.height) + 'px';
				canvas.style.display = 'block';
				// the canvas is painted only: the transparent text layer above carries the mouse
				// selection, so pointer events pass through the canvas (B2, DEMOW-0125)
				canvas.style.pointerEvents = 'none';
				const context = canvas.getContext('2d');
				await page.render({ canvasContext: context, viewport: renderViewport }).promise;
				if (token !== this.pdfRenderToken || !pageHost.isConnected) {
					continue; // the card moved to another document or the page was replaced while it drew
				}
				if (fresh) {
					// only now the drawn page goes into the document: a render that was replaced never puts
					// its half-done nodes in front of the user
					appendTo(pageHost, canvas);
				}
				if (!textLayer) {
					textLayer = DOM.$('div.reader-pdf-textlayer');
				}
				textLayer.style.position = 'absolute';
				textLayer.style.inset = '0';
				textLayer.style.overflow = 'hidden';
				// pdfjs' text layer reads this CSS variable and requires it to equal viewport.scale
				textLayer.style.setProperty('--scale-factor', String(viewport.scale));
				// the text layer covers exactly the canvas of the same page (no separate transform, so
				// the selection sits on the words shown and layerRect equals the canvas rect)
				textLayer.style.width = canvas.style.width;
				textLayer.style.height = canvas.style.height;
				// a transparent layer over the canvas: the mouse selection lands on these spans
				textLayer.style.opacity = '1';
				textLayer.style.pointerEvents = 'auto';
				// the page counts as rendered only after the text layer is laid out (the spans exist)
				// The layer uses the DISPLAYED size: the canvas is drawn at drawScale (the page width
				// divided by the PDF page width), so the layer's coordinates use the same effective
				// scale and the transparent words sit exactly over the words the canvas draws
				// (DEMOW-0125: an aligned text layer; with the raw viewport scale the words landed
				// right of and below the canvas).
				const displayViewport = {
					width: canvas.width,
					height: canvas.height,
					scale: renderScale,
					rawDims: renderViewport.rawDims,
				};
				await this.layoutPdfTextLayer(page, textLayer, displayViewport);
				if (token !== this.pdfRenderToken || !pageHost.isConnected) {
					continue; // a document switch or a newer zoom arrived while the layer was laid out
				}
				if (fresh) {
					appendTo(pageHost, textLayer);
				}
				pageHost.dataset.rendered = 'true';
				delete pageHost.dataset.rendering;
			} catch (err) {
				pageHost.dataset.rendering = 'false';
				appendText(pageHost, 'div.reader-pdf-page-error', `Could not render page ${i}: ${(err as Error | undefined)?.message || String(err)}`);
			}
		}
	}

	/** Releases the canvas of pages far from the current page (a kept-away page renders again when the user scrolls to it). */
	private releaseDistantPdfPages(host: HTMLElement, token: number): void {
		const from = Math.max(1, this.pdfPage - PDF_PAGE_KEEP);
		const to = Math.min(this.pdfPageHosts.length, this.pdfPage + PDF_PAGE_KEEP);
		for (let i = 1; i <= this.pdfPageHosts.length; i++) {
			if (i >= from && i <= to) {
				continue;
			}
			const pageHost = this.pdfPageHosts[i - 1];
			if (pageHost && (pageHost.dataset.rendered === 'true' || pageHost.dataset.rendering === 'true')) {
				DOM.clearNode(pageHost);
				delete pageHost.dataset.rendered;
				delete pageHost.dataset.rendering;
			}
		}
		// No re-render here: the page hosts keep their reserved height (set in renderPdfRange), so the
		// layout does not collapse and no new scroll event fires. A released page renders again when the
		// scroll handler sees it near the viewport. Calling renderVisiblePdfPages from here would recurse
		// without end (release -> render -> release) and keep the window busy (ticket DEMOW-0120).
	}

	private async renderVisiblePdfPages(host: HTMLElement, pdf: IPdfDocument, token: number): Promise<void> {
		// The viewport is the box that really scrolls (`this.content`, overflowY: auto), not `host`:
		// `host` spans every page, so its rect matches all of them and every scroll would redraw all
		// pages (ticket DEMOW-0120: a window busy for minutes after the PDF loads).
		const rect = (this.content ?? host).getBoundingClientRect();
		const visible = this.pdfPageHosts.filter(p => {
			const r = p.getBoundingClientRect();
			return r.bottom > rect.top - 300 && r.top < rect.bottom + 300;
		});
		// a page far below the viewport has an empty host (its canvas was released or it never rendered):
		// it renders as soon as it is within two page heights of the viewport, so scrolling down shows a
		// drawn page instead of an empty gap (DEMOW-0133 item 4: every page is reachable)
		const pitch = this.pdfPageHeight();
		if (pitch > 0) {
			const near = this.pdfPageHosts.filter(p => {
				const r = p.getBoundingClientRect();
				return r.top < rect.bottom + pitch * 2 && r.bottom > rect.top - pitch * 2;
			});
			for (const p of near) {
				if (!visible.includes(p)) {
					visible.push(p);
				}
			}
		}
		for (const p of visible) {
			const page = Number(p.dataset.page || '0');
			if (page > 0) {
				await this.renderPdfRange(host, pdf, page, page, token);
			}
		}
		// make sure the pages around the current page are rendered too (a page that was mid-render when
		// the scroll started must not stay blank): render the current page +- PDF_PAGE_KEEP
		const from = Math.max(1, this.pdfPage - PDF_PAGE_KEEP);
		const to = Math.min(this.pdfPageHosts.length, this.pdfPage + PDF_PAGE_KEEP);
		await this.renderPdfRange(host, pdf, from, to, token);
	}

	/**
	 * DEMOW-0159 card 8: where the PDF shows NOW - the page in view and how far down THAT page the top of the column
	 * is (0 = the top of the page, 1 = its bottom). The column width changes (a sash drag, the one-press wider /
	 * narrower, a window resize) give the pages a new pitch, and {@link pdfScrollTopFor} puts this anchor back on it,
	 * so the reader stays where they were reading instead of jumping to the top of the page.
	 */
	pdfAnchor(): { page: number; fraction: number } {
		const total = this.pdfDoc?.numPages ?? 0;
		const pitch = this.pdfPageHeight();
		const top = this.content?.scrollTop ?? 0;
		if (total > 0 && pitch > 0) {
			const page = Math.max(1, Math.min(Math.floor(top / pitch) + 1, total));
			const fraction = Math.min(1, Math.max(0, (top - (page - 1) * pitch) / pitch));
			return { page, fraction };
		}
		return { page: Math.max(1, this.pdfPage), fraction: 0 };
	}

	/**
	 * DEMOW-0159 card 8: the scrollTop that shows the given anchor at the new page pitch: the pages above the anchor
	 * plus its share of the page it stands on. The same page and the same share of it as before the width changed.
	 */
	pdfScrollTopFor(anchor: { page: number; fraction: number }, pitch: number): number {
		if (!(pitch > 0)) {
			return (Math.max(1, anchor.page) - 1) * Math.max(0, this.pdfPageHeight());
		}
		const total = this.pdfDoc?.numPages ?? 0;
		const page = total > 0 ? Math.max(1, Math.min(Math.round(anchor.page), total)) : Math.max(1, Math.round(anchor.page));
		const share = Math.min(1, Math.max(0, anchor.fraction || 0));
		return (page - 1) * pitch + share * pitch;
	}

	/** The height of one PDF page in the scrolling box at the current zoom (every page host is set to
	 *  the same width and height by the layout, so any host's offsetHeight is the pitch). 0 when no
	 *  page is laid out yet. */
	private pdfPageHeight(): number {
		// prefer a rendered page host: its height is the current zoom's, a released host keeps an old one
		for (const ph of this.pdfPageHosts) {
			if (ph.dataset.rendered === 'true' && ph.offsetHeight > 0) {
				return ph.offsetHeight;
			}
		}
		for (const ph of this.pdfPageHosts) {
			if (ph.offsetHeight > 0) {
				return ph.offsetHeight;
			}
		}
		return 0;
	}

	/** Called after a mouse drag ends in the PDF view: the pages are re-rendered once more so the
	 *  page the drag landed on is fully drawn, then the canvases far from the current page are
	 *  released. Guarded by the render token, so a document switch in between does nothing. */
	private onPdfMouseUp(): void {
		const host = this.pdfHost;
		const pdf = this.pdfDoc;
		const token = this.pdfRenderToken;
		if (!host || !pdf) {
			return; // no PDF document open
		}
		if (token !== this.pdfRenderToken) {
			return; // the card moved to another document while the drag was under way
		}
		void this.renderVisiblePdfPages(host, pdf, token).then(() => {
			this.releaseDistantPdfPages(host, token);
		});
	}

	/** Updates the page label from the scroll position with the SAME ruler the step buttons use:
	 *  page = round(scrollTop / pageHeight) + 1, clamped to the page count (DEMOW-0126). While the
	 *  scroll guard is up (stepPdfPageTo / setPdfZoom move scrollTop themselves) this does nothing,
	 *  so the program scroll and the scroll listener never fight over the page number. */
	private updateCurrentPageFromScroll(): void {
		if (this.pdfScrollGuard) {
			return;
		}
		if (!this.pdfDoc || !this.content) {
			return;
		}
		const pageH = this.pdfPageHeight();
		if (pageH <= 0) {
			return;
		}
		// at the very bottom of the scroll the last page is the current one (round() would give the page
		// before it when the last page is shorter than the pitch, DEMOW-0133 item 4)
		const atBottom = this.content.scrollTop + this.content.clientHeight >= this.content.scrollHeight - 2;
		const best = atBottom
			? this.pdfDoc.numPages
			: Math.max(1, Math.min(Math.round(this.content.scrollTop / pageH) + 1, this.pdfDoc.numPages));
		if (best !== this.pdfPage) {
			this.pdfPage = best;
			this.updatePageLabel();
			this.options.onStateChange?.({ page: best });
		}
	}

	private onPdfContextMenu(e: MouseEvent, page: number): void {
		let selection = selectionTextIn(this.element);
		// a right-click with no selection (or a selection outside this view) still opens the Reader menu on
		// a PDF page: the first text line of the page under the pointer is selected first, so the four
		// actions always have text to act on (DEMOW-0134 item 3)
		if (!selection) {
			const band = pdfBandAtPoint(e.target, e.clientX, e.clientY);
			if (band) {
				selection = snapSelectionToBand(band) ? bandTextOf(band) : '';
			}
		}
		if (!selection) {
			return; // no line under the pointer and no selection: let the browser show its default menu
		}
		e.preventDefault();
		e.stopPropagation();
		this.options.onContextMenu?.({ place: 'document', text: selection, page, fileName: this.currentFileName() }, e.clientX, e.clientY);
	}

	private currentFileName(): string | undefined {
		return this.currentUri ? this.currentUri.path.split('/').pop() : undefined;
	}

	private updatePageLabel(): void {
		this.pageLabel.textContent = `Page ${this.pdfPage} of ${this.pdfDoc?.numPages ?? 0}`;
	}

	/** True while a mouse drag is under way in this document: the scroll handler then keeps the canvases
	 *  it already drew instead of releasing the far ones, so a redraw cannot replace the nodes the drag's
	 *  selection lives on and drop it (DEMOW-0125: a drag that scrolls the document keeps its selection;
	 *  DEMOW-0138: the pages near the viewport are still drawn during the drag). A plain text selection is
	 *  NOT a drag: it must not stop the pages from rendering while the user scrolls (DEMOW-0138). */
	private isDragUnderWay(): boolean {
		return this.pdfDragUnderWay === true;
	}

	/** Jumps the PDF view to a 1-based page (called from the notes list, "Go to page"). */
	scrollToPage(page: number): void {
		if (this.kind !== 'pdf' || !this.pdfDoc) {
			return;
		}
		const target = Math.max(1, Math.min(Math.round(page), this.pdfDoc.numPages));
		// the same deterministic positioning the step buttons use (DEMOW-0126)
		this.stepPdfPageTo(target);
	}

	/**
	 * DEMOW-0159 (Notes cards) item 5: the document goes back to the passage a card was made from. A PDF jumps to
	 * its page and scrolls to the line the passage sits on; Markdown and text scroll to the first place the passage
	 * appears. `page` is the 1-based PDF page (0 or missing: any page may hold it); `text` is the passage itself
	 * (missing: the page alone is enough). Nothing here touches the card on the right: only the document moves.
	 */
	reveal(page?: number, text?: string): void {
		const wanted = typeof page === 'number' && page > 0 ? Math.floor(page) : 0;
		const needle = normalizeForMatch(text);
		if (this.kind === 'pdf' && this.pdfPageHosts.length) {
			// a PDF: the page the card says it came from, or the first page whose text layer holds the passage
			let at = wanted > 0 ? wanted - 1 : -1;
			if (needle) {
				const found = this.pdfPageHosts.findIndex(host => normalizeForMatch(host.textContent ?? '').includes(needle));
				if (found >= 0) {
					at = found;
				}
			}
			if (at >= 0) {
				this.stepPdfPageTo(Math.max(1, Math.min(at + 1, this.pdfDoc?.numPages ?? at + 1)));
			}
			// then the exact line inside that page, when the passage is there (a selection can span lines)
			const line = needle ? findPassageElement(this.pdfPageHosts[at] ?? this.pdfPageHosts[0], needle) : undefined;
			if (line) {
				line.scrollIntoView({ block: 'center' });
			}
			return;
		}
		if (this.content?.isConnected) {
			// Markdown and plain text: the first place the passage appears is scrolled to where it is visible —
			// the passage itself, centred in the scroll box (a long file scrolled to its middle would leave the
			// passage out of sight), DEMOW-0159 item 3
			if (needle && this.scrollPassageIntoView(this.content, needle)) {
				return;
			}
			const place = needle ? findPassageElement(this.content, needle) : undefined;
			(place ?? this.content).scrollIntoView({ block: place ? 'center' : 'start' });
		}
	}

	/**
	 * DEMOW-0159 (item 3): true while the document on the left shows this file (a card's Source button opens the
	 * file only when the document does not show it yet — a file that is shown stays put and only scrolls).
	 */
	isShowing(fileName: string): boolean {
		const current = this.currentFileName();
		return !!current && current.toLowerCase() === (fileName ?? '').trim().toLowerCase();
	}

	/**
	 * DEMOW-0159 (item 3): scrolls the scroll box `root` so the passage (the normalized needle) is fully visible:
	 * the first text node that holds it is found and the box is scrolled to put the passage's rectangle in the
	 * middle of the box. `false` when no single text node holds the passage (the caller then falls back to
	 * scrolling the whole element it found).
	 */
	private scrollPassageIntoView(root: HTMLElement, needle: string): boolean {
		const doc = root.ownerDocument ?? mainWindow.document;
		if (typeof doc?.createTreeWalker !== 'function' || typeof doc?.createRange !== 'function') {
			return false; // no DOM measurement here: the caller falls back
		}
		const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
		let node: Node | null = walker.nextNode();
		while (node) {
			const text = node.textContent ?? '';
			const at = text.toLowerCase().indexOf(needle);
			if (at >= 0) {
				const range = doc.createRange();
				range.setStart(node, at);
				range.setEnd(node, Math.min(text.length, at + needle.length));
				const r = range.getBoundingClientRect();
				const cr = root.getBoundingClientRect();
				if (r.height > 0 && (r.top < cr.top + 20 || r.bottom > cr.bottom - 20)) {
					// the passage is not fully in the box: scroll so its middle stands in the middle of the box
					root.scrollTop += r.top - cr.top - (cr.height - r.height) / 2;
				}
				return true;
			}
			node = walker.nextNode();
		}
		return false;
	}

	private attachSelectionMenu(container: HTMLElement, place: IReaderSelectionContext['place']): void {
		this.docDisposables.add(DOM.addDisposableListener(container, DOM.EventType.CONTEXT_MENU, e => {
			const selection = selectionTextIn(container);
			if (!selection) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			// DEMOW-0159 (Notes cards): a PDF selection carries its page, so the note, the clip and their Source
			// button all know which page the passage came from ("Source: book.pdf, page 5")
			const page = this.kind === 'pdf' ? this.pageOfEvent(e) : undefined;
			this.options.onContextMenu?.({ place, text: selection, fileName: this.currentFileName(), ...(page ? { page } : {}) }, (e as MouseEvent).clientX, (e as MouseEvent).clientY);
		}));
	}

	/** DEMOW-0159: the 1-based PDF page the event happened on (the page host of the line band under the press);
	 *  undefined when the press is not on a page of the open PDF. */
	private pageOfEvent(e: MouseEvent): number | undefined {
		const band = pdfBandAtPoint(e.target, e.clientX, e.clientY);
		if (!band) {
			return undefined;
		}
		let node: HTMLElement | null = band;
		while (node && !node.classList.contains('reader-pdf-page')) {
			node = node.parentElement;
		}
		const at = node ? this.pdfPageHosts.indexOf(node) : -1;
		return at >= 0 ? at + 1 : undefined;
	}

	private showError(message: string): void {
		const box = appendTo(this.content, DOM.$('div.reader-doc-error'));
		box.style.padding = '12px';
		appendText(box, 'div.reader-doc-error-line1', message);
	}
}

/** DEMOW-0159 (Notes cards): the text for a reveal match - whitespace collapsed and lowercased, so a card's
 *  passage (however it was copied) matches the document line it came from. */
function normalizeForMatch(text?: string): string {
	return (text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** The element of `root` that best holds the passage: the deepest one whose text contains the needle (document
 *  order, so the last match is the most specific); undefined when no element holds it. */
function findPassageElement(root: HTMLElement, needle: string): HTMLElement | undefined {
	// the element itself first, then its children one by one (document order), so the LAST one holding the needle is
	// the deepest and most specific element of the passage; a plain walk over the child nodes (no selectors)
	const all: HTMLElement[] = [root];
	const collect = (node: HTMLElement): void => {
		for (const child of Array.from(node.childNodes)) {
			// DOM.isHTMLElement, so an element of another window counts as one too (the project's rule)
			if (DOM.isHTMLElement(child)) {
				all.push(child);
				collect(child);
			}
		}
	};
	collect(root);
	let found: HTMLElement | undefined;
	for (const el of all) {
		if (normalizeForMatch(el.textContent ?? '').includes(needle)) {
			found = el;
		}
	}
	return found;
}

/**
 * The PDF line band an element sits in (DEMOW-0134): the band is the full-width row of the text layer,
 * so a press anywhere on the line - on a word or in the blank beside it - belongs to that band. The walk
 * goes up from the event target to the PDF page host and returns the first `.reader-textlayer-line` it
 * meets, or undefined when the press is not on a line band (the blank above / below the lines).
 */
function pdfBandAt(target: EventTarget | null): HTMLElement | undefined {
	let node: Node | null = DOM.isHTMLElement(target) || target instanceof Node ? target as Node : null;
	while (node) {
		if (DOM.isHTMLElement(node) && node.classList.contains('reader-textlayer-line')) {
			return node;
		}
		if (DOM.isHTMLElement(node) && node.classList.contains('reader-pdf-page')) {
			return undefined; // the page host itself: no line band here
		}
		node = node.parentNode;
	}
	return undefined;
}

/**
 * The line band a press belongs to (DEMOW-0134): the band the target sits in, or - when the press is in
 * the blank of the page (above, below or between the lines, where the layer box itself is the target) -
 * the band of that page closest to the press. This makes a drag from anywhere on the page pick up a line
 * instead of leaving the selection empty or letting it run over the whole document.
 */
function pdfBandAtPoint(target: EventTarget | null, x: number, y: number): HTMLElement | undefined {
	const direct = pdfBandAt(target);
	if (direct) {
		return direct;
	}
	// the page host of the target, so the bands of THIS page are the only candidates
	let node: Node | null = DOM.isHTMLElement(target) || target instanceof Node ? target as Node : null;
	while (node && !(DOM.isHTMLElement(node) && node.classList.contains('reader-pdf-page'))) {
		node = node.parentNode;
	}
	const host = DOM.isHTMLElement(node) ? node : undefined;
	if (!host) {
		return undefined;
	}
	const layer = [...host.children].find(c => DOM.isHTMLElement(c) && c.classList.contains('reader-pdf-textlayer')) as HTMLElement | undefined;
	if (!layer) {
		return undefined;
	}
	const bands = [...layer.children].filter((c): c is HTMLElement => DOM.isHTMLElement(c) && c.classList.contains('reader-textlayer-line'));
	if (bands.length === 0) {
		return undefined;
	}
	// the band whose vertical range holds the press, or the closest one when the press is between bands
	let best: HTMLElement | undefined;
	let bestDist = Number.POSITIVE_INFINITY;
	for (const band of bands) {
		const rect = band.getBoundingClientRect();
		const dist = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
		if (dist < bestDist) {
			bestDist = dist;
			best = band;
		}
	}
	return best;
}

/** The PDF page host an element belongs to: a single page (`.reader-pdf-page`) or the pages container the page hosts
 *  sit in (`.reader-pdf-pages`), or undefined when there is none. */
function pdfHostOf(target: EventTarget | null): HTMLElement | undefined {
	let node: Node | null = DOM.isHTMLElement(target) || target instanceof Node ? target as Node : null;
	while (node) {
		if (DOM.isHTMLElement(node) && (node.classList.contains('reader-pdf-page') || node.classList.contains('reader-pdf-pages'))) {
			return node;
		}
		node = node.parentNode;
	}
	return undefined;
}

/** The text of one line band (its word spans joined, trimmed); empty when the band holds no words. */
function bandTextOf(band: HTMLElement): string {
	const text = [...band.children]
		.filter((c): c is HTMLElement => DOM.isHTMLElement(c) && c.classList.contains('reader-textlayer-item'))
		.map(c => c.textContent ?? '')
		.join(' ')
		.trim();
	return text;
}

/**
 * DEMOW-0159 card 8b: the word span (one transparent text run) a point belongs to - the span whose box
 * holds the point, or, when the point is in the blank of a line (between two words, at the end of the
 * line), the closest word of the line band under the point; undefined when the point is not on a line of
 * the page at all. A double click uses it to pick exactly the one word under the pointer.
 */
function pdfWordAtPoint(target: EventTarget | null, x: number, y: number): HTMLElement | undefined {
	// DEMOW-0159 card 8b: the word is found by the pointer's own position first, so a drag that moves over a word picks
	// up that word whatever the browser reports as the event target; the target is only a fallback (a point far from any
	// word, where the closest word of the band is the one the user means)
	if (Number.isFinite(x) && Number.isFinite(y)) {
		const host = pdfHostOf(target);
		const layers: HTMLElement[] = host
			? (host.classList.contains('reader-pdf-textlayer')
				? [host]
				: [...host.children].filter((c): c is HTMLElement => DOM.isHTMLElement(c) && c.classList.contains('reader-pdf-textlayer')))
			: [];
		const bands: HTMLElement[] = [];
		for (const layer of layers) {
			bands.push(...[...layer.children].filter((c): c is HTMLElement => DOM.isHTMLElement(c) && c.classList.contains('reader-textlayer-line')));
		}
		// the line the pointer is on decides first: the band that holds the point vertically (or the closest one when
		// the point is in the leading between two lines); inside that band the closest word horizontally is the word
		// under the pointer. So a point in the blank beside a short line stays on its own line and does not jump to the
		// line above (DEMOW-0159 card 8b, item 2).
		let line: HTMLElement | undefined;
		let lineDy = Number.POSITIVE_INFINITY;
		for (const candidate of bands) {
			const rect = candidate.getBoundingClientRect();
			const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
			if (dy > Math.max(rect.height, 8)) {
				continue; // this band is too far from the point to be the line the pointer is on
			}
			if (dy < lineDy) {
				lineDy = dy;
				line = candidate;
			}
		}
		if (line) {
			let bestWord: HTMLElement | undefined;
			let bestDx = Number.POSITIVE_INFINITY;
			for (const word of [...line.children].filter((c): c is HTMLElement => DOM.isHTMLElement(c) && c.classList.contains('reader-textlayer-item'))) {
				const wr = word.getBoundingClientRect();
				const dx = x < wr.left ? wr.left - x : x > wr.right ? x - wr.right : 0;
				if (dx < bestDx) {
					bestDx = dx;
					bestWord = word;
				}
			}
			if (bestWord) {
				return bestWord;
			}
		}
	}
	let node: Node | null = DOM.isHTMLElement(target) || target instanceof Node ? target as Node : null;
	while (node) {
		if (DOM.isHTMLElement(node) && node.classList.contains('reader-textlayer-item')) {
			return node; // the press is on a word itself
		}
		if (DOM.isHTMLElement(node) && node.classList.contains('reader-pdf-page')) {
			break; // the page host itself: the closest word of a line below
		}
		node = node.parentNode;
	}
	const band = pdfBandAtPoint(target, x, y);
	if (!band) {
		return undefined; // not on a line of the page: no word to pick
	}
	const words = [...band.children].filter((c): c is HTMLElement => DOM.isHTMLElement(c) && c.classList.contains('reader-textlayer-item'));
	let best: HTMLElement | undefined;
	let bestDist = Number.POSITIVE_INFINITY;
	for (const word of words) {
		const rect = word.getBoundingClientRect();
		const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
		const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
		const dist = Math.max(dx, dy); // 0 when the point is inside the word's own box
		if (dist < bestDist) {
			bestDist = dist;
			best = word;
		}
	}
	return best;
}

/** DEMOW-0159 card 8b: the selection covers the whole word spans from `from` to `to` (both included, the spans of
 *  every line between them as well): a PDF drag ends exactly at the word the pointer stands on. The range runs from the
 *  span that comes first in the document to the one that comes last, so a drag from the right to the left of a line (or
 *  from a lower line to a higher one) selects the same words as the other way round and not nothing. Returns false when
 *  there is no selection to set, so the caller keeps the selection it has. */
function selectSpanRange(from: HTMLElement, to: HTMLElement): boolean {
	try {
		const selection = mainWindow.getSelection();
		if (!selection) {
			return false;
		}
		const backwards = from !== to && (from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING) === 0;
		const first = backwards ? to : from;
		const last = backwards ? from : to;
		selection.removeAllRanges();
		const range = mainWindow.document.createRange();
		range.setStartBefore(first);
		range.setEndAfter(last);
		selection.addRange(range);
		return true;
	} catch {
		return false;
	}
}

/** Puts the selection on one line band: the whole band is selected, so a right-click on a PDF page with
 *  no selection still has the line's text for the Reader menu (DEMOW-0134 item 3). A word span (a double
 *  click, DEMOW-0159 card 8b) selects that one word. Returns false when there is nothing to select, so
 *  the caller keeps the selection it has. */
function snapSelectionToBand(band: HTMLElement): boolean {
	const text = bandTextOf(band);
	if (!text && !band.classList.contains('reader-textlayer-item')) {
		return false;
	}
	try {
		const selection = mainWindow.getSelection();
		if (!selection) {
			return false;
		}
		selection.removeAllRanges();
		const range = mainWindow.document.createRange();
		range.selectNodeContents(band);
		selection.addRange(range);
		return true;
	} catch {
		return false;
	}
}

/** The selected text inside `root` (window.getSelection), trimmed; empty when nothing is selected. */
function selectionTextIn(root: HTMLElement): string {
	try {
		const selection = mainWindow.getSelection();
		if (!selection || selection.isCollapsed) {
			return '';
		}
		const text = selection.toString();
		if (!text || !text.trim()) {
			return '';
		}
		// the selection must be inside this view (another card may hold the selection)
		const anchor = selection.anchorNode;
		if (anchor && !root.contains(anchor.nodeType === 1 ? anchor : anchor.parentElement)) {
			return '';
		}
		return text.trim();
	} catch {
		return '';
	}
}

/**
 * The transparent, aligned text layer of one PDF page (B2). The words are drawn once by the canvas,
 * so the layer only carries the selection: every text item from getTextContent() becomes a
 * transparent, selectable span placed over the canvas with the same viewport transform, and the
 * whole page area is selectable, so a real mouse drag always picks up words. (The pdfjs 3.11.174
 * renderTextLayer is confirmed on pdfjsLib but NOT used: it needs pdfjs CSS resources and throws in
 * this app, which left the layer empty - the manual layout below is the reliable path.)
 */
let textLayerStyle: HTMLStyleElement | undefined;
function renderTextLayerSafe(textContent: { items: ReadonlyArray<{ str?: string; transform?: number[]; height?: number; width?: number; fontName?: string; dir?: string }> }, textLayer: HTMLElement, viewport: { width: number; height: number; scale: number; rawDims?: { pageWidth: number; pageHeight: number; pageX: number; pageY: number }; convertToViewportPoint?: (x: number, y: number) => number[] }): Promise<void> {
	// a CSS rule so EVERY span the text layer holds is transparent over the canvas: the words are
	// drawn once by the canvas, the layer only carries the selection (DEMOW-0125). The style element
	// is kept as a reference (no getElementById: the lint prefers a direct reference). The same rule
	// makes the whole document area selectable (B2): a drag anywhere in the document picks up words.
	if (!textLayerStyle || !textLayerStyle.isConnected) {
		textLayerStyle = mainWindow.document.createElement('style');
		textLayerStyle.textContent = '.reader-pdf-textlayer span { color: transparent !important; user-select: text !important; } .reader-doc-content, .reader-pdf-page { user-select: text !important; }';
		mainWindow.document.head.appendChild(textLayerStyle);
	}
	// deterministic manual layout, grouped into LINES (DEMOW-0125): items whose baseline y is within a
	// small band belong to one line; inside a line the items are sorted by their x position and each one
	// gets an exact left offset, so the words of one line sit side by side over the canvas line and
	// never overlap. Every item sits in its OWN full-page-width band (a div, position absolute, top =
	// the line's top, height = the line's height, left 0 / right 0), so the bands tile the whole page
	// with no gaps: a press and drag anywhere on the page - on a line or in the leading between lines -
	// picks up the words of the line it crosses (B2). The words themselves stay transparent: the canvas
	// draws the page, the layer only carries the selection.
	const scale = viewport.scale ?? 1;
	const toPoint = typeof viewport.convertToViewportPoint === 'function'
		? (x: number, y: number) => viewport.convertToViewportPoint!(x, y)
		: (x: number, y: number) => [x * scale, viewport.height - y * scale];

	// the layer covers the whole page and is the selectable surface (B2): pointer events land here,
	// not on the canvas (canvas has pointer-events:none, set in renderPdfRange). The SAME layer element
	// is reused on every redraw (a re-render updates it instead of replacing it), so a drag that is under
	// way when a late render finishes does not lose its selection to a replaced node.
	textLayer.style.position = 'absolute';
	textLayer.style.inset = '0';
	textLayer.style.overflow = 'hidden';
	textLayer.style.opacity = '1';
	textLayer.style.pointerEvents = 'auto';
	textLayer.style.lineHeight = '1';
	textLayer.style.userSelect = 'text';
	textLayer.style.setProperty('user-select', 'text', 'important');
	// DO NOT clear the layer while a selection or a drag is under way: clearing it replaces the line
	// bands and drops the selection (a redraw that lands mid-drag would otherwise collapse the selection
	// to empty). The bands are reused and their span content updated instead (DEMOW-0125).
	const hasSelection = (() => {
		try {
			const sel = mainWindow.getSelection();
			return !!sel && !sel.isCollapsed && sel.rangeCount > 0;
		} catch {
			return false;
		}
	})();
	// the existing line bands, found by walking the layer's own children (direct references, no selectors)
	const existingBandList = [...textLayer.children].filter((c): c is HTMLElement => DOM.isHTMLElement(c) && c.classList.contains('reader-textlayer-line'));
	const reuseBands = hasSelection && existingBandList.length > 0;
	if (!reuseBands) {
		// clear the previous layout so a redraw fills the same layer again (no new nodes are created for
		// the layer itself; the bands inside are rebuilt, which is fine because they are the layer's own)
		DOM.clearNode(textLayer);
	}

	// 1. collect the usable items with their viewport position and size. Every item keeps the band it is
	//    placed in (the zero-based line index), so a check can find the bands by class without guessing
	//    which line an item belongs to (DEMOW-0134).
	interface ILayerItem {
		str: string;
		x: number;
		baselineY: number;
		fontSize: number;
		/** The item's own width in PDF units (from getTextContent), used to reserve the word's width. */
		width: number;
		/** The writing direction of the item (`dir` from getTextContent, e.g. "ltr"): the transparent box keeps it, so the
		 *  browser does not put spaces between the letters of the word and the box stays as wide as the drawn word. */
		dir?: string;
		/** The zero-based index of the line band this item sits in. */
		lineIndex: number;
	}
	const placed: ILayerItem[] = [];
	for (const item of textContent.items) {
		if (!item.str || !item.transform) {
			continue;
		}
		// DEMOW-0159 card 8b: a line-break marker pdf.js may report (a bare newline, carriage return or tab) is not a
		// word the user can pick; it gets no transparent box of its own, so a double click on a line lands on a word and
		// not on an invisible break span. Word separators (a single space) are kept.
		if (/^[\n\r\t]+$/.test(item.str)) {
			continue;
		}
		const fontSize = (item.height && item.height > 0 ? item.height : 12) * scale;
		const [px, py] = toPoint(item.transform[4], item.transform[5]);
		placed.push({ str: item.str, x: px, baselineY: py, fontSize, width: item.width ?? 0, dir: item.dir, lineIndex: -1 });
	}

	// 2. group the items into lines: same baseline within half a line height (a text block can split a
	//    line into several items, e.g. per word or per span)
	interface ILine {
		baselineY: number;
		fontSize: number;
		items: ILayerItem[];
	}
	const lines: ILine[] = [];
	for (const item of placed) {
		const line = lines.find(l => Math.abs(l.baselineY - item.baselineY) <= Math.max(2, l.fontSize * 0.5));
		if (line) {
			line.items.push(item);
		} else {
			lines.push({ baselineY: item.baselineY, fontSize: item.fontSize, items: [item] });
		}
	}
	// every item remembers its line, so a band can be found from an item alone
	for (let li = 0; li < lines.length; li++) {
		for (const item of lines[li].items) {
			item.lineIndex = li;
		}
	}

	// 3. lay each line out: the line gets a full-page-width band that tiles the page, and inside the
	//    band every item is placed in x order at an exact left offset. The offsets grow left to right
	//    and never overlap: an item's left is at least the previous item's left plus its own width, so
	//    the words read like the canvas shows them (a word at the same x as the previous one still
	//    moves right by the previous word's width). When a selection is under way the existing bands are
	//    REUSED and only their span content is updated, so the nodes a drag started on stay in the DOM.
	const existingBands = reuseBands ? existingBandList : [];
	for (let li = 0; li < lines.length; li++) {
		const line = lines[li];
		line.items.sort((a, b) => a.x - b.x);
		const band = (existingBands[li] ?? appendTo(textLayer, DOM.$('div.reader-textlayer-line'))) as HTMLElement;
		band.style.position = 'absolute';
		band.style.left = '0';
		band.style.right = '0';
		// the band starts at the top of the tallest word of the line and is one line height tall
		// (font size + a small leading), so it covers the whole line and the blank around it: a press
		// anywhere on the line lands in this band (DEMOW-0134)
		const biggestFont = line.items.reduce((max, item) => Math.max(max, item.fontSize), 0);
		const bandHeight = Math.max(8, biggestFont * 1.35);
		band.style.top = `${Math.max(0, line.baselineY - biggestFont)}px`;
		band.style.height = `${bandHeight}px`;
		band.style.boxSizing = 'border-box';
		band.style.userSelect = 'text';
		band.dataset.lineIndex = String(li); // the band of this line, for a check to find it
		const existingSpans = reuseBands ? [...band.children].filter((c): c is HTMLElement => DOM.isHTMLElement(c) && c.classList.contains('reader-textlayer-item')) : [];
		let prevRight = 0; // the right edge of the last placed word, so the next word never overlaps it
		for (let ii = 0; ii < line.items.length; ii++) {
			const item = line.items[ii];
			const span = (existingSpans[ii] ?? appendTo(band, DOM.$('span.reader-textlayer-item'))) as HTMLElement;
			span.textContent = item.str;
			span.style.position = 'absolute';
			// exact left at the item's own x, but never left of where the previous word ended
			const left = Math.max(item.x, prevRight);
			span.style.left = `${left}px`;
			span.style.top = '0';
			span.style.fontSize = `${item.fontSize}px`;
			span.style.lineHeight = '1';
			span.style.whiteSpace = 'pre';
			// the writing direction of the item (pdf.js reports "ltr" for a normal word): the span keeps it, so the browser
			// lays the letters out the way the page draws them and the transparent box stays as wide as the drawn word
			if (item.dir) {
				span.style.direction = item.dir;
			}
			span.style.color = 'transparent'; // over the canvas: the page shows, the mouse selects these words
			span.style.boxSizing = 'border-box';
			span.style.userSelect = 'text';
			span.dataset.lineIndex = String(item.lineIndex); // the line this word belongs to
			// DEMOW-0159 card 8b: the span gets the REAL width of the word in the PDF (the item's own width
			// from getTextContent, scaled with the page), so the transparent box - and with it the blue
			// selection - ends exactly where the canvas draws the word ends, at every zoom and at any page
			// width. Before, a span had no width of its own: it grew with the browser font (not the PDF font)
			// and drifted further right the further into the line it sat, and a line could run past the page.
			const wordWidth = item.width && item.width > 0
				? item.width * scale
				: item.str.length * item.fontSize * 0.5;
			span.style.width = `${wordWidth}px`;
			span.style.overflow = 'hidden'; // the words are transparent: the box is what the selection covers
			prevRight = left + wordWidth;
		}
	}
	return Promise.resolve();
}

/** Appends a toolbar button (codicon glyph + title) and returns it. */
function appendButton(parent: HTMLElement, className: string, title: string, iconId: string): HTMLButtonElement {
	const button = appendTo(parent, DOM.$('button', { type: 'button', title }) as HTMLButtonElement);
	// dom.ts `$` does not read a `className` option, so set the class directly: the button needs its class
	// for the theme CSS and for a check to find it (ticket DEMOW-0126: the toolbar buttons had no class).
	button.className = className;
	const icon = appendTo(button, DOM.$('span'));
	icon.className = `codicon codicon-${iconId}`;
	button.style.display = 'inline-flex';
	button.style.alignItems = 'center';
	button.style.justifyContent = 'center';
	button.style.cursor = 'pointer';
	// DEMOW-0159 (item 2): no colour is set here any more, so the theme rules of `.reader-doc-toolbar button` in
	// media/reader.css decide: the button carries the background of its own toolbar row and its codicon is in the
	// normal text colour (readable in dark AND light), with the slightly lighter toolbar colour on hover. Setting a
	// colour inline would win over those rules and put the old blue block back.
	return button;
}

/** Appends a child and returns it. */
function appendTo<T extends HTMLElement>(parent: HTMLElement, child: T): T {
	parent.appendChild(child);
	return child;
}

/** Appends an element with text and returns it. */
function appendText(parent: HTMLElement, className: string, text: string): HTMLElement {
	const el = appendTo(parent, DOM.$(className) as HTMLElement);
	el.textContent = text;
	return el;
}