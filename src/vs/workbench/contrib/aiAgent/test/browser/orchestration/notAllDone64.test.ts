/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { stepVisual, taskVisual } from '../../../browser/orchestration/jobIcons.js';
import { planSteps } from '../../../common/orchestration/jobModel.js';
import { act, EngineBench, planOf, proof, say, write } from './engineBench.js';

/** AI-64: a step is taken after two send-backs, also when a test of it failed. That must not look like "Done conditionally", where only something could not be checked. */
suite('AI-64 a task that was taken although a test failed', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('its icon and that of its step say that somebody has to look; a test without a result stays calm', async () => {
		const run = async (command: string) => {
			const b: EngineBench = disposables.add(new EngineBench({}, {
				planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }]), cases: () => ({ cases: [proof('a.txt says red', 'has a.txt red'), proof('It opens', command)] }),
				judge: (_u, n) => ({ progress: 'none', decision: 'retry', why: 'It is not there', causes: [], next: `Write it, way ${n}`, wrong_cases: [] }),
				work: { T1: ['red one', 'red two', 'red three'].flatMap(w => [act(write('a.txt', w)), say('It is red.')]) }
			}, {
				// (a window that never opens gives no result; b.txt is not there)
				runCheck: async command => command.startsWith('win ') ? { exitCode: 124, output: '', timedOut: true, changed: [], ms: 1 } : { exitCode: command.includes('b.txt') || !b.files.has('a.txt') ? 1 : 0, output: 'looked', changed: [], ms: 1 }
			}));
			const { job } = await b.run();
			const [t] = job.tasks;
			const [task, step] = [taskVisual(job, t, false), stepVisual(planSteps(t)[0], false)];
			return [task.tone, step.tone, task.icon.id === step.icon.id, b.story().join('\n')];
		};
		const failed = await run('has b.txt red');
		assert.deepStrictEqual(failed.slice(0, 3), ['warn', 'warn', true], String(failed[3]));
		const open = await run('win a.txt');
		assert.deepStrictEqual(open.slice(0, 3), ['ok', 'ok', true], String(open[3]));
	});
});
