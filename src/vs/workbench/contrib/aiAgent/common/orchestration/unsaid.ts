/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { LIST_POINTS_TOOL, LookList, piecesOf } from './oneAiText.js';
import { listed, oneLine } from './textParts.js';

/*
 * AI-92: what is in no point of the list nobody tries. (Seen in a real run: the request had five lines under "what was right
 * must not break". None of them was in the list, one of them was broken, and the run said nothing of it.) The program finds
 * the sentences of the request whose words are nowhere in the list. Most of them only tell something, which no program can
 * know: the one who writes the list says it of each. What he neither writes down nor says it of goes in with the words of the
 * user. (Asked only whether something is missing, he said "complete" with eight of them missing. Somebody else, who had to
 * judge each sentence, thought about it for minutes.)
 */

/** The sign or the number at the beginning of a line of a list. */
const LINE_MARK = /^(?:[-*\u2022]\s+|[(\uff08]?\d{1,3}[.)\u3001\uff09\uff0e]\s*(?=\D))/;
const TITLE_MARK = /^#+\s+/;
const BOLD = /^\*\*[^*]+\*\*$/;
const SENTENCE_END = /(?<=[\u3002\uff01\uff1f\uff1b])|(?<=[.!?;])\s+/;
const SHORT_NUMBER = /(?<![\w.])\d{1,2}(?!\.?\w)/g;
/** A sentence is in the list when a point with its cases has so much of what it says. */
const SAID = 0.7;
const COLON = /[:\uff1a]$/;
/** A line that ends with a colon and has no more words only names what follows. One with more says something itself as well. */
const NAME = 7;
/** An item with no more words says little without the line above the items ("Do not rename:", "Export menu"). */
const FEW = 2;
/** What stands between two code fences. */
const FENCED = /^[ \t]*(```|~~~)[\w+#.-]*[ \t]*\n([^]*?)^[ \t]*\1[ \t]*$/gm;
const BLOCK = '\u0000';
/** So many sentences are asked about, each in so many characters. */
const MOST = { sentences: 80, chars: 400 };

/** What stands before and behind the sentences. */
const ACCOUNT = ['The words of these sentences of the request are nowhere in your list:', `Call ${LIST_POINTS_TOOL} once more, only with what is new, and account for each of them:
- A sentence that says how the finished work has to be (what is there, what happens, a limit, what must not break or stays as it is, what may not be changed) becomes a point with its cases. A case like "everything is checked again" or "the report tells of it" does not stand for it.
- The numbers of all others go into "only_told": what is wrong today, where something is, how to work, to try and to check it, and what one of your cases says already.`] as const;
const ADD = ['You did not account for these sentences, and no case of your list says them:', `Add each of them now with ${LIST_POINTS_TOOL}, with its cases. The number of one that says nothing of the finished work (what is wrong today, where something is, how to work, to try and to check it), or that one of your cases says already, goes into "only_told".`] as const;
/** The case of a sentence he says nothing of. (It may only tell what is wrong today, and that is not what has to come out.) */
const ASKED_FOR = (s: ISentence) => `What the request asks for with these words is so: "${withHead(s)}"`;

/** The words of a text that tell something, or all of them when it only has short ones ("No JS"). */
const everyWord = (t: string) => t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const wordsOf = (t: string) => {
	const words = new Set([...piecesOf(t), ...t.match(SHORT_NUMBER) ?? []]);
	return words.size ? words : new Set(everyWord(t));
};

interface ISentence {
	readonly text: string;
	/** The line above it that names what it is about ("What worked before must not break:"). */
	readonly head: string;
	/** It says little without that line, or stands under another one as well. */
	readonly needsHead?: boolean;
}
const withHead = ({ head, text }: ISentence) => head ? `${head} ${text}` : text;
const saidAs = (s: ISentence) => s.needsHead ? withHead(s) : s.text;

/** The sentences of a text, each once under each line that it stands under. */
function sentencesOf(text: string): ISentence[] {
	const all: ISentence[] = [];
	let head = '';
	/** The line before was such a line. */
	let isHead = false;
	/** ... and it is nowhere yet: when nothing follows below it, it is a sentence itself. */
	let bare = '';
	const under = (line: string) => {
		all.push(...bare && bare !== line ? [{ head: '', text: bare }] : []);
		bare = '';
	};
	/** Lines without a mark, one under the other below it, belong to it as well. */
	let isUnder = false;
	/** It is itself an item: the next one like it no longer belongs to it, but to the line above both. */
	let item: { readonly isNumber: boolean; readonly indent: number; readonly above: string } | undefined;
	// (a long block is read line by line)
	const lines = text.replace(/\r\n?/g, '\n').replace(FENCED, (_all, _mark, inner: string) => {
		const block = inner.replace(/\s+/g, ' ').trim();
		return block.length > MOST.chars ? inner : `${BLOCK}${block}`;
	}).split('\n');
	for (const raw of lines) {
		const line = raw.trim();
		if (!everyWord(line).length) {
			isUnder = line ? isUnder : isHead;
			continue;
		}
		if (line.startsWith(BLOCK)) {
			under(isUnder ? head : '');
			all.push({ head: isUnder ? head : '', text: line.slice(1), needsHead: isUnder });
			isHead = isUnder = false;
			continue;
		}
		const isTitle = TITLE_MARK.test(line) || BOLD.test(line);
		const plain = line.replace(TITLE_MARK, '').replace(/^\*\*|\*\*$/g, '');
		const own = plain.replace(LINE_MARK, '').replace(/^\*\*/, '');
		const isItem = !isTitle && LINE_MARK.test(line);
		const isNumber = /\d/.test(plain.slice(0, plain.length - own.length));
		const indent = raw.search(/\S/);
		if (isItem && item && item.isNumber === isNumber && indent <= item.indent) {
			head = item.above;
			item = undefined;
		}
		const above = isTitle || !isItem && !isUnder ? '' : head;
		if (COLON.test(own)) {
			const saysMore = piecesOf(own).size > NAME;
			item = isItem ? { isNumber, indent, above: item?.above ?? head } : undefined;
			const over = item ? item.above : isHead ? head : '';
			under(saysMore ? above : over);
			all.push(...saysMore ? [{ head: above, text: own }] : []);
			head = over ? `${over} ${own}` : own;
			bare = saysMore ? '' : head;
			isHead = isUnder = true;
			continue;
		}
		under(above);
		if (above && wordsOf(own).size <= FEW) {
			all.push({ head, text: own, needsHead: true });
		} else {
			all.push(...own.split(SENTENCE_END).map(s => ({ head: above, text: s.trim() })));
		}
		item = above ? item : undefined;
		head = isTitle ? own : above;
		isHead = isTitle;
		isUnder = isTitle || isUnder && !isItem;
	}
	under('');
	const places = new Map<string, Set<string>>();
	all.forEach(s => places.set(s.text, (places.get(s.text) ?? new Set()).add(s.head)));
	const seen = new Set<string>();
	return all.filter(s => !seen.has(withHead(s)) && seen.add(withHead(s))).map(s => s.head && places.get(s.text)!.size > 1 ? { ...s, needsHead: true } : s);
}

/** The sentences of the request whose words are in no point of the list and in none of its cases. */
function openIn(request: string, list: LookList): ISentence[] {
	const points = list.asked.map(p => [p.point, ...p.cases.map(c => c.text)].join('\n')).map(t => new Set([...wordsOf(t), ...everyWord(t)]));
	const sentences = sentencesOf(request).map(s => ({ s, all: [...wordsOf(saidAs(s))], own: [...wordsOf(s.text)] })).filter(s => s.own.length);
	const count = new Map<string, number>();
	sentences.forEach(({ all, own }) => new Set([...all, ...own]).forEach(w => count.set(w, (count.get(w) ?? 0) + 1)));
	// ("The print button stays visible" is not said by "The print button opens the preview": what other sentences say as well tells little)
	const weight = (words: readonly string[]) => words.reduce((sum, w) => sum + 1 / count.get(w)!, 0);
	const says = (point: ReadonlySet<string>, words: readonly string[]) => weight(words.filter(w => point.has(w))) >= SAID * weight(words);
	return sentences.filter(({ all, own }) => !points.some(p => says(p, all) && says(p, own))).map(({ s }) => s);
}

export const unsaidIn = (request: string, list: LookList) => openIn(request, list).map(saidAs);

/** What he is asked under his list: about each sentence that is not in it, again when he accounts for none, and about those he passes over as long as they get fewer. */
export class Unsaid {
	private asked: readonly ISentence[] = [];
	private tooMany: readonly ISentence[] = [];
	private nobody: readonly string[] = [];
	/** What he said of a sentence. */
	private readonly told = new Set<string>();
	private state: 'first' | 'once' | 'again' | 'rest' | 'done' = 'first';

	constructor(private readonly request: string, private readonly list: LookList) { }

	/** The sentences that are not in the list and that nobody went through: no answer came, or none about them. */
	get left(): readonly string[] {
		return this.state === 'first' && this.list.isWritten ? unsaidIn(this.request, this.list) : this.nobody;
	}

	/** What he calls the tool with says of the sentences he was asked about. */
	read({ only_told }: Readonly<Record<string, unknown>>): void {
		listed(only_told).map(n => this.asked[Number(n) - 1]).filter(s => s).forEach(s => this.told.add(withHead(s)));
	}

	/** After each turn with the list, and when he says that he is done. Undefined: there is nothing (more) to ask. */
	ask(): string | undefined {
		if (this.state === 'done') {
			return undefined;
		}
		const all = openIn(this.request, this.list);
		const open = all.map(withHead);
		if (this.state === 'first') {
			this.tooMany = all.slice(MOST.sentences);
			return this.question('once', all.slice(0, MOST.sentences), ACCOUNT);
		}
		const rest = this.asked.filter(s => !this.told.has(withHead(s)) && open.includes(withHead(s)));
		if (this.state === 'rest' ? rest.length < this.asked.length : this.told.size) {
			return this.question('rest', rest, ADD);
		}
		if (this.state === 'once') {
			return this.question('again', rest, ACCOUNT);
		}
		if (this.state === 'rest' && rest.length) {
			// (he was asked about these alone, and says nothing of them)
			this.list.add({ points: rest.map(s => ({ from: 'request', point: saidAs(s), cases: [ASKED_FOR(s)] })) }, []);
		}
		return this.end([...this.state === 'again' ? rest : [], ...this.tooMany.filter(s => open.includes(withHead(s)))]);
	}

	private question(state: 'once' | 'again' | 'rest', sentences: readonly ISentence[], [before, after]: readonly [string, string]): string | undefined {
		if (!sentences.length) {
			const open = openIn(this.request, this.list).map(withHead);
			return this.end(this.tooMany.filter(s => open.includes(withHead(s))));
		}
		this.state = state;
		this.asked = sentences;
		this.nobody = [...sentences, ...this.tooMany].map(saidAs);
		// (each under the line it stands under: "the chat is at least 80 pixels high" only tells something, unless that line says that it must stay so)
		const lines = sentences.map(({ head, text }, i) => {
			const last = sentences[i - 1];
			const above = head === last?.head || last && head === withHead(last) ? '' : `\n${head ? `${oneLine(head, MOST.chars)}\n` : ''}`;
			return `${above}${i + 1}. ${oneLine(text, MOST.chars)}`;
		});
		return `${before}\n${lines.join('\n')}\n\n${after}`;
	}

	private end(nobody: readonly ISentence[]): undefined {
		this.state = 'done';
		this.nobody = nobody.map(saidAs);
		return undefined;
	}
}
