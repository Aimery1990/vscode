/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

// A bare `node --test` has no `window`, while the reader browser code reads `base/browser/window.js`
// (which does `const mainWindow = window`). ESM runs every static import before any statement of the
// importing file, so the stand-in has to live in its own module that the test imports FIRST. Under a
// browser test page the real `window` is already there and nothing is changed.
const g = globalThis as Record<string, unknown>;
if (typeof g['window'] !== 'object' || g['window'] === null) {
	const w = g as Record<string, unknown>;
	w['window'] = w; // mainWindow = window, so globalThis stands in for the window object
	// base/browser/dom.js reads mainWindow.location.href at import time; a file:// href is enough for a test
	w['location'] ??= { href: 'file:///reader-test/', protocol: 'file:', host: '', hostname: '', pathname: '/reader-test/', search: '', hash: '' };
	// a little of the document, so the code that appends nodes has something to work on
	if (typeof w['document'] !== 'object' || w['document'] === null) {
		w['document'] = {
			body: { appendChild: () => undefined, removeChild: () => undefined },
			createElement: (tag: string) => new (w['HTMLElement'] as { new(tag?: string): unknown })(tag),
			querySelector: () => null, querySelectorAll: () => [], addEventListener: () => undefined, removeEventListener: () => undefined
		};
	}
	// base/browser/dom.js declares `class ConnectionObserverElement extends HTMLElement` at import time
	if (typeof w['HTMLElement'] !== 'function') {
		w['HTMLElement'] = class HTMLElement {
			style: Record<string, string> = {};
			className = '';
			title = '';
			setAttribute(): void { /* not needed here */ }
			appendChild(): void { /* not needed here */ }
		};
	}
	// ...and registers it with customElements.get / .define at import time
	if (typeof w['customElements'] !== 'object' || w['customElements'] === null) {
		w['customElements'] = { get: () => undefined, define: () => undefined, whenDefined: () => Promise.resolve() };
	}
}
export { };