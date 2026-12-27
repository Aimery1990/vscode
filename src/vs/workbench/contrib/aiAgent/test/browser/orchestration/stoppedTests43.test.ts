/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { act, EngineBench, planOf, proof, say, write } from './engineBench.js';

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
			'note: One test was stopped after 120 seconds, but ended by itself before: it runs once more, for up to 300 seconds.',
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
			'note: 3 tests were stopped after 120 seconds, but ended by themselves before: they run once more, for up to 300 seconds each.', 'note: None of these 4 tests failed. 4 gave no result.'
		]);
	});
});
