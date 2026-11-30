/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-02: the ticket page's Output card has a Download button that saves the Output's actual values as a JSON file.
 * Pure helpers: building the JSON object from the Output's entries, the file name, and whether there is anything to
 * download yet. The values come from the same source as GET_OUTPUTS (the ticket's resolved output dictionary); the
 * text the card shows for an entry (what Copy All copies) is the fallback when the dictionary has no value for it.
 */

/** One entry (row) of an Output card. */
export interface IOutputDownloadEntry {
	/** The entry's name as the Output shows it; the key in the downloaded JSON (and in GET_OUTPUTS). */
	readonly key: string;
	/** Other names the same entry is known by (its field key, its output variable name), used to find its value. */
	readonly aliases?: readonly string[];
	/** The text the card shows for the entry ('' when it has no value yet). */
	readonly shownText: string;
}

export const OUTPUT_DOWNLOAD_TOOLTIP = 'Download Output as JSON';
export const OUTPUT_DOWNLOAD_EMPTY_TOOLTIP = 'Run the ticket first to download its output';

/**
 * A value as it goes into the file, types kept: '' / whitespace / undefined -> null; a string that is a JSON number,
 * boolean, null, object or array -> that value; any other string stays a string; numbers, booleans, objects, arrays
 * are kept as they are.
 */
export function outputDownloadValue(raw: unknown): unknown {
	if (raw === undefined || raw === null) {
		return null;
	}
	if (typeof raw === 'number') {
		return Number.isFinite(raw) ? raw : null;
	}
	if (typeof raw !== 'string') {
		return raw;
	}
	const trimmed = raw.trim();
	if (!trimmed) {
		return null;
	}
	if (/^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)$/.test(trimmed) || /^[[{]/.test(trimmed)) {
		try {
			return JSON.parse(trimmed);
		} catch {
			// not JSON: the text itself
		}
	}
	return raw;
}

function isEmptyValue(v: unknown): boolean {
	return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

/**
 * The JSON object of an Output: one key per entry (its shown name), in the card's order. The value is the entry's
 * value in `resolved` (the ticket's GET_OUTPUTS dictionary), looked up by its name and then its aliases; when that has
 * none, the text the card shows. No value at all -> null.
 */
export function buildOutputDownloadObject(entries: readonly IOutputDownloadEntry[], resolved?: Readonly<Record<string, unknown>> | null): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const entry of entries) {
		if (!entry.key || Object.prototype.hasOwnProperty.call(out, entry.key)) {
			continue;
		}
		let value: unknown = undefined;
		if (resolved) {
			for (const name of [entry.key, ...(entry.aliases ?? [])]) {
				if (name && Object.prototype.hasOwnProperty.call(resolved, name) && !isEmptyValue(resolved[name])) {
					value = resolved[name];
					break;
				}
			}
		}
		out[entry.key] = outputDownloadValue(isEmptyValue(value) ? entry.shownText : value);
	}
	return out;
}

/** The file's text: the Output's JSON object, pretty-printed with a 2-space indent. */
export function buildOutputDownloadJson(entries: readonly IOutputDownloadEntry[], resolved?: Readonly<Record<string, unknown>> | null): string {
	return JSON.stringify(buildOutputDownloadObject(entries, resolved), null, 2);
}

/** `<TICKET-ID>_output.json`, e.g. `ANYAG-0049_output.json` (characters a file name cannot hold become `_`). */
export function outputDownloadFileName(ticketId: string): string {
	const safe = (ticketId || '').trim().replace(/[\\/:*?"<>|\s]+/g, '_') || 'ticket';
	return `${safe}_output.json`;
}

/** True when at least one entry shows a value (the ticket has run, or a value was recorded). */
export function hasOutputDownloadData(entries: readonly Pick<IOutputDownloadEntry, 'shownText'>[]): boolean {
	return entries.some(e => (e.shownText || '').trim() !== '');
}
