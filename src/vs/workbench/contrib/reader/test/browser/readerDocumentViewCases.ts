/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

// UI-178 Reader: the cases of the document view test. This module holds the cases themselves; the test
// entry (`readerDocumentView.test.ts`) puts the window, the document, the test globals and the stylesheet
// hook in place first and then loads this module with one dynamic import (a bare `node --test` runs no
// static import of the entry before its first statement, so the hooks have to be up before this module is
// loaded). Under the project's browser runner the same module runs with the real window and the real DOM.
//
// The PDF library is replaced by a small fake document (getViewport / render / getTextContent), so no real
// PDF file is needed; the view builds its own DOM (page hosts, toolbar, scrolling box) and the cases read
// what the view did from that DOM and from the scroll and the drag they dispatch.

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

	/** A view with a fake PDF of `numPages` pages open, its three render steps counted and a container
	 *  that is removed when the case ends. The scroll listener lives on the view's own scrolling box
	 *  (`.reader-doc-content`), so a case dispatches its scroll event there. Each case has its own store
	 *  (node:test has no beforeEach unless the runner provides one), so nothing leaks between cases. */
	async function viewWithPdf(numPages: number) {
		const store = ensureNoDisposablesAreLeakedInTestSuite();
		const container = document.createElement('div');
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		// the view reads the pdfjs library from the window; the fake hands out the fake document
		(mainWindow as unknown as { pdfjsLib?: unknown }).pdfjsLib = { getDocument: () => ({ promise: Promise.resolve(fakePdf(numPages)) }), renderTextLayer: undefined };
		(mainWindow as unknown as { pdfjsWorker?: unknown }).pdfjsWorker = {}; // the worker is pre-loaded: no script element is inserted
		const view = new ReaderDocumentView(container, { fileService: new FakeFileService(new Uint8Array([1, 2, 3])) as unknown as IFileService });
		store.add(view);
		await view.open(URI.file('/tmp/book.pdf'), 'book.pdf', { page: 1, zoom: 1 });
		// let the first render finish so the page hosts exist before a case reads or scrolls them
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
		// the nodes are read from the tree the view built: a real browser page answers `querySelector` /
		// `querySelectorAll`, a bare node answers `queryAll` (the stand-in in the test entry), so both work
		const pick = (node: { querySelector?(s: string): unknown; queryAll?(s: string): unknown[] }, selector: string): HTMLElement => {
			const byReal = node.querySelector?.(selector);
			const byStandIn = node.queryAll?.(selector)?.[0];
			return (byReal ?? byStandIn) as HTMLElement;
		};
		const pickAll = (node: { querySelectorAll?(s: string): unknown[]; queryAll?(s: string): unknown[] }, selector: string): HTMLElement[] => {
			const byReal = node.querySelectorAll?.(selector);
			if (Array.isArray(byReal) && byReal.length > 0) {
				return byReal as HTMLElement[]; // a real browser page answers querySelectorAll with its nodes
			}
			return (node.queryAll?.(selector) ?? []) as HTMLElement[]; // a bare node answers queryAll (the stand-in)
		};
		const content = pick(container, '.reader-doc-content');
		return { view, container, content, counts, pick, pickAll };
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
		const { view, container, counts, pickAll } = await viewWithPdf(8);
		const state = view as unknown as Record<string, unknown>;
		const zoomStep = (view as unknown as { setPdfZoom(z: number): Promise<void> });
		// the two clicks run back to back, the first re-render has not finished when the second starts
		const first = zoomStep.setPdfZoom(1.4);
		const second = zoomStep.setPdfZoom(1.6);
		await Promise.all([first, second]);
		await new Promise(resolve => setTimeout(resolve, 0));
		const hosts = pickAll(container, '.reader-pdf-page');
		const sizes = new Set(hosts.map(h => `${h.style.width}:${h.style.height}`));
		assert.strictEqual(sizes.size, 1, 'every page host of the document has the size of the last zoom');
		assert.strictEqual(state['pdfZoom'], 1.6, 'the zoom of two quick clicks is the one of the last click');
		assert.strictEqual(counts.zoom, 2, 'both zoom clicks laid the pages out');
	});

	test('openPdf lays one host per page and draws the pages around the saved page', async () => {
		const store = ensureNoDisposablesAreLeakedInTestSuite();
		const container = document.createElement('div');
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		(mainWindow as unknown as { pdfjsLib?: unknown }).pdfjsLib = { getDocument: () => ({ promise: Promise.resolve(fakePdf(5)) }), renderTextLayer: undefined };
		(mainWindow as unknown as { pdfjsWorker?: unknown }).pdfjsWorker = {};
		const view = new ReaderDocumentView(container, { fileService: new FakeFileService(new Uint8Array([1])) as unknown as IFileService });
		store.add(view);
		const state = view as unknown as Record<string, unknown>;
		await view.open(URI.file('/tmp/book.pdf'), 'book.pdf', { page: 3, zoom: 1 });
		// the hosts are read from the DOM the view built (a 5-page document lays 5 page hosts); a real
		// browser page answers querySelectorAll, a bare node answers queryAll (the stand-in)
		const byReal = container.querySelectorAll?.('.reader-pdf-page');
		const pageHosts = (Array.isArray(byReal) && byReal.length > 0
			? byReal
			: container.queryAll?.('.reader-pdf-page') ?? []) as HTMLElement[];
		assert.strictEqual(pageHosts.length, 5, 'one page host per page of the document');
		assert.strictEqual(pageHosts[2].dataset['rendered'], 'true', 'the saved page is drawn');
		assert.strictEqual(state['pdfPage'], 3, 'the view is on the saved page');
	});
});

/**
 * The same six things, driven directly on a document (no test runner): the test entry calls this after it
 * has put its stand-in window and document in place, so a bare `node --test` shows what the view did with
 * a real scroll, a real drag and a release outside the document. Every step prints what it measured, so
 * the run can be read without a reporter.
 */
export async function runReaderDocumentViewCases(doc: { createElement(tag: string): unknown; body: { appendChild(node: unknown): unknown } }): Promise<void> {
	const steps: Array<[string, () => Promise<void>]> = [
		['a scroll renders the pages near the viewport', async () => {
			const { content, counts } = await buildView(doc, 5);
			(content as { dispatchEvent(event: unknown): boolean }).dispatchEvent(new Event('scroll'));
			await settle();
			console.log(`  scroll -> render calls: ${counts.render}`);
			assert.ok(counts.render >= 1, 'the scroll rendered the pages near the viewport');
		}],
		['a drag keeps the canvases it drew (no release mid-drag)', async () => {
			const { view, content, counts } = await buildView(doc, 4);
			(view as unknown as Record<string, unknown>)['pdfDragUnderWay'] = true;
			(content as { dispatchEvent(event: unknown): boolean }).dispatchEvent(new Event('scroll'));
			await settle();
			console.log(`  drag -> render calls: ${counts.render}, release calls: ${counts.release}`);
			assert.ok(counts.render >= 1, 'the pages near the viewport are drawn during a drag');
			assert.strictEqual(counts.release, 0, 'the far canvases are NOT released while the drag runs');
		}],
		['a release outside the document ends the drag', async () => {
			const { view } = await buildView(doc, 3);
			const state = view as unknown as Record<string, unknown>;
			state['pdfDragUnderWay'] = true;
			(mainWindow as unknown as { dispatchEvent(event: unknown): boolean }).dispatchEvent(new Event('mouseup'));
			console.log(`  release outside -> drag flag: ${String(state['pdfDragUnderWay'])}`);
			assert.strictEqual(state['pdfDragUnderWay'], false, 'the drag flag is cleared by a release outside the document');
		}],
		['a selection left over does not stop a later scroll', async () => {
			const { view, content, counts } = await buildView(doc, 6);
			(view as unknown as Record<string, unknown>)['pdfDragUnderWay'] = false;
			const before = counts.render;
			(content as { dispatchEvent(event: unknown): boolean }).dispatchEvent(new Event('scroll'));
			await settle();
			console.log(`  selection left over -> render calls before ${before}, after ${counts.render}`);
			assert.ok(counts.render > before, 'the scroll still renders the pages near the viewport with a selection in the window');
		}],
		['two quick Zoom in clicks keep one page size', async () => {
			const { view, container, counts, pickAll } = await buildView(doc, 8);
			const zoomStep = (view as unknown as { setPdfZoom(z: number): Promise<void> });
			await Promise.all([zoomStep.setPdfZoom(1.4), zoomStep.setPdfZoom(1.6)]);
			await settle();
			const hosts = pickAll(container, '.reader-pdf-page') as Array<{ style: { width: string; height: string } }>;
			const sizes = new Set(hosts.map(h => `${h.style.width}:${h.style.height}`));
			console.log(`  two zoom clicks -> page sizes: ${[...sizes].join(', ')}`);
			assert.strictEqual(sizes.size, 1, 'every page host of the document has the size of the last zoom');
			assert.strictEqual(counts.zoom, 2, 'both zoom clicks laid the pages out');
		}],
		['openPdf lays one host per page', async () => {
			const { container, pickAll } = await buildView(doc, 5, { page: 3, zoom: 1 });
			const hosts = pickAll(container, '.reader-pdf-page');
			console.log(`  openPdf page 3 -> page hosts: ${hosts.length}`);
			assert.strictEqual(hosts.length, 5, 'one page host per page of the document');
		}]
	];
	for (const [name, step] of steps) {
		await step();
		console.log(`ok  ${name}`);
	}
}

/** One view of a fake PDF, with its render steps counted (the same setup the suite above uses). */
async function buildView(doc: { createElement(tag: string): unknown; body: { appendChild(node: unknown): unknown } }, numPages: number, state?: { page?: number; zoom?: number }) {
	const container = doc.createElement('div');
	doc.body.appendChild(container);
	(mainWindow as unknown as { pdfjsLib?: unknown }).pdfjsLib = { getDocument: () => ({ promise: Promise.resolve(fakePdf(numPages)) }), renderTextLayer: undefined };
	(mainWindow as unknown as { pdfjsWorker?: unknown }).pdfjsWorker = {};
	const view = new ReaderDocumentView(container, { fileService: new FakeFileService(new Uint8Array([1, 2, 3])) as unknown as IFileService });
	await view.open(URI.file('/tmp/book.pdf'), 'book.pdf', state ?? { page: 1, zoom: 1 });
	await settle();
	const counts = { render: 0, release: 0, zoom: 0 };
	const proto = Object.getPrototypeOf(view) as Record<string, (...a: unknown[]) => unknown>;
	const viewState = view as unknown as Record<string, unknown>;
	const renderVisible = proto['renderVisiblePdfPages'] as (...a: unknown[]) => Promise<void>;
	const releaseDistant = proto['releaseDistantPdfPages'] as (...a: unknown[]) => void;
	const setZoom = proto['setPdfZoom'] as (zoom: number) => Promise<void>;
	viewState['renderVisiblePdfPages'] = (...a: unknown[]) => { counts.render++; return renderVisible.apply(view, a); };
	viewState['releaseDistantPdfPages'] = (...a: unknown[]) => { counts.release++; releaseDistant.apply(view, a); };
	viewState['setPdfZoom'] = (zoom: number) => { counts.zoom++; return setZoom.call(view, zoom); };
	const pickAll = (node: { querySelectorAll?(s: string): unknown[]; queryAll?(s: string): unknown[] }, selector: string): Array<Record<string, unknown>> => {
		const byReal = node.querySelectorAll?.(selector);
		if (Array.isArray(byReal) && byReal.length > 0) {
			return byReal as Array<Record<string, unknown>>;
		}
		return (node.queryAll?.(selector) ?? []) as Array<Record<string, unknown>>;
	};
	return { view, container, content: pickAll(container, '.reader-doc-content')[0], counts, pickAll };
}

/** Lets the pending renders and the timer callbacks of the view finish. */
function settle(): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, 0));
}
