/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ITicketSearchEntry } from '../../workspacesExplorer/common/ticketSearch.js';
import { parseTicketTimestamp } from '../../workspacesExplorer/common/ticketRecency.js';
import { ITicketLastRunRecord } from '../../workspacesExplorer/common/ticketFailure.js';
import { ITicketRunRecord, TicketRunOutcome } from './ticketRunHistory.js';

/**
 * UI-67: the "Recent" tab of the Records view: tickets (not runs) of every managed workspace that were recently
 * created or updated, newest first by the later of `Created At` / `Last Updated At` (Profile Data of ticket.md).
 * Built from the ticket search index (the cached sub-tree summaries of the Workspaces tree), so it reads nothing.
 */

export const RECENT_TICKETS_MAX_AGE_DAYS = 30;
export const RECENT_TICKETS_PAGE = 200;

export interface IRecentTicket {
	readonly entry: ITicketSearchEntry;
	/** Which of the two times is the latest (a ticket updated at the very time it was created counts as created). */
	readonly kind: 'created' | 'updated';
	/** Epoch ms of the latest of the two. */
	readonly at: number;
	/** Who created / last updated it (`Created By` or `Last Updated By`); '' when not recorded. */
	readonly actor: string;
	readonly createdAt?: number;
	readonly updatedAt?: number;
}

export interface IRecentTicketsResult {
	readonly tickets: readonly IRecentTicket[];
	/** Tickets of the last 30 days beyond `limit` ("Show more"). */
	readonly more: number;
}

export interface IRecentTicketsOptions {
	readonly now: number;
	/** Removed tickets (or tickets below a removed one) are left out unless "Show Removed Tickets" is on. */
	readonly includeRemoved: boolean;
	readonly limit?: number;
	readonly maxAgeDays?: number;
}

/** The created / updated time, kind and actor of one ticket; undefined when it has neither time. */
export function recentTicketOf(entry: ITicketSearchEntry): IRecentTicket | undefined {
	const createdAt = parseTicketTimestamp(entry.recency?.createdAt);
	const updatedAt = parseTicketTimestamp(entry.recency?.updatedAt);
	if (createdAt === undefined && updatedAt === undefined) {
		return undefined;
	}
	const updated = updatedAt !== undefined && (createdAt === undefined || updatedAt > createdAt);
	return {
		entry,
		kind: updated ? 'updated' : 'created',
		at: updated ? updatedAt! : createdAt!,
		actor: (updated ? entry.recency?.updatedBy : entry.recency?.createdBy) ?? '',
		createdAt,
		updatedAt
	};
}

/**
 * The tickets created or updated in the last `maxAgeDays` days, newest first (ties: the higher ticket ID first, IDs
 * being handed out in order), at most `limit`. A time in the future (clock skew) still counts as recent.
 */
export function buildRecentTickets(entries: readonly ITicketSearchEntry[], opts: IRecentTicketsOptions): IRecentTicketsResult {
	const limit = Math.max(0, opts.limit ?? RECENT_TICKETS_PAGE);
	const since = opts.now - (opts.maxAgeDays ?? RECENT_TICKETS_MAX_AGE_DAYS) * 24 * 60 * 60 * 1000;
	const seen = new Set<string>();
	const all: IRecentTicket[] = [];
	for (const entry of entries) {
		if ((entry.removedInPath && !opts.includeRemoved) || seen.has(entry.key)) {
			continue;
		}
		seen.add(entry.key);
		const t = recentTicketOf(entry);
		if (t && t.at >= since) {
			all.push(t);
		}
	}
	all.sort((a, b) => b.at - a.at || b.entry.ticketId.localeCompare(a.entry.ticketId, undefined, { numeric: true }));
	return { tickets: all.slice(0, limit), more: Math.max(0, all.length - limit) };
}

export interface IRecentTicketsWorkspaceGroup {
	readonly workspaceKey: string;
	readonly name: string;
	/** The workspace root (URI string). */
	readonly workspace: string;
	readonly tickets: readonly IRecentTicket[];
}

/** Groups (newest first) by workspace, each group in the order of its newest ticket, like the run groups. */
export function groupRecentTickets(tickets: readonly IRecentTicket[]): IRecentTicketsWorkspaceGroup[] {
	const groups = new Map<string, { workspaceKey: string; name: string; workspace: string; tickets: IRecentTicket[] }>();
	for (const t of tickets) {
		let g = groups.get(t.entry.workspaceKey);
		if (!g) {
			g = { workspaceKey: t.entry.workspaceKey, name: t.entry.workspaceName, workspace: t.entry.workspaceResource.toString(), tickets: [] };
			groups.set(t.entry.workspaceKey, g);
		}
		g.tickets.push(t);
	}
	return [...groups.values()];
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "14:02" today, "Yesterday 14:02", "Nov 28 14:02" this year, else "2025-11-28". */
export function formatRecentTime(at: number, now: number): string {
	const d = new Date(at);
	const today = new Date(now);
	const clock = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
	const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
	if (sameDay(d, today)) {
		return clock;
	}
	const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
	if (sameDay(d, yesterday)) {
		return `Yesterday ${clock}`;
	}
	if (d.getFullYear() === today.getFullYear()) {
		return `${MONTHS[d.getMonth()]} ${d.getDate()} ${clock}`;
	}
	return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** "Created 14:02" / "Updated Yesterday 09:15". */
export function describeRecentTime(t: IRecentTicket, now: number): string {
	return `${t.kind === 'created' ? 'Created' : 'Updated'} ${formatRecentTime(t.at, now)}`;
}

function fullTime(ms: number | undefined, raw: string | undefined): string {
	if (ms === undefined) {
		return raw || 'unknown';
	}
	const d = new Date(ms);
	return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Tooltip of the time: both full timestamps with their actors. */
export function describeRecentTimeTooltip(t: IRecentTicket): string {
	const r = t.entry.recency;
	const created = `Created ${fullTime(t.createdAt, r?.createdAt)}${r?.createdBy ? ` by ${r.createdBy}` : ''}`;
	const updated = `Last updated ${fullTime(t.updatedAt, r?.updatedAt)}${r?.updatedBy ? ` by ${r.updatedBy}` : ''}`;
	return `${created}\n${updated}`;
}

function lastRunOutcome(status: ITicketLastRunRecord['status']): TicketRunOutcome {
	switch (status) {
		case 'Completed': return 'succeeded';
		case 'Failed': return 'failed';
		default: return 'stopped';
	}
}

/**
 * The run record shown for a recent ticket: its latest record in the run history when there is one (the same facts
 * as the run rows: #n, outcome, Check result, who, when, duration), else one made from its `last_run.json` (outcome,
 * who, when). Undefined when the ticket never ran.
 */
export function recentTicketRunRecord(entry: ITicketSearchEntry, latestHistoryRecord: ITicketRunRecord | undefined): ITicketRunRecord | undefined {
	const lr = entry.lastRun;
	if (latestHistoryRecord && (!lr || (Date.parse(latestHistoryRecord.endedAt || latestHistoryRecord.startedAt) || 0) >= (Date.parse(lr.at) || 0) - 5000)) {
		return latestHistoryRecord;
	}
	if (!lr) {
		return latestHistoryRecord;
	}
	return {
		id: `last-run:${entry.resource.toString()}`,
		kind: 'ticket',
		ticketPath: entry.resource.toString(),
		workspace: entry.workspaceResource.toString(),
		ticketId: entry.ticketId,
		title: entry.title,
		type: entry.type,
		startedAt: lr.at,
		endedAt: lr.at,
		outcome: lastRunOutcome(lr.status),
		...(lr.failedStep ? { failedStep: lr.failedStep } : {}),
		...(lr.error ? { error: lr.error } : {}),
		...(lr.runBy ? { runBy: lr.runBy } : {}),
		...(lr.runByName ? { runByName: lr.runByName } : {})
	};
}

/** A record made from `last_run.json` (no history record): it knows when the run ended, not how long it took. */
export function isLastRunFileRecord(r: Pick<ITicketRunRecord, 'id'>): boolean {
	return r.id.startsWith('last-run:');
}
