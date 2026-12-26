/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { failedAiAgentRunRecord, IAiAgentRunRecord } from '../../../aiAgent/common/aiAgentConfig.js';
import { renderAiAgentRunView } from '../../browser/aiAgentComponentView.js';

/*
 * CI-152: the AI Agent card's run view: the Answer section first (like the AI Prompt card's output: header, status pill,
 * Copy, the answer box), a failed run's error (plain sentence, then "Original error:"), the empty state, steps collapsed.
 */
suite('CI-152 AI Agent run view', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const doneRecord = (output: unknown): IAiAgentRunRecord => ({
		...failedAiAgentRunRecord(''), stopReason: 'done', error: undefined, output, steps: 2, toolCalls: 1, durationMs: 1200,
		usage: { input: 100, output: 20, total: 120 }, model: 'fake-model', lastExecuted: '2026-12-13T12:00:00.000Z',
		trace: [{ step: 1, kind: 'tool', tool: 'anyagent_get_ticket_data', args: '{}', text: 'result', durationMs: 5 }],
		changes: [{ kind: 'changed', id: 'A-1', title: 'T', what: 'Status', open: 'ticket', target: 'A-1', tool: 'anyagent_update_ticket' }]
	});
	const render = (state: Parameters<typeof renderAiAgentRunView>[1]) => {
		const el = mainWindow.document.createElement('div');
		const copied: string[] = [];
		renderAiAgentRunView(el, state, t => copied.push(t));
		return { el, copied };
	};

	test('never run: the Answer section with the empty state only', () => {
		const { el } = render({ running: false, maxSteps: 20, trace: [], notices: [] });
		const section = el.querySelector('.acc-output-section.ai-agent-answer-box')!;
		assert.ok(section, 'answer section');
		assert.strictEqual(section.querySelector('.acc-section-title-text')?.textContent, 'Answer');
		assert.strictEqual(el.querySelector('.ai-agent-run-empty')?.textContent, 'No answer yet. Run the card to see the answer here.');
		assert.ok(el.querySelector('.acc-output.ai-agent-answer'));
		assert.strictEqual(el.querySelector('.ai-agent-steps'), null);
		assert.strictEqual(el.querySelector('.ai-agent-changes'), null);
		assert.strictEqual(el.querySelector('.ai-agent-copy-answer'), null);
	});

	test('text answer: shown as text, Copy copies it; usage, changes and collapsed steps below', () => {
		const { el, copied } = render({ running: false, maxSteps: 20, trace: [], notices: [], record: doneRecord('All done.\nSecond line.') });
		const box = el.querySelector('.acc-output.ai-agent-answer') as HTMLElement;
		assert.strictEqual(box.textContent, 'All done.\nSecond line.');
		assert.ok(!box.classList.contains('ai-agent-answer-json'));
		assert.strictEqual(el.querySelector('[data-role="ai-agent-stop-pill"]')?.getAttribute('data-stop-reason'), 'done');
		assert.ok(/2 steps · 1 tool call · 1 s · 120 tokens · fake-model · Executed: /.test(el.querySelector('.ai-agent-status-text')?.textContent || ''));
		(el.querySelector('.ai-agent-copy-answer') as HTMLButtonElement).click();
		assert.deepStrictEqual(copied, ['All done.\nSecond line.']);
		assert.strictEqual(el.querySelector('.ai-agent-change'), null, 'what changed is closed');
		(el.querySelector('.ai-agent-changes > summary') as HTMLElement).click();
		assert.ok(el.querySelector('.ai-agent-change[data-id="A-1"]'));
		const steps = el.querySelector('details.ai-agent-steps') as HTMLDetailsElement;
		assert.ok(steps && !steps.open, 'steps collapsed');
		assert.strictEqual(el.querySelector('.ai-agent-error'), null);
		// the answer section comes before the changes and the steps
		const order = Array.from(el.querySelectorAll('.ai-agent-answer-box, .ai-agent-changes, .ai-agent-steps')).map(n => n.className.split(' ').find(c => c.startsWith('ai-agent-')));
		assert.deepStrictEqual(order, ['ai-agent-answer-box', 'ai-agent-changes', 'ai-agent-steps']);
	});

	test('JSON answer: pretty-printed', () => {
		const { el } = render({ running: false, maxSteps: 20, trace: [], notices: [], record: doneRecord({ a: 1, b: ['x'] }) });
		const box = el.querySelector('.acc-output.ai-agent-answer') as HTMLElement;
		assert.ok(box.classList.contains('ai-agent-answer-json'));
		assert.strictEqual(box.textContent, '{\n  "a": 1,\n  "b": [\n    "x"\n  ]\n}');
		assert.strictEqual(el.querySelector('.ai-agent-answer-box')?.getAttribute('data-answer-format'), 'json');
	});

	test('failed run: plain sentence, then the original error (secrets masked)', () => {
		const rec = { ...failedAiAgentRunRecord('HTTP 401 Error from OpenAI: Incorrect API key provided. Authorization: Bearer abcdefghijklmnop'), lastExecuted: '2026-12-13T12:00:00.000Z' };
		const { el } = render({ running: false, maxSteps: 20, trace: [], notices: [], record: rec });
		assert.strictEqual(el.querySelector('[data-role="ai-agent-stop-pill"]')?.textContent, 'Failed');
		assert.ok(/did not accept the API key/.test(el.querySelector('.ai-agent-error-sentence')?.textContent || ''));
		assert.strictEqual(el.querySelector('.ai-agent-error-original-label')?.textContent, 'Original error:');
		const original = el.querySelector('.ai-agent-error-original')?.textContent || '';
		assert.ok(original.startsWith('HTTP 401 Error from OpenAI: Incorrect API key provided.'), original);
		assert.ok(!original.includes('abcdefghijklmnop'), original);
		assert.ok(/No answer: the run did not finish/.test(el.querySelector('.ai-agent-answer')?.textContent || ''));
	});

	test('stopped with a partial answer: "Partial answer", the answer kept', () => {
		const rec: IAiAgentRunRecord = { ...doneRecord('half'), stopReason: 'max_steps', error: 'Stopped at step limit' };
		const { el } = render({ running: false, maxSteps: 20, trace: [], notices: [], record: rec });
		assert.strictEqual(el.querySelector('.acc-section-title-text')?.textContent, 'Partial answer');
		assert.strictEqual(el.querySelector('.ai-agent-answer')?.textContent, 'half');
		assert.ok(/all its steps/.test(el.querySelector('.ai-agent-error-sentence')?.textContent || ''));
	});

	test('running: the live text, steps closed', () => {
		const { el } = render({ running: true, step: 1, maxSteps: 20, toolCalls: 0, tokens: 0, startedAt: Date.now(), trace: [{ step: 1, kind: 'text', text: 'hi' }], notices: [], streamingText: 'Writing' });
		assert.strictEqual(el.querySelector('.acc-section-title-text')?.textContent, 'Answer (writing)');
		assert.strictEqual(el.querySelector('.ai-agent-answer')?.textContent, 'Writing');
		assert.strictEqual((el.querySelector('details.ai-agent-steps') as HTMLDetailsElement).open, false);
		assert.strictEqual(el.querySelector('.ai-agent-copy-answer'), null);
	});
});
