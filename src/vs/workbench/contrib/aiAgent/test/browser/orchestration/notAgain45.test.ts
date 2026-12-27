/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IJobContents } from '../../../browser/orchestration/jobHost.js';
import { currentAttempt, outcomeOf } from '../../../common/orchestration/jobModel.js';
import { isStillCounting } from '../../../common/orchestration/jobText.js';
import { act, EngineBench, IScript, planOf, proof, say, write } from './engineBench.js';

/* AI-45: in a whole job, a slow test that passed is not run again while nothing it can see has changed, and the job says so. */
suite('AI-45 a whole job does not run a slow test twice for nothing', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const [A, B] = ['has /p/a.txt red', 'has /p/b.txt red'];

	/** `ms`: how long each test takes. Without `knows`, nobody can say what is in the files. */
	async function run(script: Partial<IScript> & Pick<IScript, 'work'>, ms = 60_000, knows = true) {
		const contents: IJobContents = {
			repository: async (_folder, commit) => ({ root: '/p', head: 'c1', commit: commit ?? 'c1', files: new Map([...b.files]) }),
			of: async paths => new Map(paths.map(p => [p, b.files.get(p) ?? '']))
		};
		const b: EngineBench = disposables.add(new EngineBench({ '/p/a.txt': 'white', '/p/b.txt': 'white' }, {
			planner: () => planOf([{ title: 'Make a red', done_when: ['a says red'], changes: ['/p/a.txt'] }, { title: 'Make b red', done_when: ['b says red'], changes: ['/p/b.txt'], needs: ['T1'] }]),
			cases: (_user, n) => ({ cases: [n ? proof('b says red', B) : proof('a says red', A)] }), ...script
		}, { folders: () => ['/p'], commandsRunIn: '/p', runCheck: async command => ({ ...b['runCheck'](command), ms }), ...(knows ? { contents } : {}) }));
		await b.run();
		return b;
	}
	const work = { T1: [act(write('/p/a.txt', 'red')), say('a is red.')], T2: [act(write('/p/b.txt', 'red')), say('b is red.')] };
	const times = (b: EngineBench, command: string) => b.commands.filter(c => c === command).length;
	const lastNote = (b: EngineBench) => b.story('note').filter(n => n.includes('tests failed')).at(-1);

	test('the last check runs only what a later change can have broken, and says what did not run', async () => {
		const [slow, fast, blind] = [await run({ work }), await run({ work }, 1000), await run({ work }, 60_000, false)];
		assert.deepStrictEqual([slow, fast, blind].map(b => [b.store.job.requirements[0].state, times(b, A), times(b, B)]), [['met', 3, 2], ['met', 3, 3], ['met', 3, 3]], slow.story().join('\n'));
		assert.deepStrictEqual([slow, fast].map(lastNote), [
			'note: None of these 2 tests failed. One did not run again: it passed before, and since then AnyAgent saw no change of what it depends on.', 'note: None of these 2 tests failed.'
		]);
	});

	test('a second report with nothing changed: the slow test counts as it was, its row says so; after a change it runs', async () => {
		const read = { covers: 'a says red', what: 'It is said well', kind: 'new', how: 'reading' };
		const script = (...turns: IScript['work']['T1']): Partial<IScript> & Pick<IScript, 'work'> => ({
			planner: () => planOf([{ title: 'Make a red', done_when: ['a says red'], changes: ['/p/a.txt'] }]), cases: () => ({ cases: [proof('a says red', A), read] }),
			check: (user, n) => ({ results: [...user.matchAll(/^(C\d+): /gm)].map(m => ({ id: m[1], got: n ? 'pass' : 'fail', why: 'So it is', evidence: 'It is there' })), false_claim: '', wrong_language: false }),
			judge: () => ({ decision: 'retry', why: 'It is not said well', evidence: ['C2'], progress: 'forward', next: 'Say it again' }), work: { T1: [act(write('/p/a.txt', 'red')), say('a is red.'), ...turns] }
		});
		const [same, other] = [await run(script(say('a is red, and it was before.'))), await run(script(act(write('/p/a.txt', 'very red')), say('a is very red.')))];
		assert.deepStrictEqual([same, other].map(b => [b.story('report').length, b.store.job.requirements[0].state, times(b, A)]), [[2, 'met', 2], [2, 'met', 3]], same.story().join('\n'));
		const got = [same, other].map(b => outcomeOf(currentAttempt(b.store.job.tasks[0].steps[0]), 'T1/S1/C1'));
		assert.deepStrictEqual(got.map(r => [r?.got, isStillCounting(r), r?.ms]), [['pass', true, undefined], ['pass', false, 60_000]]);
		assert.ok(/^Not run again: it passed at .+, and since then AnyAgent saw no change of what it depends on$/.test(got[0]?.why ?? ''), got[0]?.why);
	});

	test('a test that failed at the last check is known to fail when its repair begins, and it runs after the repair', async () => {
		const script = { cases: (_user: string, n: number) => ({ cases: [n === 1 ? proof('b says red', B) : proof('a says red', A)] }), work: { ...work, T2: [act(write('/p/b.txt', 'red'), write('/p/a.txt', 'white')), say('b is red.')], T3: [act(write('/p/a.txt', 'red')), say('a is red again.')] } };
		const [slow, blind] = [await run(script), await run(script, 60_000, false)];
		assert.deepStrictEqual([slow, blind].map(b => [b.story('case_before'), b.store.job.requirements[0].state, times(b, A)]), [
			[['before T1/S1/C1 fail', 'before T2/S1/C1 fail', 'before T3/S1/C1 fail'], 'met', 4], [['before T1/S1/C1 fail', 'before T2/S1/C1 fail', 'before T3/S1/C1 fail'], 'met', 6]
		], slow.story().join('\n'));
		assert.strictEqual(slow.commands.at(-1), B, 'the repair can have broken it');
	});
});
