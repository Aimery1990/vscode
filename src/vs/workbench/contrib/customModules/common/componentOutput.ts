/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { getComponentSpec } from './componentRegistry.js';

/**
 * The output of a component (CI-72): the one value other components read through its `{var}` (and Python through
 * `TICKET_CONTEXT["<Title>"]` / the plain variable). One shape per type, shown in the `→ var` chip tooltip:
 *
 * | type                                   | output                                                        |
 * |----------------------------------------|---------------------------------------------------------------|
 * | text, textarea                         | the text                                                      |
 * | select                                 | the chosen option (text)                                      |
 * | multiselect                            | a list of the checked options (JSON list of text)             |
 * | number                                 | the number ("" when empty)                                    |
 * | date, time, datetime                   | the date / time text                                          |
 * | date_range, time_range, datetime_range | `{start, end}`                                                |
 * | dynamic_list                           | a list of rows, one dict per row keyed by the item field label |
 * | python                                 | OUTPUT, or None (null) when the script does not set it         |
 * | switch                                 | true / false                                                  |
 * | check                                  | true / false (true when the Check passed)                     |
 *
 * In `{var}` text a list / dict is written as JSON, a boolean as `true` / `false`, None as an empty text.
 * The stored ticket values (ticket.md) do not change: only the value handed to other components is normalized.
 *
 * Pure module: no I/O, no UI.
 */

/** Short descriptions of the output, by type (what the chip tooltip shows after "Output:"). */
const OUTPUT_SHAPES: Readonly<Record<string, string>> = {
	text: 'the text',
	textarea: 'the text',
	select: 'the chosen option (text)',
	single_select: 'the chosen option (text)',
	multiselect: 'list of the checked options (JSON list of text)',
	tags: 'list of the checked options (JSON list of text)',
	number: 'the number',
	date: 'date text (YYYY-MM-DD)',
	time: 'time text (HH:MM)',
	datetime: 'date-time text',
	date_range: '{start, end} (JSON object of date text)',
	time_range: '{start, end} (JSON object of time text)',
	datetime_range: '{start, end} (JSON object of date-time text)',
	dynamic_list: 'list of rows (JSON), one dict per row keyed by the item field label',
	python: 'OUTPUT, or None when the script does not set it',
	switch: 'true / false',
	boolean: 'true / false',
	check: 'true / false (true when the Check passed)'
};

/** What a component's output is, e.g. "list of rows (JSON), ..." (falls back to its registry description). */
export function describeComponentOutput(type: string | undefined): string {
	const key = (type || '').toLowerCase();
	return OUTPUT_SHAPES[key] ?? getComponentSpec(key)?.outputs.find(o => o.name === '{var}')?.description ?? 'the card\'s output';
}

const RANGE_TYPES = new Set(['date_range', 'time_range', 'datetime_range']);
const TRUE_TEXT = new Set(['true', 'yes', 'on', '1']);

function isRecord(raw: unknown): raw is Record<string, unknown> {
	return !!raw && typeof raw === 'object' && !Array.isArray(raw);
}

/** A stored switch value as a boolean ("true" / "yes" / "on" / "1" → true; anything else → false). */
export function switchOutput(raw: unknown): boolean {
	if (typeof raw === 'boolean') {
		return raw;
	}
	if (typeof raw === 'number') {
		return raw !== 0;
	}
	return TRUE_TEXT.has(String(raw ?? '').trim().toLowerCase());
}

/** A stored multiselect value (JSON array text, an array, or "A, B" text) as a list of text. */
export function multiselectOutput(raw: unknown): string[] {
	let value: unknown = raw;
	if (typeof raw === 'string') {
		const text = raw.trim();
		if (!text) {
			return [];
		}
		if (text.startsWith('[')) {
			try {
				value = JSON.parse(text);
			} catch {
				value = text;
			}
		}
		if (typeof value === 'string') {
			return value.split(',').map(s => s.trim()).filter(Boolean);
		}
	}
	return Array.isArray(value) ? value.filter(v => v !== undefined && v !== null).map(v => String(v)) : [];
}

/** A stored number value (already checked and rounded) as a number; empty or not a number (e.g. an unresolved {var}) stays as it is. */
export function numberOutput(raw: unknown): unknown {
	if (typeof raw === 'number') {
		return raw;
	}
	const text = String(raw ?? '').trim();
	if (!text) {
		return '';
	}
	const n = Number(text.replace(/,/g, ''));
	return Number.isFinite(n) ? n : raw;
}

/** A stored range value ("start ~ end", or an object with start / end) as `{start, end}`. */
export function rangeOutput(raw: unknown): { start: string; end: string } {
	if (isRecord(raw)) {
		return { start: String(raw.start ?? '').trim(), end: String(raw.end ?? '').trim() };
	}
	const text = String(raw ?? '').trim();
	if (text.startsWith('{')) {
		try {
			const parsed = JSON.parse(text);
			if (isRecord(parsed)) {
				return { start: String(parsed.start ?? '').trim(), end: String(parsed.end ?? '').trim() };
			}
		} catch {
			// plain text
		}
	}
	const at = text.indexOf('~');
	return at < 0 ? { start: text, end: '' } : { start: text.slice(0, at).trim(), end: text.slice(at + 1).trim() };
}

/**
 * The output of a data component (the value other components see) from its resolved value: switch → boolean,
 * multiselect → list, number → number, ranges → `{start, end}`; everything else unchanged.
 */
export function dataComponentOutput(type: string | undefined, value: unknown): unknown {
	const key = (type || '').toLowerCase();
	if (key === 'switch' || key === 'boolean') {
		return switchOutput(value);
	}
	if (key === 'multiselect' || key === 'tags') {
		return multiselectOutput(value);
	}
	if (key === 'number') {
		return numberOutput(value);
	}
	if (RANGE_TYPES.has(key)) {
		return rangeOutput(value);
	}
	return value;
}
