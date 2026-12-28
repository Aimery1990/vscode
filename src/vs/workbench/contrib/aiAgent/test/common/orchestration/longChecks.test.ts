/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { failingPlaces } from '../../../common/sameFailure.js';
import { LongChecks } from '../../../common/orchestration/longChecks.js';

const MIN = 60_000;
const RUN = 'node ui/check.mjs dark > /tmp/a.log 2>&1; echo exit=$?; cat /tmp/a.log';
const printed = (stdout: string, exit = 0, more = {}) => JSON.stringify({ success: !exit, exit_code: exit, status: exit === 124 ? 'stopped after the time limit' : 'completed', ...more, stdout, stderr: '' });
const failsAt = (...names: string[]) => printed(['menu {"items":4}', ...names.map((n, i) => `${n} "ERROR TimeoutError: waited ${i}000ms"`)].join('\n'), 1);

suite('AI-68 a check that takes long fails again and again', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	/** One call after the other: what is told at each of them. */
	const told = (calls: readonly (readonly [text: string, minutes: number, changed?: readonly string[], command?: string])[]) => {
		const l = new LongChecks();
		return calls.map(([text, minutes, changed = [], command = RUN], i) => l.result(i + 1, 'anyagent_run_command', { command }, text, minutes * MIN, changed));
	};
	const at = (says: readonly (string | undefined)[]) => says.flatMap((s, i) => s ? [i + 1] : []);
	const same = failsAt('opens', 'saves');

	test('told once from the fourth run and ten minutes on, and again at twice as much', () => {
		const all = told(Array.from({ length: 9 }, () => [same, 3] as const));
		assert.deepStrictEqual(at(all), [4, 8]);
		assert.match(all[3]!, /^"check\.mjs" did not pass 4 times in a row now, 12 minutes in all[^]*What fails: opens; saves\.\nDo not run it again[^]*First do everything else/);
		assert.match(all[7]!, /8 times[^]*24 minutes[^]*\nLeave it now\. First do everything else/);
	});

	test('quick checks harm nobody, and a run that passes ends it', () => {
		assert.deepStrictEqual(at(told(Array.from({ length: 30 }, () => [same, 0.1] as const))), []);
		assert.deepStrictEqual(at(told([[same, 3], [same, 3], [same, 3], [printed('all 4 passed'), 3], [same, 3], [same, 3], [same, 3]])), []);
	});

	test('with fewer places that fail, or only other ones, the work moves', () => {
		const three = failsAt('opens', 'saves', 'closes');
		assert.deepStrictEqual(at(told([[three, 4], [three, 4], [three, 4], [same, 4], [same, 4], [same, 4], [same, 4]])), [7]);
		assert.deepStrictEqual(at(told([[same, 4], [same, 4], [same, 4], [failsAt('prints'), 4], [failsAt('prints'), 4]])), []);
		const count = (n: number) => printed(`  ${n} failing\n  1) opens`, 1);
		assert.deepStrictEqual(at(told([[count(9), 4], [count(7), 4], [count(5), 4], [count(3), 4], [count(2), 4]])), [], 'the number its output says');
	});

	test('a part of the output shows no progress; neither does a run without a result', () => {
		const tail = 'node ui/check.mjs dark 2>&1 | tail -3';
		assert.deepStrictEqual(at(told([[same, 4], [same, 4], [same, 4], [failsAt('saves'), 4, [], tail]])), [4]);
		assert.deepStrictEqual(at(told([[same, 2], [printed('', 124), 15], [printed('', 124), 25], [same, 1]])), [4]);
	});

	test('a quick look at the check itself is no run of it, and passes nothing', () => {
		const looks = [printed('ok'), 0.01, [], 'node --check ui/check.mjs && echo ok'] as const;
		assert.deepStrictEqual(at(told([[same, 4], looks, [same, 4], looks, [same, 4], looks, [same, 4]])), [7]);
	});

	test('it says when only the check itself was changed, not what the check made', () => {
		const edits = `sed -i '' s/1/2/ ui/check.mjs && ${RUN}`;
		const all = told(Array.from({ length: 4 }, () => [same, 4, ['/p/ui/check.mjs', '/p/results/facts.json'], edits] as const));
		assert.match(all[3]!, /In between only the check itself was changed, nothing of the work\./);
		assert.doesNotMatch(told([[same, 4], [same, 4, ['/p/src/a.ts'], `sed -i '' s/1/2/ src/a.ts && ${RUN}`], [same, 4], [same, 4]])[3]!, /In between/);
	});

	test('the time the user took to allow it does not count; what has no name is no check', () => {
		assert.deepStrictEqual(at(told(Array.from({ length: 6 }, () => [printed('opens "ERROR Error: no"', 1, { duration_ms: 2000 }), 5] as const))), []);
		assert.deepStrictEqual(at(told(Array.from({ length: 6 }, () => [same, 5, [], 'node -e "wait()"'] as const))), []);
	});

	test('the places that failed, whatever was said about them', () => {
		const of = (text: string, command = 'node check.mjs') => failingPlaces(command, printed(text, 1), ['check.mjs']);
		assert.deepStrictEqual(of('opens "ERROR Timeout 8000ms"\nmenu {"errors":[]}\n\u2714 an error is shown\nopens "ERROR closed"'), { places: ['opens'], count: 1 });
		assert.deepStrictEqual(of('FAIL the page grows - widths 234 -> 327\nFAIL the page grows - widths 1 -> 2').places, ['fail the page grows']);
		assert.strictEqual(of('src/a.ts(1,2): error TS1: x\nsrc/a.ts(3,4): error TS2: y').count, 2, 'two errors in one file');
		assert.strictEqual(of('12 passing\n3 failing\n0 errors', 'npm test | tail -5').count, 3);
	});
});
