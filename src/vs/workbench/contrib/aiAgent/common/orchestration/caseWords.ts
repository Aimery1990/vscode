/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { plain } from './jobGraph.js';
import { CaseResult } from './jobModel.js';

/*
 * AI-86: how a case and what came out of it are said to the user, on the card, in the answer and in the error alike: what
 * nobody saw is never said in words that read like something that was found, and nothing is said twice.
 */

/** A fault without a case of its own, in the words the user reads. */
export const ALSO_FOUND = 'Also found: ';
/** ... and in the words of whoever tries it. Older runs have it so in the job, too. */
export const NOT_THIS = 'This does not happen: ';
/** What is wrong, when the words of a case are about a fault without a case of its own. */
export const faultIn = (words: string) => [ALSO_FOUND, NOT_THIS].flatMap(h => words.startsWith(h) ? [words.slice(h.length)] : []).at(0);
export const NOT_SHOWN = 'The check has nothing that shows this';
export const MAYBE_WRONG = 'The check thinks this is wrong, but it did not see it happen';
export const SAYS_NOTHING = 'The check did not say anything about this';
export const DISAGREE = 'One AI calls it right, another one does not';
const IT_WAS = 'It was wrong';
export const WAS_WRONG = `${IT_WAS} before the last changes`;
const ONLY_SUSPECTED = 'the check only suspects this, it did not see it happen';

const TO = String.raw`(?:\s*[-\u2013]\s*\d+)?`;
const FILE = String.raw`(?:[\w.-]*[/\\])*([\w.-]*\w\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kts?|swift|cs|cpp|cc|hp?p?|php|vue|svelte|s?css|html?|sh))`;
/** The path, its name, and the lines in it. "fizz.py, line 5" is none: that can be what the program prints there. */
const PLACE = String.raw`${FILE}:\d+(?::\d+)?${TO}(?:\s*\u884c)?`;
/** In a bracket of its own a word says it, too. */
const PLACE_BESIDE = String.raw`${FILE}(?::\d+(?::\d+)?${TO}|,?\s*(?:\b(?:lines?|L)\s*|\u7b2c\s*)\d+${TO})(?:\s*\u884c)?`;
/** "entityEditor 15821-15825" */
const NAMED_PLACE = String.raw`\w*[a-z][A-Z]\w*[\s:]+\d{3,}\s*[-\u2013]\s*\d{3,}`;
/** A bracket with nothing but places in it. */
const ONLY_PLACES = new RegExp(String.raw`\s*[(\uff08]\s*(?:(?:see|in|at)\s+)?(?:${PLACE_BESIDE}|${NAMED_PLACE})(?:\s*(?:[,;/\u3001\uff0c\uff1b]|\band\b)\s*(?:${PLACE_BESIDE}|${NAMED_PLACE}|\d+${TO}))*\s*[)\uff09]`, 'g');
/** Without the places in the code, only with the names of the files: lines say nothing to the user, and stand in the original error. */
export const withoutPlaces = (text: string) => text.replace(ONLY_PLACES, '').replace(new RegExp(PLACE, 'g'), '$1').trim() || text;

function whyOf(got: CaseResult, text: string, why: string | undefined): string | undefined {
	const said = (why?.trim() ?? '').replace(`${NOT_SHOWN}. `, '');
	if (!said || got !== 'fail' && (said === NOT_SHOWN || said === SAYS_NOTHING) || plain(text).includes(plain(said))) {
		return undefined;
	}
	// (never in words that read like something that was found)
	const [is, thought] = said.startsWith(MAYBE_WRONG) ? [true, said.slice(MAYBE_WRONG.length).replace(/^:\s*/, '')] : [false, ''];
	return !is ? said : !thought || plain(text).includes(plain(thought)) ? ONLY_SUSPECTED : `the check did not see this happen, it only suspects: ${thought}`;
}

/** `got`: how it ended. No reason: it was just not tried, or the case says it already. A fault is said in the words of whoever found it. */
export function caseInWords(what: string, got: CaseResult, why: string | undefined): { readonly text: string; readonly why?: string } {
	const fault = faultIn(what);
	if (fault !== undefined && got === 'fail') {
		// (its newest words say all of it: the first ones can be about something else. A run from before has only "It still ticks" there)
		const said = why?.trim() ?? '';
		const isWhole = what.startsWith(ALSO_FOUND) || plain(said).includes(plain(fault.replace(/\.\.\.$/, '')));
		return said && isWhole ? { text: said } : { text: fault, ...(said && !plain(fault).includes(plain(said)) ? { why: said } : {}) };
	}
	const isSeen = got === 'pass' || !!why && [IT_WAS, DISAGREE].some(h => why.startsWith(h));
	const said = fault === undefined || isSeen ? whyOf(got, fault ?? what, why) : ONLY_SUSPECTED;
	return { text: fault ?? what, ...(said ? { why: said } : {}) };
}
