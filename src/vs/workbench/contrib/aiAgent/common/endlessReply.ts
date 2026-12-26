/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * AI-37: a reply that goes round and round. (Seen in a real run: one reply of more than 25 minutes, and nothing would have
 * ended it before the model had no room left.)
 *
 * How long a reply is says nothing: a plan, a long file or a long table is worth its time. What tells is that for a long
 * stretch nothing new comes: every few words in a row were there several times before. In a table with similar rows, a file
 * with similar parts or a list of similar tests each row has a name, a number or a word of its own, and that is new. The rows
 * can also differ only in how a few values come together ("open, Monday, red"), so many words in a row are compared. A
 * block of code may hold rows that are all alike (a board, a picture of signs): there the stretch is longer, as it is in what
 * is written into a file. Thoughts also go round with a few sentences in any order. For that few words in a row are compared,
 * over the longer stretch: a table is often drafted there first.
 * A second kind of loop only counts on ("line 101 is fine, line 102 is fine"): there the numbers are looked at as well, and
 * the stretch is longer, for such a list may be meant.
 */

import { blockAfter } from './codeBlock.js';

/** What of a reply is written. */
export type ReplyPart = 'text' | 'thinking' | 'arguments';

/** A reply that goes round. */
export interface IRepeats {
	/** Where it goes round. */
	readonly part: ReplyPart;
	/** The characters of the whole reply until then. */
	readonly chars: number;
	/** The last words it repeats, only whole ones (empty: it is one word without an end). */
	readonly says: string;
	/** It goes round in its text: what it said until then, with what it repeats only once. */
	readonly before?: string;
}

/** So many words (and signs) in a row are compared, and one slip in so many is allowed: a loop is not always the same to the letter. */
interface ICompared {
	readonly inARow: number;
	readonly mostly: number;
}
const THOUGHT: ICompared = { inARow: 8, mostly: 200 };
const WRITTEN: ICompared = { inARow: 64, mostly: 25 };
/** They count as old when they were there so many times before. */
const TIMES_BEFORE = 4;
/** The stretch in which nothing is new: at least so many words and signs, and so many characters (a drawing or a grid of numbers has many signs and says little). */
interface IStretch {
	readonly words: number;
	readonly chars: number;
}
const STRETCH: IStretch = { words: 4000, chars: 16_000 };
/** In a list that counts on, in a block of code and in what is written into a file: rows that are all alike may be meant there. */
const LONG_STRETCH: IStretch = { words: 4000, chars: 64_000 };
/** So many blanks and empty lines in a row, with nothing in between. */
const MOST_BLANKS = 16_000;
/** At most so many rounds in a row that all have a slip. */
const ROUNDS_HIDDEN = 8;
/** So many characters are looked for to find the round before. */
const WORDS_COMPARED = 60;
/** So many of the places where they stand are looked at, and so many characters around each. */
const PLACES = 100;
const SAME_ENOUGH = 8000;
/** One number in so many may be another one than a list that counts on would have. */
const NUMBERS_OFF = 200;
/** At most so many numbers come before the same place in the next round. */
const MOST_NUMBERS = 200;

// (a word of a language without spaces is one sign; a word without an end is looked at in pieces, cut from its beginning)
const WORDS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|\p{N}{1,16}|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{M}_]){1,32}|[^\s\p{L}\p{M}\p{N}_]/gu;
const NUMBER = /^\p{N}/u;
const LETTER = /^(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{M}_]/u;
/** A word (or a piece of a long one) that may go on in the next piece of the reply. */
const goesOn = (word: string) => [...word].length < (NUMBER.test(word) ? 16 : LETTER.test(word) ? 32 : 0);
/** A whole piece of a word without an end counts for as many words as it is long. */
const wordsIn = (word: string) => goesOn(word) ? 1 : Math.max(1, word.length / 4);
const BLANK = /^\s*$/;
const BLANK_END = /\s*$/;
/** What it repeats is shown from the end of the reply. */
const SAMPLE_FROM = 600;
const SAMPLE = 120;
/** A sentence or a line ends: a sample that begins after it does not begin in the middle of a name or a value. */
const ENDS = /[.!?](?=\s)|[\n\u3002\uff01\uff1f]/;
/** A word that is cut at the beginning or the end of a sample: half of a key would not be known as one, and be shown. */
const CUT_WORDS = /^[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+$/gu;

const hashOf = (word: string) => {
	let h = 5381;
	for (let i = 0; i < word.length; i++) {
		h = Math.imul(h, 33) ^ word.charCodeAt(i);
	}
	return h;
};

/** A short sample. What is hidden when it is written down is only known when it is there from its beginning: the sample begins with a sentence or a line where it can, and says at its end that it goes on. */
function sampleOf(last: string): string {
	const whole = last.replace(CUT_WORDS, '');
	const at = ENDS.exec(whole.slice(0, -1));
	const from = at ? whole.slice(at.index + at[0].length).trim() : '';
	const text = from || whole.slice(-SAMPLE).replace(CUT_WORDS, '');
	return (text.length > SAMPLE ? `${text.slice(0, SAMPLE).replace(/\s*\S*$/, '')}...` : text).replace(/\s+/g, ' ').trim();
}

/** The last words, and how many of them were new. */
class Stretch {
	private readonly seen = new Map<number, number>();
	private readonly row: number[] = [];
	private last: { readonly words: number; readonly chars: number; readonly isNew: boolean }[] = [];
	private start = 0;
	private fresh = 0;
	private words = 0;
	private chars = 0;

	constructor(private readonly least: IStretch, private readonly compared: ICompared) { }

	/** Whether nothing was new for the whole stretch, this word included; `words`: for how many it counts. */
	add(word: number, chars: number, words: number): boolean {
		this.row.push(word);
		if (this.row.length > this.compared.inARow) {
			this.row.shift();
		}
		const key = this.row.reduce((h, w) => Math.imul(h, 31) + w | 0, 17);
		const before = this.seen.get(key) ?? 0;
		this.seen.set(key, before + 1);
		const isNew = before < TIMES_BEFORE;
		this.last.push({ words, chars, isNew });
		this.fresh += isNew ? words : 0;
		this.words += words;
		this.chars += chars;
		for (; ;) {
			const oldest = this.last[this.start];
			if (this.words - oldest.words < this.least.words || this.chars - oldest.chars < this.least.chars) {
				break;
			}
			this.fresh -= oldest.isNew ? oldest.words : 0;
			this.words -= oldest.words;
			this.chars -= oldest.chars;
			this.start++;
		}
		if (this.start > 50_000) {
			this.last = this.last.slice(this.start);
			this.start = 0;
		}
		return this.words >= this.least.words && this.chars >= this.least.chars && this.fresh * this.compared.mostly <= this.words;
	}
}

/** One part of a reply, as it comes. */
class Part {
	/** The last word, while it may go on. */
	private open = '';
	/** The line that is written now (its beginning), and the mark of the block of code it stands in. */
	private line = '';
	private block = '';
	/** Not of what stands in a block of code. */
	private readonly soon: Stretch | undefined;
	private readonly late: Stretch;
	private readonly counting: Stretch;
	private numbers: number[] = [];
	private words = 0;
	private blanks = 0;

	constructor(part: ReplyPart) {
		const compared = part === 'thinking' ? THOUGHT : WRITTEN;
		this.soon = part === 'arguments' ? undefined : new Stretch(STRETCH, WRITTEN);
		this.late = new Stretch(LONG_STRETCH, compared);
		this.counting = new Stretch(LONG_STRETCH, compared);
	}

	push(text: string): boolean {
		this.blanks = BLANK.test(text) ? this.blanks + text.length : BLANK_END.exec(text)![0].length;
		if (this.blanks >= MOST_BLANKS) {
			return true;
		}
		// (each line with its end: a mark of a block of code stands in a line of its own)
		return text.split(/(?<=\n)/).map(line => this.add(line)).includes(true);
	}

	private add(text: string): boolean {
		this.line = (this.line + text).slice(0, 200);
		const all = this.open + text;
		this.open = '';
		let round = false;
		for (const { 0: word, index } of all.matchAll(WORDS)) {
			if (index + word.length === all.length && goesOn(word)) {
				this.open = word;
				break;
			}
			const isNumber = NUMBER.test(word);
			if (isNumber) {
				this.numbers.push(Number(word));
			}
			const says = hashOf(word);
			const words = wordsIn(word);
			round = !this.block && !!this.soon?.add(says, word.length, words) || round;
			round = this.late.add(says, word.length, words) || round;
			// (to look at the numbers takes a moment: now and then is enough)
			round = this.counting.add(isNumber ? 0 : says, word.length, words) && ++this.words % 500 === 0 && this.countsOn() || round;
		}
		if (text.endsWith('\n')) {
			this.block = blockAfter(this.line.trimEnd(), this.block);
			this.line = '';
		}
		return round;
	}

	/** Each number of the last rounds goes on from the one at the same place in the round before by the same step. */
	private countsOn(): boolean {
		const n = this.numbers = this.numbers.slice(-10 * MOST_NUMBERS);
		for (let k = 1; k <= Math.min(MOST_NUMBERS, Math.floor(n.length / 8)); k++) {
			let off = 0;
			for (let i = 2 * k; i < n.length && off * NUMBERS_OFF <= n.length; i++) {
				off += Number(n[i] - n[i - k] !== n[i - k] - n[i - 2 * k]);
			}
			if (off * NUMBERS_OFF <= n.length) {
				return true;
			}
		}
		return false;
	}
}

/**
 * What a text said before it went round, with its round only once. A list that only counts on has no round: it stays as it
 * is, and so does a text that only blanks followed: it was whole.
 */
function saidOnce(text: string): string {
	const all = text.trimEnd();
	if (text.length - all.length >= MOST_BLANKS) {
		return all;
	}
	// (its last words may have a slip: a few places near its end are tried, and the one with the shortest round tells)
	let found: { readonly round: number; readonly from: number } | undefined;
	for (let end = all.length, tries = 0; end > all.length / 2 && tries < 8; end -= 500, tries++) {
		const last = all.slice(Math.max(0, end - WORDS_COMPARED), end);
		const round = roundAt(all, end - last.length, last, -1);
		let from = end - last.length;
		// (from its end: the same words may also stand far above it, in what is right. A slip may hide a few rounds)
		for (let before = all.lastIndexOf(last, from - 1); from > 0 && before >= 0 && from - before <= ROUNDS_HIDDEN * round; before = all.lastIndexOf(last, from - 1)) {
			from = before;
		}
		// (less than that: only a part of the round)
		if (end - from >= STRETCH.chars / 2 && (!found || round < found.round || round === found.round && from < found.from)) {
			found = { round, from };
		}
	}
	if (!found) {
		return all;
	}
	let from = found.from;
	const first = roundAt(all, from, all.slice(from, from + WORDS_COMPARED), 1);
	// (a slip in the first one)
	const round = first > 2 * found.round ? found.round : first;
	while (from > 0 && all[from - 1] === all[from - 1 + round]) {
		from--;
	}
	return all.slice(0, from + round).trimEnd();
}

/**
 * How long the round is at this place, where these words are: they may stand in it more than once, so it is the nearest
 * place around which about as much is the same as anywhere. 0: they are nowhere else on that side.
 */
function roundAt(all: string, at: number, words: string, side: 1 | -1): number {
	const next = (from: number) => side > 0 ? all.indexOf(words, from + 1) : from > 0 ? all.lastIndexOf(words, from - 1) : -1;
	const places: { readonly round: number; readonly same: number }[] = [];
	for (let other = next(at); other >= 0 && places.length < PLACES && (places.at(-1)?.same ?? 0) < SAME_ENOUGH; other = next(other)) {
		let same = 0;
		while (same < SAME_ENOUGH && all[at + side * same] !== undefined && all[at + side * same] === all[other + side * same]) {
			same++;
		}
		places.push({ round: Math.abs(other - at), same });
	}
	const most = Math.max(...places.map(p => p.same));
	return places.find(p => p.same * 3 >= most)?.round ?? 0;
}

/** Watches one reply of the model while it is written. */
export class EndlessReply {
	private readonly parts = new Map<ReplyPart, Part>();
	private text = '';
	private last = '';
	private found: IRepeats | undefined;
	/** The characters that came so far. */
	chars = 0;

	/** Set when the reply goes round; undefined: it says something new. */
	get repeats(): IRepeats | undefined {
		return this.found;
	}

	/** The next piece. Whether the reply goes round. */
	push(part: ReplyPart, text: string): boolean {
		this.chars += text.length;
		let p = this.parts.get(part);
		if (!p) {
			this.parts.set(part, p = new Part(part));
		}
		this.last = (this.last + text).slice(-SAMPLE_FROM);
		this.text += part === 'text' ? text : '';
		if (this.found === undefined && p.push(text)) {
			this.found = { part, chars: this.chars, says: sampleOf(this.last), ...(part === 'text' ? { before: saidOnce(this.text) } : {}) };
		}
		return this.found !== undefined;
	}
}
