/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { BAR_SINGLE_MAX, barRuns, IIntentStepEntry, IIntentTimeline } from '../../common/intentPlan.js';
import { renderIntentTimeline } from '../../browser/intentTimelineView.js';

/*
 * UI-207 (ANYAG-0996): the step bar beside "Steps (N)" never draws over its text: up to 13 steps one 10px block each,
 * more steps one fixed-width strip whose blocks are the runs of equal checks (sized by their length).
 */
suite('UI-207 step bar', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const cls = (i: number) => i % 9 === 4 ? 'intent-seg-part' : i % 23 === 7 ? 'intent-seg-bad' : 'intent-seg-ok';

	test('up to 13 steps: one block per step, in order', () => {
		for (const n of [1, 10, BAR_SINGLE_MAX]) {
			const segs = Array.from({ length: n }, (_, i) => cls(i));
			const r = barRuns(segs);
			assert.strictEqual(r.dense, false);
			assert.deepStrictEqual(r.runs.map(x => x.cls), segs);
			assert.ok(r.runs.every(x => x.n === 1));
		}
		// 13 blocks of 10px and 12 gaps of 2px fit the 160px bar
		assert.ok(BAR_SINGLE_MAX * 10 + (BAR_SINGLE_MAX - 1) * 2 <= 160);
	});

	test('more steps: runs of equal checks, in order, adding up to the step count', () => {
		for (const n of [14, 47, 200, 500]) {
			const segs = Array.from({ length: n }, (_, i) => cls(i));
			const r = barRuns(segs);
			assert.strictEqual(r.dense, true);
			assert.strictEqual(r.runs.reduce((a, x) => a + x.n, 0), n);
			assert.deepStrictEqual(r.runs.flatMap(x => Array(x.n).fill(x.cls)), segs);
			assert.ok(r.runs.every((x, i) => i === 0 || r.runs[i - 1].cls !== x.cls), 'neighbouring runs differ');
		}
		assert.deepStrictEqual(barRuns(Array(47).fill('intent-seg-ok')).runs, [{ cls: 'intent-seg-ok', n: 47 }]);
	});

	test('the rendered Steps row: a dense bar with the runs as blocks, the text after it', () => {
		const steps = 47;
		const entries: IIntentStepEntry[] = Array.from({ length: steps }, (_, i) => ({ k: 'step', item: 1, step: i, no: i + 1, tool: 'anyagent_get_ticket_data', state: 'ok', why: 'r', verdict: i % 9 === 4 ? 'partly' : 'met' }));
		const t: IIntentTimeline = { v: 1, items: [{ n: 1, title: 'Item 1', doneWhen: 'done', state: 'active' }], order: [1], entries, ended: true };
		const host = mainWindow.document.createElement('div');
		renderIntentTimeline(host, t, { stepText: () => undefined, write: () => { }, open: new Set<number>() });
		const bar = host.querySelector('.intent-steps .intent-lane-progress .intent-bar') as HTMLElement | null;
		assert.ok(bar, 'the Steps row has a bar');
		assert.ok(bar.classList.contains('intent-bar-dense'));
		assert.strictEqual(bar.dataset.segments, String(steps));
		const blocks = [...bar.querySelectorAll<HTMLElement>('.intent-seg')];
		assert.strictEqual(blocks.reduce((a, b) => a + Number(b.dataset.n), 0), steps);
		assert.ok(blocks.every(b => b.style.flexGrow === b.dataset.n));
		assert.strictEqual(bar.nextElementSibling?.classList.contains('intent-lane-text'), true);
	});
});
