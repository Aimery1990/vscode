/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isHTMLElement } from '../../../../base/browser/dom.js';

/*
 * UI-264: what is unfolded on a ticket page, for a page that is drawn anew. The records of an AI Agent card are not in
 * here: the card remembers them itself, also while its steps change (openStateOf in aiAgentComponentView.ts).
 */

/** Card name, class of the foldable part and its number in the card: open or not. */
export type PageFolds = ReadonlyMap<string, boolean>;

const REMEMBERS_ITSELF = 'ai-agent-run-view';

function foldsOf(page: HTMLElement, cards: ReadonlyMap<string, HTMLElement>): Map<string, HTMLDetailsElement> {
	const names = new Map([...cards].map(([name, el]) => [el, name]));
	const found = new Map<string, HTMLDetailsElement>();
	const walk = (el: HTMLElement, card: string) => {
		if (el.tagName === 'DETAILS') {
			const part = `${card} ${el.classList.item(0) ?? ''}`;
			let n = 0;
			while (found.has(`${part} ${n}`)) {
				n++;
			}
			found.set(`${part} ${n}`, el as HTMLDetailsElement);
		}
		for (const child of el.children) {
			if (isHTMLElement(child) && !child.classList.contains(REMEMBERS_ITSELF)) {
				walk(child, names.get(child) ?? card);
			}
		}
	};
	walk(page, '');
	return found;
}

export function readFolds(page: HTMLElement, cards: ReadonlyMap<string, HTMLElement>): PageFolds {
	return new Map([...foldsOf(page, cards)].map(([key, el]) => [key, el.open]));
}

export function putFolds(page: HTMLElement, cards: ReadonlyMap<string, HTMLElement>, folds: PageFolds): void {
	for (const [key, el] of foldsOf(page, cards)) {
		const isOpen = folds.get(key);
		if (isOpen !== undefined && el.open !== isOpen) {
			el.open = isOpen;
		}
	}
}
