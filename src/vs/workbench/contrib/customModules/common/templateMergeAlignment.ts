/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ICustomField, ICustomModule, IStatusDefinition } from '../../entityPersistence/common/entityPersistence.js';
import { matchTemplateFields, normalizeTemplateFields, structuralFields } from './templateSnapshot.js';
import { ITemplateMergeRow, templateStatuses } from './templateMergeRows.js';

/*
 * UI-61: the merge panel as an aligned two-way diff (like Beyond Compare): one line per item, the workspace's version
 * on the left, the new global version on the right.
 * - An item on both sides sits on one line (unchanged, or Modified with what changed, renames included); the pairing is
 *   the diff engine's (components: id, then name, then previous name; statuses: id).
 * - An item only on the right (New) has an empty placeholder on the left, an item only on the left (Deleted) one on
 *   the right, interleaved where it belongs.
 * - Order: the new version's order; a deleted item comes right after the item it followed on the left.
 * - Settings (name, icon, after-run defaults, ...) that differ: one line each, the old value left, the new right.
 * Every merge row (templateMergeRows) is on exactly one line (a deleted item's line carries its Hide / Keep visible).
 */

export type AlignedSection = 'components' | 'statuses' | 'settings';
export type AlignedChange = 'same' | 'added' | 'removed' | 'modified';

export interface IAlignedCell {
	/** The item's name as shown, e.g. `Notes (textarea)`, `Archived · Removed`, a setting's value. */
	readonly text: string;
	/** Components: the component id; statuses: the status id. */
	readonly id?: string;
	/** Statuses: the status color (a dot). */
	readonly color?: string;
}

export interface IAlignedMergeRow {
	readonly section: AlignedSection;
	readonly change: AlignedChange;
	/** Missing: a placeholder on that side. */
	readonly left?: IAlignedCell;
	readonly right?: IAlignedCell;
	/** Settings: the setting's name, shown on both sides. */
	readonly caption?: string;
	/** What changed (Modified), e.g. `renamed from "Notes", default value`. */
	readonly detail?: string;
	/** Modified lines: the badges, `Renamed` and / or `Modified` (a rename alone is only `Renamed`). */
	readonly badges?: readonly ('Renamed' | 'Modified')[];
	/** The merge row of this line (none for unchanged lines). */
	readonly row?: ITemplateMergeRow;
}

/**
 * Two-way alignment of two ordered lists given their pairs (`leftIndex` ↔ `rightIndex`): the right list's order, each
 * right item with its pair (or none), each unpaired left item right after the line of the left item before it (at the
 * top when there is none). Unpaired left items that follow each other stay in their order.
 */
export function alignTwoWay(leftCount: number, rightCount: number, pairs: readonly { left: number; right: number }[]): { left?: number; right?: number }[] {
	const leftOf = new Map<number, number>();
	const paired = new Set<number>();
	for (const p of pairs) {
		leftOf.set(p.right, p.left);
		paired.add(p.left);
	}
	const lines: { left?: number; right?: number }[] = [];
	for (let r = 0; r < rightCount; r++) {
		lines.push(leftOf.has(r) ? { left: leftOf.get(r), right: r } : { right: r });
	}
	for (let l = 0; l < leftCount; l++) {
		if (paired.has(l)) {
			continue;
		}
		// after the line holding the nearest earlier left item (paired, or an unpaired one already placed)
		let at = 0;
		for (let prev = l - 1; prev >= 0; prev--) {
			const idx = lines.findIndex(x => x.left === prev);
			if (idx >= 0) {
				at = idx + 1;
				break;
			}
		}
		lines.splice(at, 0, { left: l });
	}
	return lines;
}

/** `renamed from "X"` alone: Renamed; with other changes: Renamed + Modified; no rename: Modified. */
function modifiedBadges(detail: string): ('Renamed' | 'Modified')[] {
	const renamed = /(^|, )renamed from "/.test(detail);
	const onlyRenamed = /^renamed from "[^"]*"$/.test(detail);
	return renamed ? (onlyRenamed ? ['Renamed'] : ['Renamed', 'Modified']) : ['Modified'];
}

const componentText = (f: ICustomField) => `${f.label || f.id}${f.type ? ` (${f.type})` : ''}`;
const statusText = (s: IStatusDefinition) => s.label === s.category ? s.label : `${s.label} · ${s.category}`;
const lower = (s: string | undefined) => (s || '').toLowerCase();

/** The aligned lines of the merge panel for this workspace's template (`from`) and the new global version (`to`). */
export function alignedMergeRows(from: ICustomModule, to: ICustomModule, rows: readonly ITemplateMergeRow[]): IAlignedMergeRow[] {
	const out: IAlignedMergeRow[] = [];
	const rowByKey = new Map(rows.map(r => [r.key, r]));

	// components (the old side without Legacy cards, as the diff engine compares them)
	const oldFields = structuralFields(normalizeTemplateFields(from));
	const newFields = normalizeTemplateFields(to);
	const match = matchTemplateFields(oldFields, newFields);
	for (const line of alignTwoWay(oldFields.length, newFields.length, match.pairs.map(p => ({ left: p.oldIndex, right: p.newIndex })))) {
		const o = line.left !== undefined ? oldFields[line.left] : undefined;
		const n = line.right !== undefined ? newFields[line.right] : undefined;
		const row = n && o ? rowByKey.get(`component:modified:${n.id}`) : n ? rowByKey.get(`component:added:${n.id}`) : rowByKey.get(`component:deleted:${o!.id}`);
		out.push({
			section: 'components',
			change: !o ? 'added' : !n ? 'removed' : row ? 'modified' : 'same',
			...(o ? { left: { text: componentText(o), id: o.id } } : {}),
			...(n ? { right: { text: componentText(n), id: n.id } } : {}),
			...(row?.detail ? { detail: row.detail, badges: modifiedBadges(row.detail) } : {}),
			...(row ? { row } : {})
		});
	}

	// statuses (paired by id, as the status rows are)
	const oldStatuses = templateStatuses(from), newStatuses = templateStatuses(to);
	const statusPairs = newStatuses.flatMap((s, right) => {
		const left = oldStatuses.findIndex(o => lower(o.id) === lower(s.id));
		return left >= 0 ? [{ left, right }] : [];
	});
	for (const line of alignTwoWay(oldStatuses.length, newStatuses.length, statusPairs)) {
		const o = line.left !== undefined ? oldStatuses[line.left] : undefined;
		const n = line.right !== undefined ? newStatuses[line.right] : undefined;
		const row = rowByKey.get(`status:${(n ?? o)!.id}`);
		out.push({
			section: 'statuses',
			change: !o ? 'added' : !n ? 'removed' : row ? 'modified' : 'same',
			...(o ? { left: { text: statusText(o), id: o.id, color: o.color } } : {}),
			...(n ? { right: { text: statusText(n), id: n.id, color: n.color } } : {}),
			...(row?.detail ? { detail: row.detail, badges: modifiedBadges(row.detail) } : {}),
			...(row ? { row } : {})
		});
	}

	// settings that differ: "<name>: <old> → <new>" split into the two sides
	for (const row of rows.filter(r => r.kind === 'setting')) {
		const m = /^(.*?): (.*) → (.*)$/.exec(row.label);
		const [caption, before, after] = m ? [m[1], m[2], m[3]] : [row.label, '', ''];
		out.push({
			section: 'settings',
			change: row.change,
			caption,
			...(row.change !== 'added' ? { left: { text: before } } : {}),
			...(row.change !== 'removed' ? { right: { text: after } } : {}),
			row
		});
	}
	return out;
}
