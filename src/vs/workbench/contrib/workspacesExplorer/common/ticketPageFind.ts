/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-262: finding text in a ticket page. This part knows no page: it searches texts and says which find is the same one
 * after the page was drawn anew.
 */

/** More finds than this are not marked; the count then ends with a plus sign. */
export const FIND_LIMIT = 5000;

/** Upper and lower case are the same, and so are all kinds of space. The result is exactly as long as the text, so a place in it is a place in the text. */
export function foldText(text: string): string {
	const low = text.toLowerCase();
	const same = low.length === text.length ? low : Array.from(text, c => c.toLowerCase().length === c.length ? c.toLowerCase() : c).join('');
	return same.replace(/\s/g, ' ');
}

/** Where `query` (already folded) begins in `folded`: one after the other, never overlapping. */
export function placesIn(folded: string, query: string, limit = FIND_LIMIT): number[] {
	const places: number[] = [];
	if (query) {
		for (let at = folded.indexOf(query); at >= 0 && places.length < limit; at = folded.indexOf(query, at + query.length)) {
			places.push(at);
		}
	}
	return places;
}

/** What identifies a find: the element or text it begins in, the place in it, and the card. */
export interface IFindPlace {
	readonly node: object;
	readonly at: number;
	/** The card of the page; '' outside every card. */
	readonly card: string;
}

/**
 * The find the user was at, among the finds after the page changed: the same place; else the one with the same number in
 * the same card; else the one with the same number on the page. -1: there is none any more.
 */
export function keepFind(before: readonly IFindPlace[], index: number, after: readonly IFindPlace[]): number {
	const was = before[index];
	if (!was || !after.length) {
		return -1;
	}
	const same = after.findIndex(f => f.node === was.node && f.at === was.at);
	if (same >= 0) {
		return same;
	}
	const number = before.slice(0, index).filter(f => f.card === was.card).length;
	const inCard = after.flatMap((f, i) => f.card === was.card ? [i] : []);
	return inCard.length ? inCard[Math.min(number, inCard.length - 1)] : Math.min(index, after.length - 1);
}

/** "All steps (12)" of three cards is "All steps (3)": the names of the closed parts, each once with how many there are. */
export function closedPartNames(names: readonly string[]): string {
	const count = new Map<string, number>();
	for (const name of names) {
		const short = name.replace(/\s*\(\d+\)\s*$/, '').trim() || 'Other';
		count.set(short, (count.get(short) ?? 0) + 1);
	}
	return [...count].map(([name, n]) => n > 1 ? `${name} (${n})` : name).join(', ');
}
