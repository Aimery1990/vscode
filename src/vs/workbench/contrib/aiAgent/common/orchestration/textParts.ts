/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { headTail } from '../codingTools.js';

/*
 * AI-07: the small pieces every text of the engine is made of (what a model reads), and the reading of the values a model
 * wrote: it may give a number where a text was asked for, or one line where a list was.
 */

/** The words of a text; in scripts without spaces each pair of characters. */
export function wordsOf(text: string): Set<string> {
	const t = text.toLowerCase();
	const out = new Set(t.match(/[a-z0-9_./-]+/g) ?? []);
	for (const run of t.match(/[\u3400-\u9fff]+/g) ?? []) {
		for (let i = 0; i < Math.max(1, run.length - 1); i++) {
			out.add(run.slice(i, i + 2));
		}
	}
	return out;
}

export function bullets(lines: readonly string[]): string {
	return lines.map(l => `- ${l}`).join('\n');
}

/** A titled part of a message; empty when there is nothing in it. */
export function section(title: string, text: string): string {
	return text.trim() ? `=== ${title} ===\n${text.trim()}` : '';
}

/** The parts that are there, one empty line between them. */
export function paragraphs(...texts: readonly (string | undefined | false)[]): string {
	return texts.filter(t => !!t).join('\n\n');
}

/** The beginning and the end of a text that is too long, with what is missing between them. */
export function cutMiddle(text: string, max: number): string {
	return headTail(text.trim(), max).text;
}

/** The end of a text that is too long (of an output, the end says what went wrong). */
export function cutStart(text: string, max: number): string {
	return text.length <= max ? text : `[... ${text.length - max} characters before]\n${text.slice(-max)}`;
}

/** A text on one line, at most `max` characters. */
export function oneLine(text: string, max = Infinity): string {
	const t = text.replace(/\s+/g, ' ').trim();
	return t.length <= max ? t : `${t.slice(0, max - 3)}...`;
}

/** Several points in one line: "a; b", without a full stop before the semicolon. */
export function inOneLine(points: readonly string[]): string {
	return points.map((p, i) => i < points.length - 1 ? p.trimEnd().replace(/(?<!\.)[.;\u3002\uff1b]$/, '') : p).join('; ');
}

/** A value of a reply as text. */
export function said(value: unknown): string {
	return typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
}

/** A value of a reply as a list of texts. */
export function saidList(value: unknown): string[] {
	return listed(value).map(said).filter(x => x);
}

/** A value of a reply as a list. */
export function listed(value: unknown): unknown[] {
	return Array.isArray(value) ? value : value === undefined || value === null || value === '' ? [] : [value];
}

/** The objects of a list; a plain text becomes the field `field` of one. */
export function saidObjects(value: unknown, field: string): Record<string, unknown>[] {
	return listed(value).map(v => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : { [field]: v });
}

/** The beginning of a numbered point: "7. ", "7) ", "3.2 ", "F7: ", "- R7 "; its number in the second group. */
// allow-any-unicode-next-line
const POINT = /^(\s{0,3})(?:[-*]\s+)?(?:\*\*)?((?:[A-Z]{1,4}-?)?\d{1,3}(?:\.\d{1,3})*)(?:[.)：)、．]|:(?=\s)|(?<=[A-Z.-]\d+)(?=\s|\*\*))(?:\*\*)?\s*(?=\S)/;

/**
 * The numbered points of a text (the rules of a specification, the wishes of a request), each with its number and all of
 * its lines. A number that does not go on from the one before, or stands further in, is a part of a point.
 */
export function numberedPoints(text: string): string[] {
	const out: { readonly n: string; readonly indent: number; readonly lines: string[] }[] = [];
	let open = false;
	let code = false;
	for (const line of text.split(/\r?\n/)) {
		if (/^\s*(?:```|~~~)/.test(line)) {
			code = !code;
		}
		const last = out[out.length - 1];
		const [, indent, n] = code ? [] : POINT.exec(line) ?? [];
		if (n && !(open && indent.length > last.indent) && follows(last?.n, n)) {
			out.push({ n, indent: indent.length, lines: [line] });
			open = true;
		} else if (!code && /^#{1,6}\s|^\s*(?:-{3,}|={3,}|\*{3,})\s*$/.test(line)) {
			open = false;
		} else if (open) {
			last.lines.push(line);
		}
	}
	return out.map(p => p.lines.join('\n').trim());
}

/** Whether a number goes on from the one before (3 after 2, 3.1 after 3 or 2.9, F1 after R9), or begins a list. */
function follows(before: string | undefined, now: string): boolean {
	const parts = (n: string) => ({ name: /^[A-Z]*-?/.exec(n)![0], at: n.replace(/^[A-Z]*-?/, '').split('.').map(Number) });
	const { name, at } = parts(now);
	const last = at[at.length - 1];
	const b = before === undefined ? undefined : parts(before);
	return last <= 1 || b?.name === name && b.at.length >= at.length && last === b.at[at.length - 1] + 1 && at.slice(0, -1).every((n, i) => n === b.at[i]);
}

/** How long something ran, and when, as test runners and builds write it. */
const RUNNER_TIMES: readonly RegExp[] = [
	// 1) opens the note (12ms) · ok 3 - reads (2 ms) · --- FAIL: TestRead (0.01s) · FAIL src/a.test.ts (5.2 s) · 3 passing (20s)
	/^([^\S\n]*(?:[\u2713-\u2718\u00d7\u25cb\u25cf\u221a]|\d+[.)]|\d+ (?:passing|failing|passed|failed|flaky)\b|(?:not )?ok \d|--- (?:FAIL|PASS|SKIP):|(?:PASS|FAIL)\s+\S+\.\w+)[^\n]*)\(\d+(?:[.,]\d+)? ?m?s\)(?=[^\S\n]*$)/gm,
	// 3 failed, 2 passed in 1.24s · Ran 3 tests in 0.001s · compiled successfully in 340 ms
	/(\b(?:tests?|passed|failed|skipped|errors?|warnings?|successfully|finished|done|built|compiled|completed)\b[^\n]*? in) \d+(?:\.\d+)? ?m?s\b(?: \([\d:]+\))?(?=[^\S\n]*[.=]*[^\S\n]*$)/gim,
	// Time: 1.2 s, estimated 2 s · Duration 1.2s (tests 30ms) · duration_ms 12.3 · Start at 10:02:03
	/^([^\S\n]*(?:Time|Duration):?)[^\S\n]+\d+(?:\.\d+)? ?m?s(?:, estimated [^\n]*| \([^\n]*\))?(?=[^\S\n]*$)/gm,
	/\b(duration_ms:?|Start at)[^\S\n]+\d[\d.:]*/g
];
export const withoutRunTimes = (text: string): string => RUNNER_TIMES.reduce((t, r) => t.replace(r, '$1'), text);
