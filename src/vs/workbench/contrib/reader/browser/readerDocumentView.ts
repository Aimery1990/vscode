/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, EventType, clearNode, isHTMLElement } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { renderMarkdown } from '../../../../base/browser/markdownRenderer.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { readerKindForFileName, ReaderKind } from '../common/reader.js';
import { openPdfDocument, IPdfDocument } from './media/pdfjsLoader.js';
import './media/reader.css';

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
/** How far a PDF page is scaled at zoom 1 so it fills a ~58% column readably. */
const PDF_BASE_SCALE = 1.4;
/** Zoom steps of the toolbar buttons. */
const PDF_ZOOM_STEP = 0.2;
const PDF_ZOOM_MIN = 0.5;
const PDF_ZOOM_MAX = 3;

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

	constructor(parent: HTMLElement, options: IReaderDocumentViewOptions) {
		super();
		this.options = options;
		this.fileService = options.fileService;

		this.element = document.createElement('div');
		this.element.className = 'reader-document-view';
		// fixed height: a long document scrolls inside this box instead of stretching the card (A5)
		this.element.style.display = 'flex';
		this.element.style.flexDirection = 'column';
		this.element.style.height = '100%';
		this.element.style.minHeight = '0';
		parent.appendChild(this.element);
		this._register(this.disposables);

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
		// the document scrolls inside the fixed-height view (A5: the card keeps its height)
		this.content.style.flex = '1';
		this.content.style.minHeight = '0';
		this.content.style.overflowY = 'auto';
		this.element.appendChild(this.content);
	}

	get domNode(): HTMLElement {
		return this.element;
	}

	/** Shows one document (reads it through the file service). */
	async open(uri: URI, fileName?: string): Promise<void> {
		this.currentUri = uri;
		this.kind = readerKindForFileName(fileName ?? uri.path);
		this.pdfRenderToken++; // a document switch cancels pages still rendering
		this.pdfHost = undefined;
		this.pdfPageHosts = [];
		// B10: the previous document's listeners go with it, so they never pile up
		this.docDisposables.clear();
		clearNode(this.content);
		// clear the old document's toolbar buttons so switching files does not pile them up (ticket
		// DEMOW-0127 item 1); the page label stays (openPdf shows it again for a PDF)
		for (const child of [...this.toolbar.children]) {
			if (child !== this.pageLabel) {
				child.remove();
			}
		}
		this.pageLabel.style.display = 'none';
		this.pdfDoc = undefined;
		try {
			const data = await this.fileService.readFile(uri);
			const bytes = data.value.buffer;
			switch (this.kind) {
				case 'pdf':
					await this.openPdf(bytes);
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
		this.docDisposables.clear();
		clearNode(this.content);
		this.pageLabel.style.display = 'none';
		const box = appendText(this.content, 'div.reader-doc-empty', message);
		box.style.padding = '16px';
		box.style.fontSize = '12px';
	}

	private openText(text: string): void {
		const pre = appendTo(this.content, $('pre.reader-doc-text'));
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
		const box = appendTo(this.content, $('div.reader-doc-markdown'));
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

	private async openPdf(bytes: Uint8Array): Promise<void> {
		this.pdfPage = 1;
		this.pdfZoom = 1;
		const host = appendTo(this.content, $('div.reader-pdf-pages'));
		this.pdfHost = host;
		host.style.display = 'flex';
		host.style.flexDirection = 'column';
		host.style.gap = '12px';
		host.style.alignItems = 'center';
		host.style.padding = '8px 0';
		host.style.minHeight = '100%';
		host.style.boxSizing = 'border-box';

		const status = appendTo(host, $('div.reader-pdf-status', undefined, 'Loading the PDF...'));
		status.style.fontSize = '12px';
		const token = ++this.pdfRenderToken;
		try {
			const pdf = await openPdfDocument(bytes.slice());
			if (token !== this.pdfRenderToken) {
				return; // the card moved to another document while loading
			}
			this.pdfDoc = pdf;
			clearNode(host);
			this.buildPdfToolbar();
			this.pageLabel.style.display = 'inline-block';
			const total = pdf.numPages;
			this.pdfPageHosts = [];
			for (let i = 1; i <= total; i++) {
				const pageHost = appendTo(host, $('div.reader-pdf-page'));
				pageHost.dataset.page = String(i);
				pageHost.style.position = 'relative';
				pageHost.style.overflow = 'hidden'; // the page never spills out and gets cut (DEMOW-0121 item 1)
				pageHost.style.boxSizing = 'border-box';
				this.pdfPageHosts.push(pageHost);
				this.docDisposables.add(addDisposableListener(pageHost, EventType.CONTEXT_MENU, e => {
					this.onPdfContextMenu(e as MouseEvent, i);
				}));
			}
			this.updatePageLabel();
			await this.renderPdfRange(host, pdf, 1, Math.min(total, 3), token);
			// lazy-render the rest when the user scrolls near them, and keep the page label current.
			// The scroll listener is on `this.content` (the box that really scrolls, overflowY: auto),
			// not on `host`: scrollIntoView and wheel scrolling move `content`, so a listener on `host`
			// would never fire and the page label would stay on page 1.
			this.docDisposables.add(addDisposableListener(this.content, EventType.SCROLL, () => {
				// 1. move the page label to the page now in view (the label must follow the scroll),
				// 2. render the pages that are near the viewport,
				// 3. release the canvases far from the new current page.
				// The old order (render, then release with the OLD page, then update the label) fought
				// itself: the release used the stale page and the label jumped back, leaving a single page.
				this.updateCurrentPageFromScroll();
				void this.renderVisiblePdfPages(host, pdf, token).then(() => {
					// B3: release the canvases far from the current page (once per scroll, not from
					// renderPdfRange - that would recurse without end, ticket DEMOW-0120)
					this.releaseDistantPdfPages(host, token);
				});
			}, { passive: true }));
		} catch (err) {
			if (token !== this.pdfRenderToken) {
				return;
			}
			clearNode(host);
			this.showError(`Could not render the PDF: ${(err as Error | undefined)?.message || String(err)}`);
		}
	}

	/** The PDF toolbar: previous page, next page, zoom out, zoom in (B1). */
	private buildPdfToolbar(): void {
		this.docDisposables.add(addDisposableListener(appendButton(this.toolbar, 'reader-pdf-prev', 'Previous page', 'chevron-up'), EventType.CLICK, () => this.stepPdfPage(-1)));
		this.docDisposables.add(addDisposableListener(appendButton(this.toolbar, 'reader-pdf-next', 'Next page', 'chevron-down'), EventType.CLICK, () => this.stepPdfPage(1)));
		this.docDisposables.add(addDisposableListener(appendButton(this.toolbar, 'reader-pdf-zoom-out', 'Zoom out', 'zoom-out'), EventType.CLICK, () => this.setPdfZoom(this.pdfZoom - PDF_ZOOM_STEP)));
		this.docDisposables.add(addDisposableListener(appendButton(this.toolbar, 'reader-pdf-zoom-in', 'Zoom in', 'zoom-in'), EventType.CLICK, () => this.setPdfZoom(this.pdfZoom + PDF_ZOOM_STEP)));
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
		this.pdfPage = target;
		this.updatePageLabel();
		this.options.onStateChange?.({ page: target });
		// scroll the target page to the top of the scrolling box; set scrollTop directly as well so the
		// step works even where scrollIntoView does not move the container (e.g. a headless check)
		const host = this.pdfPageHosts[target - 1];
		if (host && this.content) {
			this.content.scrollTop = host.offsetTop - this.toolbar.offsetHeight;
		}
		host?.scrollIntoView({ block: 'start' });
		// keep the page label on the stepped page even where the scroll event does not fire (a headless
		// check, or a scroll that lands exactly on the page): recompute the label from the new scrollTop
		// so "Next" always shows the page it stepped to (ticket DEMOW-0126 item 2).
		this.updateCurrentPageFromScroll();
	}

	/** Jumps the PDF view to a 1-based page (the notes list "Go to page" calls this). */
	gotoPage(page: number): void {
		if (!this.pdfDoc) {
			return;
		}
		const total = this.pdfDoc.numPages;
		const target = Math.max(1, Math.min(Math.round(page), total));
		this.pdfPage = target;
		this.updatePageLabel();
		this.options.onStateChange?.({ page: target });
		const host = this.pdfPageHosts[target - 1];
		if (host && this.content) {
			this.content.scrollTop = host.offsetTop - this.toolbar.offsetHeight;
		}
		host?.scrollIntoView({ block: 'start' });
		this.updateCurrentPageFromScroll();
	}

	/** The current PDF page label text (for a check or the console to read the page after a jump). */
	get currentPageLabel(): string {
		return (this.pageLabel.textContent || '').trim();
	}

	/** Sets the PDF zoom and re-renders every page that is kept rendered. */
	private setPdfZoom(zoom: number): void {
		const clamped = Math.max(PDF_ZOOM_MIN, Math.min(PDF_ZOOM_MAX, Math.round(zoom * 100) / 100));
		if (clamped === this.pdfZoom || !this.pdfDoc) {
			return;
		}
		this.pdfZoom = clamped;
		this.options.onStateChange?.({ zoom: clamped });
		const host = this.pdfHost;
		if (!host || !this.pdfDoc) {
			return;
		}
		const token = ++this.pdfRenderToken;
		for (const pageHost of this.pdfPageHosts) {
			clearNode(pageHost);
			delete pageHost.dataset.rendered;
			delete pageHost.dataset.rendering;
		}
		void this.renderPdfRange(host, this.pdfDoc, Math.max(1, this.pdfPage - PDF_PAGE_KEEP), Math.min(this.pdfDoc.numPages, this.pdfPage + PDF_PAGE_KEEP), token);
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
				const viewport = page.getViewport({ scale: this.pdfZoom * PDF_BASE_SCALE });
				// fit the page to the scrolling box: the page never spills out of the card (ticket
				// DEMOW-0126 item 1). The canvas keeps its rendered size but is shown no wider than the
				// box, so a narrow card scales the page down instead of cutting it.
				const boxWidth = (this.content.clientWidth || viewport.width) - 4;
				const fitScale = Math.min(1, boxWidth / viewport.width);
				// reserve a stable height for the page host: releasing the canvas later must not
				// collapse the layout, otherwise the scroll position jumps and fires a new scroll event
				pageHost.style.height = String(Math.floor(viewport.height * fitScale)) + 'px';
				const canvas = appendTo(pageHost, $('canvas.reader-pdf-canvas')) as HTMLCanvasElement;
				canvas.width = Math.floor(viewport.width);
				canvas.height = Math.floor(viewport.height);
				canvas.style.width = String(Math.floor(viewport.width * fitScale)) + 'px';
				canvas.style.height = String(Math.floor(viewport.height * fitScale)) + 'px';
				canvas.style.display = 'block';
				const context = canvas.getContext('2d');
				await page.render({ canvasContext: context, viewport }).promise;
				const textLayer = appendTo(pageHost, $('div.reader-pdf-textlayer'));
				textLayer.style.position = 'absolute';
				textLayer.style.inset = '0';
				textLayer.style.overflow = 'hidden';
				// pdfjs' text layer reads this CSS variable and requires it to equal viewport.scale
				textLayer.style.setProperty('--scale-factor', String(viewport.scale));
				// the text layer is scaled with the canvas so the selection sits on the words shown
				textLayer.style.transform = `scale(${fitScale})`;
				textLayer.style.transformOrigin = '0 0';
				// a transparent layer over the canvas: the mouse selection lands on these spans
				textLayer.style.opacity = '1';
				textLayer.style.pointerEvents = 'auto';
				const textContent = await page.getTextContent();
				if (token !== this.pdfRenderToken || !pageHost.isConnected) {
					continue;
				}
				// the page counts as rendered only after the text layer is laid out (the spans exist)
				await renderTextLayerSafe(textContent, textLayer, viewport);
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
				clearNode(pageHost);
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

	/** Updates the page label from the scroll position (B1: the label follows the scroll). */
	private updateCurrentPageFromScroll(): void {
		const host = this.pdfHost;
		if (!host || !this.pdfDoc) {
			return;
		}
		const rect = host.getBoundingClientRect();
		let best = this.pdfPage;
		let bestDistance = Number.POSITIVE_INFINITY;
		for (const pageHost of this.pdfPageHosts) {
			const r = pageHost.getBoundingClientRect();
			const distance = r.top <= rect.top + rect.height / 2 ? rect.top + rect.height / 2 - r.top : r.top - (rect.top + rect.height / 2);
			if (distance < bestDistance) {
				bestDistance = distance;
				best = Number(pageHost.dataset.page || String(this.pdfPage));
			}
		}
		if (best !== this.pdfPage) {
			this.pdfPage = best;
			this.updatePageLabel();
			this.options.onStateChange?.({ page: best });
		}
	}

	private onPdfContextMenu(e: MouseEvent, page: number): void {
		const selection = selectionTextIn(this.element);
		if (!selection) {
			return; // no selection: let the browser show its default menu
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

	/** Jumps the PDF view to a 1-based page (called from the notes list, "Go to page"). */
	scrollToPage(page: number): void {
		if (this.kind !== 'pdf' || !this.pdfDoc) {
			return;
		}
		const target = Math.max(1, Math.min(page, this.pdfDoc.numPages));
		this.pdfPage = target;
		this.updatePageLabel();
		this.pdfPageHosts[target - 1]?.scrollIntoView({ block: 'start' });
	}

	private attachSelectionMenu(container: HTMLElement, place: IReaderSelectionContext['place']): void {
		this.docDisposables.add(addDisposableListener(container, EventType.CONTEXT_MENU, e => {
			const selection = selectionTextIn(container);
			if (!selection) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			this.options.onContextMenu?.({ place, text: selection, fileName: this.currentFileName() }, (e as MouseEvent).clientX, (e as MouseEvent).clientY);
		}));
	}

	private showError(message: string): void {
		const box = appendTo(this.content, $('div.reader-doc-error'));
		box.style.padding = '12px';
		appendText(box, 'div.reader-doc-error-line1', message);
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
 * The transparent, aligned text layer of one PDF page (B2). pdfjs 3.11.174 exports `renderTextLayer`
 * on the `pdfjsLib` global (not on `window`); it is used when present. The fallback places every
 * text item over the canvas with the same viewport transform, so the selection still sits on the
 * words it shows.
 */
let textLayerStyle: HTMLStyleElement | undefined;
function renderTextLayerSafe(textContent: { items: ReadonlyArray<{ str?: string; transform?: number[]; height?: number; width?: number; fontName?: string; dir?: string }> }, textLayer: HTMLElement, viewport: { width: number; height: number; scale: number; rawDims?: { pageWidth: number; pageHeight: number; pageX: number; pageY: number }; convertToViewportPoint?: (x: number, y: number) => number[] }): Promise<void> {
	const lib = mainWindow as Window & { pdfjsLib?: { renderTextLayer?: (options: Record<string, unknown>) => { promise?: Promise<void> } | void } };
	const renderTextLayer = lib.pdfjsLib?.renderTextLayer;
	// a CSS rule so EVERY span the text layer holds (pdfjs nests its own spans) is transparent over the
	// canvas: the words are drawn once by the canvas, the layer only carries the selection (DEMOW-0125).
	// A class rule beats a pdfjs class rule at equal specificity, so it wins where the inline style did not.
	// The style element is kept as a reference (no getElementById: the lint prefers a direct reference).
	if (!textLayerStyle || !textLayerStyle.isConnected) {
		textLayerStyle = mainWindow.document.createElement('style');
		textLayerStyle.textContent = '.reader-pdf-textlayer span, .reader-pdf-textlayer .reader-textlayer-span { color: transparent !important; }';
		mainWindow.document.head.appendChild(textLayerStyle);
	}
	if (typeof renderTextLayer === 'function' && Array.isArray(textContent.items)) {
		try {
			// pdfjs 3.11.174: the container needs the `textLayer` class and the `--scale-factor`
			// variable equal to viewport.scale (TextLayerRenderTask reads both); the task fills the
			// container with transparent spans and resolves its promise when the page is laid out.
			textLayer.classList.add('textLayer');
			textLayer.style.setProperty('--scale-factor', String(viewport.scale));
			const task = renderTextLayer({ textContent, container: textLayer, viewport, textDivs: [] });
			styleTextLayer(textLayer, viewport);
			if (task && task.promise && typeof task.promise.then === 'function') {
				// the page counts as rendered only after the text layer is laid out; give every span
				// pdfjs made the Reader's text-layer class too, so the layer holds one kind of span
				// (the check counts .reader-textlayer-item) whatever path built it
				return task.promise.then(() => {
					markTextLayerSpans(textLayer);
				}).catch(() => undefined);
			}
			markTextLayerSpans(textLayer);
			return Promise.resolve();
		} catch {
			// fall through to the manual layout below
		}
	}
	// manual layout (no pdfjs renderTextLayer, or it threw): place every text item over the canvas with
	// the same viewport, so the selection sits on the words the canvas shows.
	const scale = viewport.scale ?? 1;
	const toPoint = typeof viewport.convertToViewportPoint === 'function'
		? (x: number, y: number) => viewport.convertToViewportPoint!(x, y)
		: (x: number, y: number) => [x * scale, viewport.height - y * scale];
	for (const item of textContent.items) {
		if (!item.str || !item.transform) {
			continue;
		}
		const span = appendTo(textLayer, $('span.reader-textlayer-item'));
		span.textContent = item.str;
		const fontSize = (item.height && item.height > 0 ? item.height : 12) * scale;
		// the item's origin in viewport coordinates (PDF y grows up, the DOM y grows down)
		const [px, py] = toPoint(item.transform[4], item.transform[5]);
		span.style.position = 'absolute';
		span.style.left = `${px}px`;
		span.style.top = `${py - fontSize * 0.8}px`;
		span.style.fontSize = `${fontSize}px`;
		span.style.whiteSpace = 'pre';
		span.style.color = 'transparent'; // over the canvas: the page shows, the mouse selects these words
		span.style.lineHeight = '1';
		span.style.transformOrigin = '0 0';
		// scale the span horizontally by the text matrix's own a component (the horizontal scale), so the
		// selected words sit on the words the canvas shows (ticket DEMOW-0121 item 2: the old
		// width / (length * fontSize * 0.5) approximation stretched the text and the selection landed on
		// the wrong lines). Fall back to the old estimate when a is missing.
		const a = Array.isArray(item.transform) && item.transform[0] ? item.transform[0] : 0;
		let scaleX = 0;
		if (a > 0 && fontSize > 0) {
			scaleX = a / fontSize; // a already carries the font scale; dividing by fontSize normalises it
		} else if (item.width && item.width > 0 && scale > 0) {
			scaleX = (item.width * scale) / Math.max(1, item.str.length * fontSize * 0.5);
		}
		if (scaleX > 0) {
			span.style.transform = `scaleX(${Math.max(0.01, Math.min(4, scaleX))})`;
		}
	}
	return Promise.resolve();
}

/** pdfjs text layer CSS: transparent spans over the canvas so the mouse selects the words. */
function styleTextLayer(textLayer: HTMLElement, viewport: { width: number; height: number }): void {
	// the text layer's spans are its direct children (no selector: the lint prefers direct access)
	for (let el = textLayer.firstElementChild; el; el = el.nextElementSibling) {
		if (isHTMLElement(el)) {
			// the words must not be drawn twice: the canvas already shows them, so the text layer spans
			// are transparent and only carry the selection (ticket DEMOW-0125). Set both the inline style
			// and a class so a pdfjs class rule cannot win over it.
			el.style.color = 'transparent';
			el.style.setProperty('color', 'transparent', 'important');
			el.classList.add('reader-textlayer-span');
			if (!el.style.position) {
				el.style.position = 'absolute';
			}
		}
	}
	textLayer.style.position = 'absolute';
	textLayer.style.inset = '0';
	textLayer.style.overflow = 'hidden';
	textLayer.style.lineHeight = '1';
	textLayer.style.opacity = '1';
}

/**
 * Gives every span the text layer holds the Reader's text-layer class, so the layer holds one kind of
 * span whatever built it (pdfjs' renderTextLayer makes plain spans; the manual layout makes
 * `.reader-textlayer-item` spans). A check that counts `.reader-textlayer-item` then sees the layer's
 * words on both paths, and the transparent colour keeps the words drawn once by the canvas (B2, DEMOW-0125).
 */
function markTextLayerSpans(textLayer: HTMLElement): void {
	// the words of the layer are its direct children (no selector: the lint prefers direct access, the
	// same way styleTextLayer walks the layer above)
	for (let el = textLayer.firstElementChild; el; el = el.nextElementSibling) {
		if (isHTMLElement(el)) {
			el.classList.add('reader-textlayer-item');
		}
	}
}

/** Appends a toolbar button (codicon glyph + title) and returns it. */
function appendButton(parent: HTMLElement, className: string, title: string, iconId: string): HTMLButtonElement {
	const button = appendTo(parent, $('button', { type: 'button', title }) as HTMLButtonElement);
	// dom.ts `$` does not read a `className` option, so set the class directly: the button needs its class
	// for the theme CSS and for a check to find it (ticket DEMOW-0126: the toolbar buttons had no class).
	button.className = className;
	const icon = appendTo(button, $('span'));
	icon.className = `codicon codicon-${iconId}`;
	button.style.display = 'inline-flex';
	button.style.alignItems = 'center';
	button.style.justifyContent = 'center';
	button.style.cursor = 'pointer';
	// theme colours so the button is visible in dark AND light (a white default button made the icon
	// hard to see in dark; ticket DEMOW-0121 item 3). --vscode-button-background is the workbench's own
	// button colour and is always defined, so the button never falls back to a transparent background.
	button.style.background = 'var(--vscode-button-background, #4d4d4d)';
	button.style.color = 'var(--vscode-button-foreground, #ffffff)';
	button.style.border = '1px solid var(--vscode-button-border, transparent)';
	button.style.borderRadius = '4px';
	button.style.padding = '2px 6px';
	return button;
}

/** Appends a child and returns it. */
function appendTo<T extends HTMLElement>(parent: HTMLElement, child: T): T {
	parent.appendChild(child);
	return child;
}

/** Appends an element with text and returns it. */
function appendText(parent: HTMLElement, className: string, text: string): HTMLElement {
	const el = appendTo(parent, $(className) as HTMLElement);
	el.textContent = text;
	return el;
}