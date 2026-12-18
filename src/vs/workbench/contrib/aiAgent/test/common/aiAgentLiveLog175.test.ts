/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAiAgentTraceEntry } from '../../common/aiAgentConfig.js';
import { formatAiAgentLiveLog } from '../../common/aiAgentOutput.js';

/*
 * UI-175 (ANYAG-0853): "Copy all steps" of a running card: the run so far, every step in full.
 */
suite('UI-175 AI Agent copy of a running run', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('header, answer so far, notes, changes so far, every step in full', () => {
		const LONG = `${'r'.repeat(40000)} END`;
		const trace: IAiAgentTraceEntry[] = [
			{ step: 1, kind: 'thinking', text: 'think' },
			{ step: 1, kind: 'tool', tool: 'anyagent_explore', args: '{"q":"x"}', text: LONG },
			{ step: 1, kind: 'tool', tool: 'grep', args: '{}', text: 'hit', sub: { tool: 'anyagent_explore', model: 'fast-m', step: 1 } },
			{ step: 2, kind: 'notice', text: 'Close to the limit.' }
		];
		const text = formatAiAgentLiveLog({
			step: 2, maxSteps: 30, toolCalls: 1, tokens: 1500, durationMs: 4200, trace, notices: ['Close to the limit.'], text: '',
			changes: [{ kind: 'command', id: 'c1', title: 'ls', target: '/ws', exitCode: 0, what: 'succeeded', open: 'command', tool: 'anyagent_run_command' }]
		}, 'Card');
		const lines = text.split('\n');
		assert.strictEqual(lines[0], 'AI Agent "Card": Running · Step 2 of 30 · 1 tool call · 4 s · 1.5k tokens');
		assert.strictEqual(lines[1], 'The run is not finished: these are the 4 steps so far.');
		assert.ok(text.includes('\nAnswer so far:\n(not written yet)\n'));
		assert.ok(text.includes('\nNote: Close to the limit.\n'));
		assert.ok(text.includes('\nWhat it changed so far:\n  Commands run: $ ls (in /ws; exit 0, succeeded)'));
		assert.ok(text.includes(`Steps so far (4):\nStep 1 · Thinking:\n  think\nStep 1 · Used tool: anyagent_explore\n  Arguments: {"q":"x"}\n  Result:\n  ${LONG}\n`));
		assert.ok(text.includes('    Step 1 · Explore helper (fast-m) step 1 · Used tool: grep'), 'helper steps indented');
	});

	test('no steps yet', () => {
		const text = formatAiAgentLiveLog({ step: 0, toolCalls: 0, tokens: 0, durationMs: 0, trace: [], notices: [], text: 'writing' });
		assert.ok(text.startsWith('AI Agent: Running · Step 0 · 0 tool calls'));
		assert.ok(text.endsWith('Answer so far:\nwriting'));
	});
});
