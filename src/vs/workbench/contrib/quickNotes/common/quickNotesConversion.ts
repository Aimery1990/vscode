/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { CanonicalStatusCategory } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { IStatusOption } from '../../workspacesExplorer/common/ticketStatusPicker.js';
import { IQuickNoteConversion, IQuickNoteItem, IQuickNoteLink, QuickNoteFileFormat, QuickNoteStatus } from './quickNotes.js';
import { accountStorageKey } from '../../customModules/common/anyagentAccountData.js';

/*
 * UI-88: the pure parts of the Quick Notes conversion (status mapping, migration, titles, file names, preferences).
 */

// ---------------------------------------------------------------------------------------------------------------
// Note statuses
// ---------------------------------------------------------------------------------------------------------------

export const QUICK_NOTE_STATUSES: readonly QuickNoteStatus[] = ['todo', 'inProgress', 'done', 'archived'];

export const QUICK_NOTE_STATUS_LABELS: Readonly<Record<QuickNoteStatus, string>> = {
	todo: 'To Do',
	inProgress: 'In Progress',
	done: 'Done',
	archived: 'Archived'
};

/** A stored status, old spellings included (`doing` before UI-88), as a current note status. Unknown / none: To Do. */
export function normalizeQuickNoteStatus(raw: unknown): QuickNoteStatus {
	const key = typeof raw === 'string' ? raw.trim().toLowerCase().replace(/[\s_-]+/g, '') : '';
	if (key === 'doing' || key === 'inprogress') {
		return 'inProgress';
	}
	if (key === 'done') {
		return 'done';
	}
	if (key === 'archived') {
		return 'archived';
	}
	return 'todo';
}

function isFileFormat(value: unknown): value is QuickNoteFileFormat {
	return value === 'md' || value === 'txt';
}

/** A stored conversion, validated (undefined when missing or malformed). */
export function parseQuickNoteConversion(raw: unknown): IQuickNoteConversion | undefined {
	if (!raw || typeof raw !== 'object') {
		return undefined;
	}
	const value = raw as { kind?: unknown; ticketType?: unknown; status?: unknown; format?: unknown };
	if (value.kind === 'ticket' && typeof value.ticketType === 'string' && value.ticketType.trim()) {
		const status = typeof value.status === 'string' && value.status.trim() ? value.status.trim() : undefined;
		return status ? { kind: 'ticket', ticketType: value.ticketType.trim(), status } : { kind: 'ticket', ticketType: value.ticketType.trim() };
	}
	if (value.kind === 'file' && isFileFormat(value.format)) {
		return { kind: 'file', format: value.format };
	}
	return undefined;
}

function parseLink(raw: unknown): IQuickNoteLink | undefined {
	if (!raw || typeof raw !== 'object') {
		return undefined;
	}
	const value = raw as { kind?: unknown; uri?: unknown; label?: unknown };
	if ((value.kind === 'ticket' || value.kind === 'file') && typeof value.uri === 'string' && value.uri) {
		return { kind: value.kind, uri: value.uri, label: typeof value.label === 'string' ? value.label : '' };
	}
	return undefined;
}

/**
 * The notes read from storage: malformed entries dropped, statuses normalized (`doing` -> `inProgress`), conversions
 * and links validated. `changed` is true when anything was rewritten (the caller saves the migrated list once).
 */
export function migrateStoredQuickNotes(parsed: unknown): { notes: IQuickNoteItem[]; changed: boolean } {
	if (!Array.isArray(parsed)) {
		return { notes: [], changed: false };
	}
	let changed = false;
	const notes: IQuickNoteItem[] = [];
	for (const item of parsed) {
		if (!item || typeof item !== 'object' || typeof item.id !== 'string' || typeof item.content !== 'string') {
			changed = true;
			continue;
		}
		const status = normalizeQuickNoteStatus(item.status);
		if (item.status !== status) {
			changed = true;
		}
		const note: IQuickNoteItem = { ...item, status };
		if (item.conversion !== undefined) {
			const conversion = parseQuickNoteConversion(item.conversion);
			if (conversion) {
				note.conversion = conversion;
			} else {
				delete note.conversion;
				changed = true;
			}
		}
		if (item.link !== undefined) {
			const link = parseLink(item.link);
			if (link) {
				note.link = link;
			} else {
				delete note.link;
				changed = true;
			}
		}
		if (item.title !== undefined && typeof item.title !== 'string') {
			delete note.title;
			changed = true;
		}
		notes.push(note);
	}
	return { notes, changed };
}

// ---------------------------------------------------------------------------------------------------------------
// Status mapping (note status -> a status of the chosen ticket type)
// ---------------------------------------------------------------------------------------------------------------

const PREFERRED_CATEGORY: Readonly<Record<QuickNoteStatus, CanonicalStatusCategory>> = {
	todo: 'Todo',
	inProgress: 'In Progress',
	done: 'Done',
	archived: 'Archived'
};

/**
 * The status a new ticket made from a note starts in: the first status of the template whose category matches the
 * note's status (To Do -> Todo, In Progress -> In Progress, Done -> Done, Archived -> Archived), else the first Todo status, else the first
 * status. `requested` (the user's pick on the card / in the dialog) wins when the template has it.
 */
export function pickTicketStatusForNote(options: readonly IStatusOption[], noteStatus: QuickNoteStatus | undefined, requested?: string): string | undefined {
	if (requested) {
		const wanted = requested.trim().toLowerCase();
		const match = options.find(o => o.status.trim().toLowerCase() === wanted);
		if (match) {
			return match.status;
		}
	}
	const category = PREFERRED_CATEGORY[noteStatus ?? 'todo'];
	return options.find(o => o.category === category)?.status
		?? options.find(o => o.category === 'Todo')?.status
		?? options[0]?.status;
}

/**
 * UI-90: the status a new ticket made from a note starts in, whatever the note's own status: `requested` (the user's
 * pick on the card / in the dialog) when the template has it, else the first Todo status ("To Do"), else the first.
 */
export function pickDefaultTicketStatus(options: readonly IStatusOption[], requested?: string): string | undefined {
	return pickTicketStatusForNote(options, 'todo', requested);
}

/** UI-90: the ticket type used when nothing was chosen or remembered. */
export const BUILT_IN_DEFAULT_TICKET_TYPE = 'task';

/** UI-90: the type of the built-in default: Task (by id or name), else the first available type, else none. */
export function builtInDefaultTicketType(types: readonly { readonly id: string; readonly name: string }[]): string | undefined {
	const task = types.find(t => t.id.toLowerCase() === BUILT_IN_DEFAULT_TICKET_TYPE || t.name.trim().toLowerCase() === BUILT_IN_DEFAULT_TICKET_TYPE);
	return (task ?? types[0])?.id;
}

/**
 * UI-90: the conversion a note without a type of its own uses: the remembered Default Conversion (when its type
 * still exists), else the built-in default (Task, status left to {@link pickDefaultTicketStatus}: To Do).
 */
export function defaultNoteConversion(remembered: IQuickNoteConversion | undefined, types: readonly { readonly id: string; readonly name: string }[]): IQuickNoteConversion | undefined {
	if (remembered && (remembered.kind === 'file' || types.some(t => t.id.toLowerCase() === remembered.ticketType.toLowerCase()))) {
		return remembered;
	}
	const type = builtInDefaultTicketType(types);
	return type ? { kind: 'ticket', ticketType: type } : undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Titles and file names
// ---------------------------------------------------------------------------------------------------------------

export const QUICK_NOTE_TITLE_MAX_LENGTH = 80;

function capAtWord(text: string, max: number): string {
	if (text.length <= max) {
		return text;
	}
	const cut = text.slice(0, max);
	const space = cut.lastIndexOf(' ');
	return (space > max * 0.5 ? cut.slice(0, space) : cut).replace(/[\s,;:.\-]+$/, '');
}

/** A title from the note text alone (no model): its first non-empty line without Markdown marks, capped. */
export function fallbackTitleFromContent(content: string): string {
	const line = (content || '').split(/\r?\n/).map(l => l.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/, '').trim()).find(l => !!l) ?? '';
	return capAtWord(line.replace(/\s+/g, ' '), 60);
}

/** The title a model answered, cleaned: first line, no "Title:" prefix, quotes, Markdown marks or final period. */
export function cleanGeneratedTitle(raw: string | undefined): string {
	let text = (raw || '').replace(/```[a-z]*\n?/gi, '').trim();
	text = text.split(/\r?\n/).map(l => l.trim()).find(l => !!l) ?? '';
	text = text.replace(/^(?:#{1,6}\s+|\*\*)/, '').replace(/\*\*$/, '').trim();
	text = text.replace(/^(?:title|ticket title|\u6807\u9898)\s*[:\uff1a]\s*/i, '').trim();
	text = text.replace(/^["'`\u201c\u2018\u300c]+|["'`\u201d\u2019\u300d]+$/g, '').trim();
	text = text.replace(/[.\u3002]$/, '').trim();
	return capAtWord(text.replace(/\s+/g, ' '), QUICK_NOTE_TITLE_MAX_LENGTH);
}

/** A polished text a model answered: a single surrounding code fence removed, trimmed. */
export function cleanPolishedText(raw: string | undefined): string {
	const text = (raw || '').trim();
	const fence = text.match(/^```[a-z]*\n([\s\S]*?)\n```$/i);
	return (fence ? fence[1] : text).trim();
}

/** A file name (without extension) from a title: characters not allowed in file names removed, capped, never empty. */
export function fileBaseNameFromTitle(title: string): string {
	const printable = Array.from(title || '').map(ch => ch.charCodeAt(0) < 32 ? ' ' : ch).join('');
	const base = printable
		.replace(/[\\/:*?"<>|]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^[.\s]+|[.\s]+$/g, '');
	return capAtWord(base, 60) || 'Quick Note';
}

/**
 * The first free file name for `base`.`format` (never overwrites): `base.md`, `base (2).md`, `base (3).md`, ...
 * `exists` is asked case-insensitively by the caller's file system.
 */
export async function uniqueFileName(base: string, format: QuickNoteFileFormat, exists: (name: string) => Promise<boolean>): Promise<string> {
	for (let n = 1; n < 1000; n++) {
		const name = n === 1 ? `${base}.${format}` : `${base} (${n}).${format}`;
		if (!await exists(name)) {
			return name;
		}
	}
	return `${base} (${Date.now()}).${format}`;
}

/** The content of a file made from a note: Markdown gets a `# title` heading, plain text the title as first line. */
export function buildNoteFileContent(title: string, content: string, format: QuickNoteFileFormat): string {
	const body = (content || '').trim();
	const head = (title || '').trim();
	if (format === 'md') {
		return `${head ? `# ${head}\n\n` : ''}${body}\n`;
	}
	return `${head ? `${head}\n\n` : ''}${body}\n`;
}

export const FILE_FORMAT_LABELS: Readonly<Record<QuickNoteFileFormat, string>> = {
	md: 'Markdown (.md)',
	txt: 'Plain text (.txt)'
};

// ---------------------------------------------------------------------------------------------------------------
// Model prompts
// ---------------------------------------------------------------------------------------------------------------

export const POLISH_SYSTEM_PROMPT = 'You polish quick notes. Rewrite the note the user gives you from spoken, informal language into clear, natural written language in the same language as the note. Keep every fact, name, number and intent; do not add new content. Improve the layout: short paragraphs, and numbered or bulleted lists with one item per line where the note lists steps or items. Answer with the polished note only, no preface, no explanation, no code fence.';

export const TITLE_SYSTEM_PROMPT = 'You write ticket titles. Read the note the user gives you and answer with one short, specific title for it (at most 10 words, in the same language as the note). Answer with the title only: no quotes, no "Title:" prefix, no final period.';

// ---------------------------------------------------------------------------------------------------------------
// Preferences (per user)
// ---------------------------------------------------------------------------------------------------------------

const DEFAULT_CONVERSION_KEY_PREFIX = 'anyagent.quickNotes.defaultConversion';
const REMEMBER_PROMPT_KEY_PREFIX = 'anyagent.quickNotes.rememberPromptSuppressed';

/**
 * CI-186: the preferences belong to the signed-in account of this window (`<prefix>:acct:<accountKey>`, see
 * anyagentAccountData.ts); the old per-e-mail values are copied there at sign-in. `_user` is kept for the callers.
 */
function userKey(prefix: string, _user: string, storage: IStorageService): string {
	return accountStorageKey(prefix, storage);
}

export function readDefaultConversion(storage: IStorageService, user: string): IQuickNoteConversion | undefined {
	try {
		return parseQuickNoteConversion(JSON.parse(storage.get(userKey(DEFAULT_CONVERSION_KEY_PREFIX, user, storage), StorageScope.PROFILE) || 'null'));
	} catch {
		return undefined;
	}
}

export function writeDefaultConversion(storage: IStorageService, user: string, conversion: IQuickNoteConversion | undefined): void {
	const valid = parseQuickNoteConversion(conversion);
	if (valid) {
		storage.store(userKey(DEFAULT_CONVERSION_KEY_PREFIX, user, storage), JSON.stringify(valid), StorageScope.PROFILE, StorageTarget.USER);
	} else {
		storage.remove(userKey(DEFAULT_CONVERSION_KEY_PREFIX, user, storage), StorageScope.PROFILE);
	}
}

export function readRememberPromptSuppressed(storage: IStorageService, user: string): boolean {
	return storage.getBoolean(userKey(REMEMBER_PROMPT_KEY_PREFIX, user, storage), StorageScope.PROFILE, false);
}

export function writeRememberPromptSuppressed(storage: IStorageService, user: string, suppressed: boolean): void {
	storage.store(userKey(REMEMBER_PROMPT_KEY_PREFIX, user, storage), suppressed, StorageScope.PROFILE, StorageTarget.USER);
}

export function sameConversion(a: IQuickNoteConversion | undefined, b: IQuickNoteConversion | undefined): boolean {
	if (!a || !b) {
		return a === b;
	}
	if (a.kind === 'ticket' && b.kind === 'ticket') {
		return a.ticketType.toLowerCase() === b.ticketType.toLowerCase() && (a.status ?? '').toLowerCase() === (b.status ?? '').toLowerCase();
	}
	return a.kind === 'file' && b.kind === 'file' && a.format === b.format;
}

/** Whether to ask "Remember this type and status for next time?" after a conversion. */
export function shouldAskToRemember(used: IQuickNoteConversion, saved: IQuickNoteConversion | undefined, suppressed: boolean): boolean {
	return !suppressed && !sameConversion(used, saved);
}

/** A short text for a conversion ("Task · Todo", "File · Markdown (.md)"). */
export function describeConversion(conversion: IQuickNoteConversion, typeName?: string): string {
	if (conversion.kind === 'file') {
		return `File · ${FILE_FORMAT_LABELS[conversion.format]}`;
	}
	return `${typeName || conversion.ticketType}${conversion.status ? ` · ${conversion.status}` : ''}`;
}
