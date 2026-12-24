/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { LcsDiff } from '../../../../base/common/diff/diff.js';
import { outlineOf } from '../../../../platform/projectMap/common/projectOutline.js';
import { ISyntaxCheckResult } from '../../../../platform/syntaxCheck/common/syntaxCheck.js';

/*
 * CI-258 (ANYAG-1039): what the result of anyagent_edit_file / anyagent_write_file says about the change itself, so a
 * slip is seen at once and not at the next compile: new syntax errors, functions and classes that are gone, the lines
 * around the change, and (a whole rewrite of a file that mostly stayed the same) the hint to edit instead. Pure.
 */

/** Lines shown before and after a changed place. */
const CONTEXT = 3;
/** Of a long changed place only its first and last lines are shown. */
const EDGE = 6;
const MAX_PLACES = 3;
const MAX_LINE = 160;
const MAX_GONE = 12;
const MAX_ERRORS = 5;
/** Longer texts get no list of names that are gone. */
const OUTLINE_MAX_CHARS = 1024 * 1024;
/** A file shorter than this can be rewritten without a word. */
const REWRITE_MIN_LINES = 30;
const REWRITE_KEPT = 0.6;

function linesOf(text: string): string[] {
	return text.split(/\r?\n/);
}

/** The changed places of the new text: first line (1-based) and number of lines (0: only lines taken out before it). */
interface IPlace {
	readonly line: number;
	readonly count: number;
}

function numbered(lines: readonly string[], from: number, to: number): string[] {
	const out: string[] = [];
	for (let n = Math.max(1, from); n <= Math.min(lines.length, to); n++) {
		const text = lines[n - 1];
		out.push(`${n}: ${text.length > MAX_LINE ? `${text.slice(0, MAX_LINE)}...` : text}`);
	}
	return out;
}

/** The lines around the changed places, numbered like anyagent_read_file. */
export function linesAround(after: readonly string[], places: readonly IPlace[]): string {
	const out: string[] = [];
	let shownTo = 0;
	for (const p of places.slice(0, MAX_PLACES)) {
		const last = p.line + p.count - 1;
		const from = Math.max(p.line - CONTEXT, shownTo + 1);
		if (shownTo && from > shownTo + 1) {
			out.push('...');
		}
		if (p.count > EDGE * 2 + 2) {
			out.push(...numbered(after, from, p.line + EDGE - 1), `... (${p.count - EDGE * 2} more changed lines)`, ...numbered(after, last - EDGE + 1, last + CONTEXT));
		} else {
			out.push(...numbered(after, from, last + CONTEXT));
		}
		shownTo = last + CONTEXT;
	}
	if (places.length > MAX_PLACES) {
		out.push(`(${places.length - MAX_PLACES} more changed places, the next at line ${places[MAX_PLACES].line})`);
	}
	return out.join('\n');
}

/** Functions, classes, methods and types of `before` that `after` no longer has. */
export function namesGone(path: string, before: string, after: string): string[] {
	if (before.length > OUTLINE_MAX_CHARS || after.length > OUTLINE_MAX_CHARS) {
		return [];
	}
	const names = (text: string) => outlineOf(path, text).filter(s => s[1] !== 'heading').map(([name, kind, line, , , parent]) => ({ name: parent && kind !== 'impl' ? `${parent}.${name}` : name, kind, line }));
	const now = new Set(names(after).map(s => s.name));
	return [...new Map(names(before).filter(s => !now.has(s.name)).map(s => [s.name, `${s.kind} ${s.name} (was line ${s.line})`])).values()];
}

/** The part of the result; `rewrite`: the whole file was written; `canRead`: the agent may read the file. */
export function changeFeedback(o: { readonly path: string; readonly before: string | undefined; readonly after: string; readonly rewrite: boolean; readonly canRead: boolean; readonly syntax?: ISyntaxCheckResult }): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	const after = linesOf(o.after);
	if (o.syntax?.errors.length) {
		const more = o.syntax.errors.length - MAX_ERRORS;
		out.new_syntax_errors = [
			...o.syntax.errors.slice(0, MAX_ERRORS).map(e => `line ${e.line}${e.also?.length ? ` (also line ${e.also.join(', ')})` : ''}: ${o.canRead ? `${e.message}${e.message.endsWith('.') ? '' : '.'} | ${(after[e.line - 1] ?? '').trim().slice(0, 120)}` : 'syntax error'}`),
			...(more > 0 ? [`and ${more} more`] : [])
		];
		if (o.syntax.older) {
			out.older_syntax_errors = o.syntax.older;
		}
	}
	if (o.before === undefined || !o.canRead || o.before === o.after) {
		return out;
	}
	const before = linesOf(o.before);
	const changes = new LcsDiff({ getElements: () => before }, { getElements: () => after }).ComputeDiff(false).changes;
	const removed = changes.reduce((n, c) => n + c.originalLength, 0);
	if (removed) {
		const gone = namesGone(o.path, o.before, o.after);
		if (gone.length) {
			out.no_longer_in_file = gone.length > MAX_GONE ? [...gone.slice(0, MAX_GONE), `and ${gone.length - MAX_GONE} more`] : gone;
		}
	}
	const kept = (before.length - removed) / Math.max(before.length, after.length);
	if (o.rewrite && before.length >= REWRITE_MIN_LINES && kept >= REWRITE_KEPT) {
		out.hint = `${before.length - removed} of ${before.length} lines stayed the same. For such a change use anyagent_edit_file with only the lines that change: rewriting a whole file easily loses or doubles parts of it.`;
	}
	if (changes.length && (!o.rewrite || kept >= REWRITE_KEPT)) {
		out.lines_now = linesAround(after, changes.map(c => ({ line: c.modifiedStart + 1, count: c.modifiedLength })));
	}
	return out;
}
