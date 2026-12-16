/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	shortenError, describeRunLogEntry, filterRunLogLines, findRunLogEntry, formatRunLogDateTime, formatRunLogLine, linesOfEngineRun, linesOfRunDetails, mergeRunLogEntries, pageRunLogLines,
	parseRunLogFile, parseRunLogLevel, runLogFileSectionOf, runLogNodeNames
} from '../../common/runLogRead.js';
import { IWorkflowExecutionRun, IWorkflowLogEntry } from '../../common/workflowExecutionModel.js';
import { ITicketRunRecord } from '../../common/ticketRunHistory.js';
import { formatRunFolderLog } from '../../common/workflowRunFolder.js';

const T0 = new Date(2026, 11, 16, 2, 40, 36).getTime();

function log(i: number, level: IWorkflowLogEntry['level'], message: string, nodeId?: string): IWorkflowLogEntry {
	return { id: `log_${i}`, timestamp: T0 + i * 1000, level, message, ...(nodeId ? { nodeId } : {}) };
}

function engineRun(over: Partial<IWorkflowExecutionRun> = {}): IWorkflowExecutionRun {
	return {
		runId: 'run_1', runNumber: 1, workflowUri: 'file:///ws/DEMO-0005', workflowName: 'DEMO-0005', status: 'completed', mode: 'standard',
		visitedNodeIds: [], startedAt: T0, updatedAt: T0, contextVariables: {}, nodeStates: {}, logs: [], ...over
	};
}

function record(over: Partial<ITicketRunRecord> & { id: string; startedAt: string }): ITicketRunRecord {
	return { kind: 'workflow', ticketPath: 'file:///ws/DEMO-0005', ticketId: 'DEMO-0005', outcome: 'succeeded', ...over };
}

suite('CI-178 read run log (pure part)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('engine runs are joined with their run history record by start time (who ran it); other records and orphan run folders are listed too, newest first', () => {
		const ok = engineRun({ runId: 'run_a', runNumber: 1, startedAt: T0, completedAt: T0 + 5000 });
		const bad = engineRun({
			runId: 'run_b', runNumber: 2, startedAt: T0 + 60_000, status: 'failed', error: 'Boom',
			nodeStates: { n2: { nodeId: 'n2', nodeLabel: 'Step two', status: 'failed', error: 'Boom', executedTickets: [] } }, runFolderUri: 'file:///ws/DEMO-0005/run-002_2026-12-16_0241'
		});
		const recs = [
			record({ id: 'rec_a', startedAt: new Date(T0 + 400).toISOString(), runBy: 'AI Agent', runByName: 'Agent Central', runNumber: 1 }),
			record({ id: 'rec_old', startedAt: new Date(T0 - 86_400_000).toISOString(), outcome: 'failed', failedStep: 'Start', error: 'old error', runNumber: 7 })
		];
		const entries = mergeRunLogEntries({ engineRuns: [ok, bad], records: recs, runFolders: ['file:///ws/DEMO-0005/run-002_2026-12-16_0241', 'file:///ws/DEMO-0005/run-001_2026-12-10_0900'] });
		assert.deepStrictEqual(entries.map(e => e.run), ['run_b', 'run_a', 'rec_old', 'run-001_2026-12-10_0900']);
		assert.strictEqual(entries[1].runBy, 'AI Agent (Agent Central)');
		assert.strictEqual(entries[1].status, 'succeeded');
		assert.strictEqual(entries[0].status, 'failed');
		assert.strictEqual(entries[0].failedStep, 'Step two');
		assert.strictEqual(entries[0].error, 'Boom');
		assert.strictEqual(entries[2].record?.id, 'rec_old');
		assert.strictEqual(entries[3].orphanFolder, 'file:///ws/DEMO-0005/run-001_2026-12-10_0900');
		const listed = describeRunLogEntry(entries[0]);
		assert.deepStrictEqual(Object.keys(listed), ['run', 'number', 'started', 'ended', 'result', 'failed_step', 'error', 'run_folder']);
		assert.strictEqual(entries[0].endedAt, T0, 'a failed run without completedAt ends at its last update');
		assert.strictEqual(listed.run_folder, 'run-002_2026-12-16_0241');
		assert.strictEqual(listed.started, '2026-12-16 02:41:36');
	});

	test('a run is found by "latest", number, "#3", run id, record id or run folder name', () => {
		const entries = mergeRunLogEntries({
			engineRuns: [engineRun({ runId: 'run_a', runNumber: 3, startedAt: T0, runFolderUri: 'file:///ws/W/run-003_2026-12-16_0240' }), engineRun({ runId: 'run_b', runNumber: 4, startedAt: T0 + 1e5 })],
			records: [record({ id: 'rec_x', startedAt: new Date(T0 - 1e6).toISOString(), runNumber: 2 })]
		});
		assert.strictEqual(findRunLogEntry(entries, undefined)?.run, 'run_b');
		assert.strictEqual(findRunLogEntry(entries, 'latest')?.run, 'run_b');
		assert.strictEqual(findRunLogEntry(entries, 3)?.run, 'run_a');
		assert.strictEqual(findRunLogEntry(entries, '#3')?.run, 'run_a');
		assert.strictEqual(findRunLogEntry(entries, 'run 2')?.run, 'rec_x');
		assert.strictEqual(findRunLogEntry(entries, 'rec_x')?.run, 'rec_x');
		assert.strictEqual(findRunLogEntry(entries, 'run-003_2026-12-16_0240')?.run, 'run_a');
		assert.strictEqual(findRunLogEntry(entries, 99), undefined);
		assert.strictEqual(findRunLogEntry([], 'latest'), undefined);
	});

	test('engine lines use the canvas title of the node (like the Execution Logs), else the run\'s node label, else the id', () => {
		const run = engineRun({
			logs: [log(0, 'info', 'Workflow execution initiated'), log(1, 'info', 'Executing node', 'n1'), log(2, 'error', 'Failed', 'n2'), log(3, 'warn', 'Hm', 'n3')],
			nodeStates: { n2: { nodeId: 'n2', nodeLabel: 'Old label', status: 'failed', executedTickets: [] } }
		});
		const lines = linesOfEngineRun(run, new Map([['n1', 'Fetch data']]));
		assert.deepStrictEqual(lines.map(l => l.node), [undefined, 'Fetch data', 'Old label', 'n3']);
		assert.deepStrictEqual(lines.map(l => l.level), ['info', 'info', 'error', 'warn']);
		assert.strictEqual(formatRunLogLine(3, lines[2]).text, '3. 02:40:38 ERROR [node: Old label] Failed');
	});

	test('filters: errors only, warnings and errors, one node by id or title, text contains; line numbers stay those of the whole log', () => {
		const lines = linesOfEngineRun(engineRun({ logs: [log(0, 'info', 'start'), log(1, 'warn', 'slow disk', 'n1'), log(2, 'error', 'Disk FULL', 'n1'), log(3, 'info', 'done', 'n2'), log(4, 'debug', 'x', 'n2')] }), new Map([['n1', 'Save'], ['n2', 'Report']]));
		assert.deepStrictEqual(filterRunLogLines(lines, { level: 'error' }).map(m => m.n), [3]);
		assert.deepStrictEqual(filterRunLogLines(lines, { level: 'warning' }).map(m => m.n), [2, 3]);
		assert.deepStrictEqual(filterRunLogLines(lines, { node: 'report' }).map(m => m.n), [4, 5]);
		assert.deepStrictEqual(filterRunLogLines(lines, { node: 'n1' }).map(m => m.n), [2, 3]);
		assert.deepStrictEqual(filterRunLogLines(lines, { contains: 'disk' }).map(m => m.n), [2, 3]);
		assert.deepStrictEqual(filterRunLogLines(lines, { node: 'Save', level: 'error', contains: 'full' }).map(m => m.n), [3]);
		assert.deepStrictEqual(filterRunLogLines(lines, { node: 'nope' }), []);
		assert.deepStrictEqual(runLogNodeNames(lines), ['Save', 'Report']);
		assert.deepStrictEqual(parseRunLogLevel('errors'), { level: 'error' });
		assert.deepStrictEqual(parseRunLogLevel('WARN'), { level: 'warning' });
		assert.deepStrictEqual(parseRunLogLevel(undefined), {});
		assert.match(parseRunLogLevel('fatal').error!, /Unknown level 'fatal'/);
	});

	test('paging: offset + limit, the next offset, a character cap that stops a page early, long lines shortened and counted', () => {
		const lines = linesOfEngineRun(engineRun({ logs: Array.from({ length: 25 }, (_, i) => log(i, 'info', `line ${i + 1}`)) }));
		const all = filterRunLogLines(lines, {});
		const p1 = pageRunLogLines(all, 0, 10);
		assert.strictEqual(p1.lines.length, 10);
		assert.strictEqual(p1.nextOffset, 10);
		assert.match(p1.lines[0], /^1\. \d\d:\d\d:\d\d INFO line 1$/);
		const p3 = pageRunLogLines(all, 20, 10);
		assert.strictEqual(p3.lines.length, 5);
		assert.strictEqual(p3.nextOffset, undefined);
		assert.match(p3.lines[4], /^25\. /);
		const past = pageRunLogLines(all, 99, 10);
		assert.deepStrictEqual([past.lines.length, past.offset, past.nextOffset], [0, 25, undefined]);
		// character cap
		const capped = pageRunLogLines(all, 0, 100, 60);
		assert.ok(capped.stoppedAtCharCap);
		assert.ok(capped.lines.length >= 1 && capped.lines.length < 25);
		assert.strictEqual(capped.nextOffset, capped.lines.length);
		// a long line
		const long = linesOfEngineRun(engineRun({ logs: [log(0, 'error', 'A'.repeat(1000) + 'END')] }));
		const lp = pageRunLogLines(filterRunLogLines(long, {}), 0, 10, 24000, 600);
		assert.strictEqual(lp.shortenedLines, 1);
		assert.match(lp.lines[0], /\.\.\. \[line shortened: 403 more characters\]$/);
		assert.ok(!lp.lines[0].includes('END'));
	});

	test('run-log.txt: header, lines with node titles recognised from the canvas, multi-line messages, continued runs', () => {
		const run1 = {
			workflowName: 'W', status: 'failed', startedAt: T0, completedAt: T0 + 9000, error: 'Boom', logs: [
				{ timestamp: T0, level: 'info', message: 'Workflow execution initiated: \'W\'' },
				{ timestamp: T0 + 1000, level: 'info', message: 'Executing node: \'Fetch: data\'', nodeLabel: 'Fetch: data' },
				{ timestamp: T0 + 2000, level: 'error', message: 'Traceback:\n  line 1\nValueError: x', nodeLabel: 'Fetch: data' }
			]
		};
		const run2 = { ...run1, status: 'completed', startedAt: T0 + 600_000, error: undefined, logs: [{ timestamp: T0 + 600_000, level: 'warn', message: 'again' }] };
		const text = formatRunFolderLog(run1, 'run-001_2026-12-16_0240') + '\n----- Continued run -----\n' + formatRunFolderLog(run2, 'run-001_2026-12-16_0240');
		const sections = parseRunLogFile(text, ['Fetch', 'Fetch: data']);
		assert.strictEqual(sections.length, 2);
		assert.strictEqual(sections[0].status, 'failed');
		assert.strictEqual(sections[0].error, 'Boom');
		assert.deepStrictEqual(sections[0].lines.map(l => [l.timeText, l.level, l.node, l.message]), [
			['02:40:36', 'info', undefined, 'Workflow execution initiated: \'W\''],
			['02:40:37', 'info', 'Fetch: data', 'Executing node: \'Fetch: data\''],
			['02:40:38', 'error', 'Fetch: data', 'Traceback:\n  line 1\nValueError: x']
		]);
		assert.strictEqual(runLogFileSectionOf(sections, T0 + 600_000)?.lines[0].message, 'again');
		assert.strictEqual(runLogFileSectionOf(sections, T0)?.lines.length, 3);
		assert.strictEqual(runLogFileSectionOf(sections, T0 + 1000), undefined);
		assert.strictEqual(formatRunLogDateTime(T0), '2026-12-16 02:40:36');
	});

	test('a long error in the list keeps its start and end (the traceback\'s last line) and says it was shortened', () => {
		const err = '>>> Running Python Script\nTraceback (most recent call last):\n' + '  File x\n'.repeat(100) + 'ValueError: the real reason';
		const short = shortenError(err);
		assert.ok(short.startsWith('>>> Running Python Script'));
		assert.ok(short.endsWith('ValueError: the real reason'));
		assert.match(short, /\[error shortened: \d+ characters left out; read the run for the full error\]/);
		assert.ok(short.length < 500);
		assert.strictEqual(shortenError('short'), 'short');
	});

	test('a run without log lines (a plain ticket run): its steps from the run history become the lines', () => {
		const rec = record({ id: 'rec_t', kind: 'ticket', startedAt: new Date(T0).toISOString(), endedAt: new Date(T0 + 3000).toISOString(), outcome: 'failed', failedStep: 'Shell', error: 'exit 1', runBy: 'User' });
		const lines = linesOfRunDetails(rec, {
			recordId: 'rec_t', steps: [
				{ label: 'Prep', type: 'python', status: 'success', durationMs: 12, output: '42' },
				{ label: 'Shell', type: 'shell', status: 'failed', durationMs: 30, log: 'step a\nstep b\n', logTruncated: true, error: 'exit 1' },
				{ label: 'Done?', type: 'check', status: 'failed', check: { passed: false, expected: 'ok', actual: 'no' } }
			]
		});
		const text = lines.map((l, i) => formatRunLogLine(i + 1, l).text.replace(/^\d+\. (\d\d:\d\d:\d\d )?/, ''));
		assert.deepStrictEqual(text, [
			'INFO Run started by User',
			'INFO [card: Prep] Card \'Prep\' (python) succeeded in 12 ms',
			'INFO [card: Prep] Output: 42',
			'ERROR [card: Shell] Card \'Shell\' (shell) failed in 30 ms',
			'INFO [card: Shell] step a',
			'INFO [card: Shell] step b',
			'INFO [card: Shell] (only the end of this card\'s log was kept)',
			'ERROR [card: Shell] exit 1',
			'ERROR [card: Done?] Card \'Done?\' (check) failed',
			'ERROR [card: Done?] Check did not pass: expected ok, value no',
			'ERROR Run failed at \'Shell\': exit 1'
		]);
		assert.deepStrictEqual(filterRunLogLines(lines, { level: 'error', node: 'Shell' }).map(m => m.n), [4, 8]);
	});
});
