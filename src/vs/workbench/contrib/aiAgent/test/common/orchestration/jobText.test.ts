/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { formatAbsoluteRunTime, formatClockTime } from '../../../../workflowsManager/common/ticketRunHistory.js';
import { applyJobEvent, AttemptStart, BlockedKind, BlockerKind, CaseHow, CaseResult, Decision, FailureCause, IJob, IJobCase, IJobNeed, IJudgment, JobEnd, JobEvent, JobEventInput, JobEventKind, JobPhase, JudgedBy, newJob, ProgressClass, ReportBy, RequirementState, SECOND_ROUND, stepOf, taskOf, TaskState } from '../../../common/orchestration/jobModel.js';
import { caseBeforeWords, caseHowWords, changedNames, decisionWords, fitTasks, historyLine, IStepField, jobPlainText, jobStateWords, jobSummaryLine, needStateWords, needWords, notChecked, notPassed, openPoints, progressWords, questionLines, requirementWords, stateLine, stepFields, stepName, taskNow, taskStateWords, uncheckedPoints, useLines, withNames } from '../../../common/orchestration/jobText.js';
import { bigJob, PlayedJob, secondRound, smallJob } from './jobSamples.js';

/** What `of` gives for each word of a type (a word that is missing in `words` is a compile error). */
const each = <T extends string, R>(words: Readonly<Record<T, string>>, of: (word: T) => R) => Object.fromEntries((Object.keys(words) as T[]).map(w => [w, of(w)]));

const LABELS = ['Reason', 'Step', 'Expected', 'Action', 'Result', 'Check', 'Progress', 'Decision'];
/** "Check: 1 of 2 tests passed | Passed: ...", a field without a content as "Check (No tests yet)". */
const shown = (f: IStepField) => f.none !== undefined ? `${f.label} (${f.none})` : [`${f.label}: ${f.text ?? ''}`.trimEnd(), ...f.lines ?? []].join(' | ');

suite('Agent engine: the words about a job', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const big = () => store.add(bigJob());

	/** A job of `tasks` tasks; the first one has a plan of `steps` steps, each with one test. */
	function begun(tasks = 1, steps = 1): PlayedJob {
		const j = store.add(new PlayedJob('Do it'));
		for (let i = 1; i <= tasks; i++) {
			j.add({ e: 'task', id: `T${i}`, title: `Task ${'ABC'[i - 1]}`, why: 'So', serves: ['R1'], output: 'change', doneWhen: ['it is there'], size: 'small', by: 'plan' });
		}
		j.add({ e: 'plan', task: 'T1', v: 1, by: 'planner' });
		for (let i = 1; i <= steps; i++) {
			j.add({ e: 'step', id: `T1/S${i}`, title: `Do ${i}`, why: `Reason ${i}`, expected: [`${i} is there`] },
				{ e: 'case', id: `T1/S${i}/C1`, covers: `${i} is there`, what: `File ${i} is there`, how: 'file', kind: 'new', file: `${i}.txt`, by: 'verifier' });
		}
		return j;
	}
	const step = (j: { readonly job: IJob }, id = 'T1/S1') => stepOf(j.job, id)!;
	const fields = (j: { readonly job: IJob }, id = 'T1/S1') => stepFields(j.job, step(j, id)).map(shown);
	/** The last five fields: what changes while the step is worked on. */
	const work = (j: { readonly job: IJob }, id = 'T1/S1') => fields(j, id).slice(3);

	// ----- names -----

	test('every state, decision, result and cause has its words', () => {
		const task = (state: TaskState, stateWhy?: string) => taskStateWords({ ...taskOf(begun().job, 'T1')!, state, stateWhy });
		const states: Record<TaskState, string> = { draft: 'Planned', analyzing: 'Analyzing', blocked: 'Waiting', ready: 'Ready', queued: 'In line', running: 'Running', completed: 'Done', failed: 'Failed', cancelled: 'Cancelled' };
		assert.deepStrictEqual(each(states, s => task(s).label), states);
		assert.deepStrictEqual([task('cancelled', 'Not needed: it is small'), task('failed', 'No server'), task('running', ' ')], [{ label: 'Not needed', why: 'it is small' }, { label: 'Failed', why: 'No server' }, { label: 'Running' }]);

		const judged = (o: Partial<IJudgment>): IJudgment => ({ by: 'judge', progress: 'none', decision: 'retry', why: '', causes: [], evidence: [], at: '', ...o });
		const decisions: Record<Decision, string> = { continue: 'Go on', retry: 'Try again', revise: 'Correct the step', replan: 'New plan', block: 'Wait', abort: 'Give up' };
		assert.deepStrictEqual(each(decisions, decision => decisionWords(judged({ decision })).label), decisions);
		assert.strictEqual(decisionWords(judged({ decision: 'revise', causes: ['verifier'] })).label, 'Correct the test');
		const by: Record<JudgedBy, string> = { rule: 'Decided by rule', judge: 'Decided by the Judge', program: 'Decided by the program' };
		assert.deepStrictEqual(each(by, b => decisionWords(judged({ by: b })).by), by);
		const progress: Record<ProgressClass, string> = { progress: 'Good progress', partial: 'Some progress', none: 'No progress', stagnation: 'No progress, again', regression: 'Something that worked is broken now', blocked: 'Cannot go on' };
		assert.deepStrictEqual(each(progress, progressWords), progress);

		const wanted: Record<RequirementState, string> = { open: 'Open', met: 'Met', partly: 'Partly met', not_met: 'Not met', dropped: 'No longer wanted' };
		assert.deepStrictEqual(each(wanted, state => requirementWords({ id: 'R1', title: '', doneWhen: [], state }).label), wanted);
		assert.deepStrictEqual(requirementWords({ id: 'R1', title: '', doneWhen: [], state: 'partly', why: 'T1 was not finished', missing: 'the page' }), { label: 'Partly met', why: 'T1 was not finished. Missing: the page.' });

		const job = newJob('j', '', 'Do it');
		const phases: Record<JobPhase, string> = { planning: 'Planning', working: 'Working', accepting: 'Final check', writing: 'Writing the answer', ended: 'Ended' };
		assert.deepStrictEqual(each(phases, phase => jobStateWords({ ...job, phase }).label), phases);
		const ends: Record<JobEnd, string> = { done: 'Done', not_done: 'Goal not reached', stopped: 'Stopped', error: 'Failed' };
		assert.deepStrictEqual(each(ends, state => jobStateWords({ ...job, end: { state, at: '', why: 'So' } })), each(ends, s => ({ label: ends[s], why: 'So' })));
	});

	test('UI-226: every kind of waiting says what for; tried without success is not like not begun', () => {
		const j = begun(6);
		const now = (id: string) => { const { group, label, second, asks } = taskNow(j.job, taskOf(j.job, id)!); return [group, label, ...(second ? [second] : []), ...(asks ? ['asks'] : [])]; };
		const detail = (id: string) => taskNow(j.job, taskOf(j.job, id)!).detail;
		const state = (task: string, s: TaskState, why?: string) => j.add({ e: 'task_state', task, state: s, ...(why ? { why } : {}) });
		const need = (task: string, on: string, kind: 'data' | 'logical' | 'completion' = 'completion') => j.add({ e: 'need', task, on, kind, state: 'open' });
		// T2 needs what is not done yet, T4 only the same file
		need('T2', 'T1');
		need('T2', 'T3');
		state('T2', 'blocked', 'Waits for T1 and T3');
		assert.deepStrictEqual(now('T2'), ['blocked', 'Waiting for T1, T3']);
		// T1 is set aside after two tries: it is tried again when what goes on by itself is done
		state('T1', 'running');
		j.attempt('T1/S1', 1, { report: 'x', got: { 1: ['fail', 'no file'] }, judge: ['judge', 'none', 'retry', 'nothing there'] });
		j.attempt('T1/S1', 2, { report: 'x', got: { 1: ['fail', 'still no file'] }, judge: ['judge', 'none', 'block', 'it does not work'] });
		j.add({ e: 'blocker', task: 'T1', kind: 'aside', what: 'it does not work' });
		state('T1', 'blocked', 'it does not work');
		assert.deepStrictEqual([now('T1'), now('T2')], [['retry', 'Retry later', 'Tried 2 times \u00b7 after T3, T4, T5, T6'], ['blocked', 'Waiting for T1, T3']]);
		assert.strictEqual(detail('T1'), 'It is tried again in another way when T3, T4, T5 and T6 have ended.');
		assert.deepStrictEqual([notPassed(j.job, taskOf(j.job, 'T1')!), jobSummaryLine(j.job)], [['File 1 is there: still no file.'], '0 of 6 tasks done, 1 waiting, 1 retry later, 4 planned']);
		// the user
		j.add({ e: 'question', id: 'Q1', question: 'Which red?', task: 'T3' }, { e: 'blocker', task: 'T3', kind: 'user', what: 'Which red?', question: 'Q1' });
		state('T3', 'blocked', 'Which red?');
		assert.deepStrictEqual([now('T3'), now('T1')[2]], [['blocked', 'Waiting for your answer', 'asks'], 'Tried 2 times \u00b7 after T4, T5, T6']);
		assert.strictEqual(detail('T3'), 'Which red?');
		// the second round, and given up
		j.add({ e: 'unblocked', task: 'T1', why: SECOND_ROUND });
		state('T1', 'running');
		assert.deepStrictEqual(now('T1'), ['running', 'Running', 'Second round']);
		j.attempt('T1/S1', 3, { report: 'x', got: { 1: ['fail', 'never'] }, judge: ['judge', 'none', 'block', 'no way'] });
		j.add({ e: 'blocker', task: 'T1', kind: 'aside', what: 'no way' });
		state('T1', 'blocked', 'no way');
		assert.deepStrictEqual([now('T1'), now('T2')], [['failed', 'Failed \u00b7 tried 3 times'], ['blocked', 'Waiting for T1, T3']]);
		assert.strictEqual(detail('T2'), 'It is not done in this run: it needs T1, which was not finished.');
		// the engine writes that at the end
		state('T1', 'failed', 'no way');
		state('T2', 'failed', 'Needs T1, which was not finished');
		assert.deepStrictEqual([now('T1')[1], now('T2')], ['Failed \u00b7 tried 3 times', ['not_done', 'Not done']]);
		assert.deepStrictEqual([detail('T1'), detail('T2')], ['no way', 'It is not done in this run: it needs T1, which was not finished.']);
	});

	test('UI-226: a free place, the same file, a part, many tasks', () => {
		const j = begun(1);
		const task = (id: string, changes: string[]) => j.add({ e: 'task', id, title: id, why: 'So', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan', changes });
		const now = (id: string) => taskNow(j.job, taskOf(j.job, id)!);
		const label = (id: string) => now(id).label;
		['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8'].forEach((id, i) => task(id, [i < 2 ? 'a.ts' : `${id}.ts`]));
		j.add({ e: 'task_state', task: 'T2', state: 'running' }, { e: 'task_state', task: 'T3', state: 'queued', why: 'Waits for T2, which also changes a.ts' }, { e: 'task_state', task: 'T4', state: 'queued', why: 'Waits for its turn' });
		assert.deepStrictEqual([label('T3'), label('T4')], ['Waiting for T2', 'In line']);
		assert.strictEqual(now('T3').detail, 'T2 changes the same file.');
		j.add({ e: 'need', task: 'T3', on: 'T2', kind: 'logical', state: 'open' }, { e: 'task_state', task: 'T3', state: 'blocked', why: 'Waits for T2 (it also changes a.ts)' });
		for (const on of ['T2', 'T3', 'T4', 'T5', 'T6', 'T7']) { j.add({ e: 'need', task: 'T8', on, kind: 'completion', state: 'open' }); }
		j.add({ e: 'task_state', task: 'T8', state: 'blocked' });
		assert.deepStrictEqual([label('T3'), label('T8')], ['Waiting for T2', 'Waiting for T2, T3, T4, T5, T6, T7']);
		assert.deepStrictEqual([27, 200, 5].map(max => fitTasks(label('T8'), max)), ['Waiting for T2, T3, T4...', label('T8'), 'Waiting for T2...'], 'never half of a name');
		assert.strictEqual(fitTasks('Running, 10 of 12 parts done', 27), 'Running, 10 of 12 parts done', 'only names of tasks are left out');
	});

	test('how a test looks at the work, and what it gave before', () => {
		const c: IJobCase = { id: 'T1/S1/C1', covers: '', what: '', how: 'command', kind: 'new', by: 'verifier', at: '' };
		const how: Record<CaseHow, string> = { command: 'command: npm test', file: 'a.ts has "x"', look: 'the Verifier looks at it', answer: 'the Verifier reads the answer', auto: 'checked by AnyAgent' };
		assert.deepStrictEqual(each(how, h => caseHowWords({ ...c, how: h, command: 'npm test', file: 'a.ts', contains: 'x' })), how);
		assert.deepStrictEqual([caseHowWords({ ...c, how: 'file', file: 'a.ts' }), caseHowWords({ ...c, how: 'file' }), caseHowWords(c)], ['a.ts is there', 'a file that is not in the record', 'a command that is not in the record']);
		const before = (kind: 'new' | 'still') => (got: CaseResult) => caseBeforeWords({ ...c, kind, before: { got, why: 'no\nserver' } });
		const now: Record<CaseResult, string> = { pass: 'passed before the work already, so it only shows that this still works', fail: 'failed before the work, as it should', unclear: 'could not be tried before the work: no server', not_run: 'could not be tried before the work: no server' };
		assert.deepStrictEqual(each(now, before('new')), now);
		assert.deepStrictEqual(each(now, before('still')), { ...now, pass: 'passed before the work and has to go on passing', fail: 'failed before the work already' });
		assert.strictEqual(caseBeforeWords(c), undefined);
	});

	test('what a task needs, in words', () => {
		const need = (o: Partial<IJobNeed>): IJobNeed => ({ on: 'T1', kind: 'data', state: 'open', ...o });
		assert.deepStrictEqual(
			[need({ what: 'page' }), need({}), need({ kind: 'logical' }), need({ kind: 'completion' }), need({ kind: 'condition', when: 'it is large' }), need({ kind: 'condition' })].map(needWords),
			['"page" from T1', 'the result from T1', 'after T1, because of the order only', 'T1 finished', 'only if it is large (T1 shows it)', 'only if the result allows it (T1 shows it)']);
		assert.deepStrictEqual((['open', 'met', 'not_met'] as const).flatMap(state => [needStateWords(need({ state })), needStateWords(need({ state, kind: 'condition', why: 'so' }))]),
			['not yet', 'not known yet: so', 'there', 'it is so: so', 'not there', 'it is not so: so']);
	});

	test('names instead of ids: a step by its place in the plan, a test by what it tests, a task by its title', () => {
		const { job } = big();
		assert.deepStrictEqual(['T1/S1', 'T1/S2', 'T1/S3', 'T2/S1', 'T9/S1'].map(id => stepName(job, id)), ['T1, step 1', 'T1, step 2 of plan 1', 'T1, step 2', 'T2', 'T9']);
		assert.strictEqual(withNames(job, 'T3.1/S1/C1 failed, T1/S1 and T1/S9/C1 and T2 did not (test/T1/S1x)'), '"The day of today is in the file" failed, T1, step 1 and T1/S9/C1 and T2 did not (test/T1/S1x)');
		assert.strictEqual(withNames(job, 'Needs T2 (Show the weather on the page): it', true), 'Needs "Show the weather on the page": it');
		const one = begun(1, 2).job;
		assert.deepStrictEqual([stepName(one, 'T1/S2'), stepName(begun().job, 'T1/S1'), withNames(one, 'T1 is at T1/S2')], ['Step 2', '', '"Task A" is at Step 2'], 'the only task has no number');
		assert.strictEqual(withNames(begun().job, 'see T1/S1'), 'see the step');
	});

	test('the Judge calls a test C1 or S1/C1: the reader gets its name everywhere, other words stay', () => {
		const j = begun(2, 2);
		j.attempt('T1/S2', 1, { report: 'C1 is done', got: { 1: ['fail', 'no file'] }, judge: ['judge', 'none', 'replan', 'C1 fails, S1/C1 too, C7 and x/C1 are no tests', { evidence: ['C1: no file'], next: 'Make C1 pass' }] });
		j.add({ e: 'plan', task: 'T1', v: 2, by: 'planner', why: 'C1 fails', basis: 'S1/C1', differs: 'not C1' }, { e: 'step', id: 'T1/S3', title: 'Do 3', expected: [] },
			{ e: 'blocker', task: 'T1', kind: 'aside', what: 'C1 fails' }, { e: 'task_state', task: 'T1', state: 'blocked', why: 'Set aside for now: C1 fails' });
		const two = '"File 2 is there"';
		assert.deepStrictEqual(work(j, 'T1/S2').slice(1), [
			'Result: C1 is done', 'Check: 0 of 1 test passed, 1 failed | Failed: File 2 is there (2.txt is there): no file.', 'Progress: No progress',
			'Decision: New plan. Decided by the Judge: T1/S2/C1 fails, T1/S1/C1 too, C7 and x/C1 are no tests. | Next: Make T1/S2/C1 pass | It rests on: T1/S2/C1: no file'
		]);
		assert.deepStrictEqual(j.events.slice(-5).map(ev => historyLine(j.job, ev)?.text), [
			`T1, step 2 of plan 1: New plan. Decided by the Judge: ${two} fails, "File 1 is there" too, C7 and x/C1 are no tests. 0 of 1 test passed, 1 failed. Next: Make ${two} pass.`,
			`T1: new plan (version 2). Why: ${two} fails. What is different: not ${two}. It rests on: "File 1 is there".`, undefined,
			`T1: set aside until the other tasks are done: ${two} fails`, `T1: Waiting. Set aside for now: ${two} fails.`
		]);
		assert.deepStrictEqual(openPoints(j.job), [`"Task A" is not finished: Set aside for now: ${two} fails.`, '"Task B" was not started.']);
		// a later decision about another step does not give the older words another meaning
		const plan = j.events.find(ev => ev.e === 'plan' && ev.v === 2)!;
		j.add({ e: 'case', id: 'T1/S3/C1', covers: '', what: 'File 3 is there', how: 'file', kind: 'new', file: '3.txt', by: 'verifier' });
		j.attempt('T1/S3', 1, { got: { 1: 'fail' }, judge: ['judge', 'none', 'retry', 'C1 fails'] });
		assert.strictEqual(historyLine(j.job, plan)?.text, `T1: new plan (version 2). Why: ${two} fails. What is different: not ${two}. It rests on: "File 1 is there".`);
	});

	// ----- the eight fields of a step -----

	test('how something new is called stands with what is expected', () => {
		const j = begun(1, 1);
		j.add({ e: 'step', id: 'T1/S1', title: 'Do 1', expected: ['1 is there'], calledLike: ['total([2, 3]) gives 5'], revised: 'It had no name' });
		assert.strictEqual(fields(j)[2], 'Expected: | 1 is there | Called like this: total([2, 3]) gives 5');
	});

	test('a step from its beginning to the decision: every field says what is known, and what is not', () => {
		const j = begun(1, 2);
		const on = 'T1/S1';
		assert.deepStrictEqual(fields(j), ['Reason: Reason 1', 'Step: Do 1', 'Expected: | 1 is there', ...['Action', 'Result', 'Check', 'Progress', 'Decision'].map(l => `${l} (Not started)`)]);
		const waits = ['Progress (Waits for the check)', 'Decision (Waits for the check)'];
		j.add({ e: 'attempt', on, n: 1, start: 'first' });
		assert.deepStrictEqual(work(j), ['Action (No tool was used yet)', 'Result (The work goes on)', 'Check (1 test ready, not run yet)', ...waits]);
		const action = { e: 'action' as const, on, n: 1, no: 7, tool: 'anyagent_write_file', target: '1.txt', why: 'Make it' };
		j.add({ ...action, state: 'running' });
		assert.strictEqual(work(j)[0], 'Action: 1 tool call | 7. write file 1.txt (running): Make it');
		j.add({ ...action, state: 'ok', ms: 1200 }, { e: 'report', on, n: 1, by: 'tool', text: 'It is there', selfTest: ['ls: 1.txt'], problems: ['It is empty'] }, { e: 'changed', on, n: 1, files: [{ path: '1.txt', change: 'created' }] });
		const done = ['Action: 1 tool call, 1 file changed | 7. write file 1.txt (ok, 1.2 s): Make it', 'Result: It is there | Its own test: ls: 1.txt | A problem it named: It is empty'];
		assert.deepStrictEqual(work(j), [...done, 'Check (1 test ready, not run yet)', ...waits]);
		j.add({ e: 'checking', on, n: 1 });
		assert.deepStrictEqual(work(j), [...done, 'Check: Being tested: 0 of 1 test done', ...waits]);
		j.add({ e: 'got', on, n: 1, id: 'T1/S1/C1', got: 'fail', why: 'It is empty', evidence: '\n0 bytes\n' });
		const failed = 'Failed: File 1 is there (1.txt is there): It is empty. What shows it: 0 bytes';
		assert.deepStrictEqual(work(j), [...done, `Check: Being tested: 1 of 1 test done | ${failed}`, 'Progress (Comes next: every test is done)', 'Decision (Comes next: every test is done)']);
		j.add({ e: 'judge', on, n: 1, by: 'judge', progress: 'none', decision: 'retry', why: 'Nothing was written', causes: ['executor', 'context'], evidence: ['0 bytes'], next: 'Write the text', keep: false, corrected: 'the Judge said "Progress"' });
		assert.deepStrictEqual(work(j), [...done, `Check: 0 of 1 test passed, 1 failed | ${failed}`, 'Progress: No progress',
			'Decision: Try again. Decided by the Judge: Nothing was written. | Next: Write the text | Cause: the work is wrong or not finished; something was not known | It rests on: 0 bytes | The files were put back to what they were before this attempt | Corrected by the program: the Judge said "Progress"']);
		// the attempt before stays to be seen, the new one begins empty
		j.add({ e: 'attempt', on, n: 2, start: 'retry' });
		assert.strictEqual(work(j)[0], 'Action (No tool was used yet)');
		assert.deepStrictEqual(stepFields(j.job, step(j), step(j).attempts[0]).map(shown).slice(3, 5), done);
	});

	test('the tests of a last step are counted with those of the steps before it', () => {
		const j = begun(1, 3);
		j.add({ e: 'case', id: 'T1/S2/C2', covers: '', what: 'It is good', how: 'look', kind: 'new', by: 'criteria' }, { e: 'case_out', id: 'T1/S1/C1', why: 'wrong' });
		for (const id of ['T1/S2', 'T1/S3']) {
			j.add({ e: 'attempt', on: id, n: 1, start: 'first' }, { e: 'checking', on: id, n: 1 });
		}
		assert.deepStrictEqual([work(j, 'T1/S2')[2], work(j, 'T1/S3')[2]], ['Check: Being tested: 0 of 2 tests done', 'Check: Being tested: 0 of 2 tests done']);
		j.add({ e: 'got', on: 'T1/S2', n: 1, id: 'T1/S2/C1', got: 'pass' });
		assert.deepStrictEqual(work(j, 'T1/S2').slice(2), ['Check: Being tested: 1 of 2 tests done | Passed: File 2 is there (2.txt is there).', 'Progress (Waits for the check)', 'Decision (Waits for the check)']);
	});

	test('work that was interrupted says so, wherever it was', () => {
		const at = (...events: JobEventInput[]) => {
			const j = begun(1, 1);
			j.add({ e: 'case', id: 'T1/S1/C2', covers: '', what: 'It is good', how: 'look', kind: 'new', by: 'criteria' }, { e: 'attempt', on: 'T1/S1', n: 1, start: 'first' }, ...events, { e: 'end', state: 'stopped' });
			return work(j);
		};
		const report: JobEventInput = { e: 'report', on: 'T1/S1', n: 1, by: 'text', text: 'Done' };
		const checking: JobEventInput = { e: 'checking', on: 'T1/S1', n: 1 };
		const open = ['Progress (It was interrupted)', 'Decision (It was interrupted)'];
		assert.deepStrictEqual(at(), ['Action (No tool was used)', 'Result (It was interrupted)', 'Check (It was interrupted)', ...open]);
		assert.deepStrictEqual(at(report, checking), ['Action (No tool was used)', 'Result: Done', 'Check (It was interrupted)', ...open]);
		assert.deepStrictEqual(at(report, checking, { e: 'got', on: 'T1/S1', n: 1, id: 'T1/S1/C1', got: 'pass' }).slice(2), ['Check: Interrupted after 1 test | Passed: File 1 is there (1.txt is there).', ...open], 'one of two passed is not "1 of 1"');
	});

	test('every way an attempt begins and reports', () => {
		const reported = (by: ReportBy, kind?: BlockedKind, text = 'So it is') => {
			const j = begun();
			j.add({ e: 'attempt', on: 'T1/S1', n: 1, start: 'first' }, { e: 'report', on: 'T1/S1', n: 1, by, kind, text });
			return work(j)[1];
		};
		const ways: Record<ReportBy, string> = {
			text: 'Result: So it is', tool: 'Result: So it is', stall: 'Result: Tested in between, because nothing new happened: So it is',
			checkpoint: 'Result: Tested in between: So it is', blocked: 'Result: It cannot go on, something outside is missing: So it is'
		};
		assert.deepStrictEqual(each(ways, by => reported(by)), ways);
		const kinds: Record<BlockedKind, string> = {
			user: 'Result: It cannot go on without you', dependency: 'Result: It cannot go on without another task', environment: 'Result: It cannot go on, something outside is missing', impossible: 'Result: It says that this cannot be done'
		};
		assert.deepStrictEqual(each(kinds, kind => reported('blocked', kind, '')), kinds);
		assert.strictEqual(reported('text', undefined, ''), 'Result (It said nothing about the result)');

		const began = (start: AttemptStart) => {
			const j = begun();
			j.add({ e: 'attempt', on: 'T1/S1', n: 1, start });
			return [historyLine(j.job, j.events.at(-1)!)!.text, ...work(j).slice(0, 2)];
		};
		const goesOn = ['Action (No tool was used yet)', 'Result (The work goes on)'];
		assert.deepStrictEqual((['first', 'retry', 'more', 'recheck', 'resume'] as const satisfies readonly AttemptStart[]).map(began), [
			['The work begins', ...goesOn], ['Tried again (attempt 1)', ...goesOn], ['The work goes on', ...goesOn],
			['Only the tests run again', 'Action (None: only the tests ran again)', 'Result (As before: only the tests ran again)'], ['Taken up again', ...goesOn]
		]);
	});

	test('the tests ran again on the same work: the report and the files of the attempt before are not told as new work', () => {
		const files = [{ path: '1.txt', change: 'created' as const }];
		const again = (report: string) => {
			const j = begun();
			j.attempt('T1/S1', 1, { report: 'It is written', files, got: { 1: 'fail' }, judge: ['judge', 'none', 'revise', 'The test is wrong'] });
			j.attempt('T1/S1', 2, { start: 'recheck', report, files, got: { 1: 'pass' } });
			return work(j).slice(0, 2);
		};
		assert.deepStrictEqual([again('It is written'), again('I also wrote 2.txt')], [
			['Action (None: only the tests ran again)', 'Result (As before: only the tests ran again)'], ['Action: 1 file changed', 'Result: I also wrote 2.txt']
		]);
	});

	test('every cause of a failure has its words', () => {
		const causes: Record<FailureCause, string> = {
			executor: 'the work is wrong or not finished', verifier: 'a test was wrong', planning: 'the plan did not lead to the goal', context: 'something was not known',
			dependency: 'something of another task is missing', environment: 'something outside is missing (a program, a right, a service)'
		};
		assert.deepStrictEqual(each(causes, cause => {
			const j = begun();
			j.attempt('T1/S1', 1, { judge: ['judge', 'none', 'block', 'So', { causes: [cause] }] });
			return work(j)[4].split(' | Cause: ')[1];
		}), causes);
	});

	test('a decision without a test, by the program, and by rule; a step that was never begun', () => {
		const j = begun();
		j.attempt('T1/S1', 1, { report: { kind: 'user', text: 'Which one?' }, judge: ['program', 'blocked', 'block', 'The Judge gave no usable answer: timeout'] });
		assert.deepStrictEqual(work(j).slice(2), ['Check (No test was run)', 'Progress: Cannot go on', 'Decision: Wait. Decided by the program: The Judge gave no usable answer: timeout.']);
		j.attempt('T1/S1', 2, { got: { 1: 'pass' }, judge: ['rule', 'progress', 'continue', 'The test passed'] });
		assert.deepStrictEqual(work(j).slice(2), ['Check: 1 of 1 test passed | Passed: File 1 is there (1.txt is there).', 'Progress: Good progress', 'Decision: Go on. Decided by rule: the test passed.']);
		j.add({ e: 'step', id: 'T1/S1', title: 'Do it well', expected: ['1 is there'], revised: 'It asked for too little' }, { e: 'step', id: 'T1/S2', title: 'Do 2', expected: [] }, { e: 'plan', task: 'T1', v: 2, by: 'planner', keeps: ['T1/S1'] });
		assert.strictEqual(fields(j)[1], 'Step: Do it well | Corrected: It asked for too little. Before: Do 1');
		assert.deepStrictEqual(fields(j, 'T1/S2'), ['Reason (Not given)', 'Step: Do 2', 'Expected (Not given)', ...['Action', 'Result', 'Check', 'Progress', 'Decision'].map(l => `${l} (Not done: the plan was changed before)`)]);
	});

	test('what could not be checked is said, never hidden in "done"', () => {
		const unproven = (why: string | undefined, got?: Parameters<PlayedJob['attempt']>[2]['got']) => {
			const j = begun();
			j.attempt('T1/S1', 1, { report: 'Done', got, judge: ['rule', 'progress', 'continue', 'So'] });
			j.add({ e: 'step_state', id: 'T1/S1', state: 'unproven', why }, { e: 'task_state', task: 'T1', state: 'completed', why });
			return j;
		};
		const j = unproven('Not checked: File 1 is there (no disk)', { 1: ['not_run', 'no disk.'] });
		assert.deepStrictEqual([notChecked(step(j)), taskStateWords(j.job.tasks[0]), uncheckedPoints(j.job), openPoints(j.job), jobSummaryLine(j.job)], [
			['File 1 is there (no disk)'], { label: 'Done conditionally', why: 'File 1 is there (no disk)' }, ['"Do 1" could not be checked completely: File 1 is there (no disk).'], [], 'Done conditionally'
		]);
		assert.strictEqual(historyLine(j.job, j.events.at(-2)!)!.text, 'Done conditionally: File 1 is there (no disk)');
		// (UI-229: the number of the checks, then each open one with its reason, also in the copied text)
		assert.deepStrictEqual(taskNow(j.job, j.job.tasks[0]), { label: 'Done conditionally', group: 'conditional', detail: '0 of 1 check passed. 1 could not be judged:', open: ['File 1 is there (no disk)'] });
		assert.ok(jobPlainText(j.job).includes('[Done conditionally]\n  0 of 1 check passed. 1 could not be judged:\n  - File 1 is there (no disk)\n'), jobPlainText(j.job));
		assert.deepStrictEqual([undefined, 'Not checked: the model was not there'].map(why => notChecked(step(unproven(why, { 1: 'pass' })))), [['the check could not run'], ['the model was not there']]);
		assert.deepStrictEqual(notChecked(step(unproven('Not checked: File 1 is there (no disk); What the Judge named last: Write 2.txt; and 3.txt', { 1: ['not_run', 'no disk.'] }))), ['File 1 is there (no disk)', 'What the Judge named last: Write 2.txt; and 3.txt']);
		assert.deepStrictEqual(notChecked(step(begun())), []);
	});

	test('at every moment of a large job: each step has its eight fields in order, and each of them says something', () => {
		const { events } = store.add(secondRound(big()));
		const job = newJob('job-1', '', '');
		const wrong: string[] = [];
		for (const ev of events) {
			applyJobEvent(job, ev);
			for (const s of job.tasks.flatMap(t => t.steps)) {
				for (const a of [undefined, ...s.attempts]) {
					const all = stepFields(job, s, a);
					const empty = all.filter(f => !(f.none ?? f.text ?? f.lines?.join('')) || (f.none !== undefined && (f.text !== undefined || f.lines !== undefined)));
					if (empty.length || all.map(f => f.label).join() !== LABELS.join()) {
						wrong.push(`${ev.at} ${s.id} ${empty.map(f => f.label)}`);
					}
				}
			}
		}
		assert.deepStrictEqual(wrong, []);
	});

	// ----- the history -----

	test('one line for each event; what is too small to show has none', () => {
		const j = begun(2, 2);
		j.add({ e: 'question', id: 'Q1', question: 'Which one?', task: 'T1' }, { e: 'req', id: 'R1', title: 'It works', doneWhen: [] });
		j.attempt('T1/S1', 1, { report: 'Done', got: { 1: ['fail', 'exit\ncode 1'] }, judge: ['judge', 'none', 'retry', 'So'] });
		j.add({ e: 'case', id: 'T1/S2/C2', covers: '', what: 'The rest works', how: 'command', kind: 'still', command: 'npm test', by: 'verifier' });
		const on = 'T1/S1';
		const lines: Record<JobEventKind, readonly (readonly [JobEventInput, string | undefined])[]> = {
			start: [[{ e: 'start', id: 'j', round: 1, request: 'Do it' }, 'note: The work begins'], [{ e: 'start', id: 'j', round: 3, request: 'Do it' }, 'note: Round 3: the work goes on']],
			own_rules: [[{ e: 'own_rules', text: 'No new packages' }, undefined]],
			phase: [[{ e: 'phase', phase: 'accepting' }, 'test: The final check of everything begins'], [{ e: 'phase', phase: 'writing' }, 'work: The answer is being written'], [{ e: 'phase', phase: 'working' }, undefined]],
			goal: [[{ e: 'goal', goal: 'A page', constraints: [] }, 'plan: Goal: A page'], [{ e: 'goal', goal: '', constraints: [] }, undefined]],
			question: [[{ e: 'question', id: 'Q2', question: 'How often?', assume: 'daily' }, 'note: Not said in the request: How often? Taken for now: daily.'], [{ e: 'question', id: 'Q1', question: 'Which one?', task: 'T1' }, 'note: T1 asks you: Which one?']],
			reply: [[{ e: 'reply', id: 'Q1', reply: 'The first' }, 'note: You answered "Which one?": The first'], [{ e: 'reply', id: 'Q9', reply: 'x' }, undefined]],
			req: [[{ e: 'req', id: 'R1', title: 'It works', doneWhen: [] }, 'plan: You asked for: It works (R1)']],
			stage: [[{ e: 'stage', id: 'S1', title: 'The page', needs: [] }, undefined]],
			stage_now: [[{ e: 'stage_now', id: 'S1' }, undefined]],
			req_now: [[{ e: 'req_now', working: ['R1'] }, undefined]],
			part: [[{ e: 'part', id: 'P1', title: 'Test in the dark theme.', working: ['R1'] }, 'work: Now: Test in the dark theme']],
			req_state: [[{ e: 'req_state', id: 'R1', state: 'partly', why: 'x', missing: 'the page' }, 'test: R1 It works: Partly met. Missing: the page.'], [{ e: 'req_state', id: 'R1', state: 'open' }, undefined]],
			task: [
				[{ e: 'task', id: 'T2', title: 'Write', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' }, 'plan: Task T2: Write'],
				[{ e: 'task', id: 'T2.1', parent: 'T2', title: 'Write', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'split' }, 'plan: Task T2.1, a part of T2: Write'],
				[{ e: 'task', id: 'T3', title: 'Write', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'acceptance' }, 'plan: Task T3, added by the final check: Write'],
				[{ e: 'task', id: 'T3', title: 'Write', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'repair', repairs: 'T1' }, 'plan: Task T3, added because the result of T1 was not enough: Write']
			],
			task_state: [
				[{ e: 'task_state', task: 'T1', state: 'failed', why: 'No server' }, 'state: T1: Failed. No server.'], [{ e: 'task_state', task: 'T1', state: 'blocked', why: 'Waits for T2' }, 'state: T1: Waits for T2'],
				[{ e: 'task_state', task: 'T1', state: 'draft' }, undefined], [{ e: 'task_state', task: 'T1', state: 'ready' }, undefined], [{ e: 'task_state', task: 'T9', state: 'running' }, undefined]
			],
			split: [[{ e: 'split', task: 'T1', join: 'put together' }, 'plan: T1: split into parts; put together at the end: put together']],
			need: [
				[{ e: 'need', task: 'T2', on: 'T1', kind: 'data', what: 'page', state: 'open' }, 'plan: T2: needs "page" from T1'], [{ e: 'need', task: 'T2', on: 'T1', kind: 'completion', state: 'open' }, 'plan: T2: begins when T1 is finished'],
				[{ e: 'need', task: 'T2', on: 'T1', kind: 'data', what: 'page', state: 'met' }, undefined], [{ e: 'need', task: 'T2', on: 'T1', kind: 'data', what: 'page', state: 'not_met', why: 'T1 was not finished' }, 'state: T2: does not get "page" from T1. T1 was not finished.'],
				[{ e: 'need', task: 'T2', on: 'T1', kind: 'condition', when: 'it is large', state: 'met' }, 'decision: T2: the condition "it is large" holds'], [{ e: 'need', task: 'T2', on: 'T1', kind: 'condition', when: 'it is large', state: 'not_met', why: 'it is small' }, 'decision: T2: the condition "it is large" does not hold: it is small']
			],
			blocker: (Object.entries({ user: 'waits for you', dependency: 'waits for another task', environment: 'cannot go on here', aside: 'set aside until the other tasks are done' } satisfies Record<BlockerKind, string>) as [BlockerKind, string][])
				.map(([kind, text]) => [{ e: 'blocker', task: 'T1', kind, what: 'no key' }, `state: T1: ${text}: no key`] as const),
			start_now: [[{ e: 'start_now', task: 'T1' }, 'note: You started T1 now']],
			unblocked: [[{ e: 'unblocked', task: 'T1', why: 'You answered' }, 'state: T1: goes on: You answered']],
			plan: [[{ e: 'plan', task: 'T1', v: 1, by: 'planner' }, 'plan: T1: plan with 2 steps: 1. Do 1; 2. Do 2'], [{ e: 'plan', task: 'T1', v: 1, by: 'program' }, undefined], [{ e: 'plan', task: 'T1', v: 2, by: 'planner', differs: 'Simple' }, 'plan: T1: new plan (version 2). What is different: Simple.']],
			step: [[{ e: 'step', id: on, title: 'Do 1', expected: [] }, undefined], [{ e: 'step', id: on, title: 'Do 1', expected: [], revised: 'too much' }, 'plan: T1, step 1: the step was corrected: too much']],
			step_state: [[{ e: 'step_state', id: on, state: 'running' }, undefined], [{ e: 'step_state', id: on, state: 'failed', why: 'no way' }, 'state: T1, step 1: not finished: no way'], [{ e: 'step_state', id: on, state: 'unproven' }, 'test: T1, step 1: done conditionally']],
			case: [
				[{ e: 'case', id: `${on}/C2`, covers: '', what: 'It is good', how: 'look', kind: 'new', by: 'verifier' }, 'test: T1, step 1: test written before the work: It is good'],
				[{ e: 'case', id: `${on}/C5`, covers: '', what: 'It names the day', how: 'answer', kind: 'new', by: 'criteria' }, 'test: T1, step 1: what the answer is checked for: It names the day'],
				[{ e: 'case', id: `${on}/C2`, covers: '', what: 'It is good', how: 'look', kind: 'new', by: 'verifier', late: true }, 'test: T1, step 1: test added after the work had begun: It is good'],
				[{ e: 'case', id: `${on}/C2`, covers: '', what: 'It is good', how: 'look', kind: 'new', by: 'verifier', late: true, replaces: `${on}/C1` }, 'test: T1, step 1: test corrected: It is good']
			],
			case_before: [[{ e: 'case_before', id: `${on}/C1`, got: 'fail' }, undefined], [{ e: 'case_before', id: `${on}/C1`, got: 'pass' }, 'test: T1, step 1: test "File 1 is there" passed before the work already, so it only shows that this still works'],
			[{ e: 'case_before', id: 'T1/S2/C2', got: 'pass' }, undefined], [{ e: 'case_before', id: 'T1/S2/C2', got: 'fail' }, 'test: T1, step 2: test "The rest works" failed before the work already']],
			case_out: [[{ e: 'case_out', id: `${on}/C1`, why: 'It is wrong', quote: 'a file' }, 'test: T1, step 1: test taken out: File 1 is there. Why: It is wrong. The request says: "a file".']],
			attempt: [[{ e: 'attempt', on, n: 2, start: 'retry' }, 'work: T1, step 1: tried again (attempt 2)']],
			action: [[{ e: 'action', on, n: 1, no: 1, tool: 'x', target: 'y', state: 'ok' }, undefined]],
			report: [
				[{ e: 'report', on, n: 1, by: 'text', text: 'It is\ndone.' }, 'work: T1, step 1: the Executor says: It is done'], [{ e: 'report', on, n: 1, by: 'text', text: '' }, undefined],
				[{ e: 'report', on, n: 1, by: 'blocked', kind: 'user', text: 'Which one?' }, 'work: T1, step 1: It cannot go on without you: Which one?']
			],
			known: [
				[{ e: 'known', on, found: ['the port is taken', 'by the old server'], ruledOut: [], open: ['who started it?'] }, 'work: T1, step 1: Found out: the port is taken; by the old server. Still open: who started it?'],
				[{ e: 'known', on: 'T1', found: [], ruledOut: ['the network'], open: [] }, 'work: T1: Ruled out: the network'], [{ e: 'known', on, found: [], ruledOut: [], open: [] }, undefined]
			],
			before: [[{ e: 'before', on, n: 1, ref: '1' }, undefined]],
			not_back: [[{ e: 'not_back', on, n: 1, paths: ['a.ts'] }, undefined]],
			changed: [[{ e: 'changed', on, n: 1, files: ['a', 'b', 'c', 'd', 'e'].map(path => ({ path, change: 'changed' as const })) }, 'work: T1, step 1: changed a, b, c, d and 1 more'], [{ e: 'changed', on, n: 1, files: [] }, undefined]],
			checking: [[{ e: 'checking', on, n: 1 }, undefined]],
			look_try: [[{ e: 'look_try', on, n: 1, no: 1, command: 'npm test', cases: [`${on}/C1`] }, undefined]],
			trying: [[{ e: 'trying', on, n: 1, id: `${on}/C1` }, undefined]],
			asks: [[{ e: 'asks', role: 'judge', what: 'decide' }, undefined]],
			got: [
				[{ e: 'got', on, n: 1, id: `${on}/C1`, got: 'pass' }, undefined], [{ e: 'got', on, n: 1, id: `${on}/C1`, got: 'fail', why: 'exit\ncode 1' }, 'test: T1, step 1: test failed: File 1 is there (exit code 1)'],
				[{ e: 'got', on, n: 1, id: `${on}/C1`, got: 'unclear' }, 'test: T1, step 1: test not clear: File 1 is there'], [{ e: 'got', on, n: 1, id: `${on}/C1`, got: 'not_run' }, 'test: T1, step 1: not tested: File 1 is there']
			],
			judge: [
				[{ e: 'judge', on, n: 1, by: 'judge', progress: 'none', decision: 'retry', why: 'It is empty', causes: ['executor'], next: 'Write', keep: false }, 'decision: T1, step 1: Try again. Decided by the Judge: It is empty. 0 of 1 test passed, 1 failed. Next: Write. The files were put back to what they were before this attempt.'],
				[{ e: 'judge', on, n: 1, by: 'rule', progress: 'progress', decision: 'continue', why: 'All 2 tests passed' }, 'decision: T1, step 1: Go on. Decided by rule: all 2 tests passed.']
			],
			artifact: [[{ e: 'artifact', task: 'T1', name: 'page', from: on }, 'work: T1: the result "page" is ready']],
			result: [[{ e: 'result', task: 'T1', text: 'x', files: [] }, undefined]],
			use: [[{ e: 'use', role: 'judge', what: 'x', calls: 1, input: 1, output: 1, ms: 1 }, undefined], [{ e: 'use', role: 'judge', what: 'x', calls: 1, input: 1, output: 1, ms: 1, error: 'timeout' }, 'note: A call of the model failed (Judge): timeout']],
			reading: [
				[{ e: 'reading', of: 'rules.md', points: 12, wrong: [], why: [] }, 'test: The finished work was read against 12 points of rules.md, one by one: it does what they say'],
				[{ e: 'reading', of: 'rules.md', points: 1, wrong: ['3. Two\nplaces'], why: ['it has one'] }, 'test: The finished work was read against 1 point of rules.md, one by one: 1 not done as said: 3. Two places (it has one)'],
				[{ e: 'reading', of: 'rules.md', points: 0, wrong: [], why: [] }, undefined]
			],
			note: [[{ e: 'note', text: 'So\nit is.' }, 'note: So it is'], [{ e: 'note', text: 'x'.repeat(900) }, `note: ${'x'.repeat(497)}...`]],
			end: [[{ e: 'end', state: 'not_done', why: 'No key' }, 'state: The work ended: Goal not reached. No key.']]
		};
		for (const [e, cases] of Object.entries(lines)) {
			const got = cases.map(([ev]) => historyLine(j.job, { ...ev, at: '2027-01-01T00:00:00.000Z' } as JobEvent));
			assert.deepStrictEqual(got.map(h => h && `${h.kind}: ${h.text}`), cases.map(([, text]) => text), e);
		}
		assert.strictEqual(historyLine(j.job, { e: 'dream', at: '' } as unknown as JobEvent), undefined, 'a kind of a newer version');
	});

	test('the whole history and the copied text of large jobs: plain words, no id of a step or test', () => {
		const first = big();
		const texts = [first, store.add(secondRound(first))].flatMap(j => [...j.events.map(ev => historyLine(j.job, ev)?.text ?? ''), ...jobPlainText(j.job).split('\n')]);
		assert.deepStrictEqual(texts.filter(t => /\/S\d|\bC\d|undefined|\bNaN\b|not_|_run\b|[^\x20-\x7e]/.test(t)), []);
	});

	// ----- the whole job -----

	test('the sum of a job: how much is done, what is open, what was not checked, what was asked', () => {
		const first = big();
		const { job } = first;
		assert.deepStrictEqual([jobSummaryLine(job), openPoints(job), uncheckedPoints(job), questionLines(job)], [
			'4 of 7 tasks done, 1 conditionally, 2 waiting, 1 not needed',
			['"Show the weather on the page" waits for your answer: Which address should the page use, the one in the north or the one in the south?', '"Write the guide" waits for "Show the weather on the page".'],
			['"Take the word from the field "main"" could not be checked completely: The word is easy to understand (Nobody can say here how people read it).'],
			['How often should the page ask the service? Not said, so this was taken: once an hour.', 'Which address should the page use, the one in the north or the one in the south? Not answered yet.']
		]);
		const second = store.add(secondRound(first)).job;
		assert.deepStrictEqual([jobSummaryLine(second), openPoints(second), questionLines(second)[1]], ['6 of 7 tasks done, 1 conditionally, 1 not needed', [], 'Which address should the page use, the one in the north or the one in the south? Your answer: The one in the south.']);
		assert.deepStrictEqual(useLines(second), ['Planner: 1 call, 2,100 tokens in, 800 out, 1.5 s', 'Verifier: 1 call, 3,000 tokens in, 500 out, 1.5 s', 'Judge: 1 call, 1,800 tokens in, 200 out, 1.5 s', 'Writer: 1 call, 2,500 tokens in, 600 out, 1.5 s', 'Together: 4 calls, 9,400 tokens in, 2,100 out, 6.0 s']);
	});

	test('AI-80: the use of the models says how much of it came from the cache of the provider', () => {
		const job = store.add(new PlayedJob('Make it red'));
		const use = { model: 'claude', calls: 1, output: 10, ms: 0 };
		job.add({ e: 'use', role: 'executor', what: 'work', input: 5000, cached: 4500, ...use });
		job.add({ e: 'use', role: 'verifier', what: 'look at the work', input: 1000, ...use });
		assert.deepStrictEqual(useLines(job.job), ['Executor: 1 call, 5,000 tokens in (of which cached 4,500), 10 out', 'Verifier: 1 call, 1,000 tokens in, 10 out', 'Together: 2 calls, 6,000 tokens in (of which cached 4,500), 20 out']);
	});

	test('open points: a task that was stopped, a part of a split task, a result that is missing although every task is done', () => {
		const j = begun(3, 2);
		const none = newJob('j', '', 'Do it');
		assert.deepStrictEqual([openPoints(none), openPoints({ ...none, end: { state: 'error', at: '', why: 'No model' } }), jobSummaryLine(none), jobSummaryLine(begun(1, 2).job)], [[], ['The work did not begin: No model.'], 'Planning', 'Planned, 0 of 2 steps done']);
		j.add({ e: 'task', id: 'T2.1', parent: 'T2', title: 'A part', serves: ['R1'], output: 'change', doneWhen: [], size: 'small', by: 'split' }, { e: 'req', id: 'R1', title: 'It works', doneWhen: [] }, { e: 'req', id: 'R2', title: 'It is fast', doneWhen: [] },
			{ e: 'task_state', task: 'T1', state: 'running' }, { e: 'task_state', task: 'T1', state: 'cancelled', why: 'Stopped by you' }, { e: 'task_state', task: 'T2', state: 'running' }, { e: 'task_state', task: 'T2.1', state: 'failed', why: 'No server' },
			{ e: 'task_state', task: 'T3', state: 'completed' }, { e: 'req_state', id: 'R1', state: 'partly', why: 'T1 was not finished' }, { e: 'req_state', id: 'R2', state: 'not_met', missing: 'the test' });
		assert.deepStrictEqual(openPoints(j.job), ['"Task A" is not finished: Stopped by you.', '"A part" is not finished: No server.', '"It is fast" is not met: the test.']);
		assert.deepStrictEqual([jobSummaryLine(j.job), stateLine(taskStateWords(j.job.tasks[0])), stateLine({ label: 'Waiting', why: 'Waits for T2' }), stateLine({ label: 'Done' })], ['1 of 3 tasks done, 1 failed, 1 cancelled', ['Cancelled: Stopped by you'], ['Waits for T2'], []]);
	});

	test('a file with its path and its name is one change; other names stay', () => {
		assert.deepStrictEqual(changedNames(['/p/src/a.ts', 'C:\\p\\b.ts', '/p/c.ts', 'a.ts', 'b.ts', 'ticket X-1', 'commit 1a "Fix a/b"', 'a.ts']), ['/p/c.ts', 'a.ts', 'b.ts', 'ticket X-1', 'commit 1a "Fix a/b"']);
	});

	test('the copied text of a small job has everything', () => {
		const j = store.add(smallJob());
		const { job } = j;
		const began = formatClockTime(Date.parse(job.tasks[0].steps[0].attempts[0].at));
		assert.strictEqual(jobPlainText(job), [
			'Goal: The footer shows the year of today',
			'State: Done.',
			`Started: ${formatAbsoluteRunTime(job.at)}, model: gpu-llm`,
			'',
			'What you wrote',
			'  Fix the year in the footer: it still says 2025.',
			'',
			'How the AI understood it',
			'R1 The footer shows the right year [Met]',
			'  Your words: "Fix the year in the footer"',
			'  Done when:',
			'    - the footer shows 2026',
			'',
			'Tasks',
			'T1 Show the year of today in the footer [Done]',
			'  Why: The year is written by hand',
			'  For: R1',
			'  Done when:',
			'    - the footer shows 2026',
			'  Files: web/footer.js',
			'  Time: 19 s',
			'  Model use: 1 call, 5,000 tokens in, 400 out, 1.5 s',
			'  Step 1',
			'    Reason: The year is written by hand',
			'    Step: Show the year of today in the footer',
			'    Expected:',
			'      - the footer shows 2026',
			'    Tests:',
			'      - The footer has the year of today (command: node test/footer.mjs); written before the work; failed before the work, as it should',
			`    Attempt 1 (${began}, first try)`,
			'      Action: 2 tool calls, 1 file changed',
			'        - 1. read file web/footer.js (ok, 2.0 s): See how the year gets there',
			'        - 2. edit file web/footer.js (ok, 2.0 s): Take the year from the clock',
			'      Result: The footer takes the year from the clock now.',
			'      Check: 1 of 1 test passed',
			'        - Passed: The footer has the year of today (command: node test/footer.mjs): exit code 0. What shows it: footer: 2026',
			'      Progress: Good progress',
			'      Decision: Go on. Decided by rule: the test passed.',
			'      Files:',
			'        - web/footer.js (changed)',
			'  Result:',
			'    The footer takes the year from the clock now.',
			'  Changed files:',
			'    - web/footer.js (changed)',
			'',
			'Model use',
			'Planner: 1 call, 900 tokens in, 120 out, 1.5 s',
			'Executor: 1 call, 5,000 tokens in, 400 out, 1.5 s',
			'Together: 2 calls, 5,900 tokens in, 520 out, 3.0 s'
		].join('\n'));
	});
});
