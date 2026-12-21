/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IReadRunLogDeps, READ_RUN_LOG_DESCRIPTION, ReadRunLogTool } from '../../browser/tools/readRunLogTool.js';
import { ITicketRunDetails, ITicketRunRecord } from '../../common/ticketRunHistory.js';
import { IWorkflowExecutionRun } from '../../common/workflowExecutionModel.js';
import { agentStatsOfLines, agentStatsOfRecord, formatRunDuration, formatRunLogStats, repeatedCalls, RUN_LOG_STATS_MAX_CHARS } from '../../common/runLogStats.js';

const WS = URI.file('/ws');
const TK = URI.file('/ws/DEMO-0116');
const WF = URI.file('/ws/DEMO-0005');
const T0 = new Date(2026, 11, 20, 10, 0, 0).getTime();

const read = (path: string, offset: number) => ({ tool: 'anyagent_read_file', args: JSON.stringify({ path, offset, limit: 200, step_why: `why ${offset}` }) });

/** An AI Agent run record of 239 steps in 2 h (the real DEMOW-0116 run, made small). */
function record(lastExecuted: number) {
	const trace = [
		...Array.from({ length: 14 }, (_, i) => ({ step: i + 1, kind: 'tool', tool: 'anyagent_read_file', args: JSON.stringify({ path: '/p/src/componentPalette.ts', offset: 1, limit: 200, step_why: `try ${i}` }), text: 'x' })),
		...Array.from({ length: 6 }, (_, i) => ({ step: 20 + i, kind: 'tool', tool: 'anyagent_search_files', args: JSON.stringify({ query: 'palette' }), text: 'x' })),
		...Array.from({ length: 3 }, (_, i) => ({ step: 30 + i, kind: 'tool', tool: 'anyagent_get_ticket_data', args: JSON.stringify({ ticket_id: 'DEMOW-0116' }), text: 'x' })),
		{ step: 40, kind: 'tool', tool: 'anyagent_run_command', args: JSON.stringify({ command: 'git status' }), text: 'x' },
		// a helper's own step is not the agent's call
		{ step: 41, kind: 'tool', tool: 'anyagent_read_file', args: JSON.stringify({ path: '/p/src/componentPalette.ts', offset: 1, limit: 200 }), text: 'x', sub: { tool: 'anyagent_explore', model: 'flash', step: 1 } },
		{ step: 42, kind: 'text', text: 'done' }
	];
	return { output: 'partial', trace, usage: { input: 4_812_345, output: 52_100, total: 4_864_445 }, stopReason: 'timeout', notices: [], lastExecuted: new Date(lastExecuted).toISOString(), steps: 239, toolCalls: 231, durationMs: 7_200_000, model: 'gpu-llm' };
}

function setup(files: Record<string, string>, opts: { records?: ITicketRunRecord[]; details?: Record<string, ITicketRunDetails>; engineRuns?: IWorkflowExecutionRun[] } = {}) {
	const map = new Map(Object.entries(files));
	const deps: IReadRunLogDeps = {
		resolver: {
			findWorkspaceUri: async () => WS,
			resolveTicketPaths: async (_ws, ref) => ref === 'DEMO-0116' ? { folderUri: TK, ticketId: 'DEMO-0116', ticketType: 'task' } : ref === 'DEMO-0005' ? { folderUri: WF, ticketId: 'DEMO-0005', ticketType: 'workflow' } : undefined
		},
		fileService: {
			exists: async (u: URI) => map.has(u.toString()),
			readFile: async (u: URI) => {
				const t = map.get(u.toString());
				if (t === undefined) {
					throw new Error(`ENOENT ${u.path}`);
				}
				return { value: VSBuffer.fromString(t) } as never;
			},
			resolve: async (u: URI) => {
				const prefix = u.toString() + '/';
				const kids = [...map.keys()].filter(k => k.startsWith(prefix) && !k.slice(prefix.length).includes('/')).map(k => ({ name: k.slice(prefix.length), isDirectory: false, resource: URI.parse(k) }));
				return { children: kids } as never;
			}
		} as never,
		runs: { getRunsForWorkflow: () => opts.engineRuns ?? [], loadRunsForWorkflow: async () => [], getActiveSubWorkflowRun: () => undefined, getLatestSubWorkflowRun: () => undefined },
		history: { getHistory: async () => opts.records ?? [], getTicketHistory: async () => opts.records ?? [], getRunDetails: async id => opts.details?.[id], isLive: () => false },
		now: () => T0 + 10 * 3_600_000
	};
	return new ReadRunLogTool(deps);
}

function ticketMd(value: string): string {
	return `# DEMO-0116\n\n## Overview\n\n- **Ticket ID**: DEMO-0116\n- **Ticket Type**: task\n\n### Self Defined Data (If any)\n- **Self Defined Data Value**:\n  - **AI Agent**: ${value}\n\n`;
}

const runRec = { id: 'rec_1', kind: 'card', ticketPath: TK.toString(), ticketId: 'DEMO-0116', startedAt: new Date(T0).toISOString(), endedAt: new Date(T0 + 7_200_000).toISOString(), outcome: 'failed', runNumber: 3, runBy: 'User' } as ITicketRunRecord;
const details: ITicketRunDetails = { recordId: 'rec_1', steps: [{ label: 'AI Agent', type: 'ai_agent', status: 'failed', durationMs: 7_200_000, agent: { steps: 239, tools: ['anyagent_read_file ×120', 'anyagent_search_files ×111'], stopReason: 'timeout', changes: 0 } }] };

suite('CI-215 run log stats', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('stats of a record: steps, calls, tokens, the helper\'s steps left out; repeated calls ignore the step fields', () => {
		const st = agentStatsOfRecord(record(T0));
		assert.deepStrictEqual([st.steps, st.toolCalls, st.durationMs, st.tokensIn, st.tokensOut, st.cost], [239, 231, 7_200_000, 4_812_345, 52_100, undefined]);
		assert.strictEqual(st.calls.length, 24);
		const reps = repeatedCalls(st.calls);
		assert.deepStrictEqual(reps.map(r => [r.tool, r.count]), [['anyagent_read_file', 14], ['anyagent_search_files', 6], ['anyagent_get_ticket_data', 3]]);
		assert.strictEqual(reps[0].args, 'path: /p/src/componentPalette.ts, offset: 1, limit: 200');
		// different arguments are different calls
		assert.deepStrictEqual(repeatedCalls([read('/a.ts', 1), read('/a.ts', 201), read('/a.ts', 1)]).map(r => r.count), [2]);
		assert.deepStrictEqual(repeatedCalls([read('/a.ts', 1), read('/a.ts', 201)]), []);
		// a long path keeps its end
		assert.strictEqual(repeatedCalls([read('/private/var/folders/89/T/c215-x/proj/src/palette.ts', 1), read('/private/var/folders/89/T/c215-x/proj/src/palette.ts', 1)])[0].args, 'path: .../src/palette.ts, offset: 1, limit: 200');
	});

	test('the header: short, the numbers, cost not recorded, top 3 repeated calls with their counts', () => {
		const text = formatRunLogStats({ durationMs: 7_200_000, agents: [agentStatsOfRecord(record(T0))] })!;
		assert.ok(text.length <= RUN_LOG_STATS_MAX_CHARS, `${text.length}`);
		assert.ok(text.startsWith('Stats: 239 steps, 231 tool calls, 2 h, tokens 4.8M in / 52K out, cost not recorded. Repeated calls: anyagent_read_file (path: /p/src/componentPalette.ts, offset: 1, limit: 200) x14; '), text);
		assert.match(text, /anyagent_search_files \(query: palette\) x6; anyagent_get_ticket_data \(ticket_id: DEMOW-0116\) x3\.$/);
		// a cost when recorded; no repeats
		const one = formatRunLogStats({ agents: [{ steps: 3, toolCalls: 2, tokensIn: 900, tokensOut: 40, cost: 0.0123, durationMs: 65_000, calls: [{ tool: 'a', args: '{}' }, { tool: 'b', args: '{}' }] }] });
		assert.strictEqual(one, 'Stats: 3 steps, 2 tool calls, 1 min 5 s, tokens 900 in / 40 out, cost 0.01. No call was repeated with the same arguments.');
		// only a duration (no AI Agent in the run)
		assert.strictEqual(formatRunLogStats({ durationMs: 4000, agents: [] }), 'Stats: 4 s.');
		assert.strictEqual(formatRunLogStats({ agents: [] }), undefined);
		// very long arguments are cut, the count stays
		const long = 'x'.repeat(500);
		const t2 = formatRunLogStats({ durationMs: 1000, agents: [{ steps: 9, calls: [1, 2, 3].flatMap(k => Array.from({ length: k + 1 }, () => ({ tool: `tool_${k}`, args: JSON.stringify({ q: long + k }) }))) }] })!;
		assert.ok(t2.length <= RUN_LOG_STATS_MAX_CHARS, `${t2.length}`);
		assert.match(t2, /tool_3 \(q: x+\.\.\.\) x4; tool_2 \(q: x+\.\.\.\) x3; tool_1 \(q: x+\.\.\.\) x2\.$/);
		assert.strictEqual(formatRunDuration(7_260_000), '2 h 1 min');
	});

	test('stats from the log lines of a node (no record): the summary line and the "Used tool" lines', () => {
		const lines = [{ level: 'info' as const, message: '>>> AI Agent "Fix": 12 steps, 10 tool calls (anyagent_read_file x8, anyagent_edit_file x2), stopped at the time limit, 81234 tokens\nStep 1 · Used tool: anyagent_read_file\nStep 2 · Used tool: anyagent_read_file\nStep 3 · Used tool: anyagent_edit_file' }];
		const st = agentStatsOfLines(lines)!;
		assert.deepStrictEqual([st.steps, st.toolCalls, st.tokensIn, st.calls.length], [12, 10, 81234, 3]);
		const text = formatRunLogStats({ durationMs: 60_000, agents: [st] })!;
		assert.strictEqual(text, 'Stats: 12 steps, 10 tool calls, 1 min, tokens 81K in / ? out, cost not recorded. Repeated calls: anyagent_read_file (arguments not in the log) x2.');
		assert.strictEqual(agentStatsOfLines([{ level: 'info', message: 'hello' }]), undefined);
	});

	test('anyagent_read_run_log read: "stats" is the first field; from the card record of the ticket that ended in the run', async () => {
		const tool = setup({ [URI.joinPath(TK, '.agents', 'ticket.md').toString()]: ticketMd(JSON.stringify({ agentGoal: 'Fix it', ...record(T0 + 7_200_000) })) }, { records: [runRec], details: { rec_1: details } });
		const res = await tool.run({ ticket_id: 'DEMO-0116', run: 3 });
		const value = (res.content[0] as { value: string }).value;
		const body = JSON.parse(value);
		assert.deepStrictEqual(Object.keys(body).slice(0, 3), ['success', 'stats', 'ticket']);
		assert.match(body.stats, /^Stats: 239 steps, 231 tool calls, 2 h, tokens 4\.8M in \/ 52K out, cost not recorded\. Repeated calls: anyagent_read_file \(path: \/p\/src\/componentPalette\.ts, offset: 1, limit: 200\) x14;/);
		assert.ok(READ_RUN_LOG_DESCRIPTION.length < 600 && READ_RUN_LOG_DESCRIPTION.includes('"stats"'));
	});

	test('a record from another run is not used: the run history details give steps and calls', async () => {
		const tool = setup({ [URI.joinPath(TK, '.agents', 'ticket.md').toString()]: ticketMd(JSON.stringify(record(T0 + 9 * 3_600_000))) }, { records: [runRec], details: { rec_1: details } });
		const body = JSON.parse(((await tool.run({ ticket_id: 'DEMO-0116', run: 3 })).content[0] as { value: string }).value);
		assert.strictEqual(body.stats, 'Stats: 239 steps, 231 tool calls, 2 h, cost not recorded.');
	});

	test('a large card value kept in .agents/fields is read; a workflow node\'s full record is used for an engine run', async () => {
		const text = JSON.stringify(record(T0 + 7_200_000));
		const ref = `@file(.agents/fields/ai_agent.txt) sha256:${'a'.repeat(64)} chars:${text.length}`;
		const t1 = setup({ [URI.joinPath(TK, '.agents', 'ticket.md').toString()]: ticketMd(ref), [URI.joinPath(TK, '.agents', 'fields', 'ai_agent.txt').toString()]: text }, { records: [runRec] });
		const b1 = JSON.parse(((await t1.run({ ticket_id: 'DEMO-0116', run: 3 })).content[0] as { value: string }).value);
		assert.match(b1.stats, /^Stats: 239 steps, 231 tool calls, 2 h, tokens 4\.8M in/);
		const run: IWorkflowExecutionRun = { runId: 'r1', runNumber: 1, workflowUri: WF.toString(), workflowName: 'DEMO-0005', status: 'completed', mode: 'standard', visitedNodeIds: [], startedAt: T0, updatedAt: T0, completedAt: T0 + 7_200_000, contextVariables: {}, nodeStates: {}, logs: [{ id: 'l', timestamp: T0, level: 'info', message: 'start' }] };
		const t2 = setup({ [URI.joinPath(WF, '.agents', 'ai_agent_runs', 'n1-agent.json').toString()]: JSON.stringify({ runId: 'x', ...record(T0 + 7_100_000) }) }, { engineRuns: [run] });
		const b2 = JSON.parse(((await t2.run({ ticket_id: 'DEMO-0005', run: 1 })).content[0] as { value: string }).value);
		assert.match(b2.stats, /^Stats: 239 steps, 231 tool calls, 2 h, .* x14;/);
	});
});
