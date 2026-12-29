/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { toolLabel } from './agentLongRun.js';
import { LIST_FILES_TOOL, READ_FILE_TOOL, SEARCH_FILES_TOOL } from './codingTools.js';
import { linesOf, PART_LINES, SameAgain } from './sameAgain.js';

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
 *    cut to save room, CI-188 / CI-191; folded into notes), it is read again, with a note (CI-247). AI-89: in One AI the
 *    model decides: it is told once where the content is, and the same call sent again runs.
 * 2. {@link NoProgressTracker}: tool calls in a row that bring nothing new (blocked repeats, a result the same as an
 *    earlier one) first get a note, then (CI-247) the agent loop changes the approach and the run goes on
 *    (approachChange.ts). A result the model no longer has in full is not "nothing new" (LOST_REREADS_FREE times).
 *    AI-82: so do calls that are almost the same, whatever comes in between (sameAgain.ts): first advice, then a stall.
 *    AI-89: where the model is asked and decides: another call with the same few words as an earlier one ("no matches", a
 *    command that prints nothing) may well have brought something new, so it counts only a tenth.
 */

/** Tool calls in a row with nothing new before the model gets a note about it. */
export const NO_PROGRESS_REMIND_AFTER = 3;
/** Tool calls in a row with nothing new that are a stall: the approach is changed (CI-247). */
export const NO_PROGRESS_STALL_AFTER = 6;
/** CI-247: what the model reads after {@link NO_PROGRESS_REMIND_AFTER} calls in a row that brought nothing new. */
export const NO_PROGRESS_NOTE = '(AnyAgent note: your last tool calls repeated what you already have. Use it and go on with the next step of the task.)';
/** AI-89: the same where the model decides. */
const NO_PROGRESS_ASKED = '(AnyAgent note: your last tool calls repeated what you already have. What will the next one show that they did not?)';
/** Agent Central after its one change of approach: the next stall turns the tools off. */
export const NO_PROGRESS_REMINDER = 'You have enough to answer; answer now. (AnyAgent note: your last tool calls brought nothing new, they repeated what you already read. Write your answer with what you have; if you go on repeating, your tools will be turned off.)';

/**
 * How many times content that is no longer whole in the conversation may come again without counting as nothing new
 * (per approach). Later re-reads still run, but they count: a model that reads the same few large files round and round
 * must not go on for ever.
 */
export const LOST_REREADS_FREE = 3;

/** What a call without anything new counts, and (AI-89) one of which that is not certain: another call with the same short result. */
const FULL = 10;
/** A list with nothing in it: another search that finds nothing either is another search. */
const FOUND_NOTHING = /"total_matches"\s*:\s*0\b|"(?:matches|entries|files|results|definitions|items)"\s*:\s*\[\s*\]/;
const IN_DOUBT = 1;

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
	/** CI-247: what the newest read of it returned. */
	text: string;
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

/** Whether a read shows nothing else than an earlier one of the same lines, or of more. */
function isIn(now: string, before: string): boolean {
	return now === before || !!readRangeOf(now) && readRangeOf(now)!.total === readRangeOf(before)?.total && now.split(/\\n|\n|"content"\s*:\s*"/).every(l => !/^\d+: /.test(l) || before.includes(l.replace(/"[,}]?\s*$/, '')));
}

/** The outcome of {@link RepeatedFileReads.check}: `block` (do not run, give `text`) or `reread` (run, add `text` as a note). */
export type FileReadCheck = { readonly kind: 'block' | 'reread'; readonly text: string; /** CI-247: this re-read counts as a call that brought nothing new. */ readonly counts?: boolean; /** AI-89: whether the new result says the same: `text` and `counts` are true only then. */ readonly isSame?: (resultText: string) => boolean } | undefined;

/** The repeated file reads of one answer or run (create one per answer). */
export class RepeatedFileReads {
	private ranges: IRangeRead[] = [];
	private readonly exact = new Map<string, IRead>();
	private results = 0;
	private holds: ((resultText: string) => boolean) | undefined;

	/**
	 * @param shortened which older results were shortened (undefined: none are, so no re-read is ever allowed)
	 * @param languageRule the sentence every text for the model ends with (UI-187: the answer language)
	 * @param isAsked AI-89: the same call sent again runs
	 */
	constructor(private readonly shortened?: IShortenedResults, private readonly languageRule = '', private readonly isAsked = false) { }

	/** AI-89: the calls that were told once where the content is. After a change of anything they are new. */
	private readonly told = new Set<string>();

	private wasShortened(r: IRead): boolean {
		// CI-247: the loop knows exactly (bind); without it, by how old and long the result is
		return this.holds ? !this.holds(r.text) : !!this.shortened && this.results - r.index >= this.shortened.keepRecent && r.chars > this.shortened.maxChars;
	}

	/** CI-247: `holds` says whether a tool result is still whole in what the model reads. */
	bind(holds: (resultText: string) => boolean): void {
		this.holds = holds;
	}

	/** CI-247: the approach was changed: the free re-reads of lost content start again. */
	approachChanged(): void {
		[...this.ranges, ...this.exact.values()].forEach(r => r.rereads = 0);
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
		if (this.wasShortened(prev)) {
			prev.rereads++;
			return { kind: 'reread', ...(prev.rereads > LOST_REREADS_FREE ? { counts: true } : {}), text: this.end(`(AnyAgent note: you already read this at step ${prev.step} of this answer, but that earlier result was shortened to save room, so it was read again. Take what you need from it now and go on with the task.)`) };
		}
		const call = `${toolId} ${canonical(a)}`;
		if (this.isAsked && this.told.has(call)) {
			const { text } = prev;
			return { kind: 'reread', counts: true, isSame: now => isIn(now, text), text: this.end(`(AnyAgent note: read again as you asked. It is the same content as at step ${prev.step}.)`) };
		}
		this.told.add(call);
		this.results++;
		const before = `Not run again: you already read ${what} at step ${prev.step} of this answer, and nothing was changed since, so the content is the same. Its content is in that earlier result.`;
		return {
			kind: 'block',
			text: this.end(this.isAsked ? `${before} When you need it once more all the same, send the same call again: then it is read.` : `${before} Use the earlier result and go on with the task; do not read it again.`)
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
			this.told.clear();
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
				same.text = resultText;
				same.chars = chars;
				return;
			}
			// a part of a lost read has used the same free re-reads
			const around = this.ranges.filter(r => r.from <= range.from && r.to >= range.to && r.paths.some(p => paths.includes(p)));
			this.ranges.push({ paths, from: range.from, to: range.to, total: range.total, openEnded: lineNumber(a.end_line) === undefined, step, index, chars, text: resultText, rereads: Math.max(0, ...around.map(r => r.rereads)) });
			return;
		}
		const key = `${toolId} ${canonical(a)}`;
		const had = this.exact.get(key);
		if (had) {
			had.index = index;
			had.text = resultText;
			had.chars = chars;
		} else {
			this.exact.set(key, { step, index, chars, text: resultText, rereads: 0 });
		}
	}
}

/** Small and fast: the same text gives the same key (a result is compared with the earlier ones, not kept). */
function textKey(toolId: string, resultText: string): string {
	// CI-247: how long a command took is not something new (the same command and output is a repeat)
	const text = resultText.replace(/"duration_ms"\s*:\s*\d+/g, '"duration_ms":0');
	let h1 = 0x811c9dc5;
	let h2 = 0;
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ c, 0x01000193);
		h2 = (Math.imul(h2, 31) + c) | 0;
	}
	return `${toolId}|${text.length}|${(h1 >>> 0).toString(36)}|${(h2 >>> 0).toString(36)}`;
}

/** After a call: nothing, give the model a note, or the calls are a stall (the loop changes the approach). */
export type NoProgressAction = 'remind' | 'stalled' | undefined;

/** The calls in a row that brought nothing new (see the header). One per answer or run. */
export class NoProgressTracker {
	/** The results seen: the newest copy of each, and how often it came again after it was lost. */
	private readonly seen = new Map<string, { text: string; lost: number; readonly calls: Set<string> }>();
	private holds: ((resultText: string) => boolean) | undefined;
	private run = 0;
	private reminded = false;
	/** The calls of the run in a row, each with how often it came. */
	private readonly calls = new Map<string, number>();
	/** AI-82: calls that are almost the same: what the last call is to be told, and the order that waits for {@link restart}. */
	private readonly same: SameAgain;
	private advice: string | undefined;
	private order: string | undefined;
	/** AI-89: it was asked often enough about calls that are almost the same. */
	isSpent = false;

	/** `asks` (AI-89): the model is asked and decides, it gets no order. */
	constructor(private readonly asks = false, private readonly remindAfter = NO_PROGRESS_REMIND_AFTER, private readonly stallAfter = NO_PROGRESS_STALL_AFTER) {
		this.same = new SameAgain(asks);
	}

	/** The model only repeats: its approach has to change. */
	get stalled(): boolean {
		return this.run >= this.stallAfter * FULL || !!this.order;
	}

	/** After 'remind': what the model reads. */
	get note(): string {
		return this.advice ?? (this.asks ? NO_PROGRESS_ASKED : NO_PROGRESS_NOTE);
	}

	/** CI-247: `holds` says whether a tool result is still whole in what the model reads. */
	bind(holds: (resultText: string) => boolean): void {
		this.holds = holds;
		this.same.bind(holds);
	}

	/** AI-82: something was really changed, by this conversation or by another one: the same call may bring something new. */
	changed(): void {
		this.order = undefined;
		this.isSpent = false;
		this.same.changed();
	}

	/** CI-247: a stall: the calls that were repeated ("anyagent_read_file {"path":"a.ts"} (6 times)"); undefined: none. */
	get repeated(): readonly string[] | undefined {
		if (this.order) {
			return [this.order];
		}
		return this.stalled ? [...this.calls].map(([call, n]) => n > 1 ? `${call} (${n} times)` : call) : undefined;
	}

	/** CI-247: the approach was changed: the count starts again (the results seen stay known). */
	restart(): void {
		this.order = undefined;
		this.somethingNew();
	}

	private somethingNew(): void {
		this.run = 0;
		this.reminded = false;
		this.calls.clear();
	}

	/** Calls in a row with nothing new so far. */
	get repeatsInARow(): number {
		return Math.floor(this.run / FULL);
	}

	/**
	 * After each tool call: `blocked` (not run as a repeat) or its result text; `args` name it in {@link repeated}.
	 * AI-82: `onlyReads`: the tool changes nothing (undefined: not a call to compare with others).
	 */
	onResult(toolId: string, text: string, blocked: boolean, args?: unknown, onlyReads?: boolean): NoProgressAction {
		const result = String(text ?? '');
		const same = blocked || onlyReads === undefined ? undefined : this.same.onResult(toolId, args, result, onlyReads);
		this.advice = same && !same.order ? same.text : undefined;
		this.order = same?.order ? same.text : this.order;
		this.isSpent ||= !!same?.isLast;
		const action = this.inARow(toolId, result, blocked, args);
		return same ? same.order ? 'stalled' : 'remind' : action;
	}

	/** The calls in a row with a result that was there before. */
	private inARow(toolId: string, result: string, blocked: boolean, args: unknown): NoProgressAction {
		const key = textKey(toolId, result);
		const had = this.seen.get(key);
		const asked = args === undefined ? toolId : canonical(args);
		const isCertain = !this.asks || blocked || !had || had.calls.has(asked) || linesOf(toolId, result).length >= PART_LINES && !FOUND_NOTHING.test(result);
		if (!blocked) {
			const lost = !!had && !!this.holds && !this.holds(had.text);
			this.seen.set(key, { text: result, lost: (had?.lost ?? 0) + (lost ? 1 : 0), calls: (had?.calls ?? new Set()).add(asked) });
			if (!had) {
				this.somethingNew();
				return undefined;
			}
			if (lost && had.lost < LOST_REREADS_FREE) {
				// CI-247: the model did not have it any more: no repeat (and no progress either)
				return undefined;
			}
		}
		const before = this.run;
		this.run += isCertain ? FULL : IN_DOUBT;
		const call = args === undefined ? toolId : toolLabel(toolId, args);
		this.calls.set(call, (this.calls.get(call) ?? 0) + 1);
		if (before < this.stallAfter * FULL && this.run >= this.stallAfter * FULL) {
			return 'stalled';
		}
		if (this.run >= this.remindAfter * FULL && !this.reminded) {
			this.reminded = true;
			return 'remind';
		}
		return undefined;
	}
}
