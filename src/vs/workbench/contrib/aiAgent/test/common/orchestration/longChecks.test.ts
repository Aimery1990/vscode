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

suite('AI-83 all of a long check once more: asked once whether one step of it is enough', () => {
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
		assert.strictEqual(l.before(RUN_IT), 'Not started yet, and nothing else of this command line either: it is the whole check once more ("check.mjs", 3 min 33 s, run 2). What do you want to see from it now? If it is one step, see only that: add an option to the check that runs just this step (a few lines, and from then on each try takes seconds, not 3 min 33 s), or use a short script of your own. Only when everything is repaired and all steps have to be seen, or when the step cannot run alone, send the same command again, with the reason in one line. Then it runs.');
		assert.strictEqual(l.before(RUN_IT), undefined);
		// a short script it wrote itself is named the next time
		run(RUN_IT, 213);
		l.result(3, 'anyagent_write_file', { path: '/tmp/one_step.mjs' }, '{}', 20, ['/tmp/one_step.mjs']);
		run('node /tmp/one_step.mjs', 3);
		l.result(4, 'anyagent_edit_file', { path: 'a.ts' }, '{}', 20, ['a.ts']);
		assert.match(l.before(RUN_IT) ?? '', /, run 3\)[^]*, or use a short script of your own, like "one_step\.mjs" \(3\.0 s\) before\. Only when/);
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
			'sed -i "" s/a/b/ a.ts && node check.mjs', 'cp b.ts a.ts && node check.mjs', 'echo "{}" > config.json && node check.mjs', 'node check.mjs && git commit -am done', 'cat > check.mjs <<E\nrun()\nE\nnode check.mjs', 'psql shop <<E\nselect 1\nE']) {
			assert.deepStrictEqual(askedAt([command, 90], 'a.ts', [command, 90]), [], command);
		}
	});

	test('with other arguments, in another folder or with something else beside it, it is another call; the same check in another line is the same', () => {
		assert.deepStrictEqual(askedAt([RUN_IT, 213], 'a.ts', ['cd /p && APP=/p node ui/check.mjs dark --only autoplay', 9]), []);
		assert.deepStrictEqual(askedAt([RUN_IT, 213], 'a.ts', ['cd /p && ONLY=autoplay APP=/p node ui/check.mjs dark', 9]), []);
		assert.deepStrictEqual(askedAt([RUN_IT, 213], 'a.ts', ['cd /p && export ONLY=autoplay; APP=/p node ui/check.mjs dark', 9]), []);
		assert.deepStrictEqual(askedAt(['cd /p/a && node test.mjs', 80], 'a.ts', ['cd /p/b && node test.mjs', 80]), []);
		assert.deepStrictEqual(askedAt(['node test.mjs', 80, '/p/a'], 'a.ts', ['node test.mjs', 80, '/p/b'], 'a.ts', ['node test.mjs', 80, '/p/a']), [5]);
		// a build in the same line: the time may be that of the build, as long as nobody knows how long that takes
		assert.deepStrictEqual(askedAt(['npm run build && node quick.mjs', 120], 'a.ts', ['node quick.mjs', 2], 'a.ts', ['npm run build && node quick.mjs', 120]), []);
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

	test('the part of the check may run as often as it is needed, and after it the whole', () => {
		const part = [`${RUN_IT} --only autoplay`, 70] as const;
		assert.deepStrictEqual(askedAt([RUN_IT, 213], 'a.ts', part, 'a.ts', part, 'a.ts', part, [RUN_IT, 213]), []);
		assert.deepStrictEqual(askedAt([RUN_IT, 213], part, 'a.ts', [RUN_IT, 213]), [4]);
	});

	test('sent again twice without a part: there is none, and it is not asked any more', () => {
		const cycle = ['a.ts', ['./build.sh', 90], ['./build.sh', 90]] as const;
		assert.deepStrictEqual(askedAt(['./build.sh', 90], ...cycle, ...cycle, ...cycle, ...cycle), [3, 6]);
		const part = ['./build.sh --only css', 4] as const;
		assert.deepStrictEqual(askedAt(['./build.sh', 90], ...cycle, 'a.ts', ['./build.sh', 90], part, 'a.ts', ['./build.sh', 90], ...cycle, ...cycle), [3, 6, 11, 14]);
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
		assert.match(l.before(START, '/p') ?? '', /^Not started yet[^]*, run 3\)/);

		for (const [exit, status] of [[143, 'failed with exit code 143'], [1, 'stopped as you asked'], [1, 'stopped after the time limit of 300 s']] as const) {
			const server = new LongChecks();
			const ended = printed('', exit, { command: 'node server.mjs', status, duration_ms: 300_000 });
			const note = server.result(1, 'anyagent_run_command', { command: 'node server.mjs' }, ended, 300_000, []);
			server.result(2, 'anyagent_edit_file', { path: 'a.ts' }, '{}', 20, ['a.ts']);
			assert.deepStrictEqual([!!note, server.before('node server.mjs')], [status !== 'stopped as you asked', undefined], status);
		}
	});
});
