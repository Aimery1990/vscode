/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { mostlyIn } from './evidence.js';
import { roleJsonIn } from './roleJson.js';
import { oneLine, said, saidObjects } from './textParts.js';

/*
 * AI-125: the list is written before the work, and it can have a slip: a sum, a time, a place in an order. (Seen in 8 of 174
 * test runs: right works that ended as not done. A parcel costs 9.80 by the price list, the list said 8.90; the one who did
 * the work stood by 9.80, and the second look went by the list.) So a case that was tried and called wrong is worked out once
 * more from the words of the request. Whoever does that is not told what the work gives, and not that anything is wrong:
 * nothing is put right because the work happens to do it so. Only what must come out can be another value. The case stays, with
 * the same situation, and whether the work does that is looked at as before.
 */

export const RECOUNT_PROMPT = `Before a work was begun, somebody wrote down cases from its request: small examples with what must come out. He did it quickly, and a sum, a time, a price, a count or a place in an order can be wrong. You go over some of these cases. Most of them are right. You do not know what the finished work does, and it does not matter here.
Work out each case anew, before you look at the result it names:
1. Find the words of the request, or of a document that belongs to it, that decide what comes out. When they lean on something the project already has (a price list, a table, a rule in the code), read that file. Files that were changed since cannot be read: they decide nothing.
2. Take the situation of the case as it stands and go through it step by step, with every number written out.
3. Compare your result with the case.
Say of each case which of these it is:
- "holds": the same comes out, or what the case asks for does not follow from a calculation.
- "other": by the words something else must come out. Give the whole case again with the same situation and the same steps, and only what must come out put right. Leave nothing out of it, and ask for no less than it did.
- "open": the words can be read in both ways, or do not say it.
When you are not sure, it is "holds".
Reply with JSON only: {"cases":[{"case":"1.1","is":"holds"},{"case":"2.1","is":"other","words":"<the words that decide, copied exactly, one line>","steps":"<your calculation, short, with every number>","text":"<the whole case, put right>"}]}. In a text write ' for a quotation mark.`;

export const CHOOSE_PROMPT = `For the same small example of a request two people have written down what must come out, and they do not say the same. You find out which of them follows from the words of the request. You do not know who wrote which, nor what the finished work does. When the words lean on something the project already has (a price list, a table, a rule in the code), read that file. Files that were changed since cannot be read: they decide nothing.
Work it out yourself first, step by step, with every number written out. Then say "A" or "B", whichever says exactly that. When both fit the words, or none, or you are not sure, say "none".
Reply with JSON only: {"cases":[{"case":"1.1","steps":"<your calculation, short, with every number>","is":"A"}]}. In a text write ' for a quotation mark.`;

export interface IRecountCase { readonly id: string; readonly point: string; readonly text: string }
export interface IRecounted { readonly id: string; readonly text: string; readonly words: string; readonly steps: string }

const plain = (t: string) => t.replace(/^\s*\(?\d+\.\d+\)?[.:)]?\s+/, '').replace(/^\(for the point: [^\n]*\)[^\S\n]*\n/, '').trim();
const wordsIn = (t: string) => new Set(t.toLowerCase().match(/\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}_]){2,}/gu) ?? []);
/** The same example: most of its words are there, and it does not ask for less. */
function isSameExample(before: string, now: string): boolean {
	const [a, b] = [wordsIn(before), wordsIn(now)];
	return a.size > 0 && [...a].filter(w => b.has(w)).length >= a.size * 0.7 && now.length >= before.length * 0.7;
}

export const recountText = (cases: readonly IRecountCase[]) => `THE CASES\n${cases.map(c => `${c.id} (for the point: ${oneLine(c.point, 300)})\n   ${c.text}`).join('\n')}`;

/** Those that have to say something else. `texts`: the request and what was read for it. Undefined: the reply cannot be read. */
export function readRecount(reply: string, cases: readonly IRecountCase[], texts: readonly string[]): readonly IRecounted[] | undefined {
	const json = roleJsonIn(reply);
	if (json?.cases === undefined) {
		return undefined;
	}
	const read = saidObjects(json.cases, 'case').flatMap((o): IRecounted[] => {
		const had = cases.find(c => c.id === /\d+\.\d+/.exec(said(o.case))?.[0]);
		const [text, words, steps] = [plain(said(o.text)), said(o.words).trim(), said(o.steps).trim()];
		// (another example is no correction. Words that stand nowhere are not passed on: the second one, who works it out too, decides)
		return had && said(o.is).trim().toLowerCase() === 'other' && text !== had.text && steps && isSameExample(had.text, text) ? [{ id: had.id, text, words: mostlyIn(words, texts) ? words : '', steps }] : [];
	});
	return read.filter((r, i) => read.findIndex(x => x.id === r.id) === i);
}

/** Which of the two is the new one: by the letters, so that nobody can tell from the place. */
const isNewFirst = (before: string, now: string) => now < before;
export const chooseText = (cases: readonly IRecountCase[], now: readonly IRecounted[]) => `THE EXAMPLES\n${now.map(n => {
	const had = cases.find(c => c.id === n.id)!;
	const [a, b] = isNewFirst(had.text, n.text) ? [n.text, had.text] : [had.text, n.text];
	return `${n.id} (for the point: ${oneLine(had.point, 300)})\n   A: ${a}\n   B: ${b}`;
}).join('\n')}`;

/** Those of the new ones that he has worked out too. Undefined: the reply cannot be read. */
export function readChosen(reply: string, cases: readonly IRecountCase[], now: readonly IRecounted[]): readonly IRecounted[] | undefined {
	const json = roleJsonIn(reply);
	if (json?.cases === undefined) {
		return undefined;
	}
	const chosen = new Map(saidObjects(json.cases, 'case').map(o => [/\d+\.\d+/.exec(said(o.case))?.[0], said(o.is).trim().toUpperCase()] as const));
	return now.filter(n => chosen.get(n.id) === (isNewFirst(cases.find(c => c.id === n.id)!.text, n.text) ? 'A' : 'B'));
}

export const recountedWhy = (now: IRecounted) => `The list had a slip here. ${now.words ? `By the words "${oneLine(now.words, 200)}"` : 'Worked out anew'}: ${oneLine(now.steps, 400)}. The case says now: ${oneLine(now.text, 400)}`;
