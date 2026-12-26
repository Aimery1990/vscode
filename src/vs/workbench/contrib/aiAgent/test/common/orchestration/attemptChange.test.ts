/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { changeOf } from '../../../common/orchestration/attemptChange.js';
import { JobEventInput, stepOf } from '../../../common/orchestration/jobModel.js';
import { jobPlainText } from '../../../common/orchestration/jobText.js';
import { PlayedJob } from './jobSamples.js';

type Got = NonNullable<Parameters<PlayedJob['attempt']>[2]['got']>;

suite('UI-230: what is different from the attempt before', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** A step with 4 commands and, as number 5, one that is read. */
	function played(...results: (Got | undefined)[]): PlayedJob {
		const j = store.add(new PlayedJob('Make it red'));
		j.add({ e: 'task', id: 'T1', title: 'Red', why: 'asked', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' }, { e: 'plan', task: 'T1', v: 1, by: 'planner' }, { e: 'step', id: 'T1/S1', title: 'Red', why: 'x', expected: [] },
			...[1, 2, 3, 4, 5].map((n): JobEventInput => ({ e: 'case', id: `T1/S1/C${n}`, covers: 'red', what: `red ${n}`, how: n === 5 ? 'look' : 'command', kind: 'new', ...(n === 5 ? {} : { command: 'npm test' }), by: 'verifier' })));
		results.forEach((got, i) => j.attempt('T1/S1', i + 1, { report: 'tried', got, judge: ['judge', 'none', 'retry', 'not yet'] }));
		return j;
	}
	const last = (...results: (Got | undefined)[]) => {
		const s = stepOf(played(...results).job, 'T1/S1')!;
		const c = changeOf(s, s.attempts.at(-1)!);
		return c && [c.line, [...c.same].map(id => id.slice(-1)).join('')];
	};

	test('one short line for every kind of change, and which results are the same', () => {
		const fail = (why = 'blue'): Got[number] => ['fail', why];
		assert.deepStrictEqual([
			last({ 1: fail() }),
			last({ 1: fail(), 2: fail(), 3: fail(), 4: 'pass' }, { 1: fail(), 2: fail(), 3: fail(), 4: 'pass' }),
			last({ 1: fail(), 2: 'pass' }, { 1: fail(), 2: 'pass' }),
			last({ 1: fail(), 2: fail(), 3: fail() }, { 1: 'pass', 2: 'pass', 3: fail() }),
			last({ 1: 'pass', 2: 'pass' }, { 1: fail(), 2: 'pass' }),
			last({ 1: 'pass', 2: 'pass', 3: fail() }, { 1: fail(), 2: fail(), 3: fail() }),
			last({ 1: fail(), 2: fail() }, { 1: fail('green'), 2: fail() }),
			last({ 1: fail() }, { 1: fail('green') }),
			last({ 1: 'pass' }, { 1: 'pass', 2: fail(), 3: 'pass' }),
			last({ 1: 'pass', 2: 'pass' }, { 1: 'pass', 2: 'unclear' }),
			last({ 1: 'pass', 2: 'unclear' }, { 1: 'pass', 2: 'unclear' })
		], [
			undefined,
			['Same 3 failures as attempt 1', '4'],
			['Same failure as attempt 1', '2'],
			['2 newly passed, 1 still fails', ''],
			['1 worked before and fails now', '2'],
			['2 worked before and fail now, 1 still fails', ''],
			['2 still fail, 1 in another way', ''],
			['1 still fails in another way', ''],
			['1 more fails, 1 new test passed', '1'],
			['1 could not be judged now', '1'],
			['Same results as attempt 1', '12']
		]);
	});

	test('how long a test took, and other words of who reads, are no change; an attempt without tests is passed over', () => {
		assert.deepStrictEqual([
			last({ 1: ['fail', '1 failing (12ms)'] }, { 1: ['fail', '1 failing (48ms)'] }),
			last({ 5: ['fail', 'It is blue'] }, { 5: ['fail', 'Blue is not red'] }),
			last({ 1: ['fail', 'blue'] }, undefined, { 1: ['fail', 'blue'] }),
			last({ 1: ['fail', 'blue'] }, undefined)
		], [['Same failure as attempt 1', ''], ['Same failure as attempt 1', ''], ['Same failure as attempt 1', ''], undefined]);
	});

	test('all of what a test printed counts, not only its beginning; numbered temporary files and sizes do not', () => {
		const long = (end: string) => `${'test-id '.repeat(60)}\nFAIL one\n${end}`;
		const lines = (was: string, now: string) => last({ 1: ['fail', was] }, { 1: ['fail', now] })![0];
		assert.deepStrictEqual([
			lines(long('FAIL two'), long('PASS two')),
			lines(long('FAIL two'), long('FAIL two')),
			lines(long('see /var/x/T/tmp.aB1/249.log'), long('see /var/x/T/tmp.cD2/262.log')),
			lines(long('see /T//249.log'), long('see /T//262.log')),
			lines(long('build (60K) removed'), long('build (48K) removed')),
			lines(long('see /src/249.ts'), long('see /src/262.ts')),
			lines(long('3 of 5 passed'), long('4 of 5 passed'))
		], ['1 still fails in another way', ...Array(4).fill('Same failure as attempt 1'), '1 still fails in another way', '1 still fails in another way']);
	});

	test('while the tests run nothing is said; the copied text has the line', () => {
		const j = played({ 1: ['fail', 'blue'] });
		j.add({ e: 'attempt', on: 'T1/S1', n: 2, start: 'retry' }, { e: 'checking', on: 'T1/S1', n: 2 }, { e: 'got', on: 'T1/S1', n: 2, id: 'T1/S1/C1', got: 'pass' });
		const s = stepOf(j.job, 'T1/S1')!;
		assert.strictEqual(changeOf(s, s.attempts[1]), undefined);
		assert.ok(jobPlainText(played({ 1: ['fail', 'blue'] }, { 1: 'pass' }).job).includes('Compared with attempt 1: 1 newly passed\n'));
		assert.ok(jobPlainText(played({ 1: ['fail', 'blue'] }, undefined, { 1: 'pass' }).job).includes('Compared with attempt 1: 1 newly passed\n'));
	});
});
