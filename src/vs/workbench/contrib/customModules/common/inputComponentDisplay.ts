/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-80 (group C): texts and value helpers of the input, data-entry and display component cards (ticket page) and
 * their settings panels, restyled with the shared component card style layer (componentCardStyles.ts).
 */

/** The component types restyled by UI-80 group C (input, data-entry and display components). */
export const ACC_INPUT_COMPONENT_TYPES: ReadonlySet<string> = new Set([
	'text', 'textarea', 'number', 'select', 'multiselect', 'switch', 'button_group',
	'date', 'datetime', 'time', 'date_range', 'datetime_range', 'time_range',
	'display', 'output', 'parameters', 'dynamic_list'
]);

/** Whether `type` is one of the UI-80 group C component types. */
export function isAccInputComponentType(type: string | undefined): boolean {
	return ACC_INPUT_COMPONENT_TYPES.has((type || '').toLowerCase());
}

const TYPE_LABELS: Record<string, string> = {
	text: 'Text',
	textarea: 'Textarea',
	number: 'Number',
	select: 'Dropdown',
	single_select: 'Dropdown',
	multiselect: 'Checkboxes',
	tags: 'Checkboxes',
	switch: 'Switch',
	boolean: 'Switch',
	button_group: 'Action buttons',
	date: 'Date',
	datetime: 'Date & time',
	time: 'Time',
	date_range: 'Date range',
	datetime_range: 'Date & time range',
	time_range: 'Time range',
	display: 'Display',
	output: 'Output',
	parameters: 'Inputs',
	dynamic_list: 'Container'
};

/** Short type name shown in the card's type pill (e.g. select -> "Dropdown"). */
export function accInputTypeLabel(type: string | undefined): string {
	const t = (type || 'text').toLowerCase();
	return TYPE_LABELS[t] ?? (t.charAt(0).toUpperCase() + t.slice(1).replace(/_/g, ' '));
}

/** Title of the component's settings panel / dialog (e.g. "Dropdown component settings"). */
export function accInputSettingsTitle(type: string | undefined): string {
	return `${accInputTypeLabel(type)} component settings`;
}

/** "1 option" / "3 options" style counters. */
export function formatCount(n: number, singular: string, plural = `${singular}s`): string {
	return `${n} ${n === 1 ? singular : plural}`;
}

// ---------------- date / time values ----------------

export type AccDateKind = 'date' | 'time' | 'datetime';

/** The date kind of a single or range date / time component type. */
export function dateKindOf(type: string | undefined): AccDateKind | undefined {
	switch ((type || '').toLowerCase()) {
		case 'date':
		case 'date_range':
			return 'date';
		case 'time':
		case 'time_range':
			return 'time';
		case 'datetime':
		case 'datetime_range':
			return 'datetime';
		default:
			return undefined;
	}
}

/** Whether `type` is a range (start ~ end) date / time component type. */
export function isDateRangeType(type: string | undefined): boolean {
	const t = (type || '').toLowerCase();
	return t === 'date_range' || t === 'time_range' || t === 'datetime_range';
}

/** The `type` of the native input used to edit a value of `kind`. */
export function nativeDateInputType(kind: AccDateKind): 'date' | 'time' | 'datetime-local' {
	return kind === 'datetime' ? 'datetime-local' : kind;
}

function validDate(y: number, m: number, d: number): boolean {
	if (m < 1 || m > 12 || d < 1) {
		return false;
	}
	const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
	return d <= days;
}

function normalizeTime(raw: string): string | undefined {
	const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw.trim());
	if (!m) {
		return undefined;
	}
	const h = Number(m[1]);
	const min = Number(m[2]);
	const sec = m[3] !== undefined ? Number(m[3]) : undefined;
	if (h > 23 || min > 59 || (sec !== undefined && sec > 59)) {
		return undefined;
	}
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${pad(h)}:${pad(min)}${sec !== undefined ? `:${pad(sec)}` : ''}`;
}

function normalizeDate(raw: string): string | undefined {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
	if (!m || !validDate(Number(m[1]), Number(m[2]), Number(m[3]))) {
		return undefined;
	}
	return `${m[1]}-${m[2]}-${m[3]}`;
}

/**
 * The value of a native date / time input for a stored value: '' for an empty value, `undefined` when the stored text
 * is not a valid value of `kind` (the card then shows the stored text so nothing is hidden).
 */
export function toNativeDateValue(kind: AccDateKind, stored: string | undefined): string | undefined {
	const raw = (stored ?? '').trim();
	if (!raw || raw === 'None' || raw === 'null') {
		return '';
	}
	if (kind === 'date') {
		return normalizeDate(raw);
	}
	if (kind === 'time') {
		return normalizeTime(raw);
	}
	const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2}(?::\d{2})?)$/.exec(raw);
	if (!m) {
		return undefined;
	}
	const d = normalizeDate(m[1]);
	const t = normalizeTime(m[2]);
	return d && t ? `${d}T${t}` : undefined;
}

/**
 * The stored value for a native input value. A date & time keeps the separator of the previous stored value (a space,
 * as in "2026-12-02 09:00", or the native "T"); the native "T" when there is none.
 */
export function fromNativeDateValue(kind: AccDateKind, native: string, previous?: string): string {
	const v = (native || '').trim();
	if (!v || kind !== 'datetime') {
		return v;
	}
	const useSpace = /^\d{4}-\d{2}-\d{2} \d/.test((previous || '').trim());
	return useSpace ? v.replace('T', ' ') : v;
}

/** Splits a "start ~ end" range value. */
export function splitRangeValue(stored: string | undefined): [string, string] {
	const raw = (stored ?? '').trim();
	if (!raw || raw === 'None' || raw === 'null') {
		return ['', ''];
	}
	const idx = raw.indexOf('~');
	if (idx === -1) {
		return [raw, ''];
	}
	return [raw.slice(0, idx).trim(), raw.slice(idx + 1).trim()];
}

/** Joins a range value ("start ~ end"); '' when both ends are empty. */
export function joinRangeValue(start: string, end: string): string {
	const s = (start || '').trim();
	const e = (end || '').trim();
	return s || e ? `${s} ~ ${e}` : '';
}

// ---------------- multiselect values ----------------

/** The selected options of a multiselect value (a JSON list or a comma separated text). */
export function parseMultiselectValue(value: unknown): string[] {
	if (Array.isArray(value)) {
		return value.map(v => String(v));
	}
	if (typeof value !== 'string') {
		return [];
	}
	const tr = value.trim();
	if (!tr || tr === 'None' || tr === 'null' || tr === 'undefined') {
		return [];
	}
	if (tr.startsWith('[')) {
		try {
			const parsed = JSON.parse(tr);
			if (Array.isArray(parsed)) {
				return parsed.map(v => String(v));
			}
		} catch { }
	}
	return tr.split(',').map(s => s.trim()).filter(Boolean);
}

/** The stored text of the selected options, in the format of the previous value (JSON list, else "a, b"). */
export function serializeMultiselectValue(selected: readonly string[], previous: unknown): string {
	const wasJson = Array.isArray(previous) || (typeof previous === 'string' && previous.trim().startsWith('['));
	return wasJson ? JSON.stringify(selected) : selected.join(', ');
}
