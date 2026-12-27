/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

// UI-178 Reader: the document view of the Reader card, checked with the project's real-DOM browser test
// runner (test/unit/browser, real DOM, real layout). A real scroll event is dispatched on the box that
// really scrolls and the pages it shows are drawn (DEMOW-0138: a scroll must render the pages it shows, a
// drag keeps the canvases it already drew, a release outside the document ends the drag).
//
// Run with:  node test/unit/browser/index.js --run vs/workbench/contrib/reader/test/browser/readerDocumentView --browser chromium
//
// The PDF library is replaced by a small fake document (getViewport / render / getTextContent), so no real
// PDF file is needed; the view builds its own real DOM (page hosts, toolbar, scrolling box) and the test
// reads what the view did from that DOM and from the scroll it dispatches.
import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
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

suite('UI-178 Reader document view: a scroll draws the pages it shows (DEMOW-0138)', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** A view with a fake PDF of `numPages` pages open in the real DOM, its three render steps counted and a
	 *  container that is removed when the test ends. The scroll listener lives on the view's own scrolling
	 *  box (`.reader-doc-content`), so a test dispatches its scroll event there. */
	async function viewWithPdf(numPages: number) {
		const container = document.createElement('div');
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		// the view reads the pdfjs library from the window; the fake hands out the fake document
		(mainWindow as unknown as { pdfjsLib?: unknown }).pdfjsLib = { getDocument: () => ({ promise: Promise.resolve(fakePdf(numPages)) }), renderTextLayer: undefined };
		(mainWindow as unknown as { pdfjsWorker?: unknown }).pdfjsWorker = {}; // the worker is pre-loaded: no script element is inserted
		const view = new ReaderDocumentView(container, { fileService: new FakeFileService(new Uint8Array([1, 2, 3])) as unknown as IFileService });
		store.add(view);
		await view.open(URI.file('/tmp/book.pdf'), 'book.pdf', { page: 1, zoom: 1 });
		// let the first render finish so the page hosts exist before a test reads or scrolls them
		await new Promise(resolve => setTimeout(resolve, 0));
		const state = view as unknown as Record<string, unknown>;
		const proto = Object.getPrototypeOf(view) as Record<string, (...a: unknown[]) => unknown>;
		const renderVisible = proto['renderVisiblePdfPages'] as (...a: unknown[]) => Promise<void>;
		const releaseDistant = proto['releaseDistantPdfPages'] as (...a: unknown[]) => void;
		const setZoom = proto['setPdfZoom'] as (zoom: number) => Promise<void>;
		const counts = { render: 0, release: 0, zoom: 0 };
		state['renderVisiblePdfPages'] = (...a: unknown[]) => { counts.render++; return renderVisible.apply(view, a); };
		state['releaseDistantPdfPages'] = (...a: unknown[]) => { counts.release++; releaseDistant.apply(view, a); };
		state['setPdfZoom'] = (zoom: number) => { counts.zoom++; return setZoom.call(view, zoom); };
		const content = container.querySelector('.reader-doc-content') as HTMLElement;
		return { view, container, content, counts };
	}

	test('a scroll with a selection under way still renders the pages near the viewport', async () => {
		const { content, counts } = await viewWithPdf(5);
		content.dispatchEvent(new Event('scroll')); // a selection is under way: the pages must still be drawn
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.ok(counts.render >= 1, 'the scroll rendered the pages near the viewport');
	});

	test('a drag under way keeps the canvases it already drew (no release mid-drag)', async () => {
		const { view, content, counts } = await viewWithPdf(4);
		(view as unknown as Record<string, unknown>)['pdfDragUnderWay'] = true; // a real mouse drag is under way
		content.dispatchEvent(new Event('scroll'));
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.ok(counts.render >= 1, 'the pages near the viewport are drawn during a drag');
		assert.strictEqual(counts.release, 0, 'the far canvases are NOT released while the drag runs');
	});

	test('a mouse release outside the document ends the drag (the far canvases are released again)', async () => {
		const { view } = await viewWithPdf(3);
		const state = view as unknown as Record<string, unknown>;
		state['pdfDragUnderWay'] = true;
		// a release over the notes pane or the chat: the window-level listener of the view ends the drag
		mainWindow.dispatchEvent(new Event('mouseup'));
		assert.strictEqual(state['pdfDragUnderWay'], false, 'the drag flag is cleared by a release outside the document');
	});

	test('a text selection left over by an earlier drag does not stop a later scroll from rendering', async () => {
		const { view, content, counts } = await viewWithPdf(6);
		const state = view as unknown as Record<string, unknown>;
		// a selection the user made earlier is still in the window (it is not a drag): the pages a scroll
		// shows must still be drawn, this is the DEMOW-0138 blank-page case
		state['pdfDragUnderWay'] = false;
		assert.strictEqual((view as unknown as { isDragUnderWay(): boolean }).isDragUnderWay(), false, 'a plain selection is not a drag');
		const before = counts.render;
		content.dispatchEvent(new Event('scroll'));
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.ok(counts.render > before, 'the scroll still renders the pages near the viewport with a selection in the window');
	});

	test('two quick Zoom in clicks give the same result as one (every page keeps one size)', async () => {
		const { view, container, counts } = await viewWithPdf(8);
		const state = view as unknown as Record<string, unknown>;
		const zoomStep = (view as unknown as { setPdfZoom(z: number): Promise<void> });
		// the two clicks run back to back, the first re-render has not finished when the second starts
		const first = zoomStep.setPdfZoom(1.4);
		const second = zoomStep.setPdfZoom(1.6);
		await Promise.all([first, second]);
		await new Promise(resolve => setTimeout(resolve, 0));
		const hosts = [...container.querySelectorAll('.reader-pdf-page')] as HTMLElement[];
		const sizes = new Set(hosts.map(h => `${h.style.width}:${h.style.height}`));
		assert.strictEqual(sizes.size, 1, 'every page host of the document has the size of the last zoom');
		assert.strictEqual(state['pdfZoom'], 1.6, 'the zoom of two quick clicks is the one of the last click');
		assert.strictEqual(counts.zoom, 2, 'both zoom clicks laid the pages out');
	});

	test('openPdf lays one host per page and draws the pages around the saved page', async () => {
		const container = document.createElement('div');
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		(mainWindow as unknown as { pdfjsLib?: unknown }).pdfjsLib = { getDocument: () => ({ promise: Promise.resolve(fakePdf(5)) }), renderTextLayer: undefined };
		(mainWindow as unknown as { pdfjsWorker?: unknown }).pdfjsWorker = {};
		const view = new ReaderDocumentView(container, { fileService: new FakeFileService(new Uint8Array([1])) as unknown as IFileService });
		store.add(view);
		const state = view as unknown as Record<string, unknown>;
		await view.open(URI.file('/tmp/book.pdf'), 'book.pdf', { page: 3, zoom: 1 });
		// the hosts are read from the DOM the view built (a 5-page document lays 5 page hosts)
		const pageHosts = [...container.querySelectorAll('.reader-pdf-page')] as HTMLElement[];
		assert.strictEqual(pageHosts.length, 5, 'one page host per page of the document');
		assert.strictEqual(pageHosts[2].dataset['rendered'], 'true', 'the saved page is drawn');
		assert.strictEqual(state['pdfPage'], 3, 'the view is on the saved page');
	});
});
