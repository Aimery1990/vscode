/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { finishedWithout } from '../../../common/orchestration/finishedWithout.js';
import { JobEvent } from '../../../common/orchestration/jobModel.js';

suite('CI-300 whether the work was finished without the requests nobody answered', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const at = (minute: number) => `2026-12-28T15:${String(minute).padStart(2, '0')}:00.000Z`;
	const on = 'T1/S1';
	const events: JobEvent[] = [
		{ e: 'attempt', on, n: 1, start: 'first', at: at(1) }, { e: 'checking', on, n: 1, at: at(10) }, { e: 'step_state', id: on, state: 'running', at: at(20) },
		{ e: 'attempt', on, n: 2, start: 'retry', at: at(20) }, { e: 'checking', on, n: 2, at: at(30) }, { e: 'step_state', id: on, state: 'accepted', at: at(40) }
	];

	test('asked for while it was worked on, and checked after that', () => {
		assert.deepStrictEqual([[at(5)], [at(25)], [at(5), at(25)]].map(t => finishedWithout(events, t)), [true, true, true]);
	});

	test('asked for by a check, after the last check, or no check at all', () => {
		assert.deepStrictEqual([[at(15)], [at(35)], [at(45)], [at(5), at(35)]].map(t => finishedWithout(events, t)), [false, false, false, false]);
		assert.strictEqual(finishedWithout(events.slice(0, 1), [at(5)]), false);
	});
});
