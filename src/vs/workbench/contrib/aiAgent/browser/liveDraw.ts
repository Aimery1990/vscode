/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { getWindow } from '../../../../base/browser/dom.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';

/*
 * CI-248: drawing a long AI Agent run while it goes on. Every event of a run used to draw the whole run view again
 * (about 70 elements per step so far, some 28 times per step), so the window froze after some hundred steps. Now:
 * - `drawKeyed` draws the children of an element again: a part whose content did not change keeps its element (with its
 *   open / closed state, scroll position, selection and typed text), only new and changed parts are made;
 * - `DrawBudget` limits how many list rows one drawing makes (the rest follows in the next frames);
 * - `ThrottledDraw` joins the events: at most one drawing per frame, with a pause that grows with what a drawing costs,
 *   and none while the view is not visible.
 */

/** One part (a child element) of a host. */
export interface IKeyedPart {
	/** Names the part among its siblings (the order of the kept parts never changes). */
	readonly key: string;
	/** Everything the element of `create` depends on: a changed `sig` makes a new element. */
	readonly sig: string;
	create(): HTMLElement;
	/** Called on every drawing, also after `create` (a part that holds parts of its own). */
	update?(el: HTMLElement): void;
	/** A list row: it counts for the budget. */
	readonly row?: boolean;
}

/** How many rows one drawing may still make. */
export class DrawBudget {
	/** Whether rows were left for the next frame. */
	more = false;
	constructor(private left: number = Number.MAX_SAFE_INTEGER) { }

	take(): boolean {
		if (this.left <= 0) {
			this.more = true;
			return false;
		}
		this.left--;
		return true;
	}
}

interface IDrawnPart {
	el: HTMLElement;
	sig: string;
}

const drawn = new WeakMap<HTMLElement, Map<string, IDrawnPart>>();

/**
 * Draws `parts` as children of `host`, in their order. Elements made here for parts that are gone are removed; anything
 * else in `host` is left alone.
 */
export function drawKeyed(host: HTMLElement, parts: readonly IKeyedPart[], budget?: DrawBudget): void {
	let before = drawn.get(host);
	if (!before) {
		before = new Map();
		drawn.set(host, before);
	}
	if (before.size) {
		const keys = new Set(parts.map(p => p.key));
		for (const [key, part] of before) {
			if (!keys.has(key)) {
				part.el.remove();
				before.delete(key);
			}
		}
	}
	let last: HTMLElement | undefined;
	for (const p of parts) {
		let part = before.get(p.key);
		if (part && part.el.parentNode !== host) {
			before.delete(p.key); // removed by someone else
			part = undefined;
		}
		if (!part || part.sig !== p.sig) {
			if (p.row && budget && !budget.take()) {
				last = part?.el ?? last;
				continue; // as it was; the next frame draws it
			}
			const el = p.create();
			if (part) {
				part.el.replaceWith(el);
			} else if (last) {
				last.after(el);
			} else {
				host.prepend(el);
			}
			part = { el, sig: p.sig };
			before.set(p.key, part);
		}
		p.update?.(part.el);
		last = part.el;
	}
}

const ids = new WeakMap<object, number>();
let lastId = 0;

/** A number for an object that is replaced (never changed) when its content changes: a cheap `sig`. */
export function objectSig(o: object): string {
	let id = ids.get(o);
	if (id === undefined) {
		id = ++lastId;
		ids.set(o, id);
	}
	return String(id);
}

/** Shortest time between two drawings (ms). */
export const MIN_DRAW_GAP = 100;
/** The pause after a drawing: this many times what the drawing took (drawing stays below about 1/10 of the time). */
export const DRAW_GAP_FACTOR = 10;
/** Longest pause (ms). */
const MAX_DRAW_GAP = 2000;

/** The pause after a drawing that took `cost` ms. */
export function drawGap(cost: number, min = MIN_DRAW_GAP): number {
	return Math.min(MAX_DRAW_GAP, Math.max(min, cost * DRAW_GAP_FACTOR));
}

/** Whether `el` is on screen or can be scrolled to (not in a hidden tab, pane or closed section). */
export function isDrawable(el: HTMLElement): boolean {
	return el.isConnected && (typeof el.checkVisibility !== 'function' || el.checkVisibility());
}

/** Draws `el` with `draw` after `request`: many requests are one drawing; a hidden `el` waits until `retry` finds it visible. */
export class ThrottledDraw implements IDisposable {
	private dirty = false;
	private timer: number | undefined;
	private frame: number | undefined;
	private next = 0;
	private disposed = false;

	constructor(private readonly el: HTMLElement, private readonly draw: () => void, private readonly minGap = MIN_DRAW_GAP) { }

	/** Something changed. */
	request(): void {
		this.dirty = true;
		this.schedule();
	}

	/** Draws what waited while the view was hidden (called from time to time). */
	retry(): void {
		if (this.dirty) {
			this.schedule();
		}
	}

	/** Draws at once (a click of the user). */
	now(): void {
		if (this.disposed) {
			return;
		}
		this.cancel();
		this.dirty = false;
		const started = performance.now();
		try {
			this.draw();
		} finally {
			const ended = performance.now();
			this.next = ended + drawGap(ended - started, this.minGap);
		}
	}

	private schedule(): void {
		if (this.disposed || this.timer !== undefined || this.frame !== undefined || !isDrawable(this.el)) {
			return;
		}
		const win = getWindow(this.el);
		const wait = this.next - performance.now();
		if (wait > 0) {
			this.timer = win.setTimeout(() => { this.timer = undefined; this.schedule(); }, wait);
			return;
		}
		this.frame = win.requestAnimationFrame(() => {
			this.frame = undefined;
			if (this.dirty && isDrawable(this.el)) {
				this.now();
			}
		});
	}

	private cancel(): void {
		const win = getWindow(this.el);
		if (this.timer !== undefined) {
			win.clearTimeout(this.timer);
			this.timer = undefined;
		}
		if (this.frame !== undefined) {
			win.cancelAnimationFrame(this.frame);
			this.frame = undefined;
		}
	}

	dispose(): void {
		this.disposed = true;
		this.cancel();
	}
}
