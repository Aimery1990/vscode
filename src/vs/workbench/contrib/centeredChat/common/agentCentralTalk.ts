/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-339 (ANYAG-1343): talking with Agent Central: every sentence goes out by itself, also while the AI works. This file
 * has what is done with a sentence and the words the AI gets; the microphone is in voiceModels/browser/speechSentences.ts.
 */

/** What the user says to stop the work. Only a sentence that is nothing else counts: "stop at the second page" is a request. */
// allow-any-unicode-next-line
const STOP_WORDS = new Set(['stop', 'stop it', 'stop now', '停', '停下', '停下来', '停止', '停一下', '先停', '先停一下', '别做了', '不要做了']);

/** The words of a sentence without the punctuation the speech recognition puts around them. */
function bare(text: string): string {
	return text.toLowerCase().replace(/[\p{P}\p{S}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

/** Sounds people make while they think. */
// allow-any-unicode-next-line
const THINKING_SOUNDS = /^(?:u+m+|u+h+|h+m+|e+r+|m+|嗯+|呃+|额+|唔+|啊+|哦+)$/;

/** Whether the speech recognition really gave words: it writes "..." or nothing for a noise. "Um" alone is none either (CI-343). */
export function hasWords(text: string): boolean {
	return bare(text).split(' ').some(w => w && !THINKING_SOUNDS.test(w));
}

/**
 * CI-343: the text that tells the language of an answer while he talks: a name alone ("Traygon") says nothing about it, then
 * the newest sentence before it that does.
 */
export function spokenLanguageText(said: string, before: readonly string[]): string {
	const tells = (t: string) => /[\u3400-\u9fff]/.test(t) || bare(t).split(' ').length >= 3;
	return tells(said) ? said : before.findLast(tells) ?? said;
}

/** Whether a sentence says nothing but to stop. */
export function isStopWord(text: string): boolean {
	return STOP_WORDS.has(bare(text));
}

/** What the AI reads when the user says something while it works. */
export function saidWhileWorking(text: string): string {
	return `The user says this while you work: "${text}"\nIt counts from now on. Where it differs from what was asked before, it replaces that; everything else that was asked still has to be done. It answers no permission question.`;
}

/** The request with what was added to it, for a check that compares the answer with it. */
export function withAddedWords(request: string, added: readonly string[]): string {
	return added.length ? `${request}\n\nThe user added this while the work was going on. Where it differs from the words above, it counts:\n${added.map(a => `- ${a}`).join('\n')}` : request;
}

/** The answers that were complete when the user said something more: they stay, and a check has to read them with the last one. */
export class EarlierAnswers {
	private texts: string[] = [];

	add(text: string | undefined): void {
		if (text?.trim()) {
			this.texts.push(text.trim());
		}
	}

	/** All of them and the last one. */
	with(last: string): string {
		return last.trim() ? [...this.texts, last].join('\n\n') : last;
	}

	/** The AI was told to write this once more without what was wrong: it is not held against the next answer again. */
	drop(isWrong: (text: string) => boolean): void {
		this.texts = this.texts.filter(t => !isWrong(t));
	}
}

/** CI-345: what the AI hears when it wants to end although it did nothing on the page since the user spoke: it had said "it is playing now". */
export const NOTHING_DONE_YET = 'You did no step on the page since he said this: nothing was clicked, typed or opened. If he asked for something to be done, do it now with the tools, and say that it is done only after it was. If he only asked a question, or his sentence is not complete yet, give your answer again and do not say that anything was done.';

/** Under an answer without any step on the page, whatever the AI says. */
export const NOTHING_DONE_TEXT = 'Nothing was clicked, typed or opened on the page for this answer.';

/** Under an answer that changed more than a web page. */
export const NOT_CHECKED_TEXT = 'This was not checked a second time, because you were talking with the AI. Type the request to have the result checked.';

/** Whether the calls of an answer changed something besides a web page, or ran a command. */
export function workNotChecked(calls: { readonly changedNames?: readonly string[]; readonly ran?: number }): boolean {
	return !!calls.ran || !!calls.changedNames?.some(n => !n.startsWith('anyagent_web_'));
}

/** A sentence the AI got while it worked, as the chat keeps it. */
export interface ISaidWhileWorking {
	readonly text: string;
	/** "15:20" */
	readonly time: string;
}

/** Where a sentence stands in the text of the answer: after what the AI had done when it heard it. It is readable where the text is shown as it is (the phone). */
export function saidBlock(said: ISaidWhileWorking): string {
	return `> **You, ${said.time}:** ${said.text.replace(/\s+/g, ' ')}`;
}

/** The parts of an answer: what the AI wrote, and the sentences between. Only sentences that were really said count: the AI may write such a line itself. */
export function splitAtSaid(text: string, said: readonly ISaidWhileWorking[]): (string | ISaidWhileWorking)[] {
	const parts: (string | ISaidWhileWorking)[] = [];
	let rest = text;
	for (const s of said) {
		const block = saidBlock(s);
		const at = `\n${rest}\n`.indexOf(`\n${block}\n`);
		if (at >= 0) {
			parts.push(rest.slice(0, at).trimEnd(), s);
			rest = rest.slice(at + block.length).trimStart();
		}
	}
	return [...parts, rest];
}
