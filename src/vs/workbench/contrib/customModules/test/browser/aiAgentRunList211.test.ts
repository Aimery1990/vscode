/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAiAgentRunRecord } from '../../../aiAgent/common/aiAgentConfig.js';
import { IRunList, IRunListEntry } from '../../../aiAgent/common/aiAgentRunList.js';
import { IAiAgentRunViewState, renderAiAgentRunView } from '../../browser/aiAgentComponentView.js';
import { IRunListSource } from '../../browser/aiAgentRunListView.js';

/* UI-211 (ANYAG-1057): the arrow next to "Open run log" and the list of the card's runs. */
suite('UI-211 the list of runs on the AI Agent card', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const flush = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));
	const doc = mainWindow.document;
	const popup = () => doc.querySelector<HTMLElement>('.ai-agent-run-list');
	const rows = () => [...popup()!.querySelectorAll<HTMLElement>('.ai-agent-run-row')];
	const key = (name: string) => (doc.activeElement ?? doc.body).dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
	const record: IAiAgentRunRecord = { output: 'ok', trace: [], usage: { input: 1, output: 1, total: 2 }, stopReason: 'done', notices: [], lastExecuted: '2026-12-24T10:00:00.000Z', steps: 34, toolCalls: 40, durationMs: 5000, round: 2, allRounds: { steps: 724, toolCalls: 800, durationMs: 90000 } as never };
	const old: IRunListEntry = {
		id: 'a', started: '2026-12-23T10:00:00.000Z', state: 'done', steps: 724, ms: 90_000, rounds: [
			{ id: 'a:1', label: 'Round 2', started: '2026-12-23T11:00:00.000Z', state: 'done', steps: 34, ms: 5000 },
			{ id: 'a:earlier', label: 'Round 1', before: '2026-12-23T11:00:00.000Z', short: true, steps: 690 }]
	};
	const running = (steps: number): IRunListEntry => ({ id: 'b', started: '2026-12-24T10:00:00.000Z', state: 'running', steps, ms: 1000, rounds: [] });

	function card(list: () => IRunListEntry[], state: Partial<IAiAgentRunViewState> = {}) {
		const el = doc.body.appendChild(doc.createElement('div'));
		const opened: string[] = [];
		const runList: IRunListSource = { key: 'T-0001 agent_1', list: async (): Promise<IRunList> => ({ runs: list(), places: new Map() }), open: id => opened.push(id) };
		const draw = () => renderAiAgentRunView(el, { running: false, maxSteps: 0, trace: [], notices: [], record, openLog: () => opened.push('newest'), runList, ...state }, () => { });
		draw();
		return { el, opened, draw, arrow: () => el.querySelector<HTMLButtonElement>('.ai-agent-run-list-btn')!, dispose: () => { key('Escape'); el.remove(); } };
	}

	test('the button opens the newest record, the arrow the list; the steps line has all rounds', async () => {
		const c = card(() => [running(3), old]);
		try {
			assert.match(c.el.querySelector('.ai-agent-status-text')!.textContent!, /^34 steps this round, 690 in earlier rounds, 724 in total · 40 tool calls this round/);
			c.el.querySelector<HTMLButtonElement>('.ai-agent-open-log-btn')!.click();
			assert.deepStrictEqual(c.opened, ['newest']);
			c.arrow().click();
			assert.match(popup()!.textContent!, /Loading the runs/);
			await flush();
			assert.strictEqual(c.arrow().getAttribute('aria-expanded'), 'true');
			assert.deepStrictEqual(rows().map(r => r.getAttribute('data-run-id')), ['b', 'a', 'a:1', 'a:earlier']);
			assert.match(rows()[3].getAttribute('aria-label')!, /^Round 1, Before 2026-12-23 .*, 690 steps, Short record only$/);
			const box = popup()!.getBoundingClientRect();
			assert.ok(box.left >= 0 && box.top >= 0 && box.right <= mainWindow.innerWidth && box.bottom <= mainWindow.innerHeight);
			rows()[2].click();
			assert.deepStrictEqual([c.opened, popup()], [['newest', 'a:1'], null]);
		} finally {
			c.dispose();
		}
	});

	test('by keyboard; it stays, with its focus, while the card is drawn again; a second click on the arrow closes it', async () => {
		let steps = 3;
		const c = card(() => [running(steps), old]);
		try {
			c.arrow().click();
			await flush();
			assert.strictEqual(doc.activeElement, rows()[0]);
			key('ArrowDown'); key('ArrowDown');
			assert.strictEqual(doc.activeElement, rows()[2]);
			key('Home'); key('ArrowUp');
			assert.strictEqual(doc.activeElement, rows()[0]);
			key('End'); key('ArrowDown');
			assert.strictEqual(doc.activeElement, rows()[3]);
			const first = c.arrow();
			c.el.textContent = '';
			c.draw();
			assert.notStrictEqual(c.arrow(), first);
			steps = 9;
			await flush(2300);
			assert.match(rows()[0].textContent!, /9 steps/);
			assert.strictEqual(doc.activeElement, rows()[3]);
			const arrow = c.arrow();
			arrow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
			arrow.click();
			assert.strictEqual(popup(), null);
			arrow.click();
			await flush();
			key('Escape');
			assert.deepStrictEqual([popup(), doc.activeElement === arrow], [null, true]);
		} finally {
			c.dispose();
		}
	});

	test('a running continued run: the steps of the rounds before; no list where there is none', () => {
		const c = card(() => [], { running: true, step: 3, maxSteps: 10, earlierSteps: 690, startedAt: Date.now(), runList: undefined });
		try {
			assert.match(c.el.querySelector('.ai-agent-status-text')!.textContent!, /^Step 3 of 10 this round, 690 in earlier rounds, 693 in total/);
			assert.strictEqual(c.arrow(), null);
		} finally {
			c.dispose();
		}
	});
});
