/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { failingPlaces } from '../../../common/sameFailure.js';
import { IWorkNow, LongChecks } from '../../../common/orchestration/longChecks.js';

const MIN = 60_000;
const RUN = 'node ui/check.mjs dark > /tmp/a.log 2>&1; echo exit=$?; cat /tmp/a.log';
const printed = (stdout: string, exit = 0, more = {}) => JSON.stringify({ success: !exit, exit_code: exit, status: exit === 124 ? 'stopped after the time limit' : 'completed', ...more, stdout, stderr: '' });
const failsAt = (...names: string[]) => printed(['menu {"items":4}', ...names.map((n, i) => `${n} "ERROR TimeoutError: waited ${i}000ms"`)].join('\n'), 1);

suite('AI-68 a check that takes long fails again and again', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	/** One call after the other: what is told at each of them. */
	const told = (calls: readonly (readonly [text: string, minutes: number, changed?: readonly string[], command?: string])[], now?: () => IWorkNow) => {
		const l = new LongChecks();
		return calls.map(([text, minutes, changed = [], command = RUN], i) => l.result(i + 1, 'anyagent_run_command', { command }, text, minutes * MIN, changed, now)).map(t => t?.why && t.text);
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
		assert.match(all[7]!, /8 times in a row, [^.]*\. That took 24 minutes[^]*\nLeave it now, also when you have one more idea\. Go on with what does not need it\. When the rest is done, come back to it once\./);
	});

	test('UI-250: why it is told is the first sentence of the text, and the second time that it was told to leave it', () => {
		const l = new LongChecks();
		const why = Array.from({ length: 8 }, (_, i) => l.result(i + 1, 'anyagent_run_command', { command: RUN }, same, 3 * MIN, [])).flatMap(t => t?.why ? [[t.why, t.text.startsWith(t.why.split(';')[0])]] : []);
		assert.deepStrictEqual(why, [['"check.mjs" ran 4 times in a row, and it was not seen here that one of them passed', true], ['"check.mjs" ran 8 times in a row, and it was not seen here that one of them passed; told to leave it for now', true]]);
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
		assert.strictEqual(all[0][1], '(AnyAgent note: "check.mjs" took 3 min 15 s. Read each value it gave beside what was asked for: what it ended with does not show that. When a value is wrong, do not run all of it again while you repair that, run only the part that shows it: an option of the check, one test, or a few lines of your own that do just this step and print its values. All of it runs once more at the end.)');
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
