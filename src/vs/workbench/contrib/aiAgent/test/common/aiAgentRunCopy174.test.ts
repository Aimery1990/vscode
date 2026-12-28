/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { failedAiAgentRunRecord, IAiAgentRunRecord, IAiAgentTraceEntry } from '../../common/aiAgentConfig.js';
import { formatAiAgentLog } from '../../common/aiAgentOutput.js';

/*
 * UI-174 (ANYAG-0846): "Copy all steps" copies the whole run: header, answer, error (plain sentence + original), notes,
 * what the agent changed, then every step in full.
 */
suite('UI-174 AI Agent copy whole run', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const LAST = `${'R'.repeat(20000)} END-UI174`;
	const trace: IAiAgentTraceEntry[] = [];
	for (let i = 1; i <= 190; i++) {
		trace.push({ step: i, kind: 'tool', tool: 'anyagent_run_command', args: JSON.stringify({ command: `echo ${i}` }), text: i === 190 ? LAST : `out ${i}` });
	}
	const rec = (over: Partial<IAiAgentRunRecord> = {}): IAiAgentRunRecord => ({
		...failedAiAgentRunRecord(''), stopReason: 'done', error: undefined, output: 'The final answer.\nLine 2.', steps: 190, toolCalls: 190, durationMs: 90000,
		usage: { input: 50000, output: 900, total: 50900, cached: 20000 }, model: 'qwen-x', lastExecuted: '2026-12-18T10:00:00.000Z', trace,
		notices: ['A notice.'],
		changes: trace.slice(0, 7).map((t, i) => ({ kind: 'command' as const, id: `c${i}`, title: `echo ${i + 1}`, target: '/ws', exitCode: 0, what: 'succeeded', open: 'command' as const, tool: 'anyagent_run_command' })),
		...over
	});

	test('order: header, answer, notes, what changed, every step in full', () => {
		const text = formatAiAgentLog(rec(), 'Coder');
		const lines = text.split('\n');
		assert.ok(lines[0].startsWith('AI Agent "Coder": Succeeded · 190 steps · 190 tool calls · 1 min 30 s · qwen-x'));
		assert.ok(lines[1].startsWith('Model: qwen-x · Stop reason: done'));
		assert.ok(lines.some(l => l.startsWith('Tokens: input 50,000 (of which cached 20,000)')));
		const at = (s: string) => text.indexOf(s);
		assert.ok(at('\nAnswer:\nThe final answer.\nLine 2.') > 0, 'the answer');
		assert.ok(at('Answer:') < at('Note: A notice.') && at('Note: A notice.') < at('What it changed:') && at('What it changed:') < at('Steps (190):'));
		assert.strictEqual(lines.filter(l => l.startsWith('  Commands run: $ echo')).length, 7, 'every change, not the first 5');
		for (const i of [1, 95, 190]) {
			assert.ok(lines.includes(`Step ${i} · Used tool: anyagent_run_command`), `step ${i}`);
		}
		assert.ok(text.endsWith(`  ${LAST}`), 'the last step with its full long result');
		assert.ok(!text.includes('Error:'), 'no error on a successful run');
	});

	test('a stopped run: "Partial answer", the plain sentence and the original error (secrets masked)', () => {
		const text = formatAiAgentLog(rec({ stopReason: 'error', error: 'HTTP 401 Error from OpenAI: Incorrect API key. Authorization: Bearer abcdefghijklmnop', output: 'half' }));
		assert.ok(text.includes('\nPartial answer:\nhalf\n'));
		assert.match(text, /\nError: .*API key/);
		assert.ok(text.includes('\nOriginal error: HTTP 401 Error from OpenAI: Incorrect API key.'));
		assert.ok(!text.includes('abcdefghijklmnop'), 'secrets masked');
		const none = formatAiAgentLog(rec({ output: undefined, trace: [] }), undefined, undefined, 'STEP LOG TEXT');
		assert.ok(none.includes('\nAnswer:\n(no answer)'));
		assert.ok(none.endsWith('Run log:\nSTEP LOG TEXT'), 'an older node run: its log text stands in for the steps');
	});
});
