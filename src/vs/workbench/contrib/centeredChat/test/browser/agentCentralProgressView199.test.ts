/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentCentralProgress } from '../../common/agentCentralProgress.js';
import { AgentCentralProgressView } from '../../browser/agentCentralProgressView.js';

/*
 * UI-199 (ANYAG-0954): when the answer ends, the step list folds into the summary line; its rows must be the finished
 * ones (the last row was left "running" without its note when the last redraw happened before the end), and no
 * "Running: …" stays in the status line. Opening the list shows the same rows as a saved answer.
 */
suite('UI-199 live step view after the end', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const call = { id: 'c1', name: 'anyagent_memory_write', args: {} };
	const rowsOf = (v: AgentCentralProgressView) => Array.from(v.element.getElementsByClassName('centered-chat-progress-row')).map(el => {
		const e = el as HTMLElement;
		return [e.dataset.state, e.getElementsByClassName('centered-chat-progress-label')[0]?.textContent, e.getElementsByClassName('centered-chat-progress-note')[0]?.textContent ?? ''];
	});

	test('the folded rows of a finished answer are the finished rows, equal to the saved answer\'s', () => {
		let t = 0;
		const p = new AgentCentralProgress(40, () => t);
		const v = new AgentCentralProgressView(p);
		p.handle({ kind: 'step_start', step: 1 });
		p.handle({ kind: 'tool_call', step: 1, call });
		v.update();
		assert.deepStrictEqual(rowsOf(v).at(-1), ['running', 'Saving a memory', '']);
		t += 200;
		p.handle({ kind: 'tool_result', step: 1, call, outcome: { text: '{}', note: 'Saved to This chat: n1.md' }, durationMs: 200 });
		p.handle({ kind: 'step_start', step: 2 });
		t += 100;
		p.finish();
		// only the end is drawn (no redraw between the last tool result and the end)
		v.update();
		const live = rowsOf(v);
		assert.deepStrictEqual(live[1], ['ok', 'Saving a memory', 'Saved to This chat: n1.md']);
		assert.ok(live.every(r => r[0] !== 'running'));
		assert.strictEqual(v.element.getElementsByClassName('centered-chat-progress-activity')[0].textContent, '');
		const saved = new AgentCentralProgressView(AgentCentralProgress.fromRecord(p.toRecord())!);
		assert.deepStrictEqual(rowsOf(saved), live);
		assert.strictEqual(saved.element.getElementsByClassName('centered-chat-progress-summary-text')[0].textContent, v.element.getElementsByClassName('centered-chat-progress-summary-text')[0].textContent);
	});
});
