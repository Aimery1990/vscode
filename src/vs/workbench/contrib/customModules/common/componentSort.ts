/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-72: every list of components the user sees (template designer toolbox, Freestyle toolbox, workflow Node
 * Components, Container sub-field types, Market Components, AI catalogs) is sorted alphabetically by the label
 * shown, with this ONE comparator so the lists cannot drift apart: case-insensitive, whole string (first letter,
 * then the second, ...), so "AI Prompt (Model / Agent)" sorts on that full text.
 */
export function compareComponentLabels(a: string, b: string): number {
	return (a ?? '').localeCompare(b ?? '', 'en', { sensitivity: 'base' });
}

/** A sorted copy of `items`, ordered by {@link compareComponentLabels} on `labelOf(item)` (stable for equal labels). */
export function sortByComponentLabel<T>(items: readonly T[], labelOf: (item: T) => string): T[] {
	return [...items].sort((x, y) => compareComponentLabels(labelOf(x), labelOf(y)));
}
