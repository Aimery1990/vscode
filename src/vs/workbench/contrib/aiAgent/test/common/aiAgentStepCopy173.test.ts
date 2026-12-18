/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AI_AGENT_TOOL_RESULT_LIMIT, AI_AGENT_TRACE_BUDGET, AI_AGENT_TRACE_RESULT_LIMIT, failedAiAgentRunRecord, IAiAgentRunRecord, IAiAgentTraceEntry, pickAiAgentRunRecord, traceTextLimit } from '../../common/aiAgentConfig.js';
import { compactAiAgentRecordForNode, formatAiAgentLog, formatAiAgentStep, fullAiAgentRunForNode, isNodeFullRunFile, isTrimmedStep, nodeFullRunFileName, nodeFullRunFileText, NODE_TRIMMED_NOTE } from '../../common/aiAgentOutput.js';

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
		assert.ok(failed.includes('\nError: boom'), 'UI-174: the error as the card shows it');
	});

	test('the trace keeps texts as the model saw them up to the budget, then 2 KB', () => {
		assert.strictEqual(traceTextLimit(0), AI_AGENT_TOOL_RESULT_LIMIT + AI_AGENT_TRACE_RESULT_LIMIT, 'what the model saw, with its cut note');
		assert.strictEqual(traceTextLimit(AI_AGENT_TRACE_BUDGET - 1), AI_AGENT_TOOL_RESULT_LIMIT + AI_AGENT_TRACE_RESULT_LIMIT);
		assert.strictEqual(traceTextLimit(AI_AGENT_TRACE_BUDGET), AI_AGENT_TRACE_RESULT_LIMIT);
		assert.ok(AI_AGENT_TRACE_BUDGET <= 200000, 'the ticket value stays small');
	});

	test('workflow node: the node record stays small, names the full run file; Copy reads the full record from it', () => {
		const full = rec();
		const ref = { file: '/ws/WF-0001/.agents/ai_agent_runs/n1-a1.json', id: 'run-1' };
		const node = compactAiAgentRecordForNode(full, ref);
		assert.ok(node.trace[1].text!.length < 1100 && node.trimmed === true, 'the node keeps 1000 characters');
		const back = pickAiAgentRunRecord(JSON.parse(JSON.stringify(node)))!;
		assert.deepStrictEqual(back.fullRun, ref);
		assert.strictEqual(back.trimmed, true);
		// the file of the same run: the full record, no note
		const got = fullAiAgentRunForNode(back, nodeFullRunFileText(full, 'run-1'));
		assert.strictEqual(got.note, undefined);
		assert.ok(formatAiAgentLog(got.record, 'A').includes(LONG));
		// the file is gone, broken or of another run: the node record, with the note in the copies
		for (const text of [undefined, '{oops', nodeFullRunFileText(full, 'run-OLD')]) {
			const fb = fullAiAgentRunForNode(back, text);
			assert.strictEqual(fb.note, NODE_TRIMMED_NOTE);
			assert.strictEqual(fb.record.trace[1].text, node.trace[1].text);
			assert.ok(formatAiAgentLog(fb.record, 'A', fb.note).split('\n')[2] === NODE_TRIMMED_NOTE);
			assert.ok(isTrimmedStep(fb.record.trace[1]) && !isTrimmedStep(fb.record.trace[2]));
		}
		// nothing shortened: no note needed
		const small = compactAiAgentRecordForNode(rec({ trace: [trace[2]] }));
		assert.strictEqual(small.trimmed, undefined);
		assert.strictEqual(fullAiAgentRunForNode(small, undefined).note, undefined);
	});

	test('workflow node: only .agents/ai_agent_runs JSON files are read; file names are safe', () => {
		assert.strictEqual(nodeFullRunFileName('node 1/../x', 'Agent:A'), 'node_1_x-Agent_A.json');
		assert.ok(isNodeFullRunFile('/ws/WF-0001/.agents/ai_agent_runs/n1-a1.json'));
		assert.ok(isNodeFullRunFile('C:\\ws\\WF\\.agents\\ai_agent_runs\\n1-a1.json'));
		assert.ok(!isNodeFullRunFile('/Users/u/.ssh/id_rsa'));
		assert.ok(!isNodeFullRunFile('/ws/.agents/ai_agent_runs/../../secret.json'));
		assert.ok(!isNodeFullRunFile('/ws/.agents/ai_agent_runs/n1.txt'));
	});
});
