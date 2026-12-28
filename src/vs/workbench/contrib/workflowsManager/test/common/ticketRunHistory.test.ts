/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	capRunHistory, describeRunRecordChecks, describeRunRecordOutcome, formatRelativeRunTime, formatRunDuration, groupRunHistory, IRunHistoryIO, ITicketRunRecord,
	parseRunHistoryIndex, parseRunTicketList, parseTicketRunFile, RUN_DETAIL_TEXT_LIMIT, RUN_HISTORY_MAX_DETAILED, RUN_HISTORY_MAX_RUNS, RUN_HISTORY_STALE_RUNNING_MS, runStepDetailsFromResults, TicketRunHistoryStore, truncateRunText
} from '../../common/ticketRunHistory.js';

/** Memory IO (CI-199: one file per ticket + the list); reads and writes yield to the event loop (so concurrent callers really interleave without the queue). */
class MemoryIO implements IRunHistoryIO {
	readonly tickets = new Map<string, string>();
	list: string | undefined;
	/** Ticket folders that no longer exist. */
	readonly gone = new Set<string>();
	writes = 0;
	private readonly tick = () => new Promise<void>(r => setTimeout(r, 0));
	async readTicket(t: string) { await this.tick(); return this.tickets.get(t); }
	async writeTicket(t: string, text: string) { await this.tick(); if (this.gone.has(t)) { return false; } this.tickets.set(t, text); this.writes++; return true; }
	async readList() { await this.tick(); return this.list; }
	async writeList(text: string) { await this.tick(); this.list = text; }
	file(ticket: string) { return parseTicketRunFile(this.tickets.get(`file:///ws/${ticket}`), `file:///ws/${ticket}`); }
}

const T0 = Date.parse('2026-11-29T01:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

function rec(id: string, ticket: string, startedAt: number, extra: Partial<ITicketRunRecord> = {}): ITicketRunRecord {
	return { id, kind: 'ticket', ticketPath: `file:///ws/${ticket}`, workspace: 'file:///ws', ticketId: ticket, startedAt: iso(startedAt), outcome: 'succeeded', endedAt: iso(startedAt + 1000), ...extra };
}

suite('UI-51 run history store', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('append numbers the runs of each ticket #1, #2, #3 and keeps every run, whatever its outcome', async () => {
		const io = new MemoryIO();
		const store = new TicketRunHistoryStore(io, () => T0 + 10000);
		const a1 = await store.append(rec('a1', 'A', T0, { outcome: 'running', endedAt: undefined }));
		const a2 = await store.append(rec('a2', 'A', T0 + 1, { outcome: 'failed', failedStep: 'Check' }));
		const b1 = await store.append(rec('b1', 'B', T0 + 2));
		const a3 = await store.append(rec('a3', 'A', T0 + 3));
		assert.deepStrictEqual([a1.runNumber, a2.runNumber, a3.runNumber, b1.runNumber], [1, 2, 3, 1]);
		const runs = await store.list();
		assert.deepStrictEqual(runs.map(r => r.id), ['a1', 'a2', 'a3', 'b1'], 'per ticket, oldest first');
		// CI-199: each ticket's own file, and the list of tickets with runs
		assert.deepStrictEqual([io.file('A').lastRunNumber, io.file('B').lastRunNumber], [3, 1]);
		assert.deepStrictEqual(io.file('A').runs.map(r => r.id), ['a1', 'a2', 'a3']);
		assert.deepStrictEqual(Object.keys(parseRunTicketList(io.list).tickets), ['file:///ws/A', 'file:///ws/B']);
		assert.deepStrictEqual((await store.listTicket('file:///ws/B')).map(r => r.id), ['b1']);
	});

	test('update changes a run and replaces its details; an unknown id is a no-op', async () => {
		const io = new MemoryIO();
		const store = new TicketRunHistoryStore(io, () => T0 + 10000);
		await store.append(rec('a1', 'A', T0, { outcome: 'running', endedAt: undefined }), { recordId: 'a1', statusBefore: 'Blocked' });
		const updated = await store.update('a1', { outcome: 'failed', failedStep: 'Run tests', endedAt: iso(T0 + 5000), checksPassed: 0, checksTotal: 1, checkFailed: 'Result Is Pass' }, { recordId: 'a1', statusBefore: 'Blocked', statusAfter: 'Blocked', steps: [{ label: 'Run tests', type: 'python', status: 'failed', error: 'boom' }] });
		assert.strictEqual(updated?.outcome, 'failed');
		assert.strictEqual(updated?.runNumber, 1);
		assert.strictEqual((await store.details('a1'))?.steps?.[0].error, 'boom');
		assert.strictEqual(await store.update('nope', { outcome: 'failed' }), undefined);
		assert.strictEqual((await store.list()).length, 1);
	});

	test('cap per ticket: the last 500 runs however old (no time limit); details for the last 20 only', async () => {
		assert.strictEqual(RUN_HISTORY_MAX_RUNS, 500, 'what the whole account kept before CI-199');
		const now = T0 + 400 * 24 * 3600 * 1000;
		const runs = [rec('old', 'A', T0), ...Array.from({ length: RUN_HISTORY_MAX_RUNS + 4 }, (_, i) => rec(`r${i}`, 'A', now - (RUN_HISTORY_MAX_RUNS + 4 - i) * 1000))];
		const { kept, dropped } = capRunHistory(runs, now);
		assert.strictEqual(kept.length, RUN_HISTORY_MAX_RUNS);
		assert.deepStrictEqual(dropped.map(r => r.id).sort(), ['old', 'r0', 'r1', 'r2', 'r3'].sort(), 'only the oldest beyond 500');

		const io = new MemoryIO();
		const store = new TicketRunHistoryStore(io, () => now);
		await store.append(rec('old', 'A', T0), { recordId: 'old', statusBefore: 'Todo' });
		assert.deepStrictEqual((await store.list()).map(r => r.id), ['old'], 'a run of a year ago is kept (no time limit)');
		await store.append(rec('fresh', 'A', now - 1000));
		assert.deepStrictEqual((await store.list()).map(r => r.runNumber), [1, 2]);
		assert.ok(Object.keys(parseRunTicketList(io.list).tickets).includes('file:///ws/A'), 'a ticket that last ran long ago stays in the list');
		for (let i = 0; i < RUN_HISTORY_MAX_DETAILED + 3; i++) {
			await store.append(rec(`d${i}`, 'B', now - 100 + i), { recordId: `d${i}`, statusBefore: 'Todo' });
		}
		const b = io.file('B').runs;
		assert.strictEqual(b.filter(r => r.details).length, RUN_HISTORY_MAX_DETAILED, 'details of the newest 20 only');
		assert.ok(!b[0].details && !!b[b.length - 1].details);
		assert.strictEqual((await store.details('d0')), undefined, 'an old run keeps its record, not its details');
		assert.strictEqual((await store.details(`d${RUN_HISTORY_MAX_DETAILED + 2}`))?.statusBefore, 'Todo');
	});

	test('CI-199: a ticket that is gone gets nothing written and leaves the list', async () => {
		const io = new MemoryIO();
		const store = new TicketRunHistoryStore(io, () => T0 + 10000);
		await store.append(rec('a1', 'A', T0));
		io.gone.add('file:///ws/A');
		await store.append(rec('a2', 'A', T0 + 1));
		assert.deepStrictEqual(parseRunTicketList(io.list).tickets, {});
		assert.deepStrictEqual(await store.list(), []);
	});

	test('concurrency: 40 runs started and ended at the same time are all kept with unique numbers', async () => {
		const io = new MemoryIO();
		const store = new TicketRunHistoryStore(io, () => T0 + 10000);
		await Promise.all(Array.from({ length: 40 }, (_, i) => store.append(rec(`x${i}`, i % 2 ? 'A' : 'B', T0 + i, { outcome: 'running', endedAt: undefined }))));
		await Promise.all(Array.from({ length: 40 }, (_, i) => store.update(`x${i}`, { outcome: i % 3 ? 'succeeded' : 'failed', endedAt: iso(T0 + 5000) })));
		const runs = await store.list();
		assert.strictEqual(runs.length, 40);
		assert.ok(runs.every(r => r.outcome !== 'running'), 'no update was lost');
		for (const t of ['A', 'B']) {
			const nums = runs.filter(r => r.ticketId === t).map(r => r.runNumber).sort((a, b) => a! - b!);
			assert.deepStrictEqual(nums, Array.from({ length: 20 }, (_, i) => i + 1));
		}
	});

	test('a change re-reads the ticket\'s file, so a run recorded by another process (CLI) is kept', async () => {
		const io = new MemoryIO();
		const app = new TicketRunHistoryStore(io, () => T0 + 10000);
		const cli = new TicketRunHistoryStore(io, () => T0 + 10000);
		await app.append(rec('app1', 'A', T0));
		await cli.append(rec('cli1', 'A', T0 + 1, { source: 'cli' }));
		await app.append(rec('app2', 'A', T0 + 2));
		const runs = await app.list();
		assert.deepStrictEqual(runs.map(r => `${r.id}#${r.runNumber}`), ['app1#1', 'cli1#2', 'app2#3']);
	});

	test('clear deletes finished runs and their details, keeps runs in progress and the counters', async () => {
		const io = new MemoryIO();
		const store = new TicketRunHistoryStore(io, () => T0 + 10000);
		await store.append(rec('a1', 'A', T0), { recordId: 'a1' });
		await store.append(rec('a2', 'A', T0 + 1, { outcome: 'running', endedAt: undefined }), { recordId: 'a2' });
		assert.strictEqual(await store.clear(), 1);
		assert.deepStrictEqual((await store.list()).map(r => r.id), ['a2']);
		assert.deepStrictEqual(io.file('A').runs.map(r => r.id), ['a2']);
		assert.strictEqual((await store.append(rec('a3', 'A', T0 + 2))).runNumber, 3);
	});

	test('a broken index file reads as an empty history', () => {
		assert.deepStrictEqual(parseRunHistoryIndex('{not json').runs, []);
		assert.deepStrictEqual(parseRunHistoryIndex(JSON.stringify({ runs: [{ id: 'x' }, rec('ok', 'A', T0)] })).runs.map(r => r.id), ['ok']);
	});
});

suite('UI-51 run history grouping and words', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const now = T0 + 60 * 60 * 1000;

	test('two sections, grouped by workspace then ticket, newest first; the latest run is the row', () => {
		const records = [
			rec('a1', 'A', T0, { outcome: 'failed' }),
			rec('a2', 'A', T0 + 10),
			rec('b1', 'B', T0 + 5, { outcome: 'running', endedAt: undefined }),
			rec('c1', 'C', T0 + 20, { workspace: 'file:///other/WS2', ticketPath: 'file:///other/WS2/C' })
		];
		const s = groupRunHistory(records, { isLive: r => r.id === 'b1', now });
		assert.deepStrictEqual(s.running.map(g => g.name), ['ws']);
		assert.deepStrictEqual(s.running[0].tickets.map(t => t.latest.id), ['b1']);
		assert.deepStrictEqual(s.recent.map(g => g.name), ['WS2', 'ws']);
		const a = s.recent[1].tickets.find(t => t.ticketPath.endsWith('/A'))!;
		assert.strictEqual(a.latest.id, 'a2');
		assert.deepStrictEqual(a.runs.map(r => r.id), ['a2', 'a1']);
	});

	test('filters: Running keeps only runs in progress; Failed keeps tickets whose latest run failed', () => {
		const records = [rec('a1', 'A', T0, { outcome: 'failed' }), rec('a2', 'A', T0 + 10), rec('d1', 'D', T0 + 3, { outcome: 'failed' }), rec('b1', 'B', T0 + 5, { outcome: 'waiting', endedAt: undefined })];
		const running = groupRunHistory(records, { filter: 'running', isLive: () => true, now });
		assert.strictEqual(running.recent.length, 0);
		assert.deepStrictEqual(running.running[0].tickets.map(t => t.latest.id), ['b1']);
		const failed = groupRunHistory(records, { filter: 'failed', isLive: () => true, now });
		assert.strictEqual(failed.running.length, 0);
		assert.deepStrictEqual(failed.recent[0].tickets.map(t => t.latest.id), ['d1']);
	});

	test('Sub-Workflow runs sit under the run that called them; an old run nobody runs is Interrupted', () => {
		const records = [
			rec('w1', 'W', T0, { kind: 'workflow', type: 'workflow' }),
			rec('s1', 'S', T0 + 1, { kind: 'workflow', parentRunId: 'w1' }),
			rec('z1', 'Z', now - RUN_HISTORY_STALE_RUNNING_MS - 1000, { outcome: 'running', endedAt: undefined })
		];
		const s = groupRunHistory(records, { isLive: () => false, now });
		assert.deepStrictEqual(s.recent[0].tickets.map(t => t.latest.id).sort(), ['w1', 'z1']);
		assert.deepStrictEqual(s.childrenOf.get('w1')?.map(r => r.id), ['s1']);
		assert.strictEqual(s.running.length, 0);
		assert.strictEqual(describeRunRecordOutcome(records[2], true), 'Interrupted');
	});

	test('outcome, Check and time words', () => {
		assert.strictEqual(describeRunRecordOutcome({ outcome: 'failed', failedStep: 'Run tests' }), 'Run failed at "Run tests"');
		assert.strictEqual(describeRunRecordOutcome({ outcome: 'succeeded' }), 'Run succeeded');
		assert.strictEqual(describeRunRecordOutcome({ outcome: 'waiting' }), 'Waiting for a person');
		assert.strictEqual(describeRunRecordChecks({}), undefined, 'no Check result for a ticket without Checks');
		assert.strictEqual(describeRunRecordChecks({ checksPassed: 2, checksTotal: 2 }), 'Checks passed (2/2)');
		assert.strictEqual(describeRunRecordChecks({ checksPassed: 0, checksTotal: 1, checkFailed: 'Result Is Pass' }), 'Check failed: Result Is Pass');
		assert.strictEqual(formatRunDuration(850), '850 ms');
		assert.strictEqual(formatRunDuration(5234), '5.2 s');
		assert.strictEqual(formatRunDuration(65000), '1 min 5 s');
		assert.strictEqual(formatRelativeRunTime(iso(now - 5 * 60000), now), '5 min ago');
	});

	test('step details: outputs shortened to 4 KB, log tails, skipped / ignored, Check expected vs actual', () => {
		const big = 'x'.repeat(RUN_DETAIL_TEXT_LIMIT + 100);
		const steps = runStepDetailsFromResults([
			{ fieldLabel: 'Script', fieldType: 'python', status: 'success', durationMs: 5000, output: big, details: { commandLogs: `start\n${big}end` } },
			{ fieldLabel: 'Off', fieldType: 'text', status: 'success', details: { skipped: true } },
			{ fieldLabel: 'Shell', fieldType: 'shell', status: 'success', failureIgnored: true, error: 'exit 1' },
			{ fieldLabel: 'Result Is Pass', fieldType: 'check', status: 'failed', error: 'no', details: { passed: false, expected: 'Result equals Pass', actual: 'Fail' } },
			{ fieldLabel: 'Data', fieldType: 'json', status: 'success', output: { a: 1 } }
		]);
		assert.strictEqual(steps[0].output?.length, RUN_DETAIL_TEXT_LIMIT);
		assert.strictEqual(steps[0].outputTruncated, true);
		assert.ok(steps[0].log?.endsWith('end') && steps[0].logTruncated);
		assert.deepStrictEqual(steps.map(s => s.status), ['success', 'skipped', 'ignored', 'failed', 'success']);
		assert.deepStrictEqual(steps[3].check, { passed: false, expected: 'Result equals Pass', actual: 'Fail' });
		assert.strictEqual(steps[4].output, '{\n  "a": 1\n}');
		assert.deepStrictEqual(truncateRunText('abc', 2), { text: 'ab', truncated: true });
	});
});
