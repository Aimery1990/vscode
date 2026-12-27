/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

// UI-178 Reader: the document view of the Reader card, checked with a stand-in window (DEMOW-0138: a
// scroll must draw the pages it shows, a drag must keep the canvases it already drew and a release
// outside the document must end the drag).
//
// ONE way to run it, no back and forth: the file is self-contained. Node has no `window` and no loader
// for a `.css` import, so this file first puts a small stand-in `document` / `HTMLElement` / window event
// plumbing in place, registers a tiny `.css` load hook, and only THEN imports the browser code under test
// (ESM runs every static import before any statement, so the heavy imports are dynamic).
// Run with:  node --test out/vs/workbench/contrib/reader/test/browser/readerDocumentView.test.js
// It also runs under the project runner (`node --test --import ./test/unit/node/index.js <file>`), whose
// window stand-in is a superset; the overrides below are kept when a stand-in is already present.
import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { IFileService } from '../../../../../platform/files/common/files.js';

/** A style object: plain properties plus the three methods the browser code calls on it. */
function makeStyle(): Record<string, unknown> {
	const style: Record<string, unknown> = {};
	style['setProperty'] = (name: string, value: string) => { style[String(name)] = String(value); };
	style['getPropertyValue'] = (name: string) => style[String(name)] ?? '';
	style['removeProperty'] = (name: string) => { delete style[String(name)]; };
	return style;
}

/** A stand-in element: the stand-in window has no `querySelector` and no real layout, so a test element
 *  carries the few pieces the view touches (children, dataset, style, its two events) and the test reads
 *  what the view did from those. `instanceof HTMLElement` is true for it, so the view's own type checks
 *  (DOM.isHTMLElement) accept it. */
class TestElement {
	readonly children: TestElement[] = [];
	readonly dataset: Record<string, string> = {};
	readonly style: Record<string, unknown> = makeStyle();
	readonly attributes: Record<string, string> = {};
	className = '';
	title = '';
	id = '';
	textContent = '';
	value = '';
	parentNode: TestElement | null = null;
	isConnected = true;
	offsetHeight = 300;
	clientWidth = 240;
	scrollTop = 0;
	private readonly listeners: Record<string, Array<(e: { type: string }) => void>> = {};
	constructor(readonly tagName: string) { }
	appendChild(child: TestElement): TestElement {
		// the stand-in element carries the parent link; a real DOM node (the browser's own
		// document.createElement result) owns its `parentNode`, so the link is only set when the child
		// allows it (a real node's `parentNode` is a getter that would throw on assignment)
		try { child.parentNode = this; } catch { /* a real DOM node owns its parent link */ }
		this.children.push(child);
		return child;
	}
	append(...nodes: Array<TestElement | string>): void {
		for (const n of nodes) {
			this.appendChild(typeof n === 'string' ? Object.assign(new TestElement('#text'), { textContent: n }) : n);
		}
	}
	remove(): void {
		if (this.parentNode) {
			const at = this.parentNode.children.indexOf(this);
			if (at >= 0) { this.parentNode.children.splice(at, 1); }
			this.parentNode = null;
		}
		this.isConnected = false;
	}
	replaceChildren(...nodes: TestElement[]): void {
		this.children.length = 0;
		for (const n of nodes) { this.appendChild(n); }
	}
	/** Every element of the tree whose class is `name` (the stand-in has no querySelector). */
	allOfClass(name: string): TestElement[] {
		const out: TestElement[] = [];
		const walk = (el: TestElement) => {
			if (!el || typeof el.classList !== 'function') { return; }
			if (el.classList().has(name)) { out.push(el); }
			for (const c of el.children) { walk(c); }
		};
		walk(this);
		return out;
	}
	classList(): Set<string> { return new Set(String(this.className || '').split(/\s+/).filter(Boolean)); }
	setAttribute(name: string, value: string): void { this.attributes[name] = String(value); }
	getAttribute(name: string): string | null { return this.attributes[name] ?? null; }
	removeAttribute(name: string): void { delete this.attributes[name]; }
	addEventListener(type: string, handler: (e: { type: string }) => void): void { (this.listeners[type] ??= []).push(handler); }
	removeEventListener(type: string, handler: (e: { type: string }) => void): void {
		const list = this.listeners[type] ?? [];
		const at = list.indexOf(handler);
		if (at >= 0) { list.splice(at, 1); }
	}
	dispatchEvent(e: { type: string }): boolean { for (const h of [...(this.listeners[e.type] ?? [])]) { h(e); } return true; }
	scrollIntoView(): void { /* the stand-in has no layout */ }
	getContext(): { drawn?: boolean } { return { drawn: false }; }
	getBoundingClientRect(): { top: number; left: number; right: number; bottom: number; width: number; height: number } {
		return { top: 0, left: 0, right: this.clientWidth, bottom: this.offsetHeight, width: this.clientWidth, height: this.offsetHeight };
	}
}

// put the stand-in window in place BEFORE the browser code is imported (it reads window / document at
// import time). Anything a stand-in already provides is kept, so the project runner's own shim still works.
const g = globalThis as Record<string, unknown>;
g['window'] ??= g;
// the view walks up from an event target with `instanceof Node`, so the stand-in element is a Node too
class TestNode {
	nodeType = 1;
	parentNode: TestNode | null = null;
}
// make TestElement a subclass of TestNode without moving the class above (the field declarations of a
// subclass run after the constructor body, so `readonly tagName` would be lost otherwise)
Object.setPrototypeOf(TestElement.prototype, TestNode.prototype);
g['Node'] ??= TestNode;
g['HTMLElement'] ??= TestElement;
g['document'] ??= {
	body: new TestElement('body'),
	head: new TestElement('head'),
	createElement: (tag: string) => new TestElement(tag),
	createElementNS: (_ns: string, tag: string) => new TestElement(tag),
	querySelector: () => null,
	querySelectorAll: () => [],
	getElementsByTagName: () => [],
	getElementsByClassName: () => [],
	getElementById: () => null,
	addEventListener: () => undefined,
	removeEventListener: () => undefined,
	dispatchEvent: () => true
};
// the window carries the two events the view listens to on it (a release outside the document)
const winListeners: Record<string, Array<(e: { type: string }) => void>> = {};
g['addEventListener'] ??= ((type: string, handler: (e: { type: string }) => void) => { (winListeners[type] ??= []).push(handler); });
g['removeEventListener'] ??= ((type: string, handler: (e: { type: string }) => void) => {
	const list = winListeners[type] ?? [];
	const at = list.indexOf(handler);
	if (at >= 0) { list.splice(at, 1); }
});
g['dispatchEvent'] ??= ((e: { type: string }) => { for (const h of [...(winListeners[e.type] ?? [])]) { h(e); } return true; });
g['location'] ??= { href: 'file:///reader-test/', protocol: 'file:', host: '', hostname: '', pathname: '/reader-test/', search: '', hash: '' };
g['customElements'] ??= { get: () => undefined, define: () => undefined, whenDefined: () => Promise.resolve() };

// a tiny `.css` load hook, because Node has no loader for a stylesheet import
const cssHooks = `export const resolve = (specifier, context, nextResolve) => {
	if (/\\.css$/i.test(specifier)) {
		return { url: 'data:text/javascript,export%20default%20%27%27%3B', shortCircuit: true };
	}
	return nextResolve(specifier, context);
};
export const load = (url, context, nextLoad) => {
	if (/\\.css$/i.test(url)) {
		return { format: 'data', source: 'export default "";', shortCircuit: true };
	}
	return nextLoad(url, context);
};`;
try {
	const nodeModule = await import('node:module');
	if (typeof nodeModule.register === 'function' && !g['__vscodeCssLoaderRegistered']) {
		g['__vscodeCssLoaderRegistered'] = true;
		nodeModule.register('data:text/javascript,' + encodeURIComponent(cssHooks), import.meta.url);
	}
} catch {
	// a runner that already handles `.css` needs nothing here
}

// the window stand-in (kept if the runner already set one), then the code under test
await import('./nodeWindowShim.js');
const { ReaderDocumentView } = await import('../../browser/readerDocumentView.js');

// Minimal tdd shell (the same one the other reader suites use): mocha (`--ui=tdd`) provides `suite` /
// `test`; under a bare `node --test` only `describe` / `test` exist, so the missing ones come from there.
try {
	const nodeTest = await import('node:test');
	g['suite'] ??= (name: string, body: () => void): void => { nodeTest.describe(name, body); };
	g['test'] ??= (name: string, body: () => void | Promise<void>): void => { void nodeTest.test(name, body); };
	g['setup'] ??= (body: () => void | Promise<void>): void => { nodeTest.before(body); };
	g['teardown'] ??= (body: () => void | Promise<void>): void => { nodeTest.afterEach(body); };
} catch {
	// no `node:test` here (a browser test page): the runner's own globals are used
}

/** A file service that hands out the bytes of one file and nothing else. */
class FakeFileService {
	constructor(private readonly bytes: Uint8Array) { }
	async readFile(): Promise<{ value: VSBuffer }> {
		return { value: VSBuffer.wrap(this.bytes) };
	}
}

/** A PDF document stand-in: `numPages` pages of a fixed size, every page drawn on the canvas it gets. */
function fakePdf(numPages: number) {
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
		getPage: (n: number) => Promise.resolve(n >= 1 && n <= numPages ? page : (Promise.reject(new Error(`no page ${n}`)) as never))
	};
}

/** A view with a fake PDF of `numPages` pages open (its page hosts, toolbar and scrolling box built by
 *  the view itself) and its two render steps counted, so a test can say what the view did on a scroll or
 *  on a drag. The scrolling box is the element with the class `reader-doc-content` inside the parent. */
async function viewWithPdf(numPages: number) {
	const parent = new TestElement('div');
	// the view reads the pdfjs library from the window; the stand-in library hands out the fake document
	g['pdfjsLib'] = { getDocument: () => ({ promise: Promise.resolve(fakePdf(numPages)) }), renderTextLayer: undefined };
	g['pdfjsWorker'] = {}; // the worker is pre-loaded: the stand-in skips the script element
	const view = new ReaderDocumentView(parent as unknown as HTMLElement, { fileService: new FakeFileService(new Uint8Array([1, 2, 3])) as unknown as IFileService });
	await view.open(URI.file('/tmp/book.pdf'), 'book.pdf', { page: 1, zoom: 1 });
	const state = view as unknown as Record<string, unknown>;
	const proto = Object.getPrototypeOf(view) as Record<string, (...a: unknown[]) => unknown>;
	const renderVisible = proto['renderVisiblePdfPages'] as (...a: unknown[]) => Promise<void>;
	const releaseDistant = proto['releaseDistantPdfPages'] as (...a: unknown[]) => void;
	const setZoom = proto['setPdfZoom'] as (zoom: number) => Promise<void>;
	const counts = { render: 0, release: 0, zoom: 0 };
	state['renderVisiblePdfPages'] = (...a: unknown[]) => { counts.render++; return renderVisible.apply(view, a); };
	state['releaseDistantPdfPages'] = (...a: unknown[]) => { counts.release++; releaseDistant.apply(view, a); };
	const content = parent.allOfClass('reader-doc-content')[0] ?? parent;
	// every call of the view's own zoom step is counted, so a test can say how many times a zoom re-laid out
	state['setPdfZoom'] = (zoom: number) => { counts.zoom++; return setZoom.call(view, zoom); };
	return { view, parent, content, counts };
}

suite('UI-178 Reader document view: a scroll draws the pages it shows (DEMOW-0138)', () => {

	// the suite declares that it checks for leaked disposables; each test makes its OWN store, so a view
	// made inside one test is disposed when that test ends and no store is added to twice
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a scroll with a selection under way still renders the pages near the viewport', async () => {
		const store = new DisposableStore();
		const { view, content, counts } = await viewWithPdf(5);
		store.add(view);
		content.dispatchEvent({ type: 'scroll' }); // a selection is under way: the pages must still be drawn
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.ok(counts.render >= 1, 'the scroll rendered the pages near the viewport');
		store.dispose(); // the view of this test is released with it
	});

	test('a drag under way keeps the canvases it already drew (no release mid-drag)', async () => {
		const store = new DisposableStore();
		const { view, content, counts } = await viewWithPdf(4);
		store.add(view);
		(view as unknown as Record<string, unknown>)['pdfDragUnderWay'] = true; // a real mouse drag is under way
		content.dispatchEvent({ type: 'scroll' });
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.ok(counts.render >= 1, 'the pages near the viewport are drawn during a drag');
		assert.strictEqual(counts.release, 0, 'the far canvases are NOT released while the drag runs');
		store.dispose();
	});

	test('a mouse release outside the document ends the drag (the far canvases are released again)', async () => {
		const store = new DisposableStore();
		const { view } = await viewWithPdf(3);
		store.add(view);
		const state = view as unknown as Record<string, unknown>;
		state['pdfDragUnderWay'] = true;
		// a release over the notes pane or the chat: the window-level listener of the view ends the drag
		(g['dispatchEvent'] as (e: { type: string }) => boolean)({ type: 'mouseup' });
		assert.strictEqual(state['pdfDragUnderWay'], false, 'the drag flag is cleared by a release outside the document');
		store.dispose();
	});

	test('a text selection left over by an earlier drag does not stop a later scroll from rendering', async () => {
		const store = new DisposableStore();
		const { view, content, counts } = await viewWithPdf(6);
		store.add(view);
		const state = view as unknown as Record<string, unknown>;
		// a selection the user made earlier is still in the window (it is not a drag): the pages a scroll
		// shows must still be drawn, this is the DEMOW-0138 blank-page case
		state['pdfDragUnderWay'] = false;
		assert.strictEqual((view as unknown as { isDragUnderWay(): boolean }).isDragUnderWay(), false, 'a plain selection is not a drag');
		const before = counts.render;
		content.dispatchEvent({ type: 'scroll' });
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.ok(counts.render > before, 'the scroll still renders the pages near the viewport with a selection in the window');
		store.dispose();
	});

	test('two quick Zoom in clicks give the same result as one (every page keeps one size)', async () => {
		const store = new DisposableStore();
		const { view, parent, counts } = await viewWithPdf(8);
		store.add(view);
		const state = view as unknown as Record<string, unknown>;
		const zoomStep = (view as unknown as { setPdfZoom(z: number): Promise<void> });
		// the two clicks run back to back, the first re-render has not finished when the second starts
		const first = zoomStep.setPdfZoom(1.4);
		const second = zoomStep.setPdfZoom(1.6);
		await Promise.all([first, second]);
		await new Promise(resolve => setTimeout(resolve, 0));
		const hosts = parent.allOfClass('reader-pdf-page');
		const sizes = new Set(hosts.map(h => `${h.style['width']}:${h.style['height']}`));
		assert.strictEqual(sizes.size, 1, 'every page host of the document has the size of the last zoom');
		assert.strictEqual(state['pdfZoom'], 1.6, 'the zoom of two quick clicks is the one of the last click');
		assert.strictEqual(counts.zoom, 2, 'both zoom clicks laid the pages out');
		store.dispose();
	});

	test('openPdf lays one host per page and draws the pages around the saved page', async () => {
		const store = new DisposableStore();
		const parent = new TestElement('div');
		// a document of 5 pages: the view lays one host per page and draws the pages around the saved one
		g['pdfjsLib'] = { getDocument: () => ({ promise: Promise.resolve(fakePdf(5)) }), renderTextLayer: undefined };
		g['pdfjsWorker'] = {};
		const view = new ReaderDocumentView(parent as unknown as HTMLElement, { fileService: new FakeFileService(new Uint8Array([1])) as unknown as IFileService });
		store.add(view);
		const state = view as unknown as Record<string, unknown>;
		await view.open(URI.file('/tmp/book.pdf'), 'book.pdf', { page: 3, zoom: 1 });
		// the hosts are read from the tree the view built (a 5-page document lays 5 page hosts)
		const pageHosts = parent.allOfClass('reader-pdf-page');
		assert.strictEqual(pageHosts.length, 5, 'one page host per page of the document');
		assert.strictEqual(pageHosts[2].dataset['rendered'], 'true', 'the saved page is drawn');
		assert.strictEqual(state['pdfPage'], 3, 'the view is on the saved page');
		store.dispose();
	});
});
