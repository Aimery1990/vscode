/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IAiAgentRunViewState, releaseAiAgentRunView, renderAiAgentRunView } from '../../../customModules/browser/aiAgentComponentView.js';
import { AiAgentProgressSaver, readInterruptedRun } from '../../browser/aiAgentProgressSaver.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { IIntentTimelineViewOptions, LAZY_FROM, renderIntentTimeline } from '../../browser/intentTimelineView.js';
import { drawGap, MIN_DRAW_GAP, ThrottledDraw } from '../../browser/liveDraw.js';
import { AgentEffort, IAgentLoopState } from '../../common/agentLoop.js';
import { IAiAgentTraceEntry } from '../../common/aiAgentConfig.js';
import { buildAiAgentProgress, ZERO_TOTALS } from '../../common/aiAgentProgress.js';
import { IAiAgentRunInProgress, interruptedRunOf, interruptedRunText, isRunInProgressFile, runInProgressPath } from '../../common/aiAgentRunInProgress.js';
import { IIntentStepEntry, IIntentTimeline } from '../../common/intentPlan.js';
import { FakeLlmTransport } from './fakeLlmTransport.js';

suite('CI-248: a long AI Agent run', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const element = (attach: boolean) => {
		const el = mainWindow.document.createElement('div');
		if (attach) {
			mainWindow.document.body.appendChild(el);
		}
		return el;
	};
	const options = (over: Partial<IIntentTimelineViewOptions> = {}): IIntentTimelineViewOptions => ({ stepText: i => `call ${i}`, write: () => { }, open: new Set<number>(), running: true, ...over });
	const timeline = (): IIntentTimeline => ({ v: 1, order: [2, 1], orderWhy: 'the second is short', items: [{ n: 1, title: 'Read', doneWhen: 'all read', state: 'open' }, { n: 2, title: 'Write', doneWhen: '', state: 'active' }], entries: [] });
	const step = (n: number, over: Partial<IIntentStepEntry> = {}): IIntentStepEntry => ({ k: 'step', item: 1, tool: 'read_file', step: n, no: n, act: `Read file ${n}`, state: 'ok', why: `because ${n}`, expect: 'the text', got: `${n} lines`, ...over });
	const random = (seed: number) => () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

	/** One change of a live timeline: a new step (alone, in a group, a change of approach), or an earlier one that gets its verdict. */
	const change = (t: IIntentTimeline, rnd: () => number) => {
		const steps = t.entries.filter((e): e is IIntentStepEntry => e.k === 'step');
		const last = steps[steps.length - 1];
		const what = rnd();
		if (what < 0.35 && last) {
			last.state = 'ok';
			last.got = 'done';
			last.verdict = rnd() < 0.7 ? 'met' : 'not';
			last.progress = { level: 'forward' as never, why: 'closer' };
			last.decision = { kind: 'continue', why: 'go on' };
		} else if (what < 0.45 && last) {
			last.wrong = { status: 'wrong', why: 'the wrong file' };
		} else if (what < 0.5) {
			t.entries.push({ k: 'replan', item: 1, approach: 'search first', why: 'nothing found' });
		} else if (what < 0.55) {
			t.items[1].state = 'done';
		} else {
			const no = (last?.no ?? 0) + 1;
			const same = rnd() < 0.5 && !!last;
			t.entries.push(step(no, { state: rnd() < 0.5 ? 'running' : 'ok', got: undefined, item: rnd() < 0.8 ? last?.item ?? 1 : 2, ...(same ? { same: true, group: last.group ?? last.no, why: undefined, item: last.item } : {}) }));
		}
	};

	test('timeline: drawn again with changes it is the same as drawn once', () => {
		for (const seed of [1, 2, 3, 4]) {
			const rnd = random(seed);
			const t = timeline();
			const live = element(false);
			const o = options();
			for (let i = 0; i < 150; i++) {
				change(t, rnd);
				renderIntentTimeline(live, t, o);
				if (i % 10 === 9) {
					const once = element(false);
					renderIntentTimeline(once, t, options());
					assert.strictEqual(live.innerHTML, once.innerHTML, `seed ${seed}, change ${i}`);
				}
			}
			t.ended = true;
			t.items[0].state = 'done';
			const closed = options({ running: false });
			renderIntentTimeline(live, t, closed);
			const once = element(false);
			renderIntentTimeline(once, t, options({ running: false }));
			assert.strictEqual(live.innerHTML, once.innerHTML, 'after the end');
		}
	});

	const runState = (trace: IAiAgentTraceEntry[], over: Partial<IAiAgentRunViewState> = {}): IAiAgentRunViewState => ({ running: true, maxSteps: 0, step: trace.length, toolCalls: trace.length, trace, notices: [], ...over });
	const entry = (n: number): IAiAgentTraceEntry => ({ step: n, kind: 'tool', tool: 'read_file', args: `{"path":"f${n}"}`, text: `text ${n}`, durationMs: 3 });

	test('run view: the same as drawn once; the rows and the answer text already there stay', () => {
		const live = element(false);
		const trace: IAiAgentTraceEntry[] = [];
		const t = timeline();
		let firstRow: Element | null = null;
		for (let n = 1; n <= 130; n++) {
			trace.push(entry(n));
			t.entries.push(step(n));
			const state = runState([...trace], { intent: t, streamingText: 'word '.repeat(n), notices: n > 50 ? ['a note'] : [], changes: n > 60 ? [{ kind: 'file_changed', id: '/w/a.txt', title: 'a.txt', target: '/w/a.txt', open: 'file', tool: 'write', diff: '+x' }] : [] });
			renderAiAgentRunView(live, state, () => { });
			if (n === 1) {
				(live.querySelector('.ai-agent-steps > summary') as HTMLElement).click();
			}
			firstRow ??= live.querySelector('.ai-agent-step');
			if (n % 26 === 0) {
				const once = element(false);
				renderAiAgentRunView(once, state, () => { });
				assert.strictEqual(once.querySelector('.ai-agent-step'), null, 'nothing is made for a closed list');
				(once.querySelector('.ai-agent-steps > summary') as HTMLElement).click();
				assert.strictEqual(live.innerHTML, once.innerHTML, `step ${n}`);
			}
		}
		assert.strictEqual(live.querySelector('.ai-agent-step'), firstRow, 'the first row is the same element');
		const rows = [...live.querySelectorAll('.ai-agent-step')];
		assert.strictEqual(rows.length, 130);
		assert.strictEqual(rows[LAZY_FROM - 1].lastElementChild?.childElementCount, 4, 'arguments and result are there');
		assert.strictEqual(rows[LAZY_FROM].lastElementChild?.childElementCount, 0, 'a later closed row gets them when it is opened');
		(rows[LAZY_FROM].firstElementChild as HTMLElement).click();
		assert.ok(rows[LAZY_FROM].lastElementChild?.textContent?.includes(`text ${LAZY_FROM + 1}`));
	});

	test('run view: a selection, the scroll position and an open diff stay while text and steps come in', () => {
		const el = element(true);
		try {
			const trace = [entry(1)];
			const changes = [{ kind: 'file_changed' as const, id: '/w/a.txt', title: 'a.txt', target: '/w/a.txt', open: 'file' as const, tool: 'write', diff: '--- a\n+++ b\n+new' }];
			renderAiAgentRunView(el, runState(trace, { streamingText: 'Hello world', changes }), () => { });
			el.querySelectorAll<HTMLElement>('.job-record > summary').forEach(s => s.click());
			const box = el.querySelector('.ai-agent-answer') as HTMLElement;
			box.style.cssText += 'height: 20px; overflow: auto; white-space: pre;';
			const range = mainWindow.document.createRange();
			range.setStart(box.firstChild!, 0);
			range.setEnd(box.firstChild!, 5);
			mainWindow.getSelection()!.removeAllRanges();
			mainWindow.getSelection()!.addRange(range);
			(el.querySelector('.ai-agent-show-diff') as HTMLElement).click();
			renderAiAgentRunView(el, runState([...trace, entry(2)], { streamingText: `Hello world${'\nline'.repeat(40)}`, changes }), () => { });
			box.scrollTop = 60;
			renderAiAgentRunView(el, runState([...trace, entry(2), entry(3)], { streamingText: `Hello world${'\nline'.repeat(50)}`, changes }), () => { });
			assert.strictEqual(mainWindow.getSelection()!.toString(), 'Hello');
			assert.strictEqual(el.querySelector('.ai-agent-answer'), box);
			assert.strictEqual(box.scrollTop, 60);
			assert.strictEqual(el.querySelector('.ai-agent-diff')?.textContent, '--- a+++ b+new');
			assert.strictEqual((el.querySelector('.ai-agent-diff') as HTMLElement).style.display, 'block');
			assert.strictEqual(el.querySelectorAll('.ai-agent-step').length, 3);
		} finally {
			mainWindow.getSelection()!.removeAllRanges();
			el.remove();
		}
	});

	test('run view: the request the run waits on is drawn once; what is typed in it stays', () => {
		const el = element(true);
		try {
			const permissionRequest = { id: 'r1', key: 'k', kind: 'permission' as const, sentence: 'May it?', action: 'Write a file', who: 'AI Agent "R"', args: {}, missing: 'files.write', tool: 'write', label: 'Write files' } as unknown as IAiAgentRunViewState['permissionRequest'];
			renderAiAgentRunView(el, runState([entry(1)], { permissionRequest }), () => { });
			const card = el.querySelector('.anyagent-permission-request') as HTMLElement;
			const input = mainWindow.document.createElement('input');
			card.appendChild(input);
			input.value = '12';
			input.focus();
			renderAiAgentRunView(el, runState([entry(1), entry(2)], { permissionRequest }), () => { });
			assert.strictEqual(el.querySelector('.anyagent-permission-request'), card);
			assert.strictEqual(card.querySelector('input')?.value, '12');
			renderAiAgentRunView(el, runState([entry(1), entry(2)]), () => { });
			assert.strictEqual(el.querySelector('.anyagent-permission-request'), null);
		} finally {
			el.remove();
		}
	});

	test('a step the user opened stays open when it changes; the head buttons open and close all', async () => {
		const el = element(true);
		try {
			const t = timeline();
			for (let n = 1; n <= 30; n++) {
				t.entries.push(step(n));
			}
			const o = options();
			renderIntentTimeline(el, t, o);
			const row = (i: number) => el.querySelector(`.intent-step[data-entry="${i}"]`) as HTMLDetailsElement;
			row(3).open = true;
			(t.entries[3] as IIntentStepEntry).verdict = 'met';
			const before = row(3);
			renderIntentTimeline(el, t, o); // before the browser told about the toggle
			assert.notStrictEqual(row(3), before);
			assert.strictEqual(row(3).open, true);
			assert.strictEqual(row(4).open, false);
			(el.querySelector('[data-action="expand"]') as HTMLElement).click();
			assert.ok([...el.querySelectorAll<HTMLDetailsElement>('.intent-step')].every(d => d.open));
			(el.querySelector('[data-action="collapse"]') as HTMLElement).click();
			assert.ok([...el.querySelectorAll<HTMLDetailsElement>('.intent-step')].every(d => !d.open));
			await timeout(0);
			renderIntentTimeline(el, t, o);
			assert.ok([...el.querySelectorAll<HTMLDetailsElement>('.intent-item')].every(d => !d.open), 'they stay so');
		} finally {
			el.remove();
		}
	});

	test('a long list is drawn in parts', async () => {
		const el = element(true);
		try {
			const t = timeline();
			for (let n = 1; n <= 400; n++) {
				t.entries.push(step(n));
			}
			renderIntentTimeline(el, t, options());
			const count = () => el.querySelectorAll('.intent-step').length;
			assert.ok(count() > 0 && count() < 200, String(count()));
			for (let i = 0; i < 100 && count() < 400; i++) {
				await timeout(20);
			}
			const once = element(false);
			renderIntentTimeline(once, t, options());
			assert.strictEqual(count(), 400);
			assert.strictEqual(el.innerHTML, once.innerHTML);
		} finally {
			el.remove();
		}
	});

	test('run view: a closed card lets go of its rows; a later frame draws nothing in it', async () => {
		const mount = element(true);
		try {
			const t = timeline();
			for (let i = 1; i <= 300; i++) {
				t.entries.push(step(i));
			}
			const state: IAiAgentRunViewState = { running: true, maxSteps: 0, step: 300, trace: [], notices: [], intent: t };
			renderAiAgentRunView(mount, state, () => { });
			assert.ok(mount.childElementCount > 0);
			releaseAiAgentRunView(mount);
			await timeout(80);
			assert.strictEqual(mount.childElementCount, 0);
			renderAiAgentRunView(mount, state, () => { });
			assert.strictEqual(mount.childElementCount, 1);
		} finally {
			mount.remove();
		}
	});

	test('ThrottledDraw: many requests are one drawing; none while hidden; none after dispose', async () => {
		const el = element(true);
		try {
			let draws = 0;
			const d = new ThrottledDraw(el, () => { draws++; });
			for (let i = 0; i < 500; i++) {
				d.request();
			}
			assert.strictEqual(draws, 0);
			await timeout(80);
			assert.strictEqual(draws, 1);
			for (let i = 0; i < 25; i++) {
				d.request();
				await timeout(10);
			}
			assert.ok(draws >= 2 && draws <= 6, String(draws));
			await timeout(MIN_DRAW_GAP + 60);
			const before = draws;
			el.style.display = 'none';
			d.request();
			await timeout(150);
			assert.strictEqual(draws, before, 'hidden');
			el.style.display = '';
			d.retry();
			await timeout(80);
			assert.strictEqual(draws, before + 1, 'visible again');
			d.request();
			d.dispose();
			await timeout(150);
			assert.strictEqual(draws, before + 1);
			assert.deepStrictEqual([drawGap(1), drawGap(40), drawGap(9999), drawGap(1, 0)], [MIN_DRAW_GAP, 400, 2000, 10]);
		} finally {
			el.remove();
		}
	});

	// ----- progress during the run

	const folder = URI.file('/ws/T-0001');
	const run = (steps: number, savedAt: string): IAiAgentRunInProgress => ({ version: 1, startedAt: '2026-12-23T10:00:00.000Z', savedAt, steps, toolCalls: steps, whatWasDone: '1. Read 1 file: a.', progress: buildAiAgentProgress({ loop: { recent: `step ${steps}` }, partialAnswer: '', whatWasDone: '1. Read 1 file: a.', rounds: 1, totals: { ...ZERO_TOTALS, steps } }) });

	test('progress: saved at once, then throttled; the newest state; gone after the result is saved', async () => {
		const store = new DisposableStore();
		try {
			const files = store.add(new FileService(new NullLogService()));
			store.add(files.registerProvider('file', store.add(new InMemoryFileSystemProvider())));
			let writes = 0;
			store.add(files.onDidRunOperation(e => { if (isRunInProgressFile(e.resource.path)) { writes++; } }));
			const saver = new AiAgentProgressSaver('/ws/T-0001#a', 'a', async () => folder, files, new NullLogService(), 300);
			const later = '2026-12-23T11:00:00.000Z';
			let made = 0;
			for (let n = 1; n <= 50; n++) {
				saver.stepDone(() => { made++; return run(n, later); });
				await timeout(10);
			}
			await timeout(1400);
			assert.ok(made >= 2 && made <= 5, `${made} of 50 steps made a copy`);
			const file = URI.joinPath(folder, ...runInProgressPath('a'));
			assert.strictEqual(JSON.parse((await files.readFile(file)).value.toString()).steps, 50, 'the newest step');
			assert.strictEqual(await readInterruptedRun(files, '/ws/T-0001#a', folder, 'a', undefined), undefined, 'the run goes on: not interrupted');
			// the window is gone: its lock too
			saver.release();
			await timeout(50);
			const found = await readInterruptedRun(files, '/ws/T-0001#a', folder, 'a', '2026-12-23T09:00:00.000Z');
			assert.strictEqual(found?.steps, 50);
			assert.ok(found.progress.text.includes('step 50'));
			assert.strictEqual(await readInterruptedRun(files, '/ws/T-0001#a', folder, 'a', '2026-12-23T12:00:00.000Z'), undefined, 'a result saved later wins');
			const before = writes;
			saver.stepDone(() => run(51, later));
			await timeout(400);
			assert.strictEqual(writes, before, 'nothing after the end');
			await saver.remove();
			assert.strictEqual(await files.exists(file), false);
		} finally {
			store.dispose();
		}
	});

	test('progress: a broken file is no run; the words; the file names', async () => {
		assert.strictEqual(interruptedRunOf('{"version":1', undefined), undefined);
		assert.strictEqual(interruptedRunOf('{}', undefined), undefined);
		assert.strictEqual(VSBuffer.fromString(JSON.stringify(run(1, 'x'))).byteLength > 0 && interruptedRunOf(JSON.stringify(run(1, 'x')), undefined), undefined);
		assert.match(interruptedRunText(run(7, '2026-12-23T11:00:00.000Z'), '2026-12-23 11:00:00', true), /^The last run was interrupted after step 7: .*Press Continue to go on from there, or Run to start over\. The answer below is from the run before it\.$/);
		assert.deepStrictEqual(runInProgressPath('ai agent/2'), ['.agents', 'ai_agent_runs', 'ai_agent_2.progress.json']);
		assert.ok(isRunInProgressFile('/w/T/.agents/ai_agent_runs/a.progress.json') && isRunInProgressFile('/w/T/.agents/ai_agent_runs/a.progress.json.tmp'));
		assert.ok(!isRunInProgressFile('/w/T/.agents/ai_agent_runs/n1-a.json') && !isRunInProgressFile('/w/T/.agents/ticket.md'));
	});

	test('engine: after each step the state holds what a run that stops now would leave', async () => {
		const states: IAgentLoopState[] = [];
		const transport = new FakeLlmTransport([{ tools: [{ name: 'read', args: { n: 1 } }] }, { tools: [{ name: 'read', args: { n: 2 } }] }, { text: 'Done.' }]);
		const result = await runAgentLoop(transport, { provider: { providerId: 'custom-openai', model: 'qwen3-coder', apiKey: 'sk-test-secret-1234567890', baseUrl: 'http://127.0.0.1:1/v1' }, systemPrompt: 'S', userMessage: 'Q', tools: [{ name: 'read', description: 'read', inputSchema: { type: 'object', properties: {} } }], effort: 'default' as AgentEffort, maxSteps: 10 }, {
			invokeTool: async c => ({ text: `result ${JSON.stringify(c.args)}` }),
			onStepDone: state => states.push(state())
		}, CancellationToken.None);
		assert.strictEqual(result.stopReason, 'done');
		assert.deepStrictEqual(states.map(s => [s.steps, s.toolCalls]), [[1, 1], [2, 2]]);
		assert.ok(states[0].progress.recent.includes('result {"n":1}') && !states[0].progress.recent.includes('"n":2'));
		assert.ok(states[1].progress.recent.includes('result {"n":2}'));
	});
});
