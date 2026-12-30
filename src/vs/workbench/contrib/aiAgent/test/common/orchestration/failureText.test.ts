/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { caseInWords, MAYBE_WRONG, NOT_SHOWN, withoutPlaces } from '../../../common/orchestration/caseWords.js';
import { COULD_NOT, DATA_STAYS, nextStep, NO_COMMANDS, ONLY_READ, outcomeText, runOutcome } from '../../../common/orchestration/failureText.js';
import { STOPPED_REPEATING } from '../../../common/approachChange.js';
import { CaseResult, JobEventInput, JobStore, ONE_AI } from '../../../common/orchestration/jobModel.js';

suite('AI-86 a run that fails says clearly what failed', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/** A finished run of one AI: each point with its cases, how each ended and why. */
	function jobOf(points: readonly (readonly [point: string, ...cases: (readonly [what: string, got: CaseResult, why?: string])[]])[], more: readonly JobEventInput[] = [], state: 'accepted' | 'unproven' = 'accepted', why?: string) {
		const store = disposables.add(new JobStore('job1', 'The request', []));
		const add = (ev: JobEventInput) => store.add(ev);
		add({ e: 'start', id: 'job1', round: 1, request: 'The request', flow: ONE_AI });
		points.forEach(([point, ...cases], i) => add({ e: 'req', id: `R${i + 1}`, title: point.slice(0, 160), quote: point, doneWhen: cases.map(c => c[0]) }));
		add({ e: 'task', id: 'T1', title: 'The request', serves: points.map((_p, i) => `R${i + 1}`), output: 'change', doneWhen: [], size: 'large', by: 'plan' });
		add({ e: 'plan', task: 'T1', v: 1, by: 'program' });
		add({ e: 'step', id: 'T1/S1', title: 'The request', expected: ['It is done'] });
		add({ e: 'attempt', on: 'T1/S1', n: 1, start: 'first' });
		add({ e: 'checking', on: 'T1/S1', n: 1 });
		let n = 0;
		for (const [point, ...cases] of points) {
			for (const [what, got, reason] of cases) {
				const id = `T1/S1/C${++n}`;
				add({ e: 'case', id, covers: point.replace(/\s+/g, ' '), what, how: 'look', kind: 'new', by: 'verifier' });
				add({ e: 'got', on: 'T1/S1', n: 1, id, got, ...(reason ? { why: reason } : {}) });
			}
		}
		more.forEach(add);
		add({ e: 'step_state', id: 'T1/S1', state, ...(why ? { why } : {}) });
		add({ e: 'task_state', task: 'T1', state: 'completed' });
		return store.job;
	}

	/** The first case failed, something was changed, and it failed again. */
	const FAILS: readonly JobEventInput[] = [{ e: 'got', on: 'T1/S1', n: 2, id: 'T1/S1/C1', got: 'fail', why: 'It is green' }];
	const AGAIN: readonly JobEventInput[] = [{ e: 'attempt', on: 'T1/S1', n: 2, start: 'retry' }, { e: 'changed', on: 'T1/S1', n: 2, files: [{ path: 'a.txt', change: 'changed' }] }, ...FAILS];

	test('in the points of the user: what does not work, what else is wrong now, what could not be checked', () => {
		const job = jobOf([
			['The first reading plays by itself', ['A new reading plays', 'pass'], ['A second reading in the same window plays', 'fail', 'It stays at 0:00 (entityDetailEditor.ts:15821-15825)'], ['A clip that is ready after 8 s plays', 'not_run', NOT_SHOWN]],
			['Opening it again plays nothing', ['After a restart nothing plays', 'not_run', `${MAYBE_WRONG}: it plays from 4.68 s`]],
			['The tests pass', ['The tests pass', 'pass']],
			['Everything else is as before', ['reader.ts: what the request does not speak of gives the very same as before the work', 'pass']],
			['Nothing else is wrong', ['Also found: The old timer is never stopped', 'fail', 'The old timer is never stopped']]
		]);
		assert.strictEqual(outcomeText(runOutcome(job)!), [
			'Failed. 1 of the 3 things you asked for does not work completely, and 1 could not be checked. 1 other thing is wrong now.', '',
			'Does not work:', '- The first reading plays by itself (1 of 3 cases)', '  - A second reading in the same window plays: It stays at 0:00', '',
			'Also wrong now:', '- The old timer is never stopped', '',
			'Not checked:', '- The first reading plays by itself (1 of 3 cases)', '  - A clip that is ready after 8 s plays', '- Opening it again plays nothing', '  - After a restart nothing plays: the check did not see this happen, it only suspects: it plays from 4.68 s'
		].join('\n'));
	});

	test('a long list names the first cases of each point and how many more there are; the data has them all', () => {
		const long = 'x'.repeat(900);
		const job = jobOf([['One', ...Array.from({ length: 20 }, (_, i) => [`case ${i} is right`, 'not_run', NOT_SHOWN] as const)], ['Two', ['It is red', 'fail', long]]]);
		const outcome = runOutcome(job)!;
		assert.deepStrictEqual([outcome.unchecked[0].cases.length, outcome.broken[0].cases[0].why?.length], [20, 900]);
		assert.match(outcomeText(outcome), /Not checked:\n- One\n {2}- case 0 is right\n {2}- case 1 is right\n {2}- and 18 more$/);
		assert.ok(outcomeText(outcome).length < 700);
	});

	test('a case that was taken out is not named; why nobody looked is; a run of several tasks has no such text', () => {
		const job = jobOf([['It is red', ['It is red', 'fail', 'It is blue'], ['It is round', 'not_run']]], [{ e: 'case_out', id: 'T1/S1/C2', why: 'Nobody asked' }], 'unproven', 'Nobody else looked at the finished work');
		assert.strictEqual(outcomeText(runOutcome(job)!), 'Failed. What you asked for does not work.\n\nDoes not work:\n- It is red: It is blue\n\nNot checked:\n- Nobody else looked at the finished work');
		assert.strictEqual(runOutcome({ ...job, oneAi: undefined }), undefined);
	});

	test('AI-89: a run that was stopped because nothing new came says so under the first sentence', () => {
		const points = [['It is red', ['It is red', 'fail', 'It is blue']], ['It is round', ['It is round', 'not_run', NOT_SHOWN]]] as const;
		const job = jobOf(points, [{ e: 'note', text: STOPPED_REPEATING }]);
		assert.strictEqual(outcomeText(runOutcome(job)!), `Failed. 1 of the 2 things you asked for does not work, and 1 could not be checked.\n${STOPPED_REPEATING}\n\nDoes not work:\n- It is red: It is blue\n\nNot checked:\n- It is round`);
		assert.strictEqual(runOutcome(jobOf(points))!.stopped, undefined);
	});

	test('places in the code are left out, other numbers and names stay', () => {
		assert.deepStrictEqual([
			'It stays at 0:00 (src/a/player.ts:12)', 'The timer in src/a/player.ts:12-15 never stops', 'It is cleared too early (entityDetailEditor 15821-15825)', '\u5b83\u4e0d\u64ad\u653e\uff08player.ts:15821\u884c\uff09\u3002', 'fizz.py, line 5 is Buzz (player.ts, line 40)', '\u8ba1\u65f6\u5668\u5728 player.ts:12 \u884c\u88ab\u6e05\u9664', 'It never stops (see a.ts:1-2, 7 and b.ts:9)', 'player.ts:12'
		].map(withoutPlaces), ['It stays at 0:00', 'The timer in player.ts never stops', 'It is cleared too early', '\u5b83\u4e0d\u64ad\u653e\u3002', 'fizz.py, line 5 is Buzz', '\u8ba1\u65f6\u5668\u5728 player.ts\u88ab\u6e05\u9664', 'It never stops', 'player.ts']);
		const values = [
			'It plays from 4.68 s (0:04 / 0:12)', 'README.md does not name it', 'python fib.py 10 prints 55', '`calc.py 10 20` prints 40 instead of 30', 'The date is wrong (expected 2026-12-29, got 2026-12-28)',
			'A second booking (10:00 - 11:00) is refused', '\u9884\u7ea6\u65f6\u6bb5\uff0810:00-11:00\uff09\u6ca1\u6709\u663e\u793a', 'Nothing is printed (python todo.py list ends with code 1: no such table)', 'The commands (todo.py add, todo.py list) work', 'The report (years 2025-2026) is empty', 'src/a/player.ts is missing'
		];
		assert.deepStrictEqual(values.map(withoutPlaces), values);
	});

	test('all that was asked for works and something else is wrong: that is said first, and not that it failed', () => {
		const own = ['Nothing else is wrong', ['Also found: The old timer is never stopped', 'fail', 'It still ticks']] as const;
		const heads = [
			jobOf([['One', ['It is red', 'pass']], own]),
			jobOf([['One', ['It is red', 'not_run']], own]),
			jobOf([['One', ['It is red', 'pass'], ['It is round', 'not_run']], ['Two', ['It is big', 'pass']], own]),
			jobOf([['One', ['It is red', 'pass']], own], [], 'unproven', 'Nobody else looked at the finished work')
		].map(job => outcomeText(runOutcome(job)!).split('\n')[0]);
		assert.deepStrictEqual(heads, [
			'Everything you asked for works, but 1 other thing is wrong now.',
			'Failed. What you asked for could not be checked. 1 other thing is wrong now.',
			'Failed. 1 of the 2 things you asked for could not be checked completely. 1 other thing is wrong now.',
			'Failed. 1 other thing is wrong now.'
		]);
	});

	test('only some cases of a point are wrong: it does not work completely, with the numbers; the data of the user is no wish of his', () => {
		const of = (n: number, ...others: (readonly [string, CaseResult])[]) => [...Array.from({ length: n }, (_, i) => [`case ${i} is right`, 'pass'] as const), ['It is red', 'fail', 'It is blue'] as const, ...others];
		const data = [DATA_STAYS, ['data.json: everything that was in it before is still in it', 'fail', 'An example was added']] as const;
		assert.deepStrictEqual([
			jobOf([['One', ...of(11)]]), jobOf([['One', ...of(2, ['It is big', 'fail'], ['It is round', 'not_run'])]]), jobOf([['One', ...of(1)], ['Two', ...of(0)], ['Three', ['It is big', 'pass']]]), jobOf([['One', ['It is red', 'pass']], data])
		].map(job => runOutcome(job)!.head), [
			'What you asked for does not work completely: 1 of 12 cases is wrong.', 'What you asked for does not work completely: 2 of 5 cases are wrong, and 1 could not be checked.',
			'2 of the 3 things you asked for do not work.', 'Everything you asked for works, but 1 other thing is wrong now.'
		]);
	});

	test('a fault is said once and in the words of whoever found it, also from an older run; what nobody saw is only suspected', () => {
		assert.deepStrictEqual([
			caseInWords('Also found: The timer ticks on', 'not_run', MAYBE_WRONG), caseInWords('Also found: The timer ticks on', 'not_run', `${MAYBE_WRONG}: The timer ticks on`), caseInWords('This does not happen: The timer ticks on', 'fail', 'It still ticks'),
			caseInWords('This does not happen: The timer ...', 'fail', 'The timer ticks on for ever'), caseInWords('It plays', 'not_run', `${MAYBE_WRONG}: It is silent`), caseInWords('It plays', 'not_run', NOT_SHOWN),
			caseInWords('Also found: It crashes when the file is empty', 'fail', 'It crashes when the file is missing'), caseInWords('Also found: It crashes when the file is empty', 'not_run', 'could not be tried: there is no such file'),
			caseInWords('Also found: It crashes', 'not_run', 'It was wrong before the last changes, and it was not checked again')
		], [
			{ text: 'The timer ticks on', why: 'the check only suspects this, it did not see it happen' }, { text: 'The timer ticks on', why: 'the check only suspects this, it did not see it happen' }, { text: 'The timer ticks on', why: 'It still ticks' },
			{ text: 'The timer ticks on for ever' }, { text: 'It plays', why: 'the check did not see this happen, it only suspects: It is silent' }, { text: 'It plays' },
			{ text: 'It crashes when the file is missing' }, { text: 'It crashes when the file is empty', why: 'the check only suspects this, it did not see it happen' },
			{ text: 'It crashes', why: 'It was wrong before the last changes, and it was not checked again' }
		]);
		const long = 'The timer ticks on '.repeat(40).trim();
		assert.match(outcomeText(runOutcome(jobOf([['One', ['It is red', 'fail', 'It is blue']], ['Nothing else is wrong', [`Also found: ${long}`, 'not_run', MAYBE_WRONG]]]))!), /ticks[^\n]*\.\.\.: the check only suspects this, it did not see it happen$/);
	});

	test('a requirement that is not met without a case that says so is named all the same', () => {
		const job = jobOf([['One', ['It is red', 'pass']], ['Nothing else is wrong', ['Also found: The timer ticks on', 'fail']]], [{ e: 'case_out', id: 'T1/S1/C2', why: 'It is gone' }, { e: 'req_state', id: 'R2', state: 'not_met', missing: 'The timer ticks on' }]);
		assert.strictEqual(outcomeText(runOutcome(job)!), 'Everything you asked for works, but 1 other thing is wrong now.\n\nAlso wrong now:\n- The timer ticks on');
	});

	test('as on the card: of each case the last time it was tried counts, and what was never tried is not checked', () => {
		const job = jobOf([['One', ['It is red', 'fail', 'It is blue'], ['It is round', 'fail', 'It is square'], ['It is big', 'pass']]], [
			{ e: 'case', id: 'T1/S1/C4', covers: 'One', what: 'It is heavy', how: 'look', kind: 'new', by: 'verifier' },
			...AGAIN
		]);
		const { broken, unchecked } = runOutcome(job)!;
		assert.deepStrictEqual([broken[0].cases, unchecked[0].cases], [
			[{ id: 'T1/S1/C1', text: 'It is red', why: 'It is green', isAgain: true }, { id: 'T1/S1/C2', text: 'It is round', why: 'It is square' }],
			[{ id: 'T1/S1/C4', text: 'It is heavy' }]
		]);
	});

	test('what to do next: Continue alone only when nothing of the user is missing; else that is named', () => {
		const wrong = ['One', ['It is red', 'fail', 'It is blue']] as const;
		const next = (job: ReturnType<typeof jobOf>, isSaved = true, notAllowed?: string[]) => nextStep(runOutcome(job)!, isSaved, notAllowed).replace(' The answer of the AI and what it did are below.', '');
		assert.deepStrictEqual([
			next(jobOf([wrong])), next(jobOf([wrong]), false), next(jobOf([wrong]), true, ['git push', 'npm install']),
			next(jobOf([wrong], [{ e: 'note', text: NO_COMMANDS }])), next(jobOf([wrong], [], 'unproven', ONLY_READ)),
			next(jobOf([wrong], [], 'unproven', 'Nobody else looked at the finished work: the model does not answer')),
			next(jobOf([[...wrong, ['It is round', 'not_run', `${COULD_NOT}The server at :3000 does not answer.`], ['It is big', 'not_run', `${COULD_NOT}The server at :3000 does not answer.`]]])),
			next(jobOf([wrong], AGAIN))
		], [
			'What to do next: press Continue, and the AI goes on with what is listed here.',
			'What to do next: press Run to start again.',
			'What to do next: allow what the AI asked for and nobody answered (git push; npm install), then press Continue.',
			'What to do next: switch Run commands on in the card, then press Continue. Without it the AI can build and test nothing.',
			'What to do next: switch Run commands on in the card, then press Continue. Without it the AI can build and test nothing.',
			'What to do next: the check of the work did not come to its end (the reason stands under "Not checked"). Put that right, then press Continue.',
			'What to do next: this was in the way of the check: The server at :3000 does not answer. Put that right if you can, then press Continue.',
			'What to do next: press Continue, and the AI goes on with what is listed here. "It is red" failed again after the AI went over it once more: read in its answer what it says of it, or change the request and say more exactly what has to come out.'
		]);
	});
});
