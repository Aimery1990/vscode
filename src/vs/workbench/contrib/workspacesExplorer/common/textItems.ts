/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-121: list items of prose text written by the AI tools, one item per line.
 *
 * The user reads ticket Descriptions, prompts, card texts and work log records in text boxes; a list in them must show
 * one item per line. Models sometimes write a literal `<br>` (shown as text, the Description storage escapes it) or run
 * a numbered list together on one line ("1. a 2. b 3. c"). {@link normalizeItemLines} repairs both on the AI tool input
 * paths only (never in the storage codec, never for code fields), conservatively:
 * - `<br>`, `<br/>`, `<br />` (any case) outside inline code become a real line break;
 * - a one-line text (before the `<br>` step) whose line starts with a numbered list (`1.`, `1)`, `1` + ideographic
 *   comma, `(1)`, full-width `(1)`), or has one right after a lead-in ending with `:` (also full-width), and continues
 *   with 2, 3, ... of the same style (each after whitespace or a `;` `,` separator, also the CJK / full-width ones and the
 *   ideographic full stop) is split: the lead-in and each item on their own line;
 * - text that already has line breaks keeps its lines (only `<br>` is converted), and text with a fenced code block or
 *   that is a JSON value is returned unchanged. Decimals and versions ("1.5 hours", "v1.2") are never list markers.
 */

/** The rule as stated in the AI tool parameter descriptions. */
export const ITEM_LINES_RULE = 'Multi-item text: one item per line using a real newline (\\n); never \'<br>\' and never items run together on one line.';

/** The work log record fields that are prose (normalized by {@link normalizeWorklogRecordText}). */
export const WORKLOG_TEXT_KEYS = ['user_request', 'update_summary', 'update_details', 'update_conclusion'] as const;

const BR_TAG_RE = /[ \t]*<br\s*\/?>[ \t]*/gi;
const INLINE_CODE_RE = /`[^`\n]*`/g;

type MarkerStyle = 'dot' | 'paren' | 'dun' | 'wrapped';
const STYLES: readonly MarkerStyle[] = ['wrapped', 'dot', 'paren', 'dun'];

/** The regular expression source of the marker of item `n` in `style`. */
function markerSource(style: MarkerStyle, n: number): string {
	switch (style) {
		case 'dot': return `${n}[.\\uFF0E](?!\\d)`;
		case 'paren': return `(?<![(\\uFF08\\d])${n}[)\\uFF09]`;
		case 'dun': return `${n}\\u3001`;
		case 'wrapped': return `[(\\uFF08]${n}[)\\uFF09]`;
	}
}

/** `[start, end)` ranges of the inline code spans of a line. */
function codeRanges(line: string): [number, number][] {
	const ranges: [number, number][] = [];
	for (const m of line.matchAll(INLINE_CODE_RE)) {
		ranges.push([m.index!, m.index! + m[0].length]);
	}
	return ranges;
}

function inRanges(ranges: readonly [number, number][], index: number): boolean {
	return ranges.some(([s, e]) => index >= s && index < e);
}

function replaceOutsideCode(text: string, replace: (part: string) => string): string {
	let out = '';
	let last = 0;
	for (const m of text.matchAll(INLINE_CODE_RE)) {
		out += replace(text.slice(last, m.index)) + m[0];
		last = m.index! + m[0].length;
	}
	return out + replace(text.slice(last));
}

function looksLikeJson(text: string): boolean {
	const t = text.trim();
	if (!/^[[{]/.test(t)) {
		return false;
	}
	try {
		JSON.parse(t);
		return true;
	} catch {
		return false;
	}
}

function trimItem(item: string): string {
	return item.replace(/[\s\uFF1B;\uFF0C,\u3001]+$/u, '').trim();
}

/** The line split into lead-in and items when it holds an inline numbered list (1, 2, ... of one style), else undefined. */
function splitInlineNumberedList(line: string): string[] | undefined {
	const code = codeRanges(line);
	for (const style of STYLES) {
		const start = new RegExp(`^(\\s*|[^\\n]*?[:\\uFF1A]\\s*)(${markerSource(style, 1)})`).exec(line);
		if (!start || inRanges(code, start[1].length)) {
			continue;
		}
		const leadIn = start[1].trim();
		const starts: number[] = [start[1].length];
		let pos = start[1].length + start[2].length;
		for (let n = 2; ; n++) {
			const sep = style === 'wrapped' ? '' : '(?<=[\\s\\uFF1B;\\u3002\\uFF0C,\\u3001])';
			const re = new RegExp(`${sep}${markerSource(style, n)}`, 'g');
			re.lastIndex = pos;
			let m: RegExpExecArray | null;
			while ((m = re.exec(line)) && inRanges(code, m.index)) { /* skip markers inside inline code */ }
			if (!m || !line.slice(pos, m.index).trim()) {
				break;
			}
			starts.push(m.index);
			pos = m.index + m[0].length;
		}
		if (starts.length < 2 || !line.slice(pos).trim()) {
			continue; // one item only, or the last marker has no text: not a list
		}
		const items = starts.map((s, i) => trimItem(line.slice(s, starts[i + 1] ?? line.length)));
		return leadIn ? [leadIn, ...items] : items;
	}
	return undefined;
}

/**
 * The AI-written prose `text` with one list item per line (see the file comment). Returns `text` itself when nothing
 * changes; non-strings are returned as they are.
 */
export function normalizeItemLines(text: string): string {
	if (typeof text !== 'string' || !text || /```|~~~/.test(text) || looksLikeJson(text)) {
		return text;
	}
	const multiLine = /[\r\n]/.test(text);
	const withBreaks = replaceOutsideCode(text, part => part.replace(BR_TAG_RE, '\n'));
	if (multiLine) {
		return withBreaks;
	}
	const out = withBreaks.split('\n').map(line => (splitInlineNumberedList(line) ?? [line]).join('\n')).join('\n');
	return out === text ? text : out;
}

/**
 * {@link normalizeItemLines} of a tool input value: a string is normalized and `name` is pushed to `changed` when it
 * changed; any other value is returned as it is.
 */
export function normalizeItemLinesValue<T>(value: T, name: string, changed: string[]): T {
	if (typeof value !== 'string') {
		return value;
	}
	const next = normalizeItemLines(value);
	if (next !== value) {
		changed.push(name);
	}
	return next as T;
}

/**
 * A copy of a work log record with its prose fields ({@link WORKLOG_TEXT_KEYS}) normalized; the changed fields are
 * pushed to `changed` as `worklog_record.<key>`. `undefined` / non-objects are returned as they are.
 */
export function normalizeWorklogRecordText<T>(record: T, changed: string[]): T {
	if (!record || typeof record !== 'object' || Array.isArray(record)) {
		return record;
	}
	const out: Record<string, unknown> = { ...(record as Record<string, unknown>) };
	for (const key of WORKLOG_TEXT_KEYS) {
		if (typeof out[key] === 'string') {
			out[key] = normalizeItemLinesValue(out[key], `worklog_record.${key}`, changed);
		}
	}
	return out as T;
}
