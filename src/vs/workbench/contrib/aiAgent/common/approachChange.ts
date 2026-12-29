/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { MAX_REPLANS_PER_ITEM, PLAN_ROUNDS } from './intentPlan.js';

/*
 * CI-247: a run whose calls bring nothing new changes its approach and goes on (it is not ended).
 *
 * A stall is NO_PROGRESS_STALL_AFTER calls in a row with nothing new (repeatFileReads.ts). Each stall uses up one
 * change of approach. Without a real change in between, the number of stalls is limited:
 * - with a plan: an item has PLAN_ROUNDS rounds of MAX_REPLANS_PER_ITEM changes; the stall after the first round sets it
 *   aside (or starts its second round at once when it is the only item left), the stall after the second round ends it.
 *   So at most 5 stalls per item, 15 for a plan of 3 items;
 * - without a plan: MAX_CHANGES_WITHOUT_PLAN changes, the 5th stall ends the run.
 * A call that gives a file a new content (fileProgress.ts) starts these counts again for the item it belongs to: a long
 * item that really moves does not use them up. MAX_STALLS_PER_ITEM is never given back: that stall of an item (of the
 * run, without a plan) is its last one whatever was changed in between, so at most 60 stalls for a plan of 3 items.
 * CI-249: a plan has up to MAX_RUN_PIECES items, so at most 50 stalls when nothing really changes; the pieces of a split go
 * on with the stalls of their item. A real change of a ticket or template counts like one of a file.
 * After the last one the tools are turned off and the model writes an answer that says what was not done.
 *
 * AI-89 (the user's decision): the program only notices and asks, the AI decides. So One AI gets no order any more: it is
 * asked what its last calls brought and what the next one will bring, and with an answer it goes on, with the same call too.
 * Where it would end, another look of the same model says whether the work still gets further (getsFurther.ts): only a no is
 * the end, else it is asked and looked at again at the next stall.
 */

/** Changes of approach of a run without a plan before it ends (the same number as one item of a plan has). */
export const MAX_CHANGES_WITHOUT_PLAN = PLAN_ROUNDS * MAX_REPLANS_PER_ITEM;

/** Answers of an ended run that may still be sent back (a JSON answer that does not match), so the end is finite too. */
export const MAX_RETRIES_AFTER_END = 2;

/** What a change of approach may say when the re-plan call failed or gave none. */
export const GENERIC_APPROACH = 'Use what was already read and take the next step that is still missing, in another way than before.';

/** The repeated calls as lines for the model (empty without any). */
export function repeatedCallsText(repeated: readonly string[] | undefined): string {
	return repeated?.length ? `\nThese calls were repeated and brought nothing new:\n${repeated.map(r => `- ${r}`).join('\n')}\nIf you no longer have the whole text of an earlier read, you may read it once more.` : '';
}

/** The change of approach of a run without a plan. */
export function changeWithoutPlanMessage(repeated: readonly string[]): string {
	return `CHANGE YOUR APPROACH: your last calls brought nothing new. Go on with the task in another way: use what you already have and take the next step that is still missing. Do not repeat these calls.${repeatedCallsText(repeated)}`;
}

/** AI-89: the same as a question. Whoever is asked decides: nothing is forbidden. */
export function whatDoTheyBringMessage(repeated: readonly string[]): string {
	return [
		'AnyAgent asks, because these calls brought nothing new:',
		...repeated.map(r => `- ${r}`),
		'Write the answer as text at the beginning of your next reply, in two or three lines, and make your next call in the same reply:',
		'1. What did they show you that you did not know before?',
		'2. What do you do next, and what will that show that they did not?',
		'With an answer to 2 go on; the same call runs too. Without one, write down what could not be seen or done, and go on with the next step of the task.'
	].join('\n');
}

/** Why, in a few words, for whoever follows the work (UI-250). */
export const NOTHING_NEW = 'The last calls brought nothing new';

/** The notice of a change of approach without a plan (with a plan the chain shows it). */
export function changedApproachNotice(n: number): string {
	return `${NOTHING_NEW}, so the AI was told to change its approach and go on (change ${n}).`;
}

/** AI-89: the notice when it was only asked. */
export function askedNotice(n: number): string {
	return `${NOTHING_NEW}, so AnyAgent asked the AI what the next one will bring (question ${n}). The AI decides and goes on.`;
}

/** What the model is told when nothing is left to try (`notDone`: the items, each with why). */
export function nothingLeftToTryMessage(notDone: readonly string[], wasAsked?: boolean): string {
	const why = wasAsked ? 'your last calls brought nothing new, also after you were asked several times what the next one would bring' : 'every change of approach was used and the work still did not get further';
	return `Your tools are now turned off: ${why}.${notDone.length ? `\nNot finished:\n${notDone.map(x => `- ${x}`).join('\n')}` : ''}\nWrite your final answer now: what was done, what was not done and why. Do not say that the request is complete.`;
}

export const NOTHING_LEFT_TO_TRY_NOTICE = 'The AI tried every change of approach and still got no further, so its tools were turned off and it writes what was done and what was not.';

/** AI-89: the same of one that was only asked. Its answer says it too, where it failed. */
export const STOPPED_REPEATING = 'AnyAgent stopped the AI: its last calls only repeated what was there before. It was asked several times what the next one would bring, and another AI that read these calls found nothing new in them either.';

/** The part under the answer of such a run (always there, whatever the model wrote). */
export function notFinishedText(notDone: readonly string[]): string {
	return `Not finished:\n${(notDone.length ? notDone : ['the task: no progress after every change of approach']).map((x, i) => `${i + 1}. ${x}`).join('\n')}`;
}

/** An answer (or a call that ends the run) that came while items are still set aside. */
export const ASIDE_ITEMS_LEFT = 'Not yet: an item that was set aside is still to be finished.';
