/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IJobHost } from '../../../browser/orchestration/jobHost.js';
import { canStartNow, startNow } from '../../../common/orchestration/jobGraph.js';
import { JobEvent } from '../../../common/orchestration/jobModel.js';
import { act, EngineBench, IScript, planOf, proof, read, say, WorkTurn, write } from './engineBench.js';

/** The reply of the Judge with everything that is usual filled in. */
const judged = (decision: string, more: Record<string, unknown> = {}) => ({ causes: ['executor: the file does not say it'], progress: 'none', decision, why: 'The test shows it', evidence: ['C1'], next: 'Write red into a.txt', wrong_cases: [], expected: [], keep: true, question: '', ...more });

suite('AI-07 the closed loop', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const bench = (files: Record<string, string>, script: IScript, over?: Partial<IJobHost>, earlier?: readonly JobEvent[]) => disposables.add(new EngineBench(files, script, over, earlier));

	test('one small task: the tests are fixed and tried before the first change, run after it, and decide', async () => {
		const b = bench({ 'a.txt': 'blue' }, { work: { T1: [act(read('a.txt')), act(write('a.txt', 'red')), say('It is red now.')] } });
		const r = await b.run();
		assert.deepStrictEqual(b.story(), [
			'task T1 by plan: Make it red', 'T1 ready', 'plan 1 of T1 by program', 'step T1/S1: a.txt says red', 'T1 running', 'T1/S1 running', 'attempt T1/S1#1 first',
			'read_file ok', 'case T1/S1/C1 new command by verifier', 'before T1/S1/C1 fail', 'kept for T1/S1#1', 'write_file ok', 'report text', 'T1/S1 checking',
			'got T1/S1/C1 pass', 'case T1/S1/C2 new auto by program', 'got T1/S1/C2 pass', 'rule: continue, progress', 'T1/S1 accepted', 'T1 completed', 'R1 met', 'end done'
		]);
		assert.deepStrictEqual([r.finalText, r.stopReason, r.open, r.steps, r.toolCalls, b.count('judge'), b.count('writer'), b.count('accept')], ['It is red now.', 'done', [], 3, 2, 0, 0, 0]);
	});

	test('a failed test: the Judge sends it back with what came out and what to do; the second attempt is tested again', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			judge: () => judged('retry'),
			work: { T1: [act(write('a.txt', 'green')), say('Done, all tests pass.'), act(write('a.txt', 'red')), say('It is red now.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual(b.story('attempt', 'got', 'judge', 'end'), [
			'attempt T1/S1#1 first', 'got T1/S1/C1 fail', 'got T1/S1/C2 not_run', 'judge: retry, none',
			'attempt T1/S1#2 retry', 'got T1/S1/C1 pass', 'got T1/S1/C2 pass', 'rule: continue, progress', 'end done'
		]);
		// the Judge reads the claim, the facts and what it may decide; the Executor the output of the failed test
		const asked = b.readBy('judge');
		for (const part of ['WHAT THE WORKER SAYS (a claim, no proof) ===\nDone, all tests pass.', '-blue\n+green', 'before the work: FAIL, now: FAIL', 'a.txt says: green', '- retry: ', '- replan: ']) {
			assert.ok(asked.includes(part), `${part}\n----- not in -----\n${asked}`);
		}
		assert.ok(!asked.includes('- abort: ') && !asked.includes('- continue: '), asked);
		const back = b.readBy('T1', 2);
		assert.ok(back.includes('NOT DONE YET. 0 of 2 tests passed.') && back.includes('a.txt says: green') && back.includes('What to do now: Write red into a.txt'), back);
		assert.strictEqual(r.finalText, 'It is red now.');
	});

	test('the Judge stays with RETRY where it is not open: one more try with what it found; the second time another way, made from its reasons', async () => {
		const run = async (third: string) => {
			const b = bench({ 'a.txt': 'blue' }, {
				judge: (_user, n) => judged('retry', { why: `Reason ${n}`, next: ['Write red into a.txt', 'Look into the file first', 'Take away the green word', 'Ask nobody', 'Use one more tool'][Math.min(n, 4)] }),
				work: { T1: [act(write('a.txt', 'green')), say('Done.'), act(write('a.txt', 'greener')), say('Done.'), act(write('a.txt', third)), say('Done now.'), act(write('a.txt', 'red')), say('It is red now.')] }
			});
			await b.run();
			return b;
		};
		const good = await run('red');
		assert.deepStrictEqual([good.story('attempt', 'judge', 'end'), good.count('judge')], [
			['attempt T1/S1#1 first', 'judge: retry, none', 'attempt T1/S1#2 retry', 'judge: retry, stagnation', 'attempt T1/S1#3 retry', 'rule: continue, progress', 'end done'], 4
		]);
		assert.ok(good.readBy('T1', 4).includes('What to do now: Ask nobody'), good.readBy('T1', 4));
		const bad = await run('the greenest');
		assert.deepStrictEqual(bad.story('judge').slice(0, 3), ['judge: retry, none', 'judge: retry, stagnation', 'judge: replan, stagnation']);
		// (whoever makes the new plan reads what the Judge found, not that its answer could not be used)
		assert.deepStrictEqual(bad.asked.filter(a => /Reason [4-9]/.test(a.text) && /Use one more tool/.test(a.text)).map(a => a.by).slice(0, 1), ['T1']);
		assert.ok(!bad.asked.some(a => a.text.includes('gave no usable answer')));
	});

	test('REVISE that names no test, three times: the task is not put aside, the step goes on with what the Judge said', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			judge: () => judged('revise', { why: 'The way is right', next: 'Write the word red into a.txt' }),
			work: { T1: [act(write('a.txt', 'green')), say('Done.'), act(write('a.txt', 'greener')), say('Done.'), act(write('a.txt', 'red')), say('It is red now.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.story('judge').map(j => j.split(',')[0]), b.count('judge')], ['done', ['judge: retry', 'judge: replan', 'rule: continue'], 6], b.story().join('\n'));
		assert.ok(b.asked.some(x => x.by === 'judge' && x.text.includes('your reply names none')));
	});

	test('RETRY with a wrong test beside the wrong work: the test is out at once, its new form is fixed before the next change', async () => {
		const long = [...Array.from({ length: 60 }, () => 'has a.txt red'), 'lacks a.txt end-of-the-test'].join(' && \n');
		const b = bench({ 'a.txt': 'blue' }, {
			planner: () => planOf([{ title: 'Make it red', done_when: ['a.txt says red', 'a.txt says big'], changes: ['a.txt'] }]),
			cases: (_u, n) => ({ cases: n ? [proof('a.txt says big', 'has a.txt big', { replaces: 'C2' })] : [proof('a.txt says red', long), proof('a.txt says big', 'has a.txt huge')] }),
			judge: () => judged('retry', { wrong_cases: [{ id: 'C2', why: 'It looks for huge', quote: 'the word is big' }] }),
			work: { T1: [act(write('a.txt', 'green big')), say('Done.'), act(write('a.txt', 'red big')), say('Now it is red.')] }
		}, { gather: async () => [{ kind: 'file', name: 'rules.md', text: 'In this file the word is big.' }, { kind: 'project', name: 'The project', text: 'It has a.txt.' }] });
		const r = await b.run();
		assert.deepStrictEqual(b.story('case', 'case_out', 'attempt', 'action', 'got', 'judge', 'end').filter(l => !l.includes('/C3')), [
			'attempt T1/S1#1 first', 'case T1/S1/C1 new command by verifier', 'case T1/S1/C2 new command by verifier', 'write_file ok', 'got T1/S1/C1 fail', 'got T1/S1/C2 fail', 'judge: retry, none',
			'out T1/S1/C2', 'attempt T1/S1#2 retry', 'case T1/S1/C4 new command by verifier late', 'write_file ok', 'got T1/S1/C1 pass', 'got T1/S1/C4 pass', 'rule: continue, progress', 'end done'
		]);
		// the Judge reads what the request rests on and the whole test; the worker nothing of a test that is out
		const asked = b.readBy('judge');
		assert.ok(asked.includes('PART OF THE REQUEST: rules.md') && asked.includes('the word is big') && asked.includes('\n    lacks a.txt end-of-the-test') && !asked.includes('It has a.txt.'), asked);
		const back = b.readBy('T1', 2);
		assert.ok(back.includes('0 of 2 tests passed') && back.includes('has a.txt red') && !back.includes('huge'), back);
		assert.strictEqual(r.finalText, 'Now it is red.');
	});

	test('many lines of Expected: several calls write their tests at the same time, each for its own lines, before the first change', async () => {
		const words = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
		const lines = words.map(w => `a.txt says ${w}`);
		const b = bench({ 'a.txt': 'blue', 'b.txt': 'old' }, {
			planner: () => planOf([{ title: 'Write a', done_when: lines, changes: ['a.txt'] }]),
			cases: user => {
				const own = lines.filter(l => user.slice(user.indexOf('Write the test cases now')).split('\n').includes(`- ${l}`));
				// (the third call never says anything that can be used, also when it is asked again: its lines are read)
				return { cases: !own.length || own.includes(lines[8]) ? [proof(lines[0], 'has a.txt one')] : [...own.map(l => proof(l, `has a.txt ${l.slice(11)}`)), proof(own[0], 'has b.txt old', { kind: 'still' }), proof(lines[8], 'has a.txt nine')] };
			},
			work: { T1: [act(write('a.txt', words.join(' '))), say('All of them.')] }
		});
		const r = await b.run();
		const cases = r.job.tasks[0].steps[0].cases.filter(c => c.how !== 'auto');
		assert.deepStrictEqual([r.stopReason, b.count('cases'), b.most.requests >= 3], ['done', 4, true]);
		assert.deepStrictEqual(cases.map(c => `${c.covers.slice(11)} ${c.how}`), [...words.slice(0, 3), 'one', ...words.slice(3, 6)].map(w => `${w} command`).concat(words.slice(6).map(w => `${w} look`)));
		const story = b.story('case', 'action', 'judge');
		assert.ok(story.findIndex(l => l.startsWith('write_file')) > story.findLastIndex(l => l.includes('by verifier')), story.join('\n'));
	});

	test('the tests of the project belong to every change of code: they are added when the Verifier forgot them, and what failed before is no proof', async () => {
		const run = async (command: string, cases: object[], files: string[]) => {
			const b = bench({ 'a.js': 'blue', 'n.md': 'blue', 't.js': 'ok 2>&1 | tail -3' }, {
				planner: () => planOf([{ title: 'Write a', done_when: ['a.js says red'], changes: files }]), cases: () => ({ cases: [proof('a.js says red', 'has a.js red'), ...cases] }),
				work: { T1: [act(write('a.js', 'red')), say('a.js is red.')] }
			}, { testsOf: async () => ({ files: [], commands: [command] }) });
			const r = await b.run();
			return [r.stopReason, ...r.job.tasks[0].steps[0].cases.filter(c => c.how === 'command').slice(1).map(c => `${c.by} ${c.command} ${c.kind} ${c.out?.why ?? 'counts'}`), b.count('cases')];
		};
		assert.deepStrictEqual(await run('has t.js ok', [], ['a.js']), ['done', 'program has t.js ok still counts', 1]);
		assert.deepStrictEqual(await run('has t.js ok', [proof('a.js says red', 'has t.js ok 2>&1 | tail -3', { kind: 'still' })], ['a.js']), ['done', 'verifier has t.js ok 2>&1 | tail -3 still counts', 1]);
		assert.deepStrictEqual(await run('has t.js ok', [], ['n.md']), ['done', 1]);
		assert.deepStrictEqual(await run('has t.js bad', [], ['a.js']), ['done', 'program has t.js bad still It failed before the work began, so it says nothing about the work', 1]);
	});

	test('a second look at the tests while the work is done: what it corrects costs no decision, and nobody waits for it when all passes', async () => {
		const wrong = { cases: [{ id: 'C1', goes: 'a.txt has red', right: false, why: 'The request does not say capitals', what: 'a.txt says red', command: 'has a.txt red' }] };
		const script = (again: () => object, more: Partial<IScript> = {}): IScript => ({ cases: () => ({ cases: [proof('a.txt says red', 'has a.txt RED')] }), again, work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] }, ...more });
		// it is there before the work is tested
		const before = bench({ 'a.txt': 'blue' }, script(() => wrong));
		assert.strictEqual((await before.run()).stopReason, 'done');
		assert.deepStrictEqual(before.story('case', 'case_out', 'got', 'judge'), [
			'case T1/S1/C1 new command by verifier', 'out T1/S1/C1', 'case T1/S1/C2 new command by verifier late', 'got T1/S1/C2 pass', 'case T1/S1/C3 new auto by program', 'got T1/S1/C3 pass', 'rule: continue, progress'
		]);
		assert.ok(before.readBy('again').includes('Command: has a.txt RED') && !before.readBy('again').includes('It is red now'), before.readBy('again'));

		// it is still going on when the test fails: then it is waited for
		let open: (() => void) | undefined;
		const slow: EngineBench = bench({ 'a.txt': 'blue' }, script(() => wrong), {
			transport: { request: async (o, t) => { if (String(o.data).includes('You look once more at the test cases')) { await new Promise<void>(done => open = done); } return slow.server.request(o, t); } },
			runCheck: async c => { const passed = c === 'has a.txt red' && slow.files.get('a.txt') === 'red'; if (slow.files.get('a.txt') === 'red') { open?.(); } return { exitCode: passed ? 0 : 1, output: 'x', changed: [], ms: 1 }; }
		});
		assert.deepStrictEqual([(await slow.run()).stopReason, slow.count('judge'), slow.story('case_out'), slow.story('got')], ['done', 0, ['out T1/S1/C1'], ['got T1/S1/C2 pass', 'got T1/S1/C3 pass']]);

		// the look at all of them takes long: what failed is looked at alone, and the first that is there counts
		const looks: string[] = [];
		const alone: EngineBench = bench({ 'a.txt': 'blue', 'b.txt': 'new' }, script(() => wrong, { cases: () => ({ cases: [proof('a.txt says red', 'has a.txt RED'), proof('a.txt says red', 'has b.txt new', { kind: 'still' })] }) }), {
			transport: {
				request: async (o, t) => {
					const text = String(o.data);
					if (text.includes('You look once more at the test cases') && looks.push(`${text.includes('has a.txt RED')} ${text.includes('has b.txt new')}`) === 1) {
						await new Promise<void>(done => disposables.add(t.onCancellationRequested(() => done())));
						throw new Error('Canceled');
					}
					return alone.server.request(o, t);
				}
			}
		});
		assert.deepStrictEqual([(await alone.run()).stopReason, looks, alone.count('judge'), alone.story('case_out')], ['done', ['true true', 'true false'], 0, ['out T1/S1/C1']]);

		// all passes: the look is ended, and nothing is told as a failure
		const good: EngineBench = bench({ 'a.txt': 'blue' }, script(() => wrong, { cases: undefined }), {
			transport: { request: async (o, t) => { if (String(o.data).includes('You look once more at the test cases')) { await new Promise<void>(done => disposables.add(t.onCancellationRequested(() => done()))); throw new Error('Canceled'); } return good.server.request(o, t); } }
		});
		assert.deepStrictEqual([(await good.run()).stopReason, good.story('case_out'), good.store.events.filter(e => e.e === 'use' && e.error).map(e => e.e === 'use' && e.error)], ['done', [], ['stopped']]);

		// it finds nothing: the Judge decides as before
		const none = bench({ 'a.txt': 'blue' }, script(() => ({ cases: [] }), { judge: () => ({ causes: ['verifier: capitals'], progress: 'none', decision: 'revise', why: 'Capitals', evidence: ['C1'], next: '', wrong_cases: [{ id: 'C1', why: 'Capitals', quote: 'Make it red' }], expected: [], keep: true, question: '' }), cases: (_u, n) => ({ cases: [n ? proof('a.txt says red', 'has a.txt red', { replaces: 'C1' }) : proof('a.txt says red', 'has a.txt RED')] }) }));
		assert.deepStrictEqual([(await none.run()).stopReason, none.count('judge'), none.count('again')], ['done', 1, 1]);
	});

	test('the work and the text are read at the same time, and the results stand in their usual order', async () => {
		let open = 0;
		let most = 0;
		const b: EngineBench = bench({ 'a.txt': 'blue' }, {
			planner: () => planOf([{ title: 'Make it red', done_when: ['a.txt reads well'], changes: ['a.txt'] }]),
			cases: () => ({ cases: [{ covers: 'a.txt reads well', what: 'It reads well', how: 'look', kind: 'new', look: 'a.txt' }] }),
			check: user => ({ results: user.includes('C1') ? [{ id: 'C1', got: 'pass', why: 'It does', evidence: 'red' }] : [], false_claim: '', wrong_language: false }),
			work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] }
		}, {
			transport: {
				request: async (o, t) => {
					const checks = String(o.data).includes('You check finished work against points');
					most = Math.max(most, open += checks ? 1 : 0);
					await new Promise(done => setTimeout(done, checks ? 5 : 0));
					open -= checks ? 1 : 0;
					return b.server.request(o, t);
				}
			}
		});
		assert.deepStrictEqual([(await b.run()).stopReason, most, b.story('got')], ['done', 2, ['got T1/S1/C1 pass', 'got T1/S1/C2 pass']]);
	});

	test('before the work: a file the step will make is no fault of the test, and what "holds already" but does not shows what the step brings', async () => {
		const b: EngineBench = bench({ 'b.txt': 'old' }, {
			planner: () => planOf([{ title: 'Make a red', done_when: ['a.txt says red', 'b.txt says new'], changes: ['a.txt', 'b.txt'] }]),
			cases: () => ({ cases: [proof('a.txt says red', 'has a.txt red'), proof('b.txt says new', 'has b.txt new', { kind: 'still' }), proof('b.txt says new', 'npm test && has b.txt new', { kind: 'still' })] }),
			work: { T1: [act(write('a.txt', 'red'), write('b.txt', 'new')), say('Both are written.')] }
		}, {
			testsOf: async () => ({ files: [], commands: ['npm test'] }),
			runCheck: async c => { const r = [['a.txt', 'red'], ['b.txt', 'new']].filter(([f]) => c.includes(f)).every(([f, w]) => b.files.get(f) === w); return { exitCode: r ? 0 : 1, output: b.files.has('a.txt') ? 'no' : 'cat: a.txt: No such file or directory', changed: [], ms: 1 }; }
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.count('cases'), b.story('case_out'), b.story('got').slice(0, 2)], ['done', 1, ['out T1/S1/C3'], ['got T1/S1/C1 pass', 'got T1/S1/C2 pass']]);
	});

	test('REVISE of a test: it is taken out with the reason, written anew and run on the same work', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			cases: (_user, n) => ({ cases: [n ? proof('a.txt says red', 'has a.txt red', { replaces: 'C1' }) : proof('a.txt says red', 'has a.txt RED')] }),
			judge: () => judged('revise', { causes: ['verifier: it wants capitals'], wrong_cases: [{ id: 'C1', why: 'It wants capitals', quote: 'Make it red' }] }),
			work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] }
		});
		await b.run();
		assert.deepStrictEqual(b.story('attempt', 'case', 'case_out', 'got', 'judge', 'end'), [
			'attempt T1/S1#1 first', 'case T1/S1/C1 new command by verifier', 'got T1/S1/C1 fail', 'case T1/S1/C2 new auto by program', 'got T1/S1/C2 not_run', 'judge: revise, none',
			'out T1/S1/C1', 'case T1/S1/C3 new command by verifier late', 'attempt T1/S1#2 recheck', 'got T1/S1/C3 pass', 'got T1/S1/C2 pass', 'rule: continue, progress', 'end done'
		]);
		assert.ok(b.readBy('cases', 1).includes('Why it is wrong: It wants capitals'), b.readBy('cases', 1));
	});

	test('REVISE: a corrected test the shell cannot read, or one that is wrong again, is no reason to go round: its line is read', async () => {
		for (const [second, more] of [['garbled a.txt', []], ['has a.txt RED!', ['got T1/S1/C3 fail', 'got T1/S1/C2 not_run', 'judge: revise, none']]] as const) {
			const b = bench({ 'a.txt': 'blue' }, {
				cases: (_user, n) => ({ cases: [n ? proof('a.txt says red', second, { replaces: 'C1' }) : proof('a.txt says red', 'has a.txt RED')] }),
				judge: (_user, n) => judged('revise', { causes: ['verifier: it wants capitals'], wrong_cases: [{ id: n ? 'C3' : 'C1', why: 'It wants capitals', quote: 'Make it red' }] }),
				check: () => ({ results: [{ id: 'C4', got: 'pass', why: '', evidence: 'red' }], false_claim: '', wrong_language: false }),
				work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] }
			});
			const r = await b.run();
			const story = b.story('attempt', 'case', 'case_out', 'got', 'judge', 'end');
			assert.deepStrictEqual(story.slice(story.indexOf('attempt T1/S1#2 recheck')), [
				'attempt T1/S1#2 recheck', ...more, 'out T1/S1/C3', 'case T1/S1/C4 new look by program late', ...(more.length ? ['attempt T1/S1#3 recheck'] : []),
				'got T1/S1/C4 pass', 'got T1/S1/C2 pass', 'rule: continue, progress', 'end done'
			]);
			assert.deepStrictEqual([b.count('cases'), r.stopReason], [2, 'done']);
		}
	});

	test('two tests that contradict each other: the Judge reads that no attempt passed both, and takes the wrong one out', async () => {
		let asked = 0;
		const b = bench({ 'a.txt': 'blue' }, {
			planner: () => planOf([{ title: 'Make it red', done_when: ['a.txt says red', 'a.txt has one word'], changes: ['a.txt'] }]),
			cases: () => ({ cases: [proof('a.txt says red', 'has a.txt red'), proof('a.txt has one word', 'lacks a.txt red')] }),
			judge: () => ({ causes: ['verifier: C2'], progress: 'none', evidence: ['C2'], expected: [], keep: true, question: '', why: 'It fails', next: 'Correct it', ...(++asked < 2 ? { decision: 'retry', wrong_cases: [] } : { decision: 'revise', wrong_cases: [{ id: 'C2', why: 'It wants another word', quote: 'Make it red' }] }) }),
			work: { T1: [act(write('a.txt', 'red')), say('It is red.'), act(write('a.txt', 'green')), say('It has no red now.'), act(write('a.txt', 'red')), say('It is red again.')] }
		});
		await b.run();
		assert.ok(!b.readBy('judge', 0).includes('never passed together') && b.readBy('judge', 1).includes('C1 and C2 were never passed together: attempt 1 passed C1 and failed C2, and when that was corrected C1 failed.'), b.readBy('judge', 1));
	});

	test('REVISE of Expected: the Judge writes its lines anew, they get new tests, the work stays', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			planner: () => planOf([{ title: 'Make it red', done_when: ['a.txt says green', 'a.txt is there'] }]),
			cases: user => ({ cases: user.includes('Expected:\n- a.txt says red') ? [proof('a.txt says red', 'has a.txt red')] : [proof('a.txt says green', 'has a.txt green'), proof('a.txt is there', 'lacks a.txt yellow', { kind: 'still' })] }),
			judge: () => judged('revise', { causes: ['planning: the user said red'], wrong_cases: [{ id: 'C1', why: 'green is wrong', quote: 'Make it red' }], expected: ['a.txt says red', 'a.txt is there'] }),
			work: { T1: [act(write('a.txt', 'red')), say('It is red.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual(b.story('step', 'case_out', 'case', 'judge', 'end').slice(-6), [
			'judge: revise, none', 'step T1/S1 corrected: a.txt says red / a.txt is there', 'out T1/S1/C1', 'case T1/S1/C4 new command by verifier late', 'rule: continue, progress', 'end done'
		]);
		assert.deepStrictEqual([r.stopReason, b.files.get('a.txt')], ['done', 'red']);
	});

	test('REPLAN after two attempts that brought nothing: the files go back, a new conversation knows the way that failed', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			judge: (user, n) => n ? judged('replan', { causes: ['planning: green never becomes red'], next: 'Write the word itself', keep: false }) : judged('retry'),
			work: { T1: [act(write('a.txt', 'green')), say('Done.'), act(write('a.txt', 'dark green')), say('Done.'), act(write('a.txt', 'red')), say('It is red now.')] }
		});
		await b.run();
		assert.ok(!b.readBy('judge', 1).includes('- retry: '), 'the same way is not open a third time');
		assert.deepStrictEqual(b.story('plan', 'step', 'judge', 'end'), [
			'plan 1 of T1 by program', 'step T1/S1: a.txt says red', 'judge: retry, none', 'judge: replan, stagnation', 'plan 2 of T1 by program', 'step T1/S2: a.txt says red', 'rule: continue, progress', 'end done'
		]);
		const again = b.asked.filter(a => a.by === 'T1')[4].text;
		assert.ok(again.includes('One way was tried and given up') && again.includes('The new way: Write the word itself'), again);
		assert.deepStrictEqual(b.store.job.tasks[0].plans.map(p => [p.v, !!p.replaced, p.why, p.differs]), [[1, true, undefined, undefined], [2, false, 'The test shows it', 'Write the word itself']]);
	});

	test('BLOCK with a question: the task waits, the others go on, the user reads the question', async () => {
		const script: IScript = {
			planner: () => planOf([{ title: 'Choose the red', done_when: ['a.txt says red'] }, { title: 'Make b red', done_when: ['b.txt says red'] }]),
			cases: user => ({ cases: [user.includes('- b.txt says red') ? proof('b.txt says red', 'has b.txt red') : proof('a.txt says red', 'has a.txt red')] }),
			judge: () => judged('block', { causes: ['dependency: there are two reds'], question: 'Light red or dark red?' }),
			work: { T1: [act({ name: 'report_blocked', args: { kind: 'user', why: 'There are two reds.', needs: 'Which red?' } }), act(write('a.txt', 'dark red')), say('a.txt is dark red.')], T2: [act(write('b.txt', 'red')), say('b.txt is red.')] }
		};
		const b = bench({ 'a.txt': 'blue' }, script);
		const r = await b.run();
		assert.deepStrictEqual(b.story('task_state', 'question', 'end').filter(l => !/ready|running|queued/.test(l)), ['question Q1: Light red or dark red?', 'T1 blocked: Light red or dark red?', 'T2 completed', 'end not_done']);
		assert.deepStrictEqual([r.stopReason, r.open], ['no_progress', ['"Choose the red" waits for your answer: Light red or dark red?']]);
		// the answer, then Continue: only this task goes on
		b.store.add({ e: 'reply', id: 'Q1', reply: 'Dark red' });
		const c = bench(Object.fromEntries(b.files), { ...script, work: { T1: script.work.T1.slice(1) } }, {}, b.store.events);
		const next = await c.run();
		assert.deepStrictEqual([next.stopReason, c.files.get('a.txt'), c.count('T2'), c.count('planner')], ['done', 'dark red', 0, 0]);
		assert.ok(c.asked.find(a => a.by === 'T1')!.text.includes('Light red or dark red? Answer: Dark red'));
	});

	test('BLOCK because of a finished task: its result is corrected first, then the work goes on', async () => {
		const b = bench({}, {
			planner: () => planOf([{ title: 'Write the names', done_when: ['names.txt says Ann'], gives: ['the names'] }, { title: 'Write the tickets', done_when: ['tickets.txt says seat 4'], needs: [{ task: 'T1', what: 'the names' }] }]),
			cases: user => ({ cases: [user.includes('- T1 must write the seats') ? proof('T1 must write the seats', 'has names.txt seat') : user.includes('- tickets.txt says seat 4') ? proof('tickets.txt says seat 4', 'has tickets.txt seat 4') : proof('names.txt says Ann', 'has names.txt Ann')] }),
			judge: () => judged('block', { causes: ['dependency: names.txt has no seats'], next: 'T1 must write the seats' }),
			work: {
				T1: [act(write('names.txt', 'Ann')), say('names.txt has the names.')],
				T2: [act({ name: 'report_blocked', args: { kind: 'dependency', why: 'names.txt has no seats', needs: 'the seats' } }), act(write('tickets.txt', 'Ann seat 4')), say('The tickets are there.')],
				T3: [act(write('names.txt', 'Ann seat 4')), say('names.txt has the seats now.')]
			}
		});
		const r = await b.run();
		assert.deepStrictEqual(b.story('task', 'task_state', 'end').filter(l => !/ready|running|queued/.test(l)), [
			'task T1 by plan: Write the names', 'task T2 by plan: Write the tickets', 'T2 blocked: Waits for "the names" from T1', 'T1 completed',
			'task T3 by repair: Correct the result of T1: Write the names', 'T2 blocked: Waits for T3', 'T3 completed', 'T2 completed', 'end done'
		]);
		assert.strictEqual(r.stopReason, 'done');
	});

	test('ABORT: the task has failed, and the answer says so whatever the Writer writes', async () => {
		const b = bench({}, {
			planner: () => planOf([{ title: 'Bring back the photos', done_when: ['photos.txt is there'] }, { title: 'Make a red', done_when: ['a.txt says red'] }]),
			cases: user => ({ cases: [user.includes('- a.txt says red') ? proof('a.txt says red', 'has a.txt red') : proof('photos.txt is there', 'has photos.txt photo')] }),
			judge: () => judged('abort', { causes: ['planning: the disk is gone'], why: 'The disk was destroyed', evidence: ['invoice 311'], progress: 'blocked' }),
			work: { T1: [act({ name: 'report_blocked', args: { kind: 'impossible', why: 'The disk is gone.', needs: 'nothing' } })], T2: [act(write('a.txt', 'red')), say('a.txt is red.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.store.job.end?.state, r.open], ['no_progress', 'not_done', ['"Bring back the photos" is not finished: The disk was destroyed.']]);
		assert.ok(r.finalText.startsWith('Everything is done.\n\nNot finished:\n- "Bring back the photos" is not finished: The disk was destroyed.'), r.finalText);
		assert.ok(b.readBy('writer').includes('--- Bring back the photos (not done)\nwhy: The disk was destroyed'), b.readBy('writer'));
	});

	test('independent tasks at the same time, a dependent one as soon as the result it needs is accepted; the Writer sums up', async () => {
		const b = bench({}, {
			planner: () => planOf([
				{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'], gives: ['the red'] }, { title: 'Write b', done_when: ['b.txt says red'], changes: ['b.txt'] },
				{ title: 'Write c', done_when: ['c.txt says red'], changes: ['c.txt'], needs: [{ task: 'T1', what: 'the red' }] }
			]),
			cases: user => { const f = /Expected:\n- (\w)\.txt/.exec(user)![1]; return { cases: [proof(`${f}.txt says red`, `has ${f}.txt red`)] }; },
			work: {
				T1: [act(write('a.txt', 'red')), say('a.txt is red.')],
				T2: [act(read('x')), act(read('x')), act(read('x')), act(read('x')), act(read('x')), act(read('x')), act(read('x')), act(read('x')), act(read('x')), act(write('b.txt', 'red')), say('b.txt is red.')],
				T3: [act(write('c.txt', 'red')), say('c.txt is red.')]
			}
		}, { options: { maxWorkers: 2, verifyAnswersByReading: false } });
		const r = await b.run();
		const order = b.story('task_state').filter(l => /running|completed/.test(l));
		assert.deepStrictEqual(order, ['T1 running', 'T2 running', 'T1 completed', 'T3 running', 'T3 completed', 'T2 completed']);
		// each knows what the others do, or it does their work too
		assert.ok(b.readBy('T1', 0).includes('leave their work to them) ===\n- T2 Write b (b.txt)\n- T3 Write c (c.txt)'), b.readBy('T1', 0));
		assert.ok(b.asked.find(a => a.by === 'T3')!.text.includes('WHAT YOU GET FROM OTHER TASKS ===\nT1 Write a\na.txt is red.'));
		assert.deepStrictEqual([r.finalText, r.stopReason, b.count('writer'), b.count('accept')], ['Everything is done.', 'done', 1, 1]);
	});

	const threeFiles = () => planOf(['a', 'b', 'c'].map(f => ({ title: `Write ${f}`, done_when: [`${f}.txt says red`], changes: [`${f}.txt`] })));
	const oneProof = (user: string) => { const f = /Expected:\n- (\w)\.txt/.exec(user)![1]; return { cases: [proof(`${f}.txt says red`, `has ${f}.txt red`)] }; };
	const reads = (n: number): WorkTurn[] => Array.from({ length: n }, () => act(read('x')));

	test('AI-25: the user starts a task while every place is taken: it runs beside the others, once, and the next one waits as before', async () => {
		const clicks: unknown[] = [];
		const b: EngineBench = bench({}, {
			planner: threeFiles, cases: oneProof,
			work: {
				T1: [act(read('x')), () => { clicks.push(startNow(b.store, 'T3'), startNow(b.store, 'T3')); return act(read('x')); }, ...reads(9), act(write('a.txt', 'red')), say('a.txt is red.')],
				T2: [act(write('b.txt', 'red')), say('b.txt is red.')],
				T3: [act(write('c.txt', 'red')), say('c.txt is red.')]
			}
		});
		const r = await b.run();
		assert.deepStrictEqual({ clicks, order: b.story('task_state').filter(l => / running| completed/.test(l)), said: b.store.events.filter(e => e.e === 'start_now').length, end: r.stopReason }, {
			clicks: [{}, { why: 'It is starting now.' }],
			order: ['T1 running', 'T3 running: You started it beside the others: until it ends, up to 2 tasks are worked on at the same time, then 1 again', 'T3 completed', 'T1 completed', 'T2 running', 'T2 completed'],
			said: 1, end: 'done'
		});
	});

	test('AI-25: a task that was set aside is tried again when the user starts it, and still has its own last try', async () => {
		const clicks: unknown[] = [];
		const cannot = act({ name: 'report_blocked', args: { kind: 'environment', why: 'The disk is full.', needs: 'room' } });
		const b: EngineBench = bench({}, {
			planner: () => planOf(['a', 'b'].map(f => ({ title: `Write ${f}`, done_when: [`${f}.txt says red`], changes: [`${f}.txt`] }))), cases: oneProof,
			judge: () => judged('block', { causes: ['environment: no room'], why: 'There is no room', progress: 'blocked' }),
			work: {
				T1: [cannot, cannot, act(write('a.txt', 'red')), say('a.txt is red.')],
				T2: [act(read('x')), () => { clicks.push(startNow(b.store, 'T1'), canStartNow(b.store.job, 'T1')); return act(read('x')); }, ...reads(14), act(write('b.txt', 'red')), say('b.txt is red.')]
			}
		});
		const r = await b.run();
		assert.deepStrictEqual({ clicks, goesOn: b.store.events.flatMap(e => e.e === 'unblocked' ? [`${e.task}: ${e.why}`] : []), end: r.stopReason }, {
			clicks: [{ again: true }, { why: 'It is starting now.', again: true }],
			goesOn: ['T1: You started it: it is tried again in another way', 'T1: The other tasks are finished: it is tried once more'], end: 'done'
		});
	});

	test('AI-25: a limit of the user holds for a task the user starts too', async () => {
		const b: EngineBench = bench({}, {
			planner: threeFiles, cases: oneProof,
			work: { T1: [act(read('x')), () => { startNow(b.store, 'T3'); return act(write('a.txt', 'red')); }, say('a.txt is red.')], T3: [] }
		}, { limits: { maxSteps: 2 } });
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.count('T3')], ['max_steps', 0]);
	});

	test('a condition that does not hold: the task is not needed, and nobody calls it open', async () => {
		const b = bench({}, {
			planner: () => planOf([{ title: 'Look whether a is there', output: 'answer', done_when: ['It says whether a.txt is there'], gives: ['whether it is there'] }, { title: 'Delete a', done_when: ['a.txt is gone'], needs: [{ task: 'T1', what: 'whether it is there', if: 'a.txt is there' }] }]),
			condition: () => ({ holds: false, why: 'There is no a.txt' }),
			work: { T1: [act(read('a.txt')), say('a.txt is not there.')], T2: [] }
		});
		const r = await b.run();
		assert.deepStrictEqual([b.store.job.tasks.map(t => t.state), r.stopReason, r.open, b.count('T2')], [['completed', 'cancelled'], 'done', [], 0]);
	});

	test('the acceptance: what is missing becomes a task; what a later task broke is repaired; a round that finishes nothing is the last', async () => {
		const b = bench({}, {
			planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Write b', done_when: ['b.txt says red'], changes: ['b.txt'] }]),
			cases: user => {
				const line = /Expected:\n- (.*)/.exec(user)![1];
				const f = /(\w)\.txt/.exec(line)?.[1] ?? 'c';
				return { cases: [proof(line, `has ${f}.txt red`)] };
			},
			accept: (_user, n) => ({ requirements: [{ id: 'R1', state: n ? 'met' : 'partly', why: '', missing: n ? '' : 'c.txt says red', quote: n ? '' : 'Make it red', untested: n ? 'how it looks printed' : '' }], left_out: [{ what: 'A blue bird', quote: 'nobody said this' }] }),
			work: {
				T1: [act(write('a.txt', 'red')), say('a.txt is red.')], T2: [act(write('b.txt', 'red'), write('a.txt', 'white')), say('b.txt is red.')],
				T3: [act(write('a.txt', 'red')), say('a.txt is red again.')], T4: [act(write('c.txt', 'red')), say('c.txt is red.')]
			}
		});
		const r = await b.run();
		assert.deepStrictEqual(b.story('task', 'req_state', 'end'), [
			'task T1 by plan: Write a', 'task T2 by plan: Write b', 'task T3 by acceptance: Repair: a.txt says red (has a.txt red)', 'task T4 by acceptance: Put right: Make it red', 'R1 met', 'end done'
		]);
		assert.deepStrictEqual([r.stopReason, b.files.get('a.txt'), b.files.get('c.txt'), b.count('accept'), r.job.requirements[0].why], ['done', 'red', 'red', 2, undefined]);
		// (it is said how many tests run again, and what came out: in a long job that takes a while)
		assert.deepStrictEqual(b.story('note').filter(n => /tests/.test(n)), ['note: The tests of all finished tasks run once more: 2.', 'note: Of these 2 tests, 1 failed.', 'note: The tests of all finished tasks run once more: 3.', 'note: None of these 3 tests failed.']);
	});

	test('AI-36: the acceptance says how many of the tests gave no result', async () => {
		const b: EngineBench = bench({}, {
			planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Write b', done_when: ['b.txt says red'], changes: ['b.txt'] }]),
			cases: user => ({ cases: [user.includes('- a.txt says red') ? proof('a.txt says red', 'has a.txt red') : proof('b.txt says red', 'has b.txt red')] }),
			accept: () => ({ requirements: [{ id: 'R1', state: 'met', why: '', missing: '', untested: '' }], left_out: [] }),
			work: { T1: [act(write('a.txt', 'red')), say('a.txt is red.')], T2: [act(write('b.txt', 'red')), say('b.txt is red.')] }
		}, {
			// (the test of the first task hangs once the second one has done its work)
			runCheck: async command => {
				const hangs = command === 'has a.txt red' && b.files.has('b.txt');
				return { exitCode: hangs ? 124 : b.files.get(command.split(' ')[1]) === 'red' ? 0 : 1, output: command, timedOut: hangs, changed: [], ms: 1 };
			}
		});
		await b.run();
		assert.deepStrictEqual(b.story('note').filter(n => /tests?\b/.test(n)), ['note: The tests of all finished tasks run once more: 2.', 'note: One test was stopped because it took too long, but ended by itself before: it runs once more with more time, up to 300 seconds.', 'note: None of these 2 tests failed. 1 gave no result.']);
	});

	test('the acceptance: what nobody asked to change is put back, once; what stood nowhere is no such change', async () => {
		const b = bench({ 'a.txt': 'blue', 'b.txt': 'one\nten a page\ntwo' }, {
			planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Write c', done_when: ['c.txt says red'], changes: ['c.txt'] }]),
			cases: user => ({ cases: user.includes('Put back') ? [proof('This is again as it was before the work', 'has b.txt ten a page')] : [proof('It says red', user.includes('- a.txt says red') ? 'has a.txt red' : 'has c.txt red')] }),
			accept: () => ({ requirements: [{ id: 'R1', state: 'met', why: '', missing: '', untested: '' }], left_out: [], changed: [{ what: 'A page has fifty lines, before it had ten', was: '-ten a page' }, { what: 'The title is gone', was: 'the old title' }] }),
			work: {
				T1: [act(write('a.txt', 'red'), write('b.txt', 'one\nfifty a page\ntwo')), say('a.txt is red.')], T2: [act(write('c.txt', 'red')), say('c.txt is red.')],
				T3: [act(write('b.txt', 'one\nten a page\ntwo')), say('Ten again.')]
			}
		});
		const r = await b.run();
		assert.deepStrictEqual(b.story('task', 'req_state', 'end'), ['task T1 by plan: Write a', 'task T2 by plan: Write c', 'task T3 by acceptance: Put back: A page has fifty lines, before it had ten', 'R1 met', 'end done']);
		assert.deepStrictEqual([r.stopReason, b.files.get('b.txt'), r.job.tasks[2].changes, b.count('accept')], ['done', 'one\nten a page\ntwo', ['b.txt'], 2]);
	});

	test('the acceptance: a change that was put back but was needed comes in again, and is not looked at twice', async () => {
		const b = bench({ 'a.txt': 'blue\nold line' }, {
			planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Write c', done_when: ['c.txt says red'], changes: ['c.txt'] }]),
			cases: user => ({ cases: user.includes('Put back') ? [proof('The old line is there again', 'has a.txt old')] : [proof('It says red', user.includes('- a.txt says red') ? 'has a.txt red' : 'has c.txt red')] }),
			accept: () => ({ requirements: [{ id: 'R1', state: 'met', why: '', missing: '', untested: '' }], left_out: [], changed: [{ what: 'The old line is gone', was: '-old line' }] }),
			work: {
				T1: [act(write('a.txt', 'red')), say('a.txt is red.')], T2: [act(write('c.txt', 'red')), say('c.txt is red.')], T3: [act(write('a.txt', 'blue\nold line')), say('As before.')]
			}
		});
		const r = await b.run();
		assert.deepStrictEqual(b.story('task', 'end').slice(2), ['task T3 by acceptance: Put back: The old line is gone', 'end done'], b.story().slice(-14).join('\n'));
		assert.deepStrictEqual([r.stopReason, b.files.get('a.txt'), r.job.tasks[2].result, r.job.requirements[0].state], ['done', 'red', 'Taken back: what was asked for needs this change. Without it, this failed: It says red (has a.txt red)', 'met']);
	});

	test('the acceptance: a change that was taken away for a try and cannot be brought back is said', async () => {
		const kept = new Map<string, ReadonlyMap<string, string>>();
		const b: EngineBench = bench({ 'a.txt': 'blue', 'b.txt': 'ten a page' }, {
			planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Write c', done_when: ['c.txt says red'], changes: ['c.txt'] }]),
			cases: user => ({ cases: user.includes('Put back') ? [proof('Ten again', 'has b.txt ten')] : [proof('It says red', user.includes('- a.txt says red') || user.includes('Repair') ? 'has a.txt red' : 'has c.txt red')] }),
			accept: () => ({ requirements: [{ id: 'R1', state: 'met', why: '', missing: '', untested: '' }], left_out: [], changed: [{ what: 'A page has fifty lines', was: '-ten a page' }] }),
			work: {
				T1: [act(write('a.txt', 'red'), write('b.txt', 'fifty a page')), say('a.txt is red.')], T2: [act(write('c.txt', 'red')), say('c.txt is red.')],
				T3: [act(write('b.txt', 'ten a page')), say('Ten again.')], T4: [act(write('a.txt', 'red')), say('Red again.')]
			}
		}, {
			points: {
				keep: async title => { kept.set(title, new Map(b.files)); return title; },
				since: async (point, paths) => paths.map(path => ({ path, before: kept.get(point)?.get(path), after: b.files.get(path) })).filter(f => f.before !== f.after),
				// (the user saved the file while it was away)
				putBack: async point => point.startsWith('before the change of') ? 'Not put back: b.txt: somebody else changed it.' : undefined,
				release: async () => undefined, contentOf: async () => undefined,
				tryOut: async () => async () => { }
			}
		});
		// somebody else breaks a.txt: the test of T1 fails, and the try without T3 changes nothing about that
		b.meanwhile = command => {
			if (command === 'has b.txt ten' && !b.asked.some(a => a.by === 'T4')) {
				b.save('a.txt', 'green');
			}
		};
		await b.run();
		assert.ok(b.store.events.some(e => e.e === 'note' && e.text === 'The change of T3 was taken away for a try, and not all of it could be brought back: Not put back: b.txt: somebody else changed it.'), b.story().join('\n'));
	});

	for (const [needed, how] of [[true, 'it was needed'], [false, 'the test fails for another reason'], [undefined, 'AnyAgent itself fails in it']] as const) {
		test(`the acceptance: while a change is taken away for a try, the record knows it, so a restart brings it back (${how})`, async () => {
			const kept: ReadonlyMap<string, string>[] = [];
			const order: string[] = [];
			const b: EngineBench = bench({ 'a.txt': 'blue', 'b.txt': 'ten a page' }, {
				planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Write c', done_when: ['c.txt says red'], changes: ['c.txt'] }]),
				cases: user => ({ cases: user.includes('Put back') ? [proof('Ten again', 'has b.txt ten')] : [proof('It says red', user.includes('- a.txt says red') || user.includes('Repair') ? 'has a.txt red' : 'has c.txt red')] }),
				accept: () => ({ requirements: [{ id: 'R1', state: 'met', why: '', missing: '', untested: '' }], left_out: [], changed: [{ what: 'A page has fifty lines', was: '-ten a page' }] }),
				work: {
					T1: [act(write('a.txt', 'red'), write('b.txt', 'fifty a page')), say('a.txt is red.')], T2: [act(write('c.txt', 'red')), say('c.txt is red.')],
					// (a.txt breaks meanwhile)
					T3: [act(write('b.txt', 'ten a page')), () => { b.files.set('a.txt', 'green'); return say('Ten again.'); }], T4: [act(write('a.txt', 'red')), say('Red again.')]
				}
			}, {
				points: {
					keep: async title => { order.push(`keep ${title}`); return String(kept.push(new Map(b.files))); },
					contentOf: async () => undefined,
					since: async (point, paths) => paths.map(path => ({ path, before: kept[Number(point) - 1].get(path), after: b.files.get(path) })).filter(f => f.before !== f.after),
					putBack: async (point, paths) => {
						order.push(`put back ${paths.join()} ${kept[Number(point) - 1].get(paths[0])}`);
						paths.forEach(p => b.files.set(p, kept[Number(point) - 1].get(p)!));
						if (needed) {
							b.files.set('a.txt', 'red');
						} else if (needed === undefined) {
							throw new Error('disk full');
						}
						return undefined;
					},
					release: async () => undefined,
					tryOut: async (before, after, paths, work) => {
						const at = (point: string) => paths.map(p => kept[Number(point) - 1].get(p)).join();
						order.push(`try ${paths.join()} ${at(before)}, then ${at(after)}: ${work}`);
						return async () => { order.push('over'); };
					}
				}
			});
			await b.run().catch(() => undefined);
			const from = order.indexOf('keep before the change of T3 is taken back');
			assert.deepStrictEqual(order.slice(from + 1).filter(o => !o.startsWith('keep')), ['try b.txt fifty a page, then ten a page: the work of "Put back: A page has fifty lines"', 'put back b.txt fifty a page', ...needed ? [] : ['put back b.txt ten a page'], 'over'], order.join('\n'));
			assert.strictEqual(b.files.get('b.txt'), needed ? 'fifty a page' : 'ten a page');
		});
	}

	test('the acceptance: the test that failed was wrong itself: the Judge says so in the repair, and then it is no open point either', async () => {
		const b = bench({}, {
			planner: () => planOf([{ title: 'Write a', done_when: ['a.txt names a warm color'], changes: ['a.txt'] }, { title: 'Write b', done_when: ['b.txt says red'], changes: ['b.txt'] }]),
			// the first test guessed a word that nobody gave
			cases: user => ({ cases: [user.includes('b.txt says red') ? proof('b.txt says red', 'has b.txt red') : proof('a.txt names a warm color', user.includes('Why it is wrong') ? 'has a.txt orange' : 'has a.txt red')] }),
			judge: () => judged('revise', { causes: ['verifier: a word nobody gave'], wrong_cases: [{ id: 'C1', why: 'It wants one word', quote: 'Make it red' }] }),
			work: {
				T1: [act(write('a.txt', 'red')), say('a.txt is red.')], T2: [act(write('b.txt', 'red'), write('a.txt', 'orange')), say('b.txt is red.')],
				T3: [(_read, first) => { assert.ok(first.includes('The test: has a.txt red'), first); return act(write('a.txt', 'orange, a warm color')); }, say('Orange is warm.')]
			}
		});
		const r = await b.run();
		assert.deepStrictEqual(b.story('task', 'case_out', 'req_state', 'end'), [
			'task T1 by plan: Write a', 'task T2 by plan: Write b', 'task T3 by acceptance: Repair: a.txt names a warm color (has a.txt red)', 'out T3/S1/C1', 'out T1/S1/C1', 'R1 met', 'end done'
		]);
		assert.deepStrictEqual([r.stopReason, b.files.get('a.txt')], ['done', 'orange, a warm color']);
	});

	test('the acceptance: what puts something back is not put back in its turn', async () => {
		const changed = [[{ what: 'The page is one line now, before it had two', was: '-the second line' }], [{ what: 'The beginning has other words', was: '-the first line' }], []];
		let n = 0;
		const b = bench({ 'a.txt': 'blue', 'b.txt': 'the first line\nthe second line' }, {
			planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Write c', done_when: ['c.txt says red'], changes: ['c.txt'] }]),
			cases: user => ({ cases: [user.includes('Put back') ? proof('This is again as it was before the work', 'has b.txt the second line') : proof('It says red', user.includes('- a.txt says red') ? 'has a.txt red' : 'has c.txt red')] }),
			accept: () => ({ requirements: [{ id: 'R1', state: 'met', why: '', missing: '', untested: '' }], left_out: [], changed: changed[Math.min(n++, 2)] }),
			work: {
				T1: [act(write('a.txt', 'red'), write('b.txt', 'both lines in one')), say('a.txt is red.')], T2: [act(write('c.txt', 'red')), say('c.txt is red.')],
				T3: [act(write('b.txt', 'a new start\nthe second line')), say('Two lines again.')]
			}
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.story('task').length, b.count('accept')], ['done', 3, 2], b.story().join('\n'));
	});

	test('the acceptance comes to an end: two results that break each other, and points that never get fewer, stay open', async () => {
		const tasks = [{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Write b', done_when: ['a.txt says blue'], changes: ['a.txt'] }];
		const color = (user: string) => /says (red|blue)/.exec(user.slice(user.indexOf('Expected:')))![1];
		const against = bench({}, {
			planner: () => planOf(tasks), cases: user => ({ cases: [proof(`a.txt says ${color(user)}`, `has a.txt ${color(user)}`)] }),
			work: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`T${i + 1}`, [act(write('a.txt', i % 2 ? 'blue' : 'red')), say('Done.')]]))
		});
		const r = await against.run();
		assert.ok(r.job.tasks.length < 10, `${r.job.tasks.length} tasks`);
		assert.deepStrictEqual([r.stopReason, r.job.requirements[0].state, /says (red|blue)/.test(r.job.requirements[0].missing ?? '')], ['no_progress', 'partly', true]);

		let n = 0;
		const wishes = bench({}, {
			planner: () => planOf([tasks[0], { title: 'Write c', done_when: ['c.txt says red'], changes: ['c.txt'] }]), cases: user => ({ cases: [proof('It is there', user.includes('c.txt says red') && !user.includes('wish') ? 'has c.txt red' : 'has a.txt red')] }),
			accept: () => ({ requirements: [{ id: 'R1', state: 'partly', why: '', missing: `wish${++n} colour${n} place${n}`, quote: 'Make it red', untested: '' }], left_out: [] }),
			work: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`T${i + 1}`, [act(write(i === 1 ? 'c.txt' : 'a.txt', i > 1 ? `red ${i}` : 'red')), say('Done.')]]))
		});
		const w = await wishes.run();
		assert.deepStrictEqual([w.stopReason, w.job.tasks.length, w.job.requirements[0].state, wishes.count('accept')], ['no_progress', 4, 'partly', 3]);
	});

	test('an answer: its lines are checked by reading; what the run did not do may not be claimed; a doubt that stays is said', async () => {
		const answer = { planner: () => planOf([{ title: 'Say what a.txt says', output: 'answer', done_when: ['It says which word is in a.txt'] }]) };
		const claims = bench({ 'a.txt': 'blue' }, {
			...answer, check: (_u, n) => n ? { results: [{ id: 'C1', got: 'pass', why: '', evidence: 'blue' }], false_claim: '', wrong_language: false } : { results: [{ id: 'C1', got: 'pass', why: '', evidence: 'blue' }], false_claim: 'I also changed it to red.', wrong_language: false },
			judge: () => judged('retry', { next: 'Leave out the change' }), work: { T1: [act(read('a.txt')), say('It says blue. I also changed it to red.'), say('It says blue.')] }
		});
		const r = await claims.run();
		assert.deepStrictEqual([r.finalText, claims.story('judge')], ['It says blue.', ['judge: retry, partial', 'rule: continue, progress']]);
		assert.ok(claims.readBy('T1', 2).includes('It says that something was done which the run did not do: "I also changed it to red."'), claims.readBy('T1', 2));

		// the Judge finds the complaint wrong: it does not come back; a line that has to be read is read in the text again
		const refuted = bench({ 'a.txt': 'blue' }, {
			...answer, check: (user, n) => ({ results: [{ id: n ? 'C3' : 'C1', got: n ? 'pass' : 'fail', why: '', evidence: 'blue' }], false_claim: 'I also changed it to red.', wrong_language: true }),
			judge: () => judged('revise', { wrong_cases: [{ id: 'C1', why: 'The word is there', quote: 'Make it red' }, { id: 'C2', why: 'It says so because it was asked', quote: 'Make it red' }] }),
			cases: () => ({ cases: [{ covers: 1, what: 'It names the word', kind: 'new', how: 'look', replaces: 'C1' }] }),
			work: { T1: [act(read('a.txt')), say('It says blue. I also changed it to red.')] }
		}, { language: 'English' });
		const f = await refuted.run();
		assert.deepStrictEqual([f.stopReason, f.finalText, refuted.count('judge'), refuted.story('case', 'case_out')], ['done', 'It says blue. I also changed it to red.', 1, [
			'case T1/S1/C1 new answer by criteria', 'case T1/S1/C2 new auto by program', 'out T1/S1/C1', 'out T1/S1/C2', 'case T1/S1/C3 new answer by verifier late', 'case T1/S1/C4 new auto by program'
		]]);

		const doubt = bench({ 'a.txt': 'blue' }, {
			...answer, check: () => ({ results: [{ id: 'C1', got: 'fail', why: 'The word is blue', evidence: 'blue' }], false_claim: '', wrong_language: false }),
			judge: () => judged('retry'), work: { T1: [act(read('a.txt')), say('It says green.'), say('It says green, really.'), say('Green.')] }
		});
		const d = await doubt.run();
		assert.deepStrictEqual([d.stopReason, d.finalText], ['done', 'It says green, really.\n\nPlease look at this yourself, the check of the answer did not agree:\n- It says which word is in a.txt: The word is blue']);
	});
});
