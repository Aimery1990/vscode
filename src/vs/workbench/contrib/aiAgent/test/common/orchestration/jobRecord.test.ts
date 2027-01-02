/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { withoutRunDetailsForWeb } from '../../../../anyagentWeb/common/anyagentWebAiAgent.js';
import { checkRunnableCardValue, describeRunnableCardKeys } from '../../../../customModules/common/ticketCardValues.js';
import { AI_AGENT_OTHER_RUN_KEYS, AI_AGENT_RUN_KEYS, aiAgentValueAfterRun, buildAiAgentTicketValue, IAiAgentRunRecord, pickAiAgentRunRecord } from '../../../common/aiAgentConfig.js';
import { compactAiAgentRecordForNode } from '../../../common/aiAgentOutput.js';
import { buildAiAgentProgress, IAiAgentProgress, JOB_TASK_LEFT_MAX_CHARS, JOB_TASKS_LEFT_MAX_CHARS, pickAiAgentProgress, ZERO_TOTALS } from '../../../common/aiAgentProgress.js';
import { interruptedRunOf } from '../../../common/aiAgentRunInProgress.js';
import { mapRunTexts, withoutRunTexts } from '../../../common/oldRunRecords.js';
import { mapRecordTexts, PROTECTED_NOT_RECORDED } from '../../../common/protectedRecord.js';

/* AI-07: what the record of a run and the progress of a stopped one keep of its job. */
suite('Agent engine: the job in the record and in the saved progress', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const LOG = 'agent_1.20261225-090000';
	const job = { id: 'job-1', tasks: 5, done: 2, log: LOG };
	const progress = (o: object = {}): IAiAgentProgress => ({ version: 1, rounds: 1, text: 'NOTES', totals: ZERO_TOTALS, savedAt: '2026-12-25T10:00:00.000Z', ...o });
	const record = (o: Partial<IAiAgentRunRecord> = {}): IAiAgentRunRecord => ({
		output: 'answer', trace: [], usage: { input: 1, output: 1, total: 2 }, stopReason: 'timeout', notices: [], lastExecuted: '2026-12-25T10:00:00.000Z', steps: 4, toolCalls: 3, durationMs: 5000, ...o
	});
	const build = (o: Partial<Parameters<typeof buildAiAgentProgress>[0]>) => buildAiAgentProgress({ partialAnswer: '', whatWasDone: '1. Read a file.', rounds: 1, totals: ZERO_TOTALS, ...o });
	/** An item of the plan of before that was given up: Continue gets its plan from it (CI-247). */
	const givenUp = { v: 1, items: [{ n: 1, title: 'Write out.txt', doneWhen: 'it is there', state: 'failed' }], order: [1], entries: [{ k: 'replan', item: 1, approach: '', why: 'no progress', capped: true }], ended: true } as unknown as IAiAgentRunRecord['intent'];

	test('the ticket value of a run names its job, and is read back', () => {
		for (const value of [buildAiAgentTicketValue({ agentGoal: 'x' }, record({ job })), aiAgentValueAfterRun({ agentGoal: 'x', job: { id: 'old' } }, {}, {}, record({ job }))]) {
			assert.deepStrictEqual(pickAiAgentRunRecord(value)!.job, job);
			assert.deepStrictEqual(pickAiAgentRunRecord(JSON.stringify(value))!.job, job);
		}
		assert.strictEqual(pickAiAgentRunRecord(aiAgentValueAfterRun({ job }, {}, {}, record()))!.job, undefined, 'the job of the run before goes with its record');
	});

	test('a damaged job: counts that are no numbers are 0, without an id there is none', () => {
		const read = (x: unknown) => pickAiAgentRunRecord({ ...record(), job: x })!;
		assert.deepStrictEqual(read({ id: 'job-1' }).job, { id: 'job-1', tasks: 0, done: 0 });
		assert.deepStrictEqual(read({ id: 'job-1', tasks: -3, done: '2', log: 7, more: 1 }).job, { id: 'job-1', tasks: 0, done: 0 });
		assert.deepStrictEqual(read({ id: 'job-1', tasks: 2.7, done: Infinity, log: '' }).job, { id: 'job-1', tasks: 2, done: 0 });
		for (const bad of [undefined, null, 'job-1', 5, true, ['job-1'], {}, { id: '' }, { id: 1, tasks: 2 }]) {
			const r = read(bad);
			assert.ok(!Object.hasOwn(r, 'job'), JSON.stringify(bad));
			assert.strictEqual(r.output, 'answer', 'the rest is read');
		}
	});

	test('a record from before is read as before; the new fields change nothing of the others', () => {
		const old = record({ progress: progress({ notes: 'n' }), round: 2, whatWasDone: '1. Read.' });
		const before = pickAiAgentRunRecord(JSON.stringify(old))!;
		assert.ok(!Object.hasOwn(before, 'job') && !Object.hasOwn(before.progress!, 'job') && !Object.hasOwn(before.progress!, 'tasks'));
		const { job: _j, progress: p, ...rest } = pickAiAgentRunRecord({ ...old, job, progress: { ...old.progress, job, tasks: { T1: 'left' } } })!;
		const { job: _pj, tasks: _t, ...restOfProgress } = p!;
		assert.deepStrictEqual({ ...rest, progress: restOfProgress }, before);
	});

	test('a run with a job never gets the plan of the engine before from its timeline', () => {
		assert.ok(pickAiAgentRunRecord(record({ intent: givenUp, progress: progress() }))!.progress!.plan, 'a run from before still does');
		assert.ok(pickAiAgentRunRecord(record({ intent: givenUp }))!.progress, 'also when it had saved no progress');
		assert.deepStrictEqual(pickAiAgentRunRecord(record({ intent: givenUp, progress: progress({ job, tasks: { T1: 'left' } }), job }))!.progress, progress({ job: { id: 'job-1', log: LOG }, tasks: { T1: 'left' } }));
		assert.strictEqual(pickAiAgentRunRecord(record({ intent: givenUp, job }))!.progress, undefined);
	});

	test('the progress keeps the job and what its tasks were left in; read back it is the same', () => {
		const p = build({ job, tasks: { T1: 'notes of T1', 'T2.1': 'notes of T2.1' } });
		assert.deepStrictEqual([p.job, p.tasks], [{ id: 'job-1', log: LOG }, { T1: 'notes of T1', 'T2.1': 'notes of T2.1' }], 'the counts are in the record');
		assert.deepStrictEqual(pickAiAgentProgress(JSON.parse(JSON.stringify(p))), p);
		assert.deepStrictEqual(Object.keys(build({})).filter(k => k === 'job' || k === 'tasks'), []);
		assert.ok(!Object.hasOwn(build({ job, tasks: {} }), 'tasks'));
		assert.deepStrictEqual(build({ job: { id: 'job-1' } }).job, { id: 'job-1' }, 'a run that had no log');
	});

	test('damaged tasks in the progress: only the texts count', () => {
		const read = (o: object) => { const { job: j, tasks } = pickAiAgentProgress(progress(o))!; return { j, tasks }; };
		assert.deepStrictEqual(read({ tasks: { T1: 'left', T2: 5, T3: null, T4: ['x'], T5: '  ' }, job: { log: LOG } }), { j: undefined, tasks: { T1: 'left' } });
		for (const bad of [undefined, null, 'T1', ['left'], {}, 5]) {
			assert.deepStrictEqual(read({ tasks: bad, job: bad }), { j: undefined, tasks: undefined }, JSON.stringify(bad));
		}
	});

	test('the texts of the tasks: 12,000 characters each, less when they are many; the start and the end stay', () => {
		const long = (id: string) => `NOTES of ${id} ${'x'.repeat(50_000)} LAST STEP of ${id}`;
		const over = 120; // the words that say what was left out
		const few = build({ job, tasks: { T1: long('T1'), T2: 'short', T3: 'y'.repeat(JOB_TASK_LEFT_MAX_CHARS) } }).tasks!;
		assert.ok(few.T1.startsWith('NOTES of T1 ') && few.T1.endsWith(' LAST STEP of T1') && /characters left out here/.test(few.T1), few.T1.slice(0, 40));
		assert.ok(few.T1.length > JOB_TASK_LEFT_MAX_CHARS && few.T1.length < JOB_TASK_LEFT_MAX_CHARS + over, String(few.T1.length));
		assert.deepStrictEqual([few.T2, few.T3.length], ['short', JOB_TASK_LEFT_MAX_CHARS]);
		const many = build({ job, tasks: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`T${i + 1}`, long(`T${i + 1}`)])) }).tasks!;
		assert.strictEqual(Object.keys(many).length, 40, 'none is left out');
		const total = Object.values(many).reduce((n, t) => n + t.length, 0);
		assert.ok(total > JOB_TASKS_LEFT_MAX_CHARS && total < JOB_TASKS_LEFT_MAX_CHARS + 40 * over, String(total));
		assert.ok(many.T40.startsWith('NOTES of T40') && many.T40.endsWith('LAST STEP of T40'));
	});

	test('secrets in the texts of the tasks are masked, also one the cut would go through', () => {
		const secret = 'sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
		const key = 'the-key-of-this-run-0042';
		const at = Math.floor(JOB_TASK_LEFT_MAX_CHARS * 0.4) - 12;
		const p = build({ job, apiKey: key, tasks: { T1: `${'a'.repeat(at)} ${secret} ${'b'.repeat(30_000)} ${key}`, T2: `password=hunter2hunter2 ${key}` } });
		const text = JSON.stringify(p.tasks);
		for (const part of [secret, secret.slice(0, 11), key, 'hunter2']) {
			assert.ok(!text.includes(part), part);
		}
		assert.ok(text.includes('password='), 'only the secret itself goes');
	});

	test('a run that was interrupted: its last state has the job and the tasks', () => {
		const file = { version: 1, startedAt: '2026-12-25T09:00:00.000Z', savedAt: '2026-12-25T10:00:00.000Z', steps: 3, toolCalls: 3, whatWasDone: '1. Read.', progress: build({ job, tasks: { T2: 'left' } }) };
		const run = interruptedRunOf(JSON.stringify(file), undefined)!;
		assert.deepStrictEqual([run.progress.job, run.progress.tasks], [{ id: 'job-1', log: LOG }, { T2: 'left' }]);
	});

	test('the masks of protected locations go over the texts of the tasks, never over the job', () => {
		// (it would take a part of the id, of the log's name, and of the texts)
		const mask = (t: string) => t.replace(/1|agent/g, '#');
		const r = record({ whatWasDone: 'Read 1.', job, progress: progress({ job, tasks: { T1: 'read /agent/1', T2: 'x' } }) });
		const masked = mapRecordTexts(r, mask);
		assert.deepStrictEqual([masked.job, masked.progress!.job, masked.progress!.tasks, masked.whatWasDone], [job, job, { T1: 'read /#/#', T2: 'x' }, 'Read #.']);
		assert.deepStrictEqual(mapRecordTexts(job, mask, 'job'), job);
		// results from before CI-264 that are cleaned later
		const value = { agentGoal: 'agent 1', ...r };
		const cleaned = mapRunTexts(value, mask) as unknown as typeof value;
		assert.deepStrictEqual([cleaned.job, cleaned.progress!.job, cleaned.progress!.tasks!.T1, cleaned.agentGoal], [job, job, 'read /#/#', 'agent 1']);
		const empty = withoutRunTexts(value) as unknown as typeof value;
		assert.deepStrictEqual([empty.job, empty.progress!.job, empty.progress!.tasks], [job, job, { T1: PROTECTED_NOT_RECORDED, T2: PROTECTED_NOT_RECORDED }]);
	});

	test('a workflow node keeps the job; AnyAgent Web gets it without the texts of the tasks', () => {
		const r = record({ job, progress: progress({ job, tasks: { T1: 'left' } }) });
		assert.deepStrictEqual(compactAiAgentRecordForNode(r).job, job);
		for (const value of [r, JSON.stringify(r)]) {
			const shown = withoutRunDetailsForWeb({ self_defined_data: { Builder: value } });
			assert.ok(!JSON.stringify(shown).includes('left'));
			assert.deepStrictEqual(pickAiAgentRunRecord((shown.self_defined_data as Record<string, unknown>).Builder)!.job, job);
		}
	});

	test('an AI may write back every key of a value it read; it is told only the ones it needs', () => {
		const whole: Required<IAiAgentRunRecord> = {
			...record(), startedAt: '2027-01-01T10:00:00.000Z', model: 'm', provider: 'p', usedSettings: 's', error: 'e', changes: [], goalNotReached: true, fullRun: { file: 'f', id: 'i' }, trimmed: true, progress: progress(), round: 2, allRounds: ZERO_TOTALS,
			whatWasDone: 'w', wrappedUp: 't', intent: givenUp!, job, protectedLeftOut: true, otherProblems: { tickets: [] }
		};
		const value = { agentGoal: 'x', ...whole };
		assert.strictEqual(checkRunnableCardValue('ai_agent', value, 'Agent'), value);
		assert.deepStrictEqual(Object.keys(whole).filter(k => !(AI_AGENT_RUN_KEYS as readonly string[]).includes(k)).sort(), [...AI_AGENT_OTHER_RUN_KEYS].sort());
		assert.throws(() => checkRunnableCardValue('ai_agent', { ...value, jobs: 1 }, 'Agent'), /unknown key\(s\) 'jobs'/);
		assert.ok(!AI_AGENT_OTHER_RUN_KEYS.some(k => new RegExp(`\\b${k}\\b`).test(describeRunnableCardKeys('ai_agent', true))));
	});
});
