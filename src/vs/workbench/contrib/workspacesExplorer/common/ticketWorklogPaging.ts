/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-41: the ticket page's Work Log card shows the entries of `worklog.md` newest first, only the newest few at first;
 * the user pages older ones in below them, in batches. Pure helpers: splitting `worklog.md` into entries, telling which end holds the newest entries, and
 * which slice to render. They only decide what the page shows: the log file and every other reader stay unchanged.
 */

import { parseWorklogHeadingTime } from './worklogTime.js';

/** Entries shown when the page opens. */
export const WORKLOG_INITIAL_COUNT = 5;
/** Entries added per click on "Show older entries". */
export const WORKLOG_PAGE_STEP = 10;

export interface IWorklogDisplayEntry {
	/** The `## ` heading text as in the file (usually a time, e.g. `2026-11-28 13:04:06 · Field changes`; old entries may
	 * use other forms): show it through `formatWorklogHeadingForDisplay` (UI-176). */
	readonly header: string;
	/** The entry's markdown body, trimmed. */
	readonly body: string;
}

/**
 * Splits `worklog.md` into its `## ` entries in file order, skipping the `# ` title and the `Overview` / `Metadata`
 * sections (same rules the page used before UI-41).
 */
export function parseWorklogEntries(workLog: string): IWorklogDisplayEntry[] {
	const logsList = workLog.split(/\r?\n##\s+/);
	if (logsList.length <= 1 && !workLog.trim().startsWith('##')) {
		return [];
	}
	const entries: IWorklogDisplayEntry[] = [];
	for (let entry of logsList) {
		entry = entry.trim();
		if (!entry) {
			continue;
		}
		if (/^##\s/.test(entry)) {
			// the file starts directly with an entry (no `# ` title)
			entry = entry.replace(/^##\s+/, '');
		} else if (entry.startsWith('#')) {
			continue; // the `# ` title block
		}
		const lines = entry.split('\n');
		const header = lines[0].trim();
		const lower = header.toLowerCase();
		if (lower === 'overview' || lower === 'metadata') {
			continue;
		}
		entries.push({ header, body: lines.slice(1).join('\n').trim() });
	}
	return entries;
}

/**
 * Sortable time key of an entry heading (any form `parseWorklogHeadingTime` reads: `YYYY-MM-DD HH:mm[:ss]`,
 * `YYYYMMDD HHmm`, ISO, with or without a time zone), in milliseconds, or `undefined` when the heading does not start
 * with a date. UI-176: a time zone is taken into account, so old (`-05:00`) and new (local) headings sort together.
 */
export function worklogHeaderTimeKey(header: string): number | undefined {
	return parseWorklogHeadingTime(header)?.date.getTime();
}

export type WorklogOrder = 'newestFirst' | 'oldestFirst';

/**
 * Which end of the file holds the newest entries: compares the first and last dated headings. Entries written by the
 * worklog storage are appended (oldest first), so that is the answer when the headings do not tell.
 */
export function detectWorklogOrder(headers: readonly string[]): WorklogOrder {
	let first: number | undefined;
	let last: number | undefined;
	for (const header of headers) {
		const key = worklogHeaderTimeKey(header);
		if (key === undefined) {
			continue;
		}
		if (first === undefined) {
			first = key;
		}
		last = key;
	}
	return first !== undefined && last !== undefined && first > last ? 'newestFirst' : 'oldestFirst';
}

/** The entries newest first: an oldest-first log (see `detectWorklogOrder`) is reversed; the file is not changed. */
export function worklogEntriesNewestFirst<T extends { readonly header: string }>(entries: readonly T[]): T[] {
	const copy = [...entries];
	return detectWorklogOrder(entries.map(e => e.header)) === 'oldestFirst' ? copy.reverse() : copy;
}

export interface IWorklogWindow {
	/** Index (into the file-order entries) of the first rendered entry. */
	readonly start: number;
	/** Index after the last rendered entry. */
	readonly end: number;
	/** Entries not rendered (the older ones). */
	readonly hiddenCount: number;
}

/** Clamps a requested shown count to `[min(initial, total), total]`. */
export function clampWorklogShownCount(requested: number | undefined, total: number): number {
	const n = requested === undefined || !Number.isFinite(requested) ? WORKLOG_INITIAL_COUNT : Math.floor(requested);
	return Math.max(Math.min(WORKLOG_INITIAL_COUNT, total), Math.min(n, total));
}

/** The newest `shown` entries, kept in file order. */
export function worklogWindow(total: number, shown: number | undefined, order: WorklogOrder): IWorklogWindow {
	const count = clampWorklogShownCount(shown, total);
	return order === 'newestFirst'
		? { start: 0, end: count, hiddenCount: total - count }
		: { start: total - count, end: total, hiddenCount: total - count };
}

/** Shown count after one "Show older entries" click. */
export function nextWorklogShownCount(shown: number, total: number): number {
	return Math.min(total, clampWorklogShownCount(shown, total) + WORKLOG_PAGE_STEP);
}

/** Label of the "Show older entries" button, e.g. `Show 10 older entries (23 more)`. */
export function worklogShowOlderLabel(hiddenCount: number): string {
	const batch = Math.min(WORKLOG_PAGE_STEP, hiddenCount);
	return `Show ${batch} older ${batch === 1 ? 'entry' : 'entries'} (${hiddenCount} more)`;
}
