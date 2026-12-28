/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { FailuresAgain, SAME_CHECK_AT, SAME_FAILURE_AT } from '../../../common/orchestration/failuresAgain.js';

/* AI-44: whether the work goes round is read from the failures in its own runs, not from the number of model turns. */
suite('AI-44 the same failure again', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const RUN = 'anyagent_run_command';
	/** The result of a command as the tool gives it. */
	const said = (stdout: string, exit = 0, more: object = {}) => JSON.stringify({ success: true, exit_code: exit, status: 'succeeded', stdout, stderr: '', ...more });
	/** Changes something and runs the check, once per output; what is told after each run. */
	function play(outputs: readonly (string | { readonly out: string; readonly exit: number })[], o: { readonly command?: string; readonly changes?: (i: number) => boolean } = {}): string[] {
		const f = new FailuresAgain();
		return outputs.map((x, i) => {
			if (o.changes?.(i) ?? true) {
				f.changed();
			}
			f.result(i + 1, RUN, { command: o.command ?? 'node check.mjs' }, typeof x === 'string' ? said(x, 1) : said(x.out, x.exit));
			return f.take() ?? '';
		});
	}
	const told = (all: readonly string[]) => all.flatMap((t, i) => t ? [i + 1] : []);
	const times = <T>(n: number, x: T): T[] => Array.from({ length: n }, () => x);

	test('told at the 4th time, each after a change; then only after twice as many', () => {
		const all = play(times(17, 'PASS the page opens\nFAIL the menu shows - []\n1 passed, 1 failed'));
		assert.deepStrictEqual([told(all), all[3]], [[4, 8, 16], 'the same failure came 4 times, each time after another change: fail the menu shows']);
		assert.strictEqual(SAME_FAILURE_AT, 4);
	});

	test('the same check run again without a change in between is no new try', () => {
		assert.deepStrictEqual(told(play(times(12, 'FAIL the menu shows'), { changes: i => i < 3 })), []);
	});

	test('what was measured this time does not make it another failure; which test fails does', () => {
		assert.deepStrictEqual(told(play([234, 280, 301, 377].map(n => `FAIL the page grows \u2014 widths ${n} -> ${n + 40}`))), [4]);
		assert.deepStrictEqual(told(play(['a', 'b', 'c', 'd', 'e'].map(n => `FAIL ${n} is there\n1 failed`))), []);
	});

	test('the same tests fail, no more and no fewer: with one less each time the work moves; the lines that count are none', () => {
		const points = (n: number) => `${Array.from({ length: n }, (_, i) => `FAIL point ${i}`).join('\n')}\nTOTAL 9 checks, ${n} failed`;
		assert.deepStrictEqual([told(play([5, 4, 3, 2, 1].map(points))), play(times(4, points(2)))[3]], [[], 'the same failure came 4 times, each time after another change: fail point 0; fail point 1']);
		assert.deepStrictEqual(told(play(times(5, 'TOTAL 60 checks, 28 failed'))), []);
	});

	test('what a test program prints at every failure does not make two failures the same: another test each time', () => {
		const frames: Record<string, (t: string) => string> = {
			'node --test': t => `\u2716 ${t} (3.4ms)\n  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n    expected: 4,\n\u2139 fail 1\n\n\u2716 failing tests:\n\u2716 ${t} (3.4ms)`,
			'make test': t => `${t}: FAILED\nmake: *** [test] Error 1`,
			'python3 -m pytest': t => `=== FAILURES ===\nE   assert 3 == 4\nFAILED tests/a.py::${t} - assert 3 == 4\n=== 1 failed, 4 passed in 0.12s ===`,
			'npx jest': t => `FAIL src/app.test.js\n  \u25CF menu \u203A ${t}\n    expect(received).toBe(expected)\nTests: 1 failed, 4 passed`
		};
		assert.deepStrictEqual(Object.entries(frames).map(([command, out]) => [told(play(['a', 'b', 'c', 'd', 'e'].map(out), { command })), told(play(times(5, out('a')), { command }))]), times(4, [[], [4]]));
	});

	test('the exit code is hidden by a pipe: a cross, "not ok" and "FAILED" say that it failed', () => {
		for (const line of ['\u2716 the menu opens (3ms)', '\u2717 the menu opens', '\u274C the menu opens', 'not ok 2 - the menu opens', 'the menu opens: FAILED', 'test the_menu_opens ... FAILED']) {
			assert.deepStrictEqual(told(play(times(4, { out: `it starts\n${line}`, exit: 0 }), { command: 'node check.mjs | tail -20' })), [4], line);
		}
	});

	test('a failure that was put right in between begins anew; the answer of a server is no exit code', () => {
		const good = { out: 'PASS the menu shows\n1 passed', exit: 0 };
		assert.deepStrictEqual(told(play([...times(3, 'FAIL the menu shows'), good, ...times(3, 'FAIL the menu shows')])), []);
		assert.deepStrictEqual(told(play(times(8, { out: 'GET /items status code: 200\nall is there', exit: 0 }))), []);
	});

	test('the exit code is hidden, as in the real run: what the output says counts', () => {
		const command = 'cd /repo && node scripts/check.mjs > /tmp/run.txt 2>&1; echo "exit=$?"; grep -E "^(PASS|FAIL)" /tmp/run.txt';
		assert.deepStrictEqual(told(play(times(4, { out: 'exit=1\nPASS it opens\nFAIL the menu shows', exit: 0 }), { command })), [4]);
	});

	test('a check that ends with a fault each time, whatever fails in it: told at the 6th time, and a run that ends well begins anew', () => {
		const silent = (i: number) => ({ out: `exit=1\nPage ${i}: nothing selected`, exit: 0 });
		const all = play(Array.from({ length: 7 }, (_, i) => silent(i)));
		assert.deepStrictEqual([told(all), all[5]], [[6], 'check.mjs ended with a fault 6 times, each time after another change']);
		assert.strictEqual(SAME_CHECK_AT, 6);
		assert.deepStrictEqual(told(play([...Array.from({ length: 5 }, (_, i) => silent(i)), { out: 'exit=0\nall is there', exit: 0 }, ...Array.from({ length: 5 }, (_, i) => silent(i))])), []);
	});

	test('no failure at all: looking at files, a build that ends well, a message that also comes when all is well', () => {
		assert.deepStrictEqual(told(play(times(8, { out: 'error: not found', exit: 1 }), { command: 'grep -n "x" a.txt' })), []);
		assert.deepStrictEqual(told(play(times(8, { out: 'compiled, 0 errors', exit: 0 }), { command: 'npm run build' })), []);
		assert.deepStrictEqual(told(play([{ out: 'Error: no cache yet\nall tests passed', exit: 0 }, ...times(5, { out: 'Error: no cache yet\n3 passed', exit: 0 })])), []);
	});

	test('a run in the background counts once, however often its output is read', () => {
		const f = new FailuresAgain();
		const out: string[] = [];
		for (let i = 0; i < 4; i++) {
			f.changed();
			f.result(i * 3 + 1, RUN, { command: 'node check.mjs' }, JSON.stringify({ background_id: `bg${i}`, status: 'running', stdout: '' }));
			for (const n of [2, 3]) {
				f.result(i * 3 + n, RUN, { background_id: `bg${i}` }, said('FAIL the menu shows', 1));
			}
			out.push(f.take() ?? '');
		}
		assert.deepStrictEqual(told(out), [4]);
	});

	test('AI-68: "4 failing" behind a pipe is no run that passed; the exit code is printed under many names', () => {
		const piped = 'node check.mjs 2>&1 | tail -20';
		const [red, green] = [{ out: '  3 passing\n  1 failing\n  1) the menu shows', exit: 0 }, { out: '  4 passing', exit: 0 }];
		assert.deepStrictEqual(told(play([red, red, red, { out: '  3 passing\n  1 failing', exit: 0 }, red], { command: piped })), [5]);
		assert.deepStrictEqual(told(play([red, red, red, green, red], { command: piped })), []);
		const named = 'node check.mjs > /tmp/run.txt; echo "NODE_EXIT:$?"; tail -5 /tmp/run.txt';
		assert.deepStrictEqual(told(play(Array.from({ length: 6 }, (_, i) => ({ out: `NODE_EXIT:1\nPage ${i}: nothing selected`, exit: 0 })), { command: named })), [6]);
		// a test that passes may have such words in its title
		assert.deepStrictEqual(told(play([red, red, red, { out: '\u2714 shows 2 errors\n4 passing', exit: 0 }, red], { command: piped })), []);
	});

	test('AI-68: to edit a file is no look at what a run printed, whatever stands in its command', () => {
		const f = new FailuresAgain();
		f.result(1, RUN, { command: `node -e "run(x => /a/.test(x))"; node check.mjs > /tmp/run.txt; echo "exit=$?"` }, said('exit=1\nPage 1: nothing selected'));
		const out: string[] = [];
		for (let i = 2; i < 14; i++) {
			f.changed();
			f.result(i, i % 2 ? 'anyagent_edit_file' : 'anyagent_read_file', { path: '/repo/src/a.ts' }, said('', 0, { content: 'const a = 1;' }));
			f.result(i, 'anyagent_edit_file', { path: '/tmp/run.txt' }, said('', 0, { content: 'exit=1' }));
			out.push(f.take() ?? '');
		}
		assert.deepStrictEqual(told(out), []);
	});
});
