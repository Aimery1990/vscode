/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-100: hand edits of a Container (dynamic_list) card's entries, which the AI changes with `/Custom/<list>/add`,
 * `/Custom/<list>/<entry>` (null deletes) and the whole list. Entries are objects keyed by sub-field label, with an
 * optional `_title` (and `_index`, which is renumbered here).
 */

export type DynamicListEntry = Record<string, unknown>;

/** The sub-field labels of a Container template field (`itemFields`), or the keys the entries already use. */
export function dynamicListSubFieldLabels(itemFields: unknown, entries: readonly DynamicListEntry[]): string[] {
	if (Array.isArray(itemFields)) {
		const labels = itemFields.map(f => f && typeof f === 'object' ? String((f as { label?: unknown; id?: unknown }).label ?? (f as { id?: unknown }).id ?? '') : '').map(l => l.trim()).filter(Boolean);
		if (labels.length > 0) {
			return labels;
		}
	}
	const keys: string[] = [];
	for (const e of entries) {
		for (const k of Object.keys(e)) {
			if (k !== '_index' && k !== '_title' && !keys.includes(k)) {
				keys.push(k);
			}
		}
	}
	return keys;
}

function renumber(entries: readonly DynamicListEntry[]): DynamicListEntry[] {
	return entries.map((e, i) => (Object.prototype.hasOwnProperty.call(e, '_index') ? { ...e, _index: i + 1 } : { ...e }));
}

/** The list with a new empty entry at the end: titled `title` (default `Entry #n`), every sub-field "". */
export function addDynamicListEntry(entries: readonly DynamicListEntry[], subFieldLabels: readonly string[], title?: string): DynamicListEntry[] {
	const entry: DynamicListEntry = { _title: (title || '').trim() || `Entry #${entries.length + 1}` };
	for (const l of subFieldLabels) {
		entry[l] = '';
	}
	return renumber([...entries, entry]);
}

/** The list without entry `index` (0-based); unchanged for an index out of range. */
export function removeDynamicListEntry(entries: readonly DynamicListEntry[], index: number): DynamicListEntry[] {
	return index < 0 || index >= entries.length ? entries.map(e => ({ ...e })) : renumber(entries.filter((_, i) => i !== index));
}

/** The list with entry `index` (0-based) titled `title` (one line; empty removes the title). */
export function renameDynamicListEntry(entries: readonly DynamicListEntry[], index: number, title: string): DynamicListEntry[] {
	const t = title.replace(/[\r\n]+/g, ' ').trim();
	return entries.map((e, i) => {
		if (i !== index) {
			return { ...e };
		}
		const next: DynamicListEntry = { ...e };
		if (t) {
			next._title = t;
		} else {
			delete next._title;
		}
		return next;
	});
}
