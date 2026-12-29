/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { markedNotCheckedForWeb, withoutRunDetailsForWeb } from '../../../../anyagentWeb/common/anyagentWebAiAgent.js';
import { JobView } from '../../../browser/orchestration/jobView.js';
import { withAskedOfLog } from '../../../browser/orchestration/savedJob.js';
import { IAiAgentRunRecord } from '../../../common/aiAgentConfig.js';
import { aiAgentRunStatus, formatAiAgentLog } from '../../../common/aiAgentOutput.js';
import { RUN_LOG_FOLDER, runLogLineText } from '../../../common/aiAgentRunLog.js';
import { runShortfall, savedShortfall, thingsToLookAt } from '../../../common/deliveryState.js';
import { IIntentItem } from '../../../common/intentPlan.js';
import { askedCounts, AS_EVER, isNotChecked, NOTHING_ELSE } from '../../../common/orchestration/askedFor.js';
import { runOutcome } from '../../../common/orchestration/failureText.js';
import { jobEventLine } from '../../../common/orchestration/jobLog.js';
import { CaseResult, JobEventInput, JobStore, ONE_AI } from '../../../common/orchestration/jobModel.js';
import { jobPlainText, jobStateWords, jobSummaryLine, taskNow } from '../../../common/orchestration/jobText.js';
import { timelineOfJob } from '../../../common/orchestration/jobTimeline.js';

/** Of the points the user asked for, how each of its checks came out. */
type Points = readonly (readonly CaseResult[])[];
const points = (n: number, unseen: number): Points => Array.from({ length: n }, (_, i) => [i < unseen ? 'not_run' : 'pass']);

/* UI-257: when more than half of what the user asked for could not be checked, a run is "Not checked" (yellow), not "Done conditionally" (green). */
suite('UI-257 more than half of what was asked for is not checked', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/** A finished run of one AI. `own`: the checks of what nobody asks for. */
	function oneAi(asked: Points, own: readonly CaseResult[] = [], more: readonly JobEventInput[] = []) {
		const store = disposables.add(new JobStore('job1', 'The request', []));
		const all = [...asked.map((got, i) => ({ words: `Point ${i + 1}`, got })), ...own.map((got, i) => ({ words: [NOTHING_ELSE, AS_EVER][i], got: [got] }))];
		const add = (ev: JobEventInput) => store.add(ev);
		add({ e: 'start', id: 'job1', round: 1, request: 'The request', flow: ONE_AI });
		all.forEach(({ words }, i) => add({ e: 'req', id: `R${i + 1}`, title: words, quote: words, doneWhen: [words] }));
		add({ e: 'task', id: 'T1', title: 'The request', serves: all.map((_p, i) => `R${i + 1}`), output: 'change', doneWhen: [], size: 'large', by: 'plan' });
		add({ e: 'plan', task: 'T1', v: 1, by: 'program' });
		add({ e: 'step', id: 'T1/S1', title: 'The request', expected: ['It is done'] });
		add({ e: 'attempt', on: 'T1/S1', n: 1, start: 'first' });
		add({ e: 'checking', on: 'T1/S1', n: 1 });
		let n = 0;
		for (const { words, got } of all) {
			for (const g of got) {
				const id = `T1/S1/C${++n}`;
				add({ e: 'case', id, covers: words, what: `Check ${n}`, how: 'look', kind: 'new', by: 'verifier' });
				add({ e: 'got', on: 'T1/S1', n: 1, id, got: g });
			}
		}
		const results = all.flatMap(x => x.got);
		add({ e: 'step_state', id: 'T1/S1', state: results.every(g => g === 'pass') ? 'accepted' : 'unproven' });
		add({ e: 'task_state', task: 'T1', state: 'completed' });
		more.forEach(add);
		add({ e: 'end', state: results.includes('fail') ? 'not_done' : 'done' });
		return store;
	}

	/** Several tasks, one for each requirement; the first `unseen` could not be checked. */
	function split(all: number, unseen: number) {
		const store = disposables.add(new JobStore('job2', 'The request', []));
		const add = (...evs: JobEventInput[]) => evs.forEach(ev => store.add(ev));
		add({ e: 'start', id: 'job2', round: 1, request: 'The request' });
		for (let i = 1; i <= all; i++) {
			const on = `T${i}/S1`, isSeen = i > unseen;
			add({ e: 'req', id: `R${i}`, title: `Point ${i}`, quote: `Point ${i}`, doneWhen: ['x'] },
				{ e: 'task', id: `T${i}`, title: `Task ${i}`, serves: [`R${i}`], output: 'change', doneWhen: ['x'], size: 'small', by: 'plan' }, { e: 'plan', task: `T${i}`, v: 1, by: 'planner' },
				{ e: 'step', id: on, title: `Do ${i}`, expected: ['x'] }, { e: 'case', id: `${on}/C1`, covers: 'x', what: `Check ${i}`, how: 'look', kind: 'new', by: 'verifier' },
				{ e: 'attempt', on, n: 1, start: 'first' }, { e: 'checking', on, n: 1 }, { e: 'got', on, n: 1, id: `${on}/C1`, got: isSeen ? 'pass' : 'unclear' },
				{ e: 'step_state', id: on, state: isSeen ? 'accepted' : 'unproven' }, { e: 'task_state', task: `T${i}`, state: 'completed' }, { e: 'req_state', id: `R${i}`, state: 'met' });
		}
		add({ e: 'end', state: 'done' });
		return store;
	}

	const recordOf = (store: JobStore): IAiAgentRunRecord => ({
		stopReason: 'done', model: 'm', provider: 'p', steps: 1, toolCalls: 1, durationMs: 1000, lastExecuted: '2026-12-29T10:00:00.000Z', usage: { input: 1, output: 1, total: 2 }, output: 'It is done.', notices: [], trace: [], changes: [],
		intent: timelineOfJob(store.job), job: { id: store.job.id, log: 'agent_1.20261229-100000', tasks: 1, done: 1 }
	});

	/** What the head of the card, the buttons, the graph and the list say, with the colour of the head. */
	function shown(store: JobStore) {
		const host = mainWindow.document.createElement('div');
		const view = disposables.add(new JobView(host, { place: 'card', copy() { }, callText: () => undefined }));
		view.draw({ job: store.job, events: store.events, version: 1, running: false });
		const state = host.querySelector('.job-state'), icon = host.querySelector('.job-head .job-icon');
		return { state: state?.textContent, isGreen: !!icon?.classList.contains('job-tone-ok'), isYellow: !!icon?.classList.contains('job-tone-warn'), asked: view.askedNow };
	}

	test('exactly half stays green; one more than half, and all, is yellow; the first sentence has the same number', () => {
		const all: readonly (readonly [name: string, all: number, unseen: number, label: string])[] = [
			['one of many', 20, 1, 'Done conditionally'], ['less than half', 7, 3, 'Done conditionally'], ['exactly half', 4, 2, 'Done conditionally'], ['exactly half of two', 2, 1, 'Done conditionally'],
			['just more than half', 7, 4, 'Not checked'], ['just more than half of three', 3, 2, 'Not checked'], ['all', 5, 5, 'Not checked'], ['the only one', 1, 1, 'Not checked']
		];
		for (const [name, n, unseen, label] of all) {
			const store = oneAi(points(n, unseen)), { job } = store, rec = recordOf(store), status = aiAgentRunStatus(rec);
			assert.deepStrictEqual([askedCounts(job), rec.intent?.asked], [{ all: n, unseen }, { all: n, unseen }], name);
			assert.deepStrictEqual([status.label, jobStateWords(job).label, taskNow(job, job.tasks[0]).label], [label, label, label], name);
			assert.deepStrictEqual([status.state, !!status.conditional, !!status.notChecked], ['succeeded', label !== 'Not checked', label === 'Not checked'], name);
			assert.deepStrictEqual(shown(store), { state: label, isGreen: label !== 'Not checked', isYellow: label === 'Not checked', asked: { all: n, unseen } }, name);
			assert.strictEqual(runOutcome(job)!.head, n === 1 ? 'What you asked for could not be checked.' : `${unseen} of the ${n} things you asked for could not be checked.`, name);
			assert.ok(jobPlainText(job).includes(`[${label}]`) && formatAiAgentLog(rec, 'Agent').includes(label), name);
			// what is saved, and what a workflow gets, is as before; the things to look at too
			assert.deepStrictEqual([runShortfall(rec.intent), savedShortfall(status.label), thingsToLookAt(rec.intent).length > 0], ['Done conditionally', 'Done conditionally', true], name);
		}
		assert.strictEqual(aiAgentRunStatus(recordOf(oneAi(points(3, 0)))).label, 'Succeeded');
	});

	test('it counts what was asked for, not the checks, and not what nobody asked for', () => {
		// one point with ten checks that were not made, three points that are right
		assert.strictEqual(aiAgentRunStatus(recordOf(oneAi([Array.from({ length: 10 }, (): CaseResult => 'not_run'), ['pass'], ['pass'], ['pass']]))).label, 'Done conditionally');
		// a point of which only some checks are missing is not "not checked"; the first sentence names it all the same
		const some: readonly CaseResult[] = [...Array.from({ length: 9 }, (): CaseResult => 'pass'), 'not_run'], none = some.map((): CaseResult => 'not_run');
		const of = (n: number, got: readonly CaseResult[]): Points => Array.from({ length: 11 }, (_, i) => i < n ? got : ['pass']);
		const both: readonly (readonly [asked: Points, unseen: number, label: string, head: string])[] = [
			[[some], 0, 'Done conditionally', 'What you asked for could not be checked completely.'], [[none], 1, 'Not checked', 'What you asked for could not be checked.'],
			[of(6, some), 0, 'Done conditionally', '6 of the 11 things you asked for could not be checked completely.'], [of(6, none), 6, 'Not checked', '6 of the 11 things you asked for could not be checked.'],
			[[some, none, none, ['pass']], 2, 'Done conditionally', '3 of the 4 things you asked for could not be checked completely.']
		];
		for (const [asked, unseen, label, head] of both) {
			const store = oneAi(asked), rec = recordOf(store);
			assert.deepStrictEqual([rec.intent?.asked, aiAgentRunStatus(rec).label, jobStateWords(store.job).label, runOutcome(store.job)!.head], [{ all: asked.length, unseen }, label, label, head]);
		}
		// what every work is looked at for does not count
		const own = oneAi(points(2, 1), ['not_run', 'not_run']);
		assert.deepStrictEqual([askedCounts(own.job), jobStateWords(own.job).label], [{ all: 2, unseen: 1 }, 'Done conditionally']);
	});

	test('what is really wrong stays Failed', () => {
		const { job, events } = oneAi([['fail'], ['not_run'], ['not_run'], ['not_run']]);
		assert.deepStrictEqual([jobStateWords(job).label, taskNow(job, job.tasks[0]).label, timelineOfJob(job).asked], ['Goal not reached', 'Failed', { all: 4, unseen: 3 }]);
		assert.ok(events.length && runOutcome(job)!.head.startsWith('1 of the 4 things you asked for does not work, and 3 could not be checked.'), runOutcome(job)!.head);
		const failed: IAiAgentRunRecord = { ...recordOf(oneAi(points(3, 3))), stopReason: 'no_progress', goalNotReached: true, error: 'x' };
		assert.strictEqual(aiAgentRunStatus(failed).label, 'Goal not reached');
	});

	test('a job of several tasks: its tasks say the same as the whole; while it runs nothing is decided', () => {
		const half = split(4, 2).job, most = split(4, 3), all = most.job;
		assert.deepStrictEqual([jobStateWords(half).label, taskNow(half, half.tasks[0]).group, jobSummaryLine(half)], ['Done conditionally', 'conditional', '4 of 4 tasks done, 2 conditionally']);
		assert.deepStrictEqual([jobStateWords(all).label, taskNow(all, all.tasks[0]).group, taskNow(all, all.tasks[3]).group, jobSummaryLine(all)], ['Not checked', 'not_checked', 'completed', '1 of 4 tasks done, 3 not checked']);
		// (a check that could not be made beside others that passed: the requirements of that task are met, on the card too)
		const mixed = split(1, 1), on = 'T1/S1';
		for (const ev of [{ e: 'case', id: `${on}/C2`, covers: 'x', what: 'Check 2', how: 'look', kind: 'new', by: 'verifier' }, { e: 'got', on, n: 1, id: `${on}/C2`, got: 'pass' }] satisfies JobEventInput[]) {
			mixed.add(ev);
		}
		assert.deepStrictEqual([askedCounts(mixed.job), jobStateWords(mixed.job).label], [{ all: 1, unseen: 0 }, 'Done conditionally']);
		assert.deepStrictEqual([shown(most).isYellow, isNotChecked({ ...all, end: undefined })], [true, false]);
	});

	test('a run from before this change is shown the same way, from its log; the saved run stays as it was', async () => {
		const files = disposables.add(new FileService(new NullLogService()));
		disposables.add(files.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		for (const [unseen, label] of [[2, 'Done conditionally'], [3, 'Not checked']] as const) {
			const folder = URI.file(`/ws/T-${unseen}`), store = oneAi(points(4, unseen)), rec = recordOf(store);
			await files.writeFile(URI.joinPath(folder, ...RUN_LOG_FOLDER, `${rec.job!.log}.log.jsonl`), VSBuffer.fromString(store.events.map(ev => `${runLogLineText(jobEventLine(ev)!)}\n`).join('')));
			const { asked, ...intent } = rec.intent!, old = { ...rec, intent }, before = JSON.stringify(old);
			assert.ok(asked);
			const now = await withAskedOfLog(files, folder, old);
			assert.deepStrictEqual([aiAgentRunStatus(old).label, aiAgentRunStatus(now).label, JSON.stringify(old) === before], ['Done conditionally', label, true]);
			// the website gets what comes out of the rule, for a small ticket and for a large one
			const value = markedNotCheckedForWeb(JSON.stringify(old)), web = withoutRunDetailsForWeb({ self_defined_data: { agent: value } });
			assert.deepStrictEqual([typeof value, JSON.parse(value as string).intent.notChecked, JSON.stringify(web).includes('notChecked')], ['string', true, true]);
		}
		// (its log is gone: as before)
		const gone = { ...recordOf(oneAi(points(3, 3))) }, { asked: _asked, ...bare } = gone.intent!;
		assert.strictEqual(aiAgentRunStatus(await withAskedOfLog(files, URI.file('/ws/none'), { ...gone, intent: bare })).label, 'Done conditionally');
	});

	test('a run from before the agent engine has only its items', () => {
		const item = (n: number, state: IIntentItem['state']): IIntentItem => ({ n, title: `Item ${n}`, doneWhen: 'x', output: 'change', state, ...(state === 'unchecked' ? { unchecked: 'not run' } : {}) });
		const label = (...states: IIntentItem['state'][]) => aiAgentRunStatus({ stopReason: 'done', intent: { v: 1, items: states.map((s, i) => item(i + 1, s)), order: [], entries: [], ended: true } }).label;
		assert.deepStrictEqual([label('unchecked', 'done'), label('unchecked', 'unchecked', 'done'), label('done', 'done')], ['Done conditionally', 'Not checked', 'Succeeded']);
	});
});
