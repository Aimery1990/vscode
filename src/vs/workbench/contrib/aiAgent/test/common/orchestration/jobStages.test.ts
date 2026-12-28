/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { layoutJobGraph, linkLook, slowestLinks } from '../../../common/orchestration/jobGraphLayout.js';
import { JobEventInput, jobOfEvents, newJob } from '../../../common/orchestration/jobModel.js';
import { stagesOf } from '../../../common/orchestration/jobStages.js';

const AT = '2026-12-28T06:00:00.000Z';
const req = (n: number, stage?: string): JobEventInput => ({ e: 'req', id: `R${n}`, title: `Point ${n}`, doneWhen: [], ...(stage ? { stage } : {}) });
const LIST: readonly JobEventInput[] = [
	{ e: 'start', id: 'j', round: 1, request: 'Do it' },
	{ e: 'stage', id: 'S1', title: 'The data', needs: [] }, { e: 'stage', id: 'S2', title: 'The page', needs: ['S1'] }, { e: 'stage', id: 'S3', title: 'The help', needs: ['S1', 'S2'] },
	req(1, 'S1'), req(2, 'S1'), req(3, 'S2'), req(4, 'S3')
];
const now = (...more: JobEventInput[]) => stagesOf(jobOfEvents([...LIST, ...more].map(e => ({ ...e, at: AT })))!).map(s => `${s.stage?.title ?? 'none'} (${s.requirements.map(r => r.id).join(', ')}): ${s.state}`);
const states = (...more: JobEventInput[]) => now(...more).map(s => s.split(': ')[1]);

suite('UI-246 the requirements in stages', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a job without stages has none', () => {
		assert.deepStrictEqual(stagesOf(newJob('j', AT, 'Do it')), []);
	});

	test('before the check: only what the AI said it works on, and nothing is called finished', () => {
		assert.deepStrictEqual(now(), ['The data (R1, R2): not_begun', 'The page (R3): not_begun', 'The help (R4): not_begun']);
		assert.deepStrictEqual(states({ e: 'stage_now', id: 'S1' }), ['working', 'not_begun', 'not_begun']);
		assert.deepStrictEqual(states({ e: 'stage_now', id: 'S1' }, { e: 'stage_now', id: 'S3' }), ['worked_on', 'not_begun', 'working']);
		// (back to an earlier one)
		assert.deepStrictEqual(states({ e: 'stage_now', id: 'S1' }, { e: 'stage_now', id: 'S2' }, { e: 'stage_now', id: 'S1' }), ['working', 'worked_on', 'not_begun']);
		// (stopped: nobody works on anything)
		assert.deepStrictEqual(states({ e: 'stage_now', id: 'S1' }, { e: 'end', state: 'stopped' }), ['worked_on', 'not_begun', 'not_begun']);
	});

	test('the graph has the stages, what they build on and the final check; green is only what was checked', () => {
		const look = (...more: JobEventInput[]) => {
			const job = jobOfEvents([...LIST, ...more].map(e => ({ ...e, at: AT })))!;
			const l = layoutJobGraph(job, { direction: 'down', across: 3 });
			return [l.boxes.map(b => b.id).join(', '), ...l.edges.map(e => `${e.from} > ${e.to}: ${linkLook(job, e).state}`), slowestLinks(job, l).size];
		};
		assert.deepStrictEqual(look(), ['Stage 1, Stage 2, Stage 3, Final check', 'Stage 1 > Stage 2: open', 'Stage 1 > Stage 3: open', 'Stage 2 > Stage 3: open', 'Stage 3 > Final check: open', 0]);
		assert.deepStrictEqual(look({ e: 'req_state', id: 'R1', state: 'met' }, { e: 'req_state', id: 'R2', state: 'met' }).slice(1, 4), ['Stage 1 > Stage 2: met', 'Stage 1 > Stage 3: met', 'Stage 2 > Stage 3: open']);
	});

	test('after the check: as the requirements are, and those that belong to no stage stand behind', () => {
		const met = (...ns: number[]) => ns.map((n): JobEventInput => ({ e: 'req_state', id: `R${n}`, state: 'met' }));
		assert.deepStrictEqual(now(req(5), ...met(1, 3, 5), { e: 'req_state', id: 'R2', state: 'not_met', missing: 'x' }, { e: 'req_state', id: 'R4', state: 'open', now: 'not_checked', why: 'no screen' }),
			['The data (R1, R2): partly', 'The page (R3): met', 'The help (R4): not_checked', 'none (R5): met']);
		assert.deepStrictEqual(states(...met(1, 3, 4), { e: 'req_state', id: 'R2', state: 'open', now: 'correcting', why: 'x' }), ['correcting', 'met', 'met']);
		assert.deepStrictEqual(states(...met(1, 2, 4), { e: 'req_state', id: 'R3', state: 'not_met' }), ['met', 'not_met', 'met']);
		assert.deepStrictEqual(states(...met(1, 3, 4), { e: 'req_state', id: 'R2', state: 'dropped' }), ['met', 'met', 'met']);
	});
});
