/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-224 (ANYAG-0964): the pure rules of the voice input of multi-line text boxes (Text Area cards, Description,
 * prompts, AI Agent goal / rules): where the spoken text goes, the recording clock and the plain error lines.
 * The control itself is textAreaVoiceInput.ts (browser).
 */

/** Longest recording, in seconds (the same limit as the Agent Central mic). */
export const VOICE_INPUT_MAX_SECONDS = 300;

/** Tooltip of the mic button of every multi-line box. */
export const VOICE_INPUT_TITLE = 'Voice input';

/** "0:07 / 5:00" */
export function voiceInputClock(seconds: number, max = VOICE_INPUT_MAX_SECONDS): string {
	const f = (s: number) => {
		const v = Math.max(0, Math.floor(s));
		return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`;
	};
	return `${f(seconds)} / ${f(max)}`;
}

/** A place in the box: the caret (start = end) or a selection that the spoken text replaces. */
export interface IDictationCaret {
	readonly start: number;
	readonly end: number;
}

/** What an earlier try put into the box (a Retry replaces it instead of adding the text twice). */
export interface IDictationInserted {
	readonly start: number;
	readonly text: string;
}

export interface IDictationResult {
	readonly value: string;
	/** where the inserted text starts and what was inserted (with the separating spaces / new line) */
	readonly inserted: IDictationInserted;
	/** caret after the inserted text */
	readonly caret: number;
}

/**
 * Puts `spoken` into `value`:
 * - at the caret (a selection is replaced), with a space before / after it when it would touch a word;
 * - without a caret (the box was never clicked): at the end, on a new line when the box already has text;
 * - when `previous` (an earlier try of the same recording) is still in the box unchanged, in its place.
 */
export function insertDictation(value: string, caret: IDictationCaret | undefined, spoken: string, previous?: IDictationInserted): IDictationResult {
	const text = spoken.trim();
	const existing = value ?? '';
	let start: number;
	let end: number;
	let atEnd = false;
	if (previous && previous.start >= 0 && existing.slice(previous.start, previous.start + previous.text.length) === previous.text) {
		start = previous.start;
		end = previous.start + previous.text.length;
	} else if (caret) {
		start = Math.min(Math.max(0, caret.start), existing.length);
		end = Math.min(Math.max(0, caret.end), existing.length);
		if (start > end) {
			[start, end] = [end, start];
		}
	} else {
		start = end = existing.length;
		atEnd = true;
	}
	const before = existing.slice(0, start);
	const after = existing.slice(end);
	let insert = text;
	if (before && !/\s$/.test(before)) {
		insert = (atEnd ? '\n' : ' ') + insert;
	}
	if (after && !/^\s/.test(after)) {
		insert = insert + ' ';
	}
	return { value: before + insert + after, inserted: { start, text: insert }, caret: start + insert.length };
}

export type VoiceInputProblem = 'noModel' | 'noKey' | 'failed' | 'noSpeech' | 'microphone';

/** No voice model is set (the text the voice service returns then starts with it). */
export const NO_VOICE_MODEL_ERROR_PREFIX = 'No voice model configured';

/** Whether a raw transcription error means that no voice model is set. */
export function isNoVoiceModelError(raw: string | undefined): boolean {
	return !!raw && raw.startsWith(NO_VOICE_MODEL_ERROR_PREFIX);
}

/** Whether a raw transcription error means that the voice model has no API key. */
export function isMissingVoiceKeyError(raw: string | undefined): boolean {
	return !!raw && /missing api key/i.test(raw);
}

/** The plain first sentence of a problem (the original error is shown under it). */
export function voiceInputProblemText(problem: VoiceInputProblem): string {
	switch (problem) {
		case 'noModel': return 'No voice model is set, so the recording cannot be turned into text. Choose one in Settings > Voice & Audio Models.';
		case 'noKey': return 'The voice model has no API key, so the recording cannot be turned into text. Add one in Settings > Voice & Audio Models.';
		case 'noSpeech': return 'No speech was heard in the recording.';
		case 'microphone': return 'The microphone could not be used.';
		default: return 'The recording could not be turned into text. It is kept: press Retry to try again.';
	}
}
