/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-172: the list of a model picker (pure, unit tested).
 * - Nothing typed: EVERY model of the credential, in its order, the current one marked (a current model that is not in
 *   the list, e.g. typed by hand earlier, is shown first so it is never hidden).
 * - Something typed: the models that contain the text (any case); when none of them is exactly the text, a first entry
 *   "use what I typed" lets the user keep a model name that is not in the list.
 */

export interface IModelPickerItem {
	readonly id: string;
	/** The current value of the field. */
	readonly current?: boolean;
	/** The typed text itself (not in the list). */
	readonly custom?: boolean;
}

export function filterModelPickerItems(models: readonly string[], query: string, current?: string): IModelPickerItem[] {
	const unique = [...new Set(models.map(m => m.trim()).filter(Boolean))];
	const cur = current?.trim() || undefined;
	const all = cur && !unique.includes(cur) ? [cur, ...unique] : unique;
	const q = query.trim();
	const lower = q.toLowerCase();
	const items: IModelPickerItem[] = (lower ? all.filter(m => m.toLowerCase().includes(lower)) : all).map(id => ({ id, current: id === cur || undefined }));
	if (q && !all.some(m => m.toLowerCase() === lower)) {
		items.unshift({ id: q, custom: true });
	}
	return items;
}

/** The item a keyboard move lands on (wraps around); -1 for an empty list. */
export function moveModelPickerIndex(index: number, delta: number, length: number): number {
	if (length <= 0) {
		return -1;
	}
	if (index < 0) {
		return delta > 0 ? 0 : length - 1;
	}
	return (index + delta + length) % length;
}
