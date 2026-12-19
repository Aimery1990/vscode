/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { IReadRunLogDeps, READ_RUN_LOG_DESCRIPTION, ReadRunLogTool, ReadRunLogToolId } from '../../browser/tools/readRunLogTool.js';
import { IWorkflowExecutionRun, IWorkflowLogEntry } from '../../common/workflowExecutionModel.js';
import { ITicketRunDetails, ITicketRunRecord } from '../../common/ticketRunHistory.js';
import { formatRunFolderLog } from '../../common/workflowRunFolder.js';
import { AGENT_CENTRAL_TOOL_IDS } from '../../../centeredChat/common/agentCentralTools.js';
import { plainToolName } from '../../../centeredChat/common/agentCentralProgress.js';
import { allowedToolIds, permissionsOfTool } from '../../../aiAgent/common/aiAgentToolGroups.js';
import { isAgentCentralReadTool } from '../../../centeredChat/common/agentCentralRepeatReads.js';

const WS = URI.file('/ws');
const WF = URI.file('/ws/DEMO-0005');
const TK = URI.file('/ws/DEMO-0007');
const T0 = new Date(2026, 11, 16, 2, 40, 36).getTime();

function log(i: number, level: IWorkflowLogEntry['level'], message: string, nodeId?: string): IWorkflowLogEntry {
	return { id: `l${i}`, timestamp: T0 + i * 1000, level, message, ...(nodeId ? { nodeId } : {}) };
}

function setup(opts: { engineRuns?: IWorkflowExecutionRun[]; loaded?: IWorkflowExecutionRun[]; records?: ITicketRunRecord[]; details?: Record<string, ITicketRunDetails>; files?: Record<string, string>; live?: string[] } = {}) {
	const files = new Map<string, string>(Object.entries(opts.files ?? {}));
	files.set(URI.joinPath(WF, '.agents', 'workflow_flowchart.json').toString(), JSON.stringify({ nodes: [{ id: 'start', label: 'Start' }, { id: 'n1', label: 'Fetch' }, { id: 'n2', label: 'Save' }] }));
	let loadCalls = 0;
	const deps: IReadRunLogDeps = {
		resolver: {
			findWorkspaceUri: async () => WS,
			resolveTicketPaths: async (_ws, ref) => ref === 'DEMO-0005' ? { folderUri: WF, ticketId: 'DEMO-0005', ticketType: 'workflow' } : ref === 'DEMO-0007' ? { folderUri: TK, ticketId: 'DEMO-0007', ticketType: 'task' } : undefined
		},
		fileService: {
			exists: async (u: URI) => files.has(u.toString()),
			readFile: async (u: URI) => {
				const t = files.get(u.toString());
				if (t === undefined) {
					throw new Error(`ENOENT ${u.path}`);
				}
				return { value: VSBuffer.fromString(t) } as never;
			},
			resolve: async (u: URI) => {
				const prefix = u.toString() + '/';
				const names = new Set<string>();
				for (const k of files.keys()) {
					if (k.startsWith(prefix)) {
						const rest = k.slice(prefix.length).split('/');
						if (rest.length > 1) {
							names.add(rest[0]);
						}
					}
				}
				return { children: [...names].map(name => ({ name, isDirectory: true, resource: URI.joinPath(u, name) })) } as never;
			}
		} as never,
		runs: {
			getRunsForWorkflow: () => opts.engineRuns ?? [],
			loadRunsForWorkflow: async () => { loadCalls++; return opts.loaded ?? []; },
			getActiveSubWorkflowRun: () => undefined,
			getLatestSubWorkflowRun: () => undefined
		},
		history: {
			getHistory: async () => opts.records ?? [],
			getTicketHistory: async () => opts.records ?? [],
			getRunDetails: async id => opts.details?.[id],
			isLive: id => (opts.live ?? []).includes(id)
		},
		now: () => T0 + 3_600_000
	};
	return { tool: new ReadRunLogTool(deps), loadCalls: () => loadCalls };
}

function body(r: IToolResult): Record<string, any> {
	return JSON.parse((r.content[0] as { value: string }).value);
}

function wfRun(over: Partial<IWorkflowExecutionRun>): IWorkflowExecutionRun {
	return { runId: 'run_x', runNumber: 1, workflowUri: WF.toString(), workflowName: 'DEMO-0005', status: 'completed', mode: 'standard', visitedNodeIds: [], startedAt: T0, updatedAt: T0, contextVariables: {}, nodeStates: {}, logs: [], ...over };
}

const okRun = wfRun({ runId: 'run_ok', runNumber: 1, startedAt: T0, completedAt: T0 + 4000, logs: [log(0, 'info', 'Workflow execution initiated'), log(1, 'info', 'Executing node', 'n1'), log(2, 'info', 'Completed', 'n2')] });
const badRun = wfRun({
	runId: 'run_bad', runNumber: 2, startedAt: T0 + 60_000, status: 'failed', error: 'ValueError: bad', completedAt: T0 + 70_000,
	nodeStates: { n2: { nodeId: 'n2', nodeLabel: 'Save', status: 'failed', error: 'ValueError: bad', executedTickets: [] } },
	logs: [log(60, 'info', 'Workflow execution initiated'), log(61, 'info', 'Executing node', 'n1'), log(62, 'warn', 'Slow', 'n1'), log(63, 'error', 'ValueError: bad', 'n2'), log(64, 'error', 'Workflow failed')]
});

suite('CI-178 anyagent_read_run_log', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('registered for Agent Central (list, plain progress name) and for AI Agent cards with "Read tickets"; read-only; short description', () => {
		assert.ok(AGENT_CENTRAL_TOOL_IDS.includes(ReadRunLogToolId));
		assert.strictEqual(plainToolName(ReadRunLogToolId), 'Reading the run log');
		assert.deepStrictEqual(permissionsOfTool(ReadRunLogToolId).map(p => p.id), ['tickets.read']);
		assert.ok(allowedToolIds(['tickets.read']).has(ReadRunLogToolId));
		assert.ok(isAgentCentralReadTool(ReadRunLogToolId));
		assert.ok(READ_RUN_LOG_DESCRIPTION.length < 600, String(READ_RUN_LOG_DESCRIPTION.length));
		const data = setup().tool.getToolData();
		assert.deepStrictEqual(Object.keys((data.inputSchema as { properties: object }).properties), ['ticket_id', 'workspace_id', 'mode', 'run', 'level', 'node', 'contains', 'offset', 'limit']);
	});

	test('list: the runs of a workflow newest first with number, times, who ran it, result, failed step and error; saved runs are loaded', async () => {
		const rec = { id: 'rec_ok', kind: 'workflow', ticketPath: WF.toString(), ticketId: 'DEMO-0005', startedAt: new Date(T0 + 300).toISOString(), outcome: 'succeeded', runBy: 'AI Agent', runByName: 'Agent Central', runNumber: 1 } as ITicketRunRecord;
		const s = setup({ loaded: [badRun, okRun], records: [rec] });
		const r = body(await s.tool.run({ ticket_id: 'DEMO-0005', mode: 'list' }));
		assert.strictEqual(s.loadCalls(), 1);
		assert.strictEqual(r.success, true);
		assert.strictEqual(r.total_runs, 2);
		assert.deepStrictEqual(r.runs.map((x: any) => [x.run, x.number, x.result]), [['run_bad', 2, 'failed'], ['run_ok', 1, 'succeeded']]);
		assert.strictEqual(r.runs[0].failed_step, 'Save');
		assert.strictEqual(r.runs[0].error, 'ValueError: bad');
		assert.strictEqual(r.runs[1].run_by, 'AI Agent (Agent Central)');
		assert.ok(r.runs[0].started && r.runs[0].ended);
		// paging of the list
		const p = body(await s.tool.run({ ticket_id: 'DEMO-0005', limit: 1 }));
		assert.deepStrictEqual([p.runs.length, p.next_offset], [1, 1]);
		assert.match(p.message, /Next page: offset 1/);
	});

	test('read: the latest run by default, the failed run\'s errors only, one node, contains, numbers', async () => {
		const s = setup({ engineRuns: [badRun, okRun] });
		const latest = body(await s.tool.run({ ticket_id: 'DEMO-0005', run: 'latest' }));
		assert.strictEqual(latest.run, 'run_bad');
		assert.strictEqual(latest.total_lines, 5);
		assert.match(latest.source, /Execution Logs/);
		assert.match(latest.lines[3], /^4\. \d\d:\d\d:\d\d ERROR \[node: Save\] ValueError: bad$/);
		const errors = body(await s.tool.run({ ticket_id: 'DEMO-0005', run: '2', level: 'error' }));
		assert.deepStrictEqual(errors.lines.map((l: string) => l.replace(/ \d\d:\d\d:\d\d/, '')), ['4. ERROR [node: Save] ValueError: bad', '5. ERROR Workflow failed']);
		assert.strictEqual(errors.matching_lines, 2);
		const warn = body(await s.tool.run({ ticket_id: 'DEMO-0005', run: 'run_bad', level: 'warning' }));
		assert.strictEqual(warn.lines.length, 3);
		const node = body(await s.tool.run({ ticket_id: 'DEMO-0005', run: 2, node: 'fetch' }));
		assert.deepStrictEqual(node.lines.map((l: string) => l.split(' ')[0]), ['2.', '3.']);
		const text = body(await s.tool.run({ ticket_id: 'DEMO-0005', run: 1, contains: 'COMPLETED' }));
		assert.strictEqual(text.lines.length, 1);
		const none = body(await s.tool.run({ ticket_id: 'DEMO-0005', run: 1, node: 'Nope' }));
		assert.deepStrictEqual(none.lines, []);
		assert.match(none.message, /No line matches the filter.*The nodes in this log: Fetch, Save\./);
	});

	test('read pages: offset + limit, next_offset, the message says how to get the next page; long lines shortened and said', async () => {
		const many = wfRun({ runId: 'run_many', logs: [...Array.from({ length: 450 }, (_, i) => log(i, 'info', `line ${i + 1}`)), log(450, 'error', 'X'.repeat(2000) + 'TAIL')] });
		const s = setup({ engineRuns: [many] });
		const p1 = body(await s.tool.run({ ticket_id: 'DEMO-0005', mode: 'read' }));
		assert.strictEqual(p1.total_lines, 451);
		assert.strictEqual(p1.lines.length, 200);
		assert.strictEqual(p1.next_offset, 200);
		assert.match(p1.message, /Lines 1-200 of 451.*More lines: call again with offset 200/);
		const p3 = body(await s.tool.run({ ticket_id: 'DEMO-0005', mode: 'read', offset: 400 }));
		assert.strictEqual(p3.lines.length, 51);
		assert.strictEqual(p3.next_offset, undefined);
		assert.strictEqual(p3.shortened_lines, 1);
		assert.match(p3.lines[50], /\[line shortened: 1404 more characters\]$/);
		assert.match(p3.message, /1 long line was shortened to 600 characters/);
		// the character cap stops a big page early and says so
		const big = body(await s.tool.run({ ticket_id: 'DEMO-0005', mode: 'read', limit: 1000 }));
		assert.ok(big.lines.length === 451 || big.next_offset !== undefined);
		const wide = wfRun({ runId: 'run_wide', logs: Array.from({ length: 300 }, (_, i) => log(i, 'info', 'Y'.repeat(500))) });
		const w = body(await setup({ engineRuns: [wide] }).tool.run({ ticket_id: 'DEMO-0005', run: 'latest', limit: 300 }));
		assert.ok(w.lines.length < 300 && w.next_offset === w.lines.length, String(w.lines.length));
		assert.match(w.message, /stopped early to stay short/);
		assert.ok(JSON.stringify(w.lines).length < 26000);
	});

	test('a run still going: lines so far + still_running', async () => {
		const going = wfRun({ runId: 'run_live', status: 'running', logs: [log(0, 'info', 'Workflow execution initiated'), log(1, 'info', 'Executing node', 'n1')] });
		const r = body(await setup({ engineRuns: [going] }).tool.run({ ticket_id: 'DEMO-0005', run: 'latest' }));
		assert.strictEqual(r.still_running, true);
		assert.strictEqual(r.result, 'running');
		assert.strictEqual(r.lines.length, 2);
		assert.match(r.message, /still going/);
	});

	test('older runs: run-log.txt of a run folder (also when the saved run kept fewer lines); a folder no record names is listed', async () => {
		const folder = URI.joinPath(WF, 'run-001_2026-12-16_0240');
		const old = URI.joinPath(WF, 'run-000_2026-12-01_0900');
		const fileLogs = Array.from({ length: 12 }, (_, i) => ({ timestamp: T0 + i * 1000, level: i === 11 ? 'error' : 'info', message: `file line ${i + 1}`, nodeLabel: i > 0 ? 'Fetch' : undefined }));
		const runText = formatRunFolderLog({ workflowName: 'DEMO-0005', status: 'failed', startedAt: T0, completedAt: T0 + 12000, logs: fileLogs }, folder.path.split('/').pop()!);
		const oldText = formatRunFolderLog({ workflowName: 'DEMO-0005', status: 'completed', startedAt: new Date(2026, 11, 1, 9, 0, 5).getTime(), logs: [{ timestamp: new Date(2026, 11, 1, 9, 0, 5).getTime(), level: 'info', message: 'old one' }] }, 'run-000_2026-12-01_0900');
		const trimmed = wfRun({ runId: 'run_trim', status: 'failed', runFolderUri: folder.toString(), logs: [log(10, 'info', 'file line 11', 'n1'), log(11, 'error', 'file line 12', 'n1')] });
		const s = setup({
			engineRuns: [trimmed],
			files: { [URI.joinPath(folder, 'run-log.txt').toString()]: runText, [URI.joinPath(old, 'run-log.txt').toString()]: oldText }
		});
		const list = body(await s.tool.run({ ticket_id: 'DEMO-0005' }));
		assert.deepStrictEqual(list.runs.map((x: any) => x.run), ['run_trim', 'run-000_2026-12-01_0900']);
		const r = body(await s.tool.run({ ticket_id: 'DEMO-0005', run: 'latest' }));
		assert.strictEqual(r.total_lines, 12);
		assert.match(r.source, /run-log\.txt/);
		assert.match(r.message, /keeps only its last 2 lines/);
		assert.match(r.lines[11], /ERROR \[node: Fetch\] file line 12$/);
		const o = body(await s.tool.run({ ticket_id: 'DEMO-0005', run: 'run-000_2026-12-01_0900' }));
		assert.deepStrictEqual(o.lines.map((l: string) => l.replace(/^1\. 09:00:05 /, '')), ['INFO old one']);
	});

	test('a plain ticket: runs from the run history, lines from its steps', async () => {
		const rec = { id: 'rec_t', kind: 'ticket', ticketPath: TK.toString(), ticketId: 'DEMO-0007', startedAt: new Date(T0).toISOString(), endedAt: new Date(T0 + 2000).toISOString(), outcome: 'failed', failedStep: 'Shell', error: 'exit 2', runNumber: 4, runBy: 'User' } as ITicketRunRecord;
		const other = { ...rec, id: 'rec_other', ticketPath: WF.toString(), ticketId: 'DEMO-0005' } as ITicketRunRecord;
		const s = setup({ records: [rec, other], details: { rec_t: { recordId: 'rec_t', steps: [{ label: 'Shell', type: 'shell', status: 'failed', error: 'exit 2', log: 'boom' }] } } });
		const list = body(await s.tool.run({ ticket_id: 'DEMO-0007' }));
		assert.deepStrictEqual(list.runs, [{ run: 'rec_t', number: 4, started: '2026-12-16 02:40:36', ended: '2026-12-16 02:40:38', result: 'failed', run_by: 'User', failed_step: 'Shell', error: 'exit 2' }]);
		const r = body(await s.tool.run({ ticket_id: 'DEMO-0007', run: 4, level: 'error' }));
		assert.match(r.source, /run history/);
		assert.deepStrictEqual(r.lines.map((l: string) => l.replace(/^(\d+)\. (\d\d:\d\d:\d\d )?/, '$1 ')), ['2 ERROR [card: Shell] Card \'Shell\' (shell) failed', '4 ERROR [card: Shell] exit 2', '5 ERROR Run failed at \'Shell\': exit 2']);
	});

	test('errors are plain sentences: no runs yet, no such run, unknown ticket, bad mode / level; an exception keeps the raw error', async () => {
		const empty = await setup().tool.run({ ticket_id: 'DEMO-0005' });
		assert.strictEqual(empty.toolResultError, 'DEMO-0005 has no runs yet: the run history and its workflow have no run of it.');
		assert.strictEqual(body(empty).success, false);
		const s = setup({ engineRuns: [okRun] });
		assert.match(String((await s.tool.run({ ticket_id: 'DEMO-0005', run: 9 })).toolResultError), /^DEMO-0005 has no run '9'\. .*Newest runs: #1 run_ok\.$/);
		assert.match(String((await s.tool.run({ ticket_id: 'NOPE-1' })).toolResultError), /Ticket 'NOPE-1' was not found/);
		assert.match(String((await s.tool.run({})).toolResultError), /'ticket_id' is required/);
		assert.match(String((await s.tool.run({ ticket_id: 'DEMO-0005', mode: 'tail' })).toolResultError), /Unknown mode 'tail'/);
		assert.match(String((await s.tool.run({ ticket_id: 'DEMO-0005', level: 'fatal' })).toolResultError), /Unknown level 'fatal'/);
		const broken = new ReadRunLogTool({ resolver: { findWorkspaceUri: async () => { throw new Error('EACCES: permission denied'); }, resolveTicketPaths: async () => undefined }, fileService: {} as never, runs: {} as never, history: {} as never });
		const r = await broken.invoke({ parameters: { ticket_id: 'DEMO-0005' } } as never, undefined as never, undefined as never, undefined as never);
		assert.strictEqual(r.toolResultError, 'The run log could not be read. Original error: EACCES: permission denied');
	});
});
