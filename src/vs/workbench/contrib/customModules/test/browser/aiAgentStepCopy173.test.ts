/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { failedAiAgentRunRecord, IAiAgentRunRecord } from '../../../aiAgent/common/aiAgentConfig.js';
import { renderAiAgentRunView } from '../../browser/aiAgentComponentView.js';
import { compactAiAgentRecordForNode, NODE_TRIMMED_NOTE } from '../../../aiAgent/common/aiAgentOutput.js';

/*
 * UI-173 (ANYAG-0840): the AI Agent card's Steps: each row has Copy (the step's full text) and "Copy all steps" (the
 * whole run); neither opens nor closes anything.
 */
suite('UI-173 AI Agent Steps copy (view)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const LONG = `${'z'.repeat(30000)} END-UI173`;
	const rec: IAiAgentRunRecord = {
		...failedAiAgentRunRecord(''), stopReason: 'done', error: undefined, output: 'Answer', steps: 2, toolCalls: 2, durationMs: 2000,
		usage: { input: 5, output: 6, total: 11 }, model: 'm1', lastExecuted: '2026-12-18T10:00:00.000Z',
		trace: [
			{ step: 1, kind: 'thinking', text: 'think first' },
			{ step: 1, kind: 'tool', tool: 'tool_a', args: '{"a":1}', text: LONG },
			{ step: 2, kind: 'tool', tool: 'tool_b', args: '{}', text: 'short' }
		]
	};

	test('a Copy on every row copies the full step; Copy all steps copies every step; nothing toggles', () => {
		const el = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(el);
		try {
			const copied: string[] = [];
			renderAiAgentRunView(el, { running: false, maxSteps: 20, trace: [], notices: [], record: rec, title: 'Card A' }, t => copied.push(t));
			const steps = el.querySelector('details.ai-agent-steps') as HTMLDetailsElement;
			(steps.firstElementChild as HTMLElement).click();
			const rows = [...el.querySelectorAll('details.ai-agent-step')] as HTMLDetailsElement[];
			assert.strictEqual(rows.length, 3);
			assert.strictEqual(el.querySelectorAll('.ai-agent-step-copy').length, 3, 'one Copy per row');
			assert.ok(rows.every(r => r.querySelector(':scope > summary .ai-agent-step-copy')), 'the Copy sits on the row itself');
			const shown = rows[1].querySelector('.ai-agent-step-title')!.textContent!;
			assert.ok(shown.length < 200);
			(rows[1].querySelector('.ai-agent-step-copy') as HTMLButtonElement).click();
			assert.ok(copied[0].endsWith(`Result:\n${LONG}`), 'the full result');
			assert.ok(copied[0].startsWith('Step 1 · Used tool: tool_a\nArguments: {"a":1}'));
			assert.strictEqual(rows[1].open, false, 'Copy does not open the row');
			const all = el.querySelector('.ai-agent-copy-all-steps') as HTMLButtonElement;
			assert.strictEqual(all.textContent, '', 'UI-175: the copy icon only');
			assert.strictEqual(all.getAttribute('aria-label'), 'Copy all steps');
			all.click();
			assert.strictEqual(steps.open, true, 'Copy all steps does not close the list');
			assert.ok(copied[1].startsWith('AI Agent "Card A": Succeeded'));
			assert.ok(copied[1].includes('Model: m1 · Stop reason: done · Tokens: 5 input, 6 output, 11 total'));
			assert.ok(copied[1].includes('Step 1 · Thinking:') && copied[1].includes(LONG) && copied[1].includes('Step 2 · Used tool: tool_b'));
			assert.ok(all.querySelector('.codicon-check') && all.classList.contains('copied'), 'UI-175: shows the check icon for a moment');
		} finally {
			el.remove();
		}
	});

	test('workflow node: Copy and Copy all steps copy the full record (loadFull), or the trimmed one with the note', async () => {
		const run = async (full: IAiAgentRunRecord, note?: string) => {
			const el = mainWindow.document.createElement('div');
			const copied: string[] = [];
			const nodeRec = compactAiAgentRecordForNode(rec);
			renderAiAgentRunView(el, { running: false, maxSteps: 20, trace: [], notices: [], record: nodeRec, title: 'Node Card', loadFull: async () => ({ record: full, ...(note ? { note } : {}) }) }, t => copied.push(t));
			el.querySelectorAll<HTMLElement>('.job-record > summary').forEach(s => s.click());
			(el.querySelectorAll('.ai-agent-step-copy')[1] as HTMLButtonElement).click();
			(el.querySelector('.ai-agent-copy-all-steps') as HTMLButtonElement).click();
			await new Promise(r => setTimeout(r, 0));
			return copied;
		};
		const [row, all] = await run(rec);
		assert.ok(row.endsWith(LONG), 'the row copies the full result although the node shows 1000 characters');
		assert.ok(all.includes(LONG));
		const trimmed = compactAiAgentRecordForNode(rec);
		const [row2, all2] = await run(trimmed, NODE_TRIMMED_NOTE);
		assert.ok(row2.endsWith(`\n\n${NODE_TRIMMED_NOTE}`) && !row2.includes(LONG));
		assert.strictEqual(all2.split('\n')[2], NODE_TRIMMED_NOTE);
	});
});
