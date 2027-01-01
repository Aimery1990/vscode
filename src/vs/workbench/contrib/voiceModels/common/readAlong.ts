/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * Read along (CI-333): a sentence is played, the person reads it into the microphone, and the words that were heard are
 * compared like a dictation answer. Shared with AnyAgent Web (scripts/make-shared-rules.mjs there). Pure: no I/O.
 */

/** Results are kept beside the dictation answers, under the unit's key with this in front. */
export const READING_PREFIX = 'read:';

export function readingKey(unitKey: string): string {
	return READING_PREFIX + unitKey;
}

/** How often the loudness of the microphone is looked at. */
export const READING_STEP_SECONDS = 0.1;

/** Loudness in dB of a piece of sound (-100: silence). */
export function loudness(samples: ArrayLike<number>): number {
	let sum = 0;
	for (let i = 0; i < samples.length; i++) {
		sum += samples[i] * samples[i];
	}
	return 10 * Math.log10(sum / Math.max(1, samples.length) + 1e-10);
}

const QUIET_AFTER_SECONDS = 1.5;
const NOTHING_SAID_SECONDS = 8;

/**
 * Whether the recording ends by itself: the person spoke and has been quiet for a moment, said nothing for long, or
 * takes far longer than the sentence. `levels`: one loudness per step since the start. Speech is what is clearly louder
 * than the quietest moments, so it works in a bus too; where it does not, the person presses Stop. Nothing but digital
 * silence: the loudness is not known (a browser may refuse to measure it), only the longest time counts.
 */
export function isReadingOver(levels: readonly number[], sentenceSeconds: number): boolean {
	const seconds = levels.length * READING_STEP_SECONDS;
	if (seconds >= Math.max(10, sentenceSeconds * 3 + 5)) {
		return true;
	}
	const sorted = [...levels].filter(l => l > -99).sort((a, b) => a - b);
	const floor = sorted[Math.min(3, Math.floor(sorted.length * 0.1))] ?? -100;
	const isSpeech = (l: number) => l > Math.max(floor + 10, -55);
	const spoken = levels.filter(isSpeech).length * READING_STEP_SECONDS;
	if (spoken < 0.3) {
		return sorted.length > 0 && seconds >= NOTHING_SAID_SECONDS;
	}
	return levels.slice(-Math.round(QUIET_AFTER_SECONDS / READING_STEP_SECONDS)).every(l => !isSpeech(l));
}
