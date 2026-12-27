/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAiAgentRunViewState, renderAiAgentRunView } from '../../../customModules/browser/aiAgentComponentView.js';
import { allStepsCopyText, goToIntentStep, IIntentTimelineViewOptions, renderIntentTimeline, treeKey } from '../../browser/intentTimelineView.js';
import { linkOwnStepLines } from '../../browser/stepLinks.js';
import { IAiAgentTraceEntry } from '../../common/aiAgentConfig.js';
import { IIntentStepEntry, IIntentTimeline } from '../../common/intentPlan.js';
import { stepMentions } from '../../common/stepMentions.js';

suite('UI-208: all steps in one list, step numbers that go to the step', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const step = (n: number, over: Partial<IIntentStepEntry> = {}): IIntentStepEntry => ({ k: 'step', item: n % 2 + 1, tool: 'read_file', step: n, no: n, act: `Read file ${n}`, state: 'ok', why: `because ${n}`, expect: 'the text', got: `${n} lines`, ...over });
	const timeline = (count: number, over: (n: number) => Partial<IIntentStepEntry> = () => ({})): IIntentTimeline => ({ v: 1, order: [1, 2], items: [{ n: 1, title: 'Read', doneWhen: '', state: 'active' }, { n: 2, title: 'Write', doneWhen: '', state: 'open' }], entries: Array.from({ length: count }, (_, i) => step(i + 1, over(i + 1))) });
	const long = 'x'.repeat(50_000);
	const options = (over: Partial<IIntentTimelineViewOptions> = {}): IIntentTimelineViewOptions => ({ stepText: i => `call ${i + 1} ${long}`, write: () => { }, open: new Set<number>(), running: true, ...over });
	const press = (host: HTMLElement, action: string) => (host.querySelector(`[data-action="${action}"]`) as HTMLElement).click();
	const numbers = (host: HTMLElement) => [...host.querySelectorAll('.intent-step')].map(e => Number(e.getAttribute('data-no')));

	async function attached(run: (host: HTMLElement) => Promise<void> | void): Promise<void> {
		const host = mainWindow.document.createElement('div');
		host.style.cssText = 'height: 200px; overflow: auto;';
		mainWindow.document.body.appendChild(host);
		try {
			await run(host);
		} finally {
			host.remove();
		}
	}
	async function until(what: () => boolean): Promise<void> {
		for (let i = 0; i < 200 && !what(); i++) {
			await timeout(10);
		}
		assert.ok(what());
	}

	test('All steps: number order whatever the item (also a group), the same detail; the other buttons go back to the tree', () => {
		const host = mainWindow.document.createElement('div');
		const t = timeline(9, n => n >= 5 && n <= 7 ? { item: 1, group: 5, ...(n > 5 ? { same: true, why: undefined } : {}) } : {});
		const o = options();
		renderIntentTimeline(host, t, o);
		assert.notDeepStrictEqual(numbers(host), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
		const detail = host.querySelector('[data-no="2"] .intent-step-detail')?.innerHTML;
		press(host, 'all');
		assert.deepStrictEqual(numbers(host), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
		assert.strictEqual(host.querySelectorAll('.intent-group, .intent-final').length, 0);
		assert.strictEqual(host.querySelector('.intent-flat [data-no="2"] .intent-step-detail')?.innerHTML, detail);
		assert.strictEqual(host.querySelector('[data-action="all"]')?.getAttribute('aria-pressed'), 'true');
		// a new step of the live run is one new row, the others stay
		const first = host.querySelector('[data-no="1"]');
		t.entries.push(step(10));
		renderIntentTimeline(host, t, o);
		assert.deepStrictEqual([numbers(host).length, host.querySelector('[data-no="1"]') === first, host.querySelector('.intent-flat-head .intent-steps-title')?.textContent], [10, true, 'Steps (10)']);
		for (const back of ['conclusions', 'expand', 'collapse']) {
			press(host, 'all');
			press(host, back);
			assert.deepStrictEqual([host.querySelectorAll('.intent-flat').length, host.querySelectorAll('.intent-group').length, host.querySelector('[data-action="all"]')?.getAttribute('aria-pressed')], [0, 2, 'false'], back);
		}
	});

	test('one Copy: every step in order, in full, also the ones that came after it was drawn', async () => {
		const host = mainWindow.document.createElement('div');
		const t = timeline(3);
		let copied = '';
		const o = options({ write: x => { copied = x; }, open: new Set([treeKey.flat]) });
		renderIntentTimeline(host, t, o);
		const buttons = host.querySelectorAll('.intent-copy-all');
		assert.strictEqual(buttons.length, 1);
		assert.strictEqual(buttons[0].textContent, '');
		t.entries.push(step(4, { state: 'running' }));
		renderIntentTimeline(host, t, o);
		assert.strictEqual(host.querySelector('.intent-copy-all'), buttons[0]);
		(buttons[0] as HTMLElement).click();
		await timeout(0);
		assert.strictEqual(copied, allStepsCopyText(t, o.stepText));
		assert.deepStrictEqual([...copied.matchAll(/^--- Step (\d+) \(item \d\) ---$/gm)].map(m => Number(m[1])), [1, 2, 3, 4]);
		assert.strictEqual(copied.split(long).length - 1, 4, 'nothing cut');
	});

	test('step numbers in a text', () => {
		const of = (text: string) => stepMentions(text).map(m => [m.no, text.slice(m.start, m.end)]);
		assert.deepStrictEqual(of('Failed - done again in step 208: see steps 3-6'), [[208, 'step 208'], [3, 'steps 3']]);
		// allow-any-unicode-next-line
		assert.deepStrictEqual(of('步骤 178 失败，第 3 步完成'), [[178, '步骤 178'], [3, '第 3 步']]);
		assert.deepStrictEqual(of('stepper 3, footstep 4, step by step'), []);
	});

	test('a click goes to the step, opens it and shows it, in the tree and in the list; a far step of a long run too', () => attached(async host => {
		const t = timeline(260, n => n === 3 ? { state: 'failed', wrong: { status: 'wrong', why: 'no', failed: true, fixedIn: 250 } } : n === 252 || n === 253 ? { item: 1, group: 252 } : {});
		const o = options({ running: false });
		renderIntentTimeline(host, t, o);
		const link = () => host.querySelector('[data-no="3"] .intent-chain-wrong .intent-step-link') as HTMLElement;
		await until(() => !!link());
		assert.strictEqual(link().textContent, 'step 250');
		const shown = (no: number) => {
			const el = host.querySelector(`details[data-no="${no}"]`) as HTMLDetailsElement | null;
			const box = el?.firstElementChild?.getBoundingClientRect();
			const view = host.getBoundingClientRect();
			return !!el?.open && !!box && box.height > 0 && box.top >= view.top && box.bottom <= view.bottom;
		};
		link().click();
		await until(() => shown(250));
		assert.ok(host.querySelector('[data-no="250"]')?.closest('.intent-group'), 'in the tree');
		// a step shown inside a group
		assert.ok(goToIntentStep(host, 253));
		await until(() => shown(253));
		press(host, 'all');
		await until(() => numbers(host).length === 260);
		link().click();
		await until(() => shown(250));
		assert.ok(host.querySelector('[data-no="250"]')?.closest('.intent-flat'), 'in the list');
		assert.strictEqual(goToIntentStep(host, 999), false);
	}));

	test('the card: "All steps" stays chosen when its page is drawn anew; another card has its own view', () => {
		const t = timeline(4);
		const show = (viewKey: string) => {
			const host = mainWindow.document.createElement('div');
			renderAiAgentRunView(host, { running: true, step: 4, maxSteps: 0, notices: [], trace: [], intent: t, viewKey }, () => { });
			return host;
		};
		const flat = (host: HTMLElement) => !!host.querySelector('.intent-flat');
		const first = show('208-a');
		press(first, 'all');
		assert.deepStrictEqual([flat(first), flat(show('208-a')), flat(show('208-b'))], [true, true, false]);
		const again = show('208-a');
		press(again, 'collapse');
		assert.strictEqual(flat(show('208-a')), false);
	});

	test('the card: the "Not fixed" line of the answer and the notes are clickable, the AI\'s own "Step 1" is not; the view stays when the run ends', () => attached(async host => {
		const t = timeline(4);
		const trace: IAiAgentTraceEntry[] = [1, 2, 3, 4].map(n => ({ step: n, kind: 'tool', tool: 'read_file', args: '{}', text: `text ${n}` }));
		const state = (running: boolean): IAiAgentRunViewState => ({
			running, maxSteps: 0, step: 4, toolCalls: 4, trace, notices: ['It was done again in step 4'], intent: t,
			...(running ? {} : { record: { output: 'Step 1: open the app.\n\n**Not fixed:** step 2 (Edited a.ts) was wrong. It was not fixed.', trace, stopReason: 'done', steps: 4, toolCalls: 4, changes: [], notices: ['It was done again in step 4'], usage: { input: 1, output: 1, total: 2 }, durationMs: 1, model: 'm', lastExecuted: '', error: undefined, intent: t } as unknown as IAiAgentRunViewState['record'] })
		});
		renderAiAgentRunView(host, state(true), () => { });
		press(host, 'all');
		renderAiAgentRunView(host, state(false), () => { });
		assert.strictEqual(host.querySelectorAll('.intent-flat').length, 1);
		const answer = host.querySelector('.ai-agent-answer') as HTMLElement;
		assert.ok(answer.textContent?.startsWith('Step 1: open the app.\n\n**Not fixed:** step 2 (Edited'));
		assert.deepStrictEqual([...answer.querySelectorAll('.intent-step-link')].map(e => e.textContent), ['step 2']);
		(answer.querySelector('.intent-step-link') as HTMLElement).click();
		await until(() => (host.querySelector('details[data-no="2"]') as HTMLDetailsElement).open);
		(host.querySelector('.ai-agent-notes > summary') as HTMLElement).click();
		(host.querySelector('.ai-agent-notice .intent-step-link') as HTMLElement).click();
		await until(() => (host.querySelector('details[data-no="4"]') as HTMLDetailsElement).open);
	}));

	test('a drawn answer: only AnyAgent\'s own lines', () => {
		const host = mainWindow.document.createElement('div');
		const add = (tag: string, bold: string, text: string) => {
			const p = mainWindow.document.createElement(tag);
			const b = mainWindow.document.createElement('strong');
			b.textContent = bold;
			p.append(b, text);
			host.appendChild(p);
		};
		add('p', 'Step 1', ' and step 2 of the plan');
		add('p', 'Not done:', ' step 7 (Edited a.ts) failed');
		const went: number[] = [];
		linkOwnStepLines(host, { has: () => true, go: n => went.push(n) });
		const links = [...host.querySelectorAll('.intent-step-link')] as HTMLElement[];
		assert.deepStrictEqual(links.map(l => l.textContent), ['step 7']);
		links[0].click();
		assert.deepStrictEqual(went, [7]);
		assert.strictEqual(host.textContent, 'Step 1 and step 2 of the planNot done: step 7 (Edited a.ts) failed');
	});
});
