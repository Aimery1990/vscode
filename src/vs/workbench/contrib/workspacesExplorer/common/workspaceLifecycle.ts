/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CanonicalStatusCategory } from './workspacesExplorer.js';
import { parseTicketLabels, serializeTicketLabels, TICKET_LABELS_FIELD_KEY } from './ticketLabels.js';

/**
 * Status categories and the `ticket.md` metadata line helpers (ticket status / labels, workspace labels UI-13).
 *
 * The workspace root `ticket.md` keeps `Ticket Labels` twice: as a top-level line in "Profile Data" and as a
 * `  - **Key**: value` entry of "Self Defined Data Value". CI-95: workspaces have no status list of their own any more
 * (the UI-14 `Ticket Statuses` / `Status Mapping` / `Removed Status` lines are gone); a ticket's statuses come from its
 * template (`templateStatuses.ts`).
 */

export const STATUS_CATEGORIES: readonly CanonicalStatusCategory[] = ['Todo', 'In Progress', 'Done', 'Blocked', 'Error', 'Archived', 'Removed'];

/** Colors of the canonical status categories (lifecycle matrix, Workspaces tree status chips). */
export const STATUS_CATEGORY_COLORS: { [cat in CanonicalStatusCategory]: { text: string; bg: string; border: string } } = {
	'Todo': { text: '#818cf8', bg: 'rgba(129, 140, 248, 0.16)', border: 'rgba(129, 140, 248, 0.3)' },
	'In Progress': { text: '#38bdf8', bg: 'rgba(56, 189, 248, 0.16)', border: 'rgba(56, 189, 248, 0.3)' },
	'Done': { text: '#34d399', bg: 'rgba(52, 211, 153, 0.16)', border: 'rgba(52, 211, 153, 0.3)' },
	'Blocked': { text: '#f87171', bg: 'rgba(248, 113, 113, 0.16)', border: 'rgba(248, 113, 113, 0.3)' },
	'Error': { text: '#e11d48', bg: 'rgba(225, 29, 72, 0.16)', border: 'rgba(225, 29, 72, 0.35)' },
	'Archived': { text: '#93c5fd', bg: 'rgba(147, 197, 253, 0.16)', border: 'rgba(147, 197, 253, 0.3)' },
	'Removed': { text: '#94a3b8', bg: 'rgba(148, 163, 184, 0.16)', border: 'rgba(148, 163, 184, 0.3)' }
};

/**
 * The category of a status its template does not define, guessed from its name. CI-88: a name with "archive"
 * is Archived (it used to be Removed). CI-104: a name with "error" or "fail" is Error (it used to be Blocked).
 */
export function inferStatusCategory(name: string): CanonicalStatusCategory {
	const lower = name.toLowerCase();
	// CI-104: a failure ("Error", "Failed", "Run failed") is Error (it used to be Blocked); checked first
	if (lower.includes('error') || lower.includes('fail')) {
		return 'Error';
	}
	if (lower.includes('progress') || lower.includes('dev') || lower.includes('doing') || lower.includes('test') || lower.includes('review') || lower.includes('deploy') || lower.includes('working') || lower.includes('wip')) {
		return 'In Progress';
	}
	if (lower.includes('done') || lower.includes('finish') || lower.includes('complete') || lower.includes('release') || lower.includes('close') || lower.includes('merged')) {
		return 'Done';
	}
	if (lower.includes('block') || lower.includes('hold') || lower.includes('pause') || lower.includes('wait') || lower.includes('reject') || lower.includes('issue')) {
		return 'Blocked';
	}
	if (lower.includes('archive')) {
		return 'Archived';
	}
	if (lower.includes('remove') || lower.includes('cancel') || lower.includes('discard') || lower.includes('delete') || lower.includes('trash')) {
		return 'Removed';
	}
	return 'Todo';
}

// ---------------------------------------------------------------------------------------------------------------
// ticket.md metadata lines
// ---------------------------------------------------------------------------------------------------------------

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function metadataLineRegex(key: string, indented: boolean): RegExp {
	return new RegExp(`^${indented ? '\\s+' : ''}-\\s*\\*\\*${escapeRegExp(key)}\\*\\*:\\s*(.*)$`, 'i');
}

/** The value of the first top-level `- **key**: value` line (case-insensitive key), or undefined. */
export function readTopLevelMetadata(text: string, key: string): string | undefined {
	const re = metadataLineRegex(key, false);
	for (const line of text.split(/\r?\n/)) {
		const m = line.match(re);
		if (m) {
			return m[1].trim();
		}
	}
	return undefined;
}

/**
 * Sets a workspace metadata entry in both places of a workspace `ticket.md`: the top-level line in
 * "Profile Data" and the `  - **key**:` entry of "Self Defined Data Value". Existing lines are replaced in place
 * (all of them); a missing line is added (Profile Data: after the labels line, before "Last Updated At").
 */
export function upsertWorkspaceMetadata(text: string, key: string, value: string): string {
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const lines = text.split(/\r?\n/);
	const topRe = metadataLineRegex(key, false);
	const nestedRe = metadataLineRegex(key, true);
	let hasTop = false;
	let hasNested = false;
	for (let i = 0; i < lines.length; i++) {
		if (topRe.test(lines[i])) {
			lines[i] = `- **${key}**: ${value}`;
			hasTop = true;
		} else if (nestedRe.test(lines[i])) {
			const indent = lines[i].match(/^\s+/)?.[0] ?? '  ';
			lines[i] = `${indent}- **${key}**: ${value}`;
			hasNested = true;
		}
	}

	if (!hasTop) {
		insertProfileLine(lines, `- **${key}**: ${value}`);
	}
	if (!hasNested) {
		insertSelfDefinedEntry(lines, `  - **${key}**: ${value}`);
	}
	return lines.join(eol);
}

function insertProfileLine(lines: string[], newLine: string): void {
	const profileIdx = lines.findIndex(l => /^###\s+Profile Data/i.test(l));
	if (profileIdx === -1) {
		// No Profile Data section: put it right after the Overview list (before the first "###"), else at the end
		const firstSection = lines.findIndex(l => /^###\s/.test(l));
		if (firstSection === -1) {
			lines.push(newLine);
		} else {
			lines.splice(firstSection, 0, newLine);
		}
		return;
	}
	let end = profileIdx + 1;
	while (end < lines.length && /^-\s*\*\*/.test(lines[end])) {
		end++;
	}
	const lifecycleKeys = ['ticket labels'];
	let insertAt = -1;
	for (let i = profileIdx + 1; i < end; i++) {
		const m = lines[i].match(/^-\s*\*\*([^*]+)\*\*:/);
		if (m && lifecycleKeys.includes(m[1].trim().toLowerCase())) {
			insertAt = i + 1;
		}
	}
	if (insertAt === -1) {
		const lastUpdated = lines.findIndex((l, i) => i > profileIdx && i < end && /^-\s*\*\*Last Updated At\*\*:/i.test(l));
		insertAt = lastUpdated !== -1 ? lastUpdated : end;
	}
	lines.splice(insertAt, 0, newLine);
}

function insertSelfDefinedEntry(lines: string[], newEntry: string): void {
	const valueIdx = lines.findIndex(l => /^-\s*\*\*Self Defined Data Value\*\*:/i.test(l));
	if (valueIdx === -1) {
		return;
	}
	const rest = lines[valueIdx].replace(/^-\s*\*\*Self Defined Data Value\*\*:/i, '').trim();
	if (rest && rest.toLowerCase() !== 'none') {
		// An inline value that is not a list: leave it alone
		return;
	}
	lines[valueIdx] = '- **Self Defined Data Value**:';
	let insertAt = valueIdx + 1;
	while (insertAt < lines.length && /^\s+\S/.test(lines[insertAt])) {
		insertAt++;
	}
	lines.splice(insertAt, 0, newEntry);
}

/**
 * Replaces the top-level `- **Status**:` line of a ticket.md (the ticket's own status; indented custom fields named
 * "Status" are not touched). Returns undefined when the ticket has no such line.
 */
export function setTicketStatusLine(text: string, status: string): string | undefined {
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const lines = text.split(/\r?\n/);
	const idx = lines.findIndex(l => /^-\s*\*\*Status\*\*:/i.test(l));
	if (idx === -1) {
		return undefined;
	}
	lines[idx] = `- **Status**: ${status}`;
	return lines.join(eol);
}

/**
 * UI-98: writes the ticket's Current AI Agent (`None` = unassigned): replaces the top-level `- **Current AI Agent**:`
 * line (as the AI tool does), or adds one before `- **Status**:` (else at the end).
 */
export function setCurrentAiAgentLine(text: string, agent: string): string {
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const lines = text.split(/\r?\n/);
	const newLine = `- **Current AI Agent**: ${agent.replace(/[\r\n]+/g, ' ').trim() || 'None'}`;
	const existing = lines.findIndex(l => metadataLineRegex('Current AI Agent', false).test(l));
	if (existing !== -1) {
		lines[existing] = newLine;
		return lines.join(eol);
	}
	const status = lines.findIndex(l => /^-\s*\*\*Status\*\*:/i.test(l));
	if (status !== -1) {
		lines.splice(status, 0, newLine);
	} else {
		lines.push(newLine);
	}
	return lines.join(eol);
}

/** The ticket's own status (first top-level `- **Status**:` line). */
export function readTicketStatus(text: string): string | undefined {
	const v = readTopLevelMetadata(text, 'Status');
	return v ? v : undefined;
}

/** The ticket's labels (top-level `- **Labels**:` line). */
export function readTicketLabels(text: string): string[] {
	return parseTicketLabels(readTopLevelMetadata(text, TICKET_LABELS_FIELD_KEY));
}

/**
 * Writes the ticket's labels into its ticket.md: replaces the top-level `- **Labels**:` line, or adds one after
 * `- **Priority**:` (else after `- **Status**:`, else at the end).
 */
export function setTicketLabelsLine(text: string, labels: readonly string[]): string {
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const lines = text.split(/\r?\n/);
	const newLine = `- **${TICKET_LABELS_FIELD_KEY}**: ${serializeTicketLabels(labels)}`;
	const existing = lines.findIndex(l => metadataLineRegex(TICKET_LABELS_FIELD_KEY, false).test(l));
	if (existing !== -1) {
		lines[existing] = newLine;
		return lines.join(eol);
	}
	let anchor = lines.findIndex(l => /^-\s*\*\*Priority\*\*:/i.test(l));
	if (anchor === -1) {
		anchor = lines.findIndex(l => /^-\s*\*\*Status\*\*:/i.test(l));
	}
	if (anchor !== -1) {
		lines.splice(anchor + 1, 0, newLine);
	} else {
		while (lines.length > 0 && lines[lines.length - 1].trim() === '') {
			lines.pop();
		}
		lines.push(newLine, '');
	}
	return lines.join(eol);
}
