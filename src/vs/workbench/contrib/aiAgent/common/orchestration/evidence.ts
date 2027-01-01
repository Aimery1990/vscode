/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { removeAnsiEscapeCodes } from '../../../../../base/common/strings.js';
import { classifyCommand } from '../commandKind.js';
import { buildsProgram } from './builtProgram.js';
import { linesOfItsOwn } from './ownWords.js';
import { cutMiddle, oneLine, withoutRunTimes } from './textParts.js';

/*
 * AI-85: whoever says that a case is right or wrong shows it: with a call he made himself while he tried the work, and with a
 * line that came out there. The program looks for the line. (Seen: "Done" for a player that never plays. The one who tried it
 * had read the files that the runs of the other one had left behind, and his reasons why the values that say no do not count.)
 *
 * What the work does has to run in that call. Only what is seen by looking (a text, a file, git) is shown by a call that looks.
 */

/** A call of the one who tries the work. */
export interface ILookCall {
	readonly no: number;
	/** The command, or the tool with what it was called for. */
	readonly what: string;
	readonly isCommand: boolean;
	/** Something ran in it: it did not only read files. */
	readonly runs: boolean;
	/** What came out on the finished work. */
	readonly text: string;
	/** What came out on the files from before the work. */
	readonly old?: string;
	/** Why nothing of it counts: it was stopped, it did not run. */
	readonly failed?: string;
	/** AI-133: it was stopped in the middle. `numbered`: a test or a check that has to pass ran in it, so only the lines that it numbers itself are true. */
	readonly isPart?: 'any' | 'numbered';
	/** It changed files of the project, or built some. */
	readonly changes?: boolean;
	readonly code?: number;
	/** When it began, how long it took, and when all of it was over: a try can run twice. */
	readonly at: number;
	readonly ms: number;
	readonly until?: number;
	/** The longest it may take, in seconds. */
	readonly seconds?: number;
	/** It looked at this picture. */
	readonly picture?: string;
	/** What its parts that only read print alone, from files that were there before it began, and the final answer: nothing ran for a line of that. */
	readonly had?: { readonly from: string; readonly text: string };
	/** It only reads what this run of his own has written. */
	readonly from?: ILookCall;
	/** It reads what these runs of his own have written, too: the one of the old files, and the one of the finished work. */
	readonly fromToo?: readonly ILookCall[];
	/** For a call that only looks: how to make it again. */
	readonly args?: Readonly<Record<string, unknown>>;
	readonly tool?: string;
}

/**
 * What a tool that looks gave, as it stands in the file: its result is JSON, where a tab before a word would become a part of
 * the word, and each line of a file has its number there.
 */
export function lookedAt(result: string): string {
	let json: unknown;
	try {
		json = /^\s*[{[]/.test(result) ? JSON.parse(result) : undefined;
	} catch { /* a text, or cut */ }
	if (!json || typeof json !== 'object') {
		return result;
	}
	const textOf = (key: string, v: unknown): string[] => v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => textOf(Array.isArray(v) ? key : k, x)) : [`${key}: ${v}`];
	const { content, ...others } = json as { content?: unknown };
	return typeof content === 'string' ? [content.replace(/^ *\d+: /gm, ''), ...textOf('', others)].join('\n') : textOf('', json).join('\n');
}

/** What he names for a case. */
export interface IShown { readonly call?: number; readonly quote: string }
/** `quote`: the lines as they came out, not as he wrote them down. */
export interface IEvidence { readonly call: ILookCall; readonly quote: string }

// ----- the words of a line -----

interface IWord { readonly word: string; readonly from: number; readonly to: number }
/** Numbers with their sign and all their digits: "scrollTop: -5" is not "scrollTop: 5". */
const WORD = /(?<![\p{L}\p{N}])-?\p{Sc}?(?:\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:\.\d+)*|\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{M}\p{N}_])+|[\u2705\u2713-\u2718\u274c\u221a]|[!=<>]=+|[<>]/gu;
const SIGN = /^[^\p{L}\p{N}_-]/u;
/** Every runner has another sign for the same. */
const TICK = /[\u2705\u2713\u2714\u221a]/;
const CROSS = /[\u2715-\u2718\u274c]/;
const wordOf = (w: string) => /^-?\p{Sc}?\d/u.test(w) ? w.replace(/[,\p{Sc}]/gu, '') : TICK.test(w) ? '\u2713' : CROSS.test(w) ? '\u2717' : w.toLowerCase();
const wordsOf = (text: string): readonly IWord[] => [...text.matchAll(WORD)].map(m => ({ word: wordOf(m[0]), from: m.index, to: m.index + m[0].length }));
const isSign = (w: IWord) => SIGN.test(w.word);
const joined = (t: string, withSigns = false) => ` ${wordsOf(t).filter(w => withSigns || !isSign(w)).map(w => w.word).join(' ')} `;

/** Whether a line, or most of its parts, stands somewhere in the texts: enough to know that nobody made it up. */
export function mostlyIn(line: string, texts: readonly string[]): boolean {
	const all = texts.map(t => joined(t));
	const parts = line.split(PARTS).map(p => joined(p)).filter(p => p.trim());
	// ("false" alone says nothing: a value has a name)
	const named = parts.filter(p => p.trim().includes(' '));
	const said = named.length ? named : [joined(line)].filter(p => p.trim().includes(' '));
	return said.length > 0 && said.filter(p => all.some(t => t.includes(p))).length > said.length / 2;
}

/** A model puts several values into one line, and leaves something out between them. */
const PARTS = /\.{3}|\u2026|,(?!\d{3}(?!\d))|[;|\n]/;
const PARTS_AND_BETWEEN = new RegExp(`(${PARTS.source})`);
/** They stand in nearly every output. */
const BARE = /^(?:-?[\d.]+|true|false|null|undefined|none|ok|pass|yes|no|fail|done|error|[^\p{L}\p{N}]+)$/u;
/** "# pass 12" has a name and a value. */
const COUNT = /\b(?:pass|fail|errors?)\W{1,3}\d/i;
/** CI-320: a command that counts: the number it prints has no name. (Seen in a real run: `tsc | grep -c "error TS"` printed 122, and the case stayed open.) */
const COUNTS = /\bgrep\b[^|;&\n]*\s(?:-[a-zA-Z]*c[a-zA-Z]*|--count)(?=\s|$)|\bwc\s+(?:-[a-zA-Z]*l|--lines)/;
const CASE_HEAD = /^\W{0,8}case\W{1,4}(\d+\.\d+)[a-z]?(?![\d.]*\d)\W*/i;
/** "case 1.2: []": nothing in the list is a value as 0 is, and often what has to come out. */
const EMPTY_FOR = /^\W{0,8}case\W{1,4}(\d+\.\d+)[a-z]?\s*[:=]?\s*(?:\[\s*\]|\{\s*\}|\(\s*\)|""|'')$/i;
const LINE_HEAD = /^[ \t]*(?:[\w./@+-]+:)?\d+[:|][ \t]?/gm;
const EXIT_CODE = /\bexit[_ ]code\b\W{0,4}(\d+)/gi;
const ONLY_CODE = /^exit_code: \d+$/;
/** What a line says that is there because something went wrong. */
const SAYS_NO = /[\u2715-\u2718\u274c]|\bnot ok\b|(?<!\b0 )\bFAIL(?:ED|URE)?\b(?!\W{1,3}0\b)/;

/** It has a name and a value, or more words. The number of the case and how the command ended are none. */
function hasName(quote: string): boolean {
	const words = wordsOf(quote.replace(EXIT_CODE, ' ').replace(CASE_HEAD, ' ')).filter(w => !isSign(w));
	return words.length > 1 && (words.some(w => !BARE.test(w.word)) || COUNT.test(quote));
}

/** What AnyAgent itself writes beside the outputs of a command that ran on the old files and on the finished work. */
export const SAME_OUTPUT = 'THE SAME CAME OUT ON THE OLD FILES AND ON THE FINISHED WORK:';
export const ON_OLD_FILES = 'ON THE OLD FILES:';
export const SAME_IN_BOTH = 'The very same in both: ';
export const NOT_SAME = 'Not the same: ';
/** Whoever quotes that means what the command printed for the case. */
const OF_ANYAGENT = new RegExp(`^\\W*(?:${[SAME_OUTPUT.slice(0, -1), SAME_IN_BOTH, NOT_SAME].map(t => t.trim()).join('|')}).*$`, 'gim');
const NO_LINE_OF_IT = 'these are the words of AnyAgent about the output: quote a line your command printed for this case';

/** AI-104: the head of a call as the look reads it. */
const CALL_HEAD = /^call \d+[^\n]*:$/;
/** What the tool for the list answers (`LookList.add`). */
const LIST_HEAD = /^(?:These cases are in your list already\. )?Your list:$/;
const LEFT_OUT = '[This was left out here to save room. AnyAgent still has all of it: a line of it counts with the number of this call, and nothing has to run again for that. To read it once more, send the very same call: a slow command does not run again then.';
const LEFT_OUT_CHARS = 3000;

/**
 * AI-104: what stays of a result of the look when there is no more room for it: the lines of its cases, which are what it
 * has to quote in the end. (Seen in a real run: "Call the tool again if you still need it" stood there, and a check of 3
 * minutes ran three times more only to read its lines once more.)
 */
export function leftOutOfLook(text: string): string | undefined {
	const [head, ...lines] = text.split('\n');
	if (!CALL_HEAD.test(head)) {
		// (AI-109: what it wrote down goes with the numbers of its cases, which stand nowhere else)
		return LIST_HEAD.test(head) ? text : undefined;
	}
	const kept: string[] = [];
	// (with two outputs in it nobody could tell from which of them a line is)
	for (const line of text.includes(`\n${ON_OLD_FILES}\n`) ? [] : lines.filter(l => CASE_HEAD.test(l))) {
		if (kept.reduce((n, l) => n + l.length, line.length) > LEFT_OUT_CHARS) {
			break;
		}
		kept.push(cutMiddle(line, 300));
	}
	return [head, `${LEFT_OUT}${kept.length ? ' Its lines for the cases:' : ''}]`, ...kept].join('\n');
}

/** What stands in the output of a command that prints nothing. */
export const PRINTED_NOTHING = '(it printed nothing)';
const clean = (text: string) => removeAnsiEscapeCodes(text).replace(/\r\n?/g, '\n');
/** What a command printed, without what AnyAgent says about it. */
const printedIn = ({ isCommand, text }: ILookCall) => (isCommand ? clean(text).replace(/^exit_code: .*\n?/, '').replace(PRINTED_NOTHING, '') : clean(text)).trim();
/** Read once: a run has many cases, and an output is long. */
interface IOutputRead { readonly text: string; readonly signed: readonly IWord[]; readonly words: readonly IWord[] }
const outputs = new WeakMap<ILookCall, readonly IOutputRead[]>();
/** As it came out, and as it reads when a text of it was written as JSON ("\\u5c0f", "\\n"). */
function readingsOfOutput(call: ILookCall): readonly IOutputRead[] {
	let read = outputs.get(call);
	if (!read) {
		const text = printedIn(call);
		outputs.set(call, read = [...new Set([text, unescaped(text)])].map(t => {
			const signed = wordsOf(t);
			return { text: t, signed, words: signed.filter(w => !isSign(w)) };
		}));
	}
	return read;
}
const outputOf = (call: ILookCall) => readingsOfOutput(call)[0];
const unescaped = (text: string) => text.replace(/\\(?:u([0-9a-fA-F]{4})|([nrt"]))/g, (_all, code: string | undefined, c: string) => code ? String.fromCharCode(parseInt(code, 16)) : c === 't' ? '\t' : c === '"' ? '"' : '\n');
const squash = (line: string) => line.replace(/\s+/g, ' ').trim();

/** So many lines may lie between the first and the last value of one quote. */
const NEAR = 40;
/** A longer line is kept in part. */
const LINE_CHARS = 500;

/** The lines of the text in which the quote stands, word for word and in its order. Undefined: it does not stand there. */
function linesWith(quote: string, { text, signed, words }: IOutputRead): string | undefined {
	const withSigns = wordsOf(quote).some(isSign);
	const read = (t: string) => wordsOf(t).filter(w => withSigns || !isSign(w));
	const all = withSigns ? signed : words;
	const isAt = (words: readonly IWord[], at: number) => at >= 0 && at + words.length <= all.length && words.every((w, i) => w.word === all[at + i].word);
	const next = (words: readonly IWord[], from: number) => {
		for (let at = from; at + words.length <= all.length; at++) {
			if (isAt(words, at)) {
				return at;
			}
		}
		return -1;
	};
	const whole = read(quote);
	if (!whole.length) {
		return undefined;
	}
	const at = next(whole, 0);
	if (at >= 0) {
		return linesAt(text, [[all[at].from, all[at + whole.length - 1].to]]);
	}
	let since = '';
	const parts = quote.split(PARTS_AND_BETWEEN).flatMap((p, i) => {
		if (i % 2) {
			since += p;
			return [];
		}
		const words = read(p);
		if (!words.length) {
			return [];
		}
		const between = since;
		since = '';
		const said = /^([^:=]+)[:=]/.exec(p.replace(/^\W+/, ''))?.[1];
		const name = words.slice(0, said !== undefined ? read(said).length : BARE.test(words.at(-1)!.word) ? -1 : 0);
		return [{ words, name: name.length < words.length && name.some(w => /\p{L}/u.test(w.word)) ? name : [], between }];
	});
	if (parts.length < 2) {
		return undefined;
	}
	const spanOf = (at: number, n: number): [number, number] => [all[at].from, all[at + n - 1].to];
	// (the value that follows its name next: {"name":"Ann","hours":4},{"name":"Bob","hours":3} does not say that Ann has 3)
	for (let start = next(parts[0].words, 0); start >= 0; start = next(parts[0].words, start + 1)) {
		const spans = [spanOf(start, parts[0].words.length)];
		let from = start + parts[0].words.length;
		for (const { words, name, between } of parts.slice(1)) {
			const at = next(name.length ? name : words, from);
			if (!isAt(words, at)) {
				break;
			}
			// (what has no name of its own belongs to what stands before it: "| Ann | 3 |" is not the 3 of the next row)
			const isOwnLine = between.includes('\n') && words.length > 1 && words.some(w => !BARE.test(w.word));
			if (!name.length && !isOwnLine && (/\.\.\.|\u2026/.test(between) ? text.slice(all[from - 1].to, all[at].from).includes('\n') : at !== from)) {
				break;
			}
			spans.push(spanOf(at, words.length));
			from = at + words.length;
		}
		if (spans.length === parts.length && text.slice(spans[0][0], spans.at(-1)![1]).split('\n').length <= NEAR) {
			return linesAt(text, spans);
		}
	}
	// (in another order only where every name stands there once)
	const spans = parts.map(({ words, name }) => {
		const at = next(name, 0);
		return name.length && isAt(words, at) && next(name, at + 1) < 0 ? spanOf(at, words.length) : undefined;
	});
	return spans.every(s => s !== undefined) ? linesAt(text, spans.sort((a, b) => a[0] - b[0])) : undefined;
}

/** The whole lines around these places. */
function linesAt(text: string, spans: readonly (readonly [from: number, to: number])[]): string {
	const lines = new Map<number, [from: number, to: number, end: number]>();
	for (const [from, to] of spans) {
		const start = text.lastIndexOf('\n', from - 1) + 1;
		const end = text.indexOf('\n', to);
		const had = lines.get(start);
		lines.set(start, [Math.min(from, had?.[0] ?? from), Math.max(to, had?.[1] ?? to), end < 0 ? text.length : end]);
	}
	return [...lines].map(([start, [from, to, end]]) => {
		if (end - start <= LINE_CHARS) {
			return text.slice(start, end).trimEnd();
		}
		const [a, b] = [Math.max(start, from - LINE_CHARS / 4), Math.min(end, to + LINE_CHARS / 4)];
		return `${a > start ? '\u2026' : ''}${text.slice(a, b)}${b < end ? '\u2026' : ''}`;
	}).join('\n');
}

/** The ways a line may have been written down: with the number of the case or of the line before it, and "\t" for a tab. */
function readingsOf(quote: string, text: string): readonly string[] {
	const plain = [quote, quote.replace(/\\[nr]/g, '\n').replace(/\\t/g, '\t')];
	const all = [...plain, ...plain.map(q => q.replace(LINE_HEAD, ''))];
	const id = CASE_HEAD.exec(quote)?.[1];
	// (where the output has lines for the cases, its own line for this case counts)
	const isNamed = id !== undefined && text.split('\n').some(l => CASE_HEAD.exec(l)?.[1] === id);
	return [...new Set(id === undefined || isNamed ? all : [...all, ...all.map(q => q.replace(CASE_HEAD, ''))])].filter(q => q.trim());
}

/** Where AnyAgent keeps an output that is too long to be read at once: in another file each time. */
export const keptIn = (text: string): string | undefined => /\(All of the output: ([^\n]+)\)/.exec(text)?.[1];

/** A command whose end is its result: it says what is wrong, or nothing worth a line. */
const ENDS_WITH = /(?:^|[\s;&|(:/])(?:tsc|eslint|stylelint|prettier|ruff|mypy|pyright|flake8|(?:type-?check|lint)(?:[-:.\w]*))(?=$|[\s;&|)])|\bgit\s+diff\b[^;&|]*--(?:quiet|exit-code|check)\b/i;

/** Whether how the line ended is how the build or the check in it ended: "tsc | tail" ends with the 0 of tail, "tsc || true" with that of true. */
function endsWithIt(command: string): boolean {
	const text = command.trim();
	const { segments } = classifyCommand(text);
	for (let i = segments.length - 1; i >= 0; i--) {
		const s = segments[i];
		const words = text.slice(s.words[0]?.s ?? 0, s.end);
		if ((!s.toPipe || /\bpipefail\b/.test(text)) && (buildsProgram(words) || ENDS_WITH.test(words))) {
			return true;
		}
		const between = i > 0 ? text.slice(segments[i - 1].end, s.words[0]?.s) : '';
		if (!/&&\s*$/.test(between) && !(segments[i - 1]?.toPipe && /\bpipefail\b/.test(text))) {
			return false;
		}
	}
	return false;
}

/** `out`: the reading of the output it was found in. */
interface IFound { readonly lines?: string; readonly why?: string; readonly out?: string }
/**
 * The same command ran on the old files too, and the line is copied from there: the line of the finished work that says the same,
 * but for how long a test ran. (Seen in real runs: a test failed before the work and after it. The line of the old files was given
 * for that, three times, and the fault was never told to the user.)
 */
function lineNow(quote: string, call: ILookCall): string | undefined {
	const [old, now] = [call.old ?? '', outputOf(call).text].map(t => clean(t).split('\n'));
	const all = quote.split('\n').filter(l => squash(l)).map(l => old.some(o => squash(o) === squash(l)) ? now.find(n => squash(withoutRunTimes(n)) === squash(withoutRunTimes(l))) : undefined);
	return all.length && all.every(l => l !== undefined) ? all.join('\n') : undefined;
}
const ONLY_OLD = 'the line came out of the old files. Copy one that came out of the finished work';

/** Only that it is right, and not what came out. */
const VERDICT_WORD = /^\W*(?:pass(?:ed)?|ok|okay|true|false|yes|no|fail(?:ed)?|done|right|wrong|error|undefined|null|none)?\W*$/i;
/** The lines of this call the quote stands in, or why it says nothing. Undefined: it does not stand there. */
function foundIn(quote: string, call: ILookCall, isNamed: boolean, of: string | undefined): IFound | undefined {
	const codes = [...quote.matchAll(EXIT_CODE)].map(m => Number(m[1]));
	const said = quote.replace(EXIT_CODE, ' ').replace(/^[\s,;|]+|[\s,;|]+$/g, '');
	const out = outputOf(call).text;
	if (codes.length && (!call.isCommand || codes.some(c => c !== call.code && !new RegExp(`\\bexit[_ ]code\\b\\W{0,4}${c}\\b`, 'i').test(call.text)))) {
		return undefined;
	}
	if (!wordsOf(said.replace(CASE_HEAD, '')).length) {
		// (it stands behind the number of this very case, or on the line below)
		const own = of !== undefined && EMPTY_FOR.exec(said)?.[1] === of ? printedFor(out, of) : [];
		const empty = [own.slice(0, 1), own.slice(0, 2)].find(l => l.length && squash(l.join(' ')) === squash(said));
		if (empty) {
			return { lines: empty.join('\n') };
		}
		return codes.length && isNamed && (!out || endsWithIt(call.what)) ? { lines: `exit_code: ${codes[0]}` } : codes.length || said ? { why: codes.length && (buildsProgram(call.what) || ENDS_WITH.test(call.what)) ? OTHER_END : bareText(quote) } : undefined;
	}
	// (all that came out: then one word is enough)
	if (isNamed && out && [said, said.replace(CASE_HEAD, '')].some(t => joined(t, wordsOf(t).some(isSign)) === joined(out, wordsOf(t).some(isSign)))) {
		return { lines: out };
	}
	if (!hasName(quote)) {
		// ("case 1.1:", and what came out for it on the lines below)
		const own = of === undefined || VERDICT_WORD.test(said.replace(CASE_HEAD, '')) ? [] : printedFor(out, of);
		const below = own.length > 1 ? [own, own.slice(0, 2)].find(l => [l, l.slice(1)].some(t => squash(t.join(' ')) === squash(said))) : undefined;
		if (below) {
			return { lines: below.join('\n') };
		}
		// (one word is enough when it is a whole line: "*.log"; and a number is, when the line was printed for this very case)
		const isValue = of !== undefined && CASE_HEAD.exec(said)?.[1] === of && !VERDICT_WORD.test(said.replace(CASE_HEAD, ''));
		const isCount = isNamed && call.isCommand && /^\d+$/.test(said) && COUNTS.test(call.what) && out.split('\n').filter(l => squash(l) === said).length === 1;
		const line = isValue || isCount || wordsOf(said.replace(CASE_HEAD, '')).some(w => !BARE.test(w.word)) ? out.split('\n').find(l => squash(l) === squash(said)) : undefined;
		return line === undefined ? { why: bareText(quote) } : { lines: line };
	}
	for (const output of readingsOfOutput(call)) {
		for (const q of readingsOf(said, output.text)) {
			const lines = hasName(q) ? linesWith(q, output) : undefined;
			if (lines !== undefined) {
				return { lines, out: output.text };
			}
		}
	}
	return undefined;
}

/** The line with the number of the case, and what stands below it until the next one. */
function printedFor(out: string, of: string): readonly string[] {
	const lines = out.split('\n');
	const at = lines.findIndex(l => CASE_HEAD.exec(l)?.[1] === of);
	const next = lines.findIndex((l, i) => i > at && CASE_HEAD.test(l));
	return at < 0 ? [] : lines.slice(at, next < 0 ? undefined : next).map(l => l.trimEnd()).filter(l => l);
}

/** What was printed for a case, under each heading with its number: "case 1.5:", then "case 1.5b (empty):". */
function belowHeads(out: string, of: string): readonly string[] {
	const lines: string[] = [];
	let id: string | undefined;
	for (const line of out.split('\n')) {
		id = CASE_HEAD.exec(line)?.[1] ?? id;
		if (id === of && line.trim()) {
			lines.push(line.trimEnd());
		}
	}
	return lines.slice(0, NEAR);
}

/** The end of a test run in Python: the word alone stands in many outputs, the line above says that something ran. */
const RAN_TESTS = /^Ran [1-9]\d* tests? in \S+$/;
const isOfAnyAgent = (line: string) => !line.replace(OF_ANYAGENT, '').trim();

/**
 * AI-112: a quote that shows nothing by itself and still points at one place: the heading of a case, what AnyAgent wrote
 * beside the output, or the last word of a test run. The lines meant are taken from there, and are read like any other.
 * (Seen in test runs: one check in five was asked once more for a line it had pointed at.)
 */
function meantBy(said: string, call: ILookCall): string | undefined {
	const out = outputOf(call).text;
	const all = out.split('\n').filter(l => l.trim());
	const lines = said.split('\n').map(squash).filter(l => l);
	if (!lines.length || !call.isCommand) {
		return undefined;
	}
	if (lines.length === 1 && lines[0] === 'OK') {
		const at = all.findLastIndex(l => RAN_TESTS.test(l.trim()));
		return at >= 0 && all[at + 1]?.trim() === 'OK' ? `${all[at].trim()}\nOK` : undefined;
	}
	const isBoth = call.old !== undefined && lines.every(isOfAnyAgent);
	// (a heading ends with ":". One that already says what comes out is a claim of the command)
	const ids = isBoth ? said.match(/\b\d+\.\d+\b/g) ?? [] : lines.map(l => all.some(o => [l, `${l}:`].includes(squash(o)) && squash(o).endsWith(':')) ? CASE_HEAD.exec(l)?.[1] : undefined);
	if (isBoth && !ids.length) {
		return all.filter(l => !ONLY_CODE.test(l)).slice(0, NEAR).join('\n') || undefined;
	}
	const below = ids.some(id => !id) ? [] : [...new Set(ids)].flatMap(id => belowHeads(out, id!)).slice(0, NEAR);
	const isMore = below.some(l => !lines.includes(squash(l)) && !VERDICT_WORD.test(l.replace(CASE_HEAD, '')));
	return isMore ? below.join('\n') : undefined;
}

const OTHER_END = 'how this line ended is not how the build or the check in it ended: another command stands behind it. Run it without a pipe, and with nothing after it';
/** What follows in the same line says that it did not go well. */
const THEN_NO = /^\W*(?:(?:is|was|are|were|=+)\s*)?(?:false|no|not|none|null|undefined|errors?|fail(?:ed|ure|ing)?|missing|skip(?:ped)?|todo|pending|timed out|wrong)\b/i;
/** A line he copied only in part, and the rest of it says something else than that it is right. */
function saysNoAfter(quote: string, lines: string, out: string): boolean {
	const own = squash(quote.replace(CASE_HEAD, '')).toLowerCase();
	return lines.split('\n').some(l => {
		const line = squash(l).toLowerCase();
		const at = own ? line.indexOf(own) : -1;
		// ("  1) saves the list" is how mocha names one that failed)
		return at >= 0 && THEN_NO.test(line.slice(at + own.length)) || /^\s*\d+\) /.test(l) && !/^\W*\d+\) /.test(quote) && /\b[1-9]\d* failing\b/.test(out);
	});
}

/** Where several commands ran at the same time, each has its own end. */
const PART_HEAD = /^=== command \d+: exit code (\d+)$/;
/**
 * AI-133: whether a command that was stopped had printed these lines for the case, whole, before that. The last line may be cut,
 * and a line without the number of the case may be about what never came: it counts below a heading of that case. Where a test
 * or a check that has to pass ran too, only a line counts whose number stands in the command: that one is not from them. What a
 * command had printed that came to its own end beside the one that was stopped is whole. (Seen in a real run: 16 results stood
 * there, a later step of the same command did not end, and all 16 cases were not checked.)
 */
function printedBeforeStop(lines: string, call: ILookCall, out: string, of: string | undefined): boolean {
	const said = lines.split('\n').map(squash).filter(l => l);
	if (!call.isPart || of === undefined) {
		return false;
	}
	const [what, all] = [squash(call.what), out.trimEnd().split('\n')];
	const isNumbered = call.isPart === 'any' || new RegExp(`\\bcase\\W{1,4}${of.replace('.', '\\.')}(?!\\d)`, 'i').test(what);
	const counts = new Set<string>();
	let [isBelow, isEnded] = [false, false];
	all.forEach((raw, i) => {
		const [line, part, id] = [squash(raw), PART_HEAD.exec(raw), CASE_HEAD.exec(raw)?.[1]];
		if (part && what.includes('echo "=== command ')) {
			[isBelow, isEnded] = [false, part[1] === '0'];
			return;
		}
		const isOwn = what.includes(line);
		if (id !== undefined) {
			isBelow = id === of && isOwn && call.isPart === 'any';
		}
		if (!isOwn && (isEnded || i < all.length - 1 && (isBelow || id === of && isNumbered))) {
			counts.add(line);
		}
	});
	// (the heading may be quoted with what stands below it)
	const shows = said.filter(l => !(CASE_HEAD.exec(l)?.[1] === of && what.includes(l)));
	return shows.length > 0 && shows.every(l => counts.has(l));
}
const ONLY_WHOLE = 'Of a command that was stopped only a whole line with the number of this case shows that it is right, and never one of a test or a check that has to pass. Run the step that did not end once more, alone. When it does not end then either, say so and do not run it a third time: it is "wrong" when the work does not end, and "not_tried" when your own script does not';

/** That it does not come to an end shows something only when it had some time. */
const STOPPED_HEAD = /^Stopped after \d+ seconds\.$/;
const ENOUGH_SECONDS = 60;
const BARE_VALUE = /^\W*(?:true|false|null|undefined|none|-?[\d.]+)?\W*$/i;
const bareText = (quote: string) => `"${oneLine(quote, 40)}" stands in nearly every output: give the whole line, with the name and the value${BARE_VALUE.test(quote.replace(CASE_HEAD, '')) ? '. When only the value is printed, print the call beside it ("is_even(3) = False")' : ''}`;

/** Whether the command prints the lines whatever comes out: nothing that ran shows them. */
function isOwn(lines: string, call: ILookCall, output: string): boolean {
	const own = call.isCommand ? linesOfItsOwn(call.what) : [];
	const out = own.length ? output.split('\n').map(squash) : [];
	return own.length > 0 && lines.split('\n').map(squash).every(l => !l || countOf(own, l) > 0 && countOf(out, l) <= countOf(own, l));
}

const ONLY_HEAD = 'this is only the heading your command prints itself: quote a line that came out below it';
/** AI-95: the command says which case comes, and what ran for it stands below. */
const isHeadOnly = (lines: string, out: string, of: string | undefined) => of !== undefined && CASE_HEAD.exec(lines)?.[1] === of && !lines.includes('\n') && printedFor(out, of).length > 1;

/** Whether every line comes out of what was there before the call began, and never of something that ran: then it stands there more often. */
function wasThere(lines: string, { had, what, isCommand }: ILookCall, output: string): boolean {
	if (!had) {
		return false;
	}
	// (the head of the case, and what the command says itself, make no run of a line that grep found: 'echo "case 1.1:"; grep -n autoplay player.js')
	const bare = (t: string) => t.split('\n').map(l => squash(l.replace(CASE_HEAD, '')));
	const [out, ...read] = [output, clean(had.text), unescaped(clean(had.text))].map(bare);
	const own = isCommand ? linesOfItsOwn(what).flatMap(bare) : [];
	const said = bare(lines).filter(l => l && !own.includes(l));
	return said.length > 0 && said.every(l => { const n = Math.max(...read.map(r => countOf(r, l))); return n > 0 && countOf(out, l) <= n; });
}

/**
 * The call that shows it, and the lines. A text: why nothing does. `isFact`: it is seen by looking, nothing has to run for it.
 * `isRight`: a line that says that something went wrong does not show that it is right. `printed`: the line a call printed for
 * this very case, when he names none. `of`: the number of the case. `texts`: the texts the case is about ("README.md says
 * that ..."): a call that reads one of them shows what stands there.
 */
export function evidenceFor(shown: IShown | undefined, calls: readonly ILookCall[], o: { readonly isFact: boolean; readonly isRight?: boolean; readonly of?: string; readonly texts?: readonly string[]; readonly printed?: (call: ILookCall) => string | undefined }): IEvidence | string {
	const named = calls.find(c => c.no === shown?.call);
	const order = [...named ? [named] : [], ...calls.filter(c => c !== named).reverse()];
	const said = clean(shown?.quote ?? '').trim();
	const quote = said.replace(OF_ANYAGENT, line => calls.some(c => c.text.includes(line.trim())) ? line : '').trim();
	const isFact = (c: ILookCall) => o.isFact || !!o.texts?.some(t => c.what.includes(t));
	// (that it does not come to an end, and what came out until then, can be what is wrong)
	const whyNot = (c: ILookCall, lines?: string, out = '') => c.failed && !(c.picture !== undefined ? isFact(c) : c.isCommand && (!o.isRight || lines !== undefined && printedBeforeStop(lines, c, out, o.of))) ? c.isPart ? `this line of call ${c.no} does not show it: ${c.failed}. ${ONLY_WHOLE}` : `call ${c.no} shows nothing: ${c.failed}` : !c.runs && !isFact(c) ? `call ${c.no} only reads, and this is about what the work does: it has to run in a call of yours` : undefined;
	if (named?.picture !== undefined && quote) {
		// (what is to be seen in a picture stands in no text)
		return whyNot(named) ?? { call: named, quote };
	}
	const notShown = (call: ILookCall, line: string, lines: string, out: string) => isOwn(lines, call, out) ? isHeadOnly(lines, out, o.of) ? ONLY_HEAD : 'the line stands in the command itself: nothing ran for it'
		: o.isRight && (!SAYS_NO.test(line) && SAYS_NO.test(lines) || saysNoAfter(line, lines, out)) ? `the line says that something went wrong: "${oneLine(lines, 200)}"`
			: whyNot(call, lines, out) ?? (STOPPED_HEAD.test(lines) && (call.seconds ?? 0) < ENOUGH_SECONDS ? `call ${call.no} had only ${call.seconds} seconds: that says nothing. Give it more` : !isFact(call) && wasThere(lines, call, out) ? `the line comes out of ${call.had!.from}, and that was there before call ${call.no}: it does not show what the work does now` : undefined);
	let why: string | undefined;
	for (const call of order.filter(c => c.picture === undefined)) {
		const line = quote || o.printed?.(call);
		const isNamed = call === named || calls.length === 1;
		const same = line ? lineNow(line, call) : undefined;
		const found = (line ? foundIn(line, call, isNamed, o.of) : undefined) ?? (same ? foundIn(same, call, isNamed, o.of) : undefined);
		if (!line || !found) {
			why ??= line && squash(line) && squash(call.old ?? '').includes(squash(line)) ? ONLY_OLD : undefined;
			continue;
		}
		const { lines = '', out = outputOf(call).text } = found;
		const not = found.why ?? notShown(call, line, lines, out);
		if (!not) {
			return { call, quote: lines };
		}
		why ??= not;
	}
	const meant = named && meantBy(said, named);
	if (meant && !notShown(named, said, meant, outputOf(named).text)) {
		return { call: named, quote: meant };
	}
	return why ?? (quote ? 'the line stands in nothing that came out of your calls' : said ? NO_LINE_OF_IT : 'no line of what came out is given for it');
}

/** A text for people, named in the words of a case. */
const TEXT_NAMED = /[\w./-]*\b(?:README|CHANGELOG|LICENSE)\b(?:\.\w+)?|[\w./-]+\.(?:md|markdown|rst|adoc)\b/g;
export const textsNamed = (words: string): readonly string[] => [...new Set(words.match(TEXT_NAMED) ?? [])];

/** AI-85: the command ran once more: whether it says the very same of the case, as often as before. Only the whole line counts. */
export function saysTheSame({ call, quote }: IEvidence, now: ILookCall): boolean {
	const [before, after] = [call, now].map(c => outputOf(c).text);
	if (ONLY_CODE.test(quote)) {
		// (the 0 can be the same, and what stands above it another text)
		return call.code === now.code && squash(before) === squash(after);
	}
	if (!hasName(quote) && squash(before) === squash(quote)) {
		return squash(after) === squash(quote);
	}
	return readingsOfOutput(call).some(({ text }, i) => isAsOften(quote, text, (readingsOfOutput(now)[i] ?? outputOf(now)).text));
}

/** How often a line stands there. (Of a long one only a part was kept.) */
function countOf(all: readonly string[], line: string): number {
	const part = line.replace(/^\u2026|\u2026$/g, '');
	return part === line ? all.filter(l => l === line).length : all.reduce((n, l) => n + l.split(part).length - 1, 0);
}

function isAsOften(quote: string, before: string, after: string): boolean {
	const [had, has] = [before, after].map(t => t.split('\n').map(squash));
	return quote.split('\n').map(squash).filter(l => l).every(l => countOf(has, l) > 0 && countOf(has, l) === countOf(had, l));
}

/** For whoever compares: the lines, and what the same call gave on the files from before the work. */
export function bothOf({ call, quote }: IEvidence): { readonly now: string; readonly before?: string } {
	const had = call.old?.split('\n').map(squash);
	return !had ? { now: quote } : quote.split('\n').map(squash).every(l => !l || had.includes(l)) ? { now: quote, before: quote } : { now: call.text, before: call.old };
}

const timeOf = (ms: number) => {
	const at = new Date(ms);
	return [at.getHours(), at.getMinutes(), at.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
};
/** "3 min 33 s", "0.4 s" */
const took = (ms: number) => {
	const s = Math.round(ms / 1000);
	return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${ms < 9950 ? (ms / 1000).toFixed(1) : s} s`;
};

/** What a proof printed is kept so far. */
export const PRINTED_CHARS = 8000;

/** What is kept for a command that ended with an error before the corrections, and now ends with 0 and prints nothing. */
export function nothingNow(before: IEvidence | undefined): string {
	const code = before?.call.code;
	const said = before && before.quote !== PRINTED_NOTHING ? `printed: ${oneLine(before.quote, 300)}` : 'printed nothing either';
	return code ? `(It printed nothing now. Before the corrections the same command ended with exit code ${code} and ${said})` : PRINTED_NOTHING;
}

/** What has to be as before is shown by both results. */
function beforeText({ call, quote }: IEvidence): readonly string[] {
	if (call.old === undefined) {
		return [];
	}
	const of = CASE_HEAD.exec(quote)?.[1];
	return bothOf({ call, quote }).before === quote ? ['(The same came out on the files from before the work)']
		: [`(On the files from before the work: ${oneLine((of && printedFor(call.old, of).join(' ')) || call.old || PRINTED_NOTHING, 600)})`];
}

/** As it is kept with the case, in full (whoever draws it makes it shorter): the lines, and which call gave them, when, how long it took and how it ended. */
export function evidenceText({ call, quote }: IEvidence): string {
	return [
		cutMiddle(quote, PRINTED_CHARS),
		...beforeText({ call, quote }),
		`(The check ran this at ${timeOf(call.at)}, ${took(call.ms)}${call.code !== undefined ? `, exit code ${call.code}` : ''})`,
		`${call.isCommand ? '$ ' : ''}${call.what}`,
		...[...call.fromToo ?? [], ...call.from ? [call.from] : []].flatMap(c => [`(It reads what this has written at ${timeOf(c.at)}, ${took(c.ms)}${c.code !== undefined ? `, exit code ${c.code}` : ''})`, `$ ${c.what}`])
	].join('\n');
}
