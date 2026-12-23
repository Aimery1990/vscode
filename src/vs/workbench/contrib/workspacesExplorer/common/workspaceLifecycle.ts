/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CanonicalStatusCategory } from './workspacesExplorer.js';
import { parseTicketLabels, serializeTicketLabels, TICKET_LABELS_FIELD_KEY } from './ticketLabels.js';

/**
 * Status categories and the `ticket.md` metadata line helpers (ticket status / labels, workspace labels UI-13).
 *
 * The workspace root `ticket.md` keeps `Ticket Labels` once: a top-level line in "Profile Data" (CI-242: it used to be
 * written a second time as a `  - **Key**: value` entry of "Self Defined Data Value", which nothing read). CI-95:
 * workspaces have no status list of their own any more; the UI-14 `Ticket Statuses` / `Status Mapping` /
 * `Removed Status` lines are dropped when the workspace settings are saved (CI-242); a ticket's statuses come from its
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

/** CI-95 / CI-242: workspace lines nothing reads any more (dropped when the workspace settings are saved). */
export const LEGACY_WORKSPACE_METADATA_KEYS: readonly string[] = ['Ticket Statuses', 'Status Mapping', 'Removed Status'];

/**
 * Sets a workspace metadata entry of a workspace `ticket.md`: its ONE top-level line in "Profile Data", replaced in
 * place (added after the labels line, before "Last Updated At", when missing). CI-242: a copy of the entry in
 * "Self Defined Data Value" (written there before) is removed, so an edit of that copy can never be a second,
 * ignored value; so are the legacy status list lines ({@link LEGACY_WORKSPACE_METADATA_KEYS}).
 */
export function upsertWorkspaceMetadata(text: string, key: string, value: string): string {
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const topRe = metadataLineRegex(key, false);
	const nestedRe = metadataLineRegex(key, true);
	const legacy = LEGACY_WORKSPACE_METADATA_KEYS.filter(k => k.toLowerCase() !== key.toLowerCase()).flatMap(k => [metadataLineRegex(k, false), metadataLineRegex(k, true)]);
	let hasTop = false;
	const lines: string[] = [];
	for (const line of text.split(/\r?\n/)) {
		if (topRe.test(line)) {
			if (!hasTop) {
				lines.push(`- **${key}**: ${value}`);
				hasTop = true;
			}
			continue;
		}
		if (nestedRe.test(line) || legacy.some(re => re.test(line))) {
			continue;
		}
		lines.push(line);
	}
	if (!hasTop) {
		insertProfileLine(lines, `- **${key}**: ${value}`);
	}
	// a "Self Defined Data Value" list left empty by the removed copy reads "None" again
	const valueIdx = lines.findIndex(l => /^-\s*\*\*Self Defined Data Value\*\*:\s*$/i.test(l));
	if (valueIdx !== -1 && !/^\s+-\s*\*\*/.test(lines[valueIdx + 1] ?? '')) {
		lines[valueIdx] = '- **Self Defined Data Value**: None';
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
