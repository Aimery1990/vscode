/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { TICKET_CHANGE_RECORDS_HEADING } from './ticketChangeLog.js';
import { CanonicalStatusCategory } from './workspacesExplorer.js';

/*
 * CI-163 (ANYAG-0704, memory phase P4): the ticket summary `<ticket>/.agents/summary.md`, pure logic.
 *
 * A short (1-2 KB) summary of a ticket's work log with fixed sections (Goal, Current state, Key decisions, Open items,
 * Recent changes) and a front matter that says which work log entry it covers up to (`covers_until`, the file name of
 * the newest covered entry). It is made incrementally: the old summary plus only the entries after `covers_until`.
 * It is made when 10 or more new entries exist, when the status becomes a Done / Removed one, or on request (the
 * "Refresh summary" button of the ticket page, or the AI with anyagent_get_ticket_data refresh_summary). The IO side is
 * `browser/ticketSummaryService.ts`.
 */

export const TICKET_SUMMARY_FILE = 'summary.md';
/** A summary is made by itself once this many work log entries exist after `covers_until`. */
export const TICKET_SUMMARY_NEW_ENTRIES_TRIGGER = 10;
/** The fixed sections, in order. */
export const TICKET_SUMMARY_SECTIONS = ['Goal', 'Current state', 'Key decisions', 'Open items', 'Recent changes'] as const;
/** The summary text (without front matter) is cut after this many characters. */
export const TICKET_SUMMARY_MAX_CHARS = 3000;
/** One work log entry given to the model is cut after this many characters ... */
export const TICKET_SUMMARY_ENTRY_MAX_CHARS = 2000;
/** ... and all new entries together after this many (the newest are kept). */
export const TICKET_SUMMARY_INPUT_MAX_CHARS = 40000;
/** The AI reading a ticket gets at most this many entries newer than the summary (newest kept). */
export const TICKET_SUMMARY_AI_NEWER_ENTRIES_MAX = 20;

export const TICKET_SUMMARY_NO_MODEL_MESSAGE = 'No AI model is set up, so no summary was made.';
export const TICKET_SUMMARY_NO_LOGS_MESSAGE = 'There is nothing new in the work log since the last summary, so it was not changed.';
export const TICKET_SUMMARY_FAILED_SENTENCE = 'The summary could not be made.';

/** Why a summary is made. */
export type TicketSummaryReason = 'new-entries' | 'closed' | 'manual' | 'ai';

export interface ITicketSummary {
	readonly ticket: string;
	/** The file name of the newest work log entry the summary covers ('' when it covers none). */
	readonly coversUntil: string;
	/** Local time `YYYY-MM-DD HH:mm:ss`. */
	readonly updated: string;
	/** The summary text (the sections, no front matter). */
	readonly body: string;
	/** The whole file as stored (what Copy copies). */
	readonly text: string;
}

/** One work log entry as the summary reads it. */
export interface ITicketSummaryLogEntry {
	/** The file name of its first part, e.g. `Ticket_DEMO-0001_20261214_101500_001.log`. */
	readonly file: string;
	/** Its header line, e.g. `2026-12-14 10:15:00 -05:00 · Field changes`. */
	readonly header: string;
	readonly text: string;
}

export type TicketSummaryRefreshResult =
	| { readonly status: 'made'; readonly message: string; readonly summary: ITicketSummary; readonly newEntries: number }
	| { readonly status: 'no-model'; readonly message: string }
	| { readonly status: 'no-new-entries'; readonly message: string; readonly summary?: ITicketSummary }
	| { readonly status: 'failed'; readonly message: string; readonly error: string };

// ------------------------------------------------------------------------------------------------
// The file
// ------------------------------------------------------------------------------------------------

/** `YYYY-MM-DD HH:mm:ss` in local time. */
export function formatSummaryTime(date: Date): string {
	const p = (n: number) => String(n).padStart(2, '0');
	return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

/** The stored file: front matter (ticket, covers_until, updated) and the sections. */
export function serializeTicketSummary(s: Pick<ITicketSummary, 'ticket' | 'coversUntil' | 'updated' | 'body'>): string {
	return `---\nticket: ${s.ticket}\ncovers_until: ${s.coversUntil}\nupdated: ${s.updated}\n---\n${s.body.trim()}\n`;
}

/** Reads a stored summary; undefined for an empty file. A file without front matter is all body. */
export function parseTicketSummary(text: string | undefined): ITicketSummary | undefined {
	if (!text || !text.trim()) {
		return undefined;
	}
	const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
	if (!m) {
		return { ticket: '', coversUntil: '', updated: '', body: text.trim(), text };
	}
	const field = (key: string) => (m[1].match(new RegExp(`^${key}:[ \\t]*(.*)$`, 'm'))?.[1] ?? '').trim();
	return { ticket: field('ticket'), coversUntil: field('covers_until'), updated: field('updated'), body: m[2].trim(), text };
}

// ------------------------------------------------------------------------------------------------
// Which entries are new
// ------------------------------------------------------------------------------------------------

/** Sort key of a work log file name (`..._YYYYMMDD_HHMMSS_NNN.log`): time stamp, then part number. */
export function worklogFileKey(file: string): string {
	const m = file.match(/_(\d{8}_\d{6})_(\d{3})\.log$/i);
	return m ? `${m[1]}_${m[2]}` : file;
}

/**
 * The entries after `coversUntil` (oldest first). Entries are given oldest first or newest first (any order; they are
 * sorted by their file name). No `coversUntil`: all entries.
 */
export function entriesAfter<T extends { readonly file: string }>(entries: readonly T[], coversUntil: string | undefined): T[] {
	const sorted = [...entries].sort((a, b) => worklogFileKey(a.file).localeCompare(worklogFileKey(b.file)));
	const cut = (coversUntil || '').trim();
	if (!cut) {
		return sorted;
	}
	const key = worklogFileKey(cut);
	return sorted.filter(e => worklogFileKey(e.file).localeCompare(key) > 0);
}

/** Rule (a): a summary is made by itself once 10 or more entries exist after `covers_until`. */
export function hasEnoughNewEntries(newEntries: number): boolean {
	return newEntries >= TICKET_SUMMARY_NEW_ENTRIES_TRIGGER;
}

/** Rule (b): a status of the Done or Removed category closes the ticket (a closing summary is made). */
export function isClosingStatusCategory(category: CanonicalStatusCategory | undefined): boolean {
	return category === 'Done' || category === 'Removed';
}

/**
 * Whether a summary is made, and why (undefined: not made). `manual` and `ai` always ask for one (they still need new
 * entries, see {@link buildTicketSummaryPrompt}); a status change to a closing status makes one when anything is new;
 * otherwise only 10+ new entries do.
 */
export function summaryTrigger(input: { readonly requested?: 'manual' | 'ai'; readonly closedNow?: boolean; readonly newEntries: number }): TicketSummaryReason | undefined {
	if (input.requested) {
		return input.requested;
	}
	if (input.closedNow && input.newEntries > 0) {
		return 'closed';
	}
	return hasEnoughNewEntries(input.newEntries) ? 'new-entries' : undefined;
}

// ------------------------------------------------------------------------------------------------
// Automatic summaries: who, how many, the switch
// ------------------------------------------------------------------------------------------------

/** The setting "Make ticket summaries automatically" (Settings > AI LLM Providers; application storage, default on). */
export const TICKET_SUMMARY_AUTO_STORAGE_KEY = 'anyagent.ticketSummary.auto';
export const TICKET_SUMMARY_AUTO_LABEL = 'Make ticket summaries automatically';
export const TICKET_SUMMARY_AUTO_HELP = 'After 10 new work log entries, or when you or the AI set a ticket to Done or Removed, the Default Model writes a short summary. Changes made by workflow runs never start one.';
/** At most this many automatic summaries per hour (a request is never limited). */
export const TICKET_SUMMARY_AUTO_PER_HOUR = 20;
/** Tests: another hourly limit. */
export const TICKET_SUMMARY_AUTO_LIMIT_ENV = 'ANYAGENT_TICKET_SUMMARY_AUTO_LIMIT';

/**
 * Whether a change by this actor (`update_by` of the work log entry / the change actor kind) may start an automatic
 * summary: only the user and the AI (Agent Central tools, AI Agent). Workflow runs and the system never do, so a run that
 * creates or finishes hundreds of tickets never spends model calls by itself.
 */
export function canStartAutomaticSummary(actor: string | undefined): boolean {
	const a = (actor || '').trim().toLowerCase();
	return a === 'user' || a.startsWith('user ') || a === 'ai agent' || a.startsWith('ai agent ');
}

/** The automatic summaries started within the last hour (the times kept), and whether one more may start. */
export function automaticSummaryAllowed(startedAt: readonly number[], now: number, perHour: number): { allowed: boolean; recent: number[] } {
	const recent = startedAt.filter(t => now - t < 3600000);
	return { allowed: recent.length < perHour, recent };
}

// ------------------------------------------------------------------------------------------------
// The model call
// ------------------------------------------------------------------------------------------------

/** An entry as the model reads it: the machine readable change records and long text cut. */
export function entryTextForSummary(text: string): string {
	let t = text || '';
	const idx = t.indexOf(TICKET_CHANGE_RECORDS_HEADING);
	if (idx >= 0) {
		t = t.slice(0, idx);
	}
	t = t.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
	return t.length > TICKET_SUMMARY_ENTRY_MAX_CHARS ? `${t.slice(0, TICKET_SUMMARY_ENTRY_MAX_CHARS)}\n... [cut]` : t;
}

export const TICKET_SUMMARY_SYSTEM_PROMPT = [
	'You keep the summary of one ticket of AnyAgent (a work tracker). You get the old summary (if any) and the work log entries written after it.',
	'Write the new summary: the old summary updated with what the new entries say. Keep what is still true, drop what is no longer true.',
	'Answer with exactly these five Markdown sections and nothing else (no front matter, no code fence, no text before or after):',
	'## Goal',
	'(one or two sentences: what the ticket is for)',
	'## Current state',
	'(where the work stands now: status, what is done, what runs)',
	'## Key decisions',
	'(one line per decision: "- <time> · <what was decided> · <log file name>"; the log file name is the source entry it came from; "- None" when there are none)',
	'## Open items',
	'(one line per open question or task still to do; "- None" when there are none)',
	'## Recent changes',
	'(the main changes of the new entries, one line each, newest last, at most 6 lines)',
	'Rules: write plain English, short lines, numbered or bulleted items one per line. Keep the whole summary under 1800 characters. Use only facts from the old summary and the entries; never invent. Never copy passwords, API keys or tokens.'
].join('\n');

/** The model input: the system prompt and the user message (old summary + the new entries, oldest first). */
export function buildTicketSummaryPrompt(input: {
	readonly ticketId: string;
	readonly title?: string;
	readonly status?: string;
	readonly oldSummary?: ITicketSummary;
	readonly newEntries: readonly ITicketSummaryLogEntry[];
}): { system: string; user: string; usedEntries: number } {
	const parts: string[] = [];
	parts.push(`Ticket: ${input.ticketId}${input.title ? ` "${input.title}"` : ''}${input.status ? ` (status now: ${input.status})` : ''}`);
	parts.push(input.oldSummary?.body ? `=== OLD SUMMARY (covers the work log up to ${input.oldSummary.coversUntil || 'the start'}) ===\n${input.oldSummary.body}` : '=== OLD SUMMARY ===\n(none: this is the first summary)');
	// the newest entries are kept when they do not all fit
	const texts = input.newEntries.map(e => `--- ${e.file} · ${e.header}\n${entryTextForSummary(e.text)}`);
	const kept: string[] = [];
	let size = 0;
	for (let i = texts.length - 1; i >= 0; i--) {
		if (size + texts[i].length > TICKET_SUMMARY_INPUT_MAX_CHARS && kept.length > 0) {
			break;
		}
		kept.unshift(texts[i]);
		size += texts[i].length;
	}
	const skipped = texts.length - kept.length;
	parts.push(`=== NEW WORK LOG ENTRIES (${input.newEntries.length}, oldest first${skipped > 0 ? `; the ${skipped} oldest are left out to save space` : ''}) ===\n${kept.join('\n\n')}`);
	return { system: TICKET_SUMMARY_SYSTEM_PROMPT, user: parts.join('\n\n'), usedEntries: kept.length };
}

/**
 * The model's answer as the summary text: code fences and a front matter it added are removed, a missing section is
 * added with "- None", and a too long text is cut.
 */
export function normalizeSummaryBody(answer: string): string {
	let t = (answer || '').trim();
	t = t.replace(/^```[a-z]*\r?\n/i, '').replace(/\r?\n```\s*$/, '').trim();
	t = t.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
	const firstHeading = t.search(/^##\s+/m);
	if (firstHeading > 0) {
		t = t.slice(firstHeading).trim();
	}
	for (const section of TICKET_SUMMARY_SECTIONS) {
		if (!new RegExp(`^##\\s+${section}\\s*$`, 'mi').test(t)) {
			t = `${t}\n\n## ${section}\n- None`.trim();
		}
	}
	if (t.length > TICKET_SUMMARY_MAX_CHARS) {
		t = `${t.slice(0, TICKET_SUMMARY_MAX_CHARS).trimEnd()}\n... [cut]`;
	}
	return t;
}

// ------------------------------------------------------------------------------------------------
// What the AI reading a ticket gets
// ------------------------------------------------------------------------------------------------

export interface ITicketSummaryForAi {
	/** The summary text, or null when the ticket has none yet. */
	readonly summary: string | null;
	readonly covers_until: string | null;
	readonly updated: string | null;
	/** How many work log entries are newer than the summary. */
	readonly entries_after_summary: number;
	/** The newest of them (at most 20), oldest first, each cut to 2000 characters. */
	readonly entries_after_summary_shown: readonly { readonly file: string; readonly header: string; readonly text: string }[];
	readonly note: string;
}

/**
 * The summary of the ticket an AI reads, with the work log entries written after it (`newerEntries`: the newest of
 * them, oldest first; `totalNewer`: how many there are in all, when only the newest were read).
 */
export function buildTicketSummaryForAi(summary: ITicketSummary | undefined, newerEntries: readonly ITicketSummaryLogEntry[], totalNewer = newerEntries.length): ITicketSummaryForAi {
	const shown = newerEntries.slice(-TICKET_SUMMARY_AI_NEWER_ENTRIES_MAX).map(e => ({ file: e.file, header: e.header, text: entryTextForSummary(e.text) }));
	const left = Math.max(totalNewer, newerEntries.length) - shown.length;
	return {
		summary: summary?.body || null,
		covers_until: summary ? (summary.coversUntil || null) : null,
		updated: summary ? (summary.updated || null) : null,
		entries_after_summary: Math.max(totalNewer, newerEntries.length),
		entries_after_summary_shown: shown,
		note: `${summary ? `The summary (.agents/${TICKET_SUMMARY_FILE}) covers the work log up to covers_until; entries_after_summary_shown are the entries written after it.` : 'This ticket has no summary yet; entries_after_summary_shown are its newest work log entries.'}${left > 0 ? ` ${left} older entries are not shown.` : ''} For every change record call anyagent_get_ticket_history. To make a new summary now, call anyagent_get_ticket_data with refresh_summary: true.`
	};
}

// ------------------------------------------------------------------------------------------------
// Service
// ------------------------------------------------------------------------------------------------

export const ITicketSummaryService = createDecorator<ITicketSummaryService>('ticketSummaryService');

export interface ITicketSummaryService {
	readonly _serviceBrand: undefined;
	/** A ticket's summary changed (the ticket folder). */
	readonly onDidChangeSummary: Event<URI>;
	/** A summary job of a ticket started or ended (the ticket folder). */
	readonly onDidChangeRunning: Event<URI>;
	/** The stored summary of a ticket folder, or undefined. */
	read(ticketFolder: URI): Promise<ITicketSummary | undefined>;
	/** Makes the summary now (incremental) with the model set for AI features. Never throws. */
	refresh(ticketFolder: URI, reason: TicketSummaryReason): Promise<TicketSummaryRefreshResult>;
	isRunning(ticketFolder: URI): boolean;
	/** The summary and the entries after it, for an AI reading the ticket. */
	readForAi(ticketFolder: URI): Promise<ITicketSummaryForAi>;
}
