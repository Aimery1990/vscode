/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { DISPLAY_MAX_CHARS, DISPLAY_SHORTENED_MARKER, shortenForDisplay } from './fullCopyText.js';

/*
 * UI-217 (ANYAG-1082): whether an AI's output is Markdown, and the part of it that is shown formatted. No DOM here. The
 * phone page has the same rules in client/markdownOutput.js (web): change both. Only what is shown changes: the saved
 * value, Copy and {variables} always keep the original text.
 */

/** Characters looked at to find Markdown. */
const LOOK_AT_CHARS = 200_000;

const FENCE = /^( {0,3}(?:(?:[-*+]|\d{1,3}[.)])[ \t]+|[ \t]*))(`{3,}|~{3,})([^`]*)$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(\S.*)$/;
const LIST_ITEM = /^([ \t]*)([-*+]|\d{1,3}[.)])[ \t]+\S/;
const QUOTE = /^ {0,3}>[ \t]+\S/;
const TABLE_LINE = /^[ \t]*\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)*\|?[ \t]*$/;
const BOLD = /(?<![\w*/\\])\*\*(?=[^\s*/])[^*\n]*[^\s*/\\]\*\*(?![\w*/])/;
const LINK = /\[[^\]\n]+\]\((?:https?:\/\/|mailto:)[^\s)]+(?:[ \t]+"[^"\n]*")?\)/i;
/** A line of program code, a command or a setting (outside a code block). */
const CODE_LINE = /[;{}][ \t]*$|^[ \t]*(?:import[ \t]+[\w.{*"']+(?:[ \t]+(?:from|as)\b.*|,.*)?$|from[ \t]+[\w.]+[ \t]+import\b|(?:async[ \t]+)?def[ \t]+\w+[ \t]*\(|class[ \t]+\w+[ \t]*[(:{]|(?:const|let|var)[ \t]+[\w{[]|(?:async[ \t]+)?function\b.*\(|return\b[^.]*$|#include\b|(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|FROM|WHERE)[ \t]|(?:echo|export|npm|npx|pip|sudo|cd|git|apt|brew|docker|curl|python3?)[ \t]+\S|[\w.[\]"']+[ \t]*(?:=|\+=|:=)[ \t]*\S|[\w.]+\(.*\)[ \t]*$|(?:if|for|while|with|elif|else|try|except)\b.*:[ \t]*$)/;
const DIFF = /^(?:@@ |diff --git |\+\+\+ |--- [ab]\/)/m;
const YAML_LINE = /^[ \t]*(?:-[ \t]+)*[a-z_][\w.-]*:(?:[ \t]|$)|^[ \t]*-[ \t]/;
const YAML_KEY = /^[ \t]*[a-z_][\w.-]*:[ \t]*$/;

function linesOf(text: string): string[] {
	return text.replace(/\r\n?/g, '\n').split('\n');
}

/** JSON, also when it is cut off or one value per line. */
function looksLikeJson(text: string): boolean {
	if (/^(?:\{\s*(?:"|\})|\[\s*(?:[{["\]]|$))/.test(text)) {
		return true;
	}
	if (/^[[{]/.test(text)) {
		try {
			JSON.parse(text);
			return true;
		} catch {
			return false;
		}
	}
	return false;
}

/** Only one ```json block, nothing before or after it: JSON, not Markdown. */
function isJsonBlock(text: string): boolean {
	const lines = linesOf(text);
	const open = /^(`{3,}|~{3,})[ \t]*json\w*[ \t]*$/i.exec(lines[0])?.[1];
	const end = open ? lines.findIndex((l, i) => i > 0 && new RegExp(`^[ \\t]*\\${open[0]}{${open.length},}[ \\t]*$`).test(l)) : -1;
	return !!open && (end < 0 || end === lines.length - 1);
}

/**
 * The Markdown inside a text that is wholly wrapped in one ```markdown block (also when its end is missing: a text that is
 * being written or was cut off); undefined for any other text.
 */
export function unwrapMarkdownFence(text: string): string | undefined {
	const start = /^\s*(`{3,}|~{3,})[ \t]*(?:markdown|md)[ \t]*(?:\r\n?|\n|$)/i.exec(text);
	if (!start) {
		return undefined;
	}
	const fence = start[1];
	const lines = linesOf(text.slice(start[0].length));
	while (lines.length && !lines[lines.length - 1].trim()) {
		lines.pop();
	}
	const closes = (line: string, open: string) => new RegExp(`^[ \\t]*\\${open[0]}{${open.length},}[ \\t]*$`).test(line);
	// the code blocks inside: `bare` = a block without a language that is still open
	const walk = (inner: readonly string[]): { ok: boolean; open: boolean; bare: boolean } => {
		let open: string | undefined;
		let bare = false;
		for (const line of inner) {
			const m = FENCE.exec(line);
			if (!m || m[2][0] !== fence[0] || m[2].length < fence.length) {
				continue;
			}
			if (open === undefined) {
				open = m[2];
				bare = !m[3].trim();
			} else if (closes(line, open)) {
				open = undefined;
			} else if (m[3].trim()) {
				return { ok: false, open: true, bare };
			}
		}
		return { ok: true, open: open !== undefined, bare };
	};
	if (lines.length && closes(lines[lines.length - 1], fence)) {
		const inner = lines.slice(0, -1);
		const w = walk(inner);
		if (w.ok && !w.open) {
			return inner.join('\n');
		}
	}
	const w = walk(lines);
	return w.ok && !(w.open && w.bare) ? lines.join('\n') : undefined;
}

function cellCount(line: string): number {
	let l = line.trim();
	if (l.startsWith('|')) {
		l = l.slice(1);
	}
	if (l.endsWith('|') && !l.endsWith('\\|')) {
		l = l.slice(0, -1);
	}
	return l.split(/(?<!\\)\|/).length;
}

/** Whether `lines[i]` is the head of a table: the line under it has only dashes and the same number of columns. */
function isTableHead(lines: readonly string[], i: number): boolean {
	const next = lines[i + 1];
	return lines[i].includes('|') && next !== undefined && next.includes('|') && next.includes('-') && TABLE_LINE.test(next) && cellCount(next) === cellCount(lines[i]);
}

/**
 * Whether `text` is Markdown. Careful on purpose: a lone "-", "*" or "#1", a snake_case name, code, YAML, a diff and JSON
 * are ordinary text. A table, a code block, bold text or a link is enough; headings, lists (two items or more) and quotes
 * count when the text is not program code.
 */
export function isMarkdownText(text: string | undefined): boolean {
	const t = (text ?? '').trim();
	if (!t || looksLikeJson(t) || isJsonBlock(t) || /^(?:<!doctype|<\?xml|<html|#!)/i.test(t)) {
		return false;
	}
	if (unwrapMarkdownFence(t) !== undefined) {
		return true;
	}
	const lines = linesOf(t.slice(0, LOOK_AT_CHARS));
	let heading = false;
	let quotes = 0;
	let list = false;
	let last: { indent: number; mark: string; no: number } | undefined;
	let counted = 0;
	let code = 0;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (!line.trim()) {
			continue;
		}
		const fence = FENCE.exec(line);
		if (fence) {
			const open = fence[2];
			const end = lines.findIndex((l, n) => n > i && new RegExp(`^[ \\t]*\\${open[0]}{${open.length},}[ \\t]*$`).test(l));
			if (end > i || /^[ \t]*[\w+#.-]+[ \t]*$/.test(fence[3])) {
				return true;
			}
		}
		if (isTableHead(lines, i)) {
			return true;
		}
		const plain = line.replace(/`[^`\n]*`/g, '``');
		if (BOLD.test(plain) || LINK.test(plain)) {
			return true;
		}
		const h = HEADING.exec(line);
		if (h) {
			// one "#" also starts a comment in code and settings files: there it needs a blank line or real words around it
			const next = lines[i + 1];
			heading ||= h[1].length > 1 || next === undefined || !next.trim() || /\S+[ \t]+\S+[ \t]+\S/.test(next) || /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(next);
			last = undefined;
			continue;
		}
		const item = LIST_ITEM.exec(line);
		if (item) {
			const no = parseInt(item[2], 10);
			const mark = Number.isNaN(no) ? item[2] : item[2].slice(-1);
			if (last && (item[1].length > last.indent + 1 || (last.mark === mark && last.indent === item[1].length && (Number.isNaN(no) || no === last.no + 1 || no === last.no)))) {
				list = true;
			}
			// a deeper item belongs to the one above it
			if (!last || item[1].length <= last.indent) {
				last = { indent: item[1].length, mark, no };
			}
			continue;
		}
		if (QUOTE.test(line)) {
			quotes++;
			continue;
		}
		if (!/^[ \t]/.test(line) && lines[i - 1]?.trim() === '') {
			last = last && !Number.isNaN(last.no) ? last : undefined; // numbered points may have text between them
		}
		counted++;
		if (CODE_LINE.test(line)) {
			code++;
		}
	}
	if (!heading && !list && !quotes) {
		return false;
	}
	if ((code > 0 && code >= counted * 0.4) || DIFF.test(t)) {
		return false;
	}
	if (heading || quotes) {
		return true;
	}
	const filled = lines.filter(l => l.trim());
	return !(filled.every(l => YAML_LINE.test(l)) && filled.some(l => YAML_KEY.test(l)));
}

export interface IMarkdownDisplay {
	/** The Markdown to draw. */
	readonly markdown: string;
	readonly shortened: boolean;
}

/**
 * The Markdown to draw for `text`: the inside of a ```markdown wrapper, and for a very long text its first part, cut
 * between two lines: never inside a table's head, and a code block that is cut is closed.
 */
export function markdownForDisplay(text: string, maxChars = DISPLAY_MAX_CHARS): IMarkdownDisplay {
	const full = unwrapMarkdownFence(text) ?? text;
	if (full.length <= maxChars) {
		return { markdown: full, shortened: false };
	}
	const cut = full.lastIndexOf('\n', maxChars);
	const lines = full.slice(0, cut > 0 ? cut : 0).split('\n');
	if (cut > maxChars / 2) {
		const rest = full.slice(cut + 1, cut + 1 + 4000).split('\n');
		if (isTableHead([lines[lines.length - 1], rest[0]], 0)) {
			lines.pop();
		}
	} else {
		// one very long line: at a space
		const part = shortenForDisplay(full, maxChars).text.slice(0, -DISPLAY_SHORTENED_MARKER.length);
		const space = part.lastIndexOf(' ');
		lines.splice(0, lines.length, ...part.slice(0, space > maxChars / 2 ? space : part.length).split('\n'));
	}
	let open: { mark: string; indent: string } | undefined;
	for (const line of lines) {
		const m = FENCE.exec(line);
		if (!m) {
			continue;
		}
		if (!open) {
			open = { mark: m[2], indent: ' '.repeat(m[1].length) };
		} else if (m[2][0] === open.mark[0] && m[2].length >= open.mark.length && !m[3].trim()) {
			open = undefined;
		}
	}
	return { markdown: `${lines.join('\n')}${open ? `\n${open.indent}${open.mark}` : ''}\n\n…`, shortened: true };
}
