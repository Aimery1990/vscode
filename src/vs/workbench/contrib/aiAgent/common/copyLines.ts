/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Range } from '../../../../editor/common/core/range.js';
import { DefaultEndOfLine, EndOfLinePreference, ITextBuffer, ValidAnnotatedEditOperation } from '../../../../editor/common/model.js';
import { PieceTreeTextBufferBuilder } from '../../../../editor/common/model/pieceTreeTextBuffer/pieceTreeTextBufferBuilder.js';

/*
 * CI-297: whole lines copied or moved, with the text buffer of the editor (what a text model keeps its text in). Everything
 * that is not touched stays as it is, also mixed line breaks; the lines that are put in get the line breaks of their new
 * file. Pure: browser/codingToolsService.ts reads and writes the files.
 */

/** Where the lines go: after a line (0: at the start), or in place of these lines. */
export type LinePlace = { readonly after: number; readonly from?: undefined } | { readonly from: number; readonly to: number };

export interface ICopyLines {
	readonly source: string;
	readonly from: number;
	readonly to: number;
	/** The text the lines go to; undefined: a file that is made. `same`: it is the source. */
	readonly target: string | undefined;
	readonly same: boolean;
	readonly place: LinePlace;
	readonly move: boolean;
	/** What is put in for the lines of a copy (secrets are not copied). A move is refused when it is not the same. */
	readonly mask: (text: string) => string;
}

export interface ICopiedLines {
	readonly target: string;
	/** The source without the lines; undefined: it stays as it is, or it is the target. */
	readonly source?: string;
	readonly masked: boolean;
	/** The first of the lines in the target now. */
	readonly at: number;
}

/** A text by its lines, with the numbers anyagent_read_file shows. */
class Lines {
	private readonly buffer: ITextBuffer;
	readonly total: number;
	private readonly endsWithBreak: boolean;

	constructor(text: string, eol: string) {
		const builder = new PieceTreeTextBufferBuilder();
		builder.acceptChunk(text);
		// (not normalized: no line break of the file is changed)
		this.buffer = builder.finish(false).create(eol === '\r\n' ? DefaultEndOfLine.CRLF : DefaultEndOfLine.LF).textBuffer;
		const count = this.buffer.getLineCount();
		this.endsWithBreak = count > 1 && this.buffer.getLineLength(count) === 0;
		this.total = this.endsWithBreak ? count - 1 : count;
	}

	get eol(): string {
		return this.buffer.getEOL();
	}

	/** The column after the last character of a line. (The buffer takes all line breaks for equally long when it counts.) */
	private endOf(line: number): number {
		return this.buffer.getLineContent(line).length + 1;
	}

	/** Without the last line break. */
	text(from: number, to: number): string {
		return this.buffer.getValueInRange(new Range(from, 1, to, this.endOf(to)), EndOfLinePreference.LF);
	}

	private edit(range: Range, text: string): ValidAnnotatedEditOperation {
		return new ValidAnnotatedEditOperation(null, range, text, false, false, false);
	}

	put(text: string, place: LinePlace): ValidAnnotatedEditOperation {
		const end = this.endOf(this.total);
		// (at the end of a file without a line break there: an empty last line would only be seen as that line break)
		const last = !this.endsWithBreak && (place.from !== undefined ? place.to : place.after) === this.total && /(?:^|\n)$/.test(text) ? '\n' : '';
		if (place.from !== undefined) {
			return this.edit(new Range(place.from, 1, place.to, this.endOf(place.to)), text + last);
		}
		if (this.buffer.getLength() === 0) {
			return this.edit(new Range(1, 1, 1, 1), `${text}\n`);
		}
		return place.after < this.total || this.endsWithBreak ? this.edit(new Range(place.after + 1, 1, place.after + 1, 1), `${text}\n`) : this.edit(new Range(this.total, end, this.total, end), `\n${text}${last}`);
	}

	/** Takes the lines out with their line break (the last line without one: with the one before it). */
	take(from: number, to: number): ValidAnnotatedEditOperation {
		const range = to < this.total || this.endsWithBreak ? new Range(from, 1, to + 1, 1)
			: from > 1 ? new Range(from - 1, this.endOf(from - 1), to, this.endOf(to)) : new Range(1, 1, to, this.endOf(to));
		return this.edit(range, '');
	}

	/** The whole text after these edits. */
	after(edits: ValidAnnotatedEditOperation[]): string {
		this.buffer.applyEdits(edits, false, false);
		const snapshot = this.buffer.createSnapshot(true);
		let out = '';
		for (let part = snapshot.read(); part !== null; part = snapshot.read()) {
			out += part;
		}
		return out;
	}

	dispose(): void {
		this.buffer.dispose();
	}
}

/** What the files are after the copy; `error`: why nothing may be changed. */
export function copyLines(o: ICopyLines): ICopiedLines | { readonly error: string } {
	const { from, to, place, move } = o;
	// (a \r alone is a line break for the editor and none for the tools: the numbers would not be the same)
	if ([o.source, o.target ?? ''].some(t => /\r(?!\n)/.test(t))) {
		return { error: 'one of the files has unusual line breaks (\\r alone), so its lines cannot be counted for sure.' };
	}
	const source = new Lines(o.source, '\n');
	const target = o.same ? source : new Lines(o.target ?? '', source.eol);
	try {
		const wrong = [[from, to, source, 'from_line to to_line'] as const, ...(place.from !== undefined ? [[place.from, place.to, target, 'replace_from to replace_to'] as const] : [])].find(([a, b, lines]) => a < 1 || b < a || b > lines.total);
		if (wrong) {
			return { error: `${wrong[3]} is ${wrong[0]} to ${wrong[1]}, and the file has the lines 1 to ${wrong[2].total}.` };
		}
		if (place.from === undefined && (place.after < 0 || place.after > target.total)) {
			return { error: `after_line is ${place.after}, and the file has ${target.total} lines (0: at the start).` };
		}
		if (move && o.same) {
			if (place.from !== undefined ? place.from <= to && place.to >= from : place.after >= from && place.after < to) {
				return { error: 'the new place is inside the lines that are moved.' };
			}
			if (place.from === undefined && (place.after === from - 1 || place.after === to)) {
				return { error: 'the lines are at that place already.' };
			}
		}
		const lines = source.text(from, to);
		// (inside one file nothing is copied anywhere when it is moved)
		const text = move && o.same ? lines : o.mask(lines);
		if (move && text !== lines) {
			return { error: 'these lines hold a value that looks like a secret (a key, a token, a password). An AI never copies secrets, so it cannot move them to another file.' };
		}
		const put = target.put(text, place);
		const first = place.from ?? place.after + 1;
		const at = move && o.same && first > to ? first - (to - from + 1) : first;
		const without = move && !o.same ? source.after([source.take(from, to)]) : undefined;
		const now = target.after(move && o.same ? [source.take(from, to), put] : [put]);
		if (now === o.target) {
			return { error: 'the lines there are like that already: nothing would change.' };
		}
		return { target: now, ...(without !== undefined ? { source: without } : {}), masked: text !== lines, at };
	} finally {
		source.dispose();
		target.dispose();
	}
}
