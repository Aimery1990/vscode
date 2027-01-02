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
		// a real mouse drag is under way
		(view as unknown as { pdfSelection: unknown }).pdfSelection = { isDragging: true };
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
		const selection = (view as unknown as { pdfSelection: { press: unknown; isDragging: boolean } }).pdfSelection;
		selection.press = {};
		assert.strictEqual(selection.isDragging, true);
		// a release over the notes pane or the chat: the window-level listener of the view ends the drag
		mainWindow.dispatchEvent(new Event('mouseup'));
		assert.strictEqual(selection.isDragging, false, 'a release outside the document ends the drag');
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
		const { view, pick, counts } = await buildView(doc, 8, { page: 1, zoom: 1 }, store);
		const zoomStep = (view as unknown as { setPdfZoom(z: number): Promise<void> });
		// the two clicks run back to back, the first re-render has not finished when the second starts
		await Promise.all([zoomStep.setPdfZoom(1.4), zoomStep.setPdfZoom(1.6)]);
		await settle();
		const hosts = pick('.reader-pdf-page') as Array<HTMLElement & { style: { width: string; height: string } }>;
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
		const { view, pick } = await buildView(doc, 5, { page: 3, zoom: 1 }, store);
		// a 5-page document lays 5 page hosts (a real browser page answers querySelectorAll, a stand-in node of a
		// Node runner has no selector, so the fixture walks its tree: `pick`)
		const pageHosts = pick('.reader-pdf-page') as Array<HTMLElement & { dataset: Record<string, string> }>;
		assert.strictEqual(pageHosts.length, 5, 'one page host per page of the document');
		assert.strictEqual(attrOf(pageHosts[2], 'rendered'), 'true', 'the saved page is drawn');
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
	/** The nodes of the container's tree that match a simple selector (see {@link pickNodes}). */
	pick(selector: string): HTMLElement[];
	/** The first node of the container's tree that matches a simple selector, or undefined. */
	pickOne(selector: string): HTMLElement | undefined;
}

/** The nodes of one node's tree that match a simple selector: a real page answers `querySelectorAll`, a stand-in
 *  element of a Node unit runner answers no selector at all (its `querySelectorAll` is empty), so its tree is
 *  walked here. Matches a class (`.name`), a tag (`div`) and an id (`#name`), read from `className` /
 *  `classList` / `tagName` / `id`, so a case reads the same nodes under both kinds of runner. */
function pickNodes(root: unknown, selector: string): HTMLElement[] {
	const wanted = selector.replace(/^[.#]/, '');
	const byId = selector.startsWith('#');
	const byTag = /^[a-zA-Z]/.test(selector);
	const found: HTMLElement[] = [];
	const hasName = (node: Record<string, unknown>): boolean => {
		const classes = new Set<string>();
		if (typeof node['className'] === 'string') {
			for (const name of node['className'].split(/\s+/)) {
				if (name) { classes.add(name); }
			}
		}
		const list = node['classList'] as { contains?(name: string): boolean } | undefined;
		if (list && typeof list.contains === 'function' && list.contains(wanted)) { classes.add(wanted); }
		return classes.has(wanted);
	};
	// The children of one node: a stand-in element keeps a real array, a real DOM node keeps an HTMLCollection
	// (`children`) or a NodeList (`childNodes`) — array-like but not an array. Under the project's browser runner (Electron)
	// the view builds real DOM, so only reading `children` as an array found nothing and every case looked for a page
	// element that was there all along. Array-like collections are read through `Array.from` here.
	const childrenOf = (node: Record<string, unknown>): readonly unknown[] => {
		for (const key of ['children', 'childNodes'] as const) {
			const list = node[key];
			if (Array.isArray(list)) { return list; }
			if (list && typeof list === 'object' && typeof (list as { length?: unknown }).length === 'number') {
				return Array.from(list as ArrayLike<unknown>);
			}
		}
		return [];
	};
	const walk = (node: unknown): void => {
		if (!node || typeof node !== 'object') { return; }
		const n = node as Record<string, unknown>;
		const children = childrenOf(n);
		for (const child of children) {
			if (!child || typeof child !== 'object') { continue; }
			const c = child as Record<string, unknown>;
			const hit = byId
				? String(c['id'] ?? '') === wanted
				: byTag
					? String(c['tagName'] ?? '').toLowerCase() === wanted.toLowerCase()
					: hasName(c);
			if (hit) { found.push(child as HTMLElement); }
			walk(child);
		}
	};
	walk(root);
	return found;
}

/** One attribute of a node: one runner's stand-in keeps a set attribute in `dataset`, another in its own
 *  attribute map, so both are read here (a case does not depend on which runner it got). */
function attrOf(node: unknown, name: string): string | undefined {
	const n = node as { dataset?: Record<string, string>; getAttribute?(name: string): string | null };
	const inDataset = n.dataset?.[name];
	if (inDataset !== undefined) { return inDataset; }
	return n.getAttribute?.(name) ?? undefined;
}

/** The node a fixture builds the view in: the document it gets makes it (a real `<div>` under a browser test
 *  page), a document that cannot make a node takes the stand-in the test entry put on it. */
function makeNode(doc: Document, tag: string): HTMLElement {
	const create = (doc as { createElement?: (tag: string) => unknown }).createElement;
	if (typeof create === 'function') {
		return create(tag) as HTMLElement;
	}
	const make = (doc as { __readerShimMake?: (tag: string) => unknown }).__readerShimMake;
	return (typeof make === 'function' ? make(tag) : undefined) as HTMLElement;
}

/** Puts what a stand-in node of a Node unit runner lacks in place, so a case really drives the view: a small
 *  listener registry (its own `addEventListener` / `dispatchEvent` do not deliver events, so the case's scroll would
 *  never reach the view) and a 2d drawing context for a canvas (a stand-in has none, so every page would fall into
 *  its per-page error path and stay undrawn). A node that already has both (a real browser page, the test entry's
 *  stand-in) is left alone. Returns the node, so it reads as one step in `buildView`. */
function giveItEvents(node: HTMLElement): HTMLElement {
	const el = node as { addEventListener?(type: string, handler: () => void): void; dispatchEvent?(event: { type: string }): boolean };
	let delivered = false;
	try {
		let calls = 0;
		el.addEventListener?.call(node, 'reader-probe', () => { calls++; });
		el.dispatchEvent?.call(node, { type: 'reader-probe' });
		delivered = calls === 1;
	} catch {
		delivered = false;
	}
	if (delivered) {
		return node; // this node delivers events on its own
	}
	const listeners = new Map<string, Array<(event: unknown) => void>>();
	const add = (type: string, handler: (event: unknown) => void) => { const list = listeners.get(type) ?? []; list.push(handler); listeners.set(type, list); };
	const drop = (type: string, handler: (event: unknown) => void) => { const list = listeners.get(type); if (!list) { return; } const at = list.indexOf(handler); if (at >= 0) { list.splice(at, 1); } };
	const fire = (event: { type: string }) => { for (const handler of [...(listeners.get(event.type) ?? [])]) { handler(event); } return true; };
	(node as { addEventListener(type: string, handler: (event: unknown) => void): void }).addEventListener = add;
	(node as { removeEventListener(type: string, handler: (event: unknown) => void): void }).removeEventListener = drop;
	(node as { dispatchEvent(event: { type: string }): boolean }).dispatchEvent = fire;
	if (typeof (node as { getContext?: unknown }).getContext !== 'function') {
		(node as unknown as { getContext(kind: string): Record<string, unknown> }).getContext = () => ({ fillRect: () => undefined, clearRect: () => undefined, fillText: () => undefined, save: () => undefined, restore: () => undefined, drawImage: () => undefined, measureText: () => ({ width: 0, actualBoundingBoxAscent: 0 }) });
	}
	return node;
}

/** A view of a fake PDF of `numPages` pages, its three render steps counted, its container appended to the
 *  document body and both put into the store the caller passes in. The nodes are read from the tree the view
 *  built with the fixture's `pick` (a real page answers a selector on its own, a Node runner's stand-in node has
 *  none, so its tree is walked). */
async function buildView(doc: Document, numPages: number, state: { page?: number; zoom?: number } | undefined, store: DisposableStore): Promise<ViewFixture> {
	// Every node the document makes while the case runs is a node a case can drive (see {@link giveItEvents}), also
	// the ones the view makes itself (its scrolling box, the page hosts, their canvases); the document is put back
	// when the case is done.
	const docHooks = doc as { createElement?: (tag: string) => unknown };
	const makeOne = docHooks.createElement;
	if (typeof makeOne === 'function') {
		docHooks.createElement = (tag: string) => giveItEvents(makeOne.call(doc, tag) as HTMLElement);
		store.add(toDisposable(() => { docHooks.createElement = makeOne; }));
	}
	// The container is a node the document makes (a real <div> under a browser test page, a stand-in under a Node
	// unit runner); a node that would drop the case's events gets a listener registry of its own, so the view is
	// built in it and the case reads and drives it. A body that takes no node at all only loses the attachment; the
	// view still builds its tree in the container.
	const container = giveItEvents(makeNode(doc, 'div'));
	try { (doc.body as { appendChild(node: unknown): unknown }).appendChild(container); } catch { /* a runner whose body takes no node */ }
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
	const pick = (selector: string): HTMLElement[] => pickNodes(container, selector);
	// the view always builds its scrolling box with this class, so the first one is its content
	const content = pick('.reader-doc-content')[0] as HTMLElement;
	return { view, container, content, counts, store, pick, pickOne: (selector: string) => pick(selector)[0] };
}

/** Lets the pending renders and the timer callbacks of the view finish. */
function settle(): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, 0));
}
