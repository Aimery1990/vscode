/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { canonicalTreeKey, flattenTicketSubtree, ITicketSearchEntry } from '../../../workspacesExplorer/common/ticketSearch.js';
import { parseTicketTimestamp, readTicketRecency } from '../../../workspacesExplorer/common/ticketRecency.js';
import { ITicketLastRunRecord } from '../../../workspacesExplorer/common/ticketFailure.js';
import { buildRecentTickets, describeRecentTime, describeRecentTimeTooltip, formatRecentTime, groupRecentTickets, isLastRunFileRecord, RECENT_TICKETS_PAGE, recentTicketOf, recentTicketRunRecord } from '../../common/recentTickets.js';
import { ITicketRunRecord } from '../../common/ticketRunHistory.js';

const WS_A = URI.file('/ws/Alpha');
const WS_B = URI.file('/ws/Beta');
const pad = (n: number) => String(n).padStart(2, '0');
/** `YYYY-MM-DD HH:mm` (local), as ticket.md stores it. */
const fmt = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const NOW = new Date(2026, 10, 30, 15, 0, 0).getTime();
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

function entry(id: string, o: { created?: number; createdBy?: string; updated?: number; updatedBy?: string; ws?: URI; removedInPath?: boolean; lastRun?: ITicketLastRunRecord } = {}): ITicketSearchEntry {
	const ws = o.ws ?? WS_A;
	const resource = URI.joinPath(ws, id);
	return {
		key: canonicalTreeKey(resource), resource, ticketId: id, title: `Title ${id}`, type: 'task', status: 'Todo', category: 'Todo',
		removed: !!o.removedInPath, removedInPath: !!o.removedInPath, workspaceKey: canonicalTreeKey(ws), workspaceName: ws.path.split('/').pop()!, workspaceResource: ws, ancestors: [],
		recency: {
			...(o.created !== undefined ? { createdAt: fmt(o.created) } : {}), ...(o.createdBy ? { createdBy: o.createdBy } : {}),
			...(o.updated !== undefined ? { updatedAt: fmt(o.updated) } : {}), ...(o.updatedBy ? { updatedBy: o.updatedBy } : {})
		},
		...(o.lastRun ? { lastRun: o.lastRun } : {})
	};
}

suite('UI-67 Records: Recent tickets', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads Created / Last Updated At / By from the Profile Data of ticket.md; None is left out', () => {
		const md = '# X-1\n\n## Overview\n\n- **Ticket ID**: X-1\n\n### Profile Data\n- **Created By**: User\n- **Owner Account**: a@b.c\n- **Created At**: 2026-11-27 13:29\n- **Ticket Code**: X\n- **Last Updated At**: 2026-11-28 09:05\n- **Last Updated By**: AI Agent\n\n- **Status**: Todo\n';
		assert.deepStrictEqual(readTicketRecency(md), { createdAt: '2026-11-27 13:29', createdBy: 'User', updatedAt: '2026-11-28 09:05', updatedBy: 'AI Agent' });
		assert.deepStrictEqual(readTicketRecency('- **Created At**: None\n- **Created By**: Workflow\n'), { createdBy: 'Workflow' });
	});

	test('parses local "YYYY-MM-DD HH:mm[:ss]", dates and ISO times', () => {
		assert.strictEqual(parseTicketTimestamp('2026-11-27 13:29'), new Date(2026, 10, 27, 13, 29).getTime());
		assert.strictEqual(parseTicketTimestamp('2026-11-27 13:29:41'), new Date(2026, 10, 27, 13, 29, 41).getTime());
		assert.strictEqual(parseTicketTimestamp('2026-11-27'), new Date(2026, 10, 27).getTime());
		assert.strictEqual(parseTicketTimestamp('2026-11-27T13:29:00.000Z'), Date.UTC(2026, 10, 27, 13, 29));
		assert.strictEqual(parseTicketTimestamp('soon'), undefined);
		assert.strictEqual(parseTicketTimestamp(undefined), undefined);
	});

	test('the later of created / updated decides the kind, time and actor', () => {
		const created = recentTicketOf(entry('A-1', { created: NOW - 60 * MIN, createdBy: 'User', updated: NOW - 60 * MIN, updatedBy: 'User' }))!;
		assert.deepStrictEqual([created.kind, created.at, created.actor], ['created', NOW - 60 * MIN, 'User']);
		const updated = recentTicketOf(entry('A-2', { created: NOW - 2 * DAY, createdBy: 'User', updated: NOW - 5 * MIN, updatedBy: 'AI Agent' }))!;
		assert.deepStrictEqual([updated.kind, updated.at, updated.actor], ['updated', NOW - 5 * MIN, 'AI Agent']);
		const onlyUpdated = recentTicketOf(entry('A-3', { updated: NOW - MIN, updatedBy: 'Workflow' }))!;
		assert.deepStrictEqual([onlyUpdated.kind, onlyUpdated.actor], ['updated', 'Workflow']);
		assert.strictEqual(recentTicketOf(entry('A-4')), undefined);
	});

	test('sorted newest first by the later of the two times (an old ticket updated now comes before a newer one)', () => {
		const r = buildRecentTickets([
			entry('A-1', { created: NOW - 3 * DAY, updated: NOW - 3 * DAY }),
			entry('A-2', { created: NOW - 20 * DAY, updated: NOW - 2 * MIN, updatedBy: 'AI Agent' }),
			entry('A-3', { created: NOW - 10 * MIN, createdBy: 'User', updated: NOW - 10 * MIN }),
			entry('A-4', { created: NOW - 10 * MIN, updated: NOW - 10 * MIN }),
			entry('A-5')
		], { now: NOW, includeRemoved: false });
		assert.deepStrictEqual(r.tickets.map(t => `${t.entry.ticketId}:${t.kind}`), ['A-2:updated', 'A-4:created', 'A-3:created', 'A-1:created']);
		assert.strictEqual(r.more, 0);
	});

	test('limit: the last 30 days, at most 200; "Show more" counts the rest of the 30 days', () => {
		const entries: ITicketSearchEntry[] = [];
		for (let i = 0; i < 250; i++) {
			entries.push(entry(`B-${1000 + i}`, { created: NOW - i * 60 * MIN, updated: NOW - i * 60 * MIN }));
		}
		entries.push(entry('B-OLD', { created: NOW - 31 * DAY, updated: NOW - 31 * DAY }));
		entries.push(entry('B-EDGE', { created: NOW - 40 * DAY, updated: NOW - 29 * DAY }));
		const first = buildRecentTickets(entries, { now: NOW, includeRemoved: false });
		assert.strictEqual(first.tickets.length, RECENT_TICKETS_PAGE);
		assert.strictEqual(first.tickets[0].entry.ticketId, 'B-1000');
		assert.strictEqual(first.more, 51); // 50 more of the hourly ones + B-EDGE (updated 29 days ago); B-OLD is out
		const all = buildRecentTickets(entries, { now: NOW, includeRemoved: false, limit: 400 });
		assert.strictEqual(all.tickets.length, 251);
		assert.ok(!all.tickets.some(t => t.entry.ticketId === 'B-OLD'));
		assert.strictEqual(all.tickets[250].entry.ticketId, 'B-EDGE');
		// fewer than 200 in 30 days: the 30 days decide
		const few = buildRecentTickets([entry('C-1', { created: NOW - DAY }), entry('C-2', { created: NOW - 45 * DAY })], { now: NOW, includeRemoved: false });
		assert.deepStrictEqual(few.tickets.map(t => t.entry.ticketId), ['C-1']);
	});

	test('removed tickets (or below a removed one) only with "Show Removed Tickets"; duplicates once', () => {
		const list = [entry('D-1', { created: NOW - MIN }), entry('D-2', { created: NOW - 2 * MIN, removedInPath: true }), entry('D-1', { created: NOW - MIN })];
		assert.deepStrictEqual(buildRecentTickets(list, { now: NOW, includeRemoved: false }).tickets.map(t => t.entry.ticketId), ['D-1']);
		assert.deepStrictEqual(buildRecentTickets(list, { now: NOW, includeRemoved: true }).tickets.map(t => t.entry.ticketId), ['D-1', 'D-2']);
	});

	test('grouped by workspace in the order of each workspace\'s newest ticket', () => {
		const r = buildRecentTickets([
			entry('A-1', { created: NOW - 5 * MIN }),
			entry('B-1', { created: NOW - 1 * MIN, ws: WS_B }),
			entry('A-2', { created: NOW - 3 * MIN }),
			entry('B-2', { created: NOW - 9 * MIN, ws: WS_B })
		], { now: NOW, includeRemoved: false });
		assert.deepStrictEqual(groupRecentTickets(r.tickets).map(g => `${g.name}:${g.tickets.map(t => t.entry.ticketId).join(',')}`), ['Beta:B-1,B-2', 'Alpha:A-2,A-1']);
	});

	test('time text: "Created 14:02" today, "Yesterday", month-day this year; tooltip with both full times', () => {
		const today = new Date(2026, 10, 30, 14, 2).getTime();
		assert.strictEqual(formatRecentTime(today, NOW), '14:02');
		assert.strictEqual(formatRecentTime(new Date(2026, 10, 29, 9, 5).getTime(), NOW), 'Yesterday 09:05');
		assert.strictEqual(formatRecentTime(new Date(2026, 10, 3, 9, 5).getTime(), NOW), 'Nov 3 09:05');
		assert.strictEqual(formatRecentTime(new Date(2025, 10, 3, 9, 5).getTime(), NOW), '2025-11-03');
		const t = recentTicketOf(entry('A-1', { created: new Date(2026, 10, 28, 10, 0).getTime(), createdBy: 'User', updated: today, updatedBy: 'AI Agent' }))!;
		assert.strictEqual(describeRecentTime(t, NOW), 'Updated 14:02');
		assert.strictEqual(describeRecentTimeTooltip(t), 'Created 2026-11-28 10:00 by User\nLast updated 2026-11-30 14:02 by AI Agent');
	});

	test('run part: the latest history record, else one made from last_run.json, else nothing (never ran)', () => {
		const never = entry('E-1', { created: NOW - MIN });
		assert.strictEqual(recentTicketRunRecord(never, undefined), undefined);

		const ranFile = entry('E-2', { created: NOW - DAY, lastRun: { status: 'Failed', at: new Date(NOW - 30 * MIN).toISOString(), failedStep: 'Check A', runBy: 'AI Agent' } });
		const fromFile = recentTicketRunRecord(ranFile, undefined)!;
		assert.ok(isLastRunFileRecord(fromFile));
		assert.deepStrictEqual([fromFile.outcome, fromFile.failedStep, fromFile.runBy, fromFile.ticketId], ['failed', 'Check A', 'AI Agent', 'E-2']);
		const stopped = recentTicketRunRecord(entry('E-3', { lastRun: { status: 'Stopped', at: new Date(NOW).toISOString() } }), undefined)!;
		assert.strictEqual(stopped.outcome, 'stopped');

		const history: ITicketRunRecord = { id: 'r1', kind: 'ticket', ticketPath: ranFile.resource.toString(), ticketId: 'E-2', runNumber: 4, startedAt: new Date(NOW - 31 * MIN).toISOString(), endedAt: new Date(NOW - 30 * MIN).toISOString(), outcome: 'failed', runBy: 'AI Agent' };
		assert.strictEqual(recentTicketRunRecord(ranFile, history), history);
		// a history record older than last_run.json (history cleared since, or the run happened elsewhere): the file wins
		const older: ITicketRunRecord = { ...history, startedAt: new Date(NOW - 3 * DAY).toISOString(), endedAt: new Date(NOW - 3 * DAY).toISOString() };
		assert.ok(isLastRunFileRecord(recentTicketRunRecord(ranFile, older)!));
		// only a history record (no last_run.json yet)
		assert.strictEqual(recentTicketRunRecord(never, history), history);
	});

	test('flattened search entries carry the recency and last run of the sub-tree summary', () => {
		const lastRun: ITicketLastRunRecord = { status: 'Completed', at: '2026-11-30T10:00:00.000Z' };
		const rows = flattenTicketSubtree({
			children: [{ removed: false, resource: URI.joinPath(WS_A, 'F-1'), ticketId: 'F-1', recency: { createdAt: '2026-11-30 10:00', createdBy: 'User' }, lastRun, children: [] }],
			folders: [{ resource: URI.joinPath(WS_A, 'inbox'), name: 'inbox', children: [{ removed: false, resource: URI.joinPath(WS_A, 'inbox', 'F-2'), ticketId: 'F-2', recency: { updatedAt: '2026-11-30 11:00' }, children: [] }] }],
			truncated: false
		}, { key: canonicalTreeKey(WS_A), name: 'Alpha', resource: WS_A });
		assert.deepStrictEqual(rows.map(r => [r.ticketId, r.recency, r.lastRun]), [['F-1', { createdAt: '2026-11-30 10:00', createdBy: 'User' }, lastRun], ['F-2', { updatedAt: '2026-11-30 11:00' }, undefined]]);
	});
});
