/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { act, EngineBench, IScript, planOf, proof, say, WorkTurn, write } from './engineBench.js';

/**
 * AI-50: a task was to find out why pages stay empty. It had the reason after half an hour, and went on for more than an
 * hour with the repair, its tests and a commit, while the task that was there for the repair waited for the reason.
 */
suite('AI-50 a task that only asks for an answer', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const WHY = 'It says why the page is empty', FULL = 'page.txt says full';
	const CAUSE = 'The page is empty because page.txt says empty.';
	const saw = (got: string) => (user: string) => ({ results: [...user.matchAll(/^(C\d+): /gm)].map(m => ({ id: m[1], got, why: 'read', evidence: CAUSE })), false_claim: '', wrong_language: false });
	const bench = (cause: WorkTurn[], more: Partial<IScript> = {}, plan: object = {}) => disposables.add(new EngineBench({ 'page.txt': 'empty', 'notes.txt': '' }, {
		planner: () => planOf([
			{ title: 'Find out why the page is empty', done_when: [WHY], output: 'answer', changes: [], gives: ['the reason'], ...plan },
			{ title: 'Repair the page', done_when: [FULL], changes: ['page.txt'], needs: [{ task: 'T1', what: 'the reason' }] }
		]),
		cases: () => ({ cases: [proof(FULL, 'has page.txt full')] }), check: saw('pass'),
		work: { T1: cause, T2: [act(write('page.txt', 'full')), say('It is full.')] }, ...more
	}));
	const told = (b: EngineBench) => b.readBy('T1').split('Not done yet: your task only asks for an answer').length - 1;

	test('it begins with the repair another task is there for: it is told once, with all the calls of that turn, and answers', async () => {
		const b = bench([act(write('page.txt', 'half full'), write('page.txt', 'full')), say(CAUSE)]);
		assert.strictEqual((await b.run()).stopReason, 'done', b.story().join('\n'));
		assert.deepStrictEqual([b.story().filter(l => l === 'write_file blocked').length, b.store.job.tasks.map(t => t.files.length), b.files.get('page.txt')], [2, [0, 1], 'full'], b.story().join('\n'));
		assert.ok(b.readBy('T1').includes('and T2 "Repair the page" changes page.txt. Can you answer now? Then reply with the result, and say in it what has to be changed and where.'), b.readBy('T1'));
	});

	test('it needs the change to find the answer: the second call is done', async () => {
		const b = bench([act(write('page.txt', 'trying')), act(write('page.txt', 'trying')), act(write('page.txt', 'empty')), say(CAUSE)]);
		assert.strictEqual((await b.run()).stopReason, 'done', b.story().join('\n'));
		assert.deepStrictEqual([told(b), b.store.events.filter(e => e.e === 'action' && e.on === 'T1/S1' && e.state === 'ok').length], [1, 2], b.story().join('\n'));
	});

	test('a file no other task changes, one its own plan names, and a task that is there to change something: nothing is said', async () => {
		for (const [file, plan] of [['notes.txt', {}], ['page.txt', { changes: ['page.txt'] }], ['page.txt', { output: 'change', changes: ['notes.txt'] }]] as const) {
			const b = bench([act(write(file, 'tried')), say(CAUSE)], { cases: user => ({ cases: [user.includes(FULL) && !user.includes(`- ${WHY}`) ? proof(FULL, 'has page.txt full') : proof(WHY, `has ${file} tried`)] }) }, plan);
			await b.run();
			assert.deepStrictEqual([told(b), b.store.events.some(e => e.e === 'action' && e.on === 'T1/S1' && e.state === 'ok')], [0, true], `${file}: ${b.story().join('\n')}`);
		}
	});

	test('the Judge reads that the rest is done by others; when no other task is open, or it is there to change something, nothing is added', async () => {
		const words = 'This task only asks for an answer: nothing has to be changed or committed for it. The rest is done by others, ask for none of it here:\n- T2 Repair the page (page.txt)';
		const judge = () => ({ causes: ['executor: it does not say why'], progress: 'none', decision: 'retry', why: 'The reason is missing', evidence: ['C1'], next: 'Say why', wrong_cases: [], expected: [], keep: true, question: '' });
		let n = 0;
		const b = bench([say('It is empty.'), say(CAUSE)], { check: user => saw(n++ ? 'pass' : 'fail')(user), judge });
		await b.run();
		assert.ok(b.readBy('judge').includes(words), b.readBy('judge'));

		let m = 0;
		const alone = disposables.add(new EngineBench({ 'page.txt': 'empty' }, {
			planner: () => planOf([{ title: 'Find out why the page is empty', done_when: [WHY], output: 'answer', changes: [] }]), check: user => saw(m++ ? 'pass' : 'fail')(user), judge, work: { T1: [say('It is empty.'), say(CAUSE)] }
		}, { options: { maxWorkers: 1, verifyAnswersByReading: true } }));
		await alone.run();
		assert.ok(alone.count('judge') > 0 && !alone.readBy('judge').includes('only asks for an answer'), alone.readBy('judge'));

		const repair = bench([say(CAUSE)], { judge, work: { T1: [say(CAUSE)], T2: [act(write('page.txt', 'half')), say('It is full.'), act(write('page.txt', 'full')), say('It is full.')] } });
		await repair.run();
		assert.ok(repair.count('judge') > 0 && !repair.readBy('judge').includes('only asks for an answer'), repair.readBy('judge'));
	});
});
