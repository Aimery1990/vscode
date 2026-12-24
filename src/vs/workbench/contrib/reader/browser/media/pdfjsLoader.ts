/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../../base/browser/window.js';
import { FileAccess } from '../../../../../base/common/network.js';
import { createTrustedTypesPolicy } from '../../../../../base/browser/trustedTypes.js';

/**
 * UI-178 Reader: loads the pdfjs-dist 3.11.174 bundle that ships with the repo (the copy of
 * `extensions/media-preview/media/`, registered in cgmanifest.json) once per window, so several
 * Reader cards share one script tag and one worker.
 *
 * The window enforces Trusted Types for scripts (CSP `require-trusted-types-for 'script'`), the same
 * pattern as `vs/base/browser/htmlToMarkdown.ts`. This window refuses a plain string for a script
 * `src` and for a `Worker` URL, so both pdfjs scripts are loaded as classic script elements whose
 * `src` is wrapped by a Trusted Types policy (`createTrustedTypesPolicy('readerPdfScript', ...)`).
 * The page's AMD `define` is hidden while each script runs, so the UMD bundles take their plain
 * branch and set `globalThis.pdfjsLib` / `globalThis.pdfjsWorker` synchronously. With
 * `globalThis.pdfjsWorker` already set, pdfjs uses its main-thread worker (`_mainThreadWorkerMessageHandler`)
 * and never calls `new Worker(...)` or its own `loadScript` - the two places that assign plain-string
 * URLs this window's Trusted Types setup refuses.
 */

/** The Trusted Types policy for the PDF script and worker URLs (allowlisted in the workbench CSP). */
const ttPolicy = createTrustedTypesPolicy('readerPdfScript', { createScriptURL: value => value });

/** The type of the last value the policy returned (a probe can read it back to confirm the type). */
export let lastScriptSrcType: string | undefined;

/** Wraps a script URL for a CSP-safe assignment when a Trusted Types policy is available. */
function trustedScriptSrc(url: string): string | { toString(): string } {
	// the policy returns a TrustedScriptURL object; this window only accepts that object for a
	// script `src` (a plain string is refused), so the object itself goes through when there is one
	const src = ttPolicy?.createScriptURL ? ttPolicy.createScriptURL(url) : url;
	lastScriptSrcType = typeof src;
	return src;
}

/** The parts of the pdfjs UMD bundle the Reader uses (no @types/pdfjs-dist in the repo). */
export interface IPdfJsLib {
	getDocument(parameters: { data: Uint8Array; worker?: Worker }): { promise: Promise<IPdfDocument> };
	GlobalWorkerOptions?: { workerSrc?: string | { toString(): string } };
}

/** One loaded PDF document (the parts of a PDFDocumentProxy the Reader uses). */
export interface IPdfDocument {
	readonly numPages: number;
	getPage(number: number): Promise<IPdfPage>;
}

/** One page of a loaded PDF (the parts of a PDFPageProxy the Reader uses). */
export interface IPdfPage {
	getViewport(options: { scale: number }): { width: number; height: number; scale: number };
	render(parameters: { canvasContext: CanvasRenderingContext2D | null; viewport: { width: number; height: number } }): { promise: Promise<void> };
	getTextContent(): Promise<{ items: ReadonlyArray<{ str?: string; transform?: number[]; height?: number }> }>;
}

/** The globals the UMD bundles put the library and the worker on. */
interface IGlobalWithPdfJs extends Window {
	pdfjsLib?: IPdfJsLib;
	pdfjsWorker?: unknown;
}

let loadPromise: Promise<IPdfJsLib> | undefined;

/** Loads `pdf.min.js` once and pre-loads the worker; resolves to the `pdfjsLib` global. */
export function loadPdfJs(): Promise<IPdfJsLib> {
	if (loadPromise) {
		return loadPromise;
	}
	loadPromise = doLoadPdfJs().catch(err => {
		loadPromise = undefined; // a failed load may be retried (a later card opening a PDF)
		throw err;
	});
	return loadPromise;
}

async function doLoadPdfJs(): Promise<IPdfJsLib> {
	const win = mainWindow as IGlobalWithPdfJs;
	if (win.pdfjsLib) {
		await preloadPdfWorker();
		return win.pdfjsLib;
	}
	const scriptUri = FileAccess.asBrowserUri('vs/workbench/contrib/reader/browser/media/pdf.min.js');
	const workerUri = FileAccess.asBrowserUri('vs/workbench/contrib/reader/browser/media/pdf.worker.min.js');

	// The library is a classic script whose src the policy wraps. The page's AMD `define` is hidden
	// while the script runs so the UMD takes its plain branch and sets `globalThis.pdfjsLib`
	// (and `globalThis['pdfjs-dist/build/pdf']`) synchronously; it is restored right after.
	const { script, restoreDefine } = insertClassicScript(scriptUri.toString(true));

	// Poll for the library instead of a fixed wait: the script runs asynchronously, and a
	// TrustedScriptURL `src` assignment does not always fire the load / error events, so the events
	// only speed up the happy path and the polling is what decides.
	let lib: IPdfJsLib | undefined;
	for (let i = 0; i < 50 && !lib; i++) {
		lib = win.pdfjsLib
			?? (globalThis as { pdfjsLib?: IPdfJsLib }).pdfjsLib
			?? (globalThis as { 'pdfjs-dist/build/pdf'?: IPdfJsLib })['pdfjs-dist/build/pdf'];
		if (!lib) {
			await new Promise(resolve => setTimeout(resolve, 100));
		}
	}
	restoreDefine();

	const state = {
		scriptSrc: scriptUri.toString(true),
		workerSrc: workerUri.toString(true),
		scriptInserted: !!script,
		hasWinPdfjs: !!win.pdfjsLib,
		hasGlobalPdfjs: !!lib,
		scriptSrcType: lastScriptSrcType
	};
	(mainWindow as Window & { __readerPdfjsState?: unknown }).__readerPdfjsState = state;
	mainWindow.console.log('[Reader] pdfjs load state:', JSON.stringify(state));

	if (!lib) {
		throw new Error('The PDF renderer script loaded but did not define pdfjsLib.');
	}
	await preloadPdfWorker();
	return lib;
}

/**
 * Pre-loads the pdfjs worker on the main thread: a classic script element whose src the policy wraps,
 * with the AMD `define` hidden so the worker UMD takes its plain branch and sets
 * `globalThis.pdfjsWorker`. pdfjs then finds `_mainThreadWorkerMessageHandler` already set and uses
 * the main-thread worker directly - no `new Worker(...)` and no pdfjs `loadScript` (both assign
 * plain-string URLs this window's Trusted Types setup refuses).
 */
async function preloadPdfWorker(): Promise<void> {
	const win = mainWindow as IGlobalWithPdfJs;
	if (win.pdfjsWorker) {
		return; // another card already pre-loaded it
	}
	const workerUri = FileAccess.asBrowserUri('vs/workbench/contrib/reader/browser/media/pdf.worker.min.js');
	const { restoreDefine } = insertClassicScript(workerUri.toString(true));
	for (let i = 0; i < 40 && !win.pdfjsWorker; i++) {
		await new Promise(resolve => setTimeout(resolve, 50));
	}
	restoreDefine();
	// Record what the worker ended up as, so a probe can confirm the worker global was set.
	(mainWindow as Window & { __readerWorkerState?: unknown }).__readerWorkerState = {
		workerSrc: workerUri.toString(true),
		hasPdfjsWorker: !!win.pdfjsWorker,
		trustedTypesAvailable: !!mainWindow.trustedTypes
	};
	mainWindow.console.log('[Reader] pdfjs worker state:', JSON.stringify((mainWindow as Window & { __readerWorkerState?: unknown }).__readerWorkerState));
}

/** Inserts one classic script element whose `src` the Trusted Types policy wraps; returns it with a restore function for the hidden AMD `define`. */
function insertClassicScript(url: string): { script: HTMLScriptElement; restoreDefine: () => void } {
	const win = mainWindow as Window & { define?: unknown };
	const hadDefine = win.define;
	// hide the page's AMD define while the UMD script runs, so it takes the plain branch
	win.define = undefined;
	let restored = false;
	const restore = () => {
		if (!restored) {
			restored = true;
			if (win.define === undefined) {
				win.define = hadDefine;
			}
		}
	};
	const script = win.document.createElement('script');
	script.addEventListener('load', restore);
	script.addEventListener('error', restore);
	// the policy wraps the URL; the TrustedScriptURL object is what this window accepts for src
	(script as HTMLScriptElement & { src: unknown }).src = trustedScriptSrc(url) as string;
	win.document.head.appendChild(script);
	return { script, restoreDefine: restore };
}