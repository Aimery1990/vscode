/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { failingPlaces, faultsIn } from '../../../common/sameFailure.js';
import { IWorkNow, LongChecks, runsSomething } from '../../../common/orchestration/longChecks.js';

const MIN = 60_000;
const RUN = 'node ui/check.mjs dark > /tmp/a.log 2>&1; echo exit=$?; cat /tmp/a.log';
const printed = (stdout: string, exit = 0, more = {}) => JSON.stringify({ success: !exit, exit_code: exit, status: exit === 124 ? 'stopped after the time limit' : 'completed', ...more, stdout, stderr: '' });
const failsAt = (...names: string[]) => printed(['menu {"items":4}', ...names.map((n, i) => `${n} "ERROR TimeoutError: waited ${i}000ms"`)].join('\n'), 1);

suite('AI-68 a check that takes long fails again and again', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	/** One call after the other: what is told at each of them. */
	const told = (calls: readonly (readonly [text: string, minutes: number, changed?: readonly string[], command?: string])[], now?: () => IWorkNow) => {
		const l = new LongChecks();
		// (what was waited for is another thing each time: AI-89 asks about one error that comes again and again)
		return calls.map(([text, minutes, changed = [], command = RUN], i) => l.result(i + 1, 'anyagent_run_command', { command }, text.replaceAll('waited ', `waited for ${'abcdefghijklmnopqrstuvwxyzabcdefghij'[i]} `), minutes * MIN, changed, now)).map(t => t?.why && t.text);
	};
	const at = (says: readonly (string | undefined)[]) => says.flatMap((s, i) => s ? [i + 1] : []);
	const same = failsAt('opens', 'saves');

	test('told once from the fourth run and ten minutes on, and again at twice as much', () => {
		const all = told(Array.from({ length: 9 }, () => [same, 3] as const));
		assert.deepStrictEqual(at(all), [4, 8]);
		assert.strictEqual(all[3], [
			'"check.mjs" ran 4 times in a row, and it was not seen here that one of them passed. That took 12 minutes.',
			'What failed: opens (in 4 of 4), saves (in 4 of 4).',
			'Nothing was changed in between.',
			'Judge this anew before your next call, and write it down in the same reply, in a few lines:',
			'1. Did one of these runs pass, or bring you nearer? Where is the cause: in the work, in the check, or around them (this computer, a window, a service)? Which fact shows it?',
			'2. What will you change now, and why should the check get further with that?',
			'With a good reason, do it, and until it works run only the part of the check that shows it. Without one, stop here for now and go on with everything that does not need this:',
			'- The work is there and only could not be tried: what builds on it can go on.',
			'- The work itself is missing or wrong: leave what needs it.',
			'When the rest is done, come back to it once. What is still open then goes into your answer as "not tried" or "not done, because it needs ...", never as done.'
		].join('\n'));
		assert.strictEqual(all[7], [
			'"check.mjs" ran 8 times in a row, and it was not seen here that one of them passed. That took 24 minutes.',
			'What failed: opens (in 8 of 8), saves (in 8 of 8).',
			'Nothing was changed in between.',
			'AnyAgent asks. Write the answer as text at the beginning of your next reply, one or two lines for each, and make your next call in the same reply:',
			'1. What did each of these runs show you?',
			'2. What will you change now, and why will it come out otherwise this time?',
			'You decide. With an answer to 2 go on, any command runs. Without one, go on with what does not need this, and come back to it later. What is still open at the end is told as open in your answer, never as done.'
		].join('\n'));
	});

	test('UI-250: why it is told is the first sentence of the text', () => {
		const l = new LongChecks();
		const why = Array.from({ length: 8 }, (_, i) => l.result(i + 1, 'anyagent_run_command', { command: RUN }, same, 3 * MIN, [])).flatMap(t => t?.why ? [[t.why, t.text.startsWith(t.why.split(';')[0])]] : []);
		assert.deepStrictEqual(why, [['"check.mjs" ran 4 times in a row, and it was not seen here that one of them passed', true], ['"check.mjs" ran 8 times in a row, and it was not seen here that one of them passed', true]]);
	});

	test('everything that was counted is told: how often each place failed, the part of the whole time, what is not begun', () => {
		const flaky = failsAt('opens');
		const all = told([[same, 3], [flaky, 3], [same, 3], [flaky, 3], [same, 3], [same, 3], [same, 3], [same, 3]], () => ({ ms: 95 * MIN, open: ['8 the picker', '9 no default'] }));
		// (one place less is nearer: the count begins anew at the second run)
		assert.deepStrictEqual(at(all), [5]);
		assert.match(all[4]!, /^"check\.mjs" ran 4 times in a row, [^.]*\. That took 12 of the 95 minutes of this work\.\nWhat failed: opens \(in 4 of 4\), saves \(in 2 of 4\)\.\n[^]*\nNot begun yet: 8 the picker, 9 no default\.\nJudge this anew/);
		assert.ok(all[4]!.split('\n').length <= 12);
		assert.match(told(Array.from({ length: 4 }, () => [printed('', 124), 9] as const))[3]!, /What failed, if anything did, was not seen here\./);
	});

	test('a run that went on in the background counts once, when its end is seen, with the time it took', () => {
		const l = new LongChecks();
		const goesOn = (id: string) => JSON.stringify({ background_id: id, command: RUN, status: 'running in the background', running_for_sec: 70, may_hang: 'x', stdout: '' });
		const ended = (id: string) => printed('opens "ERROR Error: no"', 1, { background_id: id, command: RUN, duration_ms: 4 * MIN });
		const said = [1, 2, 3, 4].flatMap(n => [
			l.result(n * 10, 'anyagent_run_command', { command: RUN }, goesOn(`bg${n}`), 70_000, []),
			l.result(n * 10 + 1, 'anyagent_run_command', { background_id: `bg${n}` }, goesOn(`bg${n}`), 70_000, []),
			l.result(n * 10 + 2, 'anyagent_run_command', { background_id: `bg${n}` }, ended(`bg${n}`), 20, []),
			l.result(n * 10 + 3, 'anyagent_run_command', { background_id: `bg${n}` }, ended(`bg${n}`), 20, [])
		]);
		assert.deepStrictEqual(at(said.map(s => s?.why)), [15]);
		assert.match(said[14]!.text, /4 times in a row, [^.]*\. That took 16 minutes/);
	});

	test('quick checks harm nobody, and a run that passes ends it', () => {
		assert.deepStrictEqual(at(told(Array.from({ length: 30 }, () => [same, 0.1] as const))), []);
		assert.deepStrictEqual(at(told([[same, 3], [same, 3], [same, 3], [printed('all 4 passed'), 3], [same, 3], [same, 3], [same, 3]])), []);
	});

	test('one that prints nothing and ends with 0 passed; with something behind it nobody knows whose 0 that is', () => {
		const [quiet, alone, more] = [printed(''), 'node ui/check.mjs dark', 'node ui/check.mjs dark; ls -la results'];
		assert.deepStrictEqual(at(told(Array.from({ length: 6 }, () => [quiet, 4, [], alone] as const))), []);
		assert.deepStrictEqual(at(told([[same, 4], [same, 4], [same, 4], [quiet, 4, [], alone], [same, 4], [same, 4], [same, 4]])), []);
		assert.deepStrictEqual(at(told(Array.from({ length: 4 }, () => [quiet, 4, [], more] as const))), [4]);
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
		assert.match(all[3]!, /\nChanged in between: only the check itself, nothing of the work\.\n/);
		assert.match(told(Array.from({ length: 4 }, () => [same, 4, ['/private/tmp/a.log']] as const))[3]!, /\nNothing was changed in between\.\n/, 'its output file');
		assert.doesNotMatch(told([[same, 4], [same, 4, ['/p/src/a.ts'], `sed -i '' s/1/2/ src/a.ts && ${RUN}`], [same, 4], [same, 4]])[3]!, /only the check/);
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

suite('AI-89 the same failure comes out again and again', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const WAITS = 'saves "ERROR TimeoutError: locator.waitFor: Timeout 10000ms exceeded.\\nCall log:\\n  - waiting for locator(\'.box input\')"';
	const NO_TEXT = 'saves "ERROR Error: no text in the document"';
	const PASSES = 'saves {"text":"a"}';
	/** [what it printed, the command, the seconds, what was changed before it] */
	type Run = readonly [stdout: string, command?: string, seconds?: number, before?: string];
	const asked = (runs: readonly Run[]) => {
		const l = new LongChecks();
		return runs.map(([stdout, command = 'ONLY=saves node ui/check.mjs', seconds = 25, before]) => {
			if (before) {
				l.result(1, 'anyagent_edit_file', { path: before }, '{"success":true}', 20, [before]);
			}
			return l.result(2, 'anyagent_run_command', { command }, printed(stdout), seconds * 1000, [])?.why ? l : undefined;
		}).flatMap((x, i) => x ? [i + 1] : []);
	};
	const same = (n: number, text = WAITS): Run[] => Array.from({ length: n }, () => [text]);

	test('the command and the script are a little different each time (2026-12-29: 40 runs of one step): asked at the fourth, and then after twice as many', () => {
		const ways = ['ONLY=saves node ui/check.mjs dark 2>&1 | tail -30', 'node --check ui/check.mjs && ONLY=saves node ui/check.mjs dark; echo "exit=$?"', 'cp ui/check.mjs /tmp/copy.mjs && ONLY=saves node /tmp/copy.mjs dark', 'sed -i "" "s/VERSION 3/VERSION 4/" ui/check.mjs && ONLY=saves node ui/check.mjs dark'];
		assert.deepStrictEqual(asked(Array.from({ length: 28 }, (_, i) => [`STEP saves\n${WAITS}\n== ${WAITS}`, ways[i % 4], 25, i % 3 ? undefined : '/p/ui/check.mjs'] as const)), [4, 8, 16]);
	});

	test('what is asked: what each run showed, what will be changed and why; with a script of its own: is the work wrong, or the script', () => {
		const l = new LongChecks();
		const run = (n: number) => l.result(n, 'anyagent_run_command', { command: 'ONLY=saves node ui/check.mjs' }, printed(WAITS), 25_000, []);
		const edit = (path: string) => l.result(1, 'anyagent_edit_file', { path }, '{"success":true}', 20, [path]);
		edit('/p/src/a.ts');
		edit('/p/ui/check.mjs');
		run(1);
		edit('/p/ui/check.mjs');
		run(2);
		run(3);
		const told = run(4)!;
		assert.strictEqual(told.text, [
			'The same failure came out of 4 runs: saves "ERROR TimeoutError: locator.waitFor: Timeout 10000ms exceeded. That took 1 min 40 s together.',
			'Changed since the first of them: check.mjs.',
			'AnyAgent asks. Write the answer as text at the beginning of your next reply, one or two lines for each, and make your next call in the same reply:',
			'1. What did each of these runs show you?',
			'2. What will you change now, and why will it come out otherwise this time?',
			'3. "check.mjs" is your own script, and nothing else was changed: is the work wrong, or the script? Which fact shows it? When you do not know, look at the state itself at that moment (a picture, what is there, the values) before you change one of them.',
			'You decide. With an answer to 2 go on, any command runs. Without one, go on with what does not need this, and come back to it later. What is still open at the end is told as open in your answer, never as done.'
		].join('\n'));
		assert.strictEqual(told.why, 'The same failure came out of 4 runs: saves "ERROR TimeoutError: locator.waitFor: Timeout 10000ms exceeded');
	});

	test('the work was changed too: the script is not called the only change; a check that was there before is not its own', () => {
		const text = (files: readonly string[]) => {
			const l = new LongChecks();
			return [1, 2, 3, 4].map(n => {
				files.forEach(path => l.result(1, 'anyagent_edit_file', { path }, '{"success":true}', 20, [path]));
				return l.result(n, 'anyagent_run_command', { command: 'node ui/check.mjs' }, printed(WAITS), 25_000, []);
			}).at(-1)!.text;
		};
		assert.match(text(['/p/ui/check.mjs', '/p/src/a.ts']), /\nChanged since the first of them: check\.mjs, a\.ts\.\n[^]*\n3\. "check\.mjs" is your own script: is the work wrong/);
		assert.doesNotMatch(text(['/p/src/a.ts']), /your own script/);
		assert.match(text([]), /\nChanged since the first of them: nothing\.\n/);
		assert.doesNotMatch(text(['/p/ui/check.mjs']), /your own script/, 'a script that is all the work there is, is the work');
	});

	test('no needless question: quick ones, another error, something else that fails, a step that passed in between, a look at the log', () => {
		assert.deepStrictEqual(asked(Array.from({ length: 12 }, () => [WAITS, undefined, 2] as const)), [], 'together less than a minute');
		assert.deepStrictEqual(asked([...same(3), ...same(3, NO_TEXT)]), [], 'another error is another failure');
		assert.deepStrictEqual(asked(Array.from({ length: 8 }, (_, i) => [`${WAITS}\nopens${i} "ERROR Error: no"`] as const)), [], 'the work is about something else');
		assert.deepStrictEqual(asked([...same(3), ...same(1, PASSES), ...same(3)]), []);
		assert.deepStrictEqual(asked(Array.from({ length: 12 }, () => [WAITS, 'sleep 20; grep -E "ERROR|saves" results/console.log | tail -5'] as const)), [], 'reading the log is no run');
		assert.deepStrictEqual(asked(Array.from({ length: 12 }, () => ['consoleErrors ["[error] Failed to load: net::ERR_FAILED"]\nopens {"errors":["Error: x"]}'] as const)), [], 'lists with an error in them are values');
	});

	test('after it passed, the count begins anew', () => {
		assert.deepStrictEqual(asked([...same(4), ...same(1, PASSES), ...same(4)]), [4, 9]);
	});

	test('one question at a time: what was asked about a step counts for its whole check too', () => {
		const l = new LongChecks();
		const why = Array.from({ length: 16 }, (_, i) => l.result(i + 1, 'anyagent_run_command', { command: 'node ui/check.mjs dark' }, printed(WAITS, 1), 200_000, [])?.why?.slice(0, 24));
		assert.deepStrictEqual(why.flatMap((w, i) => w ? [[i + 1, w]] : []), [[4, '"check.mjs" ran 4 times '], [8, '"check.mjs" ran 8 times '], [16, '"check.mjs" ran 16 times']]);
	});

	test('with one more repaired in each run, or another error each time, nobody asks; nor when it passed in between', () => {
		const seven = ['adds a row', 'saves', 'sorts', 'undoes', 'prints', 'closes', 'opens'];
		const left = (i: number) => seven.slice(i);
		const runs = (command: string, text: (i: number) => string) => asked(Array.from({ length: 7 }, (_, i) => [text(i), command] as const));
		assert.deepStrictEqual([
			runs('node ui/check.mjs 2>&1 | tail -30', i => left(i).map(n => `${n}: ERROR Error: no`).join('\n')),
			runs('node --test ui 2>&1 | tail -40', i => `${left(i).map(n => `\u2716 ${n} (1.5ms)\n  Error: no`).join('\n')}\n\u2139 fail ${7 - i}`),
			runs('npx jest', i => `  \u25CF shows the total\n\n    TypeError: ${seven[i]} is not a function\n\nTests: 1 failed, 3 passed`),
			runs('python -m pytest -x -q', i => `E   assert 1 == 2\ntests/test_a.py:${8 + i}: AssertionError\nFAILED tests/test_a.py::test_${seven[i].replace(/ /g, '_')} - assert 1 == 2\n1 failed`),
			asked([...same(3).map(r => [r[0], 'python -m pytest -q'] as const), ['5 passed in 1.02s', 'python -m pytest -q'], ...same(3).map(r => [r[0], 'python -m pytest -q'] as const)])
		], [[], [], [], [], []]);
	});

	test('what a run printed that went well is no failure, and neither is a title without its error', () => {
		const of = (text: string) => faultsIn(printed(text, 1)).map(f => f.line);
		assert.deepStrictEqual(of('=== RUN   TestParseError\n--- PASS: TestParseError (0.00s)\ntests/test_errors.py::TestParseError::test_bad_input PASSED\nPASS\nok  example.com/calc 0.3s'), []);
		assert.deepStrictEqual(of('\u2716 a scroll draws the pages (12.5ms)\n  1) a drag keeps the text\n3 failing'), []);
		assert.deepStrictEqual(of('\u2716 a scroll draws the pages\n  TypeError: x is not a function\n    at run (a.ts:3:4)\n  code: \'ERR\''), ['\u2716 a scroll draws the pages', 'TypeError: x is not a function']);
		assert.deepStrictEqual(of('FAIL: login page shows the form\nOVERALL: FAIL\ntest tests::sub ... FAILED\n--- FAIL: TestSub (0.00s)'), ['FAIL: login page shows the form', 'test tests::sub ... FAILED', 'FAIL: TestSub (0.00s)']);
		assert.deepStrictEqual(faultsIn(printed('saves "ERROR Error: no.\\nCall log:\\n - waiting"\n== saves ERROR Error: no.', 1)).length, 1, 'the same step printed twice is one');
	});
});

suite('AI-83 what the runs of a check gave so far stands beside its result', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const CHECK = 'node ui/check.mjs';
	const plays = (first: boolean, second: boolean, at: number) => printed(`firstReading {"plays":${first},"currentTime":${at}}\nsecondReading {"plays":${second},"status":"ready"}\nmenu {"items":4}`);
	const run = (l: LongChecks, text: string, seconds: number, command = CHECK, changed: readonly string[] = []) => { l.result(1, 'anyagent_run_command', { command }, text, seconds * 1000, changed); return l.soFar; };
	const edit = (l: LongChecks, path: string) => l.result(1, 'anyagent_edit_file', { path }, '{"success":true}', 20, [path]);

	test('from the second run on: what was changed before each, and which values are others than the time before', () => {
		const l = new LongChecks();
		assert.strictEqual(run(l, plays(false, false, 0), 200), undefined);
		edit(l, '/p/src/tts.ts');
		assert.strictEqual(run(l, plays(true, false, 1.02), 210), [
			'(AnyAgent note: what the runs of "check.mjs" gave so far, this one at the end, so that nothing is tried twice:',
			'- run 1, 3 min 20 s: secondReading {"plays":false,"status":"ready"} / menu {"items":4}',
			'- run 2, 3 min 30 s, after a change of tts.ts: now otherwise: firstReading.plays false -> true, firstReading.currentTime 0 -> not 0)'
		].join('\n'));
		edit(l, '/p/src/tts.ts');
		edit(l, '/p/ui/check.mjs');
		// (a time or a size is another one in each run)
		assert.match(run(l, plays(true, false, 1.31), 20, `ONLY=second ${CHECK}`)!, /\n- run 3, check\.mjs \(ONLY=second\), 20 s, after a change of tts\.ts, check\.mjs: the same 4 values as before\)$/);
	});

	test('nothing for a quick check, a build, a look at whether it can be read, one that goes on, or another check', () => {
		const l = new LongChecks();
		const twice = (text: string, seconds: number, command?: string) => [run(l, text, seconds, command), run(l, text, seconds, command)].map(t => !!t);
		assert.deepStrictEqual([
			twice(plays(true, true, 1), 12), twice(printed('done'), 60, 'npm run compile'), twice(printed(''), 0.3, 'node --check ui/other.mjs'),
			twice(JSON.stringify({ success: true, background_id: 'bg1', status: 'running' }), 60, 'node ui/server.mjs')
		], Array(4).fill([false, false]));
		assert.strictEqual(run(l, plays(true, true, 1), 60, 'node ui/other.mjs'), undefined);
	});

	test('it stays short: the last six runs, each in one line', () => {
		const l = new LongChecks();
		const all = Array.from({ length: 12 }, (_, i) => { edit(l, `/p/${'x'.repeat(60)}${i}.ts`); return run(l, failsAt(...Array.from({ length: 30 }, (_, k) => `step ${'y'.repeat(200)} ${String.fromCharCode(97 + k % 26)}`)), 100); });
		assert.deepStrictEqual([all.at(-1)!.split('\n').length, /^- run (\d+)/m.exec(all.at(-1)!)?.[1]], [7, '7']);
		assert.ok(all.every(t => (t?.length ?? 0) < 2400), String(all.map(t => t?.length)));
	});
});

suite('AI-83 for one repair not the whole of a check that takes long', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const values = (value: string, more = {}) => printed(`04 auto-play {"moves":${value}}\nEXIT 0`, 0, more);
	const CHECK = 'cd /p && perl -e "alarm 300; exec @ARGV" node ui/check.mjs dark > /tmp/run.log 2>&1; echo "EXIT $?"; tail -40 /tmp/run.log';
	/** At which calls it is told, with the text. */
	const parts = (calls: readonly (readonly [seconds: number, text?: string, command?: string])[]) => {
		const l = new LongChecks();
		return calls.flatMap(([seconds, text = values('false'), command = CHECK], i) => {
			const t = l.result(i + 1, 'anyagent_run_command', { command }, text, seconds * 1000, []);
			return t && t.why === undefined ? [[i + 1, t.text] as const] : [];
		});
	};
	const at = (says: readonly (readonly [number, string])[]) => says.map(([n]) => n);

	test('told after the first run, with the time it took, whatever it ended with; and again at the third, sixth, twelfth', () => {
		const all = parts(Array.from({ length: 13 }, () => [195]));
		// (the fourth and the eighth have the longer word: judge it anew, leave it)
		assert.deepStrictEqual(at(all), [1, 3, 6, 12]);
		assert.strictEqual(all[0][1], '(AnyAgent note: "check.mjs" took 3 min 15 s. Read each value it gave beside what was asked for: what it ended with does not show that. When a value is wrong, do not run all of it again while you repair that, run only the part that shows it: an option of the check, or a few lines of your own that do just this step and print its values. All of it runs once more at the end.)');
		assert.match(all[1][1], /^\(AnyAgent note: "check\.mjs" ran 3 times now, 9 min 45 s together\. While you repair one thing, run only the part that shows it: /);
		assert.ok(all.every(([, t]) => !/fail|did not pass/.test(t)), 'nobody knows here whether it did');
	});

	test('a part of it is no run of the whole, and a quick check is worth no word', () => {
		assert.deepStrictEqual(at(parts([[195], [40], [35], [60], [195], [50], [190]])), [1, 7]);
		assert.deepStrictEqual(at(parts(Array.from({ length: 20 }, () => [20]))), []);
		assert.deepStrictEqual(at(parts([[120, undefined, 'node -e "wait()"'], [90, undefined, 'sleep 90']])), [], 'what has no name is no check');
	});

	test('the same is not said twice: for the next check only its time; and the script is the check, not what reads its result', () => {
		const all = parts([[195, undefined, 'node ui/check.mjs dark > a.log; jq .steps facts.json | tee b.log'], [67, undefined, 'node ui/other.mjs'], [40, undefined, 'git commit -m x']]);
		assert.deepStrictEqual(at(all), [1, 2]);
		assert.match(all[0][1], /^\(AnyAgent note: "check\.mjs" took/);
		assert.strictEqual(all[1][1], '(AnyAgent note: "other.mjs" took 1 min 7 s. While you repair one thing, run only the part of it that shows it.)');
	});

	test('in the background: when its end is seen, once', () => {
		const l = new LongChecks();
		const goesOn = JSON.stringify({ background_id: 'bg1', command: CHECK, status: 'running in the background', stdout: '' });
		const end = values('false', { background_id: 'bg1', command: CHECK, duration_ms: 195_000 });
		const said = [[{ command: CHECK, background: true }, goesOn], [{ background_id: 'bg1' }, goesOn], [{ background_id: 'bg1' }, end], [{ background_id: 'bg1' }, end]] as const;
		assert.deepStrictEqual(said.map(([args, text], i) => !!l.result(i + 1, 'anyagent_run_command', args, text, 50, [])), [false, false, true, false]);
	});
});

suite('AI-83 all of a long check once more: asked what is to be seen from it, and sent again it always runs', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const RUN_IT = 'cd /p && APP=/p node ui/check.mjs dark 2>&1';
	const done = (seconds: number, more = {}) => printed('autoplay moves: false', 0, { duration_ms: seconds * 1000, ...more });
	type Call = readonly [command: string, seconds: number, cwd?: string] | string;
	/** Commands with their seconds, or the files an edit changes: at which of them it is asked. What is held back is not run. */
	const askedAt = (...calls: readonly Call[]) => {
		const l = new LongChecks();
		return calls.flatMap((c, i) => {
			if (typeof c === 'string') {
				l.result(i + 1, 'anyagent_edit_file', { path: c }, '{"success":true}', 20, [c]);
				return [];
			}
			const [command, seconds, cwd] = c;
			if (l.before(command, cwd) !== undefined) {
				return [i + 1];
			}
			l.result(i + 1, 'anyagent_run_command', { command, ...(cwd ? { cwd } : {}) }, done(seconds), seconds * 1000, []);
			return [];
		});
	};

	test('after a change it is not started at once; sent again it runs, and it is asked once for each whole run', () => {
		const l = new LongChecks();
		const run = (command: string, seconds: number) => l.result(1, 'anyagent_run_command', { command }, done(seconds), seconds * 1000, []);
		run(RUN_IT, 213);
		l.result(2, 'anyagent_edit_file', { path: 'a.ts' }, '{}', 20, ['a.ts']);
		assert.strictEqual(l.before(RUN_IT), [
			'Not started yet, and nothing else of this command line either: it is all of "check.mjs dark (APP=/p)" once more (run 2, 3 min 33 s the last time), after a change of a.ts. What do you want to see from it now? If it is one step, see only that: add an option to the check that runs just this step (a few lines, and from then on each try takes seconds, not 3 min 33 s), or use a short script of your own. Only when everything is repaired and all steps have to be seen, or when the step cannot run alone, send the same command again, with the reason in one line. Then it runs.',
			'(AnyAgent knows it by the script and its arguments. The line is the same as the last time. If this line is for something else than this check, just send it again.)'
		].join('\n'));
		assert.strictEqual(l.before(RUN_IT), undefined);
		// a short script it wrote itself is named the next time
		run(RUN_IT, 213);
		l.result(3, 'anyagent_write_file', { path: '/tmp/one_step.mjs' }, '{}', 20, ['/tmp/one_step.mjs']);
		run('node /tmp/one_step.mjs', 3);
		l.result(4, 'anyagent_edit_file', { path: 'a.ts' }, '{}', 20, ['a.ts']);
		assert.match(l.before(RUN_IT) ?? '', /\(run 3, 3 min 33 s the last time\)[^]*, or use a short script of your own, like "one_step\.mjs" \(3\.0 s\) before\. Only when/);
		run(RUN_IT, 213);
		l.result(4, 'anyagent_edit_file', { path: 'ui/check.mjs' }, '{}', 20, ['ui/check.mjs']);
		run(`${RUN_IT} --only autoplay`, 9);
		l.result(5, 'anyagent_edit_file', { path: 'a.ts' }, '{}', 20, ['a.ts']);
		assert.match(l.before(RUN_IT) ?? '', /like "one_step\.mjs"/, 'not the check itself');
		// the part first, more changes, and the whole at the end: that is the one that was asked about
		const one = ['node /tmp/one_step.mjs', 3] as const;
		assert.deepStrictEqual(askedAt([RUN_IT, 213], 'a.ts', [RUN_IT, 213], '/tmp/one_step.mjs', one, 'a.ts', one, [RUN_IT, 213], 'a.ts', [RUN_IT, 213]), [3, 10]);
		assert.deepStrictEqual(askedAt([RUN_IT, 213], '/tmp/one_step.mjs', 'a.ts', one, [RUN_IT, 213]), [], 'its own short script ran after the change');
		for (const [lines, seconds, asked] of [[`node -e "play(require('./src/card'))"`, 6, []], ['cd /p && python3 - <<E\nplay()\nE', 6, []], [`python3 -c "print(open('facts.json').read())"`, 1, [4]], ['grep -rn hold src', 6, [4]], ['git diff', 6, [4]]] as const) {
			assert.deepStrictEqual(askedAt([RUN_IT, 213], 'a.ts', [lines, seconds], [RUN_IT, 213]), [...asked], lines);
		}
	});

	test('nobody asks when nothing was changed, for one that takes under a minute, or for one that is quick now', () => {
		assert.deepStrictEqual(askedAt([RUN_IT, 213], [RUN_IT, 213]), []);
		assert.deepStrictEqual(askedAt([RUN_IT, 50], 'a.ts', [RUN_IT, 50]), []);
		assert.deepStrictEqual(askedAt([RUN_IT, 90], 'a.ts', [RUN_IT, 6], [RUN_IT, 6], 'a.ts', [RUN_IT, 6]), [3]);
		assert.deepStrictEqual(askedAt([RUN_IT, 90], 'a.ts', [RUN_IT, 6], 'a.ts', [RUN_IT, 6], 'a.ts', [RUN_IT, 6]), [3], 'it broke at the start: the next try is not asked about');
	});

	test('a build, an install, a server, a loop that waits and a line that does more work are no script with steps', () => {
		for (const command of ['make all', 'npm run build', 'npm install', 'npx tsc -p .', 'npm run dev', 'until curl -sf localhost:3000; do sleep 1; done', 'docker compose up -d --build', 'mvn package',
			'npx playwright test tests/menu.spec.ts', 'python -m pytest tests/test_api.py', 'node --test menu.test.mjs', 'npx eslint check.mjs', 'sleep 90; node status.mjs',
			'sed -i "" s/a/b/ a.ts && node check.mjs', 'cp b.ts a.ts && node check.mjs', 'echo "{}" > config.json && node check.mjs', 'cat > check.mjs <<E\nrun()\nE\nnode check.mjs', 'psql shop <<E\nselect 1\nE']) {
			assert.deepStrictEqual(askedAt([command, 90], 'a.ts', [command, 90]), [], command);
		}
	});

	test('with other arguments, in another folder or with something else beside it, it is another call; the same check in another line is the same', () => {
		assert.deepStrictEqual(askedAt([RUN_IT, 213], 'a.ts', ['cd /p && APP=/p node ui/check.mjs dark --only autoplay', 9]), []);
		assert.deepStrictEqual(askedAt([RUN_IT, 213], 'a.ts', ['cd /p && ONLY=autoplay APP=/p node ui/check.mjs dark', 9]), []);
		assert.deepStrictEqual(askedAt([RUN_IT, 213], 'a.ts', ['cd /p && export ONLY=autoplay; APP=/p node ui/check.mjs dark', 9]), []);
		assert.deepStrictEqual(askedAt(['cd /p/a && node test.mjs', 80], 'a.ts', ['cd /p/b && node test.mjs', 80]), []);
		assert.deepStrictEqual(askedAt(['node test.mjs', 80, '/p/a'], 'a.ts', ['node test.mjs', 80, '/p/b'], 'a.ts', ['node test.mjs', 80, '/p/a']), [5]);
		// a build in the same line: its time is taken off when it is known, and what is known of the script alone stays
		assert.deepStrictEqual(askedAt(['node quick.mjs', 2], 'a.ts', ['npm run build && node quick.mjs', 120], 'a.ts', ['npm run build && node quick.mjs', 120]), []);
		assert.deepStrictEqual(askedAt(['npm run build && node quick.mjs', 120], 'a.ts', ['npm run build && node quick.mjs', 120], ['npm run build && node quick.mjs', 120], 'a.ts', ['node quick.mjs', 2], ['node quick.mjs', 2], 'a.ts', ['npm run build && node quick.mjs', 120]), [3, 6]);
		assert.deepStrictEqual(askedAt(['npm run build', 5], ['npm run build && node check.mjs', 120], 'a.ts', ['npm run build && node check.mjs', 120]), [4]);
		assert.deepStrictEqual(askedAt(['node check.mjs', 212], 'a.ts', ['npm run build && node check.mjs', 225], ['npm run build && node check.mjs', 225], 'a.ts', ['node check.mjs', 212]), [3, 6]);
		// only a look at whether the script can be read
		for (const look of ['node --check check.mjs', 'bash -n check.mjs']) {
			assert.deepStrictEqual(askedAt(['node check.mjs', 212], 'check.mjs', [look, 1], ['node check.mjs', 212]), [4], look);
		}
		assert.deepStrictEqual(askedAt([RUN_IT, 213], 'a.ts', ['cd /p && APP=/p timeout 600 node ui/check.mjs dark > /tmp/o.txt 2>&1; echo "EXIT $?"; tail -40 /tmp/o.txt', 213]), [3]);
		const logged = 'cd /p && APP=/p node ui/check.mjs dark > /tmp/run2.log 2>&1; echo "EXIT $?" >> /tmp/run2.log';
		assert.deepStrictEqual(askedAt([logged.replaceAll('run2', 'run1'), 213], 'a.ts', [logged, 213]), [3], 'what is written behind it is what came of it');
		assert.deepStrictEqual(askedAt(['cat a.json | node check.mjs', 80], 'a.ts', ['cat b.json | node check.mjs', 80]), []);
		assert.deepStrictEqual(askedAt(['STEP=all; export STEP; node check.mjs', 80], 'a.ts', ['STEP=one; export STEP; node check.mjs', 5]), []);
		const limited = 'cd /p && perl -e "alarm 300; exec @ARGV" node ui/check.mjs dark > /tmp/run.log 2>&1; tail /tmp/run.log';
		assert.deepStrictEqual([askedAt([limited, 195], [limited, 195]), askedAt([limited, 195], 'a.ts', [limited, 195])], [[], [3]]);
	});

	test('AI-99: another place for the results is no other call: what the earlier run left is there, and nothing is at the new one yet', () => {
		const at = (n: number | string, more = '') => `cd /p && OUT=out/run-${n} node ui/check.mjs dark${more}`;
		/** `made`: what is there besides the results of the runs. 'unknown': nobody can say what is there. */
		const asked = (calls: readonly (string | readonly [command: string, seconds: number])[], made: readonly string[] | 'unknown' = []) => {
			const l = new LongChecks();
			const there = new Set(made === 'unknown' ? [] : made);
			return calls.flatMap((c, i) => {
				if (typeof c === 'string') {
					l.result(i + 1, 'anyagent_edit_file', { path: c }, '{}', 20, [c]);
					return [];
				}
				const [command, seconds] = c;
				const run = l.callIn(command, undefined)!;
				l.know(run, made === 'unknown' ? undefined : new Map(l.placesOf(run).map(p => [p, there.has(p) ? 'folder' : ''])));
				const question = l.before(command);
				if (question === undefined) {
					l.result(i + 1, 'anyagent_run_command', { command }, done(seconds), seconds * 1000, []);
					there.add(`/p/${/OUT=(\S+)/.exec(command)?.[1]}`);
				}
				return question ? [`${i + 1}: ${/\(run \d+/.exec(question)![0].slice(1)}, ${/(?:What differs|The line)[^.]*\./.exec(question)![0]}`] : [];
			});
		};
		const ELSEWHERE = 'What differs in the line: another place for its results.';
		assert.deepStrictEqual(asked([[at(1), 120], 'a.ts', [at(2), 120], [at(2), 120], 'a.ts', [at('done'), 120], [at('done'), 120], 'a.ts', [at('done'), 120]]),
			[`3: run 2, ${ELSEWHERE}`, `6: run 3, ${ELSEWHERE}`, '9: run 4, The line is the same as the last time.']);
		assert.deepStrictEqual(asked([[at(1), 120], 'a.ts', [`${at(2)} | tail -5`, 120]]), ['3: run 2, What differs in the line: another place for its results; behind it there is now tail -5.']);
		// (a part of it was seen first; it is quick; nothing was changed)
		assert.deepStrictEqual(asked([[at(1), 120], 'a.ts', [at(2, ' --only autoplay'), 9], [at(3), 120]]), []);
		assert.deepStrictEqual([asked([[at(1), 20], 'a.ts', [at(2), 20]]), asked([[at(1), 120], [at(2), 120]])], [[], []]);
		// what stands there is there already: it is what the check reads. And so nobody knows it when nobody can look
		assert.deepStrictEqual([asked([[at(1), 120], 'a.ts', [at(2), 120]], ['/p/out/run-2']), asked([[at(1), 120], 'a.ts', [at(2), 120]], 'unknown')], [[], []]);
		// more than the place is different, or it is no place of the same folder
		for (const other of [at(2, ' --step 2'), at(2).replace('check.mjs', 'other.mjs'), at(2).replace('dark', 'light'), at(2).replace('out/', 'old/'), at(2).replace('OUT=', 'IN='), at(2).replace('/p', '/q')]) {
			assert.deepStrictEqual(asked([[at(1), 120], 'a.ts', [other, 120]], ['/p/ui/check.mjs']), [], other);
		}
	});

	test('AI-99: after "Continue" the newest of the earlier runs counts', () => {
		const l = new LongChecks();
		const at = (n: number) => `cd /p && OUT=out/run-${n} node ui/check.mjs`;
		l.goesOn([1, 2].map(n => ({ tool: 'anyagent_run_command', target: at(n), state: 'ok', ms: 120_000 })));
		assert.deepStrictEqual(l.placesOf(l.callIn(at(3), undefined)!), ['/p/out/run-2', '/p/out/run-3']);
	});

	test('the part of the check may run as often as it is needed, and after it the whole', () => {
		const part = [`${RUN_IT} --only autoplay`, 70] as const;
		assert.deepStrictEqual(askedAt([RUN_IT, 213], 'a.ts', part, 'a.ts', part, 'a.ts', part, [RUN_IT, 213]), []);
		assert.deepStrictEqual(askedAt([RUN_IT, 213], part, 'a.ts', [RUN_IT, 213]), [4]);
	});

	test('sent again it always runs, also when that was so the last time; after the next change it is asked again', () => {
		const whole = [RUN_IT, 213] as const;
		const again = ['a.ts', whole, whole, whole] as const;
		assert.deepStrictEqual(askedAt(whole, 'ui/check.mjs', whole, whole, ...again, ...again), [3, 6, 10]);
		// neither to wait for a run nor the tests that ran before anyway are a look at the step
		for (const no of ['sleep 5; node -e "read()"', 'node --test ui/check.test.mjs', 'npm test', 'tail -5 /tmp/run.log']) {
			assert.deepStrictEqual(askedAt(whole, 'a.ts', 'ui/check.test.mjs', [no, 6], whole), [5], no);
		}
		// (a file that was only looked at is no script of its own)
		assert.deepStrictEqual(askedAt(whole, 'src/a.ts', ['npx eslint src/a.ts', 4], whole), [4]);
	});

	test('only when all the rest of the line is known as harmless; what it does not know runs without a word', () => {
		const CHECK = 'node ui/check.mjs dark';
		const read = `python3 -c "\nimport json\nd=json.load(open('results/facts.json'))\nfor x in d['savedRuns']: print(x['written'], x['timeMovesForward'])\n"`;
		const asked = (line: string) => askedAt([line, 220], 'a.ts', [line, 220]).length === 1;
		for (const line of [
			`cd /p && ${CHECK}`, `export APP=/p; ${CHECK} | tail -3`, `set -o pipefail; ${CHECK} 2>&1 | tee /tmp/run.log | tail -20`, `${CHECK} > /tmp/a.log 2>&1; echo "EXIT $?" >> /tmp/a.log; tail -4 /tmp/a.log`,
			`npm run -s build && ${CHECK}`, `npx tsc --noEmit -p . > /tmp/types.txt; ${CHECK}`, `make && ${CHECK}`, `npx eslint ui/check.mjs && ${CHECK}`, `node --check ui/check.mjs && echo OK && ${CHECK}`, `python3 -m py_compile a.py && ${CHECK}`,
			`${CHECK}; ${read}`, `${CHECK}; python3 - <<'E'\nimport json, re\nprint(json.load(open("facts.json"))["a"])\nE`, `${CHECK} | python3 -m json.tool`, `${CHECK}; node -e 'const f=require("fs");console.log(JSON.parse(f.readFileSync("facts.json","utf8")).a)'`,
			`${CHECK}; jq .a facts.json; git diff --stat; ls out; awk '{print $1}' /tmp/a.log; pgrep -fl check; exit $?`, `source .venv/bin/activate && ${CHECK}`, `${CHECK}; node ui/check.mjs light`, `(cd /p && ${CHECK})`
		]) {
			assert.ok(asked(line), line);
		}
		for (const line of [
			`node seed.mjs && ${CHECK}`, `${CHECK}; node report.mjs`, `node --test a.test.mjs; ${CHECK}`, `npm test && ${CHECK}`, `npm install && ${CHECK}`, `npm run dev & ${CHECK}`, `${CHECK} & echo started`, `sleep 5; ${CHECK}`,
			`cp b.json a.json && ${CHECK}`, `rm -rf results && ${CHECK}`, `mkdir -p out; ${CHECK}`, `echo '{}' > config.json && ${CHECK}`, `echo '{}' | tee config.json; ${CHECK}`, `${CHECK}; echo done >> notes.md`, `grep a b > c.txt; ${CHECK}`,
			`curl -s localhost:3000/reset; ${CHECK}`, `docker compose restart; ${CHECK}`, `${CHECK} && git commit -am done`, `for t in dark light; do node ui/check.mjs $t; done`, `node ui/check.mjs $(cat which.txt)`, `source ./settings.sh && ${CHECK}`, `npx eslint --fix ui && ${CHECK}`,
			`python3 -c "open('a.json','w').write('{}')"; ${CHECK}`, `python3 - <<'E'\nimport subprocess\nsubprocess.run(['x'])\nE\n${CHECK}`, `${CHECK}; python3 -c "import os; os.remove('a')"`, `${CHECK}; node -e 'require("./reset.js")'`, `${CHECK}; node -e 'fetch("http://localhost/reset")'`
		]) {
			assert.ok(!asked(line), line);
		}
		// one of them ran the check too: nobody can say how much of it was seen, so there is no question before the next run
		assert.deepStrictEqual(askedAt([CHECK, 220], 'a.ts', [`npm test; ${CHECK}`, 230], [CHECK, 220], 'a.ts', [CHECK, 220]), [6]);
	});

	test('it says what differs in the line, and what was changed as work: not what the check wrote itself', () => {
		const l = new LongChecks();
		const run = (command: string, changed: readonly string[] = []) => l.result(1, 'anyagent_run_command', { command }, done(213), 213_000, changed);
		run('cd /p && node ui/check.mjs dark 2>&1 | tail -20; cat out/facts.json', ['/p/out/facts.json', '/p/out/1.png']);
		['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'].forEach(path => l.result(2, 'anyagent_edit_file', { path }, '{}', 20, [path]));
		l.result(3, 'anyagent_run_command', { command: 'touch out/facts.json' }, printed('', 0, { duration_ms: 5 }), 5, ['/p/out/facts.json']);
		assert.match(l.before(`cd /p && npm run build && node ui/check.mjs dark 2>&1 | tail -5; cat out/facts.json`) ?? '', /after a change of a\.ts, b\.ts, c\.ts, d\.ts and 1 more\. [^]*What differs in the line: before it there is now npm run build; behind it there is now tail -5; behind it there is no more tail -20\. If this line/);
	});

	test('the same check in ever new lines, as in a real run: asked about at each whole run after a change', () => {
		const RUN = 'APP=/p node ui/check.mjs dark 2>&1';
		const BUILD = 'npm run build 2>&1 | tail -1';
		const lines = [
			`cd /p && ${RUN} | tail -20`,
			`cd /p && ${BUILD} && ${RUN} | tail -6`,
			`cd /p && node --check ui/check.mjs && echo OK && ${RUN} | tail -3`,
			`cd /p && ${BUILD} && ${RUN} | tail -3; grep -c "drawn" results/console.log; grep "drawn" results/console.log | tail -12`,
			`cd /p && ${BUILD} && npm run types 2>&1 | grep -cE "error TS"; node --test out/a.test.js 2>&1 | grep -E "^. (pass|fail)"; ${RUN} | tail -2; echo ---; grep -E "row (draw|load)" results/console.log | tail -25`,
			`cd /p && ${RUN} | tail -2; python3 -c "\nimport json\nd=json.load(open('results/facts.json'))\nfor x in d['samples']: print(x['t'])\n"`,
			`cd /p && ${RUN} > /tmp/run.log 2>&1; echo "EXIT $?" >> /tmp/run.log; python3 - <<'E'\nprint(open('results/facts.json').read())\nE`
		];
		// (the fifth one runs the unit tests too: that is more than the check, so it runs without a question)
		for (const first of lines) {
			const calls = lines.flatMap((line): Call[] => ['ui/check.mjs', 'a.ts', [line, 220], [line, 220]]);
			assert.deepStrictEqual(askedAt([first, 220], ...calls).map(no => Math.floor((no - 2) / 4)), first === lines[4] ? [1, 2, 3, 5, 6] : [0, 1, 2, 3, 5, 6], first);
		}
	});

	test('Continue: what ran before is known, and how long it took', () => {
		const command = (state: string, ms?: number) => ({ tool: 'anyagent_run_command', target: RUN_IT, state, ...(ms !== undefined ? { ms } : {}) });
		const edit = (path: string) => ({ tool: 'anyagent_edit_file', target: path, state: 'ok', ms: 20, changed: [path] });
		const ran = [command('running'), command('ok', 213_000)];
		const goesOn = (...earlier: { tool: string; target: string; state: string; ms?: number; changed?: string[] }[]) => { const l = new LongChecks(); l.goesOn(earlier); return l; };
		assert.strictEqual(goesOn(...ran).before(RUN_IT), undefined, 'nothing was changed');
		assert.match(goesOn(...ran, edit('a.ts')).before(RUN_IT) ?? '', /^Not started yet[^]*\(run 2, 3 min 33 s the last time\), after a change of a\.ts\./);
		assert.match(goesOn(...ran, edit('ui/check.mjs'), command('blocked'), ...ran, edit('a.ts')).before(RUN_IT) ?? '', /\(run 3, /);
		assert.strictEqual(goesOn(command('running'), command('failed')).before(RUN_IT), undefined, 'it was stopped: nobody knows how long it takes');
	});

	test('the first run after a repair, then the third: the advice to look for the cause first, with the numbers', () => {
		const l = new LongChecks();
		const run = (command = RUN_IT, seconds = 213) => l.result(1, 'anyagent_run_command', { command }, done(seconds), seconds * 1000, [])?.text ?? '';
		const edit = (path: string) => l.result(2, 'anyagent_edit_file', { path }, '{}', 20, [path]);
		assert.match(run(), /Read each value it gave/);
		edit('ui/check.mjs');
		assert.strictEqual(run(), '', 'only the check was changed');
		edit('a.ts');
		assert.strictEqual(run(`${RUN_IT} --only autoplay`, 20), '(AnyAgent note: "check.mjs" ran again after a repair now, 7 min 26 s together, the last time after a change of a.ts. If what you repaired is still wrong, it is strongly advised to look for the cause before the next repair: let just this step print, in their order, the events, the values before and after them, and every error, also those that the code catches and drops. The fact that shows the cause says what to repair.)');
		assert.strictEqual(run(`${RUN_IT} --only autoplay`, 20), '', 'nothing was changed since');
		edit('a.ts');
		assert.doesNotMatch(run(), /after a repair/);
		edit('b.ts');
		assert.match(run(), /ran 3 times after a repair now, .* after a change of b\.ts\./);
		// quick checks are no matter
		const quick = new LongChecks();
		for (let i = 0; i < 5; i++) {
			assert.strictEqual(quick.result(1, 'anyagent_run_command', { command: 'npm test' }, done(12), 12_000, []), undefined);
			quick.result(2, 'anyagent_edit_file', { path: 'a.ts' }, '{}', 20, ['a.ts']);
		}
	});

	test('in the background: what was changed while it ran counts too, but not what it wrote itself; one that was ended from outside is no run', () => {
		const START = `${RUN_IT} --facts out/facts.json`;
		const l = new LongChecks();
		const goesOn = (id: string) => JSON.stringify({ background_id: id, command: START, status: 'running in the background', stdout: '' });
		const run = (args: Record<string, unknown>, text: string, changed: readonly string[] = []) => l.result(1, 'anyagent_run_command', args, text, 50, changed);
		const edit = () => l.result(2, 'anyagent_edit_file', { path: 'a.ts' }, '{}', 20, ['a.ts']);
		run({ command: START, background: true, cwd: '/p' }, goesOn('bg1'));
		assert.strictEqual(l.before(START, '/p'), undefined, 'how long it takes is not known yet');
		run({ background_id: 'bg1' }, goesOn('bg1'), ['shots/1.png']);
		run({ background_id: 'bg1' }, done(213, { background_id: 'bg1', command: START }), ['shots/2.png', 'out/facts.json']);
		assert.strictEqual(l.before(START, '/p'), undefined, 'the results it wrote are no change of the work');
		run({ command: START, background: true, cwd: '/p' }, goesOn('bg2'));
		edit();
		run({ background_id: 'bg2' }, done(213, { background_id: 'bg2', command: START }));
		assert.match(l.before(START, '/p') ?? '', /^Not started yet[^]*\(run 3, /);

		for (const [exit, status] of [[143, 'failed with exit code 143'], [1, 'stopped as you asked'], [1, 'stopped after the time limit of 300 s']] as const) {
			const server = new LongChecks();
			const ended = printed('', exit, { command: 'node server.mjs', status, duration_ms: 300_000 });
			const note = server.result(1, 'anyagent_run_command', { command: 'node server.mjs' }, ended, 300_000, []);
			server.result(2, 'anyagent_edit_file', { path: 'a.ts' }, '{}', 20, ['a.ts']);
			assert.deepStrictEqual([!!note, server.before('node server.mjs')], [status !== 'stopped as you asked', undefined], status);
		}
	});

	test('AI-85: whether something runs in a line, or it only looks', () => {
		const runs = ['node check.mjs --all', 'npm test', 'npx mocha out/a.test.js', 'cd /p && python3 app.py add 3', 'python3 -c "import app; print(app.total(3))"', 'bash check.sh 2>&1 | tail -5', 'make && ./prog < in.txt', 'OLD=1 node src/cli.js list', 'node check.mjs > /tmp/out.txt; cat /tmp/out.txt', 'node --test test/a.test.js | grep pass', 'X=$(node src/cli.js list); echo "case 1.1: $X"', 'for i in 1 2; do node a.js $i; done', 'if node a.js; then echo yes; fi'];
		const looks = ['cat facts.json', 'grep -n "paused" report.md | head', 'cd /p && ls -la shots', 'git diff --stat', 'git show HEAD:a.ts', 'jq .held facts.json', 'sed -n 1,20p a.ts', 'echo "case 1.1: red"', 'printf "%s" "$ANSWER" | grep -c done', 'cat facts.json > /tmp/kept.json', 'cp facts.json /tmp/x; sleep 1; cat /tmp/x', 'X=$(cat facts.json); echo "$X"', 'for f in *.json; do cat $f; done', 'python3 -c "import json; print(json.load(open(\'facts.json\'))[\'held\'])"'];
		assert.deepStrictEqual([runs.filter(c => !runsSomething(c)), looks.filter(c => runsSomething(c))], [[], []]);
	});
});
