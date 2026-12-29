/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { classifyCommand, ICommandSegment } from '../commandKind.js';

/*
 * AI-71: echo "case 7.1: nothing is different" prints what the one who tries the work thinks, not what the work does. When
 * nothing ran for a case, before that line or after it, the line shows nothing. Everything else counts: what is only printed
 * when a test went well, and words above the output of something that ran.
 */

const CASE_HEAD = /^\W{0,8}case\W{1,4}(\d+\.\d+)[a-z]?(?![\d.]*\d)/i;
const OPENS = /^(?:if|for|while|until|case|select)$/;
const CLOSES = /^(?:fi|done|esac)$/;
/** "set -e": from here on a line is only printed because everything before it went well. ("set -o pipefail" stops nothing.) */
const STOPS_AT_ERRORS = /^(?:-(?!o$)[a-z]*e[a-z]*|errexit)$/;
/** What comes into it comes out again. */
const passesOn = (s: ICommandSegment | undefined) => !!s && (s.name === 'tee' || s.name === 'cat' && s.words.length === 1) && !s.toPipe && !s.toFile;

/** What a command does, one after the other: a line it prints whatever happens, or undefined for something that runs. `isSure`: to its end, nothing in it stops it. */
function doing(command: string): { readonly does: readonly (string | undefined)[]; readonly isSure: boolean } {
	const text = command.trim();
	const { segments } = classifyCommand(text);
	const does: (string | undefined)[] = [];
	let depth = 0;
	let isChecked = false;
	let isKnown = false;
	for (const [i, segment] of segments.entries()) {
		// ("{ node a.js; echo ...; }" only keeps them together)
		const s = segment.name === '{' ? { ...segment, words: segment.words.slice(1), name: segment.words[1]?.v ?? '' } : segment;
		const isNext = i > 0 && /(?:&&|\|\|)\s*$/.test(text.slice(segments[i - 1].end, segment.words[0].s));
		isChecked &&= isNext;
		if (s.name === 'set' && s.words.some(w => STOPS_AT_ERRORS.test(w.v)) || s.name === 'exit' && isChecked) {
			return { does, isSure: false };
		}
		depth += OPENS.test(s.name) ? 1 : 0;
		const says: string[] | undefined = depth || isChecked ? undefined : i > 0 && segments[i - 1].toPipe ? isKnown && passesOn(s) ? [] : undefined : saidBy(s, text, passesOn(segments[i + 1]));
		isKnown = !!says;
		depth = Math.max(0, depth - (CLOSES.test(s.name) ? 1 : 0));
		isChecked ||= !says;
		does.push(...says ?? [undefined]);
	}
	return { does, isSure: true };
}

/** AI-85: every line a command prints of itself, whatever came out before it. */
export const linesOfItsOwn = (command: string): readonly string[] => doing(command).does.filter(l => l !== undefined).map(plain).filter(l => l);

/** The lines printed for a case that stand in the command itself, by the number of the case. */
export function ownWords(command: string): ReadonlyMap<string, readonly string[]> {
	const { does, isSure } = doing(command);
	if (!isSure) {
		return new Map();
	}
	const heads = does.flatMap((line, i) => line !== undefined && CASE_HEAD.test(line) ? [i] : []);
	const own = new Map<string, string[]>();
	const shown = new Set<string>();
	heads.forEach((at, n) => {
		const id = CASE_HEAD.exec(does[at]!)![1];
		const end = heads[n + 1] ?? does.length;
		if (does.slice((heads[n - 1] ?? -1) + 1, end).includes(undefined)) {
			shown.add(id);
		} else {
			own.set(id, [...own.get(id) ?? [], ...does.slice(at, end) as string[]]);
		}
	});
	shown.forEach(id => own.delete(id));
	return own;
}

/** Whether everything that was printed for a case stands in the command itself. */
export function isOwnWords(printed: string, own: readonly string[]): boolean {
	const all = new Set(own.map(plain));
	return printed.split('\n').map(plain).every(l => !l || all.has(l));
}

const plain = (line: string) => line.replace(/\s+/g, ' ').trim();

/** The lines a part of the command prints that are known before it runs; none for a part that does nothing to be seen. Undefined: it runs something. */
function saidBy({ name, words, toPipe, toFile }: ICommandSegment, text: string, isPassedOn: boolean): string[] | undefined {
	const [, ...args] = words;
	if (toPipe && !isPassedOn || toFile || words.some(w => w.dyn)) {
		return undefined;
	}
	switch (name) {
		case 'cd': case 'true': case ':': case 'exit': case 'export': case 'set': case '}': case '':
			return [];
		case 'echo': {
			const from = args.findIndex(w => !/^-[neE]+$/.test(w.v));
			return linesIn(from < 0 ? '' : args.slice(from).map(w => w.v).join(' '));
		}
		case 'printf': {
			let next = 1;
			return linesIn((args[0]?.v ?? '').replace(/%%|%[-\d.]*[bsd]/g, m => m === '%%' ? '%' : args[next++]?.v ?? ''));
		}
		case 'cat': {
			const here = args.length ? undefined : /^cat\s*<<-?\s*(['"]?)(\w+)\1[^\n]*\n([\s\S]*?)\n[ \t]*\2[ \t]*(?:\n|$)/.exec(text.slice(words[0].s));
			return here && (here[1] || !/[$`]/.test(here[3])) ? linesIn(here[3]) : undefined;
		}
		default:
			return undefined;
	}
}

const linesIn = (text: string) => text.replace(/\\n/g, '\n').split('\n').filter(l => l.trim());
