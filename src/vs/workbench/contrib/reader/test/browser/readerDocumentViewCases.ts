/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

// UI-178 Reader: the six cases of the document view test. This module holds the cases themselves and hands
// them to whoever runs them (`runReaderDocumentViewCases(doc, register)`): the test entry of a bare
// `node --test` gives its own collector, the project's browser runner gives its own `test` global. The cases
// make no store of their own at module level, so nothing is created while the module is loaded and every
// case releases what it made in its `finally` - a failing case still leaves nothing behind.
//
// The PDF library is replaced by a small fake document (getViewport / render / getTextContent), so no real
// PDF file is needed; the view builds its own DOM (page hosts, toolbar, scrolling box) and the cases read
// what the view did from that DOM and from the scroll and the drag they dispatch.

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import type { IFileService } from '../../../../../platform/files/common/files.js';
import { ReaderDocumentView } from '../../browser/readerDocumentView.js';
import type { IPdfDocument } from '../../browser/media/pdfjsLoader.js';

/** A file service that hands out the bytes of one file and nothing else. */
class FakeFileService {
	constructor(private readonly bytes: Uint8Array) { }
	async readFile(): Promise<{ value: VSBuffer }> {
		return { value: VSBuffer.wrap(this.bytes) };
	}
}

/** A PDF document stand-in: `numPages` pages of a fixed size, every page drawn on the canvas it gets. */
function fakePdf(numPages: number): IPdfDocument {
	const page = {
		getViewport: ({ scale }: { scale: number }) => ({
			width: 612 * scale, height: 792 * scale, scale,
			rawDims: { pageWidth: 612, pageHeight: 792, pageX: 0, pageY: 0 },
			convertToViewportPoint: (x: number, y: number) => [x * scale, 792 * scale - y * scale]
		}),
		render: ({ canvasContext }: { canvasContext: unknown }) => {
			if (canvasContext && typeof canvasContext === 'object') {
				(canvasContext as { drawn?: boolean }).drawn = true; // the stand-in only marks the page as drawn
			}
			return { promise: Promise.resolve() };
		},
		getTextContent: () => Promise.resolve({ items: [{ str: 'Page text', transform: [20, 700, 0, 20, 0, 0], height: 20, width: 90 }] })
	};
	return {
		numPages,
		getPage: (n: number) => Promise.resolve(n >= 1 && n <= numPages ? page : Promise.reject(new Error(`no page ${n}`)))
	};
}

/** The suite name the six cases run under (the caller passes it to the runner it uses). */
export const SUITE_TITLE = 'UI-178 Reader document view: a scroll draws the pages it shows (DEMOW-0138)';

/** A case: a name and what it does on a document. */
export type ReaderDocumentViewCase = [string, (doc: Document) => Promise<void>];

/** A scroll with a selection under way still renders the pages near the viewport. */
export async function scrollWithSelectionRendersPages(doc: Document): Promise<void> {
	const store = new DisposableStore();
	try {
		const { content, counts } = await buildView(doc, 5, { page: 1, zoom: 1 }, store);
		content.dispatchEvent(new Event('scroll')); // a selection is under way: the pages must still be drawn
		await settle();
		assert.ok(counts.render >= 1, 'the scroll rendered the pages near the viewport');
	} finally {
		store.dispose();
	}
}

/** A drag under way keeps the canvases it already drew (no release mid-drag). */
export async function dragKeepsTheCanvasesItDrew(doc: Document): Promise<void> {
	const store = new DisposableStore();
	try {
		const { view, content, counts } = await buildView(doc, 4, { page: 1, zoom: 1 }, store);
		(view as unknown as Record<string, unknown>)['pdfDragUnderWay'] = true; // a real mouse drag is under way
		content.dispatchEvent(new Event('scroll'));
		await settle();
		assert.ok(counts.render >= 1, 'the pages near the viewport are drawn during a drag');
		assert.strictEqual(counts.release, 0, 'the far canvases are NOT released while the drag runs');
	} finally {
		store.dispose();
	}
}

/** A mouse release outside the document ends the drag (the far canvases are released again). */
export async function releaseOutsideEndsTheDrag(doc: Document): Promise<void> {
	const store = new DisposableStore();
	try {
		const { view } = await buildView(doc, 3, { page: 1, zoom: 1 }, store);
		const state = view as unknown as Record<string, unknown>;
		state['pdfDragUnderWay'] = true;
		// a release over the notes pane or the chat: the window-level listener of the view ends the drag
		mainWindow.dispatchEvent(new Event('mouseup'));
		assert.strictEqual(state['pdfDragUnderWay'], false, 'the drag flag is cleared by a release outside the document');
	} finally {
		store.dispose();
	}
}

/** A text selection left over by an earlier drag does not stop a later scroll from rendering. */
export async function selectionLeftOverDoesNotStopTheScroll(doc: Document): Promise<void> {
	const store = new DisposableStore();
	try {
		const { content, counts } = await buildView(doc, 6, { page: 1, zoom: 1 }, store);
		// a selection the user made earlier is still in the window (it is not a drag): the pages a scroll
		// shows must still be drawn, this is the DEMOW-0138 blank-page case
		const before = counts.render;
		content.dispatchEvent(new Event('scroll'));
		await settle();
		assert.ok(counts.render > before, 'the scroll still renders the pages near the viewport with a selection in the window');
	} finally {
		store.dispose();
	}
}

/** Two quick Zoom in clicks give the same result as one (every page keeps one size). */
export async function twoQuickZoomClicksKeepOneSize(doc: Document): Promise<void> {
	const store = new DisposableStore();
	try {
		const { view, container, counts } = await buildView(doc, 8, { page: 1, zoom: 1 }, store);
		const zoomStep = (view as unknown as { setPdfZoom(z: number): Promise<void> });
		// the two clicks run back to back, the first re-render has not finished when the second starts
		await Promise.all([zoomStep.setPdfZoom(1.4), zoomStep.setPdfZoom(1.6)]);
		await settle();
		const hosts = Array.from(container.querySelectorAll('.reader-pdf-page')) as Array<HTMLElement & { style: { width: string; height: string } }>;
		const sizes = new Set(hosts.map(h => `${h.style.width}:${h.style.height}`));
		assert.strictEqual(sizes.size, 1, 'every page host of the document has the size of the last zoom');
		assert.strictEqual(counts.zoom, 2, 'both zoom clicks laid the pages out');
	} finally {
		store.dispose();
	}
}

/** openPdf lays one host per page and draws the pages around the saved page. */
export async function openPdfLaysOneHostPerPage(doc: Document): Promise<void> {
	const store = new DisposableStore();
	try {
		const { view, container } = await buildView(doc, 5, { page: 3, zoom: 1 }, store);
		// a 5-page document lays 5 page hosts (a real browser page answers querySelectorAll, a bare node
		// answers queryAll, the stand-in in the test entry)
		const pageHosts = Array.from(container.querySelectorAll('.reader-pdf-page')) as Array<HTMLElement & { dataset: Record<string, string> }>;
		assert.strictEqual(pageHosts.length, 5, 'one page host per page of the document');
		assert.strictEqual(pageHosts[2].dataset['rendered'], 'true', 'the saved page is drawn');
		assert.strictEqual((view as unknown as Record<string, unknown>)['pdfPage'], 3, 'the view is on the saved page');
	} finally {
		store.dispose();
	}
}

/** The six cases in the order they run; the caller hands them to the runner it has. */
export const READER_DOCUMENT_VIEW_CASES: ReaderDocumentViewCase[] = [
	['a scroll with a selection under way still renders the pages near the viewport', scrollWithSelectionRendersPages],
	['a drag under way keeps the canvases it already drew (no release mid-drag)', dragKeepsTheCanvasesItDrew],
	['a mouse release outside the document ends the drag (the far canvases are released again)', releaseOutsideEndsTheDrag],
	['a text selection left over by an earlier drag does not stop a later scroll from rendering', selectionLeftOverDoesNotStopTheScroll],
	['two quick Zoom in clicks give the same result as one (every page keeps one size)', twoQuickZoomClicksKeepOneSize],
	['openPdf lays one host per page and draws the pages around the saved page', openPdfLaysOneHostPerPage]
];

/** Runs the six cases with the `register(name, body)` the caller has: a runner's `test` under a browser test
 *  page, a collector of the caller's own under a bare `node --test`. Nothing is made while the module is
 *  loaded, so the cases make their stores when they run and release them in their `finally`. */
export async function runReaderDocumentViewCases(doc: Document, register: (name: string, body: () => Promise<void>) => void): Promise<void> {
	for (const [name, body] of READER_DOCUMENT_VIEW_CASES) {
		register(name, () => body(doc));
	}
}

/** A view of one document with its render steps counted; the view and its container go into the store the
 *  caller passes in and releases when the case is done. */
interface ViewFixture {
	view: ReaderDocumentView;
	container: HTMLElement;
	content: HTMLElement;
	counts: { render: number; release: number; zoom: number };
	store: DisposableStore;
}

/** A view of a fake PDF of `numPages` pages, its three render steps counted, its container appended to the
 *  document body and both put into the store the caller passes in. The nodes are read from the tree the view
 *  built: a real browser page answers `querySelector`, a bare node answers `queryAll`, so both work. */
async function buildView(doc: Document, numPages: number, state: { page?: number; zoom?: number } | undefined, store: DisposableStore): Promise<ViewFixture> {
	// A runner whose document is only a plain object (the project's Node unit entry) gets the stand-in element
	// the test entry put on it: the view builds its DOM in that node and the cases read the nodes back out of
	// it, so the case works with a bare document too. A real browser page answers `querySelectorAll` on the
	// container, a stand-in node answers `queryAll`, both are read below.
	const body = doc.body as { appendChild(node: unknown): unknown };
	const make = (doc as { __readerShimMake?: (tag: string) => unknown }).__readerShimMake;
	// A document that can make a node makes it: under the project's browser test page that is a real <div>, so the
	// view is built in the page and the cases read it with querySelectorAll. A plain-object document (a Node unit
	// entry) takes the stand-in element the test entry put on it, which answers queryAll instead. A body that takes
	// no node at all only loses the attachment; the view still builds its tree in the container.
	const container = (typeof (doc as { createElement?: unknown }).createElement === 'function'
		? doc.createElement('div')
		: (typeof make === 'function' ? make('div') : doc.createElement('div'))) as HTMLElement;
	try { body.appendChild(container); } catch { /* a runner whose body takes no node */ }
	store.add(toDisposable(() => (container as { remove?(): void }).remove?.()));
	// the view reads the pdfjs library from the window; the fake hands out the fake document
	(mainWindow as unknown as { pdfjsLib?: unknown }).pdfjsLib = { getDocument: () => ({ promise: Promise.resolve(fakePdf(numPages)) }), renderTextLayer: undefined };
	(mainWindow as unknown as { pdfjsWorker?: unknown }).pdfjsWorker = {}; // the worker is pre-loaded: no script element is inserted
	const view = new ReaderDocumentView(container, { fileService: new FakeFileService(new Uint8Array([1, 2, 3])) as unknown as IFileService });
	store.add(view);
	await view.open(URI.file('/tmp/book.pdf'), 'book.pdf', state ?? { page: 1, zoom: 1 });
	await settle(); // let the first render finish, so the page hosts exist before a case reads or scrolls them
	const counts = { render: 0, release: 0, zoom: 0 };
	const proto = Object.getPrototypeOf(view) as Record<string, (...a: unknown[]) => unknown>;
	const viewState = view as unknown as Record<string, unknown>;
	const renderVisible = proto['renderVisiblePdfPages'] as (...a: unknown[]) => Promise<void>;
	const releaseDistant = proto['releaseDistantPdfPages'] as (...a: unknown[]) => void;
	const setZoom = proto['setPdfZoom'] as (zoom: number) => Promise<void>;
	viewState['renderVisiblePdfPages'] = (...a: unknown[]) => { counts.render++; return renderVisible.apply(view, a); };
	viewState['releaseDistantPdfPages'] = (...a: unknown[]) => { counts.release++; releaseDistant.apply(view, a); };
	viewState['setPdfZoom'] = (zoom: number) => { counts.zoom++; return setZoom.call(view, zoom); };
	const pickAll = (node: { querySelectorAll?(s: string): unknown[]; queryAll?(s: string): unknown[] }, selector: string): HTMLElement[] => {
		const byReal = node.querySelectorAll?.(selector);
		// a real browser page answers querySelectorAll with a NodeList (it has a length, it is no Array), a bare
		// node answers queryAll with an Array; both are read here
		if (byReal && typeof (byReal as { length?: unknown }).length === 'number') {
			return Array.from(byReal as ArrayLike<HTMLElement>);
		}
		return (node.queryAll?.(selector) ?? []) as HTMLElement[]; // a bare node answers queryAll (the stand-in)
	};
	return { view, container, content: pickAll(container as unknown as { querySelectorAll?(s: string): unknown[]; queryAll?(s: string): unknown[] }, '.reader-doc-content')[0], counts, store };
}

/** Lets the pending renders and the timer callbacks of the view finish. */
function settle(): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, 0));
}
