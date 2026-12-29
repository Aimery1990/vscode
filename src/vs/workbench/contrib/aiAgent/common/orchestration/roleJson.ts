/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { jsonObjectIn, stripThinking } from '../intentPlan.js';

/*
 * AI-07: the JSON object of a role's reply. A mid-size model makes a small slip in about 2 of 100 replies: a quotation mark
 * inside a text, a comma too many, a bracket that is missing. Those are put right here, because another call takes many
 * seconds and often gives the same slip again. Anything else is no JSON, and the model is told what is wrong with it.
 */

export function roleJsonIn(text: string): Record<string, unknown> | undefined {
	return jsonObjectIn(text) ?? jsonObjectIn(mendedJson(stripThinking(text)));
}

/** The entries of these lists that can be read, when the reply as a whole cannot. `broken`: the other ones, as they stand there. */
export interface IListsRead { readonly lists: Readonly<Record<string, readonly Record<string, unknown>[]>>; readonly broken: readonly { readonly of: string; readonly text: string }[] }

/**
 * AI-94: a long reply with one slip that mendedJson() cannot put right (a text whose closing quotation mark is missing) says
 * nothing as a whole, but every other entry of it stands there in full. Each entry begins with `first`. (Seen: a check that
 * found all four faults, each with what came out, counted for nothing because of one missing quotation mark at its end.)
 * Whatever stands there is an entry of a list or is given as broken. Undefined: it is not certain which list an entry is of.
 */
export function listsIn(text: string, keys: readonly string[], first: string): IListsRead | undefined {
	const t = stripThinking(text);
	// (inside a text a quotation mark has a backslash before it, so neither is found there)
	const marks = [...t.matchAll(new RegExp(`"(${keys.join('|')})"\\s*:\\s*\\[|\\{\\s*"${first}"\\s*:`, 'g'))];
	// (the slip is in the name of a list: what follows would be taken for the list before it)
	const badKey = new RegExp(`\\b(?:${keys.join('|')})\\b["'\u201c\u201d\u2019]?\\s*(?::\\s*(?:[[{]|$)|\\[)`);
	const lists: Record<string, Record<string, unknown>[]> = {};
	const broken: { readonly of: string; readonly text: string }[] = [];
	let of = '';
	for (const [i, m] of marks.entries()) {
		const isKey = m[1] !== undefined;
		if (isKey ? lists[m[1]] : !of) {
			return undefined;
		}
		if (isKey) {
			lists[of = m[1]] = [];
		}
		let rest = t.slice(m.index + (isKey ? m[0].length : 0), marks[i + 1]?.index).replace(/^[\s,]+/, '');
		for (let end = endOfObjectAt(rest); end; end = endOfObjectAt(rest)) {
			lists[of].push(JSON.parse(rest.slice(0, end)));
			rest = rest.slice(end).replace(/^[\s,]+/, '');
		}
		if (badKey.test(rest)) {
			return undefined;
		}
		const isWord = /[\p{L}\p{N}]/u.test(rest);
		if (rest.startsWith(']')) {
			// (the list ends here. Behind the last one may stand some words, but no other list)
			if (isWord && (i + 1 < marks.length || /"\s*:/.test(rest))) {
				return undefined;
			}
			of = '';
		} else if (isWord) {
			const mended = rest.startsWith('{') ? jsonObjectIn(mendedJson(rest)) : undefined;
			if (mended?.[first] !== undefined) {
				lists[of].push(mended);
			} else {
				broken.push({ of, text: rest.trim() });
			}
		}
	}
	return broken.length || Object.values(lists).some(l => l.length) ? { lists, broken } : undefined;
}

/** Where the object ends that the text begins with; 0: it is none. */
function endOfObjectAt(text: string): number {
	for (let end = text.startsWith('{') ? text.indexOf('}') : -1; end >= 0; end = text.indexOf('}', end + 1)) {
		try {
			JSON.parse(text.slice(0, end + 1));
			return end + 1;
		} catch { /* a bracket inside a text, or of an inner object */ }
	}
	return 0;
}

/** What can stand after a text in JSON; else the quotation mark before it belongs to the text. */
const AFTER_TEXT = /\s*(?:[}\]:]|,\s*["{[}\]\dtfn-]|$)/y;

/** The JSON text with the small slips put right; empty when the reply was cut off in the middle (the rest would be missing without a word). */
export function mendedJson(reply: string): string {
	const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(reply)?.[1];
	const said = fenced?.trim().startsWith('{') ? fenced : reply.slice(Math.max(0, reply.indexOf('{')));
	const end = said.lastIndexOf('}') + 1;
	if (/["{[]/.test(said.slice(end))) {
		return '';
	}
	// (a stray `,"` before a closing bracket)
	const t = said.slice(0, end).trim().replace(/(?<="),"(?=\s*[}\]])/g, '');
	let out = '';
	let inText = false;
	const open: string[] = [];
	for (let i = 0; i < t.length; i++) {
		const c = t[i];
		if (inText) {
			if (c === '\\') {
				const known = '"\\/bfnrtu'.includes(t[i + 1] ?? ' ');
				out += known ? c + t[++i] : '\\\\';
			} else if (c === '"') {
				AFTER_TEXT.lastIndex = i + 1;
				inText = !AFTER_TEXT.test(t);
				out += inText ? '\\"' : c;
			} else {
				out += c === '\n' ? '\\n' : c === '\t' ? '\\t' : c === '\r' ? '' : c;
			}
		} else if (c === '{' || c === '[') {
			open.push(c === '{' ? '}' : ']');
			out += c;
		} else if (c === '}' || c === ']') {
			// what was opened after its partner is closed first; one that closes nothing is left out
			if (open.includes(c)) {
				while (open[open.length - 1] !== c) {
					out += open.pop();
				}
				out += open.pop();
			}
		} else if (c !== ',' || !/^\s*[}\]]/.test(t.slice(i + 1, i + 200))) {
			inText = c === '"';
			out += c;
		}
	}
	return `${out}${inText ? '"' : ''}${open.reverse().join('')}`;
}
