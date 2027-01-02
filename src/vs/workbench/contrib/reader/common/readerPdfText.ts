/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * The text of a PDF page, cut into words that sit where the page draws them (no DOM here).
 *
 * pdf.js hands out the text of a page in runs; in a real document a run is often a whole line. Its text layer makes
 * one element per run and stretches it to the width of the run. That puts both ends of the line right, but the words
 * inside drift, because the browser lays them out with its own spacing. So every run is cut into its words and the
 * blanks between them first, each with the place and the width it has in the PDF; pdf.js then lays those out.
 */

/** One run of text, the fields of a pdf.js text item that are used here. */
export interface IPdfTextItem {
	readonly str?: string;
	readonly dir?: string;
	/** The width of the run along its baseline, in PDF units. */
	readonly width?: number;
	readonly height?: number;
	readonly transform?: number[];
	readonly fontName?: string;
	readonly hasEOL?: boolean;
}

/** A word as it was drawn, in thousandths of the font size. */
export interface IPdfDrawnWord {
	readonly width: number;
	/** The blank between it and the word before; missing when the two were drawn apart. */
	readonly blankBefore?: number;
}

/** Tells the size of a word or, as a guess, of a blank. */
export type PdfTextMeasure = (fontName: string | undefined, text: string) => IPdfDrawnWord;

/** What a page was drawn with: the numbers of the pdf.js operators (`OPS`) and their arguments. */
export interface IPdfOperators {
	readonly fnArray: readonly number[];
	readonly argsArray: readonly unknown[];
}

const enum PdfOperator {
	Save = 10,
	Restore = 11,
	SetCharSpacing = 33,
	SetWordSpacing = 34,
	SetFont = 37,
	ShowText = 44,
	FormBegin = 74,
	FormEnd = 75,
}

/** A blank narrower or wider than this (in font sizes) means the sizes of the words do not fit the line. */
const NARROWEST_BLANK = 0.08;
const WIDEST_BLANK = 3;

/** How far ahead of the last word the next one is looked for, in characters. */
const SEARCH_AHEAD = 300;

/**
 * The widths the words of a page were drawn with, in thousandths of the font size: the letters of the font, the spacing
 * between them and the kerning. The words are asked for in the order of the page.
 */
export class PdfDrawnWidths {

	/** The letters drawn on the page, without blanks; a sign that stands for several letters fills several places. */
	private text = '';
	private readonly signOf: number[] = [];
	/** `after`: how far it is from the end of this sign to the next one that was drawn with it (`run`). */
	private readonly signs: { readonly width: number; after: number; readonly run: number }[] = [];
	private at = 0;

	constructor(operators: IPdfOperators) {
		let state = { size: 0, letters: 0, words: 0 };
		const saved: typeof state[] = [];
		for (let i = 0; i < operators.fnArray.length; i++) {
			const args = operators.argsArray[i] as readonly unknown[];
			switch (operators.fnArray[i]) {
				case PdfOperator.Save:
				case PdfOperator.FormBegin:
					saved.push(state);
					break;
				case PdfOperator.Restore:
				case PdfOperator.FormEnd:
					state = saved.pop() ?? state;
					break;
				case PdfOperator.SetCharSpacing:
					state = { ...state, letters: Number(args[0]) };
					break;
				case PdfOperator.SetWordSpacing:
					state = { ...state, words: Number(args[0]) };
					break;
				case PdfOperator.SetFont:
					state = { ...state, size: Math.abs(Number(args[1])) };
					break;
				case PdfOperator.ShowText:
					this.add(args[0] as readonly unknown[], i, state.size > 0 ? state.letters / state.size * 1000 : 0, state.size > 0 ? state.words / state.size * 1000 : 0);
					break;
			}
		}
	}

	private add(signs: readonly unknown[], run: number, letterSpacing: number, wordSpacing: number): void {
		let last: { after: number } | undefined;
		for (const sign of signs) {
			if (typeof sign === 'number') {
				if (last) {
					last.after -= sign; // kerning, or the blank after the word
				}
				continue;
			}
			const { unicode, width, isSpace } = (sign ?? {}) as { unicode?: string; width?: number; isSpace?: boolean };
			const letters = lettersOf(unicode ?? '');
			const after = letterSpacing + (isSpace ? wordSpacing : 0);
			if (!letters) {
				if (last) {
					last.after += (width ?? 0) + after;
				}
				continue;
			}
			const added = { width: width ?? 0, after, run };
			last = added;
			this.signs.push(added);
			for (let i = 0; i < letters.length; i++) {
				this.signOf.push(this.signs.length - 1);
			}
			this.text += letters;
		}
	}

	/** The next word; undefined when it is not found among the letters that were drawn. */
	next(word: string): IPdfDrawnWord | undefined {
		const letters = lettersOf(word);
		const found = letters ? this.text.slice(this.at, this.at + SEARCH_AHEAD + letters.length).indexOf(letters) : -1;
		if (found < 0) {
			return undefined;
		}
		const from = this.signOf[this.at + found];
		this.at += found + letters.length;
		const to = this.signOf[this.at - 1];
		let width = 0;
		for (let i = from; i <= to; i++) {
			width += this.signs[i].width + (i < to ? this.signs[i].after : 0);
		}
		const before = found === 0 ? this.signs[from - 1] : undefined;
		return { width, blankBefore: before?.run === this.signs[from].run ? before.after : undefined };
	}
}

/** The letters of a text as pdf.js hands them out: no blanks, a ligature as its letters. */
function lettersOf(text: string): string {
	return text.normalize('NFKC').replace(/\s+/g, '');
}

/** Cuts one run into its words and the blanks between them. A run that cannot be cut safely stays as it is. */
export function splitPdfTextItem(item: IPdfTextItem, measure: PdfTextMeasure): IPdfTextItem[] {
	const str = item.str ?? '';
	const transform = item.transform;
	const width = item.width ?? 0;
	const parts = str.match(/\s+|\S+/g) ?? [];
	// text that runs from right to left is laid out by the browser as a whole
	if (parts.length < 2 || !transform || !(width > 0) || (item.dir && item.dir !== 'ltr')) {
		return [item];
	}
	const size = Math.hypot(transform[0], transform[1]);
	if (!(size > 0)) {
		return [item];
	}
	const isBlank = (part: string) => !part.trim();
	const drawn = parts.map(part => measure(item.fontName, part));
	const em = size / 1000;
	// a blank is as wide as it was drawn; where that is not known it gets a share of what the rest leaves over (a
	// justified line stretches its blanks)
	const known = parts.map((part, i) => isBlank(part) ? drawn[i + 1]?.blankBefore : drawn[i].width);
	const unknown = known.filter(value => value === undefined).length;
	const share = (width - known.reduce<number>((sum, value) => sum + (value ?? 0), 0) * em) / unknown;
	let lengths = known.map((value, i) => value !== undefined ? value * em : share >= NARROWEST_BLANK * size && share <= WIDEST_BLANK * size ? share : drawn[i].width * em);
	const total = lengths.reduce((sum, value) => sum + value, 0);
	if (!(total > 0)) {
		return [item];
	}
	lengths = lengths.map(value => value * width / total);
	const ux = transform[0] / size;
	const uy = transform[1] / size;
	let along = 0;
	return parts.map((part, i) => {
		const moved = [...transform];
		moved[4] += ux * along;
		moved[5] += uy * along;
		along += lengths[i];
		return { ...item, str: part, width: lengths[i], transform: moved, hasEOL: !!item.hasEOL && i === parts.length - 1 };
	});
}

/** The box of one piece of text on a page. */
export interface IPdfTextBox {
	readonly left: number;
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
}

/** The pieces of one line of one column, in reading order, with the box around them. */
export interface IPdfTextLine extends IPdfTextBox {
	/** The indexes of the pieces, `from` to `to`, both included. */
	readonly from: number;
	readonly to: number;
}

/** Puts pieces that stand side by side together into lines; two columns stay two lines. */
export function groupPdfTextLines(boxes: readonly IPdfTextBox[]): IPdfTextLine[] {
	const lines: { left: number; top: number; right: number; bottom: number; from: number; to: number }[] = [];
	for (let i = 0; i < boxes.length; i++) {
		const box = boxes[i];
		const line = lines.at(-1);
		const height = box.bottom - box.top;
		if (line) {
			const overlap = Math.min(line.bottom, box.bottom) - Math.max(line.top, box.top);
			const gap = box.left - boxes[i - 1].right;
			if (overlap > Math.min(height, line.bottom - line.top) * 0.5 && gap > -height * 0.5 && gap < height * 1.5) {
				line.left = Math.min(line.left, box.left);
				line.right = Math.max(line.right, box.right);
				line.top = Math.min(line.top, box.top);
				line.bottom = Math.max(line.bottom, box.bottom);
				line.to = i;
				continue;
			}
		}
		lines.push({ left: box.left, top: box.top, right: box.right, bottom: box.bottom, from: i, to: i });
	}
	return lines;
}

/**
 * The line a point belongs to. On a line: that line. Between two lines of a column: the closer one. Beside the text:
 * the line at the same height, and the text of the other column only when there is none of its own.
 */
export function pdfLineAt(lines: readonly IPdfTextLine[], x: number, y: number): IPdfTextLine | undefined {
	const dx = (line: IPdfTextBox) => x < line.left ? line.left - x : x > line.right ? x - line.right : 0;
	const dy = (line: IPdfTextBox) => y < line.top ? line.top - y : y > line.bottom ? y - line.bottom : 0;
	let above: IPdfTextLine | undefined; // the closest line over the point that reaches over it
	let below: IPdfTextLine | undefined;
	let beside: IPdfTextLine | undefined; // the closest line at the height of the point
	for (const line of lines) {
		if (dx(line) === 0 && dy(line) === 0) {
			return line;
		}
		if (dx(line) === 0) {
			if (line.bottom <= y && (!above || line.bottom > above.bottom)) {
				above = line;
			} else if (line.top >= y && (!below || line.top < below.top)) {
				below = line;
			}
		} else if (dy(line) === 0 && (!beside || dx(line) < dx(beside))) {
			beside = line;
		}
	}
	const column = above && below ? (dy(above) <= dy(below) ? above : below) : above ?? below;
	if (column && beside) {
		// a short line of the same column (the end of a paragraph) goes before the lines over and under it
		const sameColumn = beside.left < column.right && beside.right > column.left;
		const roomForALine = !above || !below || below.top - above.bottom > (column.bottom - column.top) * 0.9;
		return sameColumn && roomForALine ? beside : column;
	}
	if (column || beside) {
		return column ?? beside;
	}
	let best: IPdfTextLine | undefined;
	for (const line of lines) {
		if (!best || dy(line) < dy(best) || (dy(line) === dy(best) && dx(line) < dx(best))) {
			best = line;
		}
	}
	return best;
}

/** A passage that was selected over several lines, as one flowing text. */
export function pdfFlowingText(text: string): string {
	return text
		.replace(/[ \t]*\r?\n\s*/g, '\n')
		.replace(/(.)\n(?=(.))/gsu, (_all, before: string, after: string) => isWide(before) && isWide(after) ? before : `${before} `)
		.trim();
}

/** True for the signs that are written without blanks between them (Chinese, Japanese). */
function isWide(char: string): boolean {
	const code = char.codePointAt(0) ?? 0;
	return (code >= 0x3000 && code <= 0x30ff) || (code >= 0x3400 && code <= 0x9fff) || (code >= 0xff00 && code <= 0xffef);
}
