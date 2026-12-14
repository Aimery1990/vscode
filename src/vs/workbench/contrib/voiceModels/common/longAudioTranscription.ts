/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { ITimeRange } from './subtitles.js';
import { ITranscribeResult } from './voiceModel.js';
import { detectSpeechRegions, encodeWav16, planChunks, sliceSamples } from './wavAudio.js';

/**
 * Long voice recordings (UI-121). Speech-to-text APIs take a few minutes of audio per request at most
 * (Qwen3 ASR Flash: about 3 minutes / 10 MB), so a long recording is decoded, cut into parts of at most a minute
 * (at a pause where there is one), each part is sent as a 16 kHz mono WAV, and the texts are joined in order.
 */

/** Recordings up to this length are sent in one request, as recorded. */
export const SINGLE_REQUEST_MAX_SECONDS = 90;
/** Larger recordings are split whatever their length (the base64 body of 7 MB is about 9.4 MB). */
export const SINGLE_REQUEST_MAX_BYTES = 7 * 1024 * 1024;
/** Smaller recordings are certainly shorter than {@link SINGLE_REQUEST_MAX_SECONDS} (14 kbps or more), so they are not decoded. */
export const SURELY_SHORT_BYTES = 150 * 1024;
/** Longest part sent in one request. */
export const SEGMENT_MAX_SECONDS = 60;

/** True when a recording of this length and size must be split into parts. */
export function needsSegmentedTranscription(durationSeconds: number, byteSize: number): boolean {
	return durationSeconds > SINGLE_REQUEST_MAX_SECONDS || byteSize > SINGLE_REQUEST_MAX_BYTES;
}

/** Parts of at most `maxSeconds`, cut in a pause near the end of each window where there is one. */
export function planTranscriptionSegments(samples: Float32Array, sampleRate: number, maxSeconds = SEGMENT_MAX_SECONDS): ITimeRange[] {
	const duration = samples.length / sampleRate;
	if (duration <= 0) {
		return [];
	}
	const speech = detectSpeechRegions(samples, sampleRate);
	return planChunks(duration, speech, maxSeconds);
}

/** Chinese, Japanese and full-width characters: no space between two parts that meet at one of them. */
const NO_SPACE_EDGE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/u;

/** Joins the texts of the parts in order: no separator next to CJK text, a space otherwise. Empty parts are skipped. */
export function joinTranscriptParts(parts: readonly string[]): string {
	let out = '';
	for (const raw of parts) {
		const text = (raw || '').trim();
		if (!text) {
			continue;
		}
		if (!out) {
			out = text;
			continue;
		}
		const glue = NO_SPACE_EDGE.test(out.slice(-1)) || NO_SPACE_EDGE.test(text[0]) ? '' : ' ';
		out += glue + text;
	}
	return out;
}

/** `m:ss` of a time in seconds. */
export function formatPartTime(seconds: number): string {
	const s = Math.max(0, Math.round(seconds));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export interface IFailedTranscriptionPart {
	/** 1-based part number. */
	readonly part: number;
	readonly range: ITimeRange;
	readonly error: string;
}

/** A plain sentence naming the parts that could not be transcribed, e.g. "Part 3 of 5 (2:00-3:00) could not be transcribed: HTTP 500." */
export function describeFailedParts(failed: readonly IFailedTranscriptionPart[], total: number): string {
	if (failed.length === 0) {
		return '';
	}
	const reason = failed[0].error.replace(/\.+$/, '');
	if (failed.length === total) {
		return total === 1 ? `The recording could not be transcribed: ${reason}.` : `None of the ${total} parts could be transcribed: ${reason}.`;
	}
	const times = failed.map(f => `${formatPartTime(f.range.start)}-${formatPartTime(f.range.end)}`).join(', ');
	const which = failed.length === 1 ? `Part ${failed[0].part}` : `Parts ${failed.map(f => f.part).join(', ')}`;
	return `${which} of ${total} (${times}) could not be transcribed: ${reason}. The rest was transcribed.`;
}

export interface ISegmentedTranscriptionOptions {
	/** Called before each part starts (`done` parts finished of `total`) and once more when all are done. */
	readonly onProgress?: (done: number, total: number) => void;
	readonly token?: CancellationToken;
	/** Extra tries of a failed part (default 1, for a passing network or rate-limit error). */
	readonly retries?: number;
}

/** Result of a split transcription: the joined text of the parts that worked and, when some failed, which ones. */
export interface ISegmentedTranscriptionResult extends ITranscribeResult {
	readonly segmentCount: number;
	readonly failedSegments: readonly number[];
}

/**
 * Transcribes `ranges` of `samples` one by one through `transcribeClip` (a 16 kHz mono WAV per part) and joins the
 * texts in order. A failed part never drops the text of the others: the result has the good text plus an error naming
 * the failed parts.
 */
export async function transcribeSegments(
	samples: Float32Array,
	sampleRate: number,
	ranges: readonly ITimeRange[],
	transcribeClip: (wav: Blob, part: number, total: number) => Promise<ITranscribeResult>,
	options: ISegmentedTranscriptionOptions = {}
): Promise<ISegmentedTranscriptionResult> {
	const total = ranges.length;
	const token = options.token ?? CancellationToken.None;
	const retries = Math.max(0, options.retries ?? 1);
	const texts: string[] = [];
	const failed: IFailedTranscriptionPart[] = [];
	let modelUsed: string | undefined;
	for (let i = 0; i < total; i++) {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		options.onProgress?.(i, total);
		const range = ranges[i];
		const wav = encodeWav16(sliceSamples(samples, sampleRate, range), sampleRate);
		const blob = new Blob([wav.buffer as ArrayBuffer], { type: 'audio/wav' });
		let res: ITranscribeResult | undefined;
		for (let attempt = 0; attempt <= retries; attempt++) {
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			try {
				res = await transcribeClip(blob, i + 1, total);
			} catch (err) {
				if (err instanceof CancellationError || token.isCancellationRequested) {
					throw new CancellationError();
				}
				res = { text: '', error: (err as Error)?.message || String(err) };
			}
			if (!res.error) {
				break;
			}
		}
		modelUsed ??= res?.modelUsed;
		if (res?.error) {
			failed.push({ part: i + 1, range, error: res.error });
			texts.push('');
		} else {
			texts.push(res?.text || '');
		}
	}
	options.onProgress?.(total, total);
	const error = describeFailedParts(failed, total);
	return {
		text: joinTranscriptParts(texts),
		...(error ? { error } : {}),
		durationSeconds: samples.length / sampleRate,
		modelUsed,
		segmentCount: total,
		failedSegments: failed.map(f => f.part)
	};
}
