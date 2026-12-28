/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { allowedDecisions, atOdds, caseNamed, correctedLines, failureText, fallbackJudgment, gainOf, heldTo, IJudgeReply, judgeProblems, judgmentOf, noResultAgain, notAgain, notNow, onlyDoubts, progressOf, ruleJudgment, sameAgain, sameApproach, SKIPPED, takesAsItIs, testsAgain, triedApproaches } from '../../../common/orchestration/jobControl.js';
import { applyJobEvent, AttemptStart, BlockedKind, CaseHow, CaseResult, currentAttempt, Decision, IJobTask, JobEvent, JobEventInput, newJob, ReportBy, stepOf, taskOf } from '../../../common/orchestration/jobModel.js';

const AT = '2026-01-05T00:00:00.000Z';
const RESULTS: Readonly<Record<string, CaseResult>> = { pass: 'pass', fail: 'fail', open: 'unclear', no: 'not_run' };

interface ITry {
	/** The results of the cases in their order: "pass fail:Expected_2 open no -" (`-`: nothing was run; after the colon: what shows it). */
	readonly got?: string;
	/** Results of cases of the step before, which ran again: "S1/C1 fail". */
	readonly again?: string;
	readonly by?: ReportBy;
	readonly kind?: BlockedKind;
	readonly start?: AttemptStart;
	/** What was decided after it; the last one waits for its decision. `null`: it was interrupted. */
	readonly decision?: Decision | null;
	readonly next?: string;
	/** Why the tests that were not run gave no result. */
	readonly why?: string;
}

/** A step (T1/S2) with its cases and the attempts on it. `cases`: how each is checked; a `+` says that it passed before the work. */
function played(tries: readonly (string | ITry)[], o: { readonly cases?: string; readonly output?: IJobTask['output']; readonly more?: readonly JobEventInput[] } = {}) {
	const job = newJob('job1', AT, 'Make the list of seats. The names must be sorted. Commit when you are done.');
	const add = (...events: readonly JobEventInput[]) => events.forEach(ev => assert.ok(applyJobEvent(job, { ...ev, at: AT } as JobEvent), JSON.stringify(ev)));
	const cases = (o.cases ?? 'command command').split(' ').filter(how => how);
	add({ e: 'req', id: 'R1', title: 'A list', quote: 'copy the plan of the hall', doneWhen: ['every seat has a name'] }, { e: 'req', id: 'R2', title: 'Other', doneWhen: ['a line of nobody here'] },
		{ e: 'goal', goal: 'g', constraints: ['No new packages'] },
		{ e: 'task', id: 'T1', title: 'Write the list', serves: ['R1'], output: o.output ?? 'change', doneWhen: ['list.md is there'], size: 'large', by: 'plan' },
		{ e: 'plan', task: 'T1', v: 1, by: 'planner' },
		{ e: 'step', id: 'T1/S1', title: 'Read the seats', expected: ['the seats are known'] }, { e: 'case', id: 'T1/S1/C1', covers: 'the seats are known', what: 'seats', how: 'command', kind: 'new', by: 'verifier' }, { e: 'step_state', id: 'T1/S1', state: 'accepted' },
		{ e: 'step', id: 'T1/S2', title: 'Write the names into list.md', expected: ['the names are in list.md', 'they stand in rows'] },
		...cases.flatMap((how, i): JobEventInput[] => [
			{ e: 'case', id: `T1/S2/C${i + 1}`, covers: 'the names are in list.md', what: `case ${i + 1}`, how: how.replace('+', '') as CaseHow, kind: how.endsWith('+') ? 'still' : 'new', by: 'verifier' },
			...(how.endsWith('+') ? [{ e: 'case_before' as const, id: `T1/S2/C${i + 1}`, got: 'pass' as const }] : [])
		]), ...(o.more ?? []));
	tries.forEach((t, i) => {
		const a: ITry = typeof t === 'string' ? { got: t } : t;
		const at = { on: 'T1/S2', n: i + 1 };
		add({ e: 'attempt', ...at, start: a.start ?? (i ? 'retry' : 'first') }, { e: 'report', ...at, by: a.by ?? 'tool', text: 'done', ...(a.kind ? { kind: a.kind } : {}) }, { e: 'checking', ...at });
		(a.got ?? '').split(' ').forEach((r, c) => {
			const [word, evidence] = r.split(':');
			if (RESULTS[word]) {
				add({ e: 'got', ...at, id: `T1/S2/C${c + 1}`, got: RESULTS[word], ...(evidence ? { evidence } : {}), ...(word === 'no' && a.why ? { why: a.why } : {}) });
			}
		});
		if (a.again) {
			const [id, word] = a.again.split(' ');
			add({ e: 'got', ...at, id: `T1/${id}`, got: RESULTS[word] });
		}
		if (i < tries.length - 1 && a.decision !== null) {
			add({ e: 'judge', ...at, by: 'judge', progress: 'none', decision: a.decision ?? 'retry', why: 'w', ...(a.next ? { next: a.next } : {}) });
		}
	});
	const step = stepOf(job, 'T1/S2')!;
	return { job, add, task: taskOf(job, 'T1')!, step, attempt: currentAttempt(step)! };
}

/** The next plan of the task, with one step more. */
const replaced = (v: number, title: string, accepted = false): JobEventInput[] => [
	{ e: 'plan', task: 'T1', v, by: 'planner', keeps: Array.from({ length: v }, (_, i) => `T1/S${i + 1}`), differs: `way ${v}` }, { e: 'step', id: `T1/S${v + 1}`, title, expected: ['x'] },
	...(accepted ? [{ e: 'step_state' as const, id: `T1/S${v + 1}`, state: 'accepted' as const }] : [])
];

suite('AI-07 jobControl: what the tests say', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('what an attempt brought: newly passed, broken, the same again', () => {
		const gain = (tries: readonly (string | ITry)[], cases?: string, more?: readonly JobEventInput[]) => {
			const { step, attempt } = played(tries, { cases, more });
			const { passed, broken, same, best, closer } = gainOf(step, attempt);
			return [passed, broken, same].map(ids => ids.map(id => id.replace('T1/S2/', '')).join(' ')).join(' | ') + ` | ${best} ${closer}`;
		};
		assert.deepStrictEqual({
			first: gain(['pass fail:a']),
			passedBefore: gain(['pass fail'], 'command+ command+'),
			moreNow: gain(['fail:a fail:b', 'pass fail:b']),
			broken: gain(['pass fail:a', 'fail:c fail:b']),
			// the end of the same output: only the white space differs
			same: gain(['fail:a no', 'fail:a fail:b']),
			comparedWithTheLastLook: [gain(['fail:a', 'fail:b', 'fail:a'], 'command'), gain(['fail:b', 'fail:a', '', 'fail:a'], 'command')],
			// each passed at some time, never both
			bothAtOnce: gain(['pass fail', 'fail pass', 'pass pass']),
			passedLongAgo: gain(['pass fail', 'fail fail', 'pass fail']),
			ofTheStepBefore: [gain([{ got: 'pass pass', again: 'S1/C1 fail' }]), gain([{ got: 'pass fail', again: 'S1/C1 pass' }])],
			// what the program looks at in a text is no result of the work
			auto: gain(['fail pass', 'fail:x fail'], 'command auto'),
			autoAlone: gain(['fail pass'], 'command auto'),
			takenOut: gain(['pass fail', 'no fail'], undefined, [{ e: 'case_out', id: 'T1/S2/C1', why: 'wrong' }])
		}, {
			first: 'C1 |  |  | undefined true',
			passedBefore: ' | C2 |  | undefined false',
			moreNow: 'C1 |  | C2 | 0 true',
			broken: ' | C1 |  | 1 false',
			same: ' |  | C1 | 0 false',
			comparedWithTheLastLook: [' |  |  | 0 false', ' |  | C1 | 0 false'],
			bothAtOnce: ' |  |  | 1 true',
			passedLongAgo: ' |  | C2 | 1 false',
			ofTheStepBefore: ['C1 C2 | T1/S1/C1 |  | undefined true', 'C1 |  |  | undefined true'],
			auto: ' |  |  | 0 false',
			autoAlone: ' |  |  | undefined false',
			takenOut: ' |  | C2 | 0 false'
		});
	});

	test('two tests that were never passed together: seen when the correction for the one breaks the other', () => {
		const odds = (tries: readonly (string | ITry)[], cases?: string, more?: readonly JobEventInput[]) => {
			const { step, attempt } = played(tries, { cases, more });
			return atOdds(step, attempt).map(p => `${p.passed.slice(6)} at ${p.at}, not ${p.failed.slice(6)}`).join('; ');
		};
		assert.deepStrictEqual([
			odds(['pass fail', 'fail pass']), odds(['pass fail', 'fail no']), odds(['fail pass', 'pass fail', 'fail no'], 'command look'),
			// it is still so when the first one passes again
			odds(['pass fail', 'fail no', 'pass fail']),
			// nothing of the kind: the first try, no change for the worse, both failed, both passed once, one of them is out, only the text
			odds(['pass fail']), odds(['pass fail', 'pass fail']), odds(['pass fail', 'fail fail']), odds(['pass pass', 'pass fail', 'fail pass']),
			odds(['pass fail', 'fail pass'], undefined, [{ e: 'case_out', id: 'T1/S2/C2', why: 'wrong' }]), odds(['pass fail', 'fail pass'], 'command auto'),
			odds(['pass fail', 'fail pass', 'open open'])
		], ['C1 at 1, not C2', 'C1 at 1, not C2', 'C2 at 1, not C1; C1 at 2, not C2', 'C1 at 1, not C2', '', '', '', '', '', '', '']);
	});

	test('progress is counted, not guessed', () => {
		const progress = (...tries: readonly (string | ITry)[]) => {
			const { step, attempt } = played(tries);
			return progressOf(step, attempt);
		};
		const none = played([''], { cases: '' });
		assert.deepStrictEqual({
			all: progress('pass pass'),
			allButOneOpen: progress('pass open'),
			blocked: progress({ got: 'pass pass', by: 'blocked' }),
			nothing: progress('fail fail'),
			nothingAgain: progress('fail fail', 'fail fail'),
			notTested: progress({}),
			noCases: progressOf(none.step, none.attempt),
			some: progress('fail fail', 'pass fail'),
			oneForTheOther: progress('pass fail', 'fail pass'),
			noMoreThanBefore: progress('pass fail', 'pass fail'),
			twiceNoMore: progress('pass fail', 'pass fail', 'pass fail'),
			// a corrected test is no try, an interrupted attempt neither; Continue counts anew
			checkedAgain: progress('fail fail', { got: 'fail fail', start: 'recheck' }),
			interrupted: progress({ got: 'fail fail', decision: null }, 'fail fail'),
			continued: progress('fail fail', 'fail fail', { got: 'fail fail', start: 'resume' })
		}, {
			all: 'progress', allButOneOpen: 'partial', blocked: 'blocked', nothing: 'none', nothingAgain: 'stagnation', notTested: 'none', noCases: 'none', some: 'partial', oneForTheOther: 'regression',
			noMoreThanBefore: 'none', twiceNoMore: 'stagnation', checkedAgain: 'none', interrupted: 'none', continued: 'none'
		});
	});

	test('the program decides alone only when nothing failed and something was looked at', () => {
		const rule = (t: string | ITry, cases?: string) => {
			const { step, attempt } = played([t], { cases });
			const r = ruleJudgment(step, attempt);
			return r && [r.decision, r.progress, r.why, ...r.unproven].join(' | ');
		};
		assert.deepStrictEqual({
			all: rule('pass pass'),
			one: rule('pass', 'command'),
			withTheStepBefore: rule({ got: 'pass pass', again: 'S1/C1 pass' }),
			partlyOpen: rule('pass no:x', 'command look'),
			verifierSilent: rule('no no', 'look answer'),
			checkpoint: rule({ got: 'pass pass', by: 'checkpoint' }),
			// from here on the Judge is asked
			failed: rule('pass fail'),
			failedBefore: rule({ got: 'pass pass', again: 'S1/C1 fail' }),
			blocked: rule({ got: 'pass pass', by: 'blocked' }),
			onlyOpen: rule('open open', 'look look'),
			commandDidNotRun: rule('no no', 'look command'),
			noCases: rule('', ''),
			// (an answer has nothing to test before it is written: a stall there would go on for ever)
			nothingWasTried: rule({ by: 'stall' }, 'answer answer')
		}, {
			all: 'continue | progress | All 2 tests passed',
			one: 'continue | progress | The test passed',
			withTheStepBefore: 'continue | progress | All 3 tests passed',
			partlyOpen: 'continue | partial | 1 of 2 tests passed, none failed | case 2',
			verifierSilent: 'continue | none | The tests could not run | case 1 | case 2',
			checkpoint: 'continue | progress | All 2 tests passed',
			failed: undefined, failedBefore: undefined, blocked: undefined, onlyOpen: undefined, commandDidNotRun: undefined, noCases: undefined, nothingWasTried: undefined
		});
	});

	test('AI-37: at a look the program says "go on" only while something moves; that nothing failed is not enough', () => {
		const rule = (cases: string, ...tries: readonly (string | ITry)[]) => {
			const { step, attempt } = played(tries.map((t): ITry => ({ by: 'checkpoint', decision: 'continue', start: 'more', ...(typeof t === 'string' ? { got: t } : t) })), { cases });
			const r = ruleJudgment(step, attempt);
			return r && `${r.decision}, ${r.progress}: ${r.why}`;
		};
		const three = 'command command command';
		assert.deepStrictEqual({
			first: rule(three, 'pass no no'),
			again: rule(three, 'pass no no', 'pass no no'),
			newlyPassed: rule(three, 'pass no no', 'pass pass no'),
			passedLongAgo: rule(three, 'pass no no', 'no pass no', 'pass no no'),
			unclear: rule('command look', 'pass open', 'pass open'),
			stall: rule(three, 'pass no no', { got: 'pass no no', by: 'stall' }),
			// a corrected test that gives no result either
			corrected: rule(three, { got: 'pass no no', decision: 'revise' }, { got: 'pass no no', start: 'recheck' }),
			// (it was told to finish at the first one: whether more is to do is for the Judge)
			all: rule(three, 'pass pass pass', 'pass pass pass'),
			allForTheFirstTime: rule(three, 'pass no pass', 'pass pass pass'),
			// Continue counts anew
			continued: rule(three, 'pass no no', 'pass no no', { got: 'pass no no', start: 'resume' }),
			// (what is reported is taken with what could not be checked: that does not go on)
			reported: rule(three, 'pass no no', { got: 'pass no no', by: 'tool' }),
			// (without a test that ran nothing is taken, also when everything passed at the look before)
			nothingRan: rule(three, 'pass pass pass', ''),
			// Continue: between the two runs anybody may have changed something
			continuedAfterAll: rule(three, 'pass pass pass', { got: 'pass pass pass', start: 'resume' }),
			// a look at which nothing was tested lies between them
			emptyBetween: rule(three, 'pass pass pass', '', 'pass pass pass'),
			// it was sent back although everything passed: whether what was missing is there now, no test says
			sentBackBetween: rule(three, { got: 'pass pass pass', by: 'tool', decision: 'retry' }, { got: 'pass pass pass', start: 'retry' }),
			sentBackThenLooked: rule(three, { got: 'pass pass pass', by: 'tool', decision: 'retry' }, { got: '', start: 'retry' }, 'pass pass pass'),
			// what is only checked in the text of a report is no open test at a look
			onlyTheTextIsOpen: rule('command auto', 'pass', 'pass'),
			// a test of the step before, which was taken without a result
			earlierOpen: rule('command', { got: 'pass', again: 'S1/C1 no' }, { got: 'pass', again: 'S1/C1 no' }),
			earlierFails: rule('command', { got: 'pass', again: 'S1/C1 no' }, { got: 'pass', again: 'S1/C1 fail' })
		}, {
			first: 'continue, partial: 1 of 3 tests passed, none failed', again: undefined, newlyPassed: 'continue, partial: 2 of 3 tests passed, none failed', passedLongAgo: undefined, unclear: undefined, stall: undefined, corrected: undefined,
			all: undefined, allForTheFirstTime: 'continue, progress: All 3 tests passed', continued: 'continue, none: 1 of 3 tests passed, none failed', reported: 'continue, none: 1 of 3 tests passed, none failed',
			nothingRan: undefined, continuedAfterAll: 'continue, progress: All 3 tests passed', emptyBetween: undefined,
			sentBackBetween: undefined, sentBackThenLooked: undefined,
			onlyTheTextIsOpen: undefined, earlierOpen: undefined, earlierFails: undefined
		});
	});

	test('AI-37: when nothing is new for too long and no test failed, "go on" of the Judge takes the step', () => {
		const look = (got: string, o: ITry = {}): ITry => ({ got, by: 'checkpoint', decision: 'continue', start: 'more', ...o });
		const times = (n: number, t: ITry) => Array.from({ length: n }, () => t);
		const of = (tries: readonly ITry[], o: Parameters<typeof played>[1] = {}) => {
			const { job, task, step, attempt } = played(tries, { cases: 'command command', ...o });
			return ruleJudgment(step, attempt) ? 'it goes on' : `the Judge ${allowedDecisions(job, task, step, attempt).includes('continue') ? takesAsItIs(task, step, attempt) ? 'may take it' : 'may let it go on' : 'must change something'}`;
		};
		const at = (...tries: readonly ITry[]) => of(tries);
		assert.deepStrictEqual({
			third: at(...times(3, look('pass no'))), fourth: at(...times(4, look('pass no'))), unclear: at(...times(4, look('pass open'))),
			// one of them did not run in between
			stallTwice: at(look('pass no'), ...times(2, look('pass no', { by: 'stall' }))),
			// something failed: that is never taken, and it does not go on either
			failed: at(...times(4, look('pass fail'))),
			nothingPassed: at(...times(4, look('no no'))),
			// no test ran at this look
			notTested: at(...times(4, look('pass no')), look('')),
			// (what nobody tested says nothing about how long nothing is new)
			sentBack: at(...times(3, look('pass no', { decision: 'retry' })), look('pass no', { start: 'retry' })), reported: at(...times(3, look('pass no')), look('pass no', { by: 'tool' })),
			resumed: at(...times(3, look('pass no')), look('pass no', { start: 'resume' })),
			// everything passed, it was told to finish, and it goes on: once is enough
			allTwice: at(look('pass pass'), look('pass pass')), allOnce: at(look('pass no'), look('pass pass')), allTwiceSilent: at(look('pass pass', { by: 'stall' }), look('pass pass', { by: 'stall' })), allThenNot: at(look('pass pass'), look('pass no')),
			// an independent look: who read for a long time, or was silent before anything was there to be tested, has only begun at the first look that is tested
			readFirst: of([...times(4, look('')), look('pass no')], { cases: 'command+ command' }), readFirstThenAgain: of([...times(4, look('')), look('pass no'), look('pass no')], { cases: 'command+ command' }),
			silentFirst: of([look('', { by: 'stall', decision: 'retry' }), look('pass no', { by: 'stall', start: 'retry' })], { cases: 'command+ command' }),
			// the text of the report is what was asked for: it is never taken without one
			answer: of([look('pass pass'), look('pass pass')], { output: 'answer' }), answerInTheEnd: of(times(4, look('pass no')), { output: 'answer' })
		}, {
			third: 'the Judge may let it go on', fourth: 'the Judge may take it', unclear: 'the Judge may take it', stallTwice: 'the Judge may take it',
			failed: 'the Judge must change something', nothingPassed: 'the Judge may take it', notTested: 'the Judge must change something',
			sentBack: 'the Judge may take it', reported: 'it goes on', resumed: 'it goes on',
			allTwice: 'the Judge may take it', allOnce: 'it goes on', allTwiceSilent: 'the Judge may take it', allThenNot: 'the Judge may let it go on',
			readFirst: 'it goes on', readFirstThenAgain: 'the Judge may take it', silentFirst: 'it goes on',
			answer: 'the Judge may let it go on', answerInTheEnd: 'the Judge must change something'
		});
	});

	test('AI-37: the tests run again at a look although no file changed: after everything passed, and before it ends there', () => {
		const look = (got: string, o: ITry = {}): ITry => ({ got, by: 'checkpoint', decision: 'continue', start: 'more', ...o });
		const again = (tries: readonly ITry[], now: ITry = {}) => { const { step, attempt } = played([...tries, look('', now)], { cases: 'command command' }); return testsAgain(step, attempt); };
		const [all, one] = [look('pass pass'), look('pass no')];
		assert.deepStrictEqual({
			first: again([]), afterAll: again([all]), afterAllAndNothing: again([all, look('')]), afterOne: again([one]), beforeTheEnd: again([one, one, one]), stall: again([one], { by: 'stall' }), secondStall: again([one, look('pass no', { by: 'stall' })], { by: 'stall' }),
			// it was sent back, or the user pressed Continue
			sentBack: again([all], { start: 'retry' }), resumed: again([all], { start: 'resume' }),
			// (a report runs them in any case) nothing was ever tested: there is nothing to try
			reported: again([all], { by: 'tool' }), neverTested: again([look(''), look(''), look(''), look(''), look('')])
		}, { first: false, afterAll: true, afterAllAndNothing: true, afterOne: false, beforeTheEnd: true, stall: false, secondStall: true, sentBack: false, resumed: false, reported: false, neverTested: false });
	});

	test('AI-37: which tests give no result again, and how many times in a row', () => {
		const again = (...tries: readonly (string | ITry)[]) => { const { step, attempt } = played(tries, { cases: 'command command look' }); return noResultAgain(step, attempt).map(r => `${r.id.slice(6)} ${r.times}`).join(', '); };
		assert.deepStrictEqual([
			again('pass no open'), again('pass no open', 'pass no open'), again('no no pass', 'fail no open', 'fail open open'), again('pass no no', 'pass no no', 'pass pass no'),
			// nothing was tested in between or now; Continue; a test that is out
			again('pass no pass', '', 'pass no pass'), again('pass no pass', 'pass no pass', ''), again('pass no pass', { got: 'pass no pass', start: 'resume' }),
			// it was not looked at because another test had failed: that says nothing about it, and it is no try either
			again({ got: 'fail pass no', why: SKIPPED.look }, { got: 'fail pass no', why: SKIPPED.look }), again('pass pass open', { got: 'fail pass no', why: SKIPPED.look }, 'pass pass open')
		], ['', 'C2 2, C3 2', 'C2 3, C3 2', 'C3 3', 'C2 2', '', '', '', 'C3 2']);
		// the text of a report is not checked at a look: nobody has to find out why
		const { step, attempt } = played([{ got: 'pass no', by: 'checkpoint' }, { got: 'pass no', by: 'checkpoint', start: 'more' }], { cases: 'command auto' });
		assert.deepStrictEqual(noResultAgain(step, attempt), []);
	});

	test('AI-36: when a test of the step itself failed, a test of an earlier step waits that takes long, or that says the same nothing again', () => {
		const hangs = 'It was stopped after 120 seconds';
		/** What the test T1/S1/C1 gave at its own step, and then at the attempts of the step after it. The question is asked at a last attempt of that one. */
		const asked = (own: string, then: readonly string[], o: { readonly failed?: boolean; readonly by?: ITry['by']; readonly start?: ITry['start'] } = {}) => {
			const results: Record<string, JobEventInput[]> = {};
			const got = (on: string, n: number, word: string) => {
				const [result, ms, why] = word.split('/');
				return word ? [{ e: 'got' as const, on, n, id: 'T1/S1/C1', got: RESULTS[result], ms: Number(ms ?? 1000), ...(result === 'no' ? { why: why ?? hangs } : {}) }] : [];
			};
			results.own = [{ e: 'attempt', on: 'T1/S1', n: 1, start: 'first' }, { e: 'report', on: 'T1/S1', n: 1, by: 'tool', text: 'done' }, ...got('T1/S1', 1, own)];
			const { add, task, step } = played([], { more: results.own });
			[...then, undefined].forEach((word, i) => {
				const now = word === undefined;
				add({ e: 'attempt', on: 'T1/S2', n: i + 1, start: now && o.start ? o.start : i ? 'retry' : 'first' }, { e: 'report', on: 'T1/S2', n: i + 1, by: now && o.by || 'tool', text: 'done' }, ...got('T1/S2', i + 1, word ?? ''));
			});
			return notNow(task, currentAttempt(step)!, task.steps[0].cases[0], o.failed ?? true);
		};
		const same = `Not run again: its step was taken without a result of it, and it gave none after that either (${hangs})`;
		assert.deepStrictEqual({
			// its step was taken without a result of it: tried once more in the step after it, then not again
			first: asked('no', []), then: asked('no', ['no']), stays: asked('no', ['no', 'no/0/' + same]), atALook: asked('no', ['no'], { by: 'checkpoint' }),
			otherReason: asked('no', ['no/5/The test itself changed files (a.txt), so it does not count']), otherFiles: asked('no/5/The test itself changed files (b.txt), so it does not count', ['no/5/The test itself changed files (a.txt), so it does not count']),
			notFailed: asked('no', ['no'], { failed: false }), passedOnce: asked('pass', ['no', 'no']), failedOnce: asked('no', ['fail', 'no', 'no']), resumed: asked('no', ['no'], { start: 'resume' }),
			// a slow one waits; at a look it runs
			slow: asked('pass/20000', []), slowHere: asked('pass/5', ['fail/45000']), quick: asked('pass/19999', []), quickNow: asked('pass/45000', ['pass/900']),
			nothingFailed: asked('pass/45000', [], { failed: false }), look: asked('pass/45000', [], { by: 'checkpoint' }), neverRan: asked('', [])
		}, {
			first: undefined, then: same, stays: same, atALook: same, otherReason: undefined, otherFiles: same.replace(hangs, 'The test itself changed files (a.txt), so it does not count'),
			notFailed: undefined, passedOnce: undefined, failedOnce: undefined, resumed: undefined, slow: SKIPPED.test, slowHere: SKIPPED.test, quick: undefined, quickNow: undefined, nothingFailed: undefined, look: undefined, neverRan: undefined
		});
	});

	test('AI-37: a look in between does not run a test again that gave no result twice for the same reason', () => {
		const late = 'It was stopped after 120 seconds';
		const look = (got: string, o: ITry = {}): ITry => ({ got, by: 'checkpoint', start: 'more', decision: 'continue', why: late, ...o });
		// (a third test passes at the last of them for the first time: the looks are not used up)
		const said = (tries: readonly ITry[], now: ITry = {}, id = 'T1/S2/C2', third = 'pass') => {
			const { step, attempt } = played([...tries.map((t, i) => ({ ...t, got: `${t.got} ${i < tries.length - 1 ? 'no' : third}` })), look('', now)], { cases: 'command command command' });
			return notAgain(step, attempt, id);
		};
		const left = (tries: readonly ITry[], now: ITry = {}, id?: string) => said(tries, now, id) !== undefined;
		const twice = [look('pass no', { start: 'first' }), look('pass no')];
		const after = (tries: readonly ITry[], now: ITry = {}, id = 'T1/S2/C2') => { const { step, attempt } = played([...tries, look('', now)]); return notAgain(step, attempt, id) !== undefined; };
		const tested = [look('fail no', { start: 'first' }), look('pass no')];
		const earlier = (last: string) => [look('fail no', { start: 'first', again: 'S1/C1 no' }), look(last, { again: 'S1/C1 no' })];
		const why = 'Not run again at this look: it gave no result 2 times in a row (It was stopped after 120 seconds). It runs when the step is reported';
		assert.strictEqual(said(twice), why);
		// (a look that did not run it is no run: the number stays, and so does the reason)
		assert.strictEqual(said([...twice, look('pass no', { why })]), why);
		// the look at which the step is taken or given up runs everything: nothing is taken on what a look before said
		assert.deepStrictEqual([said(twice, {}, undefined, 'no'), said([...twice, look('pass no', { why })], {}, undefined, 'no'), said([twice[0], look('pass no', { by: 'stall' })], { by: 'stall' }, undefined, 'no')], [why, undefined, undefined]);
		assert.deepStrictEqual({
			first: left([]), once: left(twice.slice(1)), other: left(twice, {}, 'T1/S2/C1'), stall: left(twice, { by: 'stall' }), tool: left(twice, { by: 'tool' }), text: left(twice, { by: 'text' }), recheck: left(twice, { start: 'recheck' }),
			// it said something in between, or failed, or could not be read
			passedBetween: left([look('pass no', { start: 'first' }), look('pass pass'), look('pass no')]), failedLast: left([...twice, look('pass fail')]), unclear: left([look('pass open', { start: 'first' }), look('pass open')]),
			// another reason; the same one with other files and numbers
			otherReason: left([twice[0], look('pass no', { why: 'The test itself changed files (a.txt), so it does not count' })]),
			otherFiles: left([look('pass no', { start: 'first', why: 'The test itself changed files (a1.png, facts.json), so it does not count' }), look('pass no', { why: 'The test itself changed files (b.png, shot (1).png), so it does not count' })]),
			// the check in between was stopped before it came to this test
			stopped: left([twice[0], look('pass -'), look('pass no')]),
			// Continue begins anew
			resumed: left([...twice, look('pass no', { start: 'resume' })]), resumedNow: left(twice, { start: 'resume' }), resumedTwice: left([...twice, look('pass no', { start: 'resume' }), look('pass no')]),
			// after it was sent back it runs once, and when that gave nothing either, not again
			sentBack: left([twice[0], look('pass no', { decision: 'retry' })], { start: 'retry' }), sentBackAndLeft: left([...twice, look('pass no', { why, decision: 'retry' })], { start: 'retry' }),
			ranSince: left([twice[0], look('pass no', { decision: 'retry' }), look('pass no', { start: 'retry' })]),
			// it was sent back at a look or a report at which nothing was tested
			sentBackUntested: after([...tested, look('', { decision: 'retry' })], { start: 'retry' }), sentBackBlocked: after([...tested, look('', { by: 'blocked', decision: 'retry' })], { start: 'retry' }), wentOnUntested: after([...tested, look('')]),
			// everything of the step passed at the look before: at this one it may be taken, so the test of an earlier step runs too
			earlierBeforeTheEnd: after(earlier('pass pass'), {}, 'T1/S1/C1'), earlier: after(earlier('pass no'), {}, 'T1/S1/C1')
		}, {
			first: false, once: false, other: false, stall: true, tool: false, text: false, recheck: false, passedBetween: false, failedLast: false, unclear: false, otherReason: false, otherFiles: true,
			stopped: true, resumed: false, resumedNow: false, resumedTwice: true, sentBack: false, sentBackAndLeft: false, ranSince: true,
			sentBackUntested: false, sentBackBlocked: false, wentOnUntested: true, earlierBeforeTheEnd: false, earlier: true
		});
		// the Judge reads how often it really ran, and that it did not now
		const { step, attempt } = played([...twice, look('pass no', { why })]);
		assert.deepStrictEqual(noResultAgain(step, attempt), [{ id: 'T1/S2/C2', times: 2, why: late, left: true }]);
	});

	test('only the reading of the Verifier speaks against an answer', () => {
		const doubts = (t: string | ITry, output: IJobTask['output'], cases: string) => {
			const { task, step, attempt } = played([t], { cases, output });
			return onlyDoubts(task, step, attempt);
		};
		assert.deepStrictEqual([
			doubts('fail pass', 'answer', 'answer look'), doubts('fail pass', 'change', 'answer look'), doubts('pass fail', 'answer', 'answer command'),
			doubts('pass fail', 'answer', 'answer auto'), doubts({ got: 'fail', by: 'blocked' }, 'answer', 'answer'), doubts({ got: 'fail', again: 'S1/C1 fail' }, 'answer', 'answer')
		], [true, false, false, false, false, false]);
	});
});

suite('AI-07 jobControl: which decisions are open', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const allowed = (tries: readonly (string | ITry)[], more: readonly JobEventInput[] = [], o: { readonly cases?: string; readonly output?: IJobTask['output'] } = {}) => {
		const { job, task, step, attempt } = played(tries, { ...o, more });
		return allowedDecisions(job, task, step, attempt).join(' ');
	};

	test('used-up attempts, corrections and plans', () => {
		const twice: readonly ITry[] = [{ got: 'fail fail', decision: 'revise' }, { got: 'fail fail', start: 'recheck', decision: 'revise' }];
		const again: readonly ITry[] = [...twice, { got: 'fail fail', start: 'recheck', decision: 'revise' }];
		assert.deepStrictEqual({
			first: allowed(['fail fail']),
			nothingFailed: allowed(['open open']),
			twoWithoutGain: allowed(['fail fail', 'fail fail']),
			twoButCloser: allowed(['fail fail', 'pass fail']),
			afterACloserOne: allowed(['fail fail', 'pass fail', 'pass fail']),
			revisedOnce: allowed([twice[0], { got: 'fail fail', start: 'recheck' }]),
			revisedTwice: allowed([...twice, { got: 'fail fail', start: 'recheck' }]),
			revisedThreeTimes: allowed([...again, { got: 'fail fail', start: 'recheck' }]),
			nothingLeft: allowed([...again, 'fail fail', 'fail fail'], [...replaced(2, 'b'), ...replaced(3, 'c'), ...replaced(4, 'd')]),
			impossible: allowed([{ by: 'blocked', kind: 'impossible' }]),
			blocked: allowed([{ by: 'blocked', kind: 'environment' }]),
			// an answer never fails for a doubt
			answer: allowed(['fail fail', 'fail fail'], replaced(2, 'b'), { output: 'answer', cases: 'answer answer' }),
			answerWithAFact: allowed(['fail fail', 'fail fail'], replaced(2, 'b'), { output: 'answer', cases: 'answer command' })
		}, {
			first: 'retry revise replan block',
			nothingFailed: 'continue retry revise replan block',
			twoWithoutGain: 'revise replan block',
			twoButCloser: 'retry revise replan block',
			afterACloserOne: 'replan block',
			revisedOnce: 'retry revise replan block',
			revisedTwice: 'retry revise replan block',
			revisedThreeTimes: 'replan block',
			nothingLeft: 'block abort',
			impossible: 'retry revise replan block abort',
			blocked: 'retry revise replan block',
			answer: 'revise replan block',
			answerWithAFact: 'revise replan block abort'
		});
	});

	test('AI-31: two failures are the same when only what is different in every run differs, wherever it stands', () => {
		const long = Array.from({ length: 40 }, (_, i) => `ok ${i + 1} a test that passed`).join('\n');
		const same = (a: string, b: string) => failureText(a) === failureText(b);
		assert.deepStrictEqual({
			same: [
				same('/var/folders/89/x/T/tmp.p4PAdH7Vhw/run.mjs:2:31 failed', '/var/folders/89/x/T/tmp.Ylyua2B8PK/run.mjs:7:3 failed'), same('see /private/tmp/249.log', 'see /private/tmp/262.log'), same('all of it: /logs/249.log', 'all of it: /logs/262.log'),
				same('src/a.ts(79,5): error TS1070', 'src/a.ts(81,5): error TS1070'), same('1) opens the note (12ms)', '1) opens the note (1.3 s)'), same('cache (60K) removed', 'cache (48K)  removed'), same('3 failed in 1.24s', '3 failed in 0.98s'),
				same('FAIL the title\n  \u2716 opens (4.1ms)\n# duration_ms 12.3', 'FAIL the title\n  \u2716 opens (3.9ms)\n# duration_ms 14'), same('Ran 3 tests in 0.001s\n\nFAILED', 'Ran 3 tests in 0.002s\n\nFAILED'), same('== 1 failed, 2 passed in 62.10s (0:01:02) ==', '== 1 failed, 2 passed in 61.00s (0:01:01) =='),
				same('--- FAIL: TestRead (0.01s)\nTime:        1.2 s, estimated 2 s', '--- FAIL: TestRead (0.03s)\nTime:        1.5 s'), same('FAIL src/a.test.ts (5.2 s)\n   Start at  10:02:03', 'FAIL src/a.test.ts (4 s)\n   Start at  10:05:41'),
				same('2026-12-26T01:02:03.123Z error [01:02:03] no page', '2026-12-26 02:12:43 error [02:12:43] no page')
			],
			different: [
				same(`${long}\nFAIL the title\nFAIL the date`, `${long}\nok the title\nFAIL the date`), same('seen after 4.9 s, allowed 0.5 s', 'seen after 2.1 s, allowed 0.5 s'), same('shown: 09:05:7', 'shown: 09:15:7'),
				same('expected 4, got 3', 'expected 4, got 5'), same('2 of 7 lines', '3 of 7 lines'), same('page 3.5 of 4', 'page 3.7 of 4'),
				// what a test counted or measured is no time of its own
				same('the text was found in 3 files', 'the text was found in 5 files'), same('expected in 2 places', 'expected in 1 places'), same('3 errors in 2 files', '3 errors in 1 files'), same('3 tests failed in 4 suites', '3 tests failed in 2 suites'), same('it took 7 tries', 'it took 4 tries'), same('retry time: 5', 'retry time: 3'),
				same('the page was there in 4.9 s, allowed 0.5 s', 'the page was there in 0.9 s, allowed 0.5 s'), same('built in 4.9 s, allowed 2', 'built in 2.1 s, allowed 2'), same('opening took 4.9 s', 'opening took 2.1 s'), same('too slow (4900 ms)', 'too slow (900 ms)'), same('FAIL: too slow (4900 ms)', 'FAIL: too slow (900 ms)')
			]
		}, { same: Array(13).fill(true), different: Array(17).fill(false) });
	});

	test('AI-31: exactly the same failed after the work was sent back', () => {
		const same = (...tries: readonly (string | ITry)[]) => { const { step, attempt } = played(tries); return sameAgain(step, attempt); };
		const look = (got: string, decision: Decision = 'continue'): ITry => ({ got, by: 'checkpoint', decision, start: 'more' });
		assert.deepStrictEqual({
			yes: [same('fail:a fail:b', 'fail:a fail:b'), same('pass fail:b', 'pass fail:b'), same('fail:a fail:b', look('fail:a fail:b'), 'fail:a fail:b'), same('fail:1)_at_/T/tmp.x1/run.mjs(12ms)', 'fail:1)_at_/T/tmp.y2/run.mjs(7ms)')],
			first: [same(''), same('fail:a fail:b')],
			anotherFailure: [same('fail:a fail:b', 'fail:a fail:c'), same('fail:a', 'fail:a fail:b')],
			closer: [same('fail:a fail:b', 'pass fail:b'), same('fail:a fail:b', look('pass fail:b'), 'fail:a fail:b')],
			// looked at in between, tested once more after a test was corrected, or the user pressed Continue: it was not sent back for this
			notSentBack: [same(look('fail:a fail:b'), 'fail:a fail:b'), same({ got: 'fail:a fail:b', decision: 'revise' }, { got: 'fail:a fail:b', start: 'recheck' }), same('fail:a fail:b', { got: 'fail:a fail:b', start: 'resume' })]
		}, { yes: [true, true, true, true], first: [false, false], anotherFailure: [false, false], closer: [false, false], notSentBack: [false, false, false] });

		// the tests tried an old program: they say nothing about the change, but that does not go on for ever
		const old = (...tries: readonly string[]) => { const { job, task, step, attempt } = played(tries); return allowedDecisions(job, task, step, attempt, true).includes('retry'); };
		assert.deepStrictEqual([old('fail fail'), old('fail fail', 'fail fail'), old('fail fail', 'fail fail', 'fail fail')], [true, true, false]);
	});

	test('a new plan only while plans bring something, or the user wants it to go on', () => {
		const plans = (...more: readonly JobEventInput[]) => {
			// (in the first plan no step was finished)
			const { job, add, task, step, attempt } = played(['fail fail']);
			add({ e: 'step_state', id: 'T1/S1', state: 'waiting' }, ...more);
			return allowedDecisions(job, task, step, attempt).includes('replan');
		};
		const resumed: JobEventInput = { e: 'attempt', on: 'T1/S4', n: 1, start: 'resume' };
		assert.deepStrictEqual([
			plans(), plans(...replaced(2, 'b')), plans(...replaced(2, 'b'), ...replaced(3, 'c')), plans(...replaced(2, 'b', true), ...replaced(3, 'c')),
			plans(...replaced(2, 'b'), ...replaced(3, 'c', true), ...replaced(4, 'd'), ...replaced(5, 'e'), ...replaced(6, 'f')), plans(...replaced(2, 'b'), ...replaced(3, 'c', true), ...replaced(4, 'd')), plans(...replaced(2, 'b'), ...replaced(3, 'c'), resumed)
		], [true, false, false, true, false, false, true], 'AI-64: a fifth plan of a task is one too many, also when the third one finished a step');
	});

	test('at a look at the work: it goes on while something moves, a stall never as it is', () => {
		const look = (got: string, by: ReportBy = 'checkpoint'): ITry => ({ got, by, decision: 'continue', start: 'more' });
		assert.deepStrictEqual({
			first: allowed([look('fail:a fail:b')]),
			other: allowed([look('fail:a fail:b'), look('fail:a fail:c')]),
			same: allowed([look('fail:a fail:b'), look('fail:a fail:b')]),
			// (who reads for long has nothing to test yet: that is no failed try, but it does not go on for ever either)
			notTested: allowed(Array.from({ length: 4 }, () => look(''))),
			notTestedFiveTimes: allowed(Array.from({ length: 5 }, () => look(''))),
			readAndThenTested: allowed([look(''), look(''), look(''), look('fail:a fail:b')]),
			reportedAfterThem: allowed([look(''), look(''), look('fail:a fail:b'), { got: 'fail:a fail:b' }]),
			testedTwice: allowed([1, 2].map(n => look(`fail:a${n} fail:b${n}`))),
			testedThreeTimes: allowed([1, 2, 3].map(n => look(`fail:a${n} fail:b${n}`))),
			noResultTwice: allowed(['open no', 'open no'].map(got => look(got))),
			noResultThreeTimes: allowed(['open no', 'open no', 'open no'].map(got => look(got))),
			closerInBetween: allowed(['open no', 'open no', 'pass no', 'pass no', 'pass no'].map(got => look(got))),
			sentBackTwice: allowed([{ ...look('fail:a fail:b'), decision: 'retry' }, { ...look('fail:a fail:c'), decision: 'retry' }, look('fail:a fail:d')]),
			stall: allowed([look('open open', 'stall')])
		}, {
			first: 'continue retry revise replan block',
			other: 'continue retry revise replan block',
			same: 'retry revise replan block',
			notTested: 'continue retry revise replan block',
			notTestedFiveTimes: 'retry revise replan block',
			readAndThenTested: 'continue retry revise replan block',
			reportedAfterThem: 'retry revise replan block',
			testedTwice: 'continue retry revise replan block',
			testedThreeTimes: 'retry revise replan block',
			noResultTwice: 'continue retry revise replan block',
			noResultThreeTimes: 'continue retry revise replan block',
			closerInBetween: 'continue retry revise replan block',
			sentBackTwice: 'replan block',
			stall: 'retry revise replan block'
		});
	});

	test('no way is tried for ever: when nothing gets better only block and abort are left, whatever is decided', () => {
		const longest: number[] = [];
		for (let seed = 1; seed <= 200; seed++) {
			let state = seed * 7919 + 1;
			const chance = (n: number) => (state = state * 48271 % 2147483647) % n;
			const { job, add, task } = played([]);
			let tries = 0;
			// (every second one is only looked at in between, its tests fail or give no result, and the Judge goes on in the same way whenever it may)
			const onlyLooks = seed % 2 === 0;
			for (let step = 'T1/S2', start: AttemptStart = 'first', v = 1; tries < 100; tries++) {
				const at = { on: step, n: stepOf(job, step)!.attempts.length + 1 };
				const looks = onlyLooks || chance(3) === 0;
				add({ e: 'attempt', ...at, start }, { e: 'report', ...at, by: looks ? 'checkpoint' : 'text', text: 't' });
				if (!looks || (onlyLooks && chance(4))) {
					add({ e: 'got', ...at, id: `${step}/C1`, got: onlyLooks && chance(2) ? 'not_run' : 'fail', evidence: `another one each time: ${tries}` }, ...(onlyLooks && step !== 'T1/S2' ? [{ e: 'got' as const, ...at, id: `${step}/C2`, got: 'pass' as const }] : []));
				}
				const s = stepOf(job, step)!;
				const rule = ruleJudgment(s, currentAttempt(s)!);
				const open = allowedDecisions(job, task, s, currentAttempt(s)!).filter(d => d !== 'block' && d !== 'abort');
				if (!open.length) {
					break;
				}
				const decision = rule?.decision ?? (onlyLooks && open.includes('continue') ? 'continue' : open[chance(open.length)]);
				add({ e: 'judge', ...at, by: 'judge', progress: 'none', decision, why: 'w' });
				start = decision === 'revise' ? 'recheck' : decision === 'retry' ? 'retry' : 'more';
				if (decision === 'replan') {
					step = `T1/S${++v + 1}`;
					start = 'first';
					add({ e: 'plan', task: 'T1', v, by: 'planner', keeps: ['T1/S1'] }, { e: 'step', id: step, title: 't', expected: ['x'] }, ...['C1', 'C2'].map(c => ({ e: 'case' as const, id: `${step}/${c}`, covers: 'x', what: 'x', how: 'command' as const, kind: 'new' as const, by: 'verifier' as const })));
				}
			}
			longest[seed % 2] = Math.max(longest[seed % 2] ?? 0, tries);
		}
		// (the first plan finished a step, so there are at most four: up to 5 attempts and 2 corrected tests each; looks that bring nothing add at most 5 to that)
		assert.ok(longest[1] <= 4 * 7 && longest[0] <= 4 * 12, `${longest.join(' and ')} attempts`);
	});
});

suite('AI-07 jobControl: the reply of the Judge', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const REPLY: IJudgeReply = { causes: [{ cause: 'executor', why: 'C2 fails' }], progress: 'none', decision: 'retry', why: 'The names are missing', evidence: ['C2'], next: 'Write the names', wrongCases: [], keep: true, question: '' };
	const wrong = (id: string, quote: string) => ({ id, why: 'w', quote });

	test('a test that calls something in another way than the plan says: the words of the plan show that it is wrong', () => {
		const p = played(['pass fail'], { cases: 'command command' });
		const wrongCases = [wrong('C2', 'total(list) gives a number of cents')];
		const refused = () => judgeProblems({ ...REPLY, decision: 'revise', next: '', wrongCases }, p.job, p.task, p.step, p.attempt, ['retry', 'revise']).length;
		const before = refused();
		p.step.calledLike = ['total(list) gives a number of cents'];
		assert.deepStrictEqual([before, refused()], [1, 0]);
	});

	const NAMES_NONE = '"revise" says that a test case or Expected is wrong, and your reply names none. Is a test wrong: put it into "wrong_cases" as {"id":"<one of C2, C3>","why":"<what it tests wrongly>","quote":"<the words that show it>"}. Is the work wrong: take another decision (retry, replan, block, abort).';
	test('every reason to refuse it', () => {
		const p = played([{ got: 'pass fail', next: 'Copy the names from the seating plan into the table', decision: 'retry' }, 'no fail:Expected_2 fail:SyntaxError no'], { cases: 'command command command look' });
		const problems = (reply: Partial<IJudgeReply>, allow: readonly Decision[] = ['retry', 'revise', 'replan', 'block', 'abort'], rules?: string) => judgeProblems({ ...REPLY, ...reply }, p.job, p.task, p.step, p.attempt, allow, rules);
		const noQuote = (id: string) => `${id}: the quote is not in the request, in the step (Expected, Called like this) or in its command. A test case is wrong only when their words show it: copy them exactly. When there are none, take the case out of "wrong_cases" and decide without it (then "revise" is only right when another case or Expected is wrong).`;
		assert.deepStrictEqual({
			good: problems({}),
			notAllowed: problems({ decision: 'continue', why: '' }),
			noWhy: problems({ why: '' }),
			retryWithoutNext: problems({ next: '' }),
			replanWithoutNext: problems({ decision: 'replan', next: '' }),
			triedByThePlan: problems({ decision: 'replan', next: 'write the NAMES into list.md!' }),
			triedAfterARetry: problems({ decision: 'replan', next: 'Copy the names from the seating plan into the new table' }),
			// (saying the same once more is what RETRY is for)
			sameRetry: problems({ next: 'Copy the names from the seating plan into the table' }),
			noSuchCase: problems({ decision: 'revise', wrongCases: [wrong('C9', 'The names must be sorted')] }),
			notInTheRequest: problems({ decision: 'revise', wrongCases: [wrong('C2', 'a line of nobody here')] }),
			tooShort: problems({ decision: 'revise', wrongCases: [wrong('C2', 'the')] }),
			// (its command is written wrongly: these are the words that show it)
			ofItsCommand: judgeProblems({ ...REPLY, decision: 'revise', wrongCases: [wrong('C2', '[ "$(wc -l < x)" = 3 ]')] }, p.job, p.task, { ...p.step, cases: p.step.cases.map(c => ({ ...c, command: 'cat x; [ "$(wc -l < x)" = 3 ]' })) }, p.attempt, ['revise']),
			quoted: ['the names must be sorted', 'No new packages', 'Copy the plan of the hall', 'every seat has a name', 'list.md is there', 'they stand in rows', 'Rows of ten'].map(quote => problems({ decision: 'revise', wrongCases: [wrong('C2', quote)] }, undefined, 'The rule of the house: rows of ten.').length),
			// a test that did not run, or that is broken itself, needs no words of the request
			cannotRun: ['C1', 'C3', 'C4'].map(id => problems({ decision: 'revise', wrongCases: [wrong(id, '')] })),
			reviseWhat: problems({ decision: 'revise' }),
			sameExpected: problems({ decision: 'revise', expected: ['The names are in list.md.', 'they stand in rows'] }),
			newExpected: problems({ decision: 'revise', expected: ['The names are sorted'] }),
			newExpectedOnlyFromExpected: problems({ decision: 'revise', expected: ['The names are sorted'], wrongCases: [wrong('C2', 'they stand in rows')] }),
			newExpectedQuoted: problems({ decision: 'revise', expected: ['The names are sorted'], wrongCases: [wrong('C2', 'must be sorted')] }),
			abort: problems({ decision: 'abort', evidence: [] }),
			block: problems({ decision: 'block', next: '' })
		}, {
			good: [],
			notAllowed: ['"decision" must be one of: retry, revise, replan, block, abort.'],
			noWhy: ['"why" is missing: say why you decide so.'],
			retryWithoutNext: ['"next" is missing: say what must be done now.'],
			replanWithoutNext: ['"next" is missing: say what must be done now.'],
			triedByThePlan: ['"next" is nearly the same as what was tried already: "Read the seats; Write the names into list.md". Name a way of another kind, or take another decision.'],
			triedAfterARetry: ['"next" is nearly the same as what was tried already: "Copy the names from the seating plan into the table". Name a way of another kind, or take another decision.'],
			sameRetry: [],
			noSuchCase: ['There is no test case C9.'],
			notInTheRequest: [noQuote('C2')],
			tooShort: [noQuote('C2')],
			ofItsCommand: [],
			quoted: [0, 0, 0, 0, 0, 0, 0],
			cannotRun: [[], [], [noQuote('C4')]],
			reviseWhat: [NAMES_NONE],
			sameExpected: [NAMES_NONE],
			newExpected: ['"expected" changes what the step asks for: this needs a quote of the request that shows it, in "wrong_cases".'],
			newExpectedOnlyFromExpected: ['"expected" changes what the step asks for: this needs a quote of the request that shows it, in "wrong_cases".'],
			newExpectedQuoted: [],
			abort: ['"evidence" is missing: name what proves that it cannot be done.'],
			block: []
		});
		const user = played([{ by: 'blocked', kind: 'user' }]);
		const ask = (question: string) => judgeProblems({ ...REPLY, decision: 'block', question }, user.job, user.task, user.step, user.attempt, ['block']);
		assert.deepStrictEqual([ask(''), ask('Which hall?')], [['"question" is missing: ask the user what must be decided.'], []]);
	});

	test('the case and the lines it means', () => {
		const { task, step, add } = played(['fail fail']);
		add({ e: 'case_out', id: 'T1/S2/C2', why: 'w' });
		assert.deepStrictEqual({
			cases: ['C1', 'c1', 'S2/C1', 'T1/S2/C1', 'S1/C1', 'T1/S1/C1 (seats)', 'test case C1:', 'C2', 'C3', 'the first one'].map(name => caseNamed(task, step, name)?.id),
			lines: correctedLines({ expected: ['THE names are in list.md', 'They are sorted', ' - '] }, step), none: correctedLines({}, step)
		}, {
			cases: ['T1/S2/C1', 'T1/S2/C1', 'T1/S2/C1', 'T1/S2/C1', 'T1/S1/C1', 'T1/S1/C1', 'T1/S2/C1', undefined, undefined, undefined],
			lines: ['They are sorted'], none: []
		});
	});

	test('what counts: the tests correct the progress, files go back only where a copy is', () => {
		const files: JobEventInput = { e: 'changed', on: 'T1/S2', n: 2, files: [{ path: 'list.md', change: 'changed' }] };
		const judged = (reply: Partial<IJudgeReply>, tries: readonly (string | ITry)[], ...more: readonly JobEventInput[]) => {
			const { step, attempt, add } = played(tries);
			add(...more);
			return judgmentOf({ ...REPLY, ...reply }, step, attempt);
		};
		const base = { by: 'judge', decision: 'retry', why: 'The names are missing', causes: ['executor'], evidence: ['C2 fails', 'C2'], next: 'Write the names' };
		const stagnation = ['fail fail', 'fail fail'];
		assert.deepStrictEqual({
			agrees: judged({}, ['fail fail']),
			again: judged({ causes: [{ cause: 'executor', why: '' }, { cause: 'executor', why: 'x' }, { cause: 'context', why: 'x' }], evidence: ['', 'x'], next: '' }, stagnation),
			disagrees: judged({ progress: 'progress', causes: [], evidence: [] }, stagnation),
			nothingSaid: judged({ progress: undefined }, ['pass fail']).corrected,
			saysBlocked: judged({ progress: 'blocked' }, ['pass fail']).corrected,
			isBlocked: judged({ progress: 'partial' }, [{ by: 'blocked' }]).corrected,
			back: judged({ keep: false }, stagnation, files, { e: 'before', on: 'T1/S2', n: 2, ref: 'p1' }).keep,
			noCopy: judged({ keep: false }, stagnation, files),
			nothingToPutBack: judged({ keep: false }, stagnation, { e: 'before', on: 'T1/S2', n: 2, ref: 'p1' }).keep,
			goesOn: judged({ keep: false, decision: 'continue' }, stagnation, files, { e: 'before', on: 'T1/S2', n: 2, ref: 'p1' }).keep
		}, {
			agrees: { ...base, progress: 'none' },
			again: { by: 'judge', progress: 'stagnation', decision: 'retry', why: 'The names are missing', causes: ['executor', 'context'], evidence: ['x'] },
			disagrees: { ...base, progress: 'stagnation', causes: [], evidence: ['T1/S2/C1', 'T1/S2/C2'], corrected: 'the Judge said "Good progress", the tests show "No progress, again"' },
			nothingSaid: undefined, saysBlocked: undefined, isBlocked: undefined,
			back: false,
			noCopy: { ...base, progress: 'stagnation', corrected: 'the Judge wanted the files put back, but there is no copy of them from before this try' },
			nothingToPutBack: undefined, goesOn: undefined
		});
	});

	test('no usable reply: the program takes the first way that is open', () => {
		const { task, step, attempt } = played(['pass fail open'], { cases: 'command command look' });
		const of = (...allowed: readonly Decision[]) => fallbackJudgment(task, step, attempt, allowed, 'It gave no answer');
		const base = { by: 'program', progress: 'partial', why: 'It gave no answer', causes: [], evidence: ['T1/S2/C2', 'T1/S2/C3'] };
		const stalled = played([{ by: 'stall' }]);
		assert.strictEqual(fallbackJudgment(stalled.task, stalled.step, stalled.attempt, ['retry'], 'w').next, 'Finish the step in another way than before');
		assert.deepStrictEqual([of('continue', 'retry', 'replan', 'block'), of('revise', 'replan', 'block', 'abort'), of('block', 'abort'), of('abort'), of()], [
			{ ...base, decision: 'retry', next: 'Correct what the failed tests show' }, { ...base, decision: 'replan', next: 'Take another way than before' }, { ...base, decision: 'retry', next: 'Correct what the failed tests show' }, { ...base, decision: 'retry', next: 'Correct what the failed tests show' }, { ...base, decision: 'retry', next: 'Correct what the failed tests show' }
		]);
		// (nothing else is open: one more try with what was said last; only after that the task is put aside)
		const said = [{ got: 'fail fail', next: 'Write the names' }, 'fail fail'];
		const after = (tries: readonly (string | ITry)[]) => { const p = played(tries); const j = fallbackJudgment(p.task, p.step, p.attempt, ['block'], 'w'); return [j.decision, j.next]; };
		assert.deepStrictEqual([after(said), after([...said, 'fail fail'])], [['retry', 'Write the names'], ['block', undefined]]);
	});

	test('AI-37: why "go on" is not open any more: the true reason', () => {
		const look = (got: string): ITry => ({ got, by: 'checkpoint', decision: 'continue', start: 'more' });
		const refused = (...tries: readonly ITry[]) => { const { job, task, step, attempt } = played(tries); return judgeProblems({ ...REPLY, decision: 'continue' }, job, task, step, attempt, ['retry'])[0].replace(/^.*"continue" is /, ''); };
		assert.deepStrictEqual([refused(...Array.from({ length: 4 }, () => look('pass no'))), refused(look('fail fail:x'), look('pass fail:x'))], [
			'not open any more: 3 looks in a row brought nothing new, and the same way brings the same again.', 'not open any more: every test that fails now failed at the look before too, with the same words.'
		]);
	});

	test('AI-37: "go on" is never said in the name of a Judge that wants something else, and it counts when it says so itself', () => {
		const look = (got: string): ITry => ({ got, by: 'checkpoint', decision: 'continue', start: 'more' });
		const held = (reply: Partial<IJudgeReply>, tries: readonly ITry[], ...allowed: readonly Decision[]) => { const { task, step, attempt } = played(tries); return heldTo({ ...REPLY, ...reply }, task, step, attempt, allowed)?.decision; };
		const four = Array.from({ length: 4 }, () => look('pass no'));
		assert.deepStrictEqual([
			held({ next: '' }, four, 'continue', 'revise', 'replan', 'block'), held({ decision: 'revise' }, four, 'continue', 'retry', 'replan', 'block'), held({ decision: 'abort' }, four, 'continue', 'retry', 'replan', 'block'),
			// (a detail of its reply was wrong: a quote of a test it named)
			held({ decision: 'continue' }, four, 'continue', 'retry', 'replan', 'block'), held({ decision: 'continue' }, [look('pass no')], 'continue', 'retry'),
			// at a report "continue" accepts the step: as before, not on a reply that cannot be used
			held({ decision: 'continue' }, [{ got: 'pass no' }], 'continue', 'retry')
		], ['replan', 'retry', 'retry', 'continue', 'continue', 'retry']);
	});

	test('the Judge stays with a decision that is not open: what it found counts, and "retry" gets one more try', () => {
		const held = (reply: Partial<IJudgeReply>, tries: readonly (string | ITry)[], ...allowed: readonly Decision[]) => {
			const { task, step, attempt } = played(tries);
			const h = heldTo({ ...REPLY, ...reply }, task, step, attempt, allowed.length ? allowed : ['revise', 'replan', 'block']);
			return h && [h.by, h.decision, h.why, h.next, h.corrected];
		};
		const stuck = ['fail:a fail:b', 'fail:c fail:d'];
		const says = (decision: Decision, corrected: string, next: string | undefined = 'Write the names') => ['judge', decision, 'The names are missing', next, corrected];
		const more = 'the Judge stayed with "retry" after it was told that nothing new had passed: the step gets this one more try';
		const other = (decision: Decision) => `the Judge stayed with "${decision}", which is not open here`;
		assert.deepStrictEqual({
			oneMore: held({}, stuck),
			// (the same failed twice: its idea is tried with a new plan)
			failedTheSame: held({}, ['fail fail', 'fail fail']),
			failedTheSameNoPlanLeft: held({}, ['fail fail', 'fail fail'], 'revise', 'block'),
			hadIt: held({}, [...stuck, 'fail fail']),
			// (AI-64: it was sent back twice: it does not come back a third time, also when it was only looked at in between)
			lookedAtInBetween: held({}, ['fail:a fail:b', 'fail:c fail:d', 'fail:e fail:f'].map(got => ({ got, by: 'checkpoint' }))),
			lookedAtAndHadIt: held({}, ['fail:a fail:b', 'fail:c fail:d', 'fail:e fail:f', 'fail:g fail:h'].map(got => ({ got, by: 'checkpoint' }))),
			saidBefore: held({}, [{ got: 'fail fail', next: 'Write the names' }, 'fail fail']),
			nothingToDo: held({ next: '' }, stuck),
			goesOn: held({ decision: 'continue' }, stuck),
			onlyWait: held({ decision: 'continue' }, stuck, 'block'),
			waited: held({ decision: 'continue' }, [...stuck, 'fail fail'], 'block'),
			detail: held({ decision: 'replan' }, stuck),
			whichTest: held({ decision: 'revise' }, stuck),
			whichTestAgain: held({ decision: 'revise' }, [...stuck, 'fail fail']),
			// (what it names as the cause, or as the next thing to do, is a reason too)
			noWhy: held({ why: '' }, stuck)?.slice(0, 2),
			noReason: held({ why: '', causes: [], next: '' }, stuck)
		}, {
			oneMore: says('retry', more), failedTheSame: says('replan', other('retry')), failedTheSameNoPlanLeft: says('retry', more), hadIt: says('replan', other('retry')), lookedAtInBetween: says('replan', other('retry')), lookedAtAndHadIt: says('replan', other('retry')), saidBefore: says('replan', other('retry')), nothingToDo: says('replan', other('retry'), 'Take another way than before'),
			goesOn: says('replan', other('continue')), onlyWait: says('retry', other('continue')), waited: says('block', other('continue')),
			detail: says('replan', 'something was missing in the reply of the Judge, what it found counts'), whichTest: says('retry', 'the Judge said "revise", but not what that needs, so it is "retry": what it found counts'),
			whichTestAgain: says('replan', 'the Judge said "revise", but not what that needs, so it is "replan": what it found counts'), noWhy: ['judge', 'retry'], noReason: undefined
		});
		const refused = (tries: readonly string[]) => { const { job, task, step, attempt } = played(tries); return judgeProblems(REPLY, job, task, step, attempt, ['revise', 'replan']); };
		const why = (text: string) => [`"decision" must be one of: revise, replan. "retry" is not open any more: ${text}. What you found still counts: put it into "why" and "next" of the decision you take.`];
		assert.deepStrictEqual([refused(stuck), refused(['fail fail', 'fail fail'])], [why('2 attempts in a row passed no new test'), why('it was sent back already, and exactly the same failed again')]);
	});

	test('the ways that were tried, and whether one is the same again', () => {
		const { task, add } = played([]);
		add(...replaced(2, 'b'), { e: 'plan', task: 'T1', v: 3, by: 'program' });
		assert.deepStrictEqual({
			tried: triedApproaches(task),
			same: [
				['Read the file with a parser', 'read the FILE, with a parser.'], ['Copy the names from the seating plan into the table', 'Copy the names from the seating plan into the new table'], ['\u7528\u811a\u672c\u6392\u5e8f\u540d\u5b57', '\u7528\u4e00\u4e2a\u811a\u672c\u6392\u5e8f\u540d\u5b57'], ['do it', 'Do it!']
			].map(([a, b]) => sameApproach(a, b)),
			other: [
				['Read the file with a parser', 'Read the names by hand'], ['Write the names', 'Write the names of the people in both halls into another table'], ['\u7528\u811a\u672c\u6392\u5e8f\u540d\u5b57', '\u624b\u5de5\u5199\u5165\u8868\u683c'], ['do it', 'or so'], ['Write the names', '']
			].map(([a, b]) => sameApproach(a, b))
		}, {
			tried: ['Read the seats; Write the names into list.md', 'way 2', 'Write the list'],
			same: [true, true, true, true], other: [false, false, false, false, false]
		});
	});
});
