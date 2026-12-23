/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, EventType, clearNode } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { renderMarkdown } from '../../../../base/browser/markdownRenderer.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { readerKindForFileName, ReaderKind } from '../common/reader.js';
import { loadPdfJs, IPdfDocument } from './media/pdfjsLoader.js';

/**
 * UI-178 Reader: the left column of a Reader card. It shows one document:
 * - PDF: page by page (canvas + a transparent selectable text layer, pdfjs 3.11.174);
 * - Markdown (.md): rendered HTML (the source text stays selectable);
 * - plain text / anything else: a `<pre>` block, selectable.
 * A file is read through `IFileService`; the document bytes are kept only in memory.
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

export class ReaderDocumentView extends Disposable {

	private readonly element: HTMLElement;
	private readonly content: HTMLElement;
	private readonly toolbar: HTMLElement;
	private readonly pageLabel: HTMLElement;
	private readonly disposables = new DisposableStore();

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

	constructor(parent: HTMLElement, options: IReaderDocumentViewOptions) {
		super();
		this.options = options;
		this.fileService = options.fileService;

		this.element = document.createElement('div');
		this.element.className = 'reader-document-view';
		parent.appendChild(this.element);
		this._register(this.disposables);

		this.toolbar = document.createElement('div');
		this.toolbar.className = 'reader-doc-toolbar';
		this.element.appendChild(this.toolbar);

		this.pageLabel = document.createElement('span');
		this.pageLabel.className = 'reader-doc-page-label';
		this.pageLabel.style.display = 'none';
		this.toolbar.appendChild(this.pageLabel);

		this.content = document.createElement('div');
		this.content.className = 'reader-doc-content';
		this.content.style.position = 'relative';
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
		clearNode(this.content);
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
		this.attachSelectionMenu(this.content, 'document');
	}

	private openMarkdown(markdown: string): void {
		const box = appendTo(this.content, $('div.reader-doc-markdown'));
		box.style.padding = '12px';
		try {
			const rendered = renderMarkdown(new MarkdownString(markdown), {}, box);
			box.appendChild(rendered.element);
		} catch {
			box.textContent = markdown; // a markdown that cannot be rendered still shows its text
		}
		this.attachSelectionMenu(box, 'document');
	}

	private async openPdf(bytes: Uint8Array): Promise<void> {
		const host = appendTo(this.content, $('div.reader-pdf-pages'));
		host.style.display = 'flex';
		host.style.flexDirection = 'column';
		host.style.gap = '12px';
		host.style.alignItems = 'center';
		host.style.height = '100%';
		host.style.overflowY = 'auto';
		host.style.padding = '8px 0';

		const status = appendTo(host, $('div.reader-pdf-status', undefined, 'Loading the PDF...'));
		status.style.fontSize = '12px';
		const token = this.pdfRenderToken;
		try {
			const pdfjsLib = await loadPdfJs();
			if (token !== this.pdfRenderToken) {
				return; // the card moved to another document while loading
			}
			const pdf = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
			this.pdfDoc = pdf;
			clearNode(host);
			this.pageLabel.style.display = 'inline-block';
			const total = pdf.numPages;
			this.pdfPageHosts = [];
			for (let i = 1; i <= total; i++) {
				const pageHost = appendTo(host, $('div.reader-pdf-page'));
				pageHost.dataset.page = String(i);
				this.pdfPageHosts.push(pageHost);
				this._register(addDisposableListener(pageHost, EventType.CONTEXT_MENU, e => {
					this.onPdfContextMenu(e as MouseEvent, i);
				}));
			}
			this.updatePageLabel();
			await this.renderPdfRange(host, pdf, 1, Math.min(total, 3), token);
			// lazy-render the rest when the user scrolls near them
			this._register(addDisposableListener(host, EventType.SCROLL, () => {
				void this.renderVisiblePdfPages(host, pdf, token);
			}, { passive: true }));
		} catch (err) {
			if (token !== this.pdfRenderToken) {
				return;
			}
			clearNode(host);
			this.showError(`Could not render the PDF: ${(err as Error | undefined)?.message || String(err)}`);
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
				const viewport = page.getViewport({ scale: this.pdfZoom * 1.4 }); // 1.4 keeps a page readable in a ~58% column at zoom 1
				const canvas = appendTo(pageHost, $('canvas.reader-pdf-canvas')) as HTMLCanvasElement;
				canvas.width = Math.floor(viewport.width);
				canvas.height = Math.floor(viewport.height);
				const context = canvas.getContext('2d');
				await page.render({ canvasContext: context, viewport }).promise;
				const textLayer = appendTo(pageHost, $('div.reader-pdf-textlayer'));
				textLayer.style.position = 'absolute';
				textLayer.style.inset = '0';
				const textContent = await page.getTextContent();
				if (token !== this.pdfRenderToken || !pageHost.isConnected) {
					continue;
				}
				renderTextLayerSafe(textContent, textLayer, viewport);
				pageHost.style.position = 'relative';
				pageHost.dataset.rendered = 'true';
				delete pageHost.dataset.rendering;
			} catch (err) {
				pageHost.dataset.rendering = 'false';
				appendText(pageHost, 'div.reader-pdf-page-error', `Could not render page ${i}: ${(err as Error | undefined)?.message || String(err)}`);
			}
		}
	}

	private async renderVisiblePdfPages(host: HTMLElement, pdf: IPdfDocument, token: number): Promise<void> {
		const rect = host.getBoundingClientRect();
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
		this._register(addDisposableListener(container, EventType.CONTEXT_MENU, e => {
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

/** pdfjs `renderTextLayer` when the bundle exports it; a plain item list otherwise (still selectable text). */
function renderTextLayerSafe(textContent: { items: ReadonlyArray<{ str?: string; transform?: number[]; height?: number }> }, textLayer: HTMLElement, viewport: { width: number; height: number }): void {
	// pdfjs 3.11.174: the UMD bundle may expose renderTextLayer on the window; both are tried, the item fallback always works
	const win = mainWindow as Window & { renderTextLayer?: (options: { textContent: unknown; container: HTMLElement; viewport: unknown; textDivs: unknown[] }) => void };
	if (typeof win.renderTextLayer === 'function' && textContent.items) {
		try {
			win.renderTextLayer({ textContent, container: textLayer, viewport, textDivs: [] });
			return;
		} catch {
			// fall through to the simple list
		}
	}
	const list = appendTo(textLayer, $('div.reader-textlayer-fallback'));
	list.style.position = 'absolute';
	list.style.inset = '0';
	list.style.overflow = 'hidden';
	for (const item of textContent.items) {
		if (!item.str) {
			continue;
		}
		const span = appendTo(list, $('span.reader-textlayer-item'));
		span.textContent = item.str;
		if (item.transform) {
			span.style.position = 'absolute';
			span.style.left = `${item.transform[4]}px`;
			span.style.top = `${viewport.height - item.transform[5] - (item.height ?? 12)}px`;
			span.style.fontSize = `${item.height ?? 12}px`;
			span.style.whiteSpace = 'pre';
		}
	}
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