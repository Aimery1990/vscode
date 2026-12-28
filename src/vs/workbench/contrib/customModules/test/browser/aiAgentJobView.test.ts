/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { aiAgentLiveRuns } from '../../../aiAgent/browser/aiAgentLiveRuns.js';
import { IAiAgentChange } from '../../../aiAgent/common/aiAgentChanges.js';
import { IJobTab, JobWindow } from '../../../aiAgent/browser/orchestration/jobEditor.js';
import { failedAiAgentRunRecord, IAiAgentRunRecord } from '../../../aiAgent/common/aiAgentConfig.js';
import { IAiAgentRunInProgress } from '../../../aiAgent/common/aiAgentRunInProgress.js';
import { RUN_LOG_FOLDER } from '../../../aiAgent/common/aiAgentRunLog.js';
import { timelineOfJob } from '../../../aiAgent/common/orchestration/jobTimeline.js';
import { bigJob, PlayedJob } from '../../../aiAgent/test/common/orchestration/jobSamples.js';
import { IAiAgentRunViewState, liveRunViewState, releaseAiAgentRunView, renderAiAgentRunView } from '../../browser/aiAgentComponentView.js';

/* AI-07: the run view of an AI Agent card (ticket page, node settings) for a run of the agent engine: its job in place of the timeline and the steps. */
suite('AI Agent run view: the job of a run', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const LOG = 'agent_1.20261225-090000';
	let tickets = 0;

	function card() {
		const files = store.add(new FileService(new NullLogService()));
		store.add(files.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		const tabs: IJobTab[] = [];
		const opened: string[] = [];
		const jobs = store.add(new JobWindow(files, undefined!, undefined!));
		jobs.openTab = tab => tabs.push(tab);
		jobs.openFile = path => opened.push(path);
		const folder = URI.file(`/ws/job-view/T-${++tickets}`);
		const el = mainWindow.document.createElement('div');
		mainWindow.document.body.append(el);
		store.add({ dispose: () => { releaseAiAgentRunView(el); el.remove(); } });
		const texts = (selector: string) => Array.from(el.querySelectorAll(selector)).map(e => (e.textContent ?? '').trim());
		return {
			el, folder, files, tabs, opened, texts, key: aiAgentLiveRuns.cardKey(folder.fsPath, 'agent_1'),
			writeLog: (job: PlayedJob) => files.writeFile(URI.joinPath(folder, ...RUN_LOG_FOLDER, `${LOG}.log.jsonl`), VSBuffer.fromString(job.text())),
			draw: (state: Partial<IAiAgentRunViewState>) => renderAiAgentRunView(el, { running: false, maxSteps: 0, trace: [], notices: [], title: 'Builder', ...state }, () => { }),
			click: (selector: string) => el.querySelector<HTMLElement>(selector)!.click(),
			/** What stands on the card, from top to bottom. */
			parts: () => Array.from(el.firstElementChild!.children).map(c => c.className.split(' ').at(-1))
		};
	}
	const played = () => store.add(bigJob());
	const record = (job: PlayedJob, more: Partial<IAiAgentRunRecord> = {}): IAiAgentRunRecord => ({
		...failedAiAgentRunRecord(''), stopReason: 'no_progress', error: 'The AI Agent could not finish everything.', output: 'What is there so far.\n\nNot done: T4 (step 3).', model: 'gpu-llm', lastExecuted: '2026-12-25T10:00:00.000Z',
		notices: ['The same change was made again in step 2.'], trace: [{ step: 1, kind: 'tool', tool: 'anyagent_read_file', args: '{}', text: 'result', durationMs: 5 }], toolCalls: 12, intent: timelineOfJob(job.job),
		job: { id: 'job-1', tasks: 7, done: 4, log: LOG }, ...more
	});
	const LEFT = (words: string) => `The log of this run is not there any more, so only this short overview is left${words}. The tests and the decisions were in the log.`;

	test('live: the answer, then the job; at the end the same view, and what the user typed is still there', () => {
		const { el, key, draw, parts, texts } = card();
		const job = played();
		const live = aiAgentLiveRuns.start(key, 0, store.add(new CancellationTokenSource()));
		live.job = job.store;
		live.intent = timelineOfJob(job.job);
		live.trace.push({ step: 1, kind: 'tool', tool: 'anyagent_read_file', args: '{}', text: 'result', durationMs: 5 });
		draw({ ...liveRunViewState(live), viewKey: key });
		assert.deepStrictEqual([parts(), texts('.job-question .acc-btn')], [['ai-agent-answer-box', 'ai-agent-job', 'ai-agent-changes', 'ai-agent-all-steps'], ['Answer and continue']]);
		const view = el.querySelector('.job-view');
		const field = el.querySelector<HTMLTextAreaElement>('.job-answer')!;
		field.value = 'The one in';
		field.dispatchEvent(new Event('input'));
		field.focus();
		aiAgentLiveRuns.finish(key, record(job, { progress: { version: 1, rounds: 1, text: 'x', totals: { steps: 1, toolCalls: 1, input: 1, output: 1, cached: 0, durationMs: 1 }, savedAt: '2026-12-25T10:00:00.000Z', job: { id: 'job-1', log: LOG } } }));
		for (let i = 0; i < 2; i++) {
			draw({ record: live.result, viewKey: key });
		}
		assert.deepStrictEqual([parts(), el.querySelector('.job-view') === view, el.querySelector('.job-answer') === field, field.value, mainWindow.document.activeElement === field],
			[['ai-agent-answer-box', 'ai-agent-job', 'ai-agent-notes', 'ai-agent-changes', 'ai-agent-all-steps'], true, true, 'The one in', true]);
	});

	test('after a restart: the log is read, nothing that would be pushed down is drawn before; step numbers go to the call', async () => {
		const { el, key, draw, parts, texts, writeLog, tabs, click, folder } = card();
		const job = played();
		await writeLog(job);
		draw({ record: record(job), viewKey: key });
		assert.deepStrictEqual([parts(), texts('.ai-agent-job-note')], [['ai-agent-answer-box', 'ai-agent-job-note'], ['Reading the run log...']]);
		await timeout(20);
		assert.deepStrictEqual([parts(), texts('.job-state'), texts('.ai-agent-job-note'), el.querySelectorAll('.ai-agent-intent, .ai-agent-steps').length], [['ai-agent-answer-box', 'ai-agent-job', 'ai-agent-notes', 'ai-agent-changes', 'ai-agent-all-steps'], ['Goal not reached'], [], 0]);
		// UI-249: the error above says why
		assert.deepStrictEqual([el.querySelectorAll('.ai-agent-error').length, el.querySelectorAll('.job-end-why').length], [1, 0]);
		click('.ai-agent-notes > summary');
		click('.ai-agent-notice .intent-step-link');
		assert.deepStrictEqual(Array.from(el.querySelectorAll<HTMLElement>('.job-target')).map(t => t.dataset.no), ['2']);
		click('.job-open-tab .acc-link');
		await timeout(0);
		assert.deepStrictEqual(tabs.map(t => ({ ...t, folder: t.folder.toString() })), [{ id: 'job-1', folder: folder.toString(), log: LOG, title: 'Builder', card: undefined }]);
		// (nothing was saved to go on from: the question, but no field)
		assert.deepStrictEqual([texts('.job-question-who'), el.querySelectorAll('.job-answer').length], [['T2 Show the weather on the page waits for your answer'], 0]);
	});

	test('the log is gone: one line says so, and the short timeline and the steps are shown', async () => {
		const { key, draw, parts, texts } = card();
		draw({ record: record(played()), viewKey: key });
		await timeout(20);
		assert.deepStrictEqual([parts(), texts('.ai-agent-job-note')], [['ai-agent-answer-box', 'ai-agent-job-note', 'ai-agent-intent', 'ai-agent-notes', 'ai-agent-changes', 'ai-agent-steps'], [LEFT('')]]);
		// (nothing else says how much was done)
		draw({ record: record(played(), { intent: undefined }), viewKey: key });
		assert.deepStrictEqual(texts('.ai-agent-job-note'), [LEFT(': 4 of 7 tasks were done')]);
	});

	test('UI-223: "All steps" and "What the agent changed" at the bottom, closed and empty until they are opened; what is open stays open', () => {
		const { el, key, draw, texts, click } = card();
		const job = played();
		const live = aiAgentLiveRuns.start(key, 0, store.add(new CancellationTokenSource()));
		live.job = job.store;
		const change: IAiAgentChange = { kind: 'command', id: 'c1', title: 'npm test', target: '/ws', exitCode: 0, what: 'succeeded', open: 'command', tool: 'anyagent_run_command' };
		live.changes = [change];
		const show = () => draw({ ...liveRunViewState(live), viewKey: key });
		const now = () => [...texts('.ai-agent-changes > summary .job-title, .job-all-calls > summary .job-title'), el.querySelectorAll('.ai-agent-change').length, el.querySelectorAll('.job-all-calls .job-call').length];
		show();
		const calls = new Set(job.events.flatMap(e => e.e === 'action' ? [e.no] : [])).size;
		assert.deepStrictEqual([now(), el.querySelectorAll('.ai-agent-job .job-all-calls').length], [['What the agent changed (1)', `All steps (${calls})`, 0, 0], 0]);
		click('.ai-agent-changes > summary');
		click('.job-all-calls > summary');
		live.changes = [change, { ...change, id: 'c2' }];
		show();
		assert.deepStrictEqual(now(), ['What the agent changed (2)', `All steps (${calls})`, 2, calls]);
		const numbers = Array.from(el.querySelectorAll<HTMLElement>('.job-all-calls .job-call')).map(c => Number(c.dataset.no));
		assert.deepStrictEqual(numbers, [...numbers].sort((a, b) => a - b), 'from the first to the last');
		aiAgentLiveRuns.finish(key, record(job, { changes: live.changes }));
		draw({ record: live.result, viewKey: key });
		assert.deepStrictEqual(now(), ['What the agent changed (2)', `All steps (${calls})`, 2, calls], 'the end of the run closes nothing');
		click('.ai-agent-changes > summary');
		assert.strictEqual(el.querySelectorAll('.ai-agent-change').length, 0);
	});

	test('UI-239: the notes are one closed record; its title has the colour of the most important note, also while it runs; what is open stays open', () => {
		const { el, key, draw, texts, click } = card();
		const live = aiAgentLiveRuns.start(key, 0, store.add(new CancellationTokenSource()));
		const show = () => draw({ ...liveRunViewState(live), viewKey: key });
		const now = () => [...texts('.ai-agent-notes > summary .job-title'), el.querySelector<HTMLElement>('.ai-agent-notes')?.dataset.tone, el.querySelectorAll('.ai-agent-note-line').length];
		show();
		assert.deepStrictEqual(now(), [undefined, 0], 'nothing to say: no record');
		live.usedSettings = 'This run uses A / b.';
		live.notices.push('T2 waits for T1, because both change a.ts');
		show();
		assert.deepStrictEqual(now(), ['Notes (2)', 'info', 0]);
		live.notices.push('b.txt was there before, and it changed. Look whether you want that.');
		show();
		assert.deepStrictEqual(now(), ['Notes (3)', 'warning', 0]);
		click('.ai-agent-notes > summary');
		const lines = () => Array.from(el.querySelectorAll<HTMLElement>('.ai-agent-notes .ai-agent-note-line')).map(l => l.dataset.tone);
		assert.deepStrictEqual(lines(), ['info', 'info', 'warning']);
		const { usedSettings, notices } = live;
		aiAgentLiveRuns.finish(key, record(played(), { usedSettings, notices: notices.slice(0, 1), job: undefined }));
		draw({ record: live.result, viewKey: key });
		assert.deepStrictEqual([now(), lines()], [['Notes (2)', 'info', 2], ['info', 'info']]);
		click('.ai-agent-notes > summary');
		assert.deepStrictEqual(now(), ['Notes (2)', 'info', 0]);
	});

	test('a run from before the agent engine looks as before', () => {
		const { key, draw, parts } = card();
		draw({ record: record(played(), { job: undefined }), viewKey: key });
		assert.deepStrictEqual(parts(), ['ai-agent-answer-box', 'ai-agent-intent', 'ai-agent-notes', 'ai-agent-changes', 'ai-agent-steps']);
	});

	test('a workflow node: the log is in the folder of the workflow; files open in the window', async () => {
		const { draw, parts, writeLog, folder, click, opened, el } = card();
		const job = played();
		await writeLog(job);
		draw({ record: record(job), logFolder: folder });
		await timeout(20);
		assert.deepStrictEqual([parts(), el.querySelector<HTMLElement>('.job-view')!.dataset.place], [['ai-agent-answer-box', 'ai-agent-job', 'ai-agent-notes', 'ai-agent-changes', 'ai-agent-all-steps'], 'node']);
		click('.job-kind[data-kind="tasks"] > summary');
		click('.job-task[data-task="T3"] > summary');
		click('.job-task[data-task="T3"] .job-file .acc-link');
		assert.deepStrictEqual(opened, ['src/days.js']);
	});

	test('a run that was cut off: its own job, not the one of the run before', async () => {
		const { key, draw, parts, texts, writeLog, click, tabs } = card();
		await writeLog(played());
		const interrupted: IAiAgentRunInProgress = {
			version: 1, startedAt: '', savedAt: '2026-12-25T11:00:00.000Z', steps: 3, toolCalls: 2, whatWasDone: '1. Something',
			progress: { version: 1, rounds: 1, text: 'x', totals: { steps: 1, toolCalls: 1, input: 1, output: 1, cached: 0, durationMs: 1 }, savedAt: '2026-12-25T11:00:00.000Z', job: { id: 'job-1', log: LOG } }
		};
		draw({ interrupted, viewKey: key });
		await timeout(20);
		click('.job-open-tab .acc-link');
		await timeout(0);
		assert.deepStrictEqual([parts(), texts('.ai-agent-interrupted summary'), texts('.job-question .acc-btn'), tabs.map(t => t.card)], [['ai-agent-interrupted', 'ai-agent-answer-box', 'ai-agent-job'], [], ['Answer and continue'], ['agent_1']]);
	});
});
