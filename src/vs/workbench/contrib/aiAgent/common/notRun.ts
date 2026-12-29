/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-246 (ANYAG-1015): why a tool call of a run was not run, in one set of words for the live card, the saved steps,
 * Copy, Agent Central and AnyAgent Web. A repeated read that was skipped is no refusal ("Skipped (already read)"); "Not
 * allowed" is only for a call that was refused, and the reason says who or what stopped it.
 */

/**
 * skipped: the same read was already done in this run; user: the user said no; no_answer: a request ended with no answer;
 * setting: a permission or setting is off; protected: a protected location, and nobody could be asked; rule: a fixed rule
 * of AnyAgent (e.g. an agent cannot delete its own ticket); read_first (AI-07): it would replace or delete a file that is
 * not as the agent knows it: it looks at the file and goes on; part_first (AI-83): all of a check that takes long once more:
 * the agent is asked once whether the part it needs is enough; asked_first (AI-96): the same check of the very same code once
 * more: the agent is asked what is different this time.
 */
export type NotRunBy = 'skipped' | 'user' | 'no_answer' | 'setting' | 'protected' | 'rule' | 'read_first' | 'part_first' | 'asked_first';

export interface INotRun {
	readonly by: NotRunBy;
	/** no_answer: how long the request waited (seconds; 0: the setting says not to wait). */
	readonly sec?: number;
}

export const SKIPPED_READ_WORDS = 'Skipped (already read)';

/** The text the model gets for a skipped read starts with this (also in steps saved before CI-246). */
export const SKIPPED_READ_START = 'Not run again: you already ';

/** Why a "blocked" step was not run; a step saved before CI-246 has no reason, but a skipped read is known by its text. */
export function notRunOf(t: { readonly notRun?: INotRun; readonly text?: string }): INotRun | undefined {
	return t.notRun ?? (t.text?.startsWith(SKIPPED_READ_START) ? { by: 'skipped' } : undefined);
}

/** "No answer in 10 s" */
export function noAnswerWords(sec: number | undefined): string {
	return sec ? `No answer in ${sec} s` : 'No wait for an answer';
}

/** The words of a step that was not run, before its tool ("Skipped (already read)", "Not allowed (no answer in 10 s)"). */
export function notRunHead(n: INotRun | undefined): string {
	if (n?.by === 'skipped') {
		return SKIPPED_READ_WORDS;
	}
	if (n?.by === 'read_first') {
		return 'Not run yet (the AI looks at the file first)';
	}
	if (n?.by === 'part_first') {
		return 'Not run yet (first only the part that is needed)';
	}
	if (n?.by === 'asked_first') {
		return 'Not run yet (the code is the same as at an earlier run)';
	}
	const words = n?.by === 'no_answer' ? noAnswerWords(n.sec) : '';
	return words ? `Not allowed (${words.charAt(0).toLowerCase()}${words.slice(1)})` : 'Not allowed';
}

/** One sentence: who or what stopped the call (undefined: an old step that does not say). */
export function notRunReason(n: INotRun | undefined): string | undefined {
	switch (n?.by) {
		case 'skipped': return 'It was already read earlier in this run, so the earlier result is used.';
		case 'user': return 'You did not allow it.';
		case 'no_answer': return n.sec ? `Nobody answered the request in ${n.sec} s.` : 'The wait for an answer is set to 0 s in Settings, so you were not asked.';
		case 'setting': return 'A setting does not allow it.';
		case 'protected': return 'It needs a protected location, and you could not be asked.';
		case 'rule': return 'A fixed rule of AnyAgent does not allow it.';
		case 'read_first': return 'The file is not as the AI last saw it, or the AI has not seen all of it. It looks at the file first, so that no change of yours or of another task is lost.';
		case 'part_first': return 'This whole check takes long, and it ran before. The AI was asked to run only the part it needs. If it needs all of it, it sends the same command again, and it runs.';
		case 'asked_first': return 'The changed files are exactly as they were when this check ran before, so it would show the same. The AI was asked what is different this time. If it sends the same command again, it runs.';
		default: return undefined;
	}
}

/** The end of an Agent Central step row ("Running a command, not run: no answer in 10 s"). */
export function notRunRowReason(n: INotRun): string {
	switch (n.by) {
		case 'user': return 'not allowed by you';
		case 'no_answer': return n.sec ? `no answer in ${n.sec} s` : 'the wait for an answer is 0 s in Settings';
		case 'protected': return 'it needs a protected location';
		case 'setting': return 'a setting does not allow it';
		case 'read_first': return 'the AI looks at the file first';
		case 'part_first': return 'first only the part that is needed';
		case 'asked_first': return 'the code is the same as at an earlier run';
		default: return 'AnyAgent does not allow it';
	}
}
