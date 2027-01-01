/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// A short probe (not a check): what the Node unit runner hands the reader document view as `document`,
// and whether the view finds a page host in it. Delete this file after reading its output.
const g = globalThis;
// the window has to exist BEFORE the compiled code is loaded (it does `const mainWindow = window` at import time)
const mkNode = tag => {
	const n = {
		tag, children: [], classes: new Set(), dataset: {}, parentNode: undefined,
		style: { setProperty(k, v) { this[k] = String(v); } },
		textContent: '',
		append(...cs) { for (const c of cs) { if (c && typeof c === 'object') { n.children.push(c); c.parentNode = n; } } },
		appendChild(c) { n.children.push(c); if (c && typeof c === 'object') { c.parentNode = n; } return c; },
		removeChild(c) { const i = n.children.indexOf(c); if (i >= 0) { n.children.splice(i, 1); } return c; },
		insertBefore(c) { n.append(c); return c; },
		replaceChildren(...cs) { n.children.length = 0; n.append(...cs); },
		setAttribute(k, v) { n.dataset[k] = v; },
		getAttribute(k) { return n.dataset[k] ?? null; },
		addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
		queryAll(sel) { const name = sel.replace(/^\./, ''); const out = []; const walk = x => { for (const c of x.children) { if (c.classes && c.classes.has(name)) { out.push(c); } if (c.children) { walk(c); } } }; walk(n); return out; },
		querySelector(sel) { return n.queryAll(sel)[0] ?? null; },
		querySelectorAll(sel) { return n.queryAll(sel); },
		hasClass(name) { return n.classes.has(name); },
		set className(v) { n.classes = new Set(String(v).split(/\s+/).filter(Boolean)); },
		get className() { return [...n.classes].join(' '); },
		get firstChild() { return n.children[0]; },
		scrollIntoView() {}, get clientWidth() { return 800; }, get clientHeight() { return 500; },
		getBoundingClientRect() { return { top: 0, left: 0, right: 800, bottom: 500, width: 800, height: 500 }; },
		get offsetHeight() { return 500; }, get offsetWidth() { return 800; }, get scrollHeight() { return 500; },
		get isConnected() { return true; }, getContext: () => ({ fillRect() {}, clearRect() {}, fillText() {} })
	};
	return n;
};
const body = mkNode('body');
g.window = g;
g.document = { body, head: mkNode('head'), createElement: t => mkNode(t), createElementNS: (_ns, t) => mkNode(t), querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {}, createRange: () => ({ selectNodeContents() {}, setStartBefore() {}, setEndAfter() {} }) };
g.HTMLElement = g.Element = g.Node = Object.getPrototypeOf(body).constructor;
g.Event = class { constructor(type) { this.type = type; } preventDefault() {} stopPropagation() {} };
g.MouseEvent = g.Event;
g.ResizeObserver = class { observe() {} disconnect() {} };
g.getSelection = () => ({ isCollapsed: false, rangeCount: 1, anchorNode: undefined, removeAllRanges() {}, addRange() {}, toString: () => 'Page text' });
g.location = { href: 'file:///reader-test/', protocol: 'file:', host: '', hostname: '', pathname: '/reader-test/', search: '', hash: '' };
g.devicePixelRatio = 1; g.scrollX = 0; g.scrollY = 0;
g.addEventListener = () => {}; g.removeEventListener = () => {}; g.dispatchEvent = () => true;
g.customElements = { get: () => undefined, define: () => undefined, whenDefined: () => Promise.resolve() };

const { ReaderDocumentView } = await import('../../out/vs/workbench/contrib/reader/browser/readerDocumentView.js');
const { URI } = await import('../../out/vs/base/common/uri.js');
const { VSBuffer } = await import('../../out/vs/base/common/buffer.js');
const fileService = { readFile: async () => ({ value: VSBuffer.wrap(new Uint8Array([1, 2, 3])) }) };
const container = g.document.createElement('div');
g.mainWindowPdf = true;
g.pdfjsLib = { getDocument: () => ({ promise: Promise.resolve({ numPages: 5, getPage: () => Promise.resolve({ getViewport: ({ scale }) => ({ width: 612 * scale, height: 792 * scale, scale, rawDims: {}, convertToViewportPoint: (x, y) => [x, y] }), render: ({ canvasContext }) => { if (canvasContext) { canvasContext.drawn = true; } return { promise: Promise.resolve() }; }, getTextContent: () => Promise.resolve({ items: [{ str: 'Page text', transform: [20, 700, 0, 20, 0, 0], height: 20, width: 90 }] }) }) }) }), renderTextLayer: undefined };
g.pdfjsWorker = {};

const view = new ReaderDocumentView(container, { fileService });
await view.open(URI.file('/tmp/book.pdf'), 'book.pdf', { page: 1, zoom: 1 });
await new Promise(r => setTimeout(r, 300));
const hosts = container.querySelectorAll('.reader-pdf-page');
const contentNodes = container.querySelectorAll('.reader-doc-content');
console.log('container children:', container.children.map(c => c.className || c.tag).join(' | '));
console.log('content nodes:', contentNodes.length, 'page hosts:', hosts.length);
console.log('content classList:', [...(contentNodes[0]?.classes ?? [])].join(','));
process.exit(0);