/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { calledLines, callsBefore, callsOf } from '../../../common/orchestration/howCalled.js';
import { applyJobEvent, IJob, IJobTask, JobEvent, JobEventInput, newJob, stepOf, taskOf } from '../../../common/orchestration/jobModel.js';

const AT = '2026-12-25T12:00:00.000Z';

/** One task: what its only step makes, whether it is done, and what the task needs. */
interface ITask { readonly makes?: readonly string[]; readonly open?: true; readonly needs?: readonly string[]; readonly parent?: string; readonly by?: IJobTask['by']; readonly repairs?: string }

function jobOf(tasks: Readonly<Record<string, ITask>>): IJob {
	const job = newJob('job1', AT, 'Make a program');
	const add = (...events: JobEventInput[]) => events.forEach(e => applyJobEvent(job, { ...e, at: AT } as JobEvent));
	for (const [id, t] of Object.entries(tasks)) {
		add({ e: 'task', id, parent: t.parent, title: `Task ${id}`, serves: [], output: 'change', doneWhen: ['it is there'], size: 'small', by: t.by ?? 'plan', repairs: t.repairs });
		add(...(t.needs ?? []).map((on): JobEventInput => ({ e: 'need', task: id, on, kind: 'completion', state: 'met' })));
		if (t.makes) {
			add({ e: 'plan', task: id, v: 1, by: 'planner' }, { e: 'step', id: `${id}/S1`, title: 'Make it', expected: ['it is there'], calledLike: t.makes }, { e: 'step_state', id: `${id}/S1`, state: t.open ? 'running' : 'accepted' });
		}
		add({ e: 'task_state', task: id, state: t.open ? 'running' : 'completed' });
	}
	return job;
}

/** What is said, by who made it. */
const told = (tasks: Readonly<Record<string, ITask>>, id: string) => {
	const job = jobOf(tasks);
	return callsBefore(job, taskOf(job, id)!).split('\n').slice(1);
};

suite('AI-07 howCalled: how new things are called', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a task reads what it builds on, also what that builds on, and what it made itself so far', () => {
		const chain = { T1: { makes: ['read(text)'] }, T2: { needs: ['T1'], makes: ['sums(book)', 'Read(text)'] }, T3: { needs: ['T2'], makes: ['show(rows)'], open: true as const }, T4: { makes: ['other()'] } };
		assert.deepStrictEqual(told(chain, 'T3'), ['T1 Task T1:', '- read(text)', 'T2 Task T2:', '- sums(book)']);
		assert.deepStrictEqual([told(chain, 'T1'), told({ T1: { needs: [] } }, 'T1')], [['Made before in this task:', '- read(text)'], []]);
	});

	test('a split task gives what its parts made, and a part reads what the whole waits for', () => {
		const split = { T1: {}, 'T1.1': { parent: 'T1', makes: ['a()'] }, 'T1.2': { parent: 'T1', makes: ['b()'], needs: ['T1.1'] }, T2: { needs: ['T1'], open: true as const }, 'T2.1': { parent: 'T2', open: true as const } };
		const both = ['T1 Task T1:', '- a()', '- b()'];
		assert.deepStrictEqual([told(split, 'T2'), told(split, 'T2.1'), told(split, 'T1.2').slice(0, 2)], [both, both, ['T1.1 Task T1.1:', '- a()']]);
	});

	test('a correction keeps to the calls, and whoever comes after it knows that it may be otherwise now', () => {
		const repair = { T1: { makes: ['total(list)'] }, T3: { by: 'repair' as const, repairs: 'T1' }, T2: { needs: ['T1', 'T3'], open: true as const } };
		assert.deepStrictEqual(told({ T1: repair.T1, T3: { ...repair.T3, open: true } }, 'T3'), ['T1 Task T1 (keep to it, unless this is what has to be corrected):', '- total(list)']);
		assert.deepStrictEqual(told(repair, 'T2'), ['T1 Task T1 (T3 corrected it since: where that says something else, it counts):', '- total(list)']);
	});

	test('what the final check adds may touch everything, so it reads all calls', () => {
		assert.deepStrictEqual(told({ T1: { makes: ['a()'] }, T2: { makes: ['b()'] }, T3: { by: 'acceptance', open: true } }, 'T3'), ['T1 Task T1:', '- a()', 'T2 Task T2:', '- b()']);
	});

	test('hundreds of lines are not all told', () => {
		const lines = told({ T1: { makes: Array.from({ length: 400 }, (_, i) => `function_number_${i}(with, some, arguments)`) }, T2: { needs: ['T1'], open: true } }, 'T2');
		assert.ok(lines.length > 100 && lines.join('\n').length < 9_000, String(lines.length));
	});

	test('the lines as a model sent them, and as they stand with their step', () => {
		assert.deepStrictEqual([calledLines(['a()', ' ', { call: 'b()', gives: 1 }]), calledLines('a()'), calledLines(undefined)], [['a()', '{"call":"b()","gives":1}'], ['a()'], []]);
		const step = (makes?: readonly string[]) => stepOf(jobOf({ T1: { makes: makes ?? [] } }), 'T1/S1')!;
		assert.deepStrictEqual([callsOf(step(['a()'])).split('\n').slice(1), callsOf(step())], [['- a()'], '']);
	});
});
