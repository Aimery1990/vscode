/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';

/*
 * CI-208 (ANYAG-0892): copy and paste for the AI, like a person. Any text value of a tool that writes text may be
 * {"copy": {<source>, <range>}}: the host reads the source with the caller's own rules and pastes the text verbatim, so
 * the model never retypes a long text (slow, error-prone, and a long tool call gets cut off). ONE implementation for
 * Agent Central and the AI Agent card (the hosts give only the readers). {"from_file": ...} (ANYAG-0882) is an alias.
 *
 * Sources: a file, a ticket field, a card's setting, a message of the current Agent Central chat, a ticket attachment.
 * Range: the whole text; a section by headings; lines; from a start text to an end text (applied in that order).
 *
 * Safety net: a long text (over COPY_LONG_TEXT_CHARS) sent inline is compared with the texts the AI saw in this run /
 * chat (files it read, the user's messages); the same text with only spaces / line breaks changed is replaced by the
 * exact source text, a text that differs materially is kept and the model gets a short note to use copy next time.
 */

/** A text over this many characters that exists somewhere is passed with copy, never retyped. */
export const COPY_LONG_TEXT_CHARS = 1500;

/** The rule both system prompts carry (Agent Central and the AI Agent card). Keep it short. */
export const COPY_GUIDE = 'COPY, DO NOT RETYPE: a text over 1,500 characters that already exists (a file, a ticket field, a card setting, a chat message, an attachment) is never retyped. Give {"copy": {...}} as the value in any tool that writes text and AnyAgent pastes it verbatim. Source: {"file": "<path>"} | {"ticket_id": "X-1", "field": "Description"} | {"ticket_id": "X-1", "card": "<card title>", "setting": "goal"} | {"chat_message": "last_user"} (or 1 = first message, -1 = last) | {"ticket_id": "X-1", "attachment": "<file name>"}; "workspace_id" for another workspace. Part (optional): "from_heading": "## Goal" (up to "to_heading", not included, or the next heading of the same level) | "line_start" / "line_end" | "start_text" / "end_text" ("include_end": true keeps the end text). Example: "goal": {"copy": {"file": "/p/doc.md", "from_heading": "## Goal"}}.';

/** The short words the tool descriptions carry. */
export const COPY_VALUE_WORDS = 'A long text that already exists (a file, a ticket field, a card setting, a chat message, an attachment) is never retyped: give the value as {"copy": {"file": "<path>", "from_heading": "## Goal"}} (see the COPY rule for every source and part) and it is pasted verbatim.';

export type CopySource =
	| { readonly kind: 'file'; readonly path: string }
	| { readonly kind: 'ticket_field'; readonly workspace_id?: string; readonly ticket_id: string; readonly field: string }
	| { readonly kind: 'card_setting'; readonly workspace_id?: string; readonly ticket_id: string; readonly card: string; readonly setting: string }
	| { readonly kind: 'chat_message'; readonly message: string | number }
	| { readonly kind: 'attachment'; readonly workspace_id?: string; readonly ticket_id: string; readonly name: string };

export type TicketCopySource = Extract<CopySource, { kind: 'ticket_field' | 'card_setting' | 'attachment' }>;

export interface ICopyRange {
	readonly from_heading?: string;
	readonly to_heading?: string;
	readonly line_start?: number;
	readonly line_end?: number;
	readonly start_text?: string;
	readonly end_text?: string;
	readonly include_end?: boolean;
	readonly occurrence?: number;
}

export interface ICopyRef {
	readonly source: CopySource;
	readonly range: ICopyRange;
}

export type CopyRead = { readonly text: string } | { readonly error: string };

/** How a host reads one source (with the caller's own rules); a source it cannot read gives an error. */
export type CopyReader = (source: CopySource) => Promise<CopyRead>;

/** What was pasted (for the chat line "Copied from ..."). */
export interface ICopied {
	readonly at: string;
	readonly label: string;
	readonly chars: number;
	/** secret-looking values (keys, tokens, passwords) in it were pasted as •••• */
	readonly masked?: boolean;
}

const SOURCE_KEYS = ['file', 'workspace_id', 'ticket_id', 'field', 'card', 'setting', 'chat_message', 'attachment'] as const;
const RANGE_KEYS = ['from_heading', 'to_heading', 'line_start', 'line_end', 'start_text', 'end_text', 'include_end', 'occurrence'] as const;
const ALL_KEYS: readonly string[] = [...SOURCE_KEYS, ...RANGE_KEYS];

type Rec = Record<string, unknown>;

function isRecord(v: unknown): v is Rec {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

export function isCopyError<T>(r: T | { readonly error: string }): r is { readonly error: string } {
	return isRecord(r) && typeof (r as { error?: unknown }).error === 'string';
}

/** The words for a source ("the file "/p/doc.md"", "the field "Description" of ticket X-1" ...). */
export function copySourceLabel(s: CopySource): string {
	const ws = (w?: string) => w ? ` (workspace ${w})` : '';
	switch (s.kind) {
		case 'file': return `the file "${s.path}"`;
		case 'ticket_field': return `the field "${s.field}" of ticket ${s.ticket_id}${ws(s.workspace_id)}`;
		case 'card_setting': return `the setting "${s.setting}" of the card "${s.card}" on ticket ${s.ticket_id}${ws(s.workspace_id)}`;
		case 'chat_message': return `chat message ${typeof s.message === 'number' ? s.message : `"${s.message}"`}`;
		case 'attachment': return `the attachment "${s.name}" of ticket ${s.ticket_id}${ws(s.workspace_id)}`;
	}
}

function str(v: unknown): string | undefined {
	return typeof v === 'string' && v.trim() ? v : undefined;
}

function posInt(v: unknown): number | undefined | 'bad' {
	if (v === undefined || v === null || v === '') {
		return undefined;
	}
	const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*-?\d+\s*$/.test(v) ? Number(v) : NaN;
	return Number.isInteger(n) && n >= 1 ? n : 'bad';
}

/** True for a value that is a copy (or a from_file) and so is replaced by text. */
export function looksLikeCopy(v: unknown): boolean {
	if (!isRecord(v)) {
		return false;
	}
	const keys = Object.keys(v);
	return (keys.length === 1 && keys[0] === 'copy') || (typeof v.from_file === 'string' && keys.every(k => k === 'from_file' || (RANGE_KEYS as readonly string[]).includes(k)));
}

/**
 * A copy value read: {"copy": {...}} (or {"copy": "<path>"}), or the ANYAG-0882 alias {"from_file": "<path>", range...}.
 * Undefined: not a copy. A copy with a mistake: an error saying what is wrong.
 */
export function parseCopyValue(v: unknown): ICopyRef | { error: string } | undefined {
	if (!looksLikeCopy(v)) {
		return undefined;
	}
	const r = v as Rec;
	let spec: Rec;
	if (typeof r.from_file === 'string') {
		const { from_file, ...rest } = r;
		spec = { file: from_file, ...rest };
	} else if (typeof r.copy === 'string') {
		spec = { file: r.copy };
	} else if (isRecord(r.copy)) {
		spec = r.copy;
	} else {
		return { error: 'a copy is {"copy": {<source>, <part>}}, e.g. {"copy": {"file": "/p/doc.md", "from_heading": "## Goal"}}' };
	}
	const unknown = Object.keys(spec).filter(k => !ALL_KEYS.includes(k));
	if (unknown.length) {
		return { error: `${unknown.map(k => `"${k}"`).join(', ')} ${unknown.length > 1 ? 'are' : 'is'} not a copy key; a copy takes ${ALL_KEYS.join(', ')}` };
	}
	// the part
	const lineStart = posInt(spec.line_start);
	const lineEnd = posInt(spec.line_end);
	const occurrence = posInt(spec.occurrence);
	for (const [k, n] of [['line_start', lineStart], ['line_end', lineEnd], ['occurrence', occurrence]] as const) {
		if (n === 'bad') {
			return { error: `${k} must be a whole number from 1` };
		}
	}
	for (const k of ['from_heading', 'to_heading', 'start_text', 'end_text'] as const) {
		if (spec[k] !== undefined && typeof spec[k] !== 'string') {
			return { error: `${k} must be text` };
		}
	}
	const range: ICopyRange = {
		...(str(spec.from_heading) ? { from_heading: spec.from_heading as string } : {}),
		...(str(spec.to_heading) ? { to_heading: spec.to_heading as string } : {}),
		...(lineStart !== undefined ? { line_start: lineStart as number } : {}),
		...(lineEnd !== undefined ? { line_end: lineEnd as number } : {}),
		...(typeof spec.start_text === 'string' && spec.start_text ? { start_text: spec.start_text } : {}),
		...(typeof spec.end_text === 'string' && spec.end_text ? { end_text: spec.end_text } : {}),
		...(spec.include_end === true || spec.include_end === 'true' ? { include_end: true } : {}),
		...(occurrence !== undefined ? { occurrence: occurrence as number } : {})
	};
	// the source
	const ws = str(spec.workspace_id)?.trim();
	const ticket = str(spec.ticket_id)?.trim();
	const t = (o: Rec) => ({ ...(ws ? { workspace_id: ws } : {}), ...o });
	let source: CopySource;
	if (str(spec.file)) {
		source = { kind: 'file', path: (spec.file as string).trim() };
	} else if (spec.chat_message !== undefined && spec.chat_message !== null && spec.chat_message !== '') {
		const m = spec.chat_message;
		if (typeof m === 'number' ? !Number.isInteger(m) || m === 0 : typeof m !== 'string') {
			return { error: 'chat_message is "last_user", "last_assistant", a message number (1 = the first message of this chat, -1 = the last one) or a message id' };
		}
		source = { kind: 'chat_message', message: typeof m === 'string' && /^\s*-?\d+\s*$/.test(m) ? Number(m) : m as string | number };
	} else if (ticket && str(spec.attachment)) {
		source = t({ kind: 'attachment', ticket_id: ticket, name: (spec.attachment as string).trim() }) as CopySource;
	} else if (ticket && str(spec.card)) {
		if (!str(spec.setting)) {
			return { error: `name the setting of the card "${spec.card}" to copy ("setting": "goal", "rules", ...)` };
		}
		source = t({ kind: 'card_setting', ticket_id: ticket, card: (spec.card as string).trim(), setting: (spec.setting as string).trim() }) as CopySource;
	} else if (ticket && str(spec.field)) {
		source = t({ kind: 'ticket_field', ticket_id: ticket, field: (spec.field as string).trim() }) as CopySource;
	} else if (ticket) {
		return { error: `say what to copy from ticket ${ticket}: "field", "card" + "setting", or "attachment"` };
	} else {
		return { error: 'a copy needs its source: "file", "ticket_id" + "field" / "card" + "setting" / "attachment", or "chat_message"' };
	}
	return { source, range };
}

// -------------------------------------------------------------------------------------------------------------------
// the part of the text
// -------------------------------------------------------------------------------------------------------------------

const headingLevel = (line: string) => /^(#{1,6})\s/.exec(line.trim())?.[1].length;
const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const noHashes = (s: string) => norm(s.replace(/^\s*#{1,6}\s*/, ''));
/** A heading line named by the full line ("## Goal") or only its text ("Goal"). */
const isHeadingNamed = (line: string, heading: string) => headingLevel(line) !== undefined && (norm(line) === norm(heading) || noHashes(line) === noHashes(heading));
const RULE_LINE = /^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/;

function headingsOf(lines: readonly string[]): string {
	const heads = lines.filter(l => headingLevel(l) !== undefined).map(l => l.trim());
	return heads.length ? `${heads.slice(0, 40).join(' | ')}${heads.length > 40 ? ` | ... (${heads.length - 40} more)` : ''}` : '(none)';
}

function firstLines(text: string, n = 5): string {
	const lines = text.split(/\r?\n/);
	const shown = lines.slice(0, n).map((l, i) => `${i + 1}: ${l.length > 120 ? `${l.slice(0, 120)}...` : l}`);
	return `${shown.join('\n')}${lines.length > n ? `\n... (${lines.length} lines)` : ''}`;
}

/**
 * The section below the heading `from` (its line not included) up to the heading `to` (not included); without `to`: up
 * to the next heading of the same or a higher level; without `from`: from the start. `occurrence` picks the n-th
 * `from` heading. Blank lines at both ends and a closing rule line (---, before the next heading) are dropped.
 */
export function textSection(text: string, from?: string, to?: string, occurrence = 1, where = 'the file'): { text: string } | { error: string } {
	const lines = text.split(/\r?\n/);
	let start = 0;
	let level: number | undefined;
	if (from?.trim()) {
		let seen = 0;
		const i = lines.findIndex(l => isHeadingNamed(l, from) && ++seen === occurrence);
		if (i < 0) {
			return { error: seen > 0 ? `the heading "${from}" is in ${where} only ${seen} time(s), not ${occurrence}` : `the heading "${from}" is not in ${where}. Its headings: ${headingsOf(lines)}` };
		}
		start = i + 1;
		level = headingLevel(lines[i]);
	}
	let end = lines.length;
	if (to?.trim()) {
		const j = lines.findIndex((l, k) => k >= start && isHeadingNamed(l, to));
		if (j < 0) {
			return { error: `the heading "${to}" is not in ${where} after ${from ? `"${from}"` : 'its start'}. Its headings: ${headingsOf(lines)}` };
		}
		end = j;
	} else if (level !== undefined) {
		const j = lines.findIndex((l, k) => k >= start && (headingLevel(l) ?? 99) <= level!);
		end = j < 0 ? lines.length : j;
	}
	const part = lines.slice(start, end);
	while (part.length && !part[0].trim()) {
		part.shift();
	}
	// blank lines and a closing rule ("---", "***", "___" before the next heading) are not part of the section
	while (part.length && (!part[part.length - 1].trim() || RULE_LINE.test(part[part.length - 1]))) {
		part.pop();
	}
	return { text: part.join('\n') };
}

/** Where a marker is when spaces or upper / lower case differ ("a near match is on line 12: ..."). */
function nearMatch(text: string, marker: string): string {
	const want = norm(marker);
	if (!want) {
		return '';
	}
	const lines = text.split(/\r?\n/);
	const i = lines.findIndex(l => norm(l).includes(want));
	return i < 0 ? '' : ` A near match (other spaces or upper / lower case) is on line ${i + 1}: "${lines[i].trim().slice(0, 160)}".`;
}

/** The part of `text` the range names (headings, then lines, then start / end text; each on the part before it). */
export function applyCopyRange(text: string, range: ICopyRange, where = 'the source'): { text: string } | { error: string } {
	let t = text;
	if (range.from_heading || range.to_heading) {
		const s = textSection(t, range.from_heading, range.to_heading, range.occurrence ?? 1, where);
		if (isCopyError(s)) {
			return s;
		}
		t = s.text;
	}
	if (range.line_start !== undefined || range.line_end !== undefined) {
		const lines = t.split('\n');
		const total = t.endsWith('\n') ? lines.length - 1 : lines.length;
		const a = range.line_start ?? 1;
		const b = Math.min(range.line_end ?? total, total);
		if (a > total) {
			return { error: `line_start ${a} is past the end: ${where} has ${total} line(s)` };
		}
		if ((range.line_end ?? total) < a) {
			return { error: `line_end ${range.line_end} is before line_start ${a}` };
		}
		t = lines.slice(a - 1, b).join('\n');
	}
	if (range.start_text !== undefined || range.end_text !== undefined) {
		let from = 0;
		if (range.start_text !== undefined) {
			const n = range.from_heading ? 1 : range.occurrence ?? 1;
			let at = -1;
			for (let k = 0; k < n; k++) {
				at = t.indexOf(range.start_text, at + 1);
				if (at < 0) {
					break;
				}
			}
			if (at < 0) {
				const count = t.split(range.start_text).length - 1;
				return { error: count > 0 ? `start_text "${range.start_text}" is in ${where} only ${count} time(s), not ${n}` : `start_text "${range.start_text}" is not in ${where}.${nearMatch(t, range.start_text)} It begins with:\n${firstLines(t)}` };
			}
			from = at;
		}
		let to = t.length;
		if (range.end_text !== undefined) {
			const j = t.indexOf(range.end_text, from + (range.start_text?.length ?? 0));
			if (j < 0) {
				return { error: `end_text "${range.end_text}" is not in ${where}${range.start_text !== undefined ? ' after start_text' : ''}.${nearMatch(t.slice(from), range.end_text)}` };
			}
			to = range.include_end ? j + range.end_text.length : j;
		}
		t = t.slice(from, to);
	}
	return { text: t };
}

/** The text of a chat message: "last_user", "last_assistant", a number (1 = first, -1 = last) or a message id. */
export function chatMessageText(messages: readonly { readonly role: string; readonly content: string; readonly id?: string }[], ref: string | number): CopyRead {
	const list = messages.map((m, i) => `${i + 1} (${m.role})`).join(', ') || '(none)';
	let m: { content: string } | undefined;
	if (typeof ref === 'number') {
		m = ref > 0 ? messages[ref - 1] : messages[messages.length + ref];
	} else {
		const r = ref.trim().toLowerCase().replace(/[\s-]+/g, '_');
		const role = r === 'last_user' || r === 'user_last' || r === 'user' ? 'user' : r === 'last_assistant' || r === 'assistant_last' || r === 'last_answer' || r === 'assistant' ? 'assistant' : undefined;
		m = role ? [...messages].reverse().find(x => x.role === role) : messages.find(x => x.id === ref.trim());
	}
	return m ? { text: m.content } : { error: `this chat has no message ${typeof ref === 'number' ? ref : `"${ref}"`}. Its messages: ${list}` };
}

// -------------------------------------------------------------------------------------------------------------------
// the copies in a tool call's arguments
// -------------------------------------------------------------------------------------------------------------------

const JSON_TEXT = /^\s*[{[]/;
const mayHoldCopy = (s: string) => JSON_TEXT.test(s) && (s.includes('"copy"') || s.includes('"from_file"'));

/** Every copy in the arguments (any depth; also inside a JSON text value), with where it is. */
export function copyRefsIn(args: unknown): { at: string; ref: ICopyRef | { error: string } }[] {
	const out: { at: string; ref: ICopyRef | { error: string } }[] = [];
	const walk = (v: unknown, at: string) => {
		const ref = parseCopyValue(v);
		if (ref) {
			out.push({ at, ref });
		} else if (Array.isArray(v)) {
			v.forEach((x, i) => walk(x, `${at}[${i}]`));
		} else if (isRecord(v)) {
			Object.entries(v).forEach(([k, x]) => walk(x, at ? `${at}.${k}` : k));
		} else if (typeof v === 'string' && mayHoldCopy(v)) {
			try { walk(JSON.parse(v), at); } catch { /* not JSON */ }
		}
	};
	walk(args, '');
	return out;
}

/**
 * The arguments with every copy replaced by its text. Each source is read once with `read` (the caller's own rules);
 * any problem stops the call (nothing is run) with an error that says which value and why.
 */
export async function resolveCopyArgs(args: Record<string, unknown>, read: CopyReader): Promise<{ args: Record<string, unknown>; copied: ICopied[] } | { error: string }> {
	const refs = copyRefsIn(args);
	if (!refs.length) {
		return { args, copied: [] };
	}
	for (const r of refs) {
		if (isCopyError(r.ref)) {
			return { error: `Not run: the copy at ${r.at || 'the arguments'}: ${r.ref.error}. Nothing was changed.` };
		}
	}
	const texts = new Map<string, CopyRead>();
	for (const r of refs) {
		const src = (r.ref as ICopyRef).source;
		const key = JSON.stringify(src);
		if (!texts.has(key)) {
			let got: CopyRead;
			try { got = await read(src); } catch (e) { got = { error: e instanceof Error ? e.message : String(e) }; }
			texts.set(key, got);
			if (isCopyError(got)) {
				return { error: `Not run: copy from ${copySourceLabel(src)} (at ${r.at || 'the arguments'}) could not be read: ${got.error}. Nothing was changed.` };
			}
		}
	}
	const copied: ICopied[] = [];
	let problem: string | undefined;
	const map = (v: unknown, at: string): unknown => {
		if (problem) {
			return v;
		}
		const ref = parseCopyValue(v);
		if (ref && !isCopyError(ref)) {
			const label = copySourceLabel(ref.source);
			const got = texts.get(JSON.stringify(ref.source)) as { text: string };
			const part = applyCopyRange(got.text, ref.range, label);
			if (isCopyError(part)) {
				problem = `Not run: the copy at ${at || 'the arguments'}: ${part.error}. Nothing was changed.`;
				return v;
			}
			// secrets are never copied around by an AI: secret-looking values become •••• (aiSecretMask.ts)
			const text = maskSecretsInTextForWeb(part.text);
			copied.push({ at, label, chars: text.length, ...(text !== part.text ? { masked: true } : {}) });
			return text;
		}
		if (Array.isArray(v)) {
			return v.map((x, i) => map(x, `${at}[${i}]`));
		}
		if (isRecord(v)) {
			return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, map(x, at ? `${at}.${k}` : k)]));
		}
		if (typeof v === 'string' && mayHoldCopy(v)) {
			try { return JSON.stringify(map(JSON.parse(v), at)); } catch { return v; }
		}
		return v;
	};
	const out = map(args, '') as Record<string, unknown>;
	return problem ? { error: problem } : { args: out, copied };
}

/** The chat / card line for what was pasted ("Copied 3,475 characters from the file ... into operations[0].settings.goal"). */
export function copiedWords(copied: readonly ICopied[]): string {
	return copied.map(c => `${c.chars.toLocaleString('en-US')} characters from ${c.label} into ${c.at}`).join('; ');
}

// -------------------------------------------------------------------------------------------------------------------
// safety net: a long text retyped inline
// -------------------------------------------------------------------------------------------------------------------

/** A text the AI saw in this run / chat, and the copy that names it. */
export interface ICopySeenText {
	readonly label: string;
	readonly text: string;
	/** the source part of a copy that pastes it, e.g. {"file": "/p/doc.md"} */
	readonly copy: Record<string, unknown>;
}

/** The long inline strings of the arguments (copies are not strings, so they are never among them). */
export function longInlineTexts(args: unknown, min = COPY_LONG_TEXT_CHARS): { at: string; text: string }[] {
	const out: { at: string; text: string }[] = [];
	const walk = (v: unknown, at: string) => {
		if (typeof v === 'string') {
			if (JSON_TEXT.test(v)) {
				try {
					const parsed = JSON.parse(v);
					if (parsed && typeof parsed === 'object') {
						walk(parsed, at);
						return;
					}
				} catch { /* plain text */ }
			}
			if (v.length > min) {
				out.push({ at, text: v });
			}
		} else if (Array.isArray(v)) {
			v.forEach((x, i) => walk(x, `${at}[${i}]`));
		} else if (isRecord(v)) {
			Object.entries(v).forEach(([k, x]) => walk(x, at ? `${at}.${k}` : k));
		}
	};
	walk(args, '');
	return out;
}

/**
 * The text without any white space, and where each kept character was in the text: two texts that differ only in
 * spaces, tabs and line breaks (added, removed or changed) are then the same.
 */
function squeeze(text: string): { s: string; pos: number[] } {
	const pos: number[] = [];
	let s = '';
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (!/\s/.test(c)) {
			s += c;
			pos.push(i);
		}
	}
	return { s, pos };
}

/** How much of `text` shows up in the source: the share of up to 8 pieces of 60 characters found in it. */
function overlap(text: string, source: string): number {
	const n = Math.min(8, Math.floor(text.length / 60));
	if (n < 2) {
		return 0;
	}
	let hits = 0;
	for (let k = 0; k < n; k++) {
		const at = Math.floor(k * (text.length - 60) / (n - 1));
		if (source.includes(text.slice(at, at + 60))) {
			hits++;
		}
	}
	return hits / n;
}

const shortCopy = (copy: Record<string, unknown>) => JSON.stringify({ copy });

/**
 * Safety net: each long inline text of the arguments that is a text the AI saw with only white space changed is
 * replaced by the exact source text; one that is mostly the same but differs is kept, with a note. An exact text is
 * left alone. Returns the new arguments and the notes for the model.
 */
export function replaceRetypedTexts(args: Record<string, unknown>, seen: readonly ICopySeenText[], min = COPY_LONG_TEXT_CHARS): { args: Record<string, unknown>; notes: string[]; replaced: { at: string; label: string; chars: number }[] } {
	const long = longInlineTexts(args, min);
	if (!long.length || !seen.length) {
		return { args, notes: [], replaced: [] };
	}
	const squeezed = new Map<ICopySeenText, { s: string; pos: number[] }>();
	const sq = (t: ICopySeenText) => { let v = squeezed.get(t); if (!v) { v = squeeze(t.text); squeezed.set(t, v); } return v; };
	const swap = new Map<string, { text: string; label: string }>();
	const notes: string[] = [];
	const replaced: { at: string; label: string; chars: number }[] = [];
	for (const l of long) {
		if (seen.some(t => t.text.includes(l.text))) {
			continue;
		}
		const mine = squeeze(l.text).s;
		let done = false;
		for (const t of seen) {
			const src = sq(t);
			const i = src.s.indexOf(mine);
			if (i >= 0 && mine.length > 0) {
				const exact = t.text.slice(src.pos[i], src.pos[i + mine.length - 1] + 1);
				swap.set(l.text, { text: exact, label: t.label });
				replaced.push({ at: l.at, label: t.label, chars: exact.length });
				notes.push(`Replaced your retyped text at ${l.at} (${l.text.length} characters) with an exact copy of ${t.label} (it differed only in spaces / line breaks). Next time pass ${shortCopy(t.copy)} (with a part) instead of retyping.`);
				done = true;
				break;
			}
		}
		if (done) {
			continue;
		}
		const like = seen.map(t => ({ t, share: overlap(mine, sq(t).s) })).sort((a, b) => b.share - a.share)[0];
		if (like && like.share >= 0.375) {
			notes.push(`Your text at ${l.at} (${l.text.length} characters) looks retyped from ${like.t.label} but differs from it in places; it was saved as you sent it. If it should be the same text, pass ${shortCopy(like.t.copy)} (with a part: from_heading, line_start / line_end or start_text / end_text) instead of retyping.`);
		}
	}
	if (!swap.size) {
		return { args, notes, replaced };
	}
	const map = (v: unknown): unknown => {
		if (typeof v === 'string') {
			const hit = swap.get(v);
			if (hit) {
				return hit.text;
			}
			if (JSON_TEXT.test(v)) {
				try {
					const parsed = JSON.parse(v);
					if (parsed && typeof parsed === 'object') {
						return JSON.stringify(map(parsed));
					}
				} catch { /* plain text */ }
			}
			return v;
		}
		if (Array.isArray(v)) {
			return v.map(map);
		}
		if (isRecord(v)) {
			return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, map(x)]));
		}
		return v;
	};
	return { args: map(args) as Record<string, unknown>, notes, replaced };
}

/** A tool's result text with notes for the model (a JSON object gets "copy_note"; other text gets a last line). */
export function withCopyNotes(text: string, notes: readonly string[]): string {
	if (!notes.length) {
		return text;
	}
	try {
		const j = JSON.parse(text);
		if (isRecord(j)) {
			return JSON.stringify({ ...j, copy_note: notes.join(' ') }, undefined, 2);
		}
	} catch { /* plain text */ }
	return `${text}\n\nNote: ${notes.join(' ')}`;
}

// -------------------------------------------------------------------------------------------------------------------
// one call: safety net, then the copies (what both hosts run before a tool that writes text)
// -------------------------------------------------------------------------------------------------------------------

export interface ICopyPrepared {
	readonly args: Record<string, unknown>;
	/** what was pasted from copies */
	readonly copied: readonly ICopied[];
	/** what the safety net replaced */
	readonly replaced: readonly { at: string; label: string; chars: number }[];
	/** notes for the model (added to the tool result) */
	readonly notes: readonly string[];
}

/**
 * Before a tool that writes text runs: long retyped texts are checked against what the AI saw (`seen` is asked only when
 * there is a long inline text), then every copy is pasted. An error means the call is not run.
 */
export async function prepareCopyArgs(args: Record<string, unknown>, host: { readonly read: CopyReader; readonly seen?: () => Promise<readonly ICopySeenText[]> }): Promise<ICopyPrepared | { error: string }> {
	let current = args;
	let notes: string[] = [];
	let replaced: { at: string; label: string; chars: number }[] = [];
	if (host.seen && longInlineTexts(args).length) {
		let seen: readonly ICopySeenText[] = [];
		try { seen = await host.seen(); } catch { seen = []; }
		const net = replaceRetypedTexts(current, seen);
		current = net.args;
		notes = net.notes;
		replaced = net.replaced;
	}
	const r = await resolveCopyArgs(current, host.read);
	if (isCopyError(r)) {
		return r;
	}
	const masked = r.copied.filter(c => c.masked).map(c => c.at);
	if (masked.length) {
		notes = [...notes, `Secret-looking values (keys, tokens, passwords) in the copy at ${masked.join(', ')} were pasted as •••• (an AI never copies secrets).`];
	}
	return { args: r.args, copied: r.copied, replaced, notes };
}
