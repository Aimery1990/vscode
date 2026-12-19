/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { FileRunHistoryIO } from '../../browser/ticketRunActivityService.js';
import { backupStamp, moveRunHistoryIntoTickets } from '../../common/runHistoryMove.js';
import { parseRunTicketList, parseTicketRunFile, TicketRunHistoryStore } from '../../common/ticketRunHistory.js';

/*
 * CI-199 (ANYAG-0865): the account's run history and workflow history move into the tickets: backup first, merge by
 * record id, check, then remove the old folders; twice is safe; records of tickets that are gone stay in the backup.
 */
suite('CI-199 run history and workflow history move into the tickets', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const base = URI.file('/home/t/.anyagent');
	const account = URI.joinPath(base, 'accounts', 'someone@example.com');
	const ws = URI.file('/ws');
	const ticketA = URI.joinPath(ws, 'WS-0001');
	const flow = URI.joinPath(ws, 'WS-0002');
	const now = new Date(2026, 11, 19, 14, 30);

	function setup() {
		const fs = store.add(new FileService(new NullLogService()));
		store.add(fs.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		const write = (uri: URI, text: string) => fs.writeFile(uri, VSBuffer.fromString(text));
		const read = async (uri: URI) => (await fs.readFile(uri)).value.toString();
		return { fs, write, read };
	}
	const rec = (id: string, ticket: URI, n: number, extra: object = {}) => ({ id, kind: 'ticket', ticketPath: ticket.toString(), workspace: ws.toString(), ticketId: ticket.path.split('/').pop(), runNumber: n, startedAt: `2026-12-1${n}T10:00:00.000Z`, endedAt: `2026-12-1${n}T10:01:00.000Z`, outcome: 'succeeded', ...extra });

	async function seed(t: ReturnType<typeof setup>) {
		await t.write(URI.joinPath(ticketA, '.agents', 'ticket.md'), '# A');
		await t.write(URI.joinPath(flow, '.agents', 'ticket.md'), '# Flow');
		await t.write(URI.joinPath(flow, '.agents', 'workflow_runs.json'), JSON.stringify([{ runId: 'w2', workflowUri: URI.joinPath(flow, 'flow.json').toString(), startedAt: 2 }]));
		const runs = [rec('run_a1', ticketA, 1), rec('run_a2', ticketA, 2, { outcome: 'failed' }), rec('run_gone', URI.joinPath(ws, 'WS-0009'), 1), rec('run_f1', flow, 1, { kind: 'workflow' })];
		await t.write(URI.joinPath(account, 'run_history', 'index.json'), JSON.stringify({ version: 1, runs, counters: { [ticketA.toString()]: 7 } }));
		await t.write(URI.joinPath(account, 'run_history', 'runs', 'run_a2.json'), JSON.stringify({ recordId: 'run_a2', statusBefore: 'Todo', steps: [{ label: 'Check', type: 'check', status: 'failed' }] }));
		const wfName = `${URI.joinPath(flow, 'flow.json').toString().replace(/[^a-zA-Z0-9_-]/g, '_')}_runs.json`;
		await t.write(URI.joinPath(account, 'workflow_history', wfName), JSON.stringify([{ runId: 'w1', workflowUri: URI.joinPath(flow, 'flow.json').toString(), startedAt: 1 }, { runId: 'w2', workflowUri: URI.joinPath(flow, 'flow.json').toString(), startedAt: 2 }]));
		await t.write(URI.joinPath(account, 'workflow_history', 'file____gone_runs.json'), JSON.stringify([{ runId: 'g1', workflowUri: 'file:///gone/flow.json' }]));
	}

	test('moves into each ticket with a backup; the Run history store reads them there; twice is safe', async () => {
		const t = setup();
		await seed(t);
		const agentsBefore = await t.read(URI.joinPath(ticketA, '.agents', 'ticket.md'));
		const r = await moveRunHistoryIntoTickets(t.fs, base, account, now);
		assert.deepStrictEqual([r.moved, r.already, r.droppedGone, r.tickets, r.workflowRunsAdded, r.workflowFilesDropped, r.problem], [3, 0, 1, 2, 1, 1, undefined]);
		assert.strictEqual(r.backup?.path, `/home/t/.anyagent/backups/${backupStamp(now)}_before_ci199`);
		assert.strictEqual(backupStamp(now), '20261219-1430');
		assert.ok(await t.fs.exists(URI.joinPath(r.backup!, 'run_history', 'runs', 'run_a2.json')), 'backup of the run history');
		assert.ok(await t.fs.exists(URI.joinPath(r.backup!, 'workflow_history', 'file____gone_runs.json')), 'backup of the workflow history');
		assert.ok(!(await t.fs.exists(URI.joinPath(account, 'run_history'))) && !(await t.fs.exists(URI.joinPath(account, 'workflow_history'))), 'the old folders are gone');
		const fileA = parseTicketRunFile(await t.read(URI.joinPath(ticketA, '.agents', 'run_history.json')));
		assert.deepStrictEqual([fileA.runs.map(x => x.id), fileA.lastRunNumber], [['run_a1', 'run_a2'], 7]);
		assert.deepStrictEqual(fileA.runs[1].details, { statusBefore: 'Todo', steps: [{ label: 'Check', type: 'check', status: 'failed' }] });
		assert.strictEqual(await t.read(URI.joinPath(ticketA, '.agents', 'ticket.md')), agentsBefore, 'the ticket\'s other files are untouched');
		assert.deepStrictEqual((JSON.parse(await t.read(URI.joinPath(flow, '.agents', 'workflow_runs.json'))) as { runId: string }[]).map(x => x.runId), ['w2', 'w1'], 'the run only the old copy had is added, newest first');
		assert.deepStrictEqual(Object.keys(parseRunTicketList(await t.read(URI.joinPath(account, 'tickets_with_runs.json'))).tickets).sort(), [ticketA.toString(), flow.toString()].sort());
		// the Records view (the store) reads them from the tickets
		const history = new TicketRunHistoryStore(new FileRunHistoryIO(t.fs, () => account), () => now.getTime());
		assert.deepStrictEqual((await history.list()).map(x => x.id).sort(), ['run_a1', 'run_a2', 'run_f1']);
		assert.strictEqual((await history.details('run_a2'))?.statusBefore, 'Todo');
		assert.strictEqual((await history.append({ id: 'run_a3', kind: 'ticket', ticketPath: ticketA.toString(), ticketId: 'WS-0001', startedAt: now.toISOString(), outcome: 'running' })).runNumber, 8, '#n goes on after the moved runs');
		// twice: nothing to do
		assert.strictEqual((await moveRunHistoryIntoTickets(t.fs, base, account, now)).nothing, true);
	});

	test('a half-done pass (records already in the ticket, old folder still there) adds no duplicate and reuses the backup', async () => {
		const t = setup();
		await seed(t);
		const first = await moveRunHistoryIntoTickets(t.fs, base, account, now);
		await seed(t); // the old folders are back (as if the removal had not happened)
		await t.write(URI.joinPath(flow, '.agents', 'workflow_runs.json'), JSON.stringify([{ runId: 'w2', startedAt: 2 }, { runId: 'w1', startedAt: 1 }]));
		const again = await moveRunHistoryIntoTickets(t.fs, base, account, new Date(2026, 11, 20, 9, 0));
		assert.deepStrictEqual([again.moved, again.already, again.workflowRunsAdded], [0, 3, 0]);
		assert.strictEqual(again.backup?.toString(), first.backup?.toString(), 'one backup');
		assert.strictEqual(parseTicketRunFile(await t.read(URI.joinPath(ticketA, '.agents', 'run_history.json'))).runs.length, 2);
		assert.ok(!(await t.fs.exists(URI.joinPath(account, 'run_history'))));
	});

	test('no run of an existing ticket is dropped: a run of a year ago and 300 runs of one ticket all arrive and stay after the next run', async () => {
		const t = setup();
		await t.write(URI.joinPath(ticketA, '.agents', 'ticket.md'), '# A');
		const yearAgo = { ...rec('run_year_ago', ticketA, 1), startedAt: '2025-12-01T10:00:00.000Z', endedAt: '2025-12-01T10:01:00.000Z' };
		const many = Array.from({ length: 300 }, (_, i) => ({ ...rec(`run_${i}`, ticketA, i + 2), startedAt: new Date(Date.UTC(2026, 10, 1) + i * 60000).toISOString() }));
		const runs = [yearAgo, ...many];
		await t.write(URI.joinPath(account, 'run_history', 'index.json'), JSON.stringify({ version: 1, runs, counters: {} }));
		const r = await moveRunHistoryIntoTickets(t.fs, base, account, now);
		assert.deepStrictEqual([r.moved, r.problem], [301, undefined]);
		const history = new TicketRunHistoryStore(new FileRunHistoryIO(t.fs, () => account), () => now.getTime());
		await history.append({ id: 'run_new', kind: 'ticket', ticketPath: ticketA.toString(), ticketId: 'WS-0001', startedAt: now.toISOString(), outcome: 'succeeded' });
		const ids = (await history.listTicket(ticketA.toString())).map(x => x.id);
		assert.strictEqual(ids.length, 302);
		assert.ok(ids.includes('run_year_ago'));
	});
});
