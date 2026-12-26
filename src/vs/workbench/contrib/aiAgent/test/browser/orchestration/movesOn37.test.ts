/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IJobHost } from '../../../browser/orchestration/jobHost.js';
import { act, EngineBench, IScript, proof, read, say, WorkTurn, write } from './engineBench.js';

/*
 * AI-37: "go on" is only said while something moves. (Seen in a real run: three tests of a step ran out of time at eleven
 * looks. Nothing had failed, so the program itself said "go on" at eight of them, and the step went round for hours.)
 */
suite('AI-37 going on only while something moves', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const DONE = 'a.txt says red', SEEN = 'the window shows it';
	const cases = () => ({ cases: [proof(DONE, 'has a.txt red'), proof(SEEN, 'hangs a.txt red')] });
	const planner = () => ({ goal: 'g', requirements: [{ title: 'Red', done_when: [DONE, SEEN] }], tasks: [{ title: 'Make it red', done_when: [DONE, SEEN], changes: ['a.txt'], serves: [1] }] });
	/** So many looks: at each the file was changed a little. */
	const looks = (n: number, from = 0): WorkTurn[] => Array.from({ length: n * 40 }, (_, i) => act(i % 40 ? read('a.txt') : write('a.txt', `red ${from + i / 40}`)));
	const judge = (decision: string, more: object = {}) => ({ causes: ['executor: the window never opens'], progress: 'none', decision, why: 'It never ends', evidence: ['C2'], next: 'Close the window at the end', wrong_cases: [], expected: [], keep: true, question: '', ...more });

	let b0: EngineBench;
	/** This command fails before the work, never ends on work that is red, and passes at last. */
	const slow = (hangs: string): Partial<IJobHost> => ({
		runCheck: async command => {
			const text = b0.files.get('a.txt')!;
			const timedOut = text.includes('red') && !text.includes('at last');
			return command === hangs ? { exitCode: timedOut ? 124 : text.includes('red') ? 0 : 1, output: 'waiting', timedOut, changed: [], ms: 1 } : { ...b0['runCheck'](command), ms: 1 };
		}
	});
	/** What a test gave at each check; `left`: it was not run again. */
	const got = (b: EngineBench, id: string) => b.store.events.flatMap(e => e.e === 'got' && e.id === `T1/S1/${id}` ? [e.why?.startsWith('Not run again') ? 'left' : e.got] : []);

	async function run(work: WorkTurn[], script: Partial<IScript>, over: Partial<IJobHost> = {}) {
		const b: EngineBench = b0 = disposables.add(new EngineBench({ 'a.txt': 'white' }, { planner, cases, work: { T1: work }, ...script }, over));
		const r = await b.run();
		return { b, r, story: b.story('judge') };
	}

	test('a test that never gives a result: the program says "go on" once, the Judge at most twice more, then the way changes', async () => {
		const asked: string[] = [];
		const { b, story } = await run([...looks(5), say('It is red.')], {
			// (a Judge that would go on for ever)
			judge: user => { asked.push(user); return judge(/^- continue:/m.test(user) ? 'continue' : 'retry', { next: `Close the window, idea ${asked.length}` }); }
		});
		assert.deepStrictEqual(story.slice(0, 5), ['rule: continue, partial', 'judge: continue, none', 'judge: continue, stagnation', 'judge: retry, stagnation', 'judge: retry, stagnation'], b.story().join('\n'));
		const fact = (n: number) => /No result again: C2[^,]*, (\d+) times in a row \(It was stopped after \d+ seconds\)(, so it was not run at this look)?/.exec(asked[n])?.slice(1);
		assert.deepStrictEqual([fact(0), fact(1), fact(2)], [['2', undefined], ['2', ', so it was not run at this look'], ['2', ', so it was not run at this look']]);
		// before the work; at the first two looks; once after it was sent back, and at the end of the step
		assert.deepStrictEqual(got(b, 'C2').slice(0, 5), ['not_run', 'not_run', 'left', 'left', 'not_run'], b.story().join('\n'));
		assert.ok(asked[1].includes('now: NOT RUN (Not run again at this look: it gave no result 2 times in a row (It was stopped after 120 seconds). It runs when the step is reported)'), asked[1]);
	});

	test('what was left out at looks runs when the step is reported, also when nothing was changed since', async () => {
		const { b, r } = await run([...looks(3), ...Array.from({ length: 3 }, () => act(read('a.txt'))), say('It is red.')], { judge: user => judge(/^- continue:/m.test(user) ? 'continue' : 'retry') });
		assert.deepStrictEqual([r.stopReason, got(b, 'C2'), got(b, 'C1')], ['done', ['not_run', 'not_run', 'left', 'not_run'], ['pass', 'pass', 'pass', 'pass']], b.story().join('\n'));
		assert.strictEqual(b.commands.filter(c => c.startsWith('hangs')).length, 4, b.commands.join('\n'));
		assert.match(b.store.job.tasks[0].steps[0].stateWhy ?? '', /^Not checked: .*It was stopped after 120 seconds/);
	});

	test('a correction is seen at the first look after the work was sent back', async () => {
		let asks = 0;
		const { b, r } = await run([...looks(3), act(write('a.txt', 'red at last')), ...Array.from({ length: 39 }, () => act(read('a.txt'))), say('It is red.')], { judge: () => judge(asks++ ? 'retry' : 'continue') }, slow('hangs a.txt red'));
		assert.deepStrictEqual([r.stopReason, b.store.job.tasks[0].steps[0].state, got(b, 'C2')], ['done', 'accepted', ['not_run', 'not_run', 'left', 'pass', 'pass']], b.story().join('\n'));
	});

	test('a test that builds the program always runs, or the others would try the old one', async () => {
		const builds = 'npm run compile && has a.txt red';
		const { b } = await run([...looks(4), say('It is red.')], { cases: () => ({ cases: [proof(DONE, 'has a.txt red'), proof(SEEN, builds)] }), judge: user => judge(/^- continue:/m.test(user) ? 'continue' : 'retry') }, slow(builds));
		assert.deepStrictEqual(got(b, 'C2').slice(0, 4), ['not_run', 'not_run', 'not_run', 'not_run'], b.story().join('\n'));
	});

	test('the test can be looked at in another way: it is written anew, and the step ends', async () => {
		const corrected = { covers: SEEN, what: 'The file shows it', kind: 'new', how: 'command', command: 'has a.txt red', replaces: 'C2' };
		const { b, r, story } = await run([...looks(3), say('It is red.')], {
			cases: user => user.includes('WRONG') || user.includes('wrong') && user.includes('It takes too long') ? { cases: [corrected] } : cases(),
			judge: () => judge('revise', { causes: ['verifier: It takes too long'], wrong_cases: [{ id: 'C2', why: 'It takes too long', quote: '' }] })
		});
		assert.deepStrictEqual([r.stopReason, story, b.store.job.tasks[0].state], ['done', ['rule: continue, partial', 'judge: revise, none', 'rule: continue, progress', 'rule: continue, progress'], 'completed'], b.story().join('\n'));
	});

	test('nobody can test it here: it is told to finish, the step is taken, and the user reads what was not checked', async () => {
		const { b, r, story } = await run([...looks(2), say('It is red.')], { judge: () => judge('retry', { causes: ['environment: no window can open here'], next: 'Finish it and report' }) });
		const [step] = b.store.job.tasks[0].steps;
		assert.deepStrictEqual([r.stopReason, story, step.state, /^Not checked: .*It was stopped after/.test(step.stateWhy ?? '')], ['done', ['rule: continue, partial', 'judge: retry, none', 'rule: continue, stagnation'], 'unproven', true], b.story().join('\n'));
	});

	test('all tests passed, it was told to finish, and it only goes on reading: the step is taken', async () => {
		const { b, story } = await run([act(write('a.txt', 'red')), ...Array.from({ length: 79 }, () => act(read('a.txt'))), say('It is red.')], { cases: () => ({ cases: [proof(DONE, 'has a.txt red'), proof(SEEN, 'lacks a.txt white')] }) });
		assert.deepStrictEqual([story, b.store.job.tasks[0].steps[0].state, b.count('judge')], [['rule: continue, progress', 'rule: continue, progress'], 'accepted', 0], b.story().join('\n'));
	});
});
