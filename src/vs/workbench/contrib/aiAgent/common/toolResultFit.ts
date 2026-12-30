/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-148 (ANYAG-0643): keep what AnyAgent sends a model within what the model accepts.
 *
 * A template list once came back as 7.4 million characters (an inline audio data URL and cached query rows saved in
 * template files) and the whole text went to the model, which refused the request ("Range of input length should be
 * [1, 983616]"). Three guards, used by the one shared agent loop (Agent Central, AnyAgent Web, the AI Agent card):
 *
 * 1. {@link prepareToolResultForModel}: every tool result, before the model reads it: binary data (data: URLs, long
 *    base64 runs) and cached runtime data are left out, and a result still longer than AGENT_TOOL_RESULT_MAX_CHARS is
 *    cut with a plain note saying how much was cut and how to ask for less.
 * 2. {@link shrinkToFit}: before every model request, the whole input is measured against the model's limit
 *    ({@link agentInputCharLimit}); when it is over, older tool results become one-line notes first, then older turns,
 *    then the newest tool results are cut. Tool results of the CURRENT answer (the agent loop) are covered too.
 * 3. {@link isInputTooLongError}: a provider that still says "input too long" gets one more try with a smaller input;
 *    after that the user reads {@link INPUT_TOO_LONG_MESSAGE} followed by the provider's original error.
 *
 * This file has no imports, so every layer (tools, chat, loop) can use it.
 */

/** The most characters of ONE tool result a model reads (about 10k tokens). Longer results are cut with a note. */
export const AGENT_TOOL_RESULT_MAX_CHARS = 40000;

/**
 * The characters of a whole model request (system prompt, tool list, conversation, tool results) when nothing better
 * is known about the model: about 100k tokens, below the 128k context of most current models.
 */
export const AGENT_DEFAULT_INPUT_MAX_CHARS = 400000;

/** A string longer than this that is a data: URL is binary data for the model's purposes. */
const DATA_URL_MIN_CHARS = 256;
/** A run of base64 characters at least this long is binary data. */
const BASE64_MIN_CHARS = 2048;
const DATA_URL_RE = /^data:([\w.+-]+\/[\w.+-]+)?(;[\w=.+-]+)*;base64,/i;
const BASE64_RE = /^[A-Za-z0-9+/=\s_-]+$/;
const BLOB_IN_TEXT_RE = /data:[\w.+-]+\/[\w.+-]+(?:;[\w=.+-]+)*;base64,[A-Za-z0-9+/=]{200,}|[A-Za-z0-9+/]{2048,}={0,2}/g;

/**
 * Keys that hold cached runtime data (never settings): the rows of the last SQL query of a Data Table card and the
 * inline audio of a Text to Speech card. Older versions saved them into template files.
 */
const RUNTIME_CACHE_KEYS: ReadonlyMap<string, string> = new Map([
	['lastQueryRows', 'cached rows of the last table query (read rows with anyagent_operate_ticket_table)'],
	['ttsAudioDataUrl', 'inline audio of a Text to Speech card'],
]);

function formatSize(chars: number): string {
	return chars >= 1000000 ? `${(chars / 1000000).toFixed(1)}M characters` : chars >= 1000 ? `${Math.round(chars / 1000)}k characters` : `${chars} characters`;
}

/** What a binary string is, in a few words; undefined when it is ordinary text. */
export function describeBlob(value: string): string | undefined {
	if (value.length >= DATA_URL_MIN_CHARS) {
		const m = DATA_URL_RE.exec(value.slice(0, 200));
		if (m) {
			return `${m[1] || 'binary'} data URL, ${formatSize(value.length)}`;
		}
	}
	const head = value.slice(0, 4000);
	if (value.length >= BASE64_MIN_CHARS && BASE64_RE.test(value) && !/\s{2,}/.test(head) && /[0-9]/.test(head) && /[A-Z]/.test(head) && /[a-z]/.test(head)) {
		return `base64 data, ${formatSize(value.length)}`;
	}
	return undefined;
}

export interface ICompactReport {
	/** Where something was left out (JSON paths) and what it was. */
	readonly omitted: string[];
}

/**
 * A copy of `value` for a model: binary strings become `[left out: <what>]`, runtime cache keys are removed (named in
 * `report.omitted`). Everything else is kept exactly.
 */
export function compactBlobsForAi<T>(value: T, report: ICompactReport = { omitted: [] }, path = ''): T {
	return walk(value, report, path) as T;
}

function walk(value: unknown, report: ICompactReport, path: string): unknown {
	if (typeof value === 'string') {
		const blob = describeBlob(value);
		if (blob) {
			report.omitted.push(`${path || '(value)'}: ${blob}`);
			return `[left out: ${blob}]`;
		}
		return value;
	}
	if (Array.isArray(value)) {
		return value.map((v, i) => walk(v, report, `${path}[${i}]`));
	}
	if (value && typeof value === 'object') {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			const cache = RUNTIME_CACHE_KEYS.get(k);
			if (cache && v !== undefined && v !== null && v !== '') {
				const size = typeof v === 'string' ? v.length : Array.isArray(v) ? v.length : 0;
				report.omitted.push(`${path ? `${path}.` : ''}${k}: ${cache}${Array.isArray(v) ? ` (${size} rows)` : size ? ` (${formatSize(size)})` : ''}`);
				continue;
			}
			out[k] = walk(v, report, path ? `${path}.${k}` : k);
		}
		return out;
	}
	return value;
}

/**
 * A tool's result object with binary / cached data left out ({@link compactBlobsForAi}) and, when something was left
 * out, an `omitted_for_ai` line naming it.
 */
export function compactToolData<T extends object>(data: T): T {
	const report: ICompactReport = { omitted: [] };
	const compact = compactBlobsForAi(data, report);
	if (!report.omitted.length || Array.isArray(compact)) {
		return compact;
	}
	const noted: T = { ...compact };
	Reflect.set(noted, 'omitted_for_ai', omittedNote(report.omitted));
	return noted;
}

export interface IPreparedToolResult {
	/** The text the model reads. */
	readonly text: string;
	/** Characters of the tool's own result. */
	readonly originalChars: number;
	/** Characters cut off the end because the result was longer than the limit (0: nothing cut). */
	readonly cutChars: number;
	/** Characters of the result the model reads, without the truncation note. */
	readonly keptChars: number;
	/** Binary data / cached data left out (paths and what). */
	readonly omitted: readonly string[];
}

/** The note a cut tool result ends with (the model reads it). */
export function truncationNote(cutChars: number, keptChars: number, totalChars: number): string {
	return `[truncated: ${cutChars} more characters of this tool result were NOT sent to you (you received the first ${keptChars} of ${totalChars} characters). Do not assume what the rest contains. Ask for less instead: one item by its id, a field_path, a smaller page / limit, or a filter.]`;
}

const TRUNCATED_NOTE_RE = /\n\[truncated: \d+ more characters of this tool result were NOT sent to you/;

/**
 * A tool result as the model should read it: binary / cached data left out (named in an `omitted_for_ai` note), then
 * cut to `limit` characters with {@link truncationNote}. Idempotent: an already prepared text comes back unchanged.
 */
export function prepareToolResultForModel(text: string, limit = AGENT_TOOL_RESULT_MAX_CHARS): IPreparedToolResult {
	const original = String(text ?? '');
	let out = original;
	const omitted: string[] = [];
	const mightHaveBlobs = original.length > 2000 && (/data:[\w.+-]+\/[\w.+-]+[;,]/.test(original) || /[A-Za-z0-9+/]{2048}/.test(original) || /"(lastQueryRows|ttsAudioDataUrl)"/.test(original));
	if (mightHaveBlobs) {
		let parsed: unknown;
		let isJson = false;
		try {
			parsed = JSON.parse(original);
			isJson = true;
		} catch { /* not JSON */ }
		if (isJson && parsed && typeof parsed === 'object') {
			const report: ICompactReport = { omitted: [] };
			const compact = compactBlobsForAi(parsed, report);
			if (report.omitted.length > 0) {
				omitted.push(...report.omitted);
				const noted = Array.isArray(compact) ? compact : { ...(compact as object), omitted_for_ai: omittedNote(report.omitted) };
				out = /\n\s/.test(original.slice(0, 200)) ? JSON.stringify(noted, undefined, 2) : JSON.stringify(noted);
			}
		} else {
			out = original.replace(BLOB_IN_TEXT_RE, m => {
				const what = describeBlob(m);
				if (!what) {
					return m;
				}
				omitted.push(what);
				return `[left out: ${what}]`;
			});
		}
	}
	let cutChars = 0;
	let keptChars = out.length;
	if (out.length > limit && !(out.length <= limit + 600 && TRUNCATED_NOTE_RE.test(out))) {
		// cut at a line end near the limit when there is one (a cleaner end for JSON)
		const nl = out.lastIndexOf('\n', limit);
		const keep = nl > limit * 0.9 ? nl : limit;
		cutChars = out.length - keep;
		keptChars = keep;
		out = `${out.slice(0, keep)}\n${truncationNote(cutChars, keep, out.length)}`;
	}
	return { text: out, originalChars: original.length, cutChars, keptChars, omitted };
}

function omittedNote(omitted: readonly string[]): string {
	const shown = omitted.slice(0, 10);
	return `Left out of this result (binary or cached data a model cannot use; the files are unchanged): ${shown.join('; ')}${omitted.length > shown.length ? `; and ${omitted.length - shown.length} more` : ''}.`;
}

/**
 * The line the chat shows under a tool result: what the AI actually received. `hiddenChars`: characters of the result
 * the chat bubble does not show.
 */
export function describeToolResultForChat(prepared: IPreparedToolResult, hiddenChars: number): string {
	const parts: string[] = [];
	if (prepared.cutChars > 0) {
		parts.push(`${hiddenChars > 0 ? `${hiddenChars} more characters not shown here. ` : ''}The result was too long: the AI received only the first ${prepared.keptChars} characters; the remaining ${prepared.cutChars} were NOT sent to it`);
	} else if (hiddenChars > 0) {
		parts.push(`${hiddenChars} more characters not shown here; the AI received all of it`);
	}
	if (prepared.omitted.length > 0) {
		parts.push(`binary / cached data (${prepared.omitted.length} item${prepared.omitted.length === 1 ? '' : 's'}) was left out for the AI`);
	}
	return parts.length ? `(${parts.join('; ')})` : '';
}

/**
 * A tool result as a chat bubble shows it: the text the AI received (pretty JSON when it was not cut), at most `maxShown`
 * characters, and the line saying what the AI actually received.
 */
export function formatToolResultForChat(prepared: IPreparedToolResult, maxShown: number): string {
	let display = prepared.text;
	if (!prepared.cutChars) {
		try { display = JSON.stringify(JSON.parse(display), undefined, 2); } catch { /* not JSON: shown as it is */ }
	}
	const shown = display.length > maxShown ? display.slice(0, maxShown) : display;
	const note = describeToolResultForChat(prepared, display.length - shown.length);
	return note ? `${shown}\n... ${note}` : shown;
}

// ---------------------------------------------------------------------------------------------------------------
// Whole-request limit
// ---------------------------------------------------------------------------------------------------------------

/**
 * The characters a request to this model may have (conservative: about 4 characters per token, with room for the
 * answer). Models named with a small context ("...-8k", "...-32k") get less; everything else the default.
 */
export function agentInputCharLimit(providerId: string, model: string): number {
	const m = `${providerId}/${model}`.toLowerCase();
	const ctx = /(?:^|[^\d])(\d{1,3})k(?:$|[^a-z0-9])/.exec(m);
	if (ctx) {
		const k = Number(ctx[1]);
		if (k >= 4 && k <= 64) {
			return Math.floor(k * 1000 * 4 * 0.7);
		}
	}
	if (/gpt-3\.5|gpt-4(?!o|\.|-turbo|-1)/.test(m)) {
		return 24000;
	}
	return AGENT_DEFAULT_INPUT_MAX_CHARS;
}

/** True when a provider error says the request was too long for the model. */
export function isInputTooLongError(message: string | undefined, status?: number): boolean {
	const t = String(message ?? '').toLowerCase();
	if (status === 413) {
		return true;
	}
	return /range of input length|input length should be|maximum context length|context[ _-]length|context window|prompt is too long|input (is )?too long|too many (input )?tokens|request too large|exceeds? the (model'?s? )?(maximum|max|context|token)|max_tokens.*exceed|input_tokens.*exceed|payload too large|string too long/.test(t);
}

/** What the user reads when a request was still too large for the model after it was shortened. */
export const INPUT_TOO_LONG_MESSAGE = 'The request was too large for the model, even after I shortened it. Please try again, or ask for a smaller piece (for example one template, one ticket or one page of rows at a time), or start a new chat.';

/** One piece of a conversation the shrinker may shorten. */
export interface IShrinkableText {
	/** `history`: an earlier turn of the chat; `tool_result`: a tool result; `fixed`: never shortened (the current user message). */
	readonly kind: 'history' | 'tool_result' | 'fixed';
	/** True for the tool results of the model's latest step (shortened last). */
	readonly latest?: boolean;
	/** CI-191: a tool result's tool and arguments ("anyagent_read_file {...}"), for the stub of an older result. */
	readonly label?: string;
	get(): string;
	set(text: string): void;
}

export interface IShrinkReport {
	readonly before: number;
	readonly after: number;
	readonly fits: boolean;
	/** Older tool results replaced by a one-line note. */
	readonly toolResultsShortened: number;
	/** Earlier turns replaced by a one-line note. */
	readonly turnsShortened: number;
	/** Tool results of the latest step that were cut. */
	readonly latestCut: number;
	/** CI-188: older long tool results shortened by ICompactOlderToolResults. */
	readonly olderCompacted?: number;
}

export const EARLIER_TOOL_RESULT_NOTE = '[An earlier tool result was left out here to keep the request within the model\'s input limit. Call the tool again if you still need it.]';
export const EARLIER_TURN_NOTE = '[An earlier message was left out here to keep the request within the model\'s input limit.]';

/**
 * CI-188: long runs (an agent writing code reads many files and command outputs) keep only the newest tool results in
 * full: every tool result except the newest `keepRecent` that is longer than `maxChars` keeps its start (maxChars) and
 * gets {@link olderToolResultNote}. Done before every request, so the input does not grow with each file read.
 */
export interface ICompactOlderToolResults {
	readonly keepRecent: number;
	readonly maxChars: number;
	/** AI-104: what stands in the place of a result that has to go, when that is more than {@link EARLIER_TOOL_RESULT_NOTE}. Of its own text it gives the same again. */
	readonly leftOut?: (text: string) => string | undefined;
	/** AI-109: a request longer than `over` (characters) loses older results, and only these, until it is as long as `downTo`: every shortening costs the cache of what follows, so it makes room for some steps. */
	readonly within?: { readonly over: number; readonly downTo: number };
}

const OLDER_NOTE_MARK = '[This older tool result was shortened';

export function olderToolResultNote(cut: number, total: number): string {
	return `${OLDER_NOTE_MARK} to save room: ${cut} of its ${total} characters were left out. Call the tool again if you need them.]`;
}

/** CI-188: shortens the older long tool results of `parts` (see ICompactOlderToolResults); returns how many. */
export function compactOlderToolResults(parts: readonly IShrinkableText[], options: ICompactOlderToolResults): number {
	const results = parts.filter(p => p.kind === 'tool_result');
	const older = results.slice(0, Math.max(0, results.length - Math.max(0, options.keepRecent)));
	let n = 0;
	for (const p of older) {
		const text = p.get();
		if (text.length > options.maxChars + 200 && !text.includes(OLDER_NOTE_MARK) && !text.includes(EARLIER_TOOL_RESULT_NOTE)) {
			const nl = text.lastIndexOf('\n', options.maxChars);
			const keep = nl > options.maxChars * 0.8 ? nl : options.maxChars;
			p.set(`${text.slice(0, keep)}\n${olderToolResultNote(text.length - keep, text.length)}`);
			n++;
		}
	}
	return n;
}

/**
 * Shortens `parts` (oldest first) until `overhead` (system prompt, tool list, JSON framing) plus their text is at most
 * `maxChars`: older tool results first, then earlier turns (oldest first), then the newest tool results are cut evenly.
 * The current user message (`fixed`) is never changed.
 */
export function shrinkToFit(parts: readonly IShrinkableText[], overhead: number, maxChars: number, compact?: ICompactOlderToolResults): IShrinkReport {
	// CI-188: older long tool results first (long runs), whatever the size
	const olderCompacted = compact ? compactOlderToolResults(parts, compact) : 0;
	let total = overhead + parts.reduce((n, p) => n + sentLength(p.get()), 0);
	const before = total;
	let toolResultsShortened = 0;
	let turnsShortened = 0;
	let latestCut = 0;
	const replace = (p: IShrinkableText, text: string) => {
		const old = sentLength(p.get());
		p.set(text);
		total += sentLength(p.get()) - old;
	};
	// 1. older tool results become a note (oldest first)
	const within = compact?.within;
	const goal = Math.min(maxChars, within && total > within.over ? within.downTo : maxChars);
	for (const p of parts) {
		if (total <= goal) {
			break;
		}
		const note = p.kind === 'tool_result' && compact?.leftOut?.(p.get()) || EARLIER_TOOL_RESULT_NOTE;
		if (p.kind === 'tool_result' && !p.latest && p.get().length > note.length + 50) {
			replace(p, note);
			toolResultsShortened++;
		}
	}
	// 2. earlier turns become a note (oldest first; the role order stays)
	for (const p of parts) {
		if (total <= maxChars) {
			break;
		}
		if (p.kind === 'history' && p.get().length > EARLIER_TURN_NOTE.length + 50) {
			replace(p, EARLIER_TURN_NOTE);
			turnsShortened++;
		}
	}
	// 3. the newest tool results are cut, each to an even share of what is left
	const latest = parts.filter(p => p.kind === 'tool_result' && p.latest);
	if (total > maxChars && latest.length > 0) {
		const latestChars = latest.reduce((n, p) => n + sentLength(p.get()), 0);
		const room = Math.max(0, maxChars - (total - latestChars));
		const share = Math.max(500, Math.floor(room / latest.length) - 600);
		for (const p of latest) {
			const text = p.get();
			if (sentLength(text) > share) {
				// the share is in sent (JSON-escaped) characters: keep a slice whose escaped length fits it
				let keep = Math.min(text.length, share);
				while (keep > 0 && sentLength(text.slice(0, keep)) > share) {
					keep = Math.floor(keep * 0.9);
				}
				replace(p, `${text.slice(0, keep)}\n${truncationNote(text.length - keep, keep, text.length)}`);
				latestCut++;
			}
		}
	}
	return { before, after: total, fits: total <= maxChars, toolResultsShortened, turnsShortened, latestCut, ...(olderCompacted ? { olderCompacted } : {}) };
}

/** The characters a text takes inside a JSON request body (quotes, new lines and backslashes are escaped). */
export function sentLength(text: string): number {
	return JSON.stringify(text).length - 2;
}
