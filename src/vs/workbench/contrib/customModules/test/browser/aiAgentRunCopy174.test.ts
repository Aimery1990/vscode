/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { failedAiAgentRunRecord, IAiAgentRunRecord, IAiAgentTraceEntry } from '../../../aiAgent/common/aiAgentConfig.js';
import { IAiAgentChange } from '../../../aiAgent/common/aiAgentChanges.js';
import { renderAiAgentRunView } from '../../browser/aiAgentComponentView.js';
import { compactAiAgentRecordForNode } from '../../../aiAgent/common/aiAgentOutput.js';

/*
 * UI-174 (ANYAG-0846): "Copy all steps" in the Answer header copies the whole run (answer + every step); "Copy answer"
 * copies only the answer; a list of "What the agent changed" longer than 5 shows 5 and "Show all N".
 */
suite('UI-174 AI Agent copy whole run (view)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const LAST = `${'q'.repeat(30000)} END-UI174`;
	const trace: IAiAgentTraceEntry[] = [];
	const changes: IAiAgentChange[] = [];
	for (let i = 1; i <= 190; i++) {
		trace.push({ step: i, kind: 'tool', tool: 'anyagent_run_command', args: JSON.stringify({ command: `echo ${i}` }), text: i === 190 ? LAST : `out ${i}` });
		changes.push({ kind: 'command', id: `cmd-${i}`, title: `echo ${i}`, target: '/ws', exitCode: 0, what: 'succeeded', open: 'command', tool: 'anyagent_run_command' });
	}
	const rec: IAiAgentRunRecord = {
		...failedAiAgentRunRecord(''), stopReason: 'done', error: undefined, output: 'ANSWER-UI174', steps: 190, toolCalls: 190, durationMs: 9000,
		usage: { input: 5, output: 6, total: 11 }, model: 'm1', trace, changes,
	};
	const render = (state: Parameters<typeof renderAiAgentRunView>[1]) => {
		const el = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(el);
		const copied: string[] = [];
		renderAiAgentRunView(el, state, t => copied.push(t));
		return { el, copied };
	};

	test('UI-175: the Steps header icon copies the whole run; Copy answer sits in the answer box; no copy buttons in the Answer header', () => {
		const { el, copied } = render({ running: false, maxSteps: 200, trace: [], notices: [], record: rec, title: 'Coder' });
		try {
			assert.strictEqual(el.querySelector('.ai-agent-answer-box .acc-section-header button:not(.acc-output-format)'), null, 'no buttons in the Answer header');
			assert.strictEqual(el.querySelector('.ai-agent-copy-run'), null, 'the top copy-all is gone');
			const all = el.querySelector('details.ai-agent-steps > summary .ai-agent-copy-all-steps') as HTMLButtonElement;
			assert.strictEqual(all.textContent, '', 'the copy icon only');
			assert.strictEqual(all.getAttribute('aria-label'), 'Copy all steps');
			const answerCopy = el.querySelector('.ai-agent-answer-wrap > .ai-agent-copy-answer') as HTMLButtonElement;
			assert.ok(answerCopy, 'Copy answer inside the answer box');
			assert.strictEqual(answerCopy.getAttribute('aria-label'), 'Copy answer');
			assert.strictEqual(answerCopy.title, 'Copy answer');
			assert.strictEqual(el.querySelector('.ai-agent-answer')?.textContent, 'ANSWER-UI174', 'the answer text is unchanged');
			all.click();
			assert.ok(all.querySelector('.codicon-check'), 'the check icon');
			assert.ok(copied[0].startsWith('AI Agent "Coder": Succeeded'));
			assert.ok(copied[0].includes('\nAnswer:\nANSWER-UI174\n'));
			assert.ok(copied[0].includes('Step 1 · Used tool') && copied[0].includes('Step 190 · Used tool') && copied[0].endsWith(LAST));
			assert.strictEqual((el.querySelector('details.ai-agent-steps') as HTMLDetailsElement).open, false);
			answerCopy.click();
			assert.strictEqual(copied[1], 'ANSWER-UI174');
		} finally {
			el.remove();
		}
	});

	test('What the agent changed: 5 entries, then "Show all 190" / "Show fewer"', () => {
		const { el, copied } = render({ running: false, maxSteps: 200, trace: [], notices: [], record: rec });
		try {
			(el.querySelector('.ai-agent-changes > summary') as HTMLElement).click();
			const group = el.querySelector('.ai-agent-change-group[data-kind="command"]')!;
			const visible = () => [...group.querySelectorAll<HTMLElement>('.ai-agent-change')].filter(r => r.style.display !== 'none').length;
			assert.strictEqual(group.querySelectorAll('.ai-agent-change').length, 190);
			assert.strictEqual(visible(), 5);
			const more = group.querySelector('.ai-agent-changes-more') as HTMLButtonElement;
			assert.strictEqual(more.textContent, 'Show all 190');
			more.click();
			assert.strictEqual(visible(), 190);
			assert.strictEqual(more.textContent, 'Show fewer');
			(group.querySelectorAll('.ai-agent-copy-command')[189] as HTMLButtonElement).click();
			assert.deepStrictEqual(copied, ['echo 190'], 'per-row copy stays');
			more.click();
			assert.strictEqual(visible(), 5);
			// 5 or fewer: no button
			const small = render({ running: false, maxSteps: 200, trace: [], notices: [], record: { ...rec, changes: changes.slice(0, 5) } });
			assert.strictEqual(small.el.querySelector('.ai-agent-changes-more'), null);
			small.el.remove();
		} finally {
			el.remove();
		}
	});

	test('workflow node: Copy all steps reads the full-run file', async () => {
		const { el, copied } = render({ running: false, maxSteps: 200, trace: [], notices: [], record: compactAiAgentRecordForNode(rec), title: 'Node', loadFull: async () => ({ record: rec }) });
		try {
			(el.querySelector('.ai-agent-copy-all-steps') as HTMLButtonElement).click();
			await new Promise(r => setTimeout(r, 0));
			assert.ok(copied[0].endsWith(LAST), 'the full last result although the node keeps 1000 characters');
			assert.ok(copied[0].includes('\nAnswer:\nANSWER-UI174\n'));
		} finally {
			el.remove();
		}
	});
});
