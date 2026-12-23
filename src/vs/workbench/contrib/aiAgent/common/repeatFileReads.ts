/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { LIST_FILES_TOOL, READ_FILE_TOOL, SEARCH_FILES_TOOL } from './codingTools.js';

/*
 * UI-187 (ANYAG-0915): repeated file reads and runs of tool calls that bring nothing new.
 *
 * Real case (2026-12-21): Agent Central with qwen3-coder on the user's own server (CI-212: no step limit, 60 minutes)
 * made 618 tool calls in 2436 s (83.7M input tokens); 482 of them were anyagent_read_file of the same 4 line ranges of
 * one 27461-line file (one range 98 times). Every read succeeded with the same content. The CI-167 repeat block only
 * covered calls with exactly the same arguments (and let the third one run), the UI-185 reminder only ticket field
 * reads and nested folder listings, and nothing stopped the loop.
 *
 * 1. {@link RepeatedFileReads}: anyagent_read_file of a range already read in this answer (or inside one; a whole-file
 *    read covers every range) is not run again; the model is told where the content is. Same for anyagent_search_files
 *    and anyagent_list_files with the same arguments. When the earlier result was shortened since (older tool results are
 *    cut to save room, CI-188 / CI-191), one re-read runs, with a note.
 * 2. {@link NoProgressTracker}: tool calls in a row that bring nothing new (blocked repeats, a result the same as an
 *    earlier one) first get the "answer now" reminder, then the run's tools are turned off so the model writes its
 *    answer (the agent loop's `wrapUpNow`).
 */

/** Tool calls in a row with nothing new before the model is reminded to answer now. */
export const NO_PROGRESS_REMIND_AFTER = 3;
/** Tool calls in a row with nothing new after which the tools are turned off and the model writes its answer. */
export const NO_PROGRESS_WRAP_UP_AFTER = 6;
/**
 * What the model reads after {@link NO_PROGRESS_REMIND_AFTER} calls in a row that brought nothing new. If it still goes
 * on, its tools are turned off (the agent loop's wrapUpNow).
 */
export const NO_PROGRESS_REMINDER = 'You have enough to answer; answer now. (AnyAgent note: your last tool calls brought nothing new, they repeated what you already read. Write your answer with what you have; if you go on repeating, your tools will be turned off.)';

/** How many times a read whose earlier result was shortened may run again. */
export const SHORTENED_REREADS = 1;

/** The tools whose repeats {@link RepeatedFileReads} handles. */
export const FILE_READ_TOOLS: readonly string[] = [READ_FILE_TOOL, SEARCH_FILES_TOOL, LIST_FILES_TOOL];

/**
 * Which older tool results were shortened before the next request: the newest `keepRecent` results stay whole, older
 * ones longer than `maxChars` were cut (CI-188 AGENT_CODING_COMPACTION, CI-191 stubs).
 */
export interface IShortenedResults {
	readonly keepRecent: number;
	readonly maxChars: number;
}

interface IRead {
	readonly step: number;
	/** The number of tool results before this one in the answer. */
	index: number;
	chars: number;
	rereads: number;
}

interface IRangeRead extends IRead {
	readonly paths: readonly string[];
	readonly from: number;
	readonly to: number;
	readonly total: number;
	/** Read without end_line (the tool returned as many lines as fit). */
	readonly openEnded: boolean;
}

function normPath(p: unknown): string {
	return typeof p === 'string' ? p.trim().replace(/\\/g, '/').replace(/\/+$/, '').replace(/^\.\//, '') : '';
}

function canonical(value: unknown): string {
	if (Array.isArray(value)) {
		return `[${value.map(canonical).join(',')}]`;
	}
	if (value && typeof value === 'object') {
		return `{${Object.keys(value as object).sort().map(k => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
	}
	return JSON.stringify(value ?? null);
}

function lineNumber(v: unknown): number | undefined {
	const n = Number(v);
	return v !== undefined && v !== null && v !== '' && Number.isFinite(n) ? Math.floor(n) : undefined;
}

/** What a read_file result says it returned: its path and "from-to of total" (undefined: not a range read). */
export function readRangeOf(resultText: string): { path?: string; from: number; to: number; total: number } | undefined {
	const t = String(resultText ?? '');
	const lines = /"lines"\s*:\s*"(\d+)-(\d+) of (\d+)"/.exec(t);
	if (!lines) {
		return undefined;
	}
	const path = /"path"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(t);
	let p: string | undefined;
	if (path) {
		try { p = JSON.parse(`"${path[1]}"`); } catch { p = path[1]; }
	}
	return { ...(p ? { path: p } : {}), from: Number(lines[1]), to: Number(lines[2]), total: Number(lines[3]) };
}

/** The outcome of {@link RepeatedFileReads.check}: `block` (do not run, give `text`) or `reread` (run, add `text` as a note). */
export type FileReadCheck = { readonly kind: 'block' | 'reread'; readonly text: string } | undefined;

/** The repeated file reads of one answer or run (create one per answer). */
export class RepeatedFileReads {
	private ranges: IRangeRead[] = [];
	private readonly exact = new Map<string, IRead>();
	private results = 0;

	/**
	 * @param shortened which older results were shortened (undefined: none are, so no re-read is ever allowed)
	 * @param languageRule the sentence every text for the model ends with (UI-187: the answer language)
	 */
	constructor(private readonly shortened?: IShortenedResults, private readonly languageRule = '') { }

	private wasShortened(r: IRead): boolean {
		return !!this.shortened && this.results - r.index >= this.shortened.keepRecent && r.chars > this.shortened.maxChars;
	}

	private end(text: string): string {
		return this.languageRule ? `${text} ${this.languageRule}` : text;
	}

	private covering(args: Record<string, unknown>): IRangeRead | undefined {
		const path = normPath(args.path);
		if (!path) {
			return undefined;
		}
		const from = Math.max(1, lineNumber(args.start_line) ?? 1);
		const end = lineNumber(args.end_line);
		// the newest read that covers it (a whole-file read covers every range)
		for (let i = this.ranges.length - 1; i >= 0; i--) {
			const r = this.ranges[i];
			if (!r.paths.includes(path) || r.from > from) {
				continue;
			}
			if (end === undefined) {
				// without an end: the same open read again, or a read that went to the end of the file
				if (r.to >= r.total || (r.openEnded && r.from === from)) {
					return r;
				}
				continue;
			}
			if (r.to >= Math.min(end, r.total)) {
				return r;
			}
		}
		return undefined;
	}

	/** Before a call runs: whether it is a repeat (see {@link FileReadCheck}); undefined for other tools. */
	check(toolId: string, args: Record<string, unknown> | undefined, step: number): FileReadCheck {
		const a = args ?? {};
		if (!FILE_READ_TOOLS.includes(toolId) || a.whole_text === true) {
			return undefined;
		}
		let prev: IRead | undefined;
		let what: string;
		if (toolId === READ_FILE_TOOL && !a.symbol) {
			const r = this.covering(a);
			prev = r;
			what = r ? `lines ${r.from}-${r.to} of ${String(a.path)} (${r.to >= r.total && r.from === 1 ? 'the whole file' : `this range is inside them`})` : '';
		} else {
			prev = this.exact.get(`${toolId} ${canonical(a)}`);
			what = `${toolId} with the same arguments`;
		}
		if (!prev) {
			return undefined;
		}
		const shortened = this.wasShortened(prev);
		if (shortened && prev.rereads < SHORTENED_REREADS) {
			prev.rereads++;
			return { kind: 'reread', text: this.end(`(AnyAgent note: you already read this at step ${prev.step} of this answer, but that earlier result was shortened to save room, so it was read once more. It will not be read again: keep what you need from it and write your answer.)`) };
		}
		this.results++;
		return {
			kind: 'block',
			text: this.end(`Not run again: you already read ${what} at step ${prev.step} of this answer, and nothing was changed since, so the content is the same. ${shortened ? 'It was read once more after it was shortened; use what you noted from it' : 'Its content is in that earlier result'}. Use the earlier result and go on with the task; do not read it again.`)
		};
	}

	/** A call of another tool that was not run (blocked): it is a result in the conversation too. */
	noteBlocked(): void {
		this.results++;
	}

	/** After a call ran (not for a blocked one): records a successful read; a change call makes every earlier read stale. */
	record(toolId: string, args: Record<string, unknown> | undefined, resultText: string, step: number, failed: boolean, isRead: boolean): void {
		const index = this.results++;
		if (!isRead) {
			this.ranges = [];
			this.exact.clear();
			return;
		}
		const a = args ?? {};
		if (failed || !FILE_READ_TOOLS.includes(toolId) || a.whole_text === true) {
			return;
		}
		const chars = String(resultText ?? '').length;
		const range = toolId === READ_FILE_TOOL && !a.symbol ? readRangeOf(resultText) : undefined;
		if (range) {
			const paths = [...new Set([normPath(a.path), normPath(range.path)].filter(Boolean))];
			const same = this.ranges.find(r => r.from === range.from && r.to === range.to && r.paths.some(p => paths.includes(p)));
			if (same) {
				// a re-read: it is the newest copy now
				same.index = index;
				same.chars = chars;
				return;
			}
			this.ranges.push({ paths, from: range.from, to: range.to, total: range.total, openEnded: lineNumber(a.end_line) === undefined, step, index, chars, rereads: 0 });
			return;
		}
		const key = `${toolId} ${canonical(a)}`;
		const had = this.exact.get(key);
		if (had) {
			had.index = index;
			had.chars = chars;
		} else {
			this.exact.set(key, { step, index, chars, rereads: 0 });
		}
	}
}

/** Small and fast: the same text gives the same key (a result is compared with the earlier ones, not kept). */
function textKey(toolId: string, text: string): string {
	let h1 = 0x811c9dc5;
	let h2 = 0;
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ c, 0x01000193);
		h2 = (Math.imul(h2, 31) + c) | 0;
	}
	return `${toolId}|${text.length}|${(h1 >>> 0).toString(36)}|${(h2 >>> 0).toString(36)}`;
}

/** What the run does after a call: nothing, remind the model to answer now, or turn its tools off (wrap up). */
export type NoProgressAction = 'remind' | 'wrap-up' | undefined;

/** The calls in a row that brought nothing new (see the header). One per answer or run. */
export class NoProgressTracker {
	private readonly seen = new Set<string>();
	private run = 0;
	private reminded = false;
	private _stalled = false;

	constructor(private readonly remindAfter = NO_PROGRESS_REMIND_AFTER, private readonly wrapUpAfter = NO_PROGRESS_WRAP_UP_AFTER) { }

	/** The tools should be turned off now (the model only repeats). */
	get stalled(): boolean {
		return this._stalled;
	}

	/** Calls in a row with nothing new so far. */
	get repeatsInARow(): number {
		return this.run;
	}

	/** After each tool call: `blocked` (not run as a repeat) or its result text. */
	onResult(toolId: string, text: string, blocked: boolean): NoProgressAction {
		const key = textKey(toolId, String(text ?? ''));
		const nothingNew = blocked || this.seen.has(key);
		if (!blocked) {
			this.seen.add(key);
		}
		if (!nothingNew) {
			this.run = 0;
			this.reminded = false;
			return undefined;
		}
		this.run++;
		if (this.run >= this.wrapUpAfter && !this._stalled) {
			this._stalled = true;
			return 'wrap-up';
		}
		if (this.run >= this.remindAfter && !this.reminded) {
			this.reminded = true;
			return 'remind';
		}
		return undefined;
	}
}
