/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { failedAiAgentRunRecord, IAiAgentRunRecord, IAiAgentTraceEntry } from '../../../aiAgent/common/aiAgentConfig.js';
import { IAiAgentRunViewState, renderAiAgentRunView } from '../../browser/aiAgentComponentView.js';

/*
 * UI-175 (ANYAG-0853): the Steps header of a RUNNING AI Agent card has "Copy all steps" too; it copies every step
 * produced up to the click (read from the live run, not the last drawing). Every copy button of the card is the copy
 * icon only (tooltip + aria-label, the check icon after a click, no words).
 */
suite('UI-175 AI Agent copy while running (view)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const LONG = `${'L'.repeat(25000)} END-UI175`;
	const mount = () => {
		const el = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(el);
		return el;
	};

	test('running: the Steps header copies all steps so far, read at the click', () => {
		const el = mount();
		try {
			const liveTrace: IAiAgentTraceEntry[] = [
				{ step: 1, kind: 'thinking', text: 'plan it' },
				{ step: 1, kind: 'text', text: 'I will look first.' },
				{ step: 1, kind: 'tool', tool: 'tool_a', args: '{"q":1}', text: LONG, durationMs: 5 }
			];
			const live = { step: 1, toolCalls: 1, text: '' };
			const current = (): IAiAgentRunViewState => ({ running: true, maxSteps: 20, step: live.step, toolCalls: live.toolCalls, tokens: 100, startedAt: Date.now() - 3000, trace: [...liveTrace], notices: [], streamingText: live.text, title: 'Coder', current });
			const copied: string[] = [];
			renderAiAgentRunView(el, current(), t => copied.push(t));
			const all = el.querySelector('details.ai-agent-steps > summary .ai-agent-copy-all-steps') as HTMLButtonElement;
			assert.ok(all, 'the Steps header has Copy all steps while running');
			assert.strictEqual(all.textContent, '');
			assert.strictEqual(all.getAttribute('aria-label'), 'Copy all steps');
			assert.match(all.title, /^Copy all steps/);
			assert.strictEqual(el.querySelectorAll('.ai-agent-copy-all-steps').length, 1, 'one copy-all button only');
			assert.strictEqual(el.querySelector('.ai-agent-answer-box .acc-section-header button:not(.acc-output-format)'), null, 'none in the Answer header');
			// the run goes on after the drawing; the click copies the steps now
			liveTrace.push({ step: 2, kind: 'tool', tool: 'tool_b', args: '{}', text: 'failed hard', isError: true });
			live.step = 2;
			live.toolCalls = 2;
			live.text = 'half an answer';
			all.click();
			const text = copied[0];
			assert.ok(text.startsWith('AI Agent "Coder": Running · Step 2 of 20 · 2 tool calls'), text.slice(0, 120));
			assert.ok(text.includes('The run is not finished: these are the 4 steps so far.'));
			assert.ok(text.includes('\nAnswer so far:\nhalf an answer\n'));
			assert.ok(text.includes('Step 1 · Thinking:\n  plan it'));
			assert.ok(text.includes('Step 1 · Said:\n  I will look first.'));
			assert.ok(text.includes(`Step 1 · Used tool: tool_a (5 ms)\n  Arguments: {"q":1}\n  Result:\n  ${LONG}`), 'the full long result');
			assert.ok(text.endsWith('Step 2 · Used tool: tool_b (failed)\n  Arguments: {}\n  Error:\n  failed hard'), 'the step made after the drawing');
			assert.ok(all.querySelector('.codicon-check'), 'the check icon');
			// drawn again within 2 s: the new button still shows the check
			renderAiAgentRunView(el, current(), t => copied.push(t));
			assert.ok(el.querySelector('.ai-agent-copy-all-steps .codicon-check'), 'the check survives the next drawing');
		} finally {
			el.remove();
		}
	});

	test('running: the opened list and rows stay as the user left them when drawn again', async () => {
		const el = mount();
		try {
			const trace: IAiAgentTraceEntry[] = [{ step: 1, kind: 'tool', tool: 'a', args: '{}', text: 'x' }, { step: 2, kind: 'tool', tool: 'b', args: '{}', text: 'y' }];
			const state: IAiAgentRunViewState = { running: true, maxSteps: 20, trace, notices: [] };
			renderAiAgentRunView(el, state, () => { });
			const tick = () => new Promise(r => setTimeout(r, 0));
			await tick();
			const list = el.querySelector('details.ai-agent-steps > summary') as HTMLElement;
			list.click();
			assert.strictEqual(el.querySelectorAll('details.ai-agent-step').length, 2);
			list.click();
			await tick();
			renderAiAgentRunView(el, state, () => { });
			assert.strictEqual((el.querySelector('details.ai-agent-steps') as HTMLDetailsElement).open, false, 'closed stays closed');
			list.click();
			(el.querySelectorAll('details.ai-agent-step')[1] as HTMLDetailsElement).open = true;
			await tick();
			renderAiAgentRunView(el, state, () => { });
			const rows = [...el.querySelectorAll('details.ai-agent-step')] as HTMLDetailsElement[];
			assert.deepStrictEqual(rows.map(r => r.open), [false, true]);
		} finally {
			el.remove();
		}
	});

	test('finished: every copy button is the copy icon only, with a tooltip and an aria-label', () => {
		const el = mount();
		try {
			const rec: IAiAgentRunRecord = {
				...failedAiAgentRunRecord(''), stopReason: 'done', error: undefined, output: 'ANSWER', steps: 1, toolCalls: 2, durationMs: 1000,
				usage: { input: 1, output: 1, total: 2 },
				trace: [{ step: 1, kind: 'tool', tool: 'anyagent_run_command', args: '{}', text: 'ok' }, { step: 1, kind: 'tool', tool: 'anyagent_write_file', args: '{}', text: 'ok' }],
				changes: [
					{ kind: 'command', id: 'c1', title: 'echo hi', target: '/ws', exitCode: 0, what: 'succeeded', open: 'command', tool: 'anyagent_run_command' },
					{ kind: 'file_changed', id: '/ws/a.txt', title: 'a.txt', target: '/ws/a.txt', what: '+1 -1', open: 'file', tool: 'anyagent_write_file', diff: '--- a\n+++ b\n-old\n+new' }
				]
			};
			const copied: string[] = [];
			renderAiAgentRunView(el, { running: false, maxSteps: 20, trace: [], notices: [], record: rec }, t => copied.push(t));
			el.querySelectorAll<HTMLElement>('.job-record > summary').forEach(s => s.click());
			const buttons = [...el.querySelectorAll('button')].filter(b => b.querySelector('.codicon-copy'));
			const classes = ['ai-agent-copy-answer', 'ai-agent-copy-command', 'ai-agent-copy-diff', 'ai-agent-copy-all-steps', 'ai-agent-step-copy'];
			for (const c of classes) {
				assert.ok(buttons.some(b => b.classList.contains(c)), `has ${c}`);
			}
			assert.strictEqual(el.querySelector('.ai-agent-copy-run'), null, 'no copy-all in the Answer header');
			for (const b of buttons) {
				assert.strictEqual(b.textContent, '', `${b.className}: no words`);
				assert.ok(b.title && b.getAttribute('aria-label'), `${b.className}: tooltip and aria-label`);
			}
			assert.ok(![...el.querySelectorAll('button')].some(b => /\bCop(y|ied)\b/.test(b.textContent || '')), 'no button says Copy or Copied');
			assert.strictEqual(el.querySelector('.ai-agent-show-diff')?.textContent, 'Show diff', 'Show diff keeps its words');
			(el.querySelector('.ai-agent-copy-diff') as HTMLButtonElement).click();
			assert.strictEqual(copied[0], '--- a\n+++ b\n-old\n+new');
		} finally {
			el.remove();
		}
	});
});
