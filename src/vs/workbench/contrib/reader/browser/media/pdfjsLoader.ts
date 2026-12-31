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

/** The two bundle paths the policy allows (DEMOW-0130 item 2: only the Reader's own files). */
const PDF_SCRIPT_PATH = 'vs/workbench/contrib/reader/browser/media/pdf.min.js';
const PDF_WORKER_PATH = 'vs/workbench/contrib/reader/browser/media/pdf.worker.min.js';

/** The allow-listed script paths the policy accepts (the Reader's own two bundles). */
const ALLOWED_SCRIPT_PATHS = [PDF_SCRIPT_PATH, PDF_WORKER_PATH];

/** The Trusted Types policy for the PDF script and worker URLs; only the Reader's own two bundles pass (DEMOW-0130 item 2). */
const ttPolicy = createTrustedTypesPolicy('readerPdfScript', {
	createScriptURL: value => {
		const url = String(value);
		// only the two own files are allowed; anything else is refused (a plain throw keeps the page
		// from loading an arbitrary script into the window)
		if (!ALLOWED_SCRIPT_PATHS.some(path => url.endsWith(path))) {
			throw new Error(`[Reader] The PDF script URL is not one of the Reader's own bundles: ${url}`);
		}
		return url;
	}
});

/** Wraps a script URL for a CSP-safe assignment when a Trusted Types policy is available. */
function trustedScriptSrc(url: string): string | { toString(): string } {
	// the policy returns a TrustedScriptURL object; this window only accepts that object for a
	// script `src` (a plain string is refused), so the object itself goes through when there is one
	return ttPolicy?.createScriptURL ? ttPolicy.createScriptURL(url) : url;
}

/** The parts of the pdfjs UMD bundle the Reader uses (no @types/pdfjs-dist in the repo). */
export interface IPdfJsLib {
	getDocument(parameters: { data: Uint8Array; isEvalSupported?: boolean; worker?: Worker }): { promise: Promise<IPdfDocument> };
	GlobalWorkerOptions?: { workerSrc?: string | { toString(): string } };
	/** pdfjs 3.11.174 exports this on the top-level library (confirmed by reading the bundle:
	 *  `e.renderTextLayer=function renderTextLayer(t)`). It lays a transparent, selectable text layer
	 *  into `container` and returns a task whose `.promise` settles when the layer is built. The Reader
	 *  probes for it before use and falls back to its own layout when a bundle does not export it. */
	renderTextLayer?(parameters: {
		/** The page's text content, as returned by `IPdfPage.getTextContent()`. */
		textContentSource: { items: ReadonlyArray<{ str?: string; transform?: number[]; height?: number; width?: number; fontName?: string; dir?: string; hasEOL?: boolean }> };
		/** The container element the layer is built into; it must carry `--scale-factor` equal to viewport.scale. */
		container: HTMLElement;
		/** The page viewport used to place the words. The Reader passes one whose `convertToViewportPoint`
		 *  already returns DISPLAYED pixels, so `scale` is the ratio of the displayed size over the PDF page
		 *  size (the column width over the PDF page width at the current zoom, DEMOW-0125 / DEMOW-0134). */
		viewport: { width: number; height: number; scale: number; rawDims?: { pageWidth: number; pageHeight: number; pageX: number; pageY: number }; convertToViewportPoint?: (x: number, y: number) => number[] };
	}): { promise: Promise<void>; cancel?: () => void };
}

/** One loaded PDF document (the parts of a PDFDocumentProxy the Reader uses). */
export interface IPdfDocument {
	readonly numPages: number;
	getPage(number: number): Promise<IPdfPage>;
}

/** One page of a loaded PDF (the parts of a PDFPageProxy the Reader uses). */
export interface IPdfPage {
	getViewport(options: { scale: number }): { width: number; height: number; scale: number; rawDims: { pageWidth: number; pageHeight: number; pageX: number; pageY: number }; convertToViewportPoint: (x: number, y: number) => number[] };
	render(parameters: { canvasContext: CanvasRenderingContext2D | null; viewport: { width: number; height: number } }): { promise: Promise<void> };
	getTextContent(): Promise<{ items: ReadonlyArray<{ str?: string; transform?: number[]; height?: number; width?: number; fontName?: string; dir?: string; hasEOL?: boolean }> }>;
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

/**
 * Opens one PDF document with the Reader's safe defaults (DEMOW-0130 item 1): eval is off, so a
 * document cannot run script through the PDF itself. Every Reader document goes through here.
 */
export async function openPdfDocument(data: Uint8Array): Promise<IPdfDocument> {
	const lib = await loadPdfJs();
	return lib.getDocument({ data, isEvalSupported: false }).promise;
}

async function doLoadPdfJs(): Promise<IPdfJsLib> {
	const win = mainWindow as IGlobalWithPdfJs;
	if (win.pdfjsLib) {
		await preloadPdfWorker();
		return win.pdfjsLib;
	}
	const scriptUri = FileAccess.asBrowserUri(PDF_SCRIPT_PATH);

	// The library is a classic script whose src the policy wraps. The page's AMD `define` is hidden
	// while the script runs so the UMD takes its plain branch and sets `globalThis.pdfjsLib`
	// (and `globalThis['pdfjs-dist/build/pdf']`) synchronously; it is restored right after.
	const { restoreDefine } = insertClassicScript(scriptUri.toString(true));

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

	mainWindow.console.log(`[Reader] pdfjs script loaded: ${scriptUri.toString(true)} (hasGlobalPdfjs=${!!lib})`);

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
	const workerUri = FileAccess.asBrowserUri(PDF_WORKER_PATH);
	const { restoreDefine } = insertClassicScript(workerUri.toString(true));
	for (let i = 0; i < 40 && !win.pdfjsWorker; i++) {
		await new Promise(resolve => setTimeout(resolve, 50));
	}
	restoreDefine();
	mainWindow.console.log(`[Reader] pdfjs worker pre-loaded: ${workerUri.toString(true)} (hasPdfjsWorker=${!!win.pdfjsWorker})`);
}

/** Inserts one classic script element whose `src` the Trusted Types policy wraps; returns a restore function for the hidden AMD `define`. */
function insertClassicScript(url: string): { restoreDefine: () => void } {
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
	return { restoreDefine: restore };
}