/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { formatCommandResult } from '../../common/codingTools.js';
import { MAX_CAUSE_REFUSALS } from '../../common/goalProgress.js';
import { entryText, IntentTracker, mapIntentResume, readIntentResume, stripStepFields } from '../../common/intentPlan.js';
import { expectsFailure, failureIn, plainErrorLine, readRunCommand } from '../../common/sameFailure.js';
import { CRASHED_CHECKS } from './fixtures/crashedChecks269.js';

suite('CI-269 the same failure in the results, counted by code', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const RUN = 'anyagent_run_command';
	const READ = 'anyagent_read_file';
	const EDIT = 'anyagent_edit_file';
	const CRASH = 'FAILED Error: page.evaluate: Target crashed';
	const CLOSED = 'Error: page.evaluate: Target page, context or browser has been closed';

	/** A tracker and short ways to make steps. `said`: the agent's check, given with the next call. */
	function newRun(tracker?: IntentTracker) {
		const t = tracker ?? new IntentTracker({ items: [1, 2, 3].map(n => ({ title: `Item ${n}`, doneWhen: 'it works', output: 'change' as const })), order: [1, 2, 3] }, undefined, false, true);
		let turn = 0;
		let said = 'met';
		const notes: string[] = [];
		const step = (tool: string, args: Record<string, unknown>, text: string, o: { said?: string; expect?: string; decision?: string; item?: number; more?: Record<string, unknown> } = {}) => {
			turn++;
			const fields = stripStepFields({ step_why: 'Because', step_expect: o.expect ?? 'the page is drawn', last_result: `${said}: seen`, last_progress: 'most: nearly there', last_decision: o.decision ?? 'continue: go on', ...(o.item ? { plan_item: o.item } : {}), ...o.more }).fields;
			const gate = t.gate(fields, turn, tool, false, args);
			if (gate.run) {
				t.onResult(t.onCall(tool, fields, turn, args), 'ok', text, tool === EDIT ? { changed: [String(args.path)], files: [String(args.path)] } : undefined);
				said = o.said ?? 'partly';
			}
			const note = t.stepNote(turn, false) ?? '';
			notes.push(...note.split(/\n(?=SAME FAILURE|STOP)/).filter(n => /^(SAME FAILURE|STOP)/.test(n)));
			return gate;
		};
		const run = (command: string, stdout: string, exit = 0, o: Parameters<typeof step>[3] & { timedOut?: boolean; json?: object; args?: object } = {}) =>
			step(RUN, { command, ...o.args }, JSON.stringify({ ...formatCommandResult({ exitCode: exit, stdout, stderr: '', durationMs: 5, timedOut: !!o.timedOut }, command, '/proj', 300), ...o.json }), o);
		const edit = (path: string, o: Parameters<typeof step>[3] = {}) => step(EDIT, { path }, '{"success":true}', { said: 'met', ...o });
		const read = (path: string, text = 'text', o: Parameters<typeof step>[3] = {}) => step(READ, { path }, JSON.stringify({ success: true, path, content: text }), { said: 'met', ...o });
		return { t, step, run, edit, read, notes, count: () => (t.timeline.goals ?? []).flatMap(g => g.failures ?? []).map(f => `${f.kind} ${f.times}`), steps: () => t.timeline.entries.filter(e => e.k === 'step').length };
	}
	type R = ReturnType<typeof newRun>;
	const crash = (r: R, n: number, o: Parameters<R['run']>[3] = {}) => { for (let i = 0; i < n; i++) { r.run('node check.mjs 2>&1 | tail -5', i % 2 ? CLOSED : CRASH, 0, o); } };

	// ----- the real run -----

	test('REPLAY of the real run (steps 37 to 49): reminded with the result of step 44, stopped at step 48, step 49 is not run', () => {
		const r = newRun();
		// the recorded numbers
		for (let i = 1; i < CRASHED_CHECKS[0].no; i++) {
			r.read('a.ts');
		}
		const told: [number, string][] = [];
		for (const s of CRASHED_CHECKS) {
			const before = r.notes.length;
			const gate = r.step(s.tool, s.args, JSON.stringify(s.result, undefined, 2), { said: s.said, expect: s.expect, item: s.item });
			told.push(...r.notes.slice(before).map((n): [number, string] => [s.no, n]));
			assert.strictEqual(gate.run, s.no !== 49, `step ${s.no}`);
			if (!gate.run) {
				assert.strictEqual(gate.message, 'Not run: the same failure came 3 times (Error: page.evaluate: Target page, context or browser has been closed), and its cause is not known yet. First run or read one small thing that shows it (a change or this check only for that: last_decision "diagnose: <what it will show>"), then send last_decision "cause: <the cause>, shown by step <n>" with this call.');
			}
		}
		const facts = 'Step 40: Error: page.evaluate: Target crashed\nStep 44: Error: page.evaluate: Target page, context or browser has been closed\nChanged since the first time: only_check.mjs (only the check itself).';
		assert.deepStrictEqual(told.map(x => x[0]), [44, 48]);
		assert.strictEqual(told[0][1], `SAME FAILURE, 2 times (steps 40 and 44): a program crashed or was closed.\n${facts}`);
		assert.ok(told[1][1].startsWith(`STOP: FIND THE CAUSE FIRST. The same failure came 3 times (steps 40, 44 and 48): a program crashed or was closed.\n${facts}\nBefore the next change or the next run of this check, run or read one small thing`));
		assert.deepStrictEqual(r.t.timeline.entries.filter(e => e.k === 'replan').map(e => entryText(r.t.timeline, e)), [
			'The same failure came again: Error: page.evaluate: Target page, context or browser has been closed (2 times)',
			'The same failure keeps coming, so its cause comes first: Error: page.evaluate: Target page, context or browser has been closed (3 times)'
		]);
	});

	// ----- what does not start the count again -----

	test('the agent\'s rating, a rename, another item and back, a copied or rewritten script do not start the count again', () => {
		const ways: Record<string, (r: R) => void> = {
			'rated met': r => crash(r, 1, { said: 'met' }),
			'another item and back': r => { r.edit('notes.ts', { item: 2 }); r.run('npm test', '5 passing', 0, { item: 2, said: 'met' }); r.run('node check.mjs 2>&1 | tail', CRASH, 0, { item: 1 }); },
			'split and renamed': r => { r.edit('check.mjs', { decision: 'split: Make it start | Draw it' }); crash(r, 1); },
			'copied': r => { r.run('cp check.mjs try2.mjs', ''); r.run('node try2.mjs; echo done', CLOSED); },
			'written anew': r => { r.edit('other.mjs'); r.run('node other.mjs > /tmp/o.txt 2>&1; cat /tmp/o.txt', CRASH); },
			'another crash of the same program': r => { r.run('npm run e2e', 'Segmentation fault: 11', 139); },
			'the code was changed without a cause': r => { r.edit('src/view.ts'); crash(r, 1); }
		};
		for (const [name, way] of Object.entries(ways)) {
			const r = newRun();
			crash(r, 1);
			r.edit('check.mjs');
			crash(r, 1);
			assert.strictEqual(r.notes.length, 1, name);
			way(r);
			assert.deepStrictEqual(r.count(), ['crash 3'], name);
			assert.match(r.notes[1], /^STOP: FIND THE CAUSE FIRST\. The same failure came 3 times/, name);
			assert.ok(!r.edit('check.mjs', { item: 1 }).run, name);
		}
	});

	test('a check that says "nearer" and Continue keep the count; the same crash in another item goes on with it', () => {
		const r = newRun();
		crash(r, 3);
		const due = r.t.checkDue();
		if (due) {
			r.t.applyCheck(due, { steps: [], nearer: { yes: true, step: due.to } });
		}
		assert.ok(!r.edit('check.mjs').run);
		const saved = readIntentResume(JSON.parse(JSON.stringify(mapIntentResume(r.t.resumeState(1)!, x => x.replace('evaluate', '***')))))!;
		const t2 = new IntentTracker(saved, undefined, false, true);
		t2.restore(saved);
		assert.match(t2.goalsBlock(), /Same failure 3 times \(in an earlier round\): Error: page\.\*\*\*: Target crashed\nSTOP: FIND THE CAUSE FIRST\. The same failure came 3 times \(in an earlier round\)/);
		const r2 = newRun(t2);
		r2.read('a.ts');
		assert.ok(!r2.edit('check.mjs').run);

		const r3 = newRun();
		crash(r3, 2);
		r3.run('node review.mjs | tail', CRASH, 0, { item: 2 });
		assert.deepStrictEqual(r3.count(), ['crash 3']);
		assert.ok(!r3.edit('review.mjs', { item: 2 }).run);
	});

	// ----- what ends it -----

	test('a check that gives what it should ends the count; when that "met" turns out wrong, the count is back', () => {
		const r = newRun();
		crash(r, 2);
		r.edit('src/view.ts');
		r.run('node check.mjs | tail', 'pages 5, canvases 5', 0, { said: 'met' });
		const no = r.steps();
		r.read('a.ts');
		assert.deepStrictEqual(r.count(), []);
		const due = r.t.checkDue()!;
		r.t.applyCheck(due, { steps: [{ step: no, check: 'not', why: 'no page is drawn' }], nearer: { yes: false } });
		assert.deepStrictEqual(r.count(), ['crash 2']);
		// "it ran, but the counts are missing" ends nothing; nor does another command that passes
		const r2 = newRun();
		crash(r2, 2);
		r2.run('node check.mjs | tail', 'no counts', 0, { said: 'partly' });
		r2.run('npm run compile', 'Finished', 0, { said: 'met' });
		r2.read('a.ts');
		assert.deepStrictEqual(r2.count(), ['crash 2']);
	});

	test('a cause shown by a step, then a change of something else than the check, ends the count; a change of the check does not', () => {
		const r = newRun();
		crash(r, 3);
		assert.ok(!r.run('node check.mjs | tail', CRASH).run, 'the same check waits');
		assert.ok(r.run('grep -n render src/view.ts', '12: this.render()', 0, { said: 'met' }).run, 'a look does not');
		const at = r.steps();
		assert.ok(r.edit('check.mjs', { decision: `cause: render calls itself without end, shown by step ${at}` }).run);
		assert.deepStrictEqual(r.count(), ['crash 3'], 'only the check was changed');
		assert.ok(r.edit('src/view.ts').run);
		assert.deepStrictEqual(r.count(), []);
		assert.match(r.t.timeline.goals![0].causes[0], /render calls itself without end \(step \d+\)/);
		// found before it was asked for
		const r2 = newRun();
		crash(r2, 2);
		r2.read('src/view.ts');
		r2.edit('src/view.ts', { decision: `cause: render calls itself, shown by step ${r2.steps()}` });
		assert.deepStrictEqual(r2.count(), []);
		// a cause without the step that shows it is only said
		const r3 = newRun();
		crash(r3, 2);
		r3.edit('src/view.ts', { decision: 'cause: maybe the memory' });
		assert.deepStrictEqual(r3.count(), ['crash 2']);
	});

	test('the check may run to find the cause ("diagnose"); an agent that never looks gets another strategy, it is never locked', () => {
		const r = newRun();
		crash(r, 3);
		assert.ok(r.run('node check.mjs | tail', CRASH, 0, { decision: 'diagnose: whether it crashes without the PDF' }).run);
		assert.strictEqual(r.notes.length, 2, 'not told again');
		const r2 = newRun();
		crash(r2, 3);
		assert.deepStrictEqual(Array.from({ length: MAX_CAUSE_REFUSALS }, () => r2.edit('check.mjs').run), [false, false, true]);
		assert.strictEqual(r2.t.applyCheck(r2.t.checkDue()!, { steps: [], nearer: { yes: false } })?.trigger, 'the same failure came 3 times, and its cause was not looked for');
	});

	// ----- the other kinds -----

	test('the same error, a time limit, killed: counted; what the programs used is named without the guess', () => {
		const r = newRun();
		for (let i = 0; i < 3; i++) {
			r.run('node build.mjs', `at 12:0${i}:33\n/tmp/x${i}/build.mjs:${i + 3}\nTypeError: cannot read "size" of undefined (took ${i + 2} ms)`, 1);
		}
		r.read('a.ts');
		assert.deepStrictEqual(r.count(), ['message 3']);
		assert.match(r.notes[0], /^SAME FAILURE, 2 times \(steps 1 and 2\): the same error\.\nStep 1: TypeError: cannot read "size" of undefined \(took 2 ms\)[\s\S]*No file was changed since the first time\.$/);
		assert.ok(!r.edit('src/a.ts').run);
		const r2 = newRun();
		r2.run('npm test', '', 124, { timedOut: true });
		r2.run('npm test', '', 124, { timedOut: true });
		assert.match(r2.notes[0], /the check was stopped at its time limit\.\nStep 1: stopped after its time limit/);
		const r3 = newRun();
		const resources = 'The program was ended by the signal SIGKILL (it was ended by force); AnyAgent did not send it. What its programs used: pid 7 (App Helper): 5.1 GB of memory (32% of this computer\'s 16.0 GB), growing by about 120 MB per second. Memory that only grows, or cores that stay busy, are often an endless loop: look for one before you run it again.';
		r3.run('node a.mjs', '', 137, { json: { resources } });
		r3.run('node a.mjs', '', 137, { json: { resources } });
		assert.match(r3.notes[0], /ended by force or ran out of memory[\s\S]*Measured: .*5\.1 GB of memory.*120 MB per second\.$/);
		assert.doesNotMatch(r3.notes[0], /endless loop/);
	});

	// ----- healthy runs stay free -----

	const HEALTHY: Record<string, (r: R) => void> = {
		'edit and compile, the errors change': r => ['a.ts(3,4): error TS2304: Cannot find name \'x\'.', 'a.ts(9,4): error TS2339: Property \'y\' does not exist.', 'b.ts(1,1): error TS2554: Expected 2 arguments, but got 1.', 'b.ts(1,1): error TS2554: Expected 3 arguments, but got 1.'].forEach(e => { r.edit('src/a.ts'); r.run('npx tsc -p . | tail -5', e); }),
		'a test suite, other tests fail each time': r => ['login', 'logout', 'search', 'export'].forEach(n => { r.edit('src/a.ts'); r.run('npm test', `12 passing\n1 failing\n1) ${n} works:\nAssertionError: expected true to equal false`, 1); }),
		'fewer failures each time': r => [5, 4, 3, 2].forEach(n => { r.edit('src/a.ts'); r.run('npm test', `${n} failing\nAssertionError: expected the total`, 1); }),
		'searches without a hit': r => ['a', 'b', 'c', 'd'].forEach(p => r.run(`grep -rn "${p} error" src/`, '', 1)),
		'waiting for a background command': r => {
			r.run('node long.mjs', '', 0, { args: { background: true }, json: { background_id: 'bg1', exit_code: undefined, status: 'running in the background' } });
			for (let i = 0; i < 5; i++) {
				r.step(RUN, { background_id: 'bg1', wait_sec: 60 }, JSON.stringify({ success: true, background_id: 'bg1', status: 'running in the background', stdout: 'still at it, 0 errors', stderr: '' }));
			}
		},
		'one crash, its output read again and again': r => {
			r.run('node check.mjs > /tmp/out.txt 2>&1; tail -3 /tmp/out.txt', CRASH);
			for (let i = 0; i < 4; i++) { r.run('cat /tmp/out.txt | head -20', CRASH); r.read('/tmp/out.txt', CRASH); r.run(`grep -n "crash" /proj/old/console.log`, CRASH); }
		},
		'a test that should fail': r => { for (let i = 0; i < 4; i++) { r.run('npm test -- red', '1 failing\nError: not implemented', 1, { expect: 'the new test fails with "not implemented"' }); } },
		'known failures the agent accounts for': r => { for (let i = 0; i < 4; i++) { r.edit(`src/${i}.ts`); r.run('npm test', '80 passing\n2 failing\nError: no network in this test', 1, { said: 'met', expect: 'only the 2 known ones' }); } },
		'tests about crashes that pass': r => { for (let i = 0; i < 4; i++) { r.run('npm test | tail', '✓ shows an error: the page crashed\nError: Target closed (as wanted)\n12 passing'); } },
		'errors in the log of every start, exit code 0': r => { for (let i = 0; i < 4; i++) { r.run('node start.mjs', '[error] Error: Activating extension \'auth\' failed\nready'); } },
		'other files are missing each time': r => ['a.json', 'b.json', 'c.json'].forEach(f => r.run('node load.mjs', `Error: ENOENT: no such file, open '/proj/data/${f}'`, 1)),
		'slips in small scripts of its own': r => [1, 2, 3].forEach(n => { r.edit(`t${n}.py`); r.run(`python3 t${n}.py`, `  File "t${n}.py", line ${n}\nSyntaxError: invalid syntax`, 1); }),
		'a time limit of different commands': r => ['npm run build', 'npm test', 'node e2e.mjs'].forEach(c => r.run(c, '', 124, { timedOut: true })),
		'a crash in each of two items, of other programs': r => { r.run('./parser a.txt', 'Segmentation fault: 11', 139, { item: 1 }); r.run('node ui.mjs | tail', CRASH, 0, { item: 2 }); },
		'calls that were not started, or stopped by the user': r => { for (let i = 0; i < 4; i++) { r.step(RUN, { command: 'npm test' }, '{"success":false,"error":"Not started: the time limit of 60 s is likely too short."}'); r.run('npm test', '', 143, { json: { status: 'stopped by the user (Stop)' } }); } },
		'fixed after one crash, then an unrelated one much later': r => { crash(r, 1); r.edit('src/view.ts'); r.run('node check.mjs | tail', 'pages 5', 0, { said: 'met' }); r.edit('src/b.ts'); crash(r, 1); }
	};
	for (const [name, go] of Object.entries(HEALTHY)) {
		test(`stays free: ${name}`, () => {
			const r = newRun();
			go(r);
			r.read('z.ts');
			assert.deepStrictEqual(r.notes, []);
			assert.ok(r.edit('src/last.ts').run);
			assert.ok(r.t.timeline.entries.every(e => e.k !== 'replan'));
		});
	}

	// ----- the parts -----

	test('what a command runs, the failure in an output, and what a step expected', () => {
		assert.deepStrictEqual(readRunCommand('cd /p && export PATH="/x:$PATH" && APP=/p/q timeout 60 node --trace a/check.mjs dark > /tmp/o.txt 2>&1; echo "EXIT=$?"').checks, ['check.mjs']);
		assert.deepStrictEqual(readRunCommand('sleep 200; cat /tmp/o.txt | head; pgrep -fl check; ls -la').checks, []);
		assert.deepStrictEqual(readRunCommand('npm run e2e -- --dark').checks, ['npm run e2e']);
		assert.deepStrictEqual(readRunCommand('node a.mjs > /tmp/o.txt 2>&1 | tee -a log.txt').outputs, ['/tmp/o.txt', 'log.txt']);
		assert.strictEqual(plainErrorLine('/a/b/check.mjs:12:5 Error at 2026-12-24T01:02:03Z in /tmp/x-1wCg/f after 1200 ms', ['check.mjs']), plainErrorLine('/c/check.mjs:99:1 Error at 2026-12-25T09:02:03Z in /tmp/y-88/f after 9 ms', ['check.mjs']));
		assert.notStrictEqual(plainErrorLine('expected 3 to equal 4'), plainErrorLine('expected 3 to equal 5'));
		assert.strictEqual(failureIn({ text: 'done\nEXIT=139', exit: 0, masked: true })?.kind, 'crash');
		assert.strictEqual(failureIn({ text: 'FATAL ERROR: Reached heap limit - JavaScript heap out of memory', exit: 134 })?.kind, 'killed');
		assert.strictEqual(failureIn({ text: 'Closed the browser. Closed 3 pages.', exit: 0, masked: true }), undefined);
		const none = ['FATAL undefined', 'fatal: none', 'error: null', 'errors: []', 'Error: false'].map(text => failureIn({ text: `menu 4\n${text}`, exit: 0, masked: true }));
		assert.deepStrictEqual(none, none.map(() => undefined), 'a script says so when nothing went wrong');
		assert.strictEqual(failureIn({ text: 'fatal: none of the files is there', exit: 128 })?.kind, 'message');
		assert.deepStrictEqual(['the new test fails', 'no errors', '0 errors, the page is drawn', 'whether it fails', '无 TrustedScriptURL 错误', '测试报错', 'the counts, or an error'].map(e => expectsFailure(e, 'message')), [true, false, false, false, false, true, false]);
	});
});
