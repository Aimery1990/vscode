/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-264 (ANYAG-1045): what a run writes to disk (its log, the card's steps and answer, the progress Continue goes on
 * from) never holds what came from a protected location. A marker says that something was left out there. The words are
 * the same everywhere; what is protected is decided in browser/runLogProtection.ts only. Pure.
 */

/** In place of a call, a result or a text. */
export const PROTECTED_NOT_RECORDED = 'Protected content, not recorded.';
/** The same inside a text. */
export const PROTECTED_IN_TEXT = `[${PROTECTED_NOT_RECORDED}]`;

/** What the model is told on Continue about the markers in its saved progress. */
export const PROTECTED_ON_CONTINUE = `"${PROTECTED_NOT_RECORDED}" stands for something from a protected location: it is not saved. If you need it, read it again (the user may be asked).`;

/** A text for the AI: when something in it was not saved, with the word that it can be read again. */
export const withReadAgain = (text: string): string => text.includes(PROTECTED_NOT_RECORDED) ? `${text}\n\n${PROTECTED_ON_CONTINUE}` : text;

/** Fields of a saved run that hold a fixed word or a setting of AnyAgent, never a text of the run. */
const FIXED: ReadonlySet<string> = new Set([
	'k', 'kind', 'state', 'tool', 'open', 'by', 'verdict', 'said', 'check', 'level', 'outcome', 'output', 'stopReason', 'back', 'note', 'auto', 'made', 'progress', 'model', 'provider',
	'usedSettings', 'startedAt', 'savedAt', 'lastExecuted', 'restorePoints'
]);

/** What a step that touched a protected location does not say. */
const LEFT_OUT: ReadonlySet<string> = new Set(['act', 'got', 'target', 'madeWhat']);

/**
 * A copy of a saved run (or a part of it) with `text` applied to its texts. A step of the plan's timeline that touched a
 * protected location keeps its number, item, tool, state and reason; what it did and what came back are the marker.
 * AI-07: `job` stays as it is: an id, counts and the name of a log, and with a mask in that name the job is not found.
 */
export function mapRecordTexts<T>(value: T, text: (t: string) => string, key = ''): T {
	const map = (v: unknown, k: string): unknown => {
		if (k === 'job') {
			return v;
		}
		if (typeof v === 'string') {
			return FIXED.has(k) ? v : text(v);
		}
		if (Array.isArray(v)) {
			return v.map(x => map(x, k));
		}
		if (v && typeof v === 'object') {
			const o = v as Record<string, unknown>;
			const left = o.k === 'step' && o.protected;
			return Object.fromEntries(Object.entries(o).map(([name, x]) => [name, left && x !== undefined && LEFT_OUT.has(name) ? PROTECTED_NOT_RECORDED : map(x, name)]));
		}
		return v;
	};
	return map(value, key) as T;
}

/** A time as AnyAgent writes it: thousands of them in a long run, and nothing to mask in one. */
const TIME = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/;

/**
 * UI-236: the same rule for a large thing of which little is read: a view of it (only for reading) that applies `text` to
 * a whole text when it is read, so nothing comes out without it, and what nobody reads costs nothing. The same object
 * gives the same view.
 */
export function lazyRecordTexts<T extends object>(value: T, text: (t: string) => string): T {
	const views = new WeakMap<object, object>();
	const known = new Map<string, string>();
	const masked = (t: string) => {
		let r = known.get(t);
		if (r === undefined) {
			known.set(t, r = TIME.test(t) ? t : text(t));
		}
		return r;
	};
	const view = <V extends object>(o: V, key: string): V => {
		let v = views.get(o);
		if (!v) {
			const list = Array.isArray(o);
			const left = (o as { k?: unknown; protected?: unknown }).k === 'step' && !!(o as { protected?: unknown }).protected;
			views.set(o, v = new Proxy(o, {
				get: (of, name) => {
					const x: unknown = Reflect.get(of, name);
					if (typeof name === 'symbol' || typeof x === 'function' || x === undefined || x === null) {
						return x;
					}
					const k = list ? key : name;
					if (k === 'job') {
						return x;
					}
					if (left && LEFT_OUT.has(k)) {
						return PROTECTED_NOT_RECORDED;
					}
					return typeof x === 'string' ? FIXED.has(k) ? x : masked(x) : typeof x === 'object' ? view(x, k) : x;
				},
				set: () => false
			}));
		}
		return v as V;
	};
	return view(value, '');
}

/** The answer of a run (a text, or the JSON a card asked for: any field of it may hold anything). */
export function mapAnswer(value: unknown, text: (t: string) => string): unknown {
	if (typeof value === 'number') {
		return text(String(value)) === String(value) ? value : PROTECTED_NOT_RECORDED;
	}
	return typeof value === 'string' ? text(value) : Array.isArray(value) ? value.map(v => mapAnswer(v, text))
		: value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapAnswer(v, text)])) : value;
}
