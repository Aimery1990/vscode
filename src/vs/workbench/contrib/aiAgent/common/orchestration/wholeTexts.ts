/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { SAID_LAST } from './failureText.js';
import { escapeRegExpCharacters } from '../../../../../base/common/strings.js';
import { IJob } from './jobModel.js';
import { oneLine } from './textParts.js';

/*
 * UI-254: the name of a check, and of a requirement, was cut when it was made and ends in "...". All of it is saved in the
 * result of the same check, and in the words of the user. Here a text that has the cut one gets the whole one.
 */

const CUT = /\.\.\.$/;
/** So begins the name of a check about something wrong that was in no list. */
const HEAD = /^(?:This does not happen|Also found): /;
/** How the result of the second look repeats what the first one found. */
const REPEATED = /^It was wrong \(([^]*)\)\. Something was changed after that/;
/** The end of a sentence says nothing when two texts are compared. */
const withoutEnd = (t: string) => t.replace(/[.\s\u3002]+$/, '');

export const isCut = (text: string | undefined) => !!text && CUT.test(text);

/** All of what was cut; undefined: `from` is another text. */
function wholeOf(cut: string, from: string | undefined): string | undefined {
	const head = HEAD.exec(cut)?.[0] ?? '';
	const begins = withoutEnd(cut.slice(head.length).replace(CUT, ''));
	const text = oneLine(from ?? '');
	const said = REPEATED.exec(text)?.[1] ?? text;
	return begins && said.startsWith(begins) && !isCut(said) ? head + said : undefined;
}

/** Gives a text of the job with everything whole that was cut in it. Reads the job at the first text that has something cut. */
export function wholeTexts(job: IJob): (text: string) => string {
	let known: { readonly cut: string; readonly whole: string }[] | undefined;
	const read = () => {
		const all: { readonly cut: string; readonly whole: string }[] = [];
		for (const step of job.tasks.flatMap(t => t.steps)) {
			for (const { id, what } of step.cases.filter(c => isCut(c.what))) {
				const found = step.attempts.flatMap(a => a.check.filter(r => r.id === id)).map(r => wholeOf(what, r.why)).find(x => x !== undefined);
				if (found !== undefined) {
					all.push({ cut: what, whole: found });
				}
			}
		}
		for (const { title, quote } of job.requirements) {
			const found = isCut(title) ? wholeOf(title, quote) : undefined;
			if (found !== undefined) {
				all.push({ cut: title, whole: found });
			}
		}
		return all;
	};
	return text => {
		if (!text.includes('...')) {
			return text;
		}
		return (known ??= read()).reduce((t, { cut, whole }) => t.includes(cut) ? saidOnce(t.replaceAll(cut, whole), withoutEnd(whole.replace(HEAD, ''))) : t, text);
	};
}

/** "X: it did not pass (X)", "X: X": the reason was the same text, whole. */
function saidOnce(text: string, said: string): string {
	const again = escapeRegExpCharacters(said);
	return text.replace(new RegExp(` \\(${again}[.\\s\\u3002]*\\)`, 'g'), '').replace(new RegExp(`(${again}[.\\s\\u3002]*): ${again}`, 'g'), '$1');
}

/** The reason of a result without what stands in the name of the check already. Empty: it says nothing else. */
export function reasonBeside(what: string, why: string): string {
	const said = withoutEnd(oneLine(what).replace(HEAD, ''));
	return said && withoutEnd(oneLine(why)) === said ? '' : saidOnce(why, said);
}

/**
 * UI-256: the answer of a run that failed begins with what failed. Where the error (`said`) stands above it with the same
 * words, only what comes after them is shown: what the AI said last. Empty: there is nothing else.
 */
export function withoutError(answer: string, said: string): string {
	const at = answer.indexOf(`\n${SAID_LAST}\n`);
	const head = (at < 0 ? answer : answer.slice(0, at)).trim();
	return head && said.startsWith(head) ? at < 0 ? '' : answer.slice(at + 1) : answer;
}
