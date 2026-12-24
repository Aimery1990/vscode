/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-272 (ANYAG-1074): AI Agent results saved before CI-264 may hold what the run read in a protected location. When such
 * a result is replaced, the ticket's change log keeps the old value: these functions find the results inside any value,
 * take them out, and do the same in entries of a work log that were written before. What is protected is decided in
 * browser/oldRunProtection.ts. Pure.
 */

import {
	ITicketChangeRecord, planTicketFieldChange, renderTicketChangeEntry, TICKET_CHANGE_RECORDS_HEADING
} from '../../workspacesExplorer/common/ticketChangeLog.js';
import { mapAnswer, mapRecordTexts, PROTECTED_IN_TEXT, PROTECTED_NOT_RECORDED } from './protectedRecord.js';

type JsonObject = Record<string, unknown>;

/** The keys of a saved run (the other keys next to them are the card's settings: they stay). */
const RUN_KEYS: ReadonlySet<string> = new Set(['output', 'trace', 'notices', 'error', 'changes', 'progress', 'whatWasDone', 'intent']);

const isObject = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);

/** A saved run of an AI Agent card (with or without the settings of the card next to it). */
export function isRunRecord(v: unknown): v is JsonObject {
	return isObject(v) && typeof v.stopReason === 'string' && (v.output !== undefined || v.steps !== undefined || v.trace !== undefined);
}

/** A cheap look before anything is parsed. */
export function mayHoldRunRecord(text: string): boolean {
	return text.includes('stopReason');
}

/**
 * `value` with `change` applied to every saved run in it, also in JSON texts inside it. The same value (not a copy) when
 * nothing changed.
 */
export function mapRunRecords(value: unknown, change: (record: JsonObject) => JsonObject, depth = 0): unknown {
	if (depth > 40) {
		return value;
	}
	if (typeof value === 'string') {
		if (!mayHoldRunRecord(value) || !/^\s*[{[]/.test(value)) {
			return value;
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(value);
		} catch {
			return value;
		}
		const next = mapRunRecords(parsed, change, depth + 1);
		return next === parsed ? value : JSON.stringify(next, null, /^\s*[{[]\r?\n( +|\t)/.exec(value)?.[1]);
	}
	if (Array.isArray(value)) {
		const next = value.map(v => mapRunRecords(v, change, depth + 1));
		return next.some((v, i) => v !== value[i]) ? next : value;
	}
	if (!isObject(value)) {
		return value;
	}
	const own = isRunRecord(value) ? change(value) : value;
	let changed = own !== value;
	const out = Object.entries(own).map(([k, v]) => {
		const next = mapRunRecords(v, change, depth + 1);
		changed ||= next !== v;
		return [k, next];
	});
	return changed ? Object.fromEntries(out) : value;
}

/** The saved runs in a value, without what is inside them. */
export function runRecordsIn(value: unknown): JsonObject[] {
	const found: JsonObject[] = [];
	mapRunRecords(value, r => { found.push(r); return r; });
	return found;
}

/** A saved run with `text` applied to its texts; the settings next to it stay. */
export function mapRunTexts(record: JsonObject, text: (t: string) => string): JsonObject {
	const next = Object.fromEntries(Object.entries(record).map(([k, v]) => [k, !RUN_KEYS.has(k) ? v : k === 'output' ? mapAnswer(v, text) : mapRecordTexts(v, text, k)]));
	return JSON.stringify(next) === JSON.stringify(record) ? record : next;
}

/** A saved run with the marker in place of every text; its numbers, tools and states stay. */
export function withoutRunTexts(record: JsonObject): JsonObject {
	const marker = (t: string) => t.trim() ? PROTECTED_NOT_RECORDED : t;
	const next = mapRunTexts(record, marker);
	return typeof record.output === 'number' || (record.output && typeof record.output === 'object') ? { ...next, output: PROTECTED_NOT_RECORDED } : next;
}

/** Without a judge (a window that starts, a failed look): every saved run that was not cleaned when it was saved. */
export function withoutUncheckedRuns(text: string): string {
	return mapRunRecords(text, r => r.protectedLeftOut === true ? r : withoutRunTexts(r)) as string;
}

/** The parts of a call's arguments or result, or of an answer, as texts. */
export function textsOf(value: unknown, depth = 0): string[] {
	if (typeof value === 'string') {
		if (/^\s*[{[]/.test(value)) {
			try {
				return textsOf(JSON.parse(value), depth + 1);
			} catch { /* a plain text */ }
		}
		return [value];
	}
	return typeof value === 'number' ? [String(value)] : depth > 12 || !value || typeof value !== 'object' ? [] : Object.values(value).flatMap(v => textsOf(v, depth + 1));
}

// ----- texts that repeat a value that was taken out -----

const MIN_LINE = 6;
const MIN_PART = 16;
const MAX_LINES = 3000;
const MAX_TEXT = 400_000;

/** Leaves out of a text the lines of `hidden`, also where they were wrapped, cut off or put into JSON. */
export function hiddenTextMask(hidden: readonly string[]): (text: string) => string {
	const lines = new Set<string>();
	let all = '';
	for (const h of hidden) {
		for (const line of h.split(/\r?\n/)) {
			const x = line.trim();
			if (x.length >= MIN_LINE && !x.includes(PROTECTED_NOT_RECORDED) && !/^[=\-*#\s]+$/.test(x) && lines.size < MAX_LINES) {
				lines.add(x);
				lines.add(JSON.stringify(x).slice(1, -1));
			}
		}
		const flat = h.replace(/\s+/g, ' ');
		all += all.length < MAX_TEXT ? `\n${h}\n${flat}\n${JSON.stringify(h).slice(1, -1)}`.slice(0, MAX_TEXT) : '';
	}
	if (!lines.size) {
		return t => t;
	}
	const known = [...lines].sort((a, b) => b.length - a.length);
	return text => {
		let t = text;
		for (const x of known) {
			if (t.includes(x)) {
				t = t.split(x).join(PROTECTED_IN_TEXT);
			}
		}
		// a part of such a line: wrapped by the diff, or cut off
		return t.split('\n').map(line => {
			const head = /^[\s>+\-*]*(?:\d+[:|]\s?)?(?:[\w.[\]]+:\s)?["'`]*/.exec(line)![0];
			const core = line.slice(head.length).replace(/(?:\u2026|\.\.\.)?["'`,\s]*$/, '');
			return core.length >= MIN_PART && !core.includes(PROTECTED_NOT_RECORDED) && all.includes(core) ? head + PROTECTED_IN_TEXT : line;
		}).join('\n');
	};
}

// ----- the entries of a work log -----

const CHANGES_HEADING = '### Field Changes';
/** Lines of a diff that only a saved run has. */
const DIFF_OF_RUN = /^\s*[+-]\s*(?:\S+\.)?(?:stopReason|toolCalls|output|progress\.\S+|trace\S*|intent\S*|whatWasDone)\b/m;
/** The beginning of a saved run in a line that shows only the beginning of the value. */
const CUT_RUN = /\{\s*"(?:output|trace|agentGoal|stopReason|progress)"\s*:/;

/** Whether a change record is (or may be) about a saved run. */
export function isChangeOfRun(r: ITicketChangeRecord): boolean {
	return [r.old, r.new].some(v => !!v && (mayHoldRunRecord(v) || (r.kind !== 'inline' && CUT_RUN.test(v)))) || (!!r.diff && DIFF_OF_RUN.test(r.diff));
}

/** The record of the same change made again from the two values; `undefined` values: they are not there any more. */
export function changeRecordOf(r: ITicketChangeRecord, oldValue: string | undefined, newValue: string | undefined): ITicketChangeRecord {
	if (oldValue === undefined || newValue === undefined) {
		const cut = (v: string | undefined) => v ? PROTECTED_IN_TEXT : v;
		return {
			...r, ...(r.old !== undefined ? { old: cut(r.old) } : {}), ...(r.new !== undefined ? { new: cut(r.new) } : {}), ...(r.diff !== undefined ? { diff: PROTECTED_IN_TEXT } : {}),
			...(r.items ? { items: { ...r.items, details: r.items.details.map(() => PROTECTED_IN_TEXT) } } : {})
		};
	}
	const { record } = planTicketFieldChange({ field: r.field, label: r.label, source: r.source, oldValue, newValue }, { kind: r.actor, name: r.actorName }, new Date(Date.parse(r.at) || 0));
	return { ...record, at: r.at, ...(r.oldPath ? { oldPath: r.oldPath, oldHash: r.oldHash } : {}), ...(r.newPath ? { newPath: r.newPath, newHash: r.newHash } : {}) };
}

/** An entry of a work log with these records in place of its own (`text`: with or without its heading). */
export function entryWithRecords(text: string, records: readonly ITicketChangeRecord[]): string {
	const actor = { kind: records[0]?.actor ?? 'User' } as const;
	const whole = renderTicketChangeEntry(records, actor, '').markdown;
	const made = whole.slice(whole.indexOf(CHANGES_HEADING));
	const from = text.indexOf(CHANGES_HEADING);
	const at = text.indexOf(TICKET_CHANGE_RECORDS_HEADING);
	const end = /\r?\n```(?=\r?\n|$)/.exec(text.slice(at + TICKET_CHANGE_RECORDS_HEADING.length + 10));
	const rest = end ? text.slice(at + TICKET_CHANGE_RECORDS_HEADING.length + 10 + end.index + end[0].length) : '';
	return `${text.slice(0, from >= 0 && from < at ? from : at)}${made}${rest}`;
}

/** The parts of an entry whose records cannot be read (cut off, or edited) that show a saved run. */
export function withoutRunLines(text: string): string {
	const label = /^(\s*- \*\*[^*]+\*\*: )/;
	return text.split('\n').map(line => {
		if (CUT_RUN.test(line)) {
			// `Reader: {"output":"The pass… → …; Status: Todo → Done`
			return label.test(line) && !/^\s*- \*\*Summary\*\*:/.test(line) ? `${label.exec(line)![0]}${PROTECTED_IN_TEXT}` : line.replace(/\{\s*"(?:output|trace|agentGoal|stopReason|progress)"\s*:.*?(?=\s\u2192\s|;\s[^;]{1,60}(?::\s| changed)|$)/g, PROTECTED_IN_TEXT);
		}
		return line;
	}).join('\n');
}
