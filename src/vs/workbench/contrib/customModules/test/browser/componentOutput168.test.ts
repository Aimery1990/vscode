/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { failedAiAgentRunRecord, IAiAgentRunRecord } from '../../../aiAgent/common/aiAgentConfig.js';
import { OUTPUT_EMPTY_HINTS } from '../../../aiAgent/common/aiAgentOutput.js';
import { buildComponentOutputModel, explainComponentError, formatDuration, formatOutputValue } from '../../common/componentOutputModel.js';
import { renderComponentOutputView } from '../../browser/componentOutputView.js';
import { renderAiAgentRunView } from '../../browser/aiAgentComponentView.js';

/*
 * CI-168: the shared Output area of components (model + view) and the AI Agent Output area additions (status words,
 * tools used, Copy log, the empty sentence by place, the step log of older node runs).
 */
suite('CI-168 component Output area', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('value formatting: text as it is, other values pretty JSON', () => {
		assert.deepStrictEqual(formatOutputValue('a\nb'), { text: 'a\nb', json: false });
		assert.deepStrictEqual(formatOutputValue({ a: [1] }), { text: '{\n  "a": [\n    1\n  ]\n}', json: true });
		assert.deepStrictEqual(formatOutputValue(true), { text: 'true', json: true });
		assert.deepStrictEqual(formatOutputValue(undefined), { text: '', json: false });
		assert.strictEqual(formatDuration(850), '850 ms');
		assert.strictEqual(formatDuration(1234), '1.2 s');
		assert.strictEqual(formatDuration(125000), '2 min 5 s');
	});

	test('errors: plain sentence, original kept; an existing split is kept', () => {
		assert.deepStrictEqual(explainComponentError('ssh: connect ECONNREFUSED'), { sentence: 'This component failed when it last ran.', original: 'ssh: connect ECONNREFUSED' });
		assert.deepStrictEqual(explainComponentError('Could not log in.\nOriginal error: auth failed'), { sentence: 'Could not log in.', original: 'auth failed' });
	});

	test('model: never ran / succeeded / failed / ignored / skipped', () => {
		const none = buildComponentOutputModel({}, 'node');
		assert.strictEqual(none.state, 'none');
		assert.strictEqual(none.emptyHint, OUTPUT_EMPTY_HINTS.node);
		const ok = buildComponentOutputModel({ lastExecutionStatus: 'success', lastExecutionOutput: { host: ['up'] }, lastExecutionDurationMs: 1500, lastExecutedAt: '3:00:00 PM', lastExecutionLog: '>>> SSH log' }, 'node');
		assert.strictEqual(ok.statusLabel, 'Succeeded');
		assert.strictEqual(ok.meta, 'Ran 3:00:00 PM · 1.5 s');
		assert.ok(ok.valueIsJson);
		assert.strictEqual(ok.copyText, '{\n  "host": [\n    "up"\n  ]\n}');
		assert.strictEqual(ok.logText, '>>> SSH log');
		const bad = buildComponentOutputModel({ lastExecutionStatus: 'failed', lastExecutionLog: '[Execution Error]: Expected value equals "a", got "b"' }, 'node');
		assert.strictEqual(bad.statusLabel, 'Failed');
		assert.strictEqual(bad.errorSentence, 'This component failed when it last ran.');
		assert.strictEqual(bad.originalError, 'Expected value equals "a", got "b"');
		const ignored = buildComponentOutputModel({ lastExecutionStatus: 'success', lastExecutionLog: '[Failed (ignored)]: oops' }, 'node');
		assert.ok(/Ignore error/.test(ignored.errorSentence || ''));
		assert.strictEqual(ignored.statusLabel, 'Failed (ignored)');
		assert.strictEqual(buildComponentOutputModel({ lastExecutionStatus: 'skipped' }, 'node').statusLabel, 'Skipped');
		const ssh = buildComponentOutputModel({ lastExecutionStatus: 'failed', lastExecutionLog: '>>> SSH [u@h:1] Connection Error:\nECONNREFUSED' }, 'node');
		assert.strictEqual(ssh.originalError, '>>> SSH [u@h:1] Connection Error:\nECONNREFUSED');
		assert.ok(buildComponentOutputModel({ ticketValue: '{"ticketId":"A-2"}' }, 'ticket').valueIsJson);
		assert.strictEqual(buildComponentOutputModel({ ticketValue: '{not json' }, 'ticket').valueText, '{not json');
		const ticket = buildComponentOutputModel({ ticketValue: { ticketId: 'A-1' } }, 'ticket');
		assert.strictEqual(ticket.state, 'succeeded');
		assert.ok(ticket.valueText.includes('"ticketId": "A-1"'));
	});

	test('view: shortened on screen, Copy copies the full value, Copy log the full log', () => {
		const el = mainWindow.document.createElement('div');
		const copied: string[] = [];
		const big = 'v'.repeat(30000) + ' END-MARK';
		const log = 'l'.repeat(30000) + ' LOG-END';
		renderComponentOutputView(el, buildComponentOutputModel({ lastExecutionStatus: 'success', lastExecutionOutput: big, lastExecutionLog: log }, 'node'), { onCopy: t => copied.push(t) });
		assert.strictEqual(el.querySelector('[data-role="component-output-status"]')?.textContent, 'Succeeded');
		assert.ok((el.querySelector('.component-output-value')?.textContent || '').length < big.length, 'shortened on screen');
		(el.querySelector('.component-output-copy') as HTMLButtonElement).click();
		(el.querySelector('.component-output-copy-log') as HTMLButtonElement).click();
		assert.deepStrictEqual(copied, [big, log]);
	});

	test('view: failure shows the sentence and "Original error:"; never ran shows the hint', () => {
		const el = mainWindow.document.createElement('div');
		renderComponentOutputView(el, buildComponentOutputModel({ lastExecutionStatus: 'failed', lastExecutionLog: '[Execution Error]: boom' }, 'node'), { onCopy: () => { } });
		assert.strictEqual(el.querySelector('.component-output-error-original-label')?.textContent, 'Original error:');
		assert.strictEqual(el.querySelector('.component-output-error-original')?.textContent, 'boom');
		renderComponentOutputView(el, buildComponentOutputModel({}, 'node'), { onCopy: () => { } });
		assert.strictEqual(el.querySelector('.component-output-empty')?.textContent, OUTPUT_EMPTY_HINTS.node);
		assert.strictEqual(el.querySelector('.component-output-copy'), null);
	});

	suite('AI Agent Output area', () => {
		const rec = (over: Partial<IAiAgentRunRecord> = {}): IAiAgentRunRecord => ({
			...failedAiAgentRunRecord(''), stopReason: 'done', error: undefined, output: 'Answer END', steps: 2, toolCalls: 2, durationMs: 2000,
			usage: { input: 1, output: 1, total: 2 }, lastExecuted: '2026-12-15T10:00:00.000Z',
			trace: [{ step: 1, kind: 'tool', tool: 'tool_a', text: 'r1' }, { step: 2, kind: 'tool', tool: 'tool_a', text: 'r2 LAST' }], ...over
		});
		const render = (state: Parameters<typeof renderAiAgentRunView>[1]) => {
			const el = mainWindow.document.createElement('div');
			const copied: string[] = [];
			renderAiAgentRunView(el, state, t => copied.push(t));
			return { el, copied };
		};

		test('Succeeded pill, tools used, Copy log copies the full step log', () => {
			const { el, copied } = render({ running: false, maxSteps: 20, trace: [], notices: [], record: rec(), title: 'Agent' });
			assert.strictEqual(el.querySelector('[data-role="ai-agent-stop-pill"]')?.textContent, 'Succeeded');
			assert.strictEqual(el.querySelector('.ai-agent-tools-used')?.textContent, 'Tools used: tool_a ×2');
			(el.querySelector('.ai-agent-copy-log') as HTMLButtonElement).click();
			assert.ok(copied[0].startsWith('AI Agent "Agent": Succeeded'));
			assert.ok(copied[0].includes('r2 LAST'));
		});

		test('Goal not reached / Stopped at limit pills', () => {
			assert.strictEqual(render({ running: false, maxSteps: 20, trace: [], notices: [], record: rec({ stopReason: 'error', goalNotReached: true, error: 'The AI Agent could not reach its goal.' }) }).el.querySelector('[data-role="ai-agent-stop-pill"]')?.textContent, 'Goal not reached');
			assert.strictEqual(render({ running: false, maxSteps: 20, trace: [], notices: [], record: rec({ stopReason: 'max_steps' }) }).el.querySelector('[data-role="ai-agent-stop-pill"]')?.textContent, 'Stopped at limit');
		});

		test('an older node run: the step log text shown and copied as it is; tools from the summary', () => {
			const log = '>>> AI Agent "A": 2 steps, 2 tool calls (tool_a x2), Done, 2 tokens\nStep 1 · Used tool: tool_a LOG-END';
			const { el, copied } = render({ running: false, maxSteps: 20, trace: [], notices: [], record: rec({ trace: [] }), logText: log, toolsUsed: ['tool_a ×2'] });
			assert.strictEqual(el.querySelector('.ai-agent-tools-used')?.textContent, 'Tools used: tool_a ×2');
			assert.ok(el.querySelector('details.ai-agent-log'));
			(el.querySelector('.ai-agent-copy-log') as HTMLButtonElement).click();
			assert.deepStrictEqual(copied, [log]);
		});

		test('never ran: the sentence of the place', () => {
			const { el } = render({ running: false, maxSteps: 20, trace: [], notices: [], emptyHint: OUTPUT_EMPTY_HINTS.template });
			assert.strictEqual(el.querySelector('.ai-agent-run-empty')?.textContent, OUTPUT_EMPTY_HINTS.template);
		});
	});
});
