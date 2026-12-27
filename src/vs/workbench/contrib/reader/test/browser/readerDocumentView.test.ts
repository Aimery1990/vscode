/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

// The document view test entry. It puts a `window`, a `document`, the tdd globals and a stylesheet hook in
// place and only THEN loads the cases (a bare `node --test` runs no static import of a module before its
// first statement, so a static import here would load the view before the hooks are up). Under the project's
// browser runner the real window, document, globals and style sheet are already there and every guard leaves
// them alone.
//
// The cases themselves live in `readerDocumentViewCases.ts` and are handed to `register(name, body)`: under a
// bare `node --test` the collector below runs them one after another and prints what each did, under a
// browser test page the runner's own `test` collects them.

/** A stand-in element: enough of an element for the view to build its DOM in a bare node. */
class ShimElement {
	readonly children: ShimElement[] = [];
	parentNode: ShimElement | undefined;
	/** The classes `DOM.$('tag.a.b')` gave the node. */
	readonly classes = new Set<string>();
	dataset: Record<string, string> = {};
	textContent = '';
	id = '';
	readonly style: Record<string, string> & { setProperty(name: string, value: string): void };
	constructor(public readonly tagName: string) {
		const entries: Record<string, string> = {};
		this.style = new Proxy(entries, {
			get: (target, key: string) => (key === 'setProperty'
				? (name: string, value: string) => { target[String(name)] = String(value); }
				: target[key]),
			set: (target, key: string, value: unknown) => { target[key] = String(value); return true; }
		}) as ShimElement['style'];
	}
	appendChild<T>(child: T): T {
		if (child instanceof ShimElement) {
			child.parentNode = this; // a real node's parentNode is a getter; the cases read it back
		}
		this.children.push(child as ShimElement);
		return child;
	}
	/** `DOM.$('tag.a.b')` and `DOM.append` build nodes with append. */
	append(...children: unknown[]): void { for (const child of children) { this.appendChild(child); } }
	insertBefore<T>(child: T, before: unknown): T {
		const at = this.children.indexOf(before as ShimElement);
		this.appendChild(child);
		if (at >= 0) { this.children.splice(this.children.length - 1, 1); this.children.splice(at, 0, child as ShimElement); }
		return child;
	}
	get className(): string { return [...this.classes].join(' '); }
	set className(value: string) { this.classes.clear(); for (const name of String(value).split(/\s+/)) { if (name) { this.classes.add(name); } } }
	hasClass(name: string): boolean { return this.classes.has(name); }
	/** `classList.contains` (the view reads the text layer of a page with it). */
	readonly classList = { contains: (name: string): boolean => this.classes.has(name) };
	removeChild<T>(child: T): T {
		const at = this.children.indexOf(child as ShimElement);
		if (at >= 0) { this.children.splice(at, 1); }
		return child;
	}
	remove(): void { this.parentNode?.removeChild(this); }
	setAttribute(name: string, value: string): void { this.dataset[name] = value; }
	getAttribute(name: string): string | null { return this.dataset[name] ?? null; }
	/** The listeners a node holds: the view registers its scroll / mouse / context menu listeners with
	 *  `DOM.addDisposableListener`, and a case dispatches an event on that node with `dispatchEvent`. */
	private readonly listeners = new Map<string, Array<(event: unknown) => void>>();
	addEventListener(type: string, handler: (event: unknown) => void): void {
		const list = this.listeners.get(type) ?? [];
		list.push(handler);
		this.listeners.set(type, list);
	}
	removeEventListener(type: string, handler: (event: unknown) => void): void {
		const list = this.listeners.get(type);
		if (list) {
			const at = list.indexOf(handler);
			if (at >= 0) { list.splice(at, 1); }
		}
	}
	/** Calls the listeners of this node for `type` (a real node also bubbles; the cases read the view's own
	 *  behaviour, so a plain call to the node's listeners is enough). */
	dispatchEvent(event: { type: string }): boolean {
		for (const handler of [...(this.listeners.get(event.type) ?? [])]) {
			handler(event);
		}
		return true;
	}
	/** The nodes with this class, searched through the stand-in tree (a bare node has no real selector). */
	queryAll(selector: string): ShimElement[] {
		const name = selector.replace(/^\./, '');
		const found: ShimElement[] = [];
		const walk = (node: ShimElement): void => {
			for (const child of node.children) {
				if (child.hasClass(name)) { found.push(child); }
				walk(child);
			}
		};
		walk(this);
		return found;
	}
	querySelector(selector: string): ShimElement | null { return this.queryAll(selector)[0] ?? null; }
	querySelectorAll(selector: string): ShimElement[] { return this.queryAll(selector); }
	/** `clearNode` empties a node with replaceChildren when it has it. */
	replaceChildren(...children: unknown[]): void { this.children.length = 0; for (const child of children) { this.appendChild(child); } }
	get firstChild(): ShimElement | undefined { return this.children[0]; }
	scrollIntoView(): void { /* nothing to scroll in a bare node */ }
	get clientWidth(): number { return 800; }
	get clientHeight(): number { return 500; }
	/** The drawing surface of a canvas stand-in: the view asks its canvas for a 2d context and hands it to
	 *  the page's render step, so without it every page would fall into its per-page error path. */
	getContext(_kind: string): Record<string, unknown> { return { fillRect: () => undefined, clearRect: () => undefined, fillText: () => undefined }; }
	/** The height the layout gave the node (the view reads a page host's `offsetHeight` for the pitch). */
	get offsetHeight(): number { return parseInt(this.style['height'] ?? '0', 10) || 0; }
	get offsetWidth(): number { return parseInt(this.style['width'] ?? '0', 10) || 0; }
	/** What the view scrolls: the scroll box keeps its own position (a case sets it and reads it back). */
	scrollTop = 0;
	scrollLeft = 0;
	get scrollHeight(): number { return this.children.reduce((sum, child) => sum + (child.scrollHeight ?? 0), 0); }
	/** The box of the node (the view measures the viewport with it to decide which pages are in view). */
	getBoundingClientRect(): { top: number; left: number; right: number; bottom: number; width: number; height: number } {
		return { top: 0, left: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight };
	}
	get isConnected(): boolean { return true; }
}

/** An event stand-in for a bare node: the cases and the view dispatch and read events (`new Event('scroll')`,
 *  a mouse event of a drag), and a bare node has no DOM event of its own. */
class ShimEvent {
	constructor(public readonly type: string, public readonly detail: Record<string, unknown> = {}) { }
	readonly bubbles = true;
	readonly cancelable = true;
	defaultPrevented = false;
	currentTarget: unknown;
	target: unknown;
	preventDefault(): void { this.defaultPrevented = true; }
	stopPropagation(): void { /* nothing bubbles in a bare node */ }
	stopImmediatePropagation(): void { /* ... */ }
}

// --- the window, the document and the test globals ---------------------------------------------------
// The reader browser code reads `base/browser/window.js` (`const mainWindow = window`), and
// `base/browser/dom.js` reads `mainWindow.location.href`, appends nodes to the document and registers its
// own classes with customElements at import time.
const g = globalThis as Record<string, unknown>;
if (typeof g['window'] !== 'object' || g['window'] === null) {
	g['window'] = g; // mainWindow = window, so globalThis stands in for the window object
	// the view puts a window-level listener on `mainWindow` (a release outside the document ends a drag), so
	// the stand-in window itself has to take and keep listeners and hand them out on `dispatchEvent`
	const windowListeners = new Map<string, Array<(event: unknown) => void>>();
	(g['addEventListener'] as unknown) = ((type: string, handler: (event: unknown) => void) => {
		const list = windowListeners.get(type) ?? [];
		list.push(handler);
		windowListeners.set(type, list);
	}) as unknown;
	(g['removeEventListener'] as unknown) = ((type: string, handler: (event: unknown) => void) => {
		const list = windowListeners.get(type);
		if (list) {
			const at = list.indexOf(handler);
			if (at >= 0) { list.splice(at, 1); }
		}
	}) as unknown;
	(g['dispatchEvent'] as unknown) = ((event: { type: string }) => {
		for (const handler of [...(windowListeners.get(event.type) ?? [])]) {
			handler(event);
		}
		return true;
	}) as unknown;
	g['location'] ??= { href: 'file:///reader-test/', protocol: 'file:', host: '', hostname: '', pathname: '/reader-test/', search: '', hash: '' };
	g['devicePixelRatio'] ??= 1;
	g['scrollX'] ??= 0;
	g['scrollY'] ??= 0;
	if (typeof g['document'] !== 'object' || g['document'] === null) {
		const body = new ShimElement('body');
		const head = new ShimElement('head');
		g['document'] = {
			body, head,
			createElement: (tag: string) => new ShimElement(tag),
			createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
			querySelector: () => null, querySelectorAll: () => [], addEventListener: () => undefined, removeEventListener: () => undefined
		};
	}
	if (typeof g['HTMLElement'] !== 'function') { g['HTMLElement'] = ShimElement; }
	if (typeof g['Element'] !== 'function') { g['Element'] = ShimElement; }
	if (typeof g['Node'] !== 'function') { g['Node'] = ShimElement; }
	if (typeof g['Event'] !== 'function') { g['Event'] = ShimEvent; }
	if (typeof g['MouseEvent'] !== 'function') { g['MouseEvent'] = ShimEvent; }
	// a runner that has no DOM of its own (the project's Node unit entry) takes a stand-in element from here:
	// `buildView` uses it when the document it gets cannot make a node it can read back
	((g['document'] as { __readerShimMake?: unknown }).__readerShimMake ??= (tag: string) => new ShimElement(tag));
	// the window a runner gave has no listeners of its own: the view puts a window-level listener on it (a
	// release outside the document ends a drag) and a case dispatches on it, so it takes and keeps listeners
	// and hands them out on `dispatchEvent` when it cannot do that itself
	const win = g['window'] as Record<string, unknown> | undefined;
	if (win && typeof win.dispatchEvent !== 'function') {
		const windowListeners = new Map<string, Array<(event: unknown) => void>>();
		win['addEventListener'] = ((type: string, handler: (event: unknown) => void) => {
			const list = windowListeners.get(type) ?? [];
			list.push(handler);
			windowListeners.set(type, list);
		});
		win['removeEventListener'] = ((type: string, handler: (event: unknown) => void) => {
			const list = windowListeners.get(type);
			if (list) {
				const at = list.indexOf(handler);
				if (at >= 0) { list.splice(at, 1); }
			}
		});
		win['dispatchEvent'] = ((event: { type: string }) => {
			for (const handler of [...(windowListeners.get(event.type) ?? [])]) {
				handler(event);
			}
			return true;
		});
	}
	if (typeof g['customElements'] !== 'object' || g['customElements'] === null) {
		g['customElements'] = { get: () => undefined, define: () => undefined, whenDefined: () => Promise.resolve() };
	}
	if (typeof g['ResizeObserver'] !== 'function') {
		g['ResizeObserver'] = class ResizeObserver { observe(): void { /* nothing resizes in a bare node */ } disconnect(): void { /* ... */ } };
	}
	// a selection and a Range, so the drag snap of the view (it narrows the selection to the line bands the
	// drag ran over) runs on the stand-in document too. The selection reports itself as a selection the view
	// can read back (isCollapsed / rangeCount / anchorNode), so a case can leave one over.
	if (typeof g['getSelection'] !== 'function') {
		g['getSelection'] = () => ({ isCollapsed: false, rangeCount: 1, anchorNode: undefined, removeAllRanges: () => undefined, addRange: () => undefined, toString: () => 'Page text' });
	}
	if (typeof (g['document'] as { createRange?: unknown }).createRange !== 'function') {
		(g['document'] as { createRange?: unknown }).createRange = () => ({ selectNodeContents: () => undefined, setStartBefore: () => undefined, setEndAfter: () => undefined });
	}
}
try {
	const nodeTest = await import('node:test');
	g['suite'] ??= (name: string, body: () => void): void => { nodeTest.describe(name, body); };
	g['test'] ??= (name: string, body: () => void | Promise<void>): void => { void nodeTest.test(name, body); };
	g['setup'] ??= (body: () => void | Promise<void>): void => { nodeTest.before(body); };
	g['suiteSetup'] ??= (body: () => void | Promise<void>): void => { nodeTest.before(body); };
	g['suiteTeardown'] ??= (body: () => void | Promise<void>): void => { nodeTest.after(body); };
	g['teardown'] ??= (body: () => void | Promise<void>): void => { nodeTest.afterEach(body); };
} catch {
	// no `node:test` here (a browser test page): the runner's own globals are used
}

// --- the stylesheet hook ------------------------------------------------------------------------------
// Kept for a module that still imports a style sheet itself: Node's ESM loader knows .js but not .css, so
// `import './media/reader.css'` would throw ERR_UNKNOWN_FILE_EXTENSION. `module.registerHooks` is
// synchronous and its `load` hook runs for the module that imports it, so the hook is registered before any
// such module is loaded and the same test file runs under a bare node and under the project's runner (a
// browser page never gets here: it loads the .css as a real style sheet). The text is read from next to
// this test (the compiled copy in out/, the source copy in src/) so the same text works in both trees. The
// document view itself no longer imports a style sheet (the card entry `readerWidget.ts` does), so under a
// bare node this hook stays idle.
const cssCopies = [
	new URL('../../browser/media/reader.css', new URL('.', import.meta.url)), // out/.../test/browser/ -> out/.../browser/media/
	new URL('../../../../../src/vs/workbench/contrib/reader/browser/media/reader.css', new URL('.', import.meta.url)) // from src/.../test/browser/
];
/** The text of the style sheet `url`, read from the compiled copy first and the source copy second. */
function readCssText(url: string): string {
	const read = globalThis['readFileSync'] as ((path: URL | string, encoding: string) => string) | undefined;
	if (typeof read !== 'function') {
		return ''; // no file reader here (a browser page): an empty style sheet, the cases read the DOM
	}
	for (const copy of cssCopies) {
		try {
			return read(new URL(url, copy), 'utf8'); // an absolute file URL ignores the base, a bare one takes it
		} catch {
			// this copy is not there: the next one is tried
		}
	}
	return ''; // no copy found: the cases read the DOM the view builds, not its colours
}
try {
	const nodeModule = await import('node:module') as { registerHooks(hooks: { load(url: string, context: unknown, nextLoad: (url: string) => unknown): unknown }): void };
	const nodeFs = await import('node:fs') as { readFileSync(path: URL | string, encoding: string): string };
	g['readFileSync'] = nodeFs.readFileSync; // readCssText reads through it
	nodeModule.registerHooks({
		load(url: string, _context: unknown, nextLoad: (url: string) => unknown): unknown {
			if (!url.endsWith('.css')) {
				return nextLoad(url); // every other module is loaded as usual
			}
			// the style sheet becomes a module that exports its rules as text
			return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(readCssText(url))};\n` };
		}
	});
} catch {
	// no module hooks here (a browser test page): the real style sheet is loaded with the page
}

// --- the cases themselves, loaded only now that the hooks above are in place --------------------------
const cases = await import('./readerDocumentViewCases.js') as {
	SUITE_TITLE?: string;
	runReaderDocumentViewCases?: (doc: Document, register: (name: string, body: () => Promise<void>) => void) => Promise<void>;
};
const doc = g['document'] as Document;

// A runner with a real DOM (the project's browser test page) runs the cases through its own `test`; a bare
// `node --test` and the project's Node unit entry run them through the collector below, which prints what
// each case did and puts a plain one-line failure on the error stream (a human sentence first, then the
// original error) and sets the exit code when a case did not hold.
const collectorIsRunning = typeof g['suite'] === 'function' && typeof g['test'] === 'function';
if (typeof cases.runReaderDocumentViewCases === 'function' && typeof doc === 'object' && doc !== null) {
	const collected: Array<[string, () => Promise<void>]> = [];
	await cases.runReaderDocumentViewCases(doc, (name, body) => { collected.push([name, body]); });
	if (collectorIsRunning) {
		// a runner that has its own `test`: hand the cases to it under the suite name of the cases
		(g['suite'] as (name: string, body: () => void) => void)(cases.SUITE_TITLE ?? 'UI-178 Reader document view', () => {
			for (const [name, body] of collected) {
				(g['test'] as (name: string, body: () => Promise<void>) => void)(name, body);
			}
		});
	} else {
		// no runner here: run them one after another and report what each did
		let failures = 0;
		for (const [name, body] of collected) {
			try {
				await body();
				console.log(`ok  ${name}`);
			} catch (error) {
				failures++;
				console.log(`FAIL ${name}`);
				console.log(`  one line: the case "${name}" did not do what it promises (the error is below)`);
				console.log(`  ${(error as Error | undefined)?.stack ?? String(error)}`);
			}
		}
		if (failures > 0) {
			process.exitCode = 1;
		}
	}
} else {
	// no document to run on: say so instead of staying quiet
	console.log(`no document to run the Reader document view cases on (${String(g['document'])})`);
}
