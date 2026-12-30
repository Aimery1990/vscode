/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-265: a canvas that is open while somebody else (an AI, another window) saves it: the nodes that did not change stay the
 * very objects they are, and Undo keeps working. Undo takes back the person's own steps only: what others have changed since
 * is put into the older state before it is shown.
 */

type Rec = Record<string, unknown>;

/** A change made by somebody else, between the person's own steps (both sides: the serialized canvas). */
export interface IOutsideCanvasChange {
	readonly before: string;
	readonly after: string;
}

/** The person's steps (the canvas before each of them) and the outside changes between them, oldest first. */
export type CanvasHistoryStack = (string | IOutsideCanvasChange)[];

function isRec(v: unknown): v is Rec {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Every item is an object with its own `id`: items are compared by id, not by place. */
function isIdList(v: unknown): v is Rec[] {
	return Array.isArray(v) && v.every(i => isRec(i) && typeof i.id === 'string') && new Set(v.map(i => i.id)).size === v.length;
}

/** The same content (the order of keys does not matter; not set = missing). */
export function sameContent(a: unknown, b: unknown): boolean {
	if (a === b) {
		return true;
	}
	if (Array.isArray(a) && Array.isArray(b)) {
		return a.length === b.length && a.every((v, i) => sameContent(v, b[i]));
	}
	if (isRec(a) && isRec(b)) {
		return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(k => sameContent(a[k], b[k]));
	}
	return false;
}

/** Without what drawing a canvas or opening the panel of a node writes into it: defaults (off, empty) and variables taken from the steps. */
function withoutFilledIn(v: unknown): unknown {
	if (Array.isArray(v)) {
		return v.map(withoutFilledIn);
	}
	if (!isRec(v)) {
		return v;
	}
	const steps = Array.isArray(v.pipeline) ? v.pipeline.filter(isRec) : [];
	const result: Rec = {};
	for (const [key, value] of Object.entries(v)) {
		const own = key === 'outputVariables' && Array.isArray(value) ? value.filter(o => !steps.some(s => isRec(o) && s.targetVariable === o.name && s.expression === o.expression)) : value;
		if (own !== false && own !== null && own !== '' && !(Array.isArray(own) && !own.length)) {
			result[key] = withoutFilledIn(own);
		}
	}
	return result;
}

/** Nobody has edited anything between these two (serialized) canvases. */
export function isUnedited(a: string, b: string): boolean {
	return a === b || !!a && !!b && sameContent(withoutFilledIn(JSON.parse(a)), withoutFilledIn(JSON.parse(b)));
}

function copy<T>(v: T): T {
	return v === undefined ? v : JSON.parse(JSON.stringify(v));
}

/** `target` with the change `before` -> `after` made to it; what the change does not touch stays as it is in `target`. */
export function applyOutsideChange(target: unknown, before: unknown, after: unknown): unknown {
	if (sameContent(before, after)) {
		return target;
	}
	if (sameContent(target, before)) {
		return copy(after);
	}
	if (isRec(target) && isRec(before) && isRec(after)) {
		const result: Rec = {};
		for (const key of new Set([...Object.keys(target), ...Object.keys(after)])) {
			const value = applyOutsideChange(target[key], before[key], after[key]);
			if (value !== undefined) {
				result[key] = value;
			}
		}
		return result;
	}
	if (isIdList(target) && isIdList(before) && isIdList(after)) {
		const was = new Map(before.map(i => [i.id, i])), is = new Map(after.map(i => [i.id, i])), own = new Set(target.map(i => i.id));
		const result = target.filter(i => is.has(i.id) || !was.has(i.id)).map(i => applyOutsideChange(i, was.get(i.id), is.get(i.id) ?? was.get(i.id)) as Rec);
		after.forEach((item, i) => {
			if (!was.has(item.id) && !own.has(item.id)) {
				const previous = result.findIndex(r => r.id === after[i - 1]?.id);
				result.splice(previous < 0 ? (i === 0 ? 0 : result.length) : previous + 1, 0, copy(item));
			}
		});
		return result;
	}
	return copy(after);
}

/** Lines whose start or end is not on the canvas are taken out. */
function withoutLooseLines(canvas: unknown): unknown {
	if (isRec(canvas) && Array.isArray(canvas.nodes) && Array.isArray(canvas.links)) {
		const nodes = new Set(canvas.nodes.map((n: Rec) => n?.id));
		canvas.links = canvas.links.filter((l: Rec) => nodes.has(l?.from) && nodes.has(l?.to));
	}
	return canvas;
}

/** Remembers a change made by somebody else on top of the person's steps so far. */
export function noteOutsideChange(stack: CanvasHistoryStack, change: IOutsideCanvasChange): void {
	const last = stack.at(-1);
	if (last === undefined || change.before === change.after) {
		return;
	}
	if (typeof last !== 'string') {
		stack[stack.length - 1] = { before: last.before, after: change.after };
	} else {
		stack.push(change);
	}
}

export function hasStep(stack: CanvasHistoryStack): boolean {
	return stack.some(e => typeof e === 'string');
}

/** The canvas one step back (or forward), with what others have changed since; undefined: there is no step that changes anything. */
export function takeStep(stack: CanvasHistoryStack, current: string): string | undefined {
	const now: unknown = JSON.parse(current);
	while (hasStep(stack)) {
		let entry = stack.pop()!;
		if (typeof entry !== 'string') {
			const { before, after } = entry;
			entry = stack.pop() as string;
			noteOutsideChange(stack, { before, after });
			const step = withoutLooseLines(applyOutsideChange(JSON.parse(entry), JSON.parse(before), JSON.parse(after)));
			if (!sameContent(step, now)) {
				return JSON.stringify(step);
			}
		} else if (entry !== current) {
			return entry;
		}
	}
	stack.length = 0;
	return undefined;
}

/** Brings `live` to the content of `next` in place: whatever did not change stays the very object it is (nodes, steps, components). */
export function adoptInPlace(live: Rec, next: Rec): void {
	for (const key of Object.keys(live)) {
		if (next[key] === undefined) {
			delete live[key];
		}
	}
	for (const [key, value] of Object.entries(next)) {
		const own = live[key];
		if (value === undefined || sameContent(own, value)) {
			continue;
		}
		if (isRec(own) && isRec(value)) {
			adoptInPlace(own, value);
		} else if (isIdList(own) && isIdList(value)) {
			const known = new Map(own.map(i => [i.id, i]));
			const items = value.map(item => {
				const same = known.get(item.id);
				if (same) {
					adoptInPlace(same, item);
				}
				return same ?? item;
			});
			own.splice(0, own.length, ...items);
		} else {
			live[key] = value;
		}
	}
}
