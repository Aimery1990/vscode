/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { safeIntl } from '../../../../base/common/date.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { groupPdfTextLines, IPdfTextLine, PdfDrawnWidths, pdfFlowingText, pdfLineAt, splitPdfTextItem } from '../common/readerPdfText.js';
import { IPdfJsLib, IPdfPage, IPdfViewport } from './media/pdfjsLoader.js';

// The transparent text over a PDF page and the selection of it with the mouse.
//
// The text is laid out by pdf.js itself (`renderTextLayer`), and the browser makes the selection, as in the PDF view
// of Firefox. What is added here:
// - the lines pdf.js hands out are cut into words first, so the words in the middle of a line sit right as well;
// - a pointer that stands on no text (between two lines, in a margin, beside the page) means the closest character.
//   Left alone, the browser would jump to the end of a run or select the rest of the page there;
// - a word or a line may be made of several pieces of text in the PDF, down to one piece for each letter.

/** The class of one page's text layer, and of one piece of text in it. */
export const PDF_TEXT_LAYER_CLASS = 'reader-pdf-textlayer';
const PDF_TEXT_ITEM_CLASS = 'reader-textlayer-item';
const PDF_PASSAGE_CLASS = 'reader-pdf-passage';

/** How far the pointer moves before a press counts as a drag, in pixels. */
const DRAG_START_PX = 3;
/** Two pieces of text closer than this (in line heights) belong to one word. */
const WORD_GAP = 0.18;

/** One text layer: the pieces of text on the page, in the order of the document. */
interface ILayer {
	readonly element: HTMLElement;
	readonly items: readonly HTMLElement[];
	/** Measured when first needed, relative to the layer, for the layer width `measuredAt`. */
	lines?: IPdfTextLine[];
	measuredAt?: number;
}

const layers = new WeakMap<HTMLElement, ILayer>();
let measureContext: CanvasRenderingContext2D | null | undefined;

/** Builds the transparent text of one page into `container`. `viewport` is the one the page was drawn with. */
export async function buildPdfTextLayer(lib: IPdfJsLib | undefined, page: IPdfPage, container: HTMLElement, viewport: IPdfViewport): Promise<void> {
	container.style.setProperty('--scale-factor', String(viewport.scale));
	const content = await page.getTextContent();
	if (!lib?.renderTextLayer) {
		return;
	}
	const styles: Record<string, { fontFamily: string }> = {};
	for (const name of Object.keys(content.styles ?? {})) {
		// the page is drawn by now, so its fonts are here: the same font lays out the letters inside a word
		const style = content.styles![name];
		styles[name] = { ...style, fontFamily: `"${name}", ${style.fontFamily}` };
	}
	// what the page was drawn with; pdf.js keeps it beside the page
	const drawn = [...page._intentStates?.values() ?? []].find(state => state.operatorList?.lastChunk)?.operatorList;
	const widths = drawn && new PdfDrawnWidths(drawn);
	if (measureContext === undefined) {
		measureContext = DOM.$<HTMLCanvasElement>('canvas').getContext('2d');
	}
	const measured = (family: string | undefined, text: string): number => {
		if (!measureContext) {
			return text.length * 500;
		}
		measureContext.font = `100px ${family ?? 'sans-serif'}`;
		return measureContext.measureText(text).width * 10;
	};
	const items = content.items.flatMap(item => {
		if (!/\S\s|\s\S/.test(item.str ?? '')) {
			widths?.next(item.str ?? ''); // one word: it keeps the width of the run
			return [item];
		}
		return splitPdfTextItem(item, (fontName, text) => widths?.next(text) ?? { width: measured(fontName ? styles[fontName]?.fontFamily : undefined, text) });
	});
	const textDivs: HTMLElement[] = [];
	DOM.clearNode(container);
	await lib.renderTextLayer({ textContentSource: { items, styles }, container, viewport, textDivs }).promise;
	const shown: HTMLElement[] = [];
	const texts = items.filter(item => item.str !== undefined);
	textDivs.forEach((div, i) => {
		if (!div.parentElement) {
			return; // a piece without text
		}
		div.classList.add(PDF_TEXT_ITEM_CLASS);
		shown.push(div);
		// pdf.js leaves a single character at the width the browser gives it; here it gets the width it has on the page
		const text = div.textContent ?? '';
		const width = (texts[i]?.width ?? 0) * viewport.scale;
		if (text.length === 1 && width > 0 && !div.style.transform.includes('scaleX')) {
			const size = Math.hypot(texts[i].transform![2], texts[i].transform![3]) * viewport.scale;
			const natural = measured(div.style.fontFamily, text) / 1000 * size;
			if (natural > 0) {
				div.style.transform = `${div.style.transform} scaleX(${width / natural})`.trim();
			}
		}
	});
	layers.set(container, { element: container, items: shown });
}

/** The lines of a layer, measured once for every size of the page; their boxes are relative to the layer. */
function linesOf(layer: ILayer, origin: DOMRect): IPdfTextLine[] {
	if (!layer.lines || layer.measuredAt !== origin.width) {
		layer.lines = groupPdfTextLines(layer.items.map(item => {
			const rect = item.getBoundingClientRect();
			return { left: rect.left - origin.left, top: rect.top - origin.top, right: rect.right - origin.left, bottom: rect.bottom - origin.top };
		}));
		layer.measuredAt = origin.width;
	}
	return layer.lines;
}

/** A place between two characters of the text. */
interface ICaret {
	readonly node: Node;
	readonly offset: number;
}

/** A piece of the text, from one place to a later one. */
interface ISpan {
	readonly start: ICaret;
	readonly end: ICaret;
}

/** What the pointer means: the place, and the line of the layer it is on. */
interface IHit {
	readonly layer: ILayer;
	readonly line: IPdfTextLine;
	readonly item: number;
	readonly caret: ICaret;
	/** The character under the pointer (the caret stands before or after it). */
	readonly char: number;
}

function layerOf(page: HTMLElement): ILayer | undefined {
	for (const child of page.children) {
		const layer = DOM.isHTMLElement(child) ? layers.get(child) : undefined;
		if (layer) {
			return layer;
		}
	}
	return undefined;
}

/** The character closest to a point of the window. */
function hitAt(pages: readonly HTMLElement[], x: number, y: number): IHit | undefined {
	let best: { layer: ILayer; origin: DOMRect; distance: number } | undefined;
	for (const page of pages) {
		const layer = layerOf(page);
		if (!layer?.items.length) {
			continue;
		}
		const origin = layer.element.getBoundingClientRect();
		const distance = y < origin.top ? origin.top - y : y > origin.bottom ? y - origin.bottom : 0;
		if (!best || distance < best.distance) {
			best = { layer, origin, distance };
		}
	}
	if (!best) {
		return undefined;
	}
	const { layer, origin } = best;
	const line = pdfLineAt(linesOf(layer, origin), x - origin.left, y - origin.top);
	if (!line) {
		return undefined;
	}
	let item = line.from;
	let itemDistance = Number.POSITIVE_INFINITY;
	for (let i = line.from; i <= line.to; i++) {
		const rect = layer.items[i].getBoundingClientRect();
		const distance = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
		if (distance < itemDistance) {
			item = i;
			itemDistance = distance;
		}
	}
	const node = layer.items[item].firstChild;
	if (!node) {
		return undefined;
	}
	const length = node.textContent?.length ?? 0;
	const range = mainWindow.document.createRange();
	let char = 0;
	let offset = 0;
	let charDistance = Number.POSITIVE_INFINITY;
	for (let i = 0; i < length; i++) {
		range.setStart(node, i);
		range.setEnd(node, i + 1);
		const rect = range.getBoundingClientRect();
		const distance = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
		if (rect.width > 0 && distance < charDistance) {
			char = i;
			charDistance = distance;
			offset = x > (rect.left + rect.right) / 2 ? i + 1 : i;
		}
	}
	return { layer, line, item, caret: { node, offset }, char };
}

/** The whole line under the pointer. */
function lineSpan(hit: IHit): ISpan | undefined {
	const first = hit.layer.items[hit.line.from].firstChild;
	const last = hit.layer.items[hit.line.to].firstChild;
	return first && last ? { start: { node: first, offset: 0 }, end: { node: last, offset: last.textContent?.length ?? 0 } } : undefined;
}

/** The word under the pointer; it may run over several pieces of text of the line. */
function wordSpan(hit: IHit): ISpan | undefined {
	let text = '';
	let at = 0;
	const places: ICaret[] = []; // the place of every character of `text`
	let right = Number.NEGATIVE_INFINITY;
	for (let i = hit.line.from; i <= hit.line.to; i++) {
		const node = hit.layer.items[i].firstChild;
		if (!node) {
			continue;
		}
		const rect = hit.layer.items[i].getBoundingClientRect();
		if (text && rect.left - right > rect.height * WORD_GAP) {
			places.push({ node, offset: 0 }); // a gap the PDF has no blank for
			text += ' ';
		}
		right = rect.right;
		if (i === hit.item) {
			at = text.length + hit.char;
		}
		const value = node.textContent ?? '';
		for (let c = 0; c < value.length; c++) {
			places.push({ node, offset: c });
		}
		text += value;
	}
	const segments = [...safeIntl.Segmenter(undefined, { granularity: 'word' }).value.segment(text)];
	let found = segments.findIndex(segment => at >= segment.index && at < segment.index + segment.segment.length);
	if (found >= 0 && !segments[found].segment.trim()) {
		// the blank between two words: the word before it
		found = found > 0 ? found - 1 : found + 1;
	}
	const segment = segments[found];
	if (!segment) {
		return undefined;
	}
	const start = places[segment.index];
	const end = places[segment.index + segment.segment.length - 1];
	return { start, end: { node: end.node, offset: end.offset + 1 } };
}

function isBefore(a: ICaret, b: ICaret): boolean {
	if (a.node === b.node) {
		return a.offset < b.offset;
	}
	return !!(a.node.compareDocumentPosition(b.node) & 4 /* Node.DOCUMENT_POSITION_FOLLOWING */);
}

function select(from: ICaret, to: ICaret): void {
	const selection = mainWindow.getSelection();
	if (!selection || (selection.anchorNode === from.node && selection.anchorOffset === from.offset && selection.focusNode === to.node && selection.focusOffset === to.offset)) {
		return;
	}
	selection.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
}

/** A press of the left button that has not been released yet. */
interface IPress {
	readonly unit: 'character' | 'word' | 'line';
	/** The press was on a piece of text: the browser then follows the pointer by itself while it stays on text. */
	readonly onText: boolean;
	readonly x: number;
	readonly y: number;
	/** Where the selection starts; with a word or a line, that word or line. */
	readonly start: ISpan;
	moved: boolean;
}

/** The selection with the mouse on the pages of one open PDF. */
export class PdfSelection extends Disposable {

	private press: IPress | undefined;
	private pointer: { x: number; y: number; target: EventTarget | null } | undefined;
	private settling = false;
	private hadSelection = false;

	constructor(
		private readonly host: HTMLElement,
		scroller: HTMLElement,
		private readonly pages: () => readonly HTMLElement[],
		private readonly onRelease: () => void,
	) {
		super();
		this._register(DOM.addDisposableListener(host, DOM.EventType.MOUSE_DOWN, (e: MouseEvent) => this.onMouseDown(e)));
		// the pointer may leave the pages and even the card while the button is held
		this._register(DOM.addDisposableListener(mainWindow, DOM.EventType.MOUSE_MOVE, (e: MouseEvent) => this.onMouseMove(e), true));
		this._register(DOM.addDisposableListener(mainWindow, DOM.EventType.MOUSE_UP, () => this.onMouseUp(), true));
		this._register(DOM.addDisposableListener(scroller, DOM.EventType.SCROLL, () => {
			if (this.press?.moved) {
				this.schedule(); // the page moves under a pointer that is held at the edge
			}
		}, { passive: true }));
	}

	/** True while the button is held: the pages that carry the selection must not be rebuilt. */
	get isDragging(): boolean {
		return !!this.press;
	}

	private onMouseDown(e: MouseEvent): void {
		const selection = mainWindow.getSelection();
		this.hadSelection = !!selection && !selection.isCollapsed;
		this.press = undefined;
		if (e.button !== 0 || e.ctrlKey) {
			return;
		}
		const hit = hitAt(this.pages(), e.clientX, e.clientY);
		if (!hit || e.shiftKey) {
			return; // nothing to select here, or the browser extends the selection it has
		}
		const unit = e.detail >= 3 ? 'line' : e.detail === 2 ? 'word' : 'character';
		const start = (unit === 'line' ? lineSpan(hit) : unit === 'word' ? wordSpan(hit) : undefined) ?? { start: hit.caret, end: hit.caret };
		if (unit === 'character' && this.hadSelection) {
			// without this the browser would start to drag the selected text instead of selecting anew
			selection?.removeAllRanges();
		}
		this.press = { unit, onText: isTextItem(e.target), x: e.clientX, y: e.clientY, start, moved: false };
		this.pointer = { x: e.clientX, y: e.clientY, target: e.target };
		if (unit !== 'character') {
			this.schedule();
		}
	}

	private onMouseMove(e: MouseEvent): void {
		const press = this.press;
		if (!press) {
			return;
		}
		if (!(e.buttons & 1)) {
			this.onMouseUp(); // released outside the window
			return;
		}
		this.pointer = { x: e.clientX, y: e.clientY, target: e.target };
		press.moved = press.moved || Math.hypot(e.clientX - press.x, e.clientY - press.y) >= DRAG_START_PX;
		if (press.moved) {
			this.schedule();
		}
	}

	private onMouseUp(): void {
		if (!this.press) {
			return;
		}
		if (this.settling) {
			this.apply();
		}
		this.press = undefined;
		this.pointer = undefined;
		this.onRelease();
	}

	/** Runs after the browser has made its own selection for this move and before the next picture is drawn. */
	private schedule(): void {
		if (this.settling) {
			return;
		}
		this.settling = true;
		DOM.scheduleAtNextAnimationFrame(mainWindow, () => {
			if (this.settling) {
				this.apply();
			}
		});
	}

	private apply(): void {
		this.settling = false;
		const press = this.press;
		const pointer = this.pointer;
		if (!press || !pointer || this._store.isDisposed) {
			return;
		}
		if (!press.start.start.node.isConnected) {
			this.press = undefined; // the page was laid out anew
			return;
		}
		if (press.unit === 'character') {
			if (press.onText && isTextItem(pointer.target) && this.host.contains(pointer.target as Node)) {
				return; // on text: this is the browser's own selection
			}
			const hit = hitAt(this.pages(), pointer.x, pointer.y);
			if (hit) {
				select(press.start.start, hit.caret);
			}
			return;
		}
		const hit = press.moved ? hitAt(this.pages(), pointer.x, pointer.y) : undefined;
		const now = hit && (press.unit === 'line' ? lineSpan(hit) : wordSpan(hit));
		if (now && isBefore(now.start, press.start.start)) {
			select(press.start.end, now.start);
		} else {
			select(press.start.start, now && isBefore(press.start.end, now.end) ? now.end : press.start.end);
		}
	}

	/** The text a right-click means: the selection, or the word or line under the pointer when nothing was selected. */
	textForMenu(e: MouseEvent): string {
		const selection = mainWindow.getSelection();
		if (!this.hadSelection) {
			const hit = hitAt(this.pages(), e.clientX, e.clientY);
			// the browser picks the word under the pointer on a Mac; elsewhere, and beside the text, it is the line
			const span = hit && (selection && !selection.isCollapsed && isTextItem(e.target) ? wordSpan(hit) : lineSpan(hit));
			if (span) {
				select(span.start, span.end);
			}
		}
		if (!selection || selection.isCollapsed || !this.host.contains(selection.anchorNode)) {
			return '';
		}
		return pdfFlowingText(selection.toString());
	}
}

function isTextItem(target: EventTarget | null): boolean {
	return DOM.isHTMLElement(target) && target.classList.contains(PDF_TEXT_ITEM_CLASS);
}

/** True when a part of the selection is on this page. */
export function isPdfPageSelected(page: HTMLElement): boolean {
	const selection = mainWindow.getSelection?.();
	return !!selection && !selection.isCollapsed && selection.rangeCount > 0 && selection.getRangeAt(0).intersectsNode(page);
}

/** The pieces of text of a page that hold a passage; a long passage may go on on the next page. */
export function findPdfPassage(page: HTMLElement | undefined, passage: string): HTMLElement[] {
	const layer = page && layerOf(page);
	if (!layer) {
		return [];
	}
	const plain = (text: string | null) => (text ?? '').replace(/\s+/g, '').toLowerCase();
	let text = '';
	const ends = layer.items.map(item => (text += plain(item.textContent)).length);
	const needle = plain(passage);
	for (let length = needle.length; length > 0; length = length > 24 ? Math.floor(length / 2) : 0) {
		const at = text.indexOf(needle.slice(0, length));
		if (at >= 0) {
			return layer.items.filter((_item, i) => ends[i] > at && (i > 0 ? ends[i - 1] : 0) < at + length);
		}
	}
	return [];
}

/** Marks the passage a note was made from, until the next press in the document. */
export function markPdfPassage(pages: readonly HTMLElement[], items: readonly HTMLElement[]): void {
	for (const page of pages) {
		for (const item of layerOf(page)?.items ?? []) {
			item.classList.toggle(PDF_PASSAGE_CLASS, items.includes(item));
		}
	}
}
