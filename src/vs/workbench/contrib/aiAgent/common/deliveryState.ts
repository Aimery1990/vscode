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
	/** UI-243: the same as single points, when there are several. */
	readonly points?: readonly string[];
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
			delete it.uncheckedPoints;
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
			if (u.points && u.points.length > 1) {
				it.uncheckedPoints = [...u.points];
			}
		}
	}
	if (v?.leftOut.length) {
		const title = `${LEFT_OUT_TITLE}: ${v.leftOut.join('; ')}`;
		const had = t.items.find(i => i.leftOut);
		if (had) {
			delete had.unchecked;
			delete had.uncheckedPoints;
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

/** UI-243: everything asked for is done, and a few things could not be checked. It is shown like "Done", in a calmer form: nobody has to repair anything. */
export const DONE_CONDITIONALLY = 'Done conditionally';

/** UI-257: the same, but more than half of what the user asked for could not be checked: nobody knows whether it is right. */
export const NOT_CHECKED = 'Not checked';

/** How many things the user asked for, and how many of them could not be checked. */
export interface IAskedCounts { readonly all: number; readonly unseen: number }

/** The rule, for every place that shows it (the website gets what comes out of it). Exactly half is not more than half. */
export const isMostlyUnchecked = ({ all, unseen }: IAskedCounts) => unseen * 2 > all;

/** `runShortfall` as the user reads it. What is saved, and what a workflow gets, keeps the words of `runShortfall`. */
export function shownShortfall({ intent, job }: { readonly intent?: IIntentTimeline; readonly job?: unknown }): string | undefined {
	const open = runShortfall(intent);
	// (a run from before the agent engine has no list of what was asked for: its items are it)
	const asked = intent?.asked ?? (intent && !job ? { all: intent.items.length, unseen: intent.items.filter(it => it.state === 'unchecked').length } : undefined);
	return open === DONE_CONDITIONALLY && asked && isMostlyUnchecked(asked) ? NOT_CHECKED : open;
}

/** The words of a run that are saved, for those the user reads. */
export const savedShortfall = (shown: string | undefined) => shown === NOT_CHECKED ? DONE_CONDITIONALLY : shown;

/** A saved run with the count that runs from before UI-257 do not have (from the log of the run). The saved one stays as it is. */
export function withAsked<T extends { readonly intent?: IIntentTimeline }>(run: T, asked: IAskedCounts | undefined): T {
	return asked && run.intent && !run.intent.asked ? { ...run, intent: { ...run.intent, asked } } : run;
}

/** UI-243: the things to look at of a run that is done conditionally, one line each (ticket.js of the website has the same). */
export function thingsToLookAt(t: IIntentTimeline | undefined): string[] {
	return runShortfall(t) !== DONE_CONDITIONALLY ? [] : [
		...t!.items.filter(it => it.state === 'unchecked').flatMap(it => (it.uncheckedPoints ?? [it.unchecked ?? 'not checked']).map(p => `${it.title}: ${p}`)),
		...(t!.testsNotRun ?? []).map(x => `Existing test not run, or failed: ${x}`)
	];
}

/** What an ended run left open, for its header: undefined when nothing is. */
export function runShortfall(t: IIntentTimeline | undefined): string | undefined {
	if (!t?.ended) {
		return undefined;
	}
	return t.items.some(leftOutOpen) ? 'Finished, not all done' : t.items.some(it => it.state === 'unchecked') || t.testsNotRun?.length ? DONE_CONDITIONALLY : undefined;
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
