/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { IIntentItem, IIntentTimeline } from './intentPlan.js';

/*
 * CI-252: what the review of the finished work (deliveryCheck.ts) found, in the saved timeline and in the texts the user
 * sees: the item state "changed, not checked", the extra item with what was asked for but not done, the final check, the
 * header of the run and the lines under the answer. None of it counts as done.
 */

export interface IUncheckedItem {
	readonly n: number;
	/** The check that is missing, in plain words. */
	readonly missing: string;
	/** The step that tried it and could not. */
	readonly tried?: number;
}

export interface IDeliveryVerdict {
	readonly unchecked: readonly IUncheckedItem[];
	/** Requirements that are not in the work. */
	readonly leftOut: readonly string[];
	/** Existing tests of changed files that did not run (or failed). */
	readonly tests: readonly string[];
}

export function hasFindings(v: IDeliveryVerdict | undefined): boolean {
	return !!v && (v.unchecked.length > 0 || v.leftOut.length > 0 || v.tests.length > 0);
}

/** The title of the item that holds the left-out requirements starts with this. */
export const LEFT_OUT_TITLE = 'Also asked for';

const isDone = (it: IIntentItem) => it.state === 'done' || it.state === 'answered';
const leftOutOpen = (it: IIntentItem) => !!it.leftOut && it.state === 'open';

/** Takes the last review into an ENDED timeline: item states, the left-out item and the final check. No review: what an earlier round left open stays open. */
export function applyDelivery(t: IIntentTimeline, v: IDeliveryVerdict | undefined): void {
	for (const it of t.items) {
		if (v) {
			delete it.unchecked;
		} else if (isDone(it) && it.unchecked) {
			it.state = 'unchecked';
		} else if (isDone(it) && it.leftOut) {
			it.state = 'open';
		}
	}
	for (const u of v?.unchecked ?? []) {
		const it = t.items.find(i => i.n === u.n);
		if (it && isDone(it)) {
			it.state = 'unchecked';
			it.unchecked = `${u.missing}${u.tried !== undefined ? ` (tried in step ${u.tried})` : ''}`;
		}
	}
	if (v?.leftOut.length) {
		const title = `${LEFT_OUT_TITLE}: ${v.leftOut.join('; ')}`;
		const had = t.items.find(i => i.leftOut);
		if (had) {
			delete had.unchecked;
			Object.assign(had, { title, state: 'open', leftOut: [...v.leftOut] });
		} else {
			const n = Math.max(...t.items.map(i => i.n)) + 1;
			t.items.push({ n, title, doneWhen: 'each of these is in the work and was checked', output: 'change', state: 'open', leftOut: [...v.leftOut] });
			t.order.push(n);
		}
	}
	if (v?.tests.length) {
		t.testsNotRun = [...v.tests];
	}
	deliveryFinal(t);
}

/** The final check of a timeline with what the review left open: such an item is never "met", and the request is not done. */
export function deliveryFinal(t: IIntentTimeline): IIntentTimeline {
	const f = t.final;
	const left = t.items.filter(it => it.state === 'unchecked' || leftOutOpen(it));
	if (!f || !left.length) {
		return t;
	}
	const items: (typeof f.items)[number][] = f.items.filter(i => !left.some(it => it.n === i.n && it.leftOut && it.state === 'open')).map(i => {
		const it = left.find(x => x.n === i.n);
		return it ? { n: i.n, check: 'partly', why: `not checked: ${it.unchecked}`, progress: 'most', auto: true, ...(i.conclusion ? { conclusion: i.conclusion } : {}), ...(i.conclusionAuto ? { conclusionAuto: true } : {}) } : i;
	});
	for (const it of left.filter(leftOutOpen)) {
		items.push({ n: it.n, check: 'not', progress: 'none', auto: true, conclusion: `Not done: ${it.leftOut!.join('; ')}`, conclusionAuto: true });
	}
	const { doneWhy, ...rest } = f;
	// a "yes" becomes "no"; its reason ("item 1, item 7") is made from the item states where it is shown
	t.final = { ...rest, items, ...(f.done ? { done: false, doneAuto: true } : doneWhy ? { doneWhy } : {}), ...(f.next.kind === 'done' ? { next: { kind: 'continue', auto: true } } : {}) };
	return t;
}

/** The line under an item: the check that is missing. */
export function itemShortfall(it: IIntentItem): string | undefined {
	return it.unchecked ? `Not checked yet: ${it.unchecked}` : undefined;
}

/** What an ended run left open, for its header: undefined when nothing is. */
export function runShortfall(t: IIntentTimeline | undefined): string | undefined {
	if (!t?.ended) {
		return undefined;
	}
	return t.items.some(leftOutOpen) ? 'Finished, not all done' : t.items.some(it => it.state === 'unchecked') || t.testsNotRun?.length ? 'Finished, not all checked' : undefined;
}

/** What is said under the final answer (also saved with it, so the ticket and the web show it); undefined: nothing. */
export function deliveryText(t: IIntentTimeline | undefined): string | undefined {
	const unchecked = t?.items.filter(it => it.state === 'unchecked') ?? [];
	const leftOut = t?.items.find(leftOutOpen)?.leftOut ?? [];
	const tests = t?.testsNotRun ?? [];
	const blocks = [
		unchecked.length ? ['Changed, not checked:', ...unchecked.map(it => `- ${it.n}. ${it.title}: ${it.unchecked}`)] : [],
		leftOut.length ? ['Not done:', ...leftOut.map(x => `- ${x}`)] : [],
		tests.length ? ['Existing tests not run, or failed:', ...tests.map(x => `- ${x}`)] : []
	].filter(b => b.length);
	return blocks.length ? blocks.map(b => b.join('\n')).join('\n\n') : undefined;
}
