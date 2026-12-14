/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { decodeTicketFieldText } from './ticketFieldStore.js';

/**
 * CI-109: the component values ("Self Defined Data") of a ticket.md, and how the ticket page saves them without
 * losing what a run wrote in the meantime.
 *
 * The page keeps every value in memory and used to write ALL of them back on each save. A run started elsewhere
 * (workflow, AI, CLI) that wrote its results after the page loaded was overwritten by the next page save, e.g. a
 * Python card's new output / exit code went back to the previous run. A save now merges three versions of each value:
 * - `base`: the value when the page last loaded or saved the file (what the page's edits started from);
 * - `ours`: the page's value now;
 * - `theirs`: the value in the file now.
 * Only what the page changed is written; what changed in the file is kept. When both changed the same value, a JSON
 * object value (a component's settings + last result) is merged property by property; a property changed on both
 * sides keeps the file's (the run's) value, and so does a plain text value changed on both sides.
 */

export interface IMergeOptions {
	/** Who wins a value (or JSON property) both sides changed differently: the file (default, a page save) or `ours` (a run's write-back). */
	readonly preferOnClash?: 'theirs' | 'ours';
	/** A value the file no longer has stays removed even when `ours` changed it (default: `ours` is kept). */
	readonly keepFileDeletions?: boolean;
}

/** Values of the ticket.md lines, as the ticket page reads them. */
export interface ITicketMdValues {
	/** `- **Key**: value` lines outside "Self Defined Data". */
	readonly metadata: Record<string, string>;
	/** `  - **Key**: value` lines (and their continuation lines) inside "Self Defined Data". */
	readonly custom: Record<string, string>;
}

/**
 * Reads the values of a (resolved) ticket.md text. CI-158: a value in its exact one line form (`@text:"..."`, a resolved
 * read with `form: 'exact'`) is decoded to the exact value (not trimmed).
 */
export function parseTicketMdValues(ticketContent: string): ITicketMdValues {
	const metadata: Record<string, string> = {};
	const custom: Record<string, string> = {};
	const exact = new Set<string>();
	let inSelfDefined = false;
	let currentCustomKey: string | null = null;
	for (const line of ticketContent.split(/\r?\n/)) {
		if (line.startsWith('### Self Defined Data')) {
			inSelfDefined = true;
			currentCustomKey = null;
			continue;
		}
		if (line.startsWith('### ') || (line.startsWith('## ') && !line.startsWith('## Overview'))) {
			inSelfDefined = false;
			currentCustomKey = null;
		}
		const match = line.match(/^\s*-\s*\*\*([^*]+)\*\*:\s*(.*)$/);
		if (match) {
			const key = match[1].trim();
			const decoded = decodeTicketFieldText(match[2]);
			const val = decoded ?? match[2].trim().replace(/^[`'"]+|[`'"]+$/g, '');
			if (inSelfDefined && line.startsWith('  -')) {
				if (decoded !== undefined) {
					custom[key] = decoded;
					exact.add(key);
					currentCustomKey = null;
					continue;
				}
				exact.delete(key);
				if (custom[key] !== undefined && val.startsWith('{') && custom[key].trim().startsWith('{')) {
					// If duplicate entry exists in file, preserve whichever has non-empty output
					try {
						const prevObj = JSON.parse(custom[key].trim());
						const nextObj = JSON.parse(val);
						const prevOut = String(prevObj.output ?? prevObj.result ?? '').trim();
						const nextOut = String(nextObj.output ?? nextObj.result ?? '').trim();
						if (prevOut && !nextOut) {
							currentCustomKey = null;
							continue;
						}
					} catch { }
				}
				custom[key] = val;
				currentCustomKey = key;
			} else {
				if (inSelfDefined && key !== 'Self Defined Data Structure' && key !== 'Self Defined Data Value') {
					inSelfDefined = false;
				}
				metadata[key] = val;
				currentCustomKey = null;
			}
		} else if (inSelfDefined && currentCustomKey && !line.startsWith('#') && !line.startsWith('---') && !line.match(/^\s*-\s*\*\*/)) {
			if (line.trim() === '' && (custom[currentCustomKey]?.trim().startsWith('{') || custom[currentCustomKey]?.trim().startsWith('['))) {
				continue;
			}
			custom[currentCustomKey] = (custom[currentCustomKey] || '') + '\n' + line;
		}
	}
	for (const ck of Object.keys(custom)) {
		if (!exact.has(ck)) {
			custom[ck] = custom[ck].trim();
		}
	}
	return { metadata, custom };
}

export interface ICustomValuesMerge {
	/** The values to write. */
	readonly values: Record<string, string>;
	/** Keys whose value changed in the file only: the file's value is kept (the page should show it). */
	readonly external: readonly string[];
	/** Keys both sides changed, merged without a clash: the page's edit was reapplied on top of the file's value. */
	readonly reapplied: readonly string[];
	/** Keys both sides changed in the same place: the file's (the run's) value was kept over the page's edit. */
	readonly conflicts: readonly string[];
}

type JsonObject = Record<string, unknown>;

function asObject(text: string | undefined): JsonObject | undefined {
	const t = text?.trim();
	if (!t || !t.startsWith('{')) {
		return undefined;
	}
	try {
		const v = JSON.parse(t);
		return v && typeof v === 'object' && !Array.isArray(v) ? v as JsonObject : undefined;
	} catch {
		return undefined;
	}
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Property by property merge of three JSON objects; undefined when a property changed on both sides differently. */
function mergeObjects(base: JsonObject, ours: JsonObject, theirs: JsonObject, preferOurs = false): { value: JsonObject; clash: boolean } {
	const out: JsonObject = {};
	let clash = false;
	const keys = [...new Set([...Object.keys(theirs), ...Object.keys(ours), ...Object.keys(base)])];
	for (const k of keys) {
		const b = base[k], o = ours[k], t = theirs[k];
		let v: unknown;
		if (same(t, b)) {
			v = o;
		} else if (same(o, b) || same(o, t)) {
			v = t;
		} else {
			v = preferOurs ? o : t;
			clash = true;
		}
		if (v !== undefined) {
			out[k] = v;
		}
	}
	return { value: out, clash };
}

/**
 * The values a page save writes: `ours` where the page changed a value since `base`, `theirs` (the file now)
 * everywhere else. See the file comment for values both sides changed. Without a `base` (nothing loaded) the
 * page's values are written as they are.
 */
export function mergeCustomValuesForSave(base: Readonly<Record<string, string>> | undefined, ours: Readonly<Record<string, string>>, theirs: Readonly<Record<string, string>>, options: IMergeOptions = {}): ICustomValuesMerge {
	const preferOurs = options.preferOnClash === 'ours';
	if (!base) {
		return { values: { ...ours }, external: [], reapplied: [], conflicts: [] };
	}
	const values: Record<string, string> = {};
	const external: string[] = [];
	const reapplied: string[] = [];
	const conflicts: string[] = [];
	// the page's order first (it decides the order of the cards' lines), then keys only the file has
	const keys = [...new Set([...Object.keys(ours), ...Object.keys(theirs), ...Object.keys(base)])];
	for (const k of keys) {
		const b = base[k], o = ours[k], t = theirs[k];
		let v: string | undefined;
		if (t === b) {
			v = o;
		} else if (o === b || o === t) {
			v = t;
			if (o !== t) {
				external.push(k);
			}
		} else if (t === undefined) {
			if (options.keepFileDeletions) {
				// CI-110: removed from the file meanwhile (e.g. its component was deleted): it stays removed
				v = undefined;
				conflicts.push(k);
			} else {
				// the file no longer has it (e.g. rewritten without it): the page's edit is kept
				v = o;
				reapplied.push(k);
			}
		} else {
			const bo = asObject(b) ?? {}, oo = asObject(o), to = asObject(t);
			if (oo && to) {
				const m = mergeObjects(bo, oo, to, preferOurs);
				v = JSON.stringify(m.value);
				(m.clash ? conflicts : reapplied).push(k);
			} else {
				v = preferOurs ? o : t;
				conflicts.push(k);
			}
		}
		if (v !== undefined) {
			values[k] = v;
		}
	}
	return { values, external, reapplied, conflicts };
}

/**
 * CI-110: the values a ticket run writes back when it ends. The run read the values when it started and used to write
 * ALL of them back, so a page edit saved during the run was overwritten. Now:
 * - `fileAtStart`: the file's values when the run started (parsed like the page does, see {@link parseTicketMdValues});
 * - `runAtStart` / `runNow`: the run's own values at its start and at its end (so "what the run changed" is decided
 *   with one parser, never by a difference in how two readers parse the same line);
 * - `fileNow`: the file's values now (page edits saved meanwhile).
 * Only what the run changed is written over the file; everything else follows the file. A value both changed:
 * component JSON is merged property by property, the run's value wins a clash (logged by the caller). Values the run
 * left out on purpose (removed / legacy components, filtered from the run) stay removed, and a value removed from the
 * file during the run (its component was deleted) is not brought back.
 */
export function mergeRunWriteBack(fileAtStart: Readonly<Record<string, string>>, runAtStart: Readonly<Record<string, unknown>>, runNow: Readonly<Record<string, unknown>>, fileNow: Readonly<Record<string, string>>): ICustomValuesMerge {
	const text = (v: unknown): string | undefined => v === undefined || v === null ? undefined : typeof v === 'string' ? v : JSON.stringify(v);
	const ours: Record<string, string> = {};
	for (const k of Object.keys(fileAtStart)) {
		const start = text(runAtStart[k]);
		const now = text(runNow[k]);
		if (start === undefined && now === undefined) {
			continue; // not part of the run (removed / legacy component): stays removed, as before
		}
		const v = now !== start ? now : fileAtStart[k];
		if (v !== undefined) {
			ours[k] = v;
		}
	}
	for (const k of Object.keys(runNow)) {
		const now = text(runNow[k]);
		if (fileAtStart[k] === undefined && now !== undefined) {
			ours[k] = now; // added by the run (e.g. Output) or a value the file did not have yet
		}
	}
	return mergeCustomValuesForSave(fileAtStart, ours, fileNow, { preferOnClash: 'ours', keepFileDeletions: true });
}
