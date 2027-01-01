/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * Pure helpers for timed subtitles (CI-45): segment validation / repair, parsing model output,
 * merging chunk results, snapping model timestamps to detected speech, and SRT / VTT / plain text export.
 */

/** One subtitle line. Times are in seconds from the start of the media. */
export interface ISubtitleSegment {
	readonly start: number;
	readonly end: number;
	readonly text: string;
}

/** Loudness of the audio over time: `db[i]` is the level of the frame starting at `start + i * frameSeconds`. */
export interface IAudioLevels {
	readonly start: number;
	readonly frameSeconds: number;
	readonly db: Float32Array;
}

/** A time range in seconds (speech region, chunk, ...). */
export interface ITimeRange {
	readonly start: number;
	readonly end: number;
}

/** The JSON document stored next to the media (ticket `attachments/subtitles_<field>.json`). */
export interface ISubtitleDocument {
	readonly version: 1;
	readonly mediaName: string;
	/** Absolute path (or `file://` URI) of the media the subtitles were extracted from, when known (CI-46). */
	readonly mediaPath?: string;
	readonly mediaSize?: number;
	readonly duration?: number;
	readonly provider: string;
	readonly model: string;
	readonly language?: string;
	readonly createdAt: number;
	readonly segments: ISubtitleSegment[];
}

/** How a provider / model produces timestamps. */
export type TimedTranscriptionStrategy =
	/** The API returns segment timestamps itself (OpenAI whisper-1 verbose_json, diarized_json, OpenAI-compatible servers). */
	| 'native'
	/** An audio-understanding LLM is asked for strict JSON `[{start,end,text}]`; times are then snapped to detected speech. */
	| 'llm-json'
	/** Text-only ASR: the audio is cut into utterances at pauses locally and each utterance is transcribed separately. */
	| 'utterances';

export interface ITimedTranscriptionPlan {
	readonly strategy: TimedTranscriptionStrategy;
	/** Longest audio sent in one request, in seconds. */
	readonly maxChunkSeconds: number;
	/** `native` only: the audio is cut at pauses, and the model's segments are cut and joined into sentences (CI-337). */
	readonly sentences?: boolean;
}

/** Chooses the timestamp strategy for a provider / model id. */
export function getTimedTranscriptionPlan(provider: string, modelId: string): ITimedTranscriptionPlan {
	const model = (modelId || '').toLowerCase();
	switch (provider) {
		case 'openai':
			if (model === 'whisper-1' || model.includes('diarize')) {
				// 25 MB upload limit; 16 kHz 16-bit mono WAV is 32 KB/s, so 10 minutes is ~19 MB.
				return { strategy: 'native', maxChunkSeconds: 600 };
			}
			// gpt-4o(-mini)-transcribe and newer text-only models do not return timestamps (25 MB per request).
			return { strategy: 'utterances', maxChunkSeconds: 30 };
		case 'custom':
			// An own server, mostly Whisper. It writes on in the style of its own text before, so once it leaves out
			// punctuation it does so to the end of the request, and its segments then begin and end anywhere (CI-337).
			return { strategy: 'native', maxChunkSeconds: 30, sentences: true };
		case 'aliyun':
			if (model.includes('asr')) {
				// qwen3-asr-flash(-us) returns text only (no timestamps in the US region). One request takes up to
				// 3 minutes / 10 MB of audio; pieces are kept far shorter so each holds a few sentences (CI-138).
				return { strategy: 'utterances', maxChunkSeconds: 30 };
			}
			return { strategy: 'llm-json', maxChunkSeconds: 120 };
		case 'gemini':
		default:
			return { strategy: 'llm-json', maxChunkSeconds: 120 };
	}
}

/** Prompt used for `llm-json` models. */
export function buildTimedTranscriptionPrompt(language?: string): string {
	const lang = language && language !== 'auto' ? ` The spoken language is "${language}".` : '';
	return 'Transcribe this audio into subtitles.' + lang
		+ ' Return ONLY a JSON array, no markdown, where each item is {"start": number, "end": number, "text": string}:'
		+ ' one item per sentence or short phrase (at most about 12 seconds each), start and end in seconds from the beginning of this audio clip,'
		+ ' text verbatim in the original spoken language with punctuation. Do not translate. Do not add commentary.';
}

const TIME_HMS = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:[.,]\d+)?)$/;

/** Parses seconds from a number, a numeric string, or `[hh:]mm:ss[.,ms]`. Returns undefined when not a time. */
export function parseTimestamp(value: unknown): number | undefined {
	if (typeof value === 'number') {
		return Number.isFinite(value) && value >= 0 ? value : undefined;
	}
	if (typeof value !== 'string') {
		return undefined;
	}
	const s = value.trim().replace(/s$/i, '');
	if (!s) {
		return undefined;
	}
	if (/^\d+(?:\.\d+)?$/.test(s)) {
		return Number(s);
	}
	const m = TIME_HMS.exec(s);
	if (!m) {
		return undefined;
	}
	const h = m[1] ? Number(m[1]) : 0;
	return h * 3600 + Number(m[2]) * 60 + Number(m[3].replace(',', '.'));
}

function readNumberField(obj: Record<string, unknown>, keys: readonly string[], msKeys: readonly string[]): number | undefined {
	for (const k of keys) {
		const v = parseTimestamp(obj[k]);
		if (v !== undefined) {
			return v;
		}
	}
	for (const k of msKeys) {
		const v = obj[k];
		if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
			return v / 1000;
		}
	}
	return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Collapses whitespace in a subtitle line. */
export function cleanSubtitleText(text: string): string {
	return text.replace(/\s+/g, ' ').trim();
}

/**
 * Validates and repairs a raw segment list: accepts `{start,end,text}` and common variants
 * (`begin`, `begin_time` / `end_time` in ms, `"00:01.5"` strings, `{segments: [...]}`), drops empty lines,
 * sorts by start, fills a missing / invalid end from the next start, removes overlaps and clamps to `duration`.
 */
export function normalizeSegments(raw: unknown, duration?: number): ISubtitleSegment[] {
	let list: unknown = raw;
	if (isRecord(list)) {
		list = list.segments ?? list.subtitles ?? list.sentences ?? list.items;
	}
	if (!Array.isArray(list)) {
		return [];
	}
	const maxT = typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : Number.POSITIVE_INFINITY;
	const items: { start: number; end: number | undefined; text: string }[] = [];
	for (const item of list) {
		if (!isRecord(item)) {
			continue;
		}
		const textRaw = item.text ?? item.sentence ?? item.content ?? item.transcript;
		const text = typeof textRaw === 'string' ? cleanSubtitleText(textRaw) : '';
		if (!text) {
			continue;
		}
		const start = readNumberField(item, ['start', 'begin', 'start_time', 'startTime', 'from'], ['begin_time', 'start_ms', 'startMs']);
		if (start === undefined) {
			continue;
		}
		const end = readNumberField(item, ['end', 'stop', 'end_time', 'endTime', 'to'], ['end_ms', 'endMs']);
		items.push({ start, end, text });
	}
	items.sort((a, b) => a.start - b.start);
	const out: ISubtitleSegment[] = [];
	for (let i = 0; i < items.length; i++) {
		const cur = items[i];
		const start = Math.min(cur.start, maxT);
		const next = items[i + 1];
		let end = cur.end;
		if (end === undefined || end <= start) {
			end = next && next.start > start ? next.start : start + estimateSpeechSeconds(cur.text);
		}
		if (next && end > next.start && next.start > start) {
			end = next.start;
		}
		end = Math.min(end, maxT);
		if (end <= start) {
			if (start >= maxT) {
				continue;
			}
			end = Math.min(maxT, start + 0.5);
		}
		out.push({ start: round3(start), end: round3(end), text: cur.text });
	}
	return out;
}

/** Rough speaking time of a text: ~15 characters per second, at least one second. */
export function estimateSpeechSeconds(text: string): number {
	return Math.max(1, text.length / 15);
}

function round3(n: number): number {
	return Math.round(n * 1000) / 1000;
}

/** Removes trailing commas before `]` / `}` (a common LLM JSON mistake). */
function repairJson(text: string): string {
	return text.replace(/,\s*([\]}])/g, '$1');
}

/**
 * Parses subtitle JSON returned by an LLM: strips code fences, cuts the outermost array (or object),
 * repairs trailing commas, then {@link normalizeSegments}. Returns undefined when nothing could be parsed.
 */
export function parseSubtitleJson(text: string, duration?: number): ISubtitleSegment[] | undefined {
	let body = (text || '').trim();
	const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(body);
	if (fence) {
		body = fence[1].trim();
	}
	const candidates: string[] = [body];
	const a0 = body.indexOf('[');
	const a1 = body.lastIndexOf(']');
	if (a0 >= 0 && a1 > a0) {
		candidates.push(body.slice(a0, a1 + 1));
	}
	const o0 = body.indexOf('{');
	const o1 = body.lastIndexOf('}');
	if (o0 >= 0 && o1 > o0) {
		candidates.push(body.slice(o0, o1 + 1));
	}
	for (const c of candidates) {
		for (const attempt of [c, repairJson(c)]) {
			try {
				const parsed: unknown = JSON.parse(attempt);
				const segs = normalizeSegments(parsed, duration);
				if (segs.length > 0) {
					return segs;
				}
			} catch {
				// try the next candidate
			}
		}
	}
	return undefined;
}

/** Shifts segments by `offset` seconds. */
export function offsetSegments(segments: readonly ISubtitleSegment[], offset: number): ISubtitleSegment[] {
	return segments.map(s => ({ start: round3(s.start + offset), end: round3(s.end + offset), text: s.text }));
}

/**
 * Merges per-chunk results (segment times relative to each chunk) into one timeline:
 * offsets every chunk, clamps segments to their chunk and removes overlaps across chunk borders.
 */
export function mergeChunkSegments(chunks: readonly { readonly range: ITimeRange; readonly segments: readonly ISubtitleSegment[] }[]): ISubtitleSegment[] {
	const all: ISubtitleSegment[] = [];
	for (const chunk of chunks) {
		const len = chunk.range.end - chunk.range.start;
		for (const s of chunk.segments) {
			const start = Math.max(0, Math.min(s.start, len));
			const end = Math.max(start, Math.min(s.end, len));
			if (end - start < 0.05 && start >= len) {
				continue;
			}
			all.push({ start: round3(chunk.range.start + start), end: round3(chunk.range.start + end), text: s.text });
		}
	}
	all.sort((a, b) => a.start - b.start);
	const out: ISubtitleSegment[] = [];
	for (const s of all) {
		const prev = out[out.length - 1];
		if (prev && prev.end > s.start) {
			out[out.length - 1] = { ...prev, end: Math.max(prev.start, s.start) };
		}
		out.push(s);
	}
	return out;
}

/**
 * Improves model-generated (`llm-json`) timestamps with locally detected speech regions:
 * if the model ran past the clip, times are rescaled to the last speech end; then every start / end
 * is snapped to the nearest speech onset / offset within `tolerance` seconds, keeping the order.
 */
export function snapSegmentsToSpeech(segments: readonly ISubtitleSegment[], speech: readonly ITimeRange[], clipDuration: number, tolerance = 0.8): ISubtitleSegment[] {
	if (segments.length === 0 || speech.length === 0) {
		return segments.slice();
	}
	const lastSpeechEnd = speech[speech.length - 1].end;
	const maxEnd = Math.max(...segments.map(s => s.end));
	const scale = maxEnd > clipDuration + 0.25 && maxEnd > 0 ? lastSpeechEnd / maxEnd : 1;
	const onsets = speech.map(r => r.start);
	const offsets = speech.map(r => r.end);
	const nearest = (points: readonly number[], t: number, min: number): number | undefined => {
		let best: number | undefined;
		let bestD = tolerance;
		for (const p of points) {
			if (p < min) {
				continue;
			}
			const d = Math.abs(p - t);
			if (d <= bestD) {
				best = p;
				bestD = d;
			}
		}
		return best;
	};
	const out: ISubtitleSegment[] = [];
	let floor = 0;
	for (const seg of segments) {
		const s0 = seg.start * scale;
		const e0 = seg.end * scale;
		const start = nearest(onsets, s0, floor) ?? Math.max(s0, floor);
		const endSnap = nearest(offsets, e0, start + 0.1);
		const end = Math.min(clipDuration, Math.max(start + 0.1, endSnap ?? e0));
		out.push({ start: round3(start), end: round3(end), text: seg.text });
		floor = end;
	}
	return out;
}

/** Splits text into sentences after `. ! ? ...` (and CJK sentence marks), keeping the punctuation. */
export function splitSentences(text: string): string[] {
	return cleanSubtitleText(text)
		.split(/(?<=[.!?\u2026\u3002\uFF01\uFF1F](?:["'\u201D\u00BB)\]]*))\s+(?=\S)|(?<=[\u3002\uFF01\uFF1F])/u)
		.map(s => s.trim())
		.filter(Boolean);
}

const SENTENCE_END = /[.!?\u2026\u3002\uFF01\uFF1F\uFF0E\u061F]["'\u201D\u2019\u00BB)\]\u300D\u300F\s]*$/u;
const CJK_EDGE = /[\u3000-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/u;

/** True when `text` ends a sentence (`. ! ? ...`, CJK full stop, question and exclamation marks, closing quotes / brackets after them). */
export function endsSentence(text: string): boolean {
	return SENTENCE_END.test(text.trim());
}

/** One transcribed piece of audio: its time range and the model's text. */
export interface ITranscribedPiece {
	readonly range: ITimeRange;
	readonly text: string;
}

/**
 * Joins a piece whose text stops in the middle of a sentence with the pieces after it, until the text ends a
 * sentence (CI-138), so no sentence is split over two subtitle lines. A piece with no text ends the join; a join
 * stops growing at `maxSeconds` (for models that write no punctuation at all).
 */
export function joinUnfinishedPieces(pieces: readonly ITranscribedPiece[], maxSeconds = 60): ITranscribedPiece[] {
	const out: ITranscribedPiece[] = [];
	let pending: ITranscribedPiece | undefined;
	for (const p of pieces) {
		const text = cleanSubtitleText(p.text);
		if (!text) {
			if (pending) {
				out.push(pending);
				pending = undefined;
			}
			continue;
		}
		const cur: ITranscribedPiece = pending
			? { range: { start: pending.range.start, end: p.range.end }, text: pending.text + (CJK_EDGE.test(pending.text.slice(-1)) || CJK_EDGE.test(text[0]) ? '' : ' ') + text }
			: { range: p.range, text };
		if (endsSentence(cur.text) || cur.range.end - cur.range.start >= maxSeconds) {
			out.push(cur);
			pending = undefined;
		} else {
			pending = cur;
		}
	}
	if (pending) {
		out.push(pending);
	}
	return out;
}

/** An example in each language: Whisper writes in the style of the text it is given before the audio (CI-337). */
const PUNCTUATED_EXAMPLES: readonly (readonly [codes: readonly string[], text: string])[] = [
	[['en', 'english'], 'Hello, everyone. Welcome back! How are you today? I am fine, thank you.'],
	// allow-any-unicode-next-line
	[['fr', 'french'], 'Bonjour à tous. Bienvenue ! Comment allez-vous ? Je vais bien, merci.'],
	// allow-any-unicode-next-line
	[['es', 'spanish'], 'Hola a todos. ¡Bienvenidos! ¿Cómo están? Estoy bien, gracias.'],
	[['de', 'german'], 'Hallo zusammen. Willkommen! Wie geht es Ihnen? Mir geht es gut, danke.'],
	[['it', 'italian'], 'Ciao a tutti. Benvenuti! Come state? Sto bene, grazie.'],
	// allow-any-unicode-next-line
	[['pt', 'portuguese'], 'Olá a todos. Bem-vindos! Como estão? Estou bem, obrigado.'],
	// allow-any-unicode-next-line
	[['zh', 'chinese'], '大家好。欢迎回来！你们今天好吗？我很好，谢谢。'],
	// allow-any-unicode-next-line
	[['ja', 'japanese'], '皆さん、こんにちは。お元気ですか？はい、元気です。'],
];

export function punctuatedExample(language: string | undefined): string | undefined {
	const code = (language || '').toLowerCase().split(/[-_]/)[0];
	return PUNCTUATED_EXAMPLES.find(([codes]) => codes.includes(code))?.[1];
}

/** About how many words of `text` stand in a stretch without the end of a sentence (the longest one). */
function longestRunOfWords(text: string): number {
	return Math.max(0, ...splitSentences(text).map(s => CJK_EDGE.test(s) ? s.length / 2 : s.split(' ').length));
}

/** True when a model left out the punctuation, at least in a long part of the text (CI-337). */
export function lacksPunctuation(text: string): boolean {
	const t = cleanSubtitleText(text);
	return longestRunOfWords(t) > 35 || (longestRunOfWords(t) >= 8 && !splitSentences(t).some(endsSentence));
}

/** Of two texts of the same audio: whether `again`, asked for with an example, is the better one. */
export function isBetterPunctuated(first: string, again: string, example: string): boolean {
	const words = (t: string) => cleanSubtitleText(t).length;
	return !cleanSubtitleText(again).includes(splitSentences(example)[0]) // the example came back as if it had been said
		&& words(again) >= words(first) * 0.8 && words(again) <= words(first) * 1.3 && longestRunOfWords(again) < longestRunOfWords(first);
}

/** A segment that goes on in the next one: no end of a sentence, no pause between them, and no heading before a new sentence. */
function goesOn(a: ITranscribedPiece, b: ITranscribedPiece): boolean {
	const isCapital = (word: string | undefined) => !!word && /^\p{Lu}/u.test(word);
	const last = a.text.split(' ').pop();
	return !endsSentence(a.text) && b.range.start - a.range.end < 1 && !(isCapital(b.text) && isCapital(last));
}

/**
 * One line per sentence from a model's own timed segments (CI-337): segments that stop in the middle of a sentence are
 * joined, those with several sentences are cut at the pauses. The model's times stay wherever a segment begins a sentence.
 */
export function sentencesOfSegments(segments: readonly ISubtitleSegment[], speech: readonly ITimeRange[], levels?: IAudioLevels, maxSeconds = 20): ISubtitleSegment[] {
	const joined: ITranscribedPiece[] = [];
	for (const s of segments) {
		const cur: ITranscribedPiece = { range: { start: s.start, end: s.end }, text: cleanSubtitleText(s.text) };
		const prev = joined[joined.length - 1];
		if (prev && goesOn(prev, cur) && cur.range.end - prev.range.start <= maxSeconds) {
			const glue = CJK_EDGE.test(prev.text.slice(-1)) || CJK_EDGE.test(cur.text[0]) ? '' : ' ';
			joined[joined.length - 1] = { range: { start: prev.range.start, end: cur.range.end }, text: prev.text + glue + cur.text };
		} else if (cur.text) {
			joined.push(cur);
		}
	}
	return joined.flatMap(p => distributeSentences(p.text, p.range, speech, undefined, levels));
}

/**
 * The pause nearest to `target` within [from, to]: among the `window`-second stretches whose middle lies in the
 * range, those at most `slackDb` louder than the quietest one count as pauses; returns the middle of the one
 * closest to `target`, or undefined when the range is empty. Between two sentences the voice drops even when the
 * pause is too short to count as silence.
 */
export function findPauseNear(levels: IAudioLevels, from: number, to: number, target: number, window = 0.06, slackDb = 3): number | undefined {
	const step = levels.frameSeconds;
	const n = Math.max(1, Math.round(window / step));
	const first = Math.max(0, Math.ceil((from - levels.start) / step - n / 2));
	const last = Math.min(levels.db.length - n, Math.floor((to - levels.start) / step - n / 2));
	if (!(step > 0) || last < first) {
		return undefined;
	}
	const avg = new Float32Array(last - first + 1);
	let sum = 0;
	for (let i = first; i < first + n; i++) {
		sum += levels.db[i];
	}
	avg[0] = sum / n;
	for (let i = first + 1; i <= last; i++) {
		sum += levels.db[i + n - 1] - levels.db[i - 1];
		avg[i - first] = sum / n;
	}
	const quietest = avg.reduce((m, v) => Math.min(m, v), Number.POSITIVE_INFINITY);
	let best: number | undefined;
	for (let k = 0; k < avg.length; k++) {
		if (avg[k] <= quietest + slackDb) {
			const t = levels.start + (first + k + n / 2) * step;
			if (best === undefined || Math.abs(t - target) < Math.abs(best - target)) {
				best = t;
			}
		}
	}
	return best === undefined ? undefined : round3(best);
}

/**
 * Splits one transcribed range into sentence segments. Sentence borders are placed by character share of the
 * speech time inside `range`, then moved to the nearest pause between speech regions (within `tolerance` s), so a
 * long utterance or a single long LLM segment becomes sentence-level subtitles with pause-accurate times.
 * With `levels` (CI-137) the border goes to the pause nearest the estimate within `tolerance` s, read from the
 * loudness itself, so short pauses that speech detection joins also count: a border by character share alone often
 * fell in the middle of a word, and a dictation stop there cut the sentence.
 */
export function distributeSentences(text: string, range: ITimeRange, speech: readonly ITimeRange[], tolerance = 1.2, levels?: IAudioLevels): ISubtitleSegment[] {
	const sentences = splitSentences(text);
	const regions = speech
		.map(r => ({ start: Math.max(r.start, range.start), end: Math.min(r.end, range.end) }))
		.filter(r => r.end > r.start);
	if (sentences.length <= 1 || regions.length === 0) {
		const t = cleanSubtitleText(text);
		return t ? [{ start: round3(range.start), end: round3(range.end), text: t }] : [];
	}
	const speechTotal = regions.reduce((n, r) => n + (r.end - r.start), 0);
	const chars = sentences.map(s => s.length);
	const charTotal = chars.reduce((a, b) => a + b, 0);
	// Absolute time at a given amount of elapsed speech time.
	const timeAtSpeech = (elapsed: number): number => {
		let acc = 0;
		for (const r of regions) {
			const len = r.end - r.start;
			if (acc + len >= elapsed) {
				return r.start + (elapsed - acc);
			}
			acc += len;
		}
		return regions[regions.length - 1].end;
	};
	// Speech time elapsed before `t`.
	const speechBefore = (t: number): number => regions.reduce((n, r) => n + Math.max(0, Math.min(r.end, t) - r.start), 0);
	const gaps = regions.slice(1).map((r, i) => ({ before: regions[i].end, after: r.start }));
	const borders: { end: number; start: number }[] = [];
	let acc = 0;
	let minT = range.start;
	for (let i = 0; i < sentences.length - 1; i++) {
		// With levels the borders are reliable, so each estimate starts from the previous border (errors do not add up).
		const done = levels ? speechBefore(minT) : 0;
		const share = levels ? chars[i] / (charTotal - acc) : (acc + chars[i]) / charTotal;
		acc += chars[i];
		const target = timeAtSpeech(done + (speechTotal - done) * share);
		let best: { before: number; after: number } | undefined;
		const pause = levels ? findPauseNear(levels, Math.max(minT + 0.3, target - tolerance), Math.min(range.end - 0.3, target + tolerance), target) : undefined;
		if (pause !== undefined) {
			best = gaps.find(g => g.before > minT && g.before - 0.05 <= pause && pause <= g.after + 0.05) ?? { before: pause, after: pause };
		} else {
			let bestD = tolerance;
			for (const g of gaps) {
				const d = Math.abs((g.before + g.after) / 2 - target);
				if (g.before > minT && d <= bestD) {
					best = g;
					bestD = d;
				}
			}
		}
		const at = Math.max(target, minT);
		const border = best ? { end: best.before, start: best.after } : { end: at, start: at };
		borders.push(border);
		minT = border.start;
	}
	const out: ISubtitleSegment[] = [];
	for (let i = 0; i < sentences.length; i++) {
		const start = i === 0 ? range.start : borders[i - 1].start;
		const end = i === sentences.length - 1 ? range.end : borders[i].end;
		const prev = out[out.length - 1];
		if (end - start < 0.2 && prev) {
			// Two borders snapped to the same pause: keep the text with the previous sentence.
			out[out.length - 1] = { ...prev, end: round3(Math.max(prev.end, end)), text: `${prev.text} ${sentences[i]}` };
			continue;
		}
		out.push({ start: round3(start), end: round3(Math.max(start, end)), text: sentences[i] });
	}
	return out;
}

/** Shorter pauses than this between the sentences found do not tell sentences from commas. */
const SENTENCE_PAUSE_SECONDS = 0.19;

/** The sentences of a text that is read aloud; a line without a full stop (a heading) is one of its own. */
export function readingSentences(text: string): string[] {
	return text.split(/\r?\n/).flatMap(splitSentences).filter(s => /[\p{L}\p{N}]/u.test(s));
}

/**
 * When each sentence is heard in a recording of exactly these sentences, without a model (CI-332). All sentence ends are
 * chosen among the pauses at once: every sentence should take about its share of the speech, and a longer pause is more
 * likely an end. A voice with hardly any pause between sentences is timed by {@link distributeSentences}.
 * `speech`: regions split at every pause from about 0.08 s.
 */
export function timeSentences(sentences: readonly string[], speech: readonly ITimeRange[], levels: IAudioLevels): ISubtitleSegment[] {
	if (!sentences.length || !speech.length) {
		return [];
	}
	const whole: ITimeRange = { start: speech[0].start, end: speech[speech.length - 1].end };
	const cuts = sentenceCuts(sentences, speech);
	const pauses = cuts?.map(c => speech[c + 1].start - speech[c].end).sort((a, b) => a - b);
	if (cuts && pauses && (!pauses.length || pauses[pauses.length >> 1] >= SENTENCE_PAUSE_SECONDS)) {
		return sentences.map((text, i) => ({ start: round3(i ? speech[cuts[i - 1] + 1].start : whole.start), end: round3(i < cuts.length ? speech[cuts[i]].end : whole.end), text }));
	}
	const joined: { start: number; end: number }[] = [];
	for (const r of speech) {
		const last = joined[joined.length - 1];
		if (last && r.start - last.end < 0.2) {
			last.end = r.end;
		} else {
			joined.push({ ...r });
		}
	}
	return distributeSentences(sentences.map(s => endsSentence(s) ? s : `${s}.`).join(' '), whole, joined, undefined, levels);
}

/** After which speech region each sentence but the last ends, or undefined when there are too few pauses. */
function sentenceCuts(sentences: readonly string[], speech: readonly ITimeRange[]): number[] | undefined {
	const n = sentences.length;
	const gaps = speech.length - 1;
	if (gaps < n - 1) {
		return undefined;
	}
	const spoken = [0]; // speech time before each region
	for (const r of speech) {
		spoken.push(spoken[spoken.length - 1] + r.end - r.start);
	}
	const total = spoken[speech.length];
	const weights = sentences.map(s => s.length + 4);
	const weightTotal = weights.reduce((a, b) => a + b, 0);
	const expected = weights.map(w => w / weightTotal * total);
	const misfit = (i: number, seconds: number) => ((seconds - expected[i]) / (0.2 * expected[i] + 0.25)) ** 2;
	const pauseCost = speech.slice(1).map((r, i) => -1.2 * Math.log(Math.max(0.05, r.start - speech[i].end) / 0.1));
	// cost[j]: the sentences so far end after region j - 1
	let cost = new Array<number>(gaps + 1).fill(Infinity);
	cost[0] = 0;
	const from: Int32Array[] = [];
	for (let i = 0; i < n - 1; i++) {
		const next = new Array<number>(gaps + 1).fill(Infinity);
		const before = new Int32Array(gaps + 1).fill(-1);
		for (let j = i + 1; j <= gaps - (n - 2 - i); j++) {
			for (let k = j - 1; k >= i; k--) {
				const seconds = spoken[j] - spoken[k];
				if (seconds > expected[i] * 2.5 + 2) {
					break;
				}
				const c = cost[k] + misfit(i, seconds) + pauseCost[j - 1];
				if (c < next[j]) {
					next[j] = c;
					before[j] = k;
				}
			}
		}
		cost = next;
		from.push(before);
	}
	let best = -1;
	let bestCost = Infinity;
	cost.forEach((c, j) => {
		const whole = c + misfit(n - 1, total - spoken[j]);
		if (whole < bestCost) {
			best = j;
			bestCost = whole;
		}
	});
	if (best < 0) {
		return undefined;
	}
	const cuts: number[] = [];
	for (let i = n - 2; i >= 0; i--) {
		cuts.unshift(best - 1);
		best = from[i][best];
	}
	return cuts;
}

/** Index of the segment that contains `t`, or -1. Segments must be sorted. */
export function findSegmentAt(segments: readonly ISubtitleSegment[], t: number): number {
	let lo = 0;
	let hi = segments.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		const s = segments[mid];
		if (t < s.start) {
			hi = mid - 1;
		} else if (t >= s.end) {
			lo = mid + 1;
		} else {
			return mid;
		}
	}
	return -1;
}

/** Index of the last segment that started at or before `t` (the one to keep highlighted between lines), or -1. */
export function findLastStartedSegment(segments: readonly ISubtitleSegment[], t: number): number {
	let lo = 0;
	let hi = segments.length - 1;
	let ans = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (segments[mid].start <= t) {
			ans = mid;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return ans;
}

/** The line to show at `t`: the one playing, or the previous one during a short pause; -1 when there is none. */
export function currentLineIndex(segments: readonly ISubtitleSegment[], t: number): number {
	const idx = findSegmentAt(segments, t);
	if (idx >= 0) {
		return idx;
	}
	const last = findLastStartedSegment(segments, t);
	return last >= 0 && t - segments[last].end < 0.8 ? last : -1;
}

function pad(n: number, width: number): string {
	return String(n).padStart(width, '0');
}

/** `hh:mm:ss<sep>mmm` for SRT (`,`) / VTT (`.`). */
export function formatCueTime(seconds: number, msSeparator: ',' | '.'): string {
	const totalMs = Math.max(0, Math.round(seconds * 1000));
	const h = Math.floor(totalMs / 3600000);
	const m = Math.floor((totalMs % 3600000) / 60000);
	const s = Math.floor((totalMs % 60000) / 1000);
	const ms = totalMs % 1000;
	return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)}${msSeparator}${pad(ms, 3)}`;
}

/** Short clock for UI and plain text: `m:ss.d` or `h:mm:ss.d`. */
export function formatClock(seconds: number): string {
	const t = Math.max(0, seconds);
	const tenths = Math.floor(t * 10) % 10;
	const total = Math.floor(t);
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	return h > 0 ? `${h}:${pad(m, 2)}:${pad(s, 2)}.${tenths}` : `${m}:${pad(s, 2)}.${tenths}`;
}

export function toSrt(segments: readonly ISubtitleSegment[]): string {
	return segments.map((s, i) => `${i + 1}\n${formatCueTime(s.start, ',')} --> ${formatCueTime(s.end, ',')}\n${s.text}\n`).join('\n');
}

export function toVtt(segments: readonly ISubtitleSegment[]): string {
	return 'WEBVTT\n\n' + segments.map(s => `${formatCueTime(s.start, '.')} --> ${formatCueTime(s.end, '.')}\n${s.text}\n`).join('\n');
}

/** Plain text with timestamps, one line per segment: `[0:01.2 - 0:03.4] text`. Used as the field output for workflows. */
export function toTimedText(segments: readonly ISubtitleSegment[]): string {
	return segments.map(s => `[${formatClock(s.start)} - ${formatClock(s.end)}] ${s.text}`).join('\n');
}

/** Reads a stored subtitle document, tolerating hand edits. Returns undefined when it is not one. */
export function parseSubtitleDocument(json: string): ISubtitleDocument | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(json);
	} catch {
		return undefined;
	}
	if (!isRecord(parsed)) {
		return undefined;
	}
	const segments = normalizeSegments(parsed.segments);
	return {
		version: 1,
		mediaName: typeof parsed.mediaName === 'string' ? parsed.mediaName : '',
		mediaPath: typeof parsed.mediaPath === 'string' && parsed.mediaPath ? parsed.mediaPath : undefined,
		mediaSize: typeof parsed.mediaSize === 'number' ? parsed.mediaSize : undefined,
		duration: typeof parsed.duration === 'number' ? parsed.duration : undefined,
		provider: typeof parsed.provider === 'string' ? parsed.provider : '',
		model: typeof parsed.model === 'string' ? parsed.model : '',
		language: typeof parsed.language === 'string' ? parsed.language : undefined,
		createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : 0,
		segments
	};
}

// --- is a stored subtitle document current for the loaded media (CI-46) ---------------------------

/** The media file a stored subtitle document is compared with (any part may be unknown). */
export interface ISubtitleMediaIdentity {
	readonly name?: string;
	readonly path?: string;
	readonly sizeBytes?: number;
}

/**
 * - `current`: the subtitles were extracted from this file and can be used as they are;
 * - `changed`: same file name / path, but the size differs (the file was replaced or edited);
 * - `other-file`: the subtitles belong to another file.
 */
export type SubtitleDocumentMatch = 'current' | 'changed' | 'other-file';

/** `file:///a/b%20c.mp3`, `C:\\a\\b.mp3` and `/a//b.mp3` compared as plain forward-slash paths. */
export function normalizeMediaPath(path: string | undefined): string {
	let s = (path || '').trim();
	if (!s) {
		return '';
	}
	if (/^file:\/\//i.test(s)) {
		s = s.replace(/^file:\/\//i, '');
		try {
			s = decodeURIComponent(s);
		} catch {
			// keep the raw text
		}
		// file:///C:/x -> C:/x
		s = s.replace(/^\/([a-zA-Z]:\/)/, '$1');
	}
	s = s.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
	return s.length > 1 ? s.replace(/\/$/, '') : s;
}

function knownSize(n: number | undefined): n is number {
	return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

/**
 * Whether stored subtitles were extracted from `media`: the same path, or the same file name (case-insensitive);
 * then a known size that differs means the file changed. A document that records neither name nor path (hand-made)
 * cannot be checked and is trusted.
 */
export function matchSubtitleDocument(doc: Pick<ISubtitleDocument, 'mediaName' | 'mediaPath' | 'mediaSize'>, media: ISubtitleMediaIdentity): SubtitleDocumentMatch {
	const docPath = normalizeMediaPath(doc.mediaPath);
	const mediaPath = normalizeMediaPath(media.path);
	const docName = ((doc.mediaName || '').trim() || docPath.split('/').pop() || '').toLowerCase();
	const mediaName = ((media.name || '').trim() || mediaPath.split('/').pop() || '').toLowerCase();
	if (!docName && !docPath) {
		return 'current';
	}
	const samePath = !!docPath && docPath === mediaPath;
	const sameName = !!docName && docName === mediaName;
	if (!samePath && !sameName) {
		return 'other-file';
	}
	if (knownSize(doc.mediaSize) && knownSize(media.sizeBytes) && doc.mediaSize !== media.sizeBytes) {
		return 'changed';
	}
	return 'current';
}
