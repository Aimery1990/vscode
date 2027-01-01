/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { layoutJobGraph, linkLook } from '../../../common/orchestration/jobGraphLayout.js';
import { oneAiNow } from '../../../common/orchestration/atWork.js';
import { stepsFor, stepsOfWork } from '../../../common/orchestration/oneAiSteps.js';
import { endBoxes, endBoxId, endBoxNow } from '../../../common/orchestration/finalCheck.js';
import { JobEvent, JobEventInput, jobOfEvents, newJob, ONE_AI } from '../../../common/orchestration/jobModel.js';
import { casesFor, requirementStands, stagesOf, standsLine, triesFor, triesOf } from '../../../common/orchestration/jobStages.js';

const AT = '2026-12-28T06:00:00.000Z';
const req = (n: number, stage?: string): JobEventInput => ({ e: 'req', id: `R${n}`, title: `Point ${n}`, doneWhen: [], ...(stage ? { stage } : {}) });
const LIST: readonly JobEventInput[] = [
	{ e: 'start', id: 'j', round: 1, request: 'Do it', flow: ONE_AI },
	{ e: 'task', id: 'T1', title: 'Do it', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' }, { e: 'plan', task: 'T1', v: 1, by: 'program' }, { e: 'step', id: 'T1/S1', title: 'Do it', expected: [] },
	{ e: 'phase', phase: 'working' }, { e: 'attempt', on: 'T1/S1', n: 1, start: 'first' },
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
		assert.deepStrictEqual(now(), ['The data (R1, R2): unknown', 'The page (R3): unknown', 'The help (R4): unknown']);
		assert.deepStrictEqual(states({ e: 'stage_now', id: 'S1' }), ['working', 'not_begun', 'not_begun']);
		assert.deepStrictEqual(states({ e: 'stage_now', id: 'S1' }, { e: 'stage_now', id: 'S3' }), ['worked_on', 'not_said', 'working']);
		// (back to an earlier one)
		assert.deepStrictEqual(states({ e: 'stage_now', id: 'S1' }, { e: 'stage_now', id: 'S2' }, { e: 'stage_now', id: 'S1' }), ['working', 'worked_on', 'not_begun']);
		// (stopped: nobody works on anything)
		assert.deepStrictEqual(states({ e: 'stage_now', id: 'S1' }, { e: 'end', state: 'stopped' }), ['worked_on', 'not_begun', 'not_begun']);
	});

	/** The job after each of these groups of events. */
	const played = (...groups: readonly (readonly JobEventInput[])[]) => groups.map((_, i) => {
		const events = [...LIST, ...groups.slice(0, i + 1).flat()].map((e): JobEvent => ({ ...e, at: AT }));
		return { job: jobOfEvents(events)!, events };
	});
	const on = 'T1/S1';
	const look: JobEventInput[] = [{ e: 'report', on, n: 1, by: 'text', text: 'done' }, { e: 'checking', on, n: 1 }];
	const wrong: JobEventInput[] = [
		...[1, 3, 4].map((n): JobEventInput => ({ e: 'req_state', id: `R${n}`, state: 'met' })), { e: 'req_state', id: 'R2', state: 'not_met', missing: 'x' },
		{ e: 'judge', on, n: 1, by: 'rule', progress: 'partial', decision: 'retry', why: 'x' }, { e: 'attempt', on, n: 2, start: 'retry' }, { e: 'req_state', id: 'R2', state: 'open', now: 'correcting', why: 'x' }
	];
	const end: JobEventInput[] = [{ e: 'req_state', id: 'R2', state: 'met' }, { e: 'judge', on, n: 2, by: 'rule', progress: 'progress', decision: 'continue', why: 'x' }, { e: 'end', state: 'done' }];

	test('each requirement in every phase, the boxes at the end, and the line about now', () => {
		const seen = played(
			[], [{ e: 'req_now', working: ['R1'] }, { e: 'stage_now', id: 'S1' }], [{ e: 'req_now', working: ['R3', 'R4'] }, { e: 'action', on, n: 1, no: 1, tool: 'anyagent_run_command', target: 'npm test', state: 'running' }],
			look, [{ e: 'req_now', checking: ['R1'] }, { e: 'req_now', checking: ['R2'] }], wrong, [{ e: 'checking', on, n: 2 }], end
		).map(({ job, events }) => {
			const now = oneAiNow(job, events);
			return [
				job.requirements.map(r => requirementStands(job, r, !job.end)).join(' '),
				endBoxes(job).flat().map(b => `${endBoxId(b)}: ${endBoxNow(job, b, !job.end).label}`).join(', '),
				now && [now.words, now.place].filter(x => x).join(' | ')
			];
		});
		const BEFORE = 'Read the task: Done, Work: ', LATER = ', Corrections: To come, Check again: To come, Result: To come';
		assert.deepStrictEqual(seen, [
			['unknown unknown unknown unknown', `${BEFORE}Working, Check: To come${LATER}`, 'working'],
			['working not_begun not_begun not_begun', `${BEFORE}Working, Check: To come${LATER}`, 'working | R1 \u00b7 Stage 1 The data'],
			['worked_on not_said working working', `${BEFORE}Working, Check: To come${LATER}`, 'running a command | Stage 2, Stage 3'],
			['checking checking checking checking', `${BEFORE}Done, Check: Checking${LATER}`, 'checking all 4 requirements | Check'],
			['tried checking worked_on worked_on', `${BEFORE}Done, Check: Checking R2${LATER}`, 'checking R2 | Check, 1 of 4 tried'],
			['met correcting met met', `${BEFORE}Done, Check: Found 1 to correct, Corrections: Correcting, Check again: To come, Result: To come`, 'working | Corrections: R2'],
			['met checking met met', `${BEFORE}Done, Check: Found 1 to correct, Corrections: Done, Check again: Checking again, Result: To come`, 'checking the corrections of R2 | Check'],
			['met met met met', `${BEFORE}Done, Check: Found 1 to correct, Corrections: Done, Check again: All put right, Result: Done`, undefined]
		]);
	});

	test('what the engine sends: a call for all requirements names none, and then nobody says that the others have not begun', () => {
		const action = (no: number): JobEventInput => ({ e: 'action', on, n: 1, no, tool: 'anyagent_read_file', target: 'a.txt', state: 'ok' });
		const seen = played(
			[action(1)], [{ e: 'req_now', working: ['R1'] }, { e: 'stage_now', id: 'S1' }, action(2)], [{ e: 'req_now', working: [] }, action(3)], [{ e: 'req_now', working: ['R3'] }, { e: 'stage_now', id: 'S2' }, action(4)]
		).map(({ job, events }) => [standsLine(job, true), stagesOf(job).map(s => s.state).join(' '), oneAiNow(job, events)!.place]);
		// (the name of the step says the requirement: "Step 2 Work on R1")
		assert.deepStrictEqual(seen, [
			['4 not checked yet', 'unknown unknown unknown', undefined],
			['1 being worked on, 3 not begun', 'working not_begun not_begun', 'Stage 1 The data'],
			['1 worked on, 3 not checked yet', 'worked_on unknown unknown', 'all requirements'],
			['1 being worked on, 1 worked on, 2 not checked yet', 'worked_on working unknown', 'Stage 2 The page']
		]);
	});

	test('UI-272: a new part without its points is for none of those before it; nobody says that a stage has not begun until the AI says what it does', () => {
		const action = (no: number): JobEventInput => ({ e: 'action', on, n: 1, no, tool: 'anyagent_edit_file', target: 'a.txt', state: 'ok' });
		const part = (n: number, unsaid?: true): JobEventInput => ({ e: 'part', id: `P${n}`, title: `Part ${n}`, ...(unsaid ? { unsaid } : {}) });
		// (as in the run of 2026-12-31: one look at the check, for R3 of stage 2; then the changes for stage 1, without a word)
		const all = played(
			[part(1), { e: 'req_now', working: ['R3'] }, { e: 'stage_now', id: 'S2' }, action(1)], [part(2, true), action(2)], [part(3, true), action(3)],
			[{ e: 'req_now', working: ['R1', 'R2'], part: true }, { e: 'stage_now', id: 'S1' }, action(4)], [part(4), { e: 'req_now', working: ['R2', 'R3'] }, action(5)]
		);
		const seen = all.map(({ job, events }) => [stagesOf(job).map(s => s.state).join(' '), oneAiNow(job, events)!.place, stepsOfWork(job).map(w => w.unsaid ? '?' : w.serves.join('+')).join(' ')]);
		assert.deepStrictEqual(seen, [
			['not_said working not_begun', 'R3 \u00b7 Stage 2 The page', 'R3'],
			// (a guess: the first stage nobody named)
			['probably_working worked_on not_begun', 'probably Stage 1 The data', 'R3 ?'],
			['probably_working worked_on not_begun', 'probably Stage 1 The data', 'R3 ? ?'],
			// (what it says is true of the whole part, not of the one before it)
			['working worked_on not_begun', 'R1 and R2 \u00b7 Stage 1 The data', 'R3 ? R1+R2'],
			['working working not_begun', 'R2 and R3 \u00b7 Stage 1, Stage 2', 'R3 ? R1+R2 R2+R3']
		]);
		assert.deepStrictEqual(standsLine(all[1].job, true), '1 worked on, 3 not named by the AI yet');
		assert.deepStrictEqual(all[1].job.requirements.map(r => requirementStands(all[1].job, r, true)), ['not_said', 'not_said', 'worked_on', 'not_said'], 'of a single requirement nothing is guessed');
		// (never told: the stage it probably was; each stage named before: the last one that was worked on)
		const on3 = (...ids: string[]): JobEventInput => ({ e: 'req_now', working: ids });
		const later = played([part(1, true), action(1), part(2), on3('R4'), action(2)], [{ e: 'end', state: 'stopped' }]);
		const each = played([part(1), on3('R1'), action(1), on3('R4'), action(2), on3('R3'), action(3), part(2, true), action(4)], [{ e: 'end', state: 'stopped' }]);
		assert.deepStrictEqual([...later, ...each].map(({ job }) => stagesOf(job).map(s => s.state).join(' ')), [
			'probably_worked_on not_said working', 'probably_worked_on not_said worked_on', 'worked_on probably_working worked_on', 'worked_on worked_on worked_on'
		]);
		// (the program says what it works on: that is not what it did before)
		const [told] = played([part(1, true), action(1), { e: 'req_now', working: ['R1'] }, action(2)]);
		assert.deepStrictEqual(told.job.tasks[0].steps[0].attempts[0].actions.map(x => [x.unsaid, x.serves]), [[true, undefined], [undefined, ['R1']]]);
		// (all of them, said afterwards)
		const [both] = played([part(1, true), action(1), { e: 'req_now', working: [], part: true }, action(2)]);
		assert.deepStrictEqual(both.job.tasks[0].steps[0].attempts[0].actions.map(x => [x.unsaid, x.serves]), [[undefined, undefined], [undefined, undefined]]);
	});

	test('the commands of the look: under their cases, the one that runs in the line about now, and one that was cut off does not run', () => {
		const c = (n: number): JobEventInput => ({ e: 'case', id: `${on}/C${n}`, covers: `Point ${n}`, what: `case ${n}`, how: 'look', kind: 'new', by: 'verifier' });
		const list = [1, 2].flatMap((n): JobEventInput[] => [{ e: 'req', id: `R${n}`, title: `Point ${n}`, doneWhen: [`case ${n}`] }, c(n)]);
		const tried = (no: number, cases: number[], ms?: number): JobEventInput => ({ e: 'look_try', on, n: 1, no, command: `try ${no}`, cases: cases.map(x => `${on}/C${x}`), ...(ms ? { ms } : {}) });
		const seen = played([...list, ...look, { e: 'req_now', checking: ['R1'] }, tried(1, [1])], [tried(1, [1, 2], 5), tried(2, [])], [{ e: 'end', state: 'stopped' }]).map(({ job, events }) => [
			[...triesFor(job, !job.end)].map(([id, all]) => `${id.slice(-2)}: ${all.map(x => `${x.t.no} ${x.runs}`)}`), triesOf(job, job.tasks[0].steps[0].attempts[0], !job.end).map(x => x.runs), oneAiNow(job, events)?.words
		]);
		assert.deepStrictEqual(seen, [
			[['C1: 1 true'], [true], 'running a command to check R1'], [['C1: 1 false', 'C2: 1 false'], [false, true], 'running a command'], [['C1: 1 false', 'C2: 1 false'], [false, false], undefined]
		]);
	});

	test('a run that was cut off, or stopped, does not look as if somebody worked on it or it was right', () => {
		const [cut, stopped, nobody] = [[{ e: 'req_now', working: ['R1'] }, ...look], [{ e: 'req_now', working: ['R1'] }, { e: 'end', state: 'stopped' }], [...look, { e: 'judge', on, n: 1, by: 'program', progress: 'progress', decision: 'continue', why: 'Nobody looked' }, { e: 'end', state: 'not_done' }]] as JobEventInput[][];
		assert.deepStrictEqual([cut, stopped, nobody].map(more => {
			const [{ job }] = played(more);
			return [standsLine(job, false), endBoxNow(job, { kind: 'look', n: 0 }, false).label];
		}), [['1 worked on, 3 not checked yet', 'Interrupted'], ['1 worked on, 3 not begun', 'Not reached'], ['4 not checked yet', 'Not checked']]);
	});

	test('what was done and checked for a requirement: by what the record says; what is for all of them, or for none, is under none', () => {
		const action = (no: number): JobEventInput => ({ e: 'action', on, n: 1, no, tool: 'read_file', target: 'a.txt', state: 'ok' });
		const c = (n: number, covers: string, what: string): JobEventInput => ({ e: 'case', id: `${on}/C${n}`, covers, what, how: 'look', kind: 'new', by: 'verifier' });
		const [{ job }] = played([
			{ e: 'req', id: 'R1', title: 'Red', quote: 'Make it red', doneWhen: ['it is red', 'it opens', 'no error'] }, { e: 'req', id: 'R2', title: 'Blue', quote: 'Make it blue', doneWhen: ['it opens', 'no error'] },
			{ e: 'req', id: 'R3', title: 'Fast', doneWhen: ['no error'] }, { e: 'req', id: 'R4', title: 'Small', doneWhen: ['no error'] },
			c(1, 'Make it red', 'it is red'), c(2, 'Make it blue', 'it opens'), c(3, 'somebody', 'no error'), c(4, 'Make it red', 'something else'),
			action(1), { e: 'req_now', working: ['R1', 'R2'] }, action(2), { e: 'req_now', working: ['R2'] }, action(3), { e: 'req_now', working: ['R1', 'R2', 'R3', 'R4'] }, action(4), { e: 'req_now', working: [] }, action(5)
		]);
		assert.deepStrictEqual([[...stepsFor(stepsOfWork(job))].map(([id, all]) => [id, ...all.flatMap(w => w.actions.map(a => a.no))]), [...casesFor(job)].map(([id, all]) => [id, ...all.map(x => x.id)])],
			[[['R1', 2], ['R2', 2, 3]], [['R1', `${on}/C1`, `${on}/C4`], ['R2', `${on}/C2`]]]);
	});

	test('the graph has the stages inside of the work; green is only what is over', () => {
		const look = (...more: JobEventInput[]) => {
			const job = jobOfEvents([...LIST, ...more].map(e => ({ ...e, at: AT })))!;
			const l = layoutJobGraph(job, { direction: 'down', across: 3 });
			return [l.boxes.map(b => b.id).join(', '), ...l.edges.map(e => `${e.from} > ${e.to}: ${linkLook(job, e).state}`)];
		};
		const BOXES = 'Read the task, Work, Stage 1, Stage 2, Stage 3, Check, Corrections, Check again, Result';
		assert.deepStrictEqual(look(), [BOXES, 'Read the task > Work: met', 'Work > Check: open', 'Check > Corrections: open', 'Corrections > Check again: open', 'Check again > Result: open']);
		assert.deepStrictEqual(look(...[1, 2].map((n): JobEventInput => ({ e: n === 1 ? 'report' : 'checking', on: 'T1/S1', n: 1, by: 'text', text: 'done' } as JobEventInput))).slice(2, 4), ['Work > Check: met', 'Check > Corrections: open']);
	});

	test('after the check: as the requirements are, and those that belong to no stage stand behind', () => {
		const met = (...ns: number[]) => ns.map((n): JobEventInput => ({ e: 'req_state', id: `R${n}`, state: 'met' }));
		assert.deepStrictEqual(now(req(5), ...met(1, 3, 5), { e: 'req_state', id: 'R2', state: 'not_met', missing: 'x' }, { e: 'req_state', id: 'R4', state: 'open', now: 'not_checked', why: 'no screen' }),
			['The data (R1, R2): partly', 'The page (R3): met', 'The help (R4): not_checked', 'none (R5): met']);
		assert.deepStrictEqual(states(...met(1, 3, 4), { e: 'req_state', id: 'R2', state: 'open', now: 'correcting', why: 'x' }), ['correcting', 'met', 'met']);
		assert.deepStrictEqual(states(...met(1, 2, 4), { e: 'req_state', id: 'R3', state: 'not_met' }), ['met', 'not_met', 'met']);
		assert.deepStrictEqual(states(...met(1, 3, 4), { e: 'req_state', id: 'R2', state: 'dropped' }), ['met', 'met', 'met']);
	});

	test('UI-248: some checks of a requirement passed and others gave no result: it is partly checked as long as the run goes on; UI-255: when it is over, not checked is one state on every level, and the numbers say the rest', () => {
		const wants = (n: number, ...doneWhen: string[]): JobEventInput => ({ e: 'req', id: `R${n}`, title: `Point ${n}`, doneWhen, stage: `S${Math.max(1, n - 1)}` });
		const point = (n: number, r: string): JobEventInput => ({ e: 'case', id: `${on}/C${n}`, covers: r, what: `Point ${n}`, how: 'look', kind: 'new', by: 'verifier' });
		const got = (n: number, got: 'pass' | 'unclear'): JobEventInput => ({ e: 'got', on, n: 1, id: `${on}/C${n}`, got });
		const open = (n: number): JobEventInput => ({ e: 'req_state', id: `R${n}`, state: 'open', now: 'not_checked', why: 'no screen' });
		const { job } = played([
			wants(1, 'Point 1', 'Point 2'), wants(2, 'Point 3'), wants(3, 'Point 4'),
			point(1, 'R1'), point(2, 'R1'), point(3, 'R2'), point(4, 'R3'),
			...look, got(1, 'pass'), got(2, 'unclear'), got(3, 'unclear'), got(4, 'pass'), open(1), open(2), { e: 'req_state', id: 'R3', state: 'met' }, open(4), { e: 'end', state: 'done' }
		])[0];
		assert.deepStrictEqual(job.requirements.map(r => requirementStands(job, r, false)), ['not_checked', 'not_checked', 'met', 'not_checked']);
		assert.deepStrictEqual(job.requirements.map(r => requirementStands(job, r, true)), ['partly_checked', 'not_checked', 'met', 'not_checked']);
		assert.deepStrictEqual(stagesOf(job)[0].points, { failed: 0, not_checked: 2, passed: 1 });
		assert.deepStrictEqual(stagesOf(job).map(s => s.state), ['not_checked', 'met', 'not_checked']);
	});
});
