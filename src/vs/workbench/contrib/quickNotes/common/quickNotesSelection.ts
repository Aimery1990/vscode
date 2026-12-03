/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-88: multi-select of Quick Notes cards with the standard modifiers (Cmd / Ctrl+click toggles a card, Shift+click
 * selects the range from the anchor, Cmd / Ctrl+A selects all, Escape clears).
 */

export interface IQuickNoteSelection {
	readonly selected: ReadonlySet<string>;
	/** The card a Shift+click range starts from (the last card clicked with Cmd / Ctrl, or without Shift). */
	readonly anchor?: string;
}

export const EMPTY_QUICK_NOTE_SELECTION: IQuickNoteSelection = { selected: new Set() };

export interface IQuickNoteClickModifiers {
	/** Cmd on macOS, Ctrl elsewhere. */
	readonly toggle: boolean;
	readonly range: boolean;
}

/**
 * The selection after a click on card `id`. `order` is the order of the cards on screen; `fallbackAnchor` (e.g. the
 * card being edited) starts a Shift range when there is no anchor yet. A click without modifiers clears the
 * selection (a single card is used as before, without being selected).
 */
export function applyQuickNoteClick(order: readonly string[], current: IQuickNoteSelection, id: string, mods: IQuickNoteClickModifiers, fallbackAnchor?: string): IQuickNoteSelection {
	if (mods.range) {
		const anchor = current.anchor && order.includes(current.anchor) ? current.anchor : (fallbackAnchor && order.includes(fallbackAnchor) ? fallbackAnchor : id);
		const a = order.indexOf(anchor);
		const b = order.indexOf(id);
		if (b < 0) {
			return current;
		}
		const [from, to] = a <= b ? [a, b] : [b, a];
		const range = order.slice(from, to + 1);
		// Cmd / Ctrl+Shift adds the range to the selection; Shift alone replaces it
		const selected = new Set(mods.toggle ? [...current.selected, ...range] : range);
		return { selected, anchor };
	}
	if (mods.toggle) {
		const selected = new Set(current.selected);
		if (selected.has(id)) {
			selected.delete(id);
		} else {
			selected.add(id);
		}
		return { selected, anchor: id };
	}
	return { selected: new Set(), anchor: id };
}

export function selectAllQuickNotes(order: readonly string[]): IQuickNoteSelection {
	return { selected: new Set(order), anchor: order[0] };
}

/** The selection without the notes that no longer exist (order kept as on screen). */
export function pruneQuickNoteSelection(order: readonly string[], current: IQuickNoteSelection): IQuickNoteSelection {
	const selected = new Set(order.filter(id => current.selected.has(id)));
	const anchor = current.anchor && order.includes(current.anchor) ? current.anchor : undefined;
	return selected.size === current.selected.size && anchor === current.anchor ? current : { selected, anchor };
}

/** The notes a Delete acts on: every selected note when `id` is one of them, else just `id`. */
export function notesToDelete(order: readonly string[], current: IQuickNoteSelection, id?: string): string[] {
	if (id === undefined || current.selected.has(id)) {
		return order.filter(n => current.selected.has(n));
	}
	return [id];
}

/** "Delete Note" / "Delete 3 Notes" (menu label) and "Delete 3 notes?" (confirmation). */
export function deleteNotesLabel(count: number): string {
	return count === 1 ? 'Delete Note' : `Delete ${count} Notes`;
}

export function deleteNotesQuestion(count: number): string {
	return count === 1 ? 'Delete this note?' : `Delete ${count} notes?`;
}
