/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IJobHost } from '../../../browser/orchestration/jobHost.js';
import { act, EngineBench, IScript, planOf, proof, say, write } from './engineBench.js';

/** AI-43: a test of finished work was stopped at the last check, because the computer was busy. It is known to end by itself, so it gets a second run with more time. */
suite('AI-43 tests that are stopped at the last check', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const FILES = ['a.txt', 'b.txt', 'c.txt', 'd.txt'];
	/** Every file is a task with one test. `at`: what a test gives when it runs at the last check, by its file and the seconds it may take. */
	async function run(files: readonly string[], at: (file: string, sec: number) => 'pass' | 'fail' | 'stopped') {
		const ran: string[] = [];
		const work = Object.fromEntries(files.map((f, i) => [`T${i + 1}`, [act(write(f, 'red')), say(`${f} is red.`)]]));
		const b: EngineBench = disposables.add(new EngineBench({}, {
			planner: () => planOf(files.map(f => ({ title: `Write ${f}`, done_when: [`${f} says red`], changes: [f] }))),
			cases: user => ({ cases: [proof('It says red', `has ${files.find(f => user.includes(`- ${f} says red`)) ?? 'a.txt'} red`)] }),
			work: { ...work, [`T${files.length + 1}`]: [act(write('a.txt', 'red again')), say('It is red.')] }
		}, {
			runCheck: async (command, sec) => {
				const [, file] = command.split(' ');
				const isLast = b.store.job.phase === 'accepting';
				const got = isLast ? at(file, sec) : b.files.get(file)?.includes('red') ? 'pass' : 'fail';
				if (isLast) {
					ran.push(`${file} ${sec} ${got}`);
				}
				return { exitCode: got === 'pass' ? 0 : got === 'fail' ? 1 : 124, output: got, changed: [], ms: 1, ...(got === 'stopped' ? { timedOut: true } : {}) };
			}
		}));
		const r = await b.run();
		return { b, r, ran };
	}

	test('it runs once more after all others, with more time, and what comes out then counts', async () => {
		const { r, ran, b } = await run(['a.txt', 'b.txt'], (f, sec) => f === 'a.txt' && sec === 120 ? 'stopped' : 'pass');
		assert.deepStrictEqual([r.stopReason, ran], ['done', ['a.txt 120 stopped', 'b.txt 120 pass', 'a.txt 300 pass']], b.story().join('\n'));
		assert.deepStrictEqual(b.story('note').filter(n => /tests?\b/.test(n)), [
			'note: The tests of all finished tasks run once more: 2.',
			'note: One test was stopped because it took too long, but ended by itself before: it runs once more with more time, up to 300 seconds.',
			'note: None of these 2 tests failed.'
		]);
	});

	test('it fails when it has the time: that is work to be put right, not "no result"', async () => {
		let failed = 0;
		const { b, r, ran } = await run(['a.txt', 'b.txt'], (f, sec) => f !== 'a.txt' || failed ? 'pass' : sec === 120 ? 'stopped' : (failed++, 'fail'));
		assert.deepStrictEqual([r.stopReason, ran.slice(0, 3)], ['done', ['a.txt 120 stopped', 'b.txt 120 pass', 'a.txt 300 fail']]);
		assert.ok(b.story('task').some(t => t.startsWith('task T3 by acceptance')), b.story().join('\n'));
	});

	test('still no result: it is said, and at most three tests get the time', async () => {
		const { ran, b } = await run(FILES, () => 'stopped');
		assert.deepStrictEqual(ran, [...FILES.map(f => `${f} 120 stopped`), ...FILES.slice(0, 3).map(f => `${f} 300 stopped`)], b.story().join('\n'));
		assert.deepStrictEqual(b.story('note').filter(n => /tests?\b/.test(n)).slice(1), [
			'note: 3 tests were stopped because they took too long, but ended by themselves before: they run once more with more time, up to 300 seconds each.', 'note: None of these 4 tests failed. 4 gave no result.'
		]);
	});

	type Got = 'pass' | 'fail' | 'stopped';
	/** A play of its own: `at` says what a command gives, else it is as the files are. `last`: the last check has begun. */
	async function play(files: Record<string, string>, script: (now: () => EngineBench) => IScript, at: (b: EngineBench, o: { readonly command: string; readonly sec: number; readonly last: boolean; readonly nth: number }) => Got | undefined, over: Partial<IJobHost> = {}) {
		const ran: string[] = [];
		const times = new Map<string, number>();
		const b: EngineBench = disposables.add(new EngineBench(files, script(() => b), {
			runCheck: async (command, sec) => {
				const [, file, word] = command.split(' ');
				const last = b.store.job.phase === 'accepting', nth = (times.get(command) ?? 0) + 1;
				times.set(command, nth);
				const got = at(b, { command, sec, last, nth }) ?? (b.files.get(file)?.includes(word) ? 'pass' : 'fail');
				if (last) {
					ran.push(`${command} ${sec} ${got}`);
				}
				return { exitCode: got === 'pass' ? 0 : got === 'fail' ? 1 : 124, output: got, changed: [], ms: 1, ...(got === 'stopped' ? { timedOut: true } : {}) };
			}, ...over
		}));
		const r = await b.run();
		return { b, r, ran, notes: b.story('note').map(n => n.slice('note: '.length)).filter(t => /gave no result|failed\.$/.test(t)) };
	}
	const redPlan = (...files: string[]) => planOf(files.map(f => ({ title: `Write ${f}`, done_when: [`${f} says red`], changes: [f] })));
	const redCases = (...files: string[]) => (user: string) => ({ cases: [proof('It says red', `has ${files.find(f => user.includes(`- ${f} says red`)) ?? files[0]} red`)] });

	test('one test of two tasks that is stopped: its second run counts for both, and it is counted once', async () => {
		const { ran, notes } = await play({}, () => ({ planner: () => redPlan('a.js', 'b.js'), cases: redCases('a.js', 'b.js'), work: { T1: [act(write('a.js', 'red')), say('It is red.')], T2: [act(write('b.js', 'red')), say('It is red.')] } }),
			(_b, { command, sec, last, nth }) => command !== 'npm test' ? undefined : last ? sec === 120 ? 'stopped' : 'pass' : nth === 2 ? 'stopped' : 'pass', { testsOf: async () => ({ files: [], commands: ['npm test'] }) });
		assert.deepStrictEqual([ran, notes], [['has a.js red 120 pass', 'npm test 120 stopped', 'has b.js red 120 pass', 'npm test 300 pass'], ['None of these 3 tests failed.']]);
	});

	test('a test that passed before the work is known to end; one that is stopped also with more time does not get it in the next round', async () => {
		const { ran } = await play({}, now => ({ planner: () => redPlan('a.js', 'b.md'), cases: redCases('a.js', 'b.md'), work: { T1: [act(write('a.js', 'red')), say('It is red.')], T2: [act(write('b.md', 'red')), () => { now().files.set('a.js', 'green'); return say('It is red.'); }], T3: [act(write('a.js', 'red')), say('It is red.')] } }),
			(_b, { command, nth }) => command !== 'npm test' ? undefined : nth === 1 ? 'pass' : 'stopped', { testsOf: async own => ({ files: [], commands: own.some(f => f.endsWith('.md')) ? [] : ['npm test'] }) });
		assert.deepStrictEqual([ran.filter(l => l.startsWith('npm test')), ran.filter(l => l.startsWith('has a.js'))], [['npm test 120 stopped', 'npm test 300 stopped', 'npm test 120 stopped'], ['has a.js red 120 fail', 'has a.js red 120 pass']]);
	});

	test('the corrected form of a test gets the same time, and that it gave no result is said', async () => {
		const run = (then: Got) => play({}, now => ({
			planner: () => redPlan('a.js', 'b.js'), cases: redCases('a.js', 'b.js'),
			again: () => ({ cases: now().store.job.phase === 'accepting' ? [{ id: 'C1', right: false, why: 'The list is sorted now', what: 'It says red, sorted', command: 'has a.js red-sorted' }] : [] }),
			work: { T1: [act(write('a.js', 'red')), say('It is red.')], T2: [act(write('b.js', 'red'), write('a.js', 'red-sorted')), say('It is red.')] }
		}), (_b, { command, sec, last }) => !last || !command.includes('a.js') ? undefined : sec === 120 ? 'stopped' : command.endsWith('sorted') ? then : 'fail');
		const [ends, never] = [await run('pass'), await run('stopped')];
		assert.deepStrictEqual([ends.ran.slice(2), ends.notes.at(-1)], [['has a.js red 300 fail', 'has a.js red-sorted 120 stopped', 'has a.js red-sorted 300 pass'], 'Of these 2 tests, 1 failed.'], ends.b.story().join('\n'));
		assert.deepStrictEqual([never.r.stopReason, never.notes.at(-1)], ['done', 'A corrected test gave no result, so this is not checked: It says red, sorted']);
	});

	test('a change was put back, and without it a failing test gives no result: that does not show that the change was needed', async () => {
		let slow = 0;
		const { b, r } = await play({ 'a.js': 'blue', 'b.js': 'ten a page' }, now => ({
			planner: () => redPlan('a.js', 'c.js'), cases: user => user.includes('Put back') ? { cases: [proof('Ten again', 'has b.js ten')] } : redCases('a.js', 'c.js')(user),
			accept: () => ({ requirements: [{ id: 'R1', state: 'met', why: '', missing: '', untested: '' }], left_out: [], changed: [{ what: 'A page has fifty lines, before it had ten', was: '-ten a page' }] }),
			work: {
				T1: [act(write('a.js', 'red'), write('b.js', 'fifty a page')), say('It is red.')], T2: [act(write('c.js', 'red')), say('It is red.')],
				T3: [act(write('b.js', 'ten a page')), () => { now().files.set('a.js', 'green'); return say('Ten again.'); }], T4: [act(write('a.js', 'red')), say('It is red again.')]
			}
		}), (x, { command, sec, last }) => last && command.includes('a.js') && x.store.job.tasks.length === 3 ? sec === 120 ? 'stopped' : ++slow === 1 ? undefined : 'stopped' : undefined);
		assert.deepStrictEqual([r.stopReason, b.files.get('b.js'), b.files.get('a.js'), r.job.tasks[2].result, r.job.tasks[3]?.title], ['done', 'ten a page', 'red', 'Ten again.', 'Repair: It says red (has a.js red)'], b.story().join('\n'));
	});
});
