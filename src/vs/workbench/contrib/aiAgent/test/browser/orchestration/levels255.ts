/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isHTMLElement } from '../../../../../../base/browser/dom.js';

/*
 * UI-255: whoever follows red in the view of a run that is over comes to what failed: a row is red when, and only when,
 * something red is inside, down to the check itself. Yellow the same: a row that has something not checked is never without
 * a colour.
 */

const all = (el: Element, selector: string) => [...el.querySelectorAll<HTMLElement>(selector)];
const inside = (el: Element, selector: string) => [...el.children].filter(isHTMLElement).filter(x => x.localName !== 'summary').flatMap(x => [...(x.matches(selector) ? [x] : []), ...all(x, selector)]);
const RED = '.job-tone-bad';
const YELLOW = '.job-tone-warn';
/** Here the way ends. */
const END = '.job-case, .job-long-point, .job-try, .job-call';

/** Opens every row, also those that come with it. */
export function openAll(root: HTMLElement): number {
	for (let n = 0; n < 5000; n++) {
		const closed = all(root, 'details.job-fold:not([open]):not(.job-history):not(.job-all-calls):not(.job-call):not(.job-try)')[0];
		if (!closed) {
			return n;
		}
		closed.querySelector<HTMLElement>('summary')!.click();
	}
	throw new Error('rows without end');
}

/** Every row whose colour does not fit what is in it. All rows must be open. */
export function levelFaults(root: HTMLElement): string[] {
	const faults: string[] = [];
	for (const el of all(root, 'details.job-fold[open], .job-req:not(details)')) {
		const head = el.querySelector(':scope > summary, :scope > .job-asked-head');
		if (!head) {
			continue;
		}
		const name = `${el.dataset.row ?? el.className}: ${head.textContent?.slice(0, 120)}`;
		const has = (tone: string) => !!head.querySelector(tone);
		const [red, yellow] = [RED, YELLOW].map(tone => inside(el, tone).filter(x => x !== head && !head.contains(x)));
		if (red.length && !has(RED)) {
			faults.push(`not red, but in it is ${red[0].closest('summary, div')?.textContent?.slice(0, 80)} <- ${name}`);
		}
		const isPoint = el.matches(END) || el.matches('.job-req') && !el.querySelector('.job-checks');
		if (has(RED) && !red.length && !isPoint) {
			faults.push(`red without anything red in it <- ${name}`);
		}
		if (yellow.length && !has(YELLOW) && !has(RED)) {
			faults.push(`no colour, but in it is ${yellow[0].closest('summary, div')?.textContent?.slice(0, 80)} <- ${name}`);
		}
	}
	const goal = root.querySelector('.job-head .job-icon');
	const below = all(root, `.job-parts > :not(.job-head) ${RED}`);
	if (goal && goal.matches(RED) !== below.length > 0) {
		faults.push(`the goal is ${goal.className}, and ${below.length} are red below it`);
	}
	return faults;
}
