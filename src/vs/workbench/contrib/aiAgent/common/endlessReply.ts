/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * AI-37: a reply that goes round and round. (Seen in a real run: one reply of more than 25 minutes, and nothing would have
 * ended it before the model had no room left.)
 *
 * How long a reply is says nothing: a plan, a long file or a long table is worth its time. What tells is that for a long
 * stretch nothing new comes: every few words in a row were there several times before. In a table with similar rows, a file
 * with similar parts or a list of similar tests each row has a name, a number or a word of its own, and that is new. In
 * what is written the rows can also differ only in how a few values come together ("open, Monday, red"), so there many words
 * in a row are compared; thoughts have no rows, and go round with a few sentences in any order.
 * A second kind of loop only counts on ("line 101 is fine, line 102 is fine"): there the numbers are looked at as well, and
 * the stretch is longer, for such a list may be meant.
 */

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
/** In a list that counts on, and in what is written into a file: rows that are all alike may be meant there. */
const LONG_STRETCH: IStretch = { words: 4000, chars: 64_000 };
/** So many blanks and empty lines in a row, with nothing in between. */
const MOST_BLANKS = 16_000;
/** One number in so many may be another one than a list that counts on would have. */
const NUMBERS_OFF = 200;
/** At most so many numbers come before the same place in the next round. */
const MOST_NUMBERS = 200;

// (a word of a language without spaces is one sign; a word without an end is looked at in pieces)
const WORDS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|\p{N}{1,16}|[\p{L}\p{M}_]{1,32}|[^\s\p{L}\p{M}\p{N}_]/gu;
/** The end of a piece that may go on in the next one. */
const OPEN_END = /(?:\p{N}|[\p{L}\p{M}_]){1,32}$/u;
const NUMBER = /^\p{N}/u;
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
	/** For each word its characters; less than 0: it was new. */
	private last: number[] = [];
	private start = 0;
	private fresh = 0;
	private chars = 0;

	constructor(private readonly least: IStretch, private readonly compared: ICompared) { }

	/** Whether nothing was new for the whole stretch, this word included. */
	add(word: number, chars: number): boolean {
		this.row.push(word);
		if (this.row.length > this.compared.inARow) {
			this.row.shift();
		}
		const key = this.row.reduce((h, w) => Math.imul(h, 31) + w | 0, 17);
		const before = this.seen.get(key) ?? 0;
		this.seen.set(key, before + 1);
		const isNew = before < TIMES_BEFORE;
		this.last.push(isNew ? -chars : chars);
		this.fresh += Number(isNew);
		this.chars += chars;
		for (; ;) {
			const oldest = this.last[this.start];
			if (this.last.length - this.start <= this.least.words || this.chars - Math.abs(oldest) < this.least.chars) {
				break;
			}
			this.fresh -= Number(oldest < 0);
			this.chars -= Math.abs(oldest);
			this.start++;
		}
		if (this.start > 50_000) {
			this.last = this.last.slice(this.start);
			this.start = 0;
		}
		const words = this.last.length - this.start;
		return words >= this.least.words && this.chars >= this.least.chars && this.fresh * this.compared.mostly <= words;
	}
}

/** One part of a reply, as it comes. */
class Part {
	private open = '';
	private readonly same: Stretch;
	private readonly counting: Stretch;
	private numbers: number[] = [];
	private words = 0;
	private blanks = 0;

	constructor(part: ReplyPart) {
		const compared = part === 'thinking' ? THOUGHT : WRITTEN;
		this.same = new Stretch(part === 'arguments' ? LONG_STRETCH : STRETCH, compared);
		this.counting = new Stretch(LONG_STRETCH, compared);
	}

	push(text: string): boolean {
		this.blanks = BLANK.test(text) ? this.blanks + text.length : BLANK_END.exec(text)![0].length;
		if (this.blanks >= MOST_BLANKS) {
			return true;
		}
		const all = this.open + text;
		const open = OPEN_END.exec(all)?.[0] ?? '';
		this.open = open;
		let round = false;
		for (const [word] of all.slice(0, all.length - open.length).matchAll(WORDS)) {
			const isNumber = NUMBER.test(word);
			if (isNumber) {
				this.numbers.push(Number(word));
			}
			round = this.same.add(hashOf(word), word.length) || round;
			// (to look at the numbers takes a moment: now and then is enough)
			round = this.counting.add(isNumber ? 0 : hashOf(word), word.length) && ++this.words % 500 === 0 && this.countsOn() || round;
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

/** Watches one reply of the model while it is written. */
export class EndlessReply {
	private readonly parts = new Map<ReplyPart, Part>();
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
		if (this.found === undefined && p.push(text)) {
			this.found = { part, chars: this.chars, says: sampleOf(this.last) };
		}
		return this.found !== undefined;
	}
}
