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

/** Letters and digits only, lower case: whether two texts say the same, or one is in the other. */
export function textKey(text: string): string {
	return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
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
