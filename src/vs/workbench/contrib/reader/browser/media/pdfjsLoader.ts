/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../../base/browser/window.js';
import { FileAccess } from '../../../../../base/common/network.js';

/**
 * UI-178 Reader: loads the pdfjs-dist 3.11.174 bundle that ships with the repo (the copy of
 * `extensions/media-preview/media/`, registered in cgmanifest.json) once per window, so several
 * Reader cards share one script tag and one PDF worker.
 */

/** The parts of the pdfjs UMD bundle the Reader uses (no @types/pdfjs-dist in the repo). */
export interface IPdfJsLib {
	getDocument(parameters: { data: Uint8Array }): { promise: Promise<IPdfDocument> };
	GlobalWorkerOptions?: { workerSrc?: string };
}

/** One loaded PDF document (the parts of a PDFDocumentProxy the Reader uses). */
export interface IPdfDocument {
	readonly numPages: number;
	getPage(number: number): Promise<IPdfPage>;
}

/** One page of a loaded PDF (the parts of a PDFPageProxy the Reader uses). */
export interface IPdfPage {
	getViewport(options: { scale: number }): { width: number; height: number };
	render(parameters: { canvasContext: CanvasRenderingContext2D | null; viewport: { width: number; height: number } }): { promise: Promise<void> };
	getTextContent(): Promise<{ items: ReadonlyArray<{ str?: string; transform?: number[]; height?: number }> }>;
}

/** The global the UMD bundle puts the library on. */
interface IGlobalWithPdfJs extends Window {
	pdfjsLib?: IPdfJsLib;
}

let loadPromise: Promise<IPdfJsLib> | undefined;

/**
 * Loads `pdf.min.js` into this window (once) and points the worker at the copied
 * `pdf.worker.min.js`. Resolves to the `pdfjsLib` global.
 */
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
		setWorkerSrc(win.pdfjsLib);
		return win.pdfjsLib;
	}
	const scriptUri = FileAccess.asFileUri('vs/workbench/contrib/reader/browser/media/pdf.min.js');
	await new Promise<void>((resolve, reject) => {
		const script = mainWindow.document.createElement('script');
		script.src = scriptUri.toString(true);
		script.addEventListener('load', () => resolve());
		script.addEventListener('error', () => reject(new Error(`Could not load the PDF renderer script (${scriptUri.toString()}).`)));
		mainWindow.document.head.appendChild(script);
	});
	if (!win.pdfjsLib) {
		throw new Error('The PDF renderer script loaded but did not define pdfjsLib.');
	}
	setWorkerSrc(win.pdfjsLib);
	return win.pdfjsLib;
}

function setWorkerSrc(pdfjsLib: IPdfJsLib): void {
	if (!pdfjsLib.GlobalWorkerOptions || pdfjsLib.GlobalWorkerOptions.workerSrc) {
		return;
	}
	const workerUri = FileAccess.asFileUri('vs/workbench/contrib/reader/browser/media/pdf.worker.min.js').toString(true);
	pdfjsLib.GlobalWorkerOptions.workerSrc = workerUri;
}