/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { runOneAi } from '../../../browser/orchestration/oneAi.js';
import { IRunLogLine, RunLogState, RunLogView } from '../../../common/aiAgentRunLog.js';
import { AS_EVER, NOTHING_ELSE } from '../../../common/orchestration/askedFor.js';
import { jobEventLine } from '../../../common/orchestration/jobLog.js';
import { CaseResult, JobEvent, JobEventInput, jobOfEvents, ONE_AI } from '../../../common/orchestration/jobModel.js';
import { standsLine } from '../../../common/orchestration/jobStages.js';
import { ONE_AI_STAGES, OneAiStage, oneAiStageNow } from '../../../common/orchestration/oneAiStages.js';
import { stageLines } from '../../../common/orchestration/oneAiRunStages.js';
import { LIST_POINTS_TOOL, TRY_COMMAND_TOOL } from '../../../common/orchestration/oneAiText.js';
import { act, EngineBench, IScript, say, write } from './engineBench.js';

const CHECK = 'node check.js';
const NOW = Date.parse('2026-12-29T20:00:00.000Z');
const SECOND = 'a second AI (the Verifier), in a conversation of its own';
const WORKER = 'the AI that does the work (the Executor)';

/** The record of these events, as Open run log and its copy have it. */
function record(events: readonly JobEvent[], state: RunLogState, more: readonly IRunLogLine[] = []) {
	const view = new RunLogView();
	view.add({ t: 'run_start', at: events[0].at, card: 'Player', goal: 'Make it play by itself' });
	events.map(jobEventLine).forEach(l => l && view.add(l));
	more.forEach(l => view.add(l));
	const md = view.render(state, 'x.log.jsonl', NOW);
	const rows = md.slice(md.indexOf('## What happened'), md.indexOf('## Tasks')).split('\n').filter(l => l.startsWith('| ')).slice(1).map(l => l.slice(2, -2).split(' | '));
	return { md, rows, short: rows.map(r => `${r[0]}: ${r[5]}`), headings: md.split('\n').filter(l => /^### [\d:]{8} /.test(l)).map(l => l.slice(13)) };
}

suite('UI-260 the record of a run says which stages it had, and that a second AI checked the work', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const POINTS = { points: [{ from: 'request', point: 'It plays by itself', cases: ['The player plays by itself'] }, { from: 'request', point: 'It says so', cases: ['The state is printed'] }] };
	async function run(script: Omit<IScript, 'work'> & { work: IScript['work'][string] }) {
		const b: EngineBench = disposables.add(new EngineBench({ 'player.js': 'none' }, {
			bare: true, list: () => act({ name: LIST_POINTS_TOOL, args: POINTS }),
			look: (_user, n) => !n ? act({ name: TRY_COMMAND_TOOL, args: { command: CHECK } })
				: b.files.get('player.js') === 'on' ? { right: [{ case: '1.1', call: 1, quote: 'plays: on' }, { case: '2.1', call: 1, quote: 'plays: on' }] }
					: { right: [{ case: '2.1', call: 1, quote: 'plays: off' }], wrong: [{ case: '1.1', what: 'It does not play', call: 1, quote: 'plays: off' }] },
			...script, work: { T1: script.work }
		}, { request: 'Make it play by itself', runCheck: async () => ({ exitCode: 0, output: `plays: ${b.files.get('player.js')}`, ms: 1000, changed: [] }) }));
		await b.run(runOneAi);
		return b.store.events;
	}

	test('real runs of the engine: every stage has who did it, from when to when, and what came of it', async () => {
		const events = await run({ work: [act(write('player.js', 'off')), say('It plays now.'), act(write('player.js', 'on')), say('Now it really plays.')], seenAgain: () => ({ right: [{ n: 1, quote: 'plays: on' }, { n: 2, quote: 'plays: on' }] }) });
		const { rows, headings, md } = record(events, 'ended');
		assert.deepStrictEqual(rows.map(r => r[0]), Object.values(ONE_AI_STAGES));
		assert.deepStrictEqual(rows.map(r => r[1]), [SECOND, WORKER, SECOND, WORKER, 'the program ran the same commands again, the second AI (the Verifier) read what came out', 'the program']);
		assert.ok(rows.every(r => /^\d\d:\d\d:\d\d$/.test(r[2]) && /^\d\d:\d\d:\d\d$/.test(r[3])));
		assert.match(rows[0][5], /^\d requirements?$/);
		assert.strictEqual(rows[1][5], 'Handed in');
		assert.match(rows[2][5], /^\d cases: \d right, 1 wrong.*\. Wrong: The player plays by itself$/);
		assert.strictEqual(rows[3][5], 'Handed in again');
		assert.match(rows[4][5], /^\d cases: \d right$/);
		assert.match(rows[5][5], /^Done: \d of \d met$/);
		// (the list is written while the work goes on: which of the two ends first is not fixed)
		assert.deepStrictEqual(headings.filter(h => !h.includes('Read the task')).map(h => h.replace(/[,.] .*$/, '')), ['Stage begins: Work', 'Stage ends: Work', 'Stage begins: Check', 'Stage ends: Check', 'Stage begins: Corrections', 'Stage ends: Corrections', 'Stage begins: Check again', 'Stage ends: Check again', headings.at(-1)]);
		assert.ok(headings.at(-1)!.startsWith('Result: Done'));
		assert.ok(md.includes('- Goal: Make it play by itself (Given to the AI as a whole with its first request.)'));
		// what the page copies has the same lines
		assert.deepStrictEqual(stageLines(events, false).slice(1), rows.map(r => r.join(' | ')));
	});

	test('nothing was wrong: what was not needed says so', async () => {
		const { short } = record(await run({ work: [act(write('player.js', 'on')), say('It plays now.')] }), 'ended');
		assert.deepStrictEqual(short.slice(3, 5), ['Corrections: Not needed: the check found nothing wrong.', 'Check again: Not needed: nothing was corrected, so there is nothing to check again.']);
	});

	const on = 'T1/S1';
	const at = (second: number, ...all: JobEventInput[]) => all.map(e => ({ ...e, at: `2026-12-29T18:00:${String(second).padStart(2, '0')}.000Z` }) as JobEvent);
	const begun = (flow?: typeof ONE_AI) => [
		...at(0, { e: 'start', id: 'J', round: 1, request: 'Do it', ...(flow ? { flow } : {}) }, { e: 'task', id: 'T1', title: 'Do it', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' }, { e: 'plan', task: 'T1', v: 1, by: 'program' }, { e: 'step', id: on, title: 'Do it', expected: [] }),
		...at(1, { e: 'attempt', on, n: 1, start: 'first' })
	];
	const verifierCall = (step: number): IRunLogLine => ({ t: 'step', at: '2026-12-29T18:00:09.000Z', step, role: 'verifier', task: 'T1', tool: 'anyagent_read_file', status: 'ok' });

	test('a run without a check says so, and why', () => {
		const handedIn = [...begun(ONE_AI), ...at(5, { e: 'report', on, n: 1, by: 'text', text: 'done' }, { e: 'checking', on, n: 1 })];
		const none = record([...handedIn, ...at(6, { e: 'judge', on, n: 1, by: 'program', progress: 'progress', decision: 'continue', why: 'Nobody looked at the work: the time is over' }, { e: 'end', state: 'done' })], 'ended');
		assert.strictEqual(none.short[2], 'Check: Not done: Nobody looked at the work: the time is over');
		assert.strictEqual(none.rows[2][1], '-', 'nobody did it');

		const stopped = record([...begun(ONE_AI), ...at(5, { e: 'end', state: 'stopped', why: 'Stopped by you' })], 'ended');
		assert.deepStrictEqual(stopped.short.slice(1), ['Work: Stopped by you', 'Check: Not done: The run ended before it got here.', 'Corrections: Not reached: The run ended before it got here.', 'Check again: Not reached: The run ended before it got here.', 'Result: Stopped by you']);

		assert.deepStrictEqual(record(begun(ONE_AI), 'interrupted').short.slice(1, 3), ['Work: Interrupted: the record ends here', 'Check: Not done: The run ended before it got here.']);
		assert.deepStrictEqual(record(begun(ONE_AI), 'running').rows[1].slice(3), ['-', '-', 'Goes on now']);
	});

	test('the calls of the second AI name the stage they belong to, never "no item"', () => {
		const label = (events: readonly JobEvent[]) => /\*\*Step 7\*\* · (.+?) · /.exec(record(events, 'running', [verifierCall(7)]).md)![1];
		const checking = at(5, { e: 'checking', on, n: 1 });
		assert.strictEqual(label(begun(ONE_AI)), 'Read the task');
		assert.strictEqual(label([...begun(ONE_AI), ...checking]), 'Check');
		assert.strictEqual(label([...begun(ONE_AI), ...checking, ...at(6, { e: 'judge', on, n: 1, by: 'rule', progress: 'partial', decision: 'retry', why: 'x' }, { e: 'attempt', on, n: 2, start: 'retry' }, { e: 'checking', on, n: 2 })]), 'Check again');
		const several = record([...begun(), ...checking], 'running', [verifierCall(7)]);
		assert.deepStrictEqual([label([...begun(), ...checking]), several.rows, several.headings], ['Verifier', [], []], 'a run of several AIs has no such stages');
		assert.ok(!several.md.includes('Given to the AI as a whole'));
	});

	test('Continue: the stages of each round, the ones of the round before stay', () => {
		const { short } = record([...begun(ONE_AI), ...at(5, { e: 'end', state: 'stopped', why: 'Stopped by you' }), ...at(8, { e: 'start', id: 'J', round: 2, request: 'Do it', flow: ONE_AI }, { e: 'attempt', on, n: 2, start: 'resume' })], 'running');
		assert.deepStrictEqual([short[0], short[1], short[3], short.length], ['Round 1: Work: Stopped by you', 'Round 1: Result: Stopped by you', 'Round 2: Work: Goes on now', 8]);
	});

	test('only what the user asked for is counted, everywhere the same; what the program looked at besides is said in words', () => {
		const titles = ['It plays', 'It stops', NOTHING_ELSE, AS_EVER];
		/** `got`: of these four; undefined: the program added nothing. */
		const ended = (...got: readonly (CaseResult | undefined)[]) => {
			const all = titles.map((title, i) => ({ title, id: `R${i + 1}`, on: `${on}/C${i + 1}`, got: got[i] })).filter(x => x.got);
			const events = [
				...begun(ONE_AI), ...at(3, ...all.flatMap((x): JobEventInput[] => [{ e: 'req', id: x.id, title: x.title, quote: x.title, doneWhen: [`case of ${x.title}`] }, { e: 'case', id: x.on, covers: x.title, what: `case of ${x.title}`, how: 'look', kind: 'new', by: 'verifier' }])),
				...at(5, { e: 'report', on, n: 1, by: 'text', text: 'done' }, { e: 'checking', on, n: 1 }, { e: 'asks', role: 'verifier', what: 'try the finished work', task: 'T1', on }),
				...at(6, ...all.map((x): JobEventInput => ({ e: 'got', on, n: 1, id: x.on, got: x.got! })), ...all.map((x): JobEventInput => ({ e: 'req_state', id: x.id, state: x.got === 'pass' ? 'met' : x.got === 'fail' ? 'not_met' : 'open', ...(x.got === 'not_run' ? { now: 'not_checked' as const } : {}) })), { e: 'judge', on, n: 1, by: 'rule', progress: 'progress', decision: 'continue', why: 'x' }),
				...at(7, { e: 'step_state', id: on, state: 'unproven' }, { e: 'task_state', task: 'T1', state: 'completed' }, { e: 'end', state: 'done' })
			];
			const job = jobOfEvents(events)!;
			const box = (stage: OneAiStage) => { const b = oneAiStageNow(job, stage, false); return `${b.label} | ${b.second}`; };
			const { rows } = record(events, 'ended');
			assert.deepStrictEqual([box('list'), rows[0][5]], ['Done | 2 requirements', 'Done: What you asked for is written down as 2 requirements.'], 'never 3 or 4');
			assert.ok([oneAiStageNow(job, 'look', false), oneAiStageNow(job, 'result', false)].every(b => b.label.length <= 27 && b.second!.length <= 27), 'the box has room for it');
			return [rows[5][5].replace(/^.*?: /, ''), box('look'), oneAiStageNow(job, 'result', false).second, standsLine(job, false)];
		};
		assert.deepStrictEqual(ended('pass', 'pass', 'pass', 'pass'), ['2 of 2 met', 'Passed | 2 requirements', '2 of 2 met', '2 met']);
		assert.deepStrictEqual(ended('pass', 'pass'), ended('pass', 'pass', 'pass', 'pass'));
		assert.deepStrictEqual(ended('pass', 'not_run', 'pass', 'pass'), ['1 of 2 met, 1 not checked', '1 not checked | of 2 requirements', '1 met, 1 not checked', '1 not checked, 1 met']);
		assert.deepStrictEqual(ended('pass', 'pass', 'fail', 'pass'), ['2 of 2 met, but something else is wrong', 'Something else is wrong | All 2 requirements met', 'Something else is wrong', '2 met, something else is wrong']);
		assert.deepStrictEqual(ended('pass', 'pass', 'pass', 'not_run'), ['2 of 2 met, but not all else was checked', 'Not all else checked | All 2 requirements met', 'Not all else checked', '2 met, not all else was checked']);
		assert.deepStrictEqual(ended('fail', 'not_run', 'fail', 'not_run'), ['0 of 2 met, 1 failed, 1 not checked, and something else is wrong', '1 failed | And something else', '1 failed, more is wrong', '1 failed, 1 not checked, something else is wrong']);
		assert.deepStrictEqual(ended('pass', 'not_run', 'fail', 'pass'), ['1 of 2 met, 1 not checked, and something else is wrong', 'Something else is wrong | 1 not checked', 'Something else is wrong', '1 not checked, 1 met, something else is wrong']);
		assert.deepStrictEqual(ended('fail', 'pass', 'pass', 'not_run').slice(1, 3), ['1 failed | of 2 requirements', '1 failed, some untried']);
	});
});
