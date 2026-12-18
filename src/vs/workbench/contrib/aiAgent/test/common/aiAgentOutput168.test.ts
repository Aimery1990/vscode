/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { failedAiAgentRunRecord, IAiAgentRunRecord, pickAiAgentRunRecord } from '../../common/aiAgentConfig.js';
import { aiAgentRunOfNode, aiAgentRunStatus, compactAiAgentRecordForNode, formatAiAgentLog, nodeLogError, OUTPUT_EMPTY_HINTS, toolsUsedOfTrace } from '../../common/aiAgentOutput.js';

/*
 * CI-168: the AI Agent card's Output area model: status words, tools used, the full step log (Copy log), the node run
 * record (stored, or rebuilt from the lastExecution* values of older runs).
 */
suite('CI-168 AI Agent output model', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const rec = (over: Partial<IAiAgentRunRecord> = {}): IAiAgentRunRecord => ({
		...failedAiAgentRunRecord(''), stopReason: 'done', error: undefined, output: 'The answer.', steps: 3, toolCalls: 3, durationMs: 4200,
		usage: { input: 10, output: 5, total: 15 }, model: 'fake', lastExecuted: '2026-12-15T10:00:00.000Z',
		trace: [
			{ step: 1, kind: 'tool', tool: 'anyagent_list_workspaces', args: '{}', text: 'ws list', durationMs: 3 },
			{ step: 2, kind: 'tool', tool: 'anyagent_get_ticket_data', args: '{"id":"A-1"}', text: 'ticket A-1' },
			{ step: 3, kind: 'tool', tool: 'anyagent_get_ticket_data', args: '{"id":"A-2"}', text: 'ticket A-2 END' }
		],
		changes: [{ kind: 'created', id: 'A-3', title: 'New', what: 'created', open: 'ticket', target: 'A-3', tool: 'anyagent_create_ticket' }],
		...over
	});

	test('status words', () => {
		assert.deepStrictEqual(aiAgentRunStatus(rec()), { state: 'succeeded', label: 'Succeeded' });
		assert.strictEqual(aiAgentRunStatus(rec({ stopReason: 'error', error: 'HTTP 500' })).label, 'Failed');
		assert.strictEqual(aiAgentRunStatus(rec({ stopReason: 'error', goalNotReached: true })).label, 'Goal not reached');
		assert.strictEqual(aiAgentRunStatus(rec({ stopReason: 'error', error: 'The AI Agent could not reach its goal: no tool.' })).label, 'Goal not reached');
		assert.strictEqual(aiAgentRunStatus(rec({ stopReason: 'max_steps' })).label, 'Stopped at limit');
		assert.strictEqual(aiAgentRunStatus(rec({ stopReason: 'timeout' })).label, 'Stopped at limit');
		assert.strictEqual(aiAgentRunStatus(rec({ stopReason: 'token_budget' })).label, 'Stopped at limit');
		assert.strictEqual(aiAgentRunStatus(rec({ stopReason: 'cancelled' })).label, 'Stopped');
	});

	test('goalNotReached survives the ticket value', () => {
		const back = pickAiAgentRunRecord(JSON.stringify(rec({ stopReason: 'error', goalNotReached: true })));
		assert.strictEqual(back?.goalNotReached, true);
		assert.strictEqual(pickAiAgentRunRecord(JSON.stringify(rec()))?.goalNotReached, undefined);
	});

	test('tools used: first-use order, repeated tools counted', () => {
		assert.deepStrictEqual(toolsUsedOfTrace(rec().trace), ['anyagent_list_workspaces', 'anyagent_get_ticket_data ×2']);
		assert.deepStrictEqual(toolsUsedOfTrace([]), []);
	});

	test('Copy log: every step with arguments and result, changes, error; nothing cut', () => {
		const long = 'x'.repeat(5000) + ' END-OF-RESULT';
		const r = rec({ trace: [...rec().trace, { step: 4, kind: 'tool', tool: 'anyagent_query', text: long }], stopReason: 'error', error: 'boom' });
		const log = formatAiAgentLog(r, 'My Agent');
		assert.ok(log.startsWith('AI Agent "My Agent": Failed · 3 steps · 3 tool calls · 4 s · fake'), log.split('\n')[0]);
		assert.ok(log.includes('Step 2 · Used tool: anyagent_get_ticket_data'));
		assert.ok(log.includes('  Arguments: {"id":"A-2"}'));
		assert.ok(log.includes('  ticket A-2 END'));
		assert.ok(log.includes(long), 'long result kept in full');
		assert.ok(log.includes('Created tickets: A-3 "New" (created)'));
		assert.ok(log.includes('\nError: boom'));
	});

	test('node record: trace texts shortened, the rest kept', () => {
		const r = rec({ trace: [{ step: 1, kind: 'tool', tool: 't', text: 'y'.repeat(3000) }] });
		const c = compactAiAgentRecordForNode(r);
		assert.ok(c.trace[0].text!.length < 1100 && c.trace[0].text!.endsWith('… [cut]'));
		assert.strictEqual(c.output, r.output);
		assert.deepStrictEqual(c.changes, r.changes);
	});

	test('node run: the stored record wins; a failed node status with an error turns a done record into a failure', () => {
		const stored = rec();
		const got = aiAgentRunOfNode({ lastExecutionStatus: 'success', lastAiAgentRun: stored, lastExecutionLog: '>>> AI Agent "A": ...' });
		assert.strictEqual(got?.record.stopReason, 'done');
		assert.deepStrictEqual(got?.toolsUsed, ['anyagent_list_workspaces', 'anyagent_get_ticket_data ×2']);
		const failed = aiAgentRunOfNode({ lastExecutionStatus: 'failed', lastAiAgentRun: stored, lastExecutionLog: '[Execution Error]: Check failed\n>>> AI Agent "A": 3 steps' });
		assert.strictEqual(failed?.record.stopReason, 'error');
		assert.strictEqual(failed?.record.error, 'Check failed');
	});

	test('node run of an older run (no record): rebuilt from status, output, log summary, duration and time', () => {
		const log = '>>> AI Agent "Create Spec": 4 steps, 4 tool calls (anyagent_list_workspaces, anyagent_query_workspace_tree x2), Done, 67877 tokens\nStep 1 · Thinking: ...';
		const got = aiAgentRunOfNode({ lastExecutionStatus: 'success', lastExecutionOutput: '## Result', lastExecutionLog: log, lastExecutionDurationMs: 41856, lastExecutedAt: '3:47:43 PM' })!;
		assert.strictEqual(got.record.output, '## Result');
		assert.strictEqual(got.record.steps, 4);
		assert.strictEqual(got.record.toolCalls, 4);
		assert.strictEqual(got.record.usage.total, 67877);
		assert.strictEqual(got.record.durationMs, 41856);
		assert.strictEqual(got.record.lastExecuted, '3:47:43 PM');
		assert.deepStrictEqual(got.toolsUsed, ['anyagent_list_workspaces', 'anyagent_query_workspace_tree ×2']);
		assert.strictEqual(got.log, log);
		const failed = aiAgentRunOfNode({ lastExecutionStatus: 'failed', lastExecutionLog: '[Execution Error]: HTTP 401 bad key' })!;
		assert.strictEqual(failed.record.stopReason, 'error');
		assert.strictEqual(failed.record.error, 'HTTP 401 bad key');
		assert.strictEqual(aiAgentRunOfNode({}), undefined);
	});

	test('node log error and empty hints', () => {
		assert.strictEqual(nodeLogError('[Execution Error]: x\n>>> AI Agent "A": 1 step'), 'x');
		assert.strictEqual(nodeLogError('[Failed (ignored)]: y'), 'y');
		assert.strictEqual(nodeLogError('>>> fine'), undefined);
		assert.ok(/Run this node or the whole workflow/.test(OUTPUT_EMPTY_HINTS.node));
		assert.ok(/Run this card/.test(OUTPUT_EMPTY_HINTS.ticket));
		assert.ok(/template designer/.test(OUTPUT_EMPTY_HINTS.template));
	});
});
