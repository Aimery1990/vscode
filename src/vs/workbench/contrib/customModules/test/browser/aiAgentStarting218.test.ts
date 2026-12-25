/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { failedAiAgentRunRecord, IAiAgentRunRecord } from '../../../aiAgent/common/aiAgentConfig.js';
import { liveRunViewState, renderAiAgentRunView } from '../../browser/aiAgentComponentView.js';

/* UI-218 (ANYAG-1091): the AI Agent card between the press of Run / Continue and its run, and when that start failed. */
suite('UI-218 AI Agent card that starts', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const record: IAiAgentRunRecord = { ...failedAiAgentRunRecord(''), stopReason: 'done', error: undefined, output: 'THE LAST ANSWER', lastExecuted: '2026-12-13T12:00:00.000Z' };
	const at = (el: HTMLElement) => ({
		pill: el.querySelector('[data-role="ai-agent-stop-pill"]')?.textContent?.trim(), line: el.querySelector('.ai-agent-status-text')?.textContent?.trim(), error: el.querySelector('.ai-agent-error')?.textContent ?? '',
		text: el.textContent ?? '', spin: !!el.querySelector('.codicon-modifier-spin'), steps: !!el.querySelector('.ai-agent-steps')
	});

	test('starting: says so with the spinner of a running card, nothing of the last run; then the run; then the result', () => {
		const el = mainWindow.document.createElement('div');
		const draw = (s: Parameters<typeof renderAiAgentRunView>[1]) => { renderAiAgentRunView(el, { ...s, viewKey: 'k' }, () => { }); return at(el); };
		assert.ok(draw({ running: false, maxSteps: 0, trace: [], notices: [], record }).text.includes('THE LAST ANSWER'));
		const s = draw({ running: true, starting: true, startedAt: Date.now(), maxSteps: 0, trace: [], notices: [] });
		assert.deepStrictEqual([s.pill, s.line, s.spin, s.steps, s.error, s.text.includes('THE LAST ANSWER')], ['Starting', 'Starting...', true, false, '', false]);
		assert.ok(s.text.includes('The agent is starting.'));
		const cts = new CancellationTokenSource();
		const r = draw(liveRunViewState({ key: 'k', startedAt: Date.now(), maxSteps: 0, step: 2, toolCalls: 1, tokens: 5, text: '', trace: [], notices: [], changes: [], cts }));
		cts.dispose();
		assert.deepStrictEqual([r.pill, /^Step 2 · 1 tool call/.test(r.line ?? ''), r.text.includes('The agent is working.')], ['Running', true, true]);
		assert.strictEqual(draw({ running: false, maxSteps: 0, trace: [], notices: [], record }).pill, 'Succeeded');
	});

	test('could not be started: a plain sentence, then the error as it came; the last answer stays', () => {
		const el = mainWindow.document.createElement('div');
		renderAiAgentRunView(el, { running: false, startError: 'ENOENT: no such file', maxSteps: 0, trace: [], notices: [], record }, () => { });
		const s = at(el);
		assert.ok(/^The AI Agent could not be started\. Please try again\..*Original error:.*ENOENT: no such file/s.test(s.error), s.error);
		assert.ok(s.text.includes('THE LAST ANSWER'));
	});
});
