/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AI_AGENT_TOOL_RESULT_LIMIT, AI_AGENT_TRACE_BUDGET, AI_AGENT_TRACE_RESULT_LIMIT, failedAiAgentRunRecord, IAiAgentRunRecord, IAiAgentTraceEntry, traceTextLimit } from '../../common/aiAgentConfig.js';
import { formatAiAgentLog, formatAiAgentStep } from '../../common/aiAgentOutput.js';

/*
 * UI-173 (ANYAG-0840): the AI Agent card's steps: Copy on each step row copies the step's complete text; "Copy all
 * steps" copies the whole run (header with model, stop reason and tokens, every step in full). The trace keeps step
 * texts as the model saw them up to a budget.
 */
suite('UI-173 AI Agent step copy', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const LONG = `${'L'.repeat(25000)} END-OF-LONG-RESULT`;
	const trace: IAiAgentTraceEntry[] = [
		{ step: 1, kind: 'thinking', text: 'I should read the file first.\nThen answer.' },
		{ step: 1, kind: 'tool', tool: 'anyagent_read_file', args: '{"path":"big.txt"}', text: LONG, durationMs: 12 },
		{ step: 2, kind: 'tool', tool: 'anyagent_run_command', args: '{"command":"false"}', text: 'exit 1 RAW-ERROR', isError: true },
		{ step: 3, kind: 'blocked', tool: 'anyagent_delete_ticket', args: '{"ticket_id":"A-1"}', text: 'Not run: anyagent_delete_ticket is not allowed' },
		{ step: 4, kind: 'text', text: 'Here is what I found.' },
		{ step: 4, kind: 'notice', text: 'A note.' }
	];
	const rec = (over: Partial<IAiAgentRunRecord> = {}): IAiAgentRunRecord => ({
		...failedAiAgentRunRecord(''), stopReason: 'done', error: undefined, output: 'ok', steps: 4, toolCalls: 3, durationMs: 4000,
		usage: { input: 1200, output: 80, total: 1280 }, model: 'qwen-x', provider: 'custom-openai', lastExecuted: '2026-12-18T10:00:00.000Z', trace, ...over
	});

	test('one step: heading, arguments and the full result / error / reason / text', () => {
		const tool = formatAiAgentStep(trace[1]);
		assert.strictEqual(tool, `Step 1 · Used tool: anyagent_read_file (12 ms)\nArguments: {"path":"big.txt"}\nResult:\n${LONG}`);
		assert.ok(tool.endsWith('END-OF-LONG-RESULT'), 'never the shortened text');
		assert.strictEqual(formatAiAgentStep(trace[2]), 'Step 2 · Used tool: anyagent_run_command (failed)\nArguments: {"command":"false"}\nError:\nexit 1 RAW-ERROR');
		assert.strictEqual(formatAiAgentStep(trace[3]), 'Step 3 · Not allowed: anyagent_delete_ticket\nArguments: {"ticket_id":"A-1"}\nWhy the call was not run:\nNot run: anyagent_delete_ticket is not allowed');
		assert.strictEqual(formatAiAgentStep(trace[0]), 'Step 1 · Thinking:\nI should read the file first.\nThen answer.');
		assert.strictEqual(formatAiAgentStep(trace[4]), 'Step 4 · Said:\nHere is what I found.');
		assert.strictEqual(formatAiAgentStep(trace[5]), 'Note:\nA note.');
	});

	test('Copy all steps: header with label, model, stop reason and tokens; every step in full', () => {
		const all = formatAiAgentLog(rec(), 'Reader');
		const lines = all.split('\n');
		assert.strictEqual(lines[0], 'AI Agent "Reader": Succeeded · 4 steps · 3 tool calls · 4 s · qwen-x · Ran: 2026-12-18T10:00:00.000Z');
		assert.strictEqual(lines[1], 'Model: qwen-x (custom-openai) · Stop reason: done · Tokens: 1200 input, 80 output, 1280 total');
		for (const head of ['Step 1 · Thinking:', 'Step 1 · Used tool: anyagent_read_file (12 ms)', 'Step 2 · Used tool: anyagent_run_command (failed)', 'Step 3 · Not allowed: anyagent_delete_ticket', 'Step 4 · Said:', 'Note:']) {
			assert.ok(lines.includes(head), head);
		}
		assert.ok(all.includes(`  ${LONG}`), 'the long result in full');
		assert.ok(all.includes('  Arguments: {"path":"big.txt"}'));
		assert.ok(all.includes('  Error:\n  exit 1 RAW-ERROR'));
		const failed = formatAiAgentLog(rec({ stopReason: 'error', error: 'boom', usage: { input: 1, output: 2, total: 3, estimated: true } }));
		assert.ok(failed.split('\n')[1].endsWith('Stop reason: error · Tokens: 1 input, 2 output, 3 total (estimated)'));
		assert.ok(failed.endsWith('Error: boom'));
	});

	test('the trace keeps texts as the model saw them up to the budget, then 2 KB', () => {
		assert.strictEqual(traceTextLimit(0), AI_AGENT_TOOL_RESULT_LIMIT);
		assert.strictEqual(traceTextLimit(AI_AGENT_TRACE_BUDGET - 1), AI_AGENT_TOOL_RESULT_LIMIT);
		assert.strictEqual(traceTextLimit(AI_AGENT_TRACE_BUDGET), AI_AGENT_TRACE_RESULT_LIMIT);
		assert.ok(AI_AGENT_TRACE_BUDGET <= 200000, 'the ticket value stays small');
	});
});
