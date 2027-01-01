/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICheckCommandResult, IJobHost, ISilentCheck, WhenSilent } from '../../../browser/orchestration/jobHost.js';
import { runOneAi } from '../../../browser/orchestration/oneAi.js';
import { SilentTry } from '../../../browser/orchestration/silentTry.js';
import { goesOnOf, LIST_POINTS_TOOL, NOTHING_RUNS, STILL_RUNS, STOPPED_ON_OLD, TRY_COMMAND_TOOL } from '../../../common/orchestration/oneAiText.js';
import { act, EngineBench, IScript, read, say, write } from './engineBench.js';

const attempt = (command: string, before?: boolean) => ({ name: TRY_COMMAND_TOOL, args: { command, ...(before ? { before } : {}) } });
const CHECK = 'node check.js';
const SO: ISilentCheck = { ms: 130_000, limitSec: 900, why: 'Nothing new for 2 min, neither printed nor in a file its output goes to, and its programs use almost no CPU: pid 7 (node check.js).', output: 'case 1.1: the color is red', nextMs: 240_000 };
const RIGHT = { right: [{ case: '1.1', call: 1, quote: 'case 1.1: the color is red' }] };

suite('AI-107 a command of the check that may hang', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/** The command is silent so many times in each of its runs. What it was told is in `said`. */
	async function run(look: IScript['look'], o: { readonly silent?: number; readonly changes?: boolean; /** Something has to be as before: then the old files are tried too. */ readonly asOld?: boolean; readonly over?: Partial<IJobHost> } = {}) {
		const said: string[] = [];
		const b: EngineBench = disposables.add(new EngineBench({ 'a.txt': 'blue' }, {
			bare: true, look, list: () => act({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'It is red', ...(o.asOld ? { as_before: ['The color is red'] } : { cases: ['The color is red'] }) }] } }),
			work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] }
		}, {
			runCheck: async (command: string, _sec: number, _token: unknown, whenSilent?: WhenSilent): Promise<ICheckCommandResult> => {
				said.push(`${command} on ${b.files.get('a.txt')}`);
				const changed = o.changes ? ['a.txt'] : [];
				for (let i = 0; whenSilent && i < (o.silent ?? 1); i++) {
					if (o.changes) {
						b.files.set('a.txt', 'yellow');
					}
					const goesOn = await whenSilent({ ...SO, ms: SO.ms * (i + 1) });
					said.push(goesOn ? 'wait' : 'stop');
					if (!goesOn) {
						return { exitCode: 143, output: SO.output, timedOut: true, isStopped: true, stoppedAfter: 131, ms: 131_000, changed };
					}
				}
				return { exitCode: 0, output: `${SO.output}\nall done`, ms: 300_000, changed };
			}, ...o.over
		}));
		const r = await b.run(runOneAi);
		return { b, said, answer: r.finalText };
	}
	const turns = (...of: object[]) => (_user: string, n: number) => of[Math.min(n, of.length - 1)];

	test('the check is told while it runs, with what it printed so far; it waits on, and the result counts as ever', async () => {
		const { b, said, answer } = await run(turns(act(attempt(CHECK)), act(attempt('wait')), act(attempt('wait')), RIGHT), { silent: 2 });
		assert.deepStrictEqual([said, answer], [[`${CHECK} on red`, 'wait', 'wait'], 'It is red now.']);
		assert.match(b.readBy('look', 1), /Your command still runs: 130 of at most 900 seconds are over\. Nothing new for 2 min[^\n]*pid 7 \(node check\.js\)\.\nSo far:\ncase 1\.1: the color is red\n\nIt was not stopped: you decide\. Your next call has to be try_command with exactly \{"command": "wait"\} or \{"command": "stop"\}\. These two words are no shell commands\. "wait": you get its result, or are asked again after 4 minutes without anything new\. "stop": it ends now\. What it printed so far can still show that a case is wrong\. That one is right only a whole line with its number shows then, and never one of a test or a check that has to pass: for that it has to come to its end\.\nCan it be normal [^\n]* Then wait\. Stop it when you see that it cannot come to its end\.$/);
		assert.match(b.readBy('look', 2), /Your command still runs: 260 of at most 900 seconds are over/);
		assert.match(b.readBy('look', 3), /call 1:\nexit_code: 0\ncase 1\.1: the color is red\nall done/);
		// (one try, with all of its time)
		assert.strictEqual(b.store.events.filter(e => e.e === 'look_try' && e.ms !== undefined).length, 1);
	});

	test('it stops it: as after a time limit nothing it printed shows a case to be right, and it is said why a script does not end', async () => {
		const { b, said, answer } = await run(turns(act(attempt(`${CHECK} | tail -5`)), act(attempt('stop')), RIGHT));
		assert.deepStrictEqual(said, [`${CHECK} | tail -5 on red`, 'stop']);
		assert.match(b.readBy('look', 2), /call 1:\nStopped after 131 seconds\.\ncase 1\.1: the color is red\n\(A program can have done everything and still not end/);
		assert.match(b.readBy('look', 3), /1\.1: this line of call 1 does not show it: it was stopped after 131 seconds/);
		assert.match(answer, /Not checked:\n- The color is red/);
		// (wrong is wrong)
		const wrong = await run(turns(act(attempt(CHECK)), act(attempt('stop')), { wrong: [{ case: '1.1', what: 'It is red', call: 1, quote: SO.output }] }));
		assert.match(wrong.b.readBy('T1'), /It is red/);
	});

	test('nothing else runs or is read meanwhile; the two words are commands only then', async () => {
		const { b, said } = await run(turns(act(attempt('stop')), act(attempt(CHECK), attempt('node other.js'), read('a.txt')), act(attempt('wait')), RIGHT));
		assert.ok(b.readBy('look', 1).includes(NOTHING_RUNS));
		// (what it reads last is the answer to the file it asked for)
		assert.strictEqual(b.readBy('look', 2), STILL_RUNS);
		assert.deepStrictEqual(said, [`${CHECK} on red`, 'wait']);
	});

	test('how the two words are written', () => {
		assert.deepStrictEqual(['wait', 'stop', 'STOP', '"wait"', 'echo stop', `printf 'stop\\n'`].map(goesOnOf), [true, false, false, true, false, false]);
		assert.deepStrictEqual(['wait $PID', 'node stop.js', 'echo stop; ls', 'wait; ls', './stop'].map(goesOnOf), [undefined, undefined, undefined, undefined, undefined]);
	});

	test('a verdict without a word on it: it is stopped, and the check goes on', async () => {
		const { said, answer } = await run(turns(act(attempt(CHECK)), RIGHT, act(attempt('node again.js')), act(attempt('wait')), { right: [{ ...RIGHT.right[0], call: 2 }] }));
		assert.deepStrictEqual([said.slice(0, 3), answer], [[`${CHECK} on red`, 'stop', 'node again.js on red'], 'It is red now.']);
	});

	test('on the files from before the work: stopped there, it does not run on the finished work, and the work is back', async () => {
		const { b, said } = await run(turns(act(attempt(CHECK, true)), act(attempt('stop')), act(attempt(CHECK)), act(attempt('wait')), RIGHT), { asOld: true });
		assert.match(b.readBy('look', 1), /Your command still runs, on the files from before the work: 130 of/);
		assert.ok(b.readBy('look', 2).includes(`${STOPPED_ON_OLD}\nStopped after 131 seconds.\n${SO.output}`));
		assert.deepStrictEqual([said, b.files.get('a.txt')], [[`${CHECK} on blue`, 'stop', `${CHECK} on red`, 'wait'], 'red']);
	});

	test('one that took long before is not asked about again in the same try', async () => {
		// (on the old files 300 seconds: 130 seconds of silence on the finished work are as usual)
		const { b, said } = await run(turns(act(attempt(CHECK, true)), act(attempt('wait')), { right: [{ ...RIGHT.right[0] }] }), { asOld: true });
		assert.deepStrictEqual(said, [`${CHECK} on blue`, 'wait', `${CHECK} on red`, 'wait']);
		assert.match(b.readBy('look', 2), /ON THE FINISHED WORK|The same output/i);
	});

	test('a stopped command that changed the project: put back at once, no second run', async () => {
		const { b, said } = await run(turns(act(attempt(CHECK)), act(attempt('stop')), RIGHT), { changes: true });
		assert.deepStrictEqual([said, b.files.get('a.txt')], [[`${CHECK} on red`, 'stop'], 'red']);
	});

	test('the end of a try nobody waits for: every later run of it is stopped too, and a failure is no surprise', async () => {
		const t = new SilentTry<string>();
		const said: boolean[] = [];
		const one = async (whenSilent: WhenSilent) => { said.push(await whenSilent(SO)); return { exitCode: 0, output: '', ms: 1, changed: [] }; };
		const first = await t.begin(async () => { await t.run(one, true); await timeout(1); await t.run(one, false); throw new Error('no copy'); });
		assert.deepStrictEqual([first.silent?.isOld, t.isRunning, t.asked], [true, true, 1]);
		await t.end();
		assert.deepStrictEqual([said, t.isRunning, t.asked], [[false, false], false, 1]);
		await t.end();
		await assert.rejects(t.goOn(true));
	});
});
