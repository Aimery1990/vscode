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
