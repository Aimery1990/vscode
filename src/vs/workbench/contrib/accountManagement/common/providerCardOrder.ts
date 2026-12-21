/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-189: Settings > AI LLM Providers shows one provider card at a time, chosen in the "Provider card" picker.
 * Order of the cards in the picker:
 * 1. Enabled keys first, in the order they were saved (their relative order never changes).
 * 2. Disabled keys (greyed out) last, also in the order they were saved.
 * The order is worked out when the page is opened. While the page stays open (a change in a card redraws it) the entries
 * keep their places, so a card the user just disabled does not jump away in the list; it moves down on the next open.
 * Keys added while the page is open go after the last enabled card. A disabled card's entry ends with " (disabled)".
 */

export interface IOrderableProvider {
	readonly id: string;
	readonly isEnabled?: boolean;
}

const isOn = (p: IOrderableProvider) => p.isEnabled !== false;

/**
 * The cards in display order. `kept`: the ids in the order shown before this redraw (undefined when the page is opened):
 * known cards keep that order, new ones go after the last enabled one, removed ones are dropped.
 */
export function orderProviderCards<T extends IOrderableProvider>(providers: readonly T[], kept?: readonly string[]): T[] {
	if (!kept) {
		return [...providers.filter(isOn), ...providers.filter(p => !isOn(p))];
	}
	const byId = new Map(providers.map(p => [p.id, p]));
	const known: T[] = [];
	for (const id of kept) {
		const p = byId.get(id);
		if (p && !known.includes(p)) {
			known.push(p);
		}
	}
	const added = providers.filter(p => !known.includes(p));
	if (added.length === 0) {
		return known;
	}
	let lastOn = -1;
	known.forEach((p, i) => { if (isOn(p)) { lastOn = i; } });
	return [...known.slice(0, lastOn + 1), ...orderProviderCards(added), ...known.slice(lastOn + 1)];
}

/**
 * The scrollTop that puts the anchor (the card being edited) back where it was on screen after a redraw.
 * `anchorTopBefore` / `anchorTopAfter`: the anchor's top relative to the scroll area's content (undefined: no anchor,
 * keep the old scrollTop). The result is clamped to 0..maxScrollTop.
 */
export function restoredScrollTop(scrollTopBefore: number, anchorTopBefore: number | undefined, anchorTopAfter: number | undefined, maxScrollTop: number): number {
	const wanted = anchorTopBefore === undefined || anchorTopAfter === undefined ? scrollTopBefore : scrollTopBefore + (anchorTopAfter - anchorTopBefore);
	return Math.max(0, Math.min(Math.max(0, maxScrollTop), wanted));
}

/** Label of the picker. */
export const PROVIDER_CARD_PICKER_LABEL = 'Provider card';
/** Added to the picker entry of a disabled card. */
export const PROVIDER_CARD_DISABLED_SUFFIX = ' (disabled)';
/** Storage key (per account, application scope) of the card chosen last in the picker: the key id. */
export const PROVIDER_CARD_SELECTED_STORAGE_KEY = 'anyagent.settings.aiProviders.selectedCard';

/** The card to show: the stored one while it exists, else the first in the list (undefined: no cards). */
export function selectedProviderCard(orderedIds: readonly string[], stored: string | undefined): string | undefined {
	return stored && orderedIds.includes(stored) ? stored : orderedIds[0];
}

/** The card to show after `deletedId` is deleted: the next one in the list, else the one before (undefined: none left). */
export function selectionAfterDelete(orderedIds: readonly string[], deletedId: string): string | undefined {
	const i = orderedIds.indexOf(deletedId);
	const rest = orderedIds.filter(id => id !== deletedId);
	if (i < 0) {
		return rest[0];
	}
	return rest[i] ?? rest[i - 1];
}
