/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { runOneAi } from '../../../browser/orchestration/oneAi.js';
import { RUN_COMMAND_TOOL } from '../../../common/codingTools.js';
import { endBoxes, endBoxId, endBoxNow } from '../../../common/orchestration/finalCheck.js';
import { GRAPH_BOX, IJobGraphLayout, layoutJobGraph } from '../../../common/orchestration/jobGraphLayout.js';
import { applyJobEvent, JobEvent, JobEventInput, newJob, ONE_AI } from '../../../common/orchestration/jobModel.js';
import { ONE_AI_STAGES, OneAiStage, oneAiStageAt } from '../../../common/orchestration/oneAiStages.js';
import { LIST_POINTS_TOOL, TRY_COMMAND_TOOL } from '../../../common/orchestration/oneAiText.js';
import { act, EngineBench, IScript, say, write } from './engineBench.js';

const CHECK = 'node check.js';
const PRINTS: Readonly<Record<string, string>> = { none: 'nothing: 1', off: 'plays: false\nstops: true', on: 'plays: true\nstops: true', half: 'plays: true\nstops: false' };
const NAMES = 'Read the task, Work, Check, Corrections, Check again, Result';
const ORDER = Object.keys(ONE_AI_STAGES) as OneAiStage[];

/** A layout without the stages of the work: what must be the same from the first event to the last. */
const fixedPart = (l: IJobGraphLayout) => JSON.stringify([l.width, l.height, l.boxes.filter(b => b.end), l.edges]);

/** The same events once more, one by one, as the page gets them. */
function played(events: readonly JobEvent[]) {
	const job = newJob('again', events[0].at, '');
	const at: OneAiStage[] = [];
	const looks = { down: new Set<string>(), right: new Set<string>() };
	for (const e of events) {
		applyJobEvent(job, e);
		if (!job.oneAi) {
			continue;
		}
		assert.strictEqual(endBoxes(job).flat().map(endBoxId).join(', '), NAMES);
		(['down', 'right'] as const).forEach(direction => looks[direction].add(fixedPart(layoutJobGraph(job, { direction, across: 3 }))));
		if (!job.end && at.at(-1) !== oneAiStageAt(job)) {
			at.push(oneAiStageAt(job));
		}
		// (at every moment: what comes later has not begun, and is not green)
		const states = ORDER.map(kind => endBoxNow(job, { kind, n: 0 }, !job.end).state);
		const now = ORDER.indexOf(oneAiStageAt(job));
		if (now < 5) {
			assert.ok(states.slice(now + 1).every((s, i) => s === (job.end ? 'not_run' : now + 1 + i === 1 ? s : 'waiting')), `${e.e}: ${states}`);
		}
	}
	assert.deepStrictEqual([looks.down.size, looks.right.size], [1, 1], 'nothing comes, goes or moves');
	return { at: at.map(x => ONE_AI_STAGES[x]).join(', '), end: ORDER.map(kind => { const { state, label } = endBoxNow(job, { kind, n: 0 }, false); return `${state} ${label}`; }), job };
}

suite('UI-259 the graph of one AI has all of its stages from the first moment', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const POINTS = { points: [{ from: 'request', point: 'It plays by itself', cases: ['The player plays by itself'] }, { from: 'request', point: 'It can be stopped', cases: ['The button stops it'] }] };
	const first = (player: string) => [act(write('player.js', player)), say('It plays now.')];
	function bench(script: Omit<IScript, 'work'> & { work: IScript['work'][string] }): EngineBench {
		const b: EngineBench = disposables.add(new EngineBench({ 'player.js': 'none' }, {
			bare: true, list: () => act({ name: LIST_POINTS_TOOL, args: POINTS }),
			look: (_user, n) => !n ? act({ name: TRY_COMMAND_TOOL, args: { command: CHECK } }) : { right: [...(b.files.get('player.js') === 'on' ? [{ case: '1.1', call: 1, quote: 'plays: true' }] : []), { case: '2.1', call: 1, quote: 'stops: true' }, { case: '3.1', call: 1, quote: 'stops: true' }], ...(b.files.get('player.js') === 'off' ? { wrong: [{ case: '1.1', what: 'It does not play', call: 1, quote: 'plays: false' }] } : {}) },
			...script, work: { T1: script.work }
		}, { request: 'Make it play by itself', runCheck: async () => ({ exitCode: 0, output: PRINTS[b.files.get('player.js')!], ms: 1000, changed: [] }) }));
		return b;
	}
	const run = async (script: Parameters<typeof bench>[0]) => {
		const b = bench(script);
		await b.run(runOneAi);
		return played(b.store.events);
	};

	test('real runs of the engine: every stage it goes through is one of the graph, in this order; what was not needed is passed over', async () => {
		const good = await run({ work: first('on') });
		assert.deepStrictEqual([good.at, good.end], ['Read the task, Work, Check, Result', ['passed Done', 'passed Done', 'passed Passed', 'passed_over Not needed', 'passed_over Not needed', 'passed Done']]);

		const corrected = await run({ work: [...first('off'), act(write('player.js', 'on')), say('Now it really plays.')], seenAgain: () => ({ right: [{ n: 1, quote: 'plays: true' }] }) });
		assert.deepStrictEqual([corrected.at, corrected.end], [NAMES, ['passed Done', 'passed Done', 'repaired Found 1 to correct', 'passed Done', 'passed All put right', 'passed Done']]);

		const broken = await run({ work: [...first('off'), act(write('player.js', 'half')), say('Now it really plays.')], seenAgain: () => ({ right: [{ n: 1, quote: 'plays: true' }], wrong: [{ n: 2, what: 'It cannot be stopped', quote: 'stops: false' }, { n: 3, what: 'It cannot be stopped', quote: 'stops: false' }] }) });
		assert.deepStrictEqual([broken.at, broken.end[4].split(' ')[0], broken.end[5].split(' ')[0]], [NAMES, 'problems', 'problems'], 'what the corrections broke is not called put right');
	});

	test('a run that is stopped: the stage it was in says so, and what it did not reach is not green', async () => {
		const NOT = 'not_run Not reached';
		const working: EngineBench = bench({ work: [act(write('player.js', 'on')), () => { working.stop.cancel(); return say(''); }] });
		await working.run(runOneAi);
		assert.deepStrictEqual(played(working.store.events).end.slice(1), ['stopped Stopped here', NOT, NOT, NOT, NOT]);

		const checking: EngineBench = bench({ work: first('on'), look: () => { checking.stop.cancel(); return act({ name: TRY_COMMAND_TOOL, args: { command: CHECK } }); } });
		await checking.run(runOneAi);
		assert.deepStrictEqual(played(checking.store.events).end, ['passed Done', 'passed Done', 'stopped Stopped here', NOT, NOT, NOT]);

		const correcting: EngineBench = bench({ work: [...first('off'), () => { correcting.stop.cancel(); return act({ name: RUN_COMMAND_TOOL, args: { command: 'x' } }); }] });
		await correcting.run(runOneAi);
		assert.deepStrictEqual(played(correcting.store.events).end.slice(2), ['repaired Found 1 to correct', 'stopped Stopped here', NOT, NOT]);
	});

	test('before the task is there, a list that came to nothing, a check that did not run, and Continue', () => {
		const AT = '2026-12-29T18:00:00.000Z';
		const job = newJob('J', AT, 'Do it');
		const add = (second: number, ...all: JobEventInput[]) => all.forEach(e => applyJobEvent(job, { ...e, at: `2026-12-29T18:00:${String(second).padStart(2, '0')}.000Z` }));
		const now = (live = !job.end) => ORDER.map(kind => endBoxNow(job, { kind, n: 0 }, live).label).join(', ');
		const on = 'T1/S1';
		add(0, { e: 'start', id: 'J', round: 1, request: 'Do it', flow: ONE_AI });
		assert.strictEqual(now(), 'Getting ready, To come, To come, To come, To come, To come');
		add(1, { e: 'task', id: 'T1', title: 'Do it', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' }, { e: 'plan', task: 'T1', v: 1, by: 'program' }, { e: 'step', id: on, title: 'Do it', expected: [] }, { e: 'attempt', on, n: 1, start: 'first' });
		assert.deepStrictEqual([now(), now(false)], ['Writing the list, Working, To come, To come, To come, To come', 'Not finished, Interrupted, Not reached, Not reached, Not reached, Not reached']);
		add(2, { e: 'report', on, n: 1, by: 'text', text: 'done' }, { e: 'judge', on, n: 1, by: 'program', progress: 'progress', decision: 'continue', why: 'Nobody looked' }, { e: 'end', state: 'done' });
		assert.deepStrictEqual(now().split(', ').slice(2, 5), ['Not checked', 'Not run', 'Not run'], 'nobody knows whether corrections were needed');
		// what the run before came to says nothing of this one
		add(3, { e: 'start', id: 'J', round: 2, request: 'Do it', flow: ONE_AI }, { e: 'req', id: 'R1', title: 'It is done', doneWhen: [] });
		assert.strictEqual(now().split(', ').slice(2).join(', '), 'To come, To come, To come, To come');
		add(4, { e: 'attempt', on, n: 2, start: 'resume' });
		assert.strictEqual(now(), 'Done, Working, To come, To come, To come, To come');
	});

	test('the stages of the work stand inside of its box, and no box lies on another one', () => {
		const frames = { down: new Set<string>(), right: new Set<string>() };
		for (let n = 0; n <= 8; n++) {
			const job = newJob('J', '2026-12-29T18:00:00.000Z', 'Do it');
			const all: JobEventInput[] = [{ e: 'start', id: 'J', round: 1, request: 'Do it', flow: ONE_AI }, { e: 'task', id: 'T1', title: 'Do it', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' }, { e: 'plan', task: 'T1', v: 1, by: 'program' }, { e: 'step', id: 'T1/S1', title: 'Do it', expected: [] },
			...Array.from({ length: n }, (_, i): JobEventInput => ({ e: 'stage', id: `S${i + 1}`, title: `Part ${i + 1}`, needs: [] }))];
			all.forEach(e => applyJobEvent(job, { ...e, at: '2026-12-29T18:00:00.000Z' }));
			for (const direction of ['down', 'right'] as const) {
				const { boxes, width, height } = layoutJobGraph(job, { direction, across: 3 });
				const frame = boxes.find(b => b.isFrame)!;
				const [inside, outside] = [boxes.filter(b => !b.end), boxes.filter(b => b.end && !b.isFrame)];
				frames[direction].add(JSON.stringify([frame, outside, width, height]));
				assert.strictEqual(inside.length, n);
				assert.ok(inside.every(b => b.x > frame.x && b.y >= frame.y + 28 && b.x + b.width < frame.x + frame.width && b.y + b.height < frame.y + frame.height && b.width === GRAPH_BOX.width), `${n} ${direction}`);
				const apart = (a: typeof frame, b: typeof frame) => a.x + a.width < b.x || b.x + b.width < a.x || a.y + a.height < b.y || b.y + b.height < a.y;
				for (const group of [inside, [...outside, frame]]) {
					group.forEach((a, i) => group.slice(i + 1).forEach(b => assert.ok(apart(a, b), `${n} ${direction}: ${a.id} and ${b.id}`)));
				}
				assert.ok(boxes.every(b => b.x > 0 && b.y > 0 && b.x + b.width < width && b.y + b.height < height));
			}
		}
		assert.deepStrictEqual([frames.down.size, frames.right.size], [1, 1], 'the frame and the boxes around it do not depend on how many stages come');
	});
});
