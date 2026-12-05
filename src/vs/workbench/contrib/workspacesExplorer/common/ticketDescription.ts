/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * Multi-line ticket Description (UI-46).
 *
 * The Description lives on ONE line of `.agents/README.md`: `- **Description**: <value>`. Every reader of the
 * ticket files is line based, so a real line break inside the value would end the field (or be read as a stray
 * line). The value therefore stores each line break as the literal token `<br>`, which keeps the file readable:
 *
 *     - **Description**: Steps:<br>1. Open the page<br>2. Click Save
 *
 * A `<br>` the user typed must survive a round trip, so the encoding escapes every token of the shape `<br` + zero or
 * more backslashes + `>` by adding ONE backslash before it is written (`<br>` → `<br\>`, `<br\>` → `<br\\>`, …), and
 * the decoding maps `<br>` back to a line break and removes one backslash from the others. Tokens cannot overlap, so
 * `decode(encode(x)) === x` for every string (line endings are normalized to `\n`). Anything else (`<BR>`, `<br/>`,
 * `&lt;br&gt;`) is plain text and never touched.
 *
 * Backward compatible: an old one-line value has no line break and (almost never) a literal `<br>`; it reads back
 * unchanged. A README broken by an older writer (raw continuation lines after the Description line) is still read:
 * the continuation lines are joined with line breaks, and the next write puts the value back on one line.
 *
 * The encoding is a storage detail: the ticket page, the AI tools (`anyagent_get_ticket_data`,
 * `anyagent_create_ticket`, `anyagent_update_ticket`, `anyagent_get_ticket_history`) and workflow runs see real
 * line breaks.
 */

/** The token that stands for one line break inside the stored Description value. */
export const TICKET_DESCRIPTION_LINE_BREAK = '<br>';

/** `<br>`, `<br\>`, `<br\\>`, … (group 1 = the backslashes). */
const BREAK_TOKEN_RE = /<br(\\*)>/g;

/** The placeholder the ticket files use for an empty Description. */
export const TICKET_DESCRIPTION_NONE = 'None';

/** The one-line storage form of a Description value (no `\r` / `\n` left). `undefined` / `null` / '' give ''. */
export function encodeTicketDescription(value: string | undefined | null): string {
	if (!value) {
		return '';
	}
	return value
		.replace(BREAK_TOKEN_RE, (_m, slashes: string) => `<br\\${slashes}>`)
		.replace(/\r\n?|\n/g, TICKET_DESCRIPTION_LINE_BREAK);
}

/** The Description value with its real line breaks, from the storage form. `undefined` / `null` / '' give ''. */
export function decodeTicketDescription(value: string | undefined | null): string {
	if (!value) {
		return '';
	}
	return value.replace(BREAK_TOKEN_RE, (_m, slashes: string) => slashes.length === 0 ? '\n' : `<br${slashes.slice(1)}>`);
}

/**
 * The value written after `- **Description**: `: the trimmed text encoded on one line, or `None` when empty.
 * Line ends are trimmed too, so a trailing Enter in the editor does not store a dangling `<br>`.
 */
export function formatTicketDescriptionValue(description: string | undefined | null): string {
	const lines = String(description ?? '').replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/\s+$/, ''));
	const text = lines.join('\n').trim();
	return encodeTicketDescription(text) || TICKET_DESCRIPTION_NONE;
}

/** A one-line summary of a (decoded) Description for lists, tooltips of one line and pickers. */
export function ticketDescriptionOneLine(description: string | undefined | null): string {
	return String(description ?? '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).join(' ');
}

const DESCRIPTION_LINE_RE = /^\s*-\s*\*\*Description\*\*:[ \t]?(.*)$/i;
const ANY_KEY_LINE_RE = /^\s*-\s*\*\*[^*]+\*\*:/;

function endsDescriptionBlock(line: string): boolean {
	return line.trim() === '' || ANY_KEY_LINE_RE.test(line) || /^#{1,6}\s/.test(line) || line.startsWith('---');
}

/** Where the Description sits in a README: the key line plus any legacy raw continuation lines `[start, end)`. */
interface IReadmeDescriptionSpan {
	readonly start: number;
	readonly end: number;
	/** The stored text (continuation lines joined with `\n`), not decoded. */
	readonly raw: string;
}

function locateReadmeDescription(lines: readonly string[]): IReadmeDescriptionSpan | undefined {
	for (let i = 0; i < lines.length; i++) {
		const m = lines[i].match(DESCRIPTION_LINE_RE);
		if (!m) {
			continue;
		}
		const parts = [m[1]];
		let j = i + 1;
		while (j < lines.length && !endsDescriptionBlock(lines[j])) {
			parts.push(lines[j]);
			j++;
		}
		return { start: i, end: j, raw: parts.join('\n').trim() };
	}
	return undefined;
}

/**
 * The Description of a README.md (or any ticket file with a top `- **Description**:` line), decoded to real line
 * breaks. Returns `undefined` when the file has no Description line; `None` is returned as is.
 */
export function readTicketReadmeDescription(content: string | undefined): string | undefined {
	const span = locateReadmeDescription((content || '').split(/\r?\n/));
	return span ? decodeTicketDescription(span.raw) : undefined;
}

/**
 * Replaces the Description of a README.md with `description` (stored with {@link formatTicketDescriptionValue}),
 * including legacy raw continuation lines. `found` is false (content unchanged) when there is no Description line.
 */
export function replaceTicketReadmeDescription(content: string, description: string | undefined | null): { content: string; found: boolean } {
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const lines = content.split(/\r?\n/);
	const span = locateReadmeDescription(lines);
	if (!span) {
		return { content, found: false };
	}
	lines.splice(span.start, span.end - span.start, `- **Description**: ${formatTicketDescriptionValue(description)}`);
	return { content: lines.join(eol), found: true };
}

// ---------------------------------------------------------------------------------------------------------------
// UI-94: multi-line instruction.md values (Ticket Prompt, Ticket Type Prompt)
// ---------------------------------------------------------------------------------------------------------------

function escapeKeyForRegExp(key: string): string {
	return key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `[start, end)` of a top `- **Key**: value` line plus its continuation lines (trailing blank lines excluded). */
function locateBlockValue(lines: readonly string[], key: string): { start: number; end: number; value: string } | undefined {
	const re = new RegExp(`^\\s*-\\s*\\*\\*${escapeKeyForRegExp(key)}\\*\\*:[ \\t]?(.*)$`, 'i');
	for (let i = 0; i < lines.length; i++) {
		const m = lines[i].match(re);
		if (!m) {
			continue;
		}
		let j = i + 1;
		while (j < lines.length && !ANY_KEY_LINE_RE.test(lines[j]) && !/^#{1,6}\s/.test(lines[j]) && !lines[j].startsWith('---')) {
			j++;
		}
		let end = j;
		while (end > i + 1 && lines[end - 1].trim() === '') {
			end--;
		}
		return { start: i, end, value: [m[1], ...lines.slice(i + 1, end)].join('\n').trim() };
	}
	return undefined;
}

/**
 * The value of a top `- **Key**: value` line of a ticket file together with its continuation lines (lines up to the
 * next `- **Key**:` line, heading or `---`), as a multi-line Ticket Prompt is stored in instruction.md, with its real
 * line breaks. `undefined` when the file has no such line.
 */
export function readTicketBlockValue(content: string | undefined, key: string): string | undefined {
	return locateBlockValue((content || '').split(/\r?\n/), key)?.value;
}

/**
 * Replaces the value of a top `- **Key**:` line and its continuation lines with `value` (each line of the value on
 * its own line of the file; an empty value leaves the key line empty). `found` is false (content unchanged) when the file
 * has no such line.
 */
export function replaceTicketBlockValue(content: string, key: string, value: string | undefined | null): { content: string; found: boolean } {
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const lines = content.split(/\r?\n/);
	const span = locateBlockValue(lines, key);
	if (!span) {
		return { content, found: false };
	}
	const text = String(value ?? '').replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/\s+$/, '')).join('\n').trim();
	const valueLines = text.split('\n');
	const keyText = lines[span.start].match(/\*\*([^*]+)\*\*/)?.[1] ?? key;
	lines.splice(span.start, span.end - span.start, `- **${keyText}**: ${valueLines[0]}`, ...valueLines.slice(1));
	return { content: lines.join(eol), found: true };
}
