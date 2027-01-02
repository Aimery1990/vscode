/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IJobHost } from '../../../browser/orchestration/jobHost.js';
import { runOneAi } from '../../../browser/orchestration/oneAi.js';
import { isOneAi, JobEvent } from '../../../common/orchestration/jobModel.js';
import { LIST_POINTS_TOOL, NO_NEED_OF_OLD, REST_NOT_READ, REST_WAS_READ, TRY_COMMAND_TOOL } from '../../../common/orchestration/oneAiText.js';
import { RUN_COMMAND_TOOL } from '../../../common/codingTools.js';
import { act, EngineBench, IScript, IWorkTurn, PRINTS, read, say, tool, write } from './engineBench.js';

const attempt = (command: string, before?: boolean) => ({ name: TRY_COMMAND_TOOL, args: { command, ...(before ? { before } : {}) } });
const wrong = (proof?: string, more = {}) => ({ wrong: [{ case: '1.1', what: 'It says green', seen: 'a.txt says: green', ...(proof ? { proof } : {}) }], ...more });
const RIGHT = { right: [{ case: '1.1', seen: 'a.txt says: red' }] };
/** AI-85: what it says when a case is right after the corrections (the bench gives each verdict such a line). */
const SHOWN = { right: [{ n: 1, quote: 'shown for 1.1' }] };
/** The old files are tried only for a case that has to be as before. */
const AS_OLD = () => act({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'Make it red', as_before: ['a.txt says red'] }] } });
/** Stands before what the AI said last. */
const UNSEEN = 'What you asked for could not be checked. The end of this answer names what.\n\n';
const command = (command: string) => ({ name: RUN_COMMAND_TOOL, args: { command } });

/** Every command takes a minute. */
async function slowly(b: EngineBench, work: () => Promise<void>): Promise<void> {
	const { now } = Date;
	let late = 0;
	Date.now = () => now() + late;
	b.meanwhile = () => { late += 60_000; };
	try {
		await work();
	} finally {
		Date.now = now;
	}
}

suite('AI-66 one AI does the whole job, another one looks at it once', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const bench = (files: Record<string, string>, script: IScript, over?: Partial<IJobHost>, earlier?: readonly JobEvent[]) => disposables.add(new EngineBench(files, script, over, earlier));

	test('nothing is wrong: one conversation, the list from the request alone, one look, done', async () => {
		const b = bench({ 'a.txt': 'blue' }, { work: { T1: [act(read('a.txt')), act(write('a.txt', 'red')), say('It is red now.')] } });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual(b.story('attempt', 'before', 'action', 'report', 'got', 'judge', 'step_state', 'req_state', 'end'), [
			'T1/S1 running', 'attempt T1/S1#1 first', 'read_file ok', 'kept for T1/S1#1', 'write_file ok', 'report text', 'T1/S1 checking', 'got T1/S1/C1 pass', 'R1 met', 'rule: continue, progress', 'T1/S1 accepted', 'end done'
		]);
		assert.deepStrictEqual([r.finalText, r.stopReason, r.open, b.count('list'), b.count('look'), b.count('planner'), b.count('cases'), b.count('judge')], ['It is red now.', 'done', [], 1, 1, 0, 0, 0]);
		assert.ok(isOneAi(b.store.events));
		// the one who writes the list knows nothing of the work; the one who looks reads the list and the changes
		assert.doesNotMatch(b.readBy('list'), /blue|red now/);
		assert.match(b.readBy('look'), /-blue[^]*\+red[^]*THE LIST[^]*1\.1 a\.txt says red/);
		// (what the other one says of the work would only make it find reasons)
		assert.doesNotMatch(b.readBy('look'), /It is red now/);
	});

	test('UI-244: what it says before a call is kept with that call, only with the first one of the turn', async () => {
		const b = bench({ 'a.txt': 'blue' }, { work: { T1: [{ text: 'First I look.', ...act(read('a.txt'), read('a.txt')) }, act(write('a.txt', 'red')), say('It is red now.')] } });
		await b.run(runOneAi);
		const said = new Map(b.store.events.flatMap(e => e.e === 'action' ? [[e.no, e.said]] : []));
		assert.deepStrictEqual([...said.values()], ['First I look.', undefined, undefined]);
		assert.strictEqual(b.store.job.tasks[0].steps[0].attempts[0].actions[0].said, 'First I look.');
	});

	test('what is wrong goes back once, with the command that shows it; after the repair that command decides', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			look: () => wrong('has a.txt red'),
			work: { T1: [act(write('a.txt', 'green')), say('It is done.'), act(write('a.txt', 'red')), say('It is red now.')] }
		});
		const r = await b.run(runOneAi);
		assert.match(b.readBy('T1', 2), /The user has read neither your first answer nor this message/);
		// (AI-104: what comes after it is said as it is)
		assert.match(b.readBy('T1', 2), /AnyAgent itself runs the commands once more that showed the cases[^\n]*run only what has to do with this list/);
		assert.deepStrictEqual(b.story('attempt', 'got', 'judge', 'end'), [
			'attempt T1/S1#1 first', 'got T1/S1/C1 fail', 'rule: retry, partial', 'attempt T1/S1#2 retry', 'got T1/S1/C1 pass', 'rule: continue, progress', 'end done'
		]);
		assert.match(b.readBy('T1', 2), /Wrong: a\.txt says red\. It says green[^]*has a\.txt red[^]*Now it prints: a\.txt says: green/);
		assert.deepStrictEqual([r.finalText, r.stopReason, b.count('look'), b.commands], ['It is red now.', 'done', 1, ['has a.txt red', 'has a.txt red']]);
	});

	test('AI-80: every record of a model call says what came from the cache of the provider, and together they are the use of the job', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			look: () => wrong('has a.txt red'),
			work: { T1: [act(write('a.txt', 'green')), say('It is done.'), act(write('a.txt', 'dark green')), say('All is well.')] }
		});
		b.cached = 90;
		const r = await b.run(runOneAi);
		const uses = b.store.events.flatMap(e => e.e === 'use' ? [e] : []);
		assert.ok(new Set(uses.map(u => u.what)).size > 2, uses.map(u => u.what).join());
		assert.deepStrictEqual(uses.map(u => [u.input, u.cached]), uses.map(u => [100 * u.calls, 90 * u.calls]));
		assert.strictEqual(uses.reduce((n, u) => n + (u.cached ?? 0), 0), r.usage.cached);
	});

	test('still wrong after the repair: it is not done, and the answer says what is open', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			look: () => wrong('has a.txt red'),
			work: { T1: [act(write('a.txt', 'green')), say('It is done.'), act(write('a.txt', 'dark green')), say('All is well.')] }
		});
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([b.story('end'), r.stopReason, b.count('look'), r.open.length], [['end not_done'], 'no_progress', 1, 1]);
		assert.match(r.finalText, /^Failed\. What you asked for does not work\.\n\nDoes not work:\n- Make it red\n {2}- a\.txt says red: It says green\n\nWhat the AI said last \(the check did not confirm it\):\nAll is well\.$/);
	});

	test('the command still fails, but it could never tell: not checked, and why', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			look: () => wrong('has b.txt red'), still: () => ({ things: [{ n: 1, is: 'command', why: 'it looks at another file' }] }),
			work: { T1: [act(write('a.txt', 'green')), say('It is done.'), act(write('a.txt', 'red')), say('It is red now.')] }
		});
		const r = await b.run(runOneAi);
		assert.match(b.readBy('still'), /1\.\n   Must be true: a\.txt says red[^]*has b\.txt red[^]*there is no file b\.txt[^]*WHAT WAS CHANGED SINCE[^]*-green[^]*\+red[^]*THE NEW FINAL ANSWER[^]*It is red now/);
		assert.deepStrictEqual([b.story('got').at(-1), b.story('end')], ['got T1/S1/C1 not_run', ['end done']]);
		assert.match(r.finalText, /Not checked:\n- a\.txt says red: It was wrong \(It says green\)[^]*it looks at another file/);
	});

	test('no command shows that the repair is right: the user is told, it is not called met by a test', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			look: () => wrong(),
			work: { T1: [act(write('a.txt', 'green')), say('It is done.'), act(write('a.txt', 'red')), say('It is red now.')] }
		});
		const r = await b.run(runOneAi);
		assert.deepStrictEqual(b.story('got', 'step_state').slice(-2), ['got T1/S1/C1 not_run', 'T1/S1 unproven']);
		assert.match(r.finalText, /^What you asked for could not be checked\. The end of this answer names what\.\n\nIt is red now\.\n\nNot checked:\n- a\.txt says red: It was wrong \(It says green\)/);
	});

	test('a finding that is answered without a change stays open', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: () => wrong(), work: { T1: [act(write('a.txt', 'green')), say('It is done.'), say('It is done.')] } });
		assert.deepStrictEqual([(await b.run(runOneAi)).stopReason, b.story('end')], ['no_progress', ['end not_done']]);
	});

	/** (fails, and prints what is in the file) */
	const shows = act({ name: RUN_COMMAND_TOOL, args: { command: 'has a.txt nothing' } });
	const notGreen = { not_as_asked: [{ n: 1, line: 'a.txt says: green', why: 'It has to be red' }] };

	test('AI-83: what its own last results show not to be as asked goes back to work before anybody tries it, once', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			own: () => notGreen,
			work: { T1: [act(write('a.txt', 'green')), shows, say('It is red, the check only reads it too early.'), act(write('a.txt', 'red')), shows, say('It is red now.')] }
		});
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([r.finalText, r.stopReason, b.count('own'), b.count('T1'), b.count('look')], ['It is red now.', 'done', 1, 6, 1]);
		assert.match(b.readBy('own'), /^=== THE REQUEST ===\nMake it red\n\n=== ITS POINTS ===\n1\. Make it red\n\n=== WHAT HIS LAST COMMANDS GAVE[^\n]*\n\[changed a\.txt\]\n\n\[command: has a\.txt nothing\] \(ended with 1\)\n[^\n]*green/);
		assert.match(b.readBy('T1', 3), /^Before somebody else tries the work: your own last results do not show what was asked for\.\n- 1\. Make it red\n {2}What came out: a\.txt says: green\n {2}It has to be red\n/);
		assert.deepStrictEqual(b.store.job.tasks[0].steps[0].attempts.map(a => a.told?.map(t => t.why)), [['Its own last results show something else: R1']]);
		assert.deepStrictEqual(b.story('report', 'judge'), ['report text', 'rule: continue, progress'], 'nobody looked in between');
	});

	test('AI-83: the answer stays as it is when the results show nothing, when the reply cannot be read, or when the value stands nowhere', async () => {
		for (const own of [{ not_as_asked: [] }, 'All of it is right.', { not_as_asked: [{ n: 1, line: 'it never became red' }] }, { status: 400, body: '{"error":{"message":"no"}}' }]) {
			const b = bench({ 'a.txt': 'blue' }, { own: () => own, work: { T1: [act(write('a.txt', 'red')), shows, say('It is red now.')] } });
			const r = await b.run(runOneAi);
			assert.deepStrictEqual([r.finalText, r.stopReason, b.count('T1'), b.count('look')], ['It is red now.', 'done', 3, 1], JSON.stringify(own));
		}
	});

	test('AI-83: nobody reads the results when nothing was changed, no command ran, none can run, or little of a limit is left', async () => {
		const asked = async (turns: IWorkTurn[], over?: Partial<IJobHost>) => {
			const b = bench({ 'a.txt': 'red' }, { work: { T1: [...turns, say('It is red.')] } }, over);
			await b.run(runOneAi);
			return b.count('own');
		};
		const changed = act(write('a.txt', 'red!'));
		assert.deepStrictEqual([await asked([changed, shows]), await asked([shows]), await asked([changed]), await asked([changed, shows], { runCheck: undefined }), await asked([changed, shows], { limits: { maxSteps: 3 } })], [1, 0, 0, 0, 0]);
	});

	test('AI-83: when no second answer comes, the first one counts, and somebody looks at the work as ever', async () => {
		const before = [act(write('a.txt', 'red')), act({ name: RUN_COMMAND_TOOL, args: { command: 'has a.txt green' } }), say('It is red.')];
		const old = { not_as_asked: [{ n: 1, line: 'a.txt says: red', why: 'It has to be red' }] };
		const again = act(write('b.txt', 'x'));
		for (const [after, over] of [[Array(5).fill(again), { limits: { maxSteps: 8 } }], [[say(''), say('')], {}]] as const) {
			const b = bench({ 'a.txt': 'blue' }, { own: () => old, work: { T1: [...before, ...after] } }, over);
			const r = await b.run(runOneAi);
			assert.deepStrictEqual([r.stopReason, b.count('own'), b.count('look'), b.store.job.tasks[0].steps[0].state], ['done', 1, 1, 'accepted'], `${after.length}`);
			assert.match(r.finalText, /^It is red\./);
		}
	});

	test('AI-83: an answer that has to come by a tool goes back with these words, and comes by the tool again', async () => {
		const answer = act({ name: 'answer', args: { answer: { colour: 'red' } } });
		const b = bench({ 'a.txt': 'blue' }, { own: () => notGreen, work: { T1: [act(write('a.txt', 'green')), shows, answer, act(write('a.txt', 'red')), answer] } }, { options: { maxWorkers: 1, verifyAnswersByReading: false, answerTool: 'answer' } });
		const r = await b.run(runOneAi);
		assert.match(b.readBy('T1', 3), /What came out: a\.txt says: green[^]*Then give your whole answer again by calling answer\. What is still open is not said to be done in it\./);
		assert.deepStrictEqual([r.answer, b.count('look')], [{ colour: 'red' }, 1]);
	});

	test('AI-72: a project in the temporary folder is one like every other', async () => {
		for (const [folder, asked] of [['/tmp/p', true], ['/private/tmp/p', true], ['/home/p', false]] as const) {
			const b = bench({ '/tmp/p/a.json': 'blue' }, { look: () => RIGHT, work: { T1: [act(write('/tmp/p/a.json', 'red')), say('It is red now.')] } }, { folders: () => [folder] });
			await b.run(runOneAi);
			assert.strictEqual(/The data of the user is still his[^]*a\.json: everything that was in it before/.test(b.readBy('look')), asked, folder);
		}
	});

	test('a proof that ends with 0 proves nothing: it is asked for once more', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: (_user, n) => n ? RIGHT : wrong('has a.txt red'), work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
		const r = await b.run(runOneAi);
		assert.match(b.readBy('look', 1), /These proofs do not show that something is wrong:\n- 1\.1 \(It says green\): it ends with 0 now/);
		assert.deepStrictEqual([r.stopReason, b.count('look'), b.count('T1')], ['done', 2, 2]);
	});

	test('AI-117: a proof that began in the wrong folder is asked for once more, with the folder', async () => {
		const IN_CODE = 'cd /code && node shows.mjs';
		const b = bench({ 'a.txt': 'blue' }, {
			look: (_user, n) => n === 0 ? act(attempt(IN_CODE)) : n < 3 ? wrong(n === 1 ? 'node shows.mjs' : IN_CODE) : RIGHT,
			work: { T1: [act(write('a.txt', 'green')), say('It is red now.'), act(write('a.txt', 'red')), say('It really is red now.')] }
		}, {
			runCheck: async command => ({
				changed: [], ms: 1, ...(command !== IN_CODE ? { exitCode: 1, output: `Error: Cannot find module '/p/shows.mjs'` } : { exitCode: b.files.get('a.txt') === 'red' ? 0 : 1, output: `It is ${b.files.get('a.txt')}` })
			})
		});
		const r = await b.run(runOneAi);
		assert.match(b.readBy('look', 2), /- 1\.1 \(It says green\): it did not find shows\.mjs, which other commands of yours found in \/code\. Every command begins in the project folder, so begin this one with "cd \/code" as well/);
		assert.match(b.readBy('T1', 2), /cd \/code && node shows\.mjs[^]*It is green/);
		assert.deepStrictEqual([r.stopReason, r.finalText], ['done', 'It really is red now.']);
	});

	test('a proof that cannot run proves nothing either', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: (_user, n) => n ? wrong('has a.txt red') : wrong('nonsense a.txt'), work: { T1: [act(write('a.txt', 'green')), say('It is done.'), act(write('a.txt', 'red')), say('It is red now.')] } });
		const r = await b.run(runOneAi);
		assert.match(b.readBy('look', 1), /- 1\.1 \(It says green\): the command itself cannot run: bash: nonsense: command not found/);
		assert.deepStrictEqual([r.stopReason, r.finalText], ['done', 'It is red now.']);
	});

	test('a case without a verdict is asked for once more, and when nothing comes it was not checked', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: () => ({ right: [] }), work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
		const r = await b.run(runOneAi);
		assert.match(b.readBy('look', 1), /says nothing about these cases: 1\.1/);
		assert.match(r.finalText, /Not checked:\n- a\.txt says red/);
	});

	test('AI-94: one quotation mark is missing in the reply of the look: the other verdicts count, and a fault is not lost with it', async () => {
		const [fault, cut] = [{ case: '1.1', what: 'It is green too', quote: 'a.txt says: red green' }, '{"case":"new","what":"b.txt was left there","quote":"b.txt says: x,"call":2}'];
		const slip = `{"right":[],"wrong":[${JSON.stringify({ ...fault, call: 1 })},${cut}],"not_tried":[]}`;
		const script = (again: object | string): IScript => ({
			look: (_user, n) => n === 0 ? act(attempt('has a.txt blue'), attempt('has b.txt y')) : n === 1 ? slip : n === 2 ? again : RIGHT,
			work: { T1: [act(write('a.txt', 'red green'), write('b.txt', 'x')), say('It is red now.'), act(write('a.txt', 'red')), say('Only red now.')] }
		});
		// (said again, whole: both go back)
		const whole = bench({ 'a.txt': 'blue' }, script({ wrong: [{ case: 'new', what: 'b.txt was left there', call: 2, quote: 'b.txt says: x' }] }));
		await whole.run(runOneAi);
		assert.match(whole.readBy('look', 2), /These entries of your reply are no JSON[^\n]*\n- \{"case":"new","what":"b\.txt was left there"/);
		assert.doesNotMatch(whole.readBy('look', 2), /says nothing about these cases/);
		assert.match(whole.readBy('T1', 2), /Wrong: [^]*green[^]*Wrong: b\.txt was left there/);
		// (the same slip again: what can be read goes back, and the other fault is told as one that nobody saw)
		const never = bench({ 'a.txt': 'blue' }, script(slip));
		const r = await never.run(runOneAi);
		assert.match(never.readBy('T1', 2), /Wrong: [^]*green/);
		assert.doesNotMatch(never.readBy('T1', 2), /b\.txt was left there/);
		assert.match(r.finalText, /Not checked:\n[^]*b\.txt was left there/);
	});

	test('AI-81: the look ends in an error after its first verdict: the case it did not come to is not checked for that reason', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: (_user, n) => n ? { status: 400, error: '{"error":{"message":"I refuse to answer this"}}' } : { right: [] }, work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
		const r = await b.run(runOneAi);
		assert.match(r.finalText, /Not checked:\n- a\.txt says red: The check ended before it came to this: [^\n]*I refuse to answer this/);
		assert.match(b.store.events.flatMap(e => e.e === 'use' && e.role === 'verifier' && e.error ? [e.error] : []).join(), /I refuse to answer this/);
		// (... or all its turns are used up)
		const c = bench({ 'a.txt': 'blue' }, { look: (_user, n) => n ? act(attempt(`has a.txt ${n}`)) : { right: [] }, work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
		assert.match((await c.run(runOneAi)).finalText, /Not checked:\n- a\.txt says red: The check ended before it came to this: (?!The check says nothing)[^\n]*(?:steps?|limit)/);
	});

	test('called right, but something else was seen: somebody who only compares the two says so, and it is tried once more', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			look: (_user, n) => n ? wrong('lacks a.txt green') : { right: [{ case: '1.1', seen: 'red, and green is still there so old readers can use it' }] },
			compare: () => ({ other: [{ case: '1.1', why: 'red has to come out, and green came out too' }, { case: '7.7', why: 'no such case' }] }),
			work: { T1: [act(write('a.txt', 'red green')), say('It is red now.'), act(write('a.txt', 'red')), say('Only red now.')] }
		});
		const r = await b.run(runOneAi);
		assert.match(b.readBy('compare'), /1\.1\n   Asked for: Make it red\n   Must come out: a\.txt says red\n   Printed: shown for 1\.1\n   He says he saw: red, and green/);
		assert.match(b.readBy('look', 1), /called these cases right[^]*- 1\.1: red has to come out/);
		assert.doesNotMatch(b.readBy('look', 1), /7\.7/);
		assert.deepStrictEqual([r.finalText, r.stopReason, b.count('compare'), b.count('look')], ['Only red now.', 'done', 1, 2]);
	});

	test('the same command on the files from before the work: the work is there again after it', async () => {
		const seen: string[] = [];
		const b = bench({ 'a.txt': 'blue' }, {
			list: AS_OLD, look: (user, n) => { seen.push(user); return n === 0 ? act(attempt('has a.txt red && none b.txt', true)) : n === 1 ? act(attempt('has a.txt red && has b.txt new')) : RIGHT; },
			work: { T1: [act(write('a.txt', 'red'), write('b.txt', 'new')), say('It is red now.')] }
		});
		await b.run(runOneAi);
		assert.match(seen[1], /exit_code: 1\na\.txt says: blue/);
		assert.match(seen[2], /exit_code: 0/);
		assert.deepStrictEqual([b.files.get('a.txt'), b.files.get('b.txt')], ['red', 'new']);
	});

	test('data that was there and is different now is in the list, whatever the request says; what else changed is read for faults (AI-121)', async () => {
		const looked = { right: [{ case: '1.1', seen: 'red' }], wrong: [{ case: '2.1', what: 'An example was added', seen: 'Cy' }] };
		const b = bench({ 'a.txt': 'blue', 'src/sum.py': '1', 'test/sum.test.js': '1', 'data.json': 'Ann, Bo', 'package.json': '{}' }, {
			look: () => looked, work: { T1: [act(write('a.txt', 'red'), write('src/sum.py', '2'), write('src/new.py', '2'), write('test/sum.test.js', '2'), write('data.json', 'Ann, Bo, Cy'), write('new.json', '{}'), write('package.json', '{ }')), say('It is red now.'), act(write('data.json', 'Ann, Bo')), say('Taken out.')] }
		});
		await b.run(runOneAi);
		assert.match(b.readBy('look', 0), /\n1\. [^\n]*\n[^\n]*\n2\. \(AnyAgent\) The data of the user is still his\n   2\.1 \[in files\] data\.json: everything[^\n]*$/);
		assert.match(b.readBy('faults'), /\+\+\+ b\/src\/sum\.py/);
		assert.match(b.readBy('T1', 2), /\d\. The data of the user is still his \(AnyAgent\)\n   Wrong: data\.json/);
	});

	/** `has` prints a file that does not have the word: so a line begins with the number of the case. */
	const PRINT = 'has src/sum.py nothing';
	const sum = (text: string) => `\n${text}`;
	const redAndSum = (text: string) => [act(write('a.txt', 'red'), write('src/sum.py', sum(text))), say('It is red now.')];
	/** 1.2 is what the request says has to stay. */
	const stays = () => act({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'Make it red, and leave the sum as it is', cases: ['a.txt says red'], as_before: ['the sum of two'] }, { from: 'request', point: 'none', cases: ['none'] }] } });
	const verdict = (seen: string, more: object = {}) => ({ right: [{ case: '1.1', seen: 'red' }, { case: '1.2', seen }, { case: '2.1', seen: 'none' }], ...more });
	const stillSum = verdict('3 before and 3 now');
	const casesOf = (request: string) => [...request.matchAll(/^\d+\.\d+$/gm)].map(m => m[0]);

	test('called right a second time, and something else was seen again: that goes back too; what nobody settles is said, and not called wrong', async () => {
		const script = (after: string): IScript => ({
			look: (_user, n) => ({ right: [{ case: '1.1', seen: n ? 'red and green, for the old readers' : 'red and green' }] }), compare: () => ({ other: [{ case: '1.1', why: 'green came out too' }] }), still: () => ({ things: [{ n: 1, is: after }] }),
			seenAgain: () => after === 'wrong' ? { not_shown: [1] } : SHOWN,
			work: { T1: [act(write('a.txt', 'red green')), say('It is red now.'), ...(after === 'corrected' ? [act(write('a.txt', 'red'))] : []), say('Only one more word.')] }
		});
		const doubt = bench({ 'a.txt': 'blue' }, script('wrong'));
		const r = await doubt.run(runOneAi);
		assert.deepStrictEqual([doubt.count('look'), doubt.count('compare'), doubt.story('got')], [2, 2, ['got T1/S1/C1 fail', 'got T1/S1/C1 not_run']]);
		assert.match(doubt.readBy('T1', 2), /Wrong: a\.txt says red\. green came out too\n   Seen: red and green, for the old readers\n   \(The one who tried it calls it right all the same/);
		assert.match(r.finalText, /Not checked:\n- a\.txt says red: One AI calls it right, another one does not: green came out too/);
		// (put right, or right all along: nothing is left to say)
		for (const after of ['corrected', 'right']) {
			const settled = bench({ 'a.txt': 'blue' }, script(after));
			assert.deepStrictEqual([(await settled.run(runOneAi)).finalText, settled.story('got').at(-1)], ['Only one more word.', 'got T1/S1/C1 pass'], after);
			// (the command that showed it runs again on the corrected work; on the very same files nothing new comes out)
			assert.match(after === 'corrected' ? settled.readBy('seenAgain') : settled.readBy('still'), after === 'corrected' ? /\$ shown-by-the-program[^]*\n1\. \(output 1\)\n[^]*Before the corrections: wrong, green came out too, shown by: shown for 1\.1/ : /Make it red[^]*1\. \(A doubt: the one who tried it called it right\.\)/);
		}
	});

	test('the same reply again shows nothing new: nobody compares it again, and the difference is not forgotten', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			look: () => RIGHT, compare: () => ({ other: [{ case: '1.1', why: 'pink came out' }] }), work: { T1: [act(write('a.txt', 'pink')), say('It is red now.'), act(write('a.txt', 'red')), say('It is red.')] }, seenAgain: () => SHOWN
		});
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([b.count('look'), b.count('compare'), b.story('got')[0]], [2, 1, 'got T1/S1/C1 fail']);
		assert.match(b.readBy('T1', 2), /pink came out/);
		assert.strictEqual(r.finalText, 'It is red.');
	});

	test('a try with the old files runs on both by itself, and the program says what is the same', async () => {
		const read: string[] = [];
		const b = bench({ 'a.txt': 'blue', 'src/sum.py': sum('case 1.2: 3') }, {
			list: stays, look: (_user, n) => n ? stillSum : act(attempt(`${PRINT} $OLD`, true)), compare: user => { read.push(user); return { other: [] }; }, work: { T1: redAndSum('case 1.2: 3\ncase 2.1: new') }
		});
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([...b.commandsOnOld, ...b.commands], [`export OLD=1\n${PRINT} $OLD`, `${PRINT} $OLD`]);
		assert.match(b.readBy('look', 1), /ON THE OLD FILES:\nexit_code: 1\nsrc\/sum\.py says: \ncase 1\.2: 3\n\nON THE FINISHED WORK:\n[^]*The very same in both: 1\.2\n\nNot the same: 2\.1$/);
		assert.deepStrictEqual([r.stopReason, b.count('look'), read.map(casesOf), b.files.get('src/sum.py')], ['done', 2, [['1.1', '1.2', '2.1']], sum('case 1.2: 3\ncase 2.1: new')]);
		assert.match(read[0], /=== THE REQUEST[^]*Make it red[^]*=== THE CHANGED FILES[^]*a\.txt, src\/sum\.py[^]*Printed, the very same before the work and now: case 1\.2: 3/);
		assert.deepStrictEqual(b.store.events.flatMap(e => e.e === 'case' ? [e.kind] : []), ['new', 'still', 'new']);
	});

	test('what the request says has to stay: without an output of the old files it is asked for once, then somebody compares the two outputs', async () => {
		const b = bench({ 'a.txt': 'blue', 'src/sum.py': sum('case 1.2: sum 3') }, {
			list: stays,
			look: (_user, n) => [act(attempt(PRINT)), stillSum, act(attempt(PRINT, true)), stillSum, verdict('', { wrong: [{ case: '1.2', what: 'It says it in other words', seen: 'the sum is 3', proof: 'has src/sum.py sum' }] })][n],
			compare: user => /Printed before the work/.test(user) ? { other: [{ case: '1.2', why: 'before "sum 3", now "the 3"' }] } : { other: [], nothing_seen: /AnyAgent did not run it on the files/.test(user) ? ['1.2'] : [] },
			work: { T1: [...redAndSum('case 1.2: the 3'), act(write('src/sum.py', sum('case 1.2: sum 3'))), say('All is as before.')] }
		});
		const r = await b.run(runOneAi);
		assert.match(b.readBy('look', 2), /nothing that came out shows it: 1\.2\. What your calls have printed already counts[^\n]*Only for a case that no call of yours has shown, run a command that tries this case and no others[^\n]*"before": true/);
		assert.doesNotMatch(b.readBy('look', 2), /says nothing about/);
		assert.match(b.readBy('compare', 1), /1\.2\n   Asked for: Make it red[^\n]*\n   Must come out, the same as before: the sum of two\n   Printed[^]*Then again\. Printed before the work: case 1\.2: sum 3\n   Printed now: case 1\.2: the 3\n/);
		assert.deepStrictEqual([0, 1].map(n => casesOf(b.readBy('compare', n))), [['1.1', '1.2', '2.1'], ['1.2']], 'what was compared is not compared again');
		assert.match(b.readBy('look', 4), /called these cases right[^]*- 1\.2: before "sum 3"/);
		assert.deepStrictEqual([r.stopReason, r.finalText, b.count('look'), b.story('got').at(-2)], ['done', 'All is as before.', 5, 'got T1/S1/C2 pass']);
	});

	test('what has to stay and was never run on the old files: somebody else decides whether that is enough, and it is asked for only once', async () => {
		const run = async (says: object) => {
			const b = bench({ 'a.txt': 'blue', 'src/sum.py': '1' }, { list: stays, look: (_user, n) => n ? { right: verdict('').right.map(v => v.case === '1.2' ? { ...v, call: 1, quote: 'sum.txt: not changed' } : v) } : act(attempt(`${PRINTS} sum.txt: not changed`)), compare: () => says, work: { T1: redAndSum('2') } });
			const { finalText } = await b.run(runOneAi);
			return { finalText, looks: b.count('look'), compared: b.count('compare') };
		};
		assert.deepStrictEqual(await run({ other: [], nothing_seen: [], unchanged: [{ case: '1.2', files: ['sum.txt'] }] }), { finalText: 'It is red now.', looks: 2, compared: 1 });
		const open = await run({ other: [], nothing_seen: ['1.2'] });
		assert.deepStrictEqual([open.looks, open.finalText], [3, '1 of the 2 things you asked for could not be checked completely. The end of this answer names what.\n\nIt is red now.\n\nNot checked:\n- the sum of two: The check did not compare this with the version from before the work\n\n"Not checked" does not mean wrong. Try what matters to you.\n\n' + REST_WAS_READ]);
		// (AI-104: only called right, or with a file that was changed)
		for (const says of [{ other: [] }, { other: [], unchanged: [{ case: '1.2', files: ['src/sum.py'] }] }]) {
			assert.strictEqual((await run(says)).finalText, open.finalText);
		}
	});

	test('many cases could not be checked: the first ones are named, and how many more there are', async () => {
		const cases = Array.from({ length: 30 }, (_, i) => `button number ${i}`);
		const b = bench({ 'a.txt': 'blue' }, {
			list: () => act({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'Make it red', cases }] } }), look: () => ({ not_tried: cases.map((_, i) => ({ case: `1.${i + 1}`, why: 'it needs a screen' })) }), work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] }
		});
		const lines = (await b.run(runOneAi)).finalText.split('\n');
		assert.deepStrictEqual([lines.length, lines[5], lines.at(-3)], [16, '- button number 0: could not be tried: it needs a screen', '- and 22 more: the list of the task names them all']);
	});

	test('only read in the code: it is tried once more, else it was not checked', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: () => ({ right: [{ case: '1.1', seen: 'the code sets it' }] }), compare: () => ({ other: [], nothing_seen: [{ case: '1.1' }] }), work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
		const r = await b.run(runOneAi);
		assert.match(b.readBy('look', 1), /nothing that came out shows it: 1\.1\. /);
		assert.deepStrictEqual([b.count('look'), r.finalText], [2, `${UNSEEN}It is red now.\n\nNot checked:\n- a.txt says red: The check only read about this, it did not see it happen\n\n"Not checked" does not mean wrong. Try what matters to you.`]);
	});

	test('AI-71: a command that only prints what it thinks: that is said at once, the one who compares reads no output, and it was not checked', async () => {
		const thinks = 'echo "case 1.1: the code sets it to red"';
		const compare: IScript['compare'] = user => ({ other: [], nothing_seen: /Printed/.test(user) ? [] : ['1.1'] });
		const run = async (command: string) => {
			const b = bench({ 'a.txt': 'blue' }, { look: (_user, n) => n ? { right: [{ ...RIGHT.right[0], call: 1, quote: 'case 1.1: the code sets it to red' }] } : act(attempt(command)), compare, work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } }, { runCheck: async () => ({ exitCode: 0, output: 'case 1.1: the code sets it to red', ms: 1, changed: [] }) });
			return { b, r: await b.run(runOneAi) };
		};
		const { b, r } = await run(thinks);
		assert.match(b.readBy('look', 1), /case 1\.1: the code sets it to red\n\nFor 1\.1 this command only printed words that stand in the command itself: nothing ran for it, /);
		assert.match(b.readBy('look', 2), /Nothing shows these verdicts:[^]*- 1\.1: the line stands in the command itself: nothing ran for it/);
		assert.strictEqual(r.finalText, `${UNSEEN}It is red now.\n\nNot checked:\n- a.txt says red\n\n"Not checked" does not mean wrong. Try what matters to you.`);
		const ran = await run(`cat a.txt; ${thinks}`);
		assert.doesNotMatch(ran.b.readBy('look', 1), /only printed words/);
		assert.match(ran.b.readBy('look', 2), /- 1\.1: the line stands in the command itself/, 'what ran beside it says something else, or nothing');
		assert.match(ran.r.finalText, /Not checked:\n- a\.txt says red/);
	});

	test('an output of the old files is asked for only when somebody misses it: not when no file was changed, only new ones, no commands, or it said why it cannot be tried', async () => {
		const UNSEEN2 = '1 of the 2 things you asked for could not be checked completely. The end of this answer names what.\n\n';
		const looked = { right: [{ case: '1.1', seen: 'red' }, { case: '1.2', seen: 'as it was' }, { case: '2.1', seen: 'none' }] };
		const run = async (work: ReturnType<typeof act>[], over: Partial<IJobHost> = {}, look: IScript['look'] = () => looked, noCopy?: string) => {
			const b = bench({ 'a.txt': 'blue' }, { list: stays, look, work: { T1: [...work, say('Well.')] } }, over);
			b.noCopy.add(noCopy ?? '');
			return [(await b.run(runOneAi)).finalText, b.count('look')];
		};
		assert.deepStrictEqual(await run([act(read('a.txt'))]), ['Well.', 1]);
		assert.deepStrictEqual(await run([act(write('b.txt', 'new'))]), ['Well.', 1]);
		assert.deepStrictEqual(await run([act(write('a.txt', 'red'))], { runCheck: undefined }, () => ({ right: [...looked.right, { case: '3.1', seen: 'x' }] })), ['Well.', 1]);
		const all = { right: [...looked.right, { case: '3.1', seen: 'x' }] };
		assert.deepStrictEqual(await run([act(write('a.txt', 'red'))], {}, (_user, n) => n ? all : act(attempt('has a.txt red', true)), 'a.txt'), [`${UNSEEN2}Well.\n\nNot checked:\n- the sum of two: The check did not compare this with the version from before the work\n\n"Not checked" does not mean wrong. Try what matters to you.`, 3], 'no copy: nobody saw it');
		const honest = { right: all.right.filter(x => x.case !== '1.2'), not_tried: [{ case: '1.2', why: 'it needs a screen' }] };
		assert.deepStrictEqual(await run([act(write('a.txt', 'red'))], {}, () => honest), [`${UNSEEN2}Well.\n\nNot checked:\n- the sum of two: could not be tried: it needs a screen\n\n"Not checked" does not mean wrong. Try what matters to you.`, 1]);
	});

	test('a file no copy is kept of was the new one all the time: the one who compares is told, and it is not called the same', async () => {
		const b = bench({ 'a.txt': 'blue', 'big.db': 'case 1.2: Ms' }, {
			list: stays, look: (_user, n) => n ? stillSum : act(attempt('has big.db nothing', true)), compare: () => ({ other: [], nothing_seen: ['1.2'] }), work: { T1: [act(write('a.txt', 'red'), write('big.db', '\ncase 1.2: Mrs')), say('It is red now.')] }
		});
		b.noCopy.add('big.db');
		const r = await b.run(runOneAi);
		assert.match(b.readBy('compare', 0), /Printed before the work \(not all files were as before: No copy: big\.db\.\): case 1\.2: Mrs\n   Printed now: case 1\.2: Mrs/);
		assert.match(r.finalText, /Not checked:\n- the sum of two: /);
	});

	test('the program was built for this work: a try on the old files may start the new one, and that is said to both, also after Continue', async () => {
		const work = { T1: [act(write('a.txt', 'red')), act(command('npm run build')), say('It is red now.')] };
		// (a place for temporary files in the command makes no difference)
		const look: IScript['look'] = (_user, n) => n < 2 ? act(attempt(`${n ? 'has b.txt' : 'has a.txt'} nothing > /tmp/r.txt`, true)) : RIGHT;
		const b = bench({ 'a.txt': '\ncase 1.1: blue' }, { list: AS_OLD, look, work });
		await b.run(runOneAi);
		for (const n of [1, 2]) {
			assert.match(b.readBy('look', n), /ON THE OLD FILES:\nexit_code: 1[^]*What was built from the finished work was still there[^]*mktemp -d/);
		}
		assert.match(b.readBy('compare'), /Printed before the work \(what was built from the finished work was still there: [^)]*The command: has a\.txt nothing/);
		const two = bench({ 'a.txt': '\ncase 1.1: blue' }, { look, work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } }, {}, b.store.events);
		await two.run(runOneAi);
		assert.match(two.readBy('look', 1), /What was built from the finished work was still there/);
	});

	test('a slow command that ran on the finished work runs only on the old files after that', async () => {
		const b = bench({ 'a.txt': 'blue' }, { list: AS_OLD, look: (_user, n) => n < 2 ? act(attempt('has a.txt red', n === 1)) : RIGHT, work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
		await slowly(b, async () => { await b.run(runOneAi); });
		assert.deepStrictEqual([b.commands.length, b.commandsOnOld.length], [1, 1]);
		assert.match(b.readBy('look', 2), /ON THE OLD FILES:\nexit_code: 1[^]*ON THE FINISHED WORK:\nexit_code: 0/);
	});

	test('AI-121: the old files are tried only when something has to be as before, or is suspected or found', async () => {
		const run = async (over: Partial<IScript>, file = 'a.txt') => {
			const b = bench({ [file]: 'blue' }, { look: (_user, n) => n ? RIGHT : act(attempt(`has ${file} red`, true)), work: { T1: [act(write(file, 'red')), say('It is red now.')] }, ...over });
			await b.run(runOneAi);
			return [b.commandsOnOld.length, b.readBy('look', 1).includes(`call 1:\n${NO_NEED_OF_OLD}`)];
		};
		const found: Partial<IScript> = { look: (_user, n) => n === 1 ? act(attempt('has a.txt red', true)) : n ? RIGHT : { wrong: [{ case: 'none', what: 'It is dark', seen: 'x' }] } };
		assert.deepStrictEqual([await run({}), await run({ list: AS_OLD }), await run(found)], [[0, true], [1, false], [1, false]]);
	});

	test('Python keeps nothing of an old file', async () => {
		const b = bench({ 'a.txt': 'blue' }, { list: AS_OLD, look: (_user, n) => n ? RIGHT : act(attempt('python3 try.py', true)), work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
		await b.run(runOneAi);
		assert.deepStrictEqual([...b.commandsOnOld, ...b.commands], ['export PYTHONDONTWRITEBYTECODE=1\npython3 try.py', 'python3 try.py']);
	});

	test('UI-246: the stages of the list are said once, and each requirement says its own; also after Continue', async () => {
		const list = () => act({
			name: LIST_POINTS_TOOL, args: {
				points: Array.from({ length: 6 }, (_, i) => ({ from: 'request', point: `Make part ${i + 1} red`, cases: [`part ${i + 1} is red`], stage: i < 4 ? 'The parts' : 'The rest' })),
				stages: [{ title: 'The parts' }, { title: 'The rest', needs: ['The parts'] }]
			}
		});
		const right = { right: Array.from({ length: 6 }, (_, i) => ({ case: `${i + 1}.1`, seen: 'red' })) };
		const one = bench({ 'a.txt': 'blue', 'b.js': '1' }, { list, look: () => right, work: { T1: [act(write('b.js', '2')), say('It is red now.')] } });
		await one.run(runOneAi);
		const staged = (b: EngineBench) => [b.store.job.stages, b.store.job.requirements.map(r => r.stage), b.store.events.filter(e => e.e === 'stage').length];
		const all = [[{ id: 'S1', title: 'The parts', needs: [] }, { id: 'S2', title: 'The rest', needs: ['S1'] }], ['S1', 'S1', 'S1', 'S1', 'S2', 'S2'], 2];
		assert.deepStrictEqual(staged(one), all);
		const listing = one.sent.find(t => t.includes(LIST_POINTS_TOOL) && /"stages"/.test(t));
		assert.ok(listing, 'the one who writes the list is asked for them');
		const two = bench({ 'b.js': '2' }, { look: () => right, work: { T1: [act(write('b.js', '3')), say('It is red now.')] } }, {}, one.store.events);
		await two.run(runOneAi);
		assert.deepStrictEqual(staged(two), all);
	});

	test('UI-246: the points the AI names with its calls are said before the call; all of them at once say nothing of any', async () => {
		const points = ['a is red', 'b is red', 'c stays', 'd stays', 'e stays', 'f stays'].map((point, i) => ({ from: 'request', point, cases: [`${'abcdef'[i]}.txt is right`], stage: i < 2 ? 'Red' : 'Rest' }));
		const on = (file: string, ...for_points: number[]) => ({ name: 'write_file', args: { path: file, content: 'red', for_points } });
		const all = { name: 'read_file', args: { path: 'a.txt', for_points: [1, 2, 3, 4, 5, 6] } };
		const b = bench({ 'a.txt': 'blue', 'b.txt': 'blue' }, {
			list: () => act({ name: LIST_POINTS_TOOL, args: { points, stages: [{ title: 'Red' }, { title: 'Rest' }] } }),
			look: () => ({ right: ['1.1', '3.1', '4.1', '5.1', '6.1'].map(c => ({ case: c, seen: 'right' })), wrong: [{ case: '2.1', what: 'It says green', seen: 'green' }] }),
			work: { T1: [act(read('a.txt')), act(all), act(on('a.txt', 1)), act(on('b.txt', 9, 3, 2)), act(read('b.txt')), act(all), say('Both are red.'), act(on('b.txt')), say('Now it is.')] }
		}, { request: points.map(p => p.point).join('\n') });
		const now: string[] = [];
		disposables.add(b.store.onDidAdd(e => {
			if (e.e === 'req_now' || e.e === 'stage_now') {
				now.push(e.e === 'stage_now' ? e.id : `now ${e.working?.join(',')}`);
			} else if (e.e === 'action' && e.state === 'running') {
				now.push(e.target);
			}
		}));
		await b.run(runOneAi);
		assert.deepStrictEqual(now, ['a.txt', 'a.txt', 'now R1', 'S1', 'a.txt', 'now R2,R3', 'b.txt', 'b.txt', 'now ', 'a.txt', 'now undefined', 'now undefined', 'now R2', 'S1', 'b.txt']);
		assert.deepStrictEqual(b.store.job.tasks[0].steps[0].attempts.map(a => a.actions.map(x => x.serves?.join())), [[undefined, undefined, 'R1', 'R2,R3', 'R2,R3', undefined], ['R2']]);
		assert.match(b.readBy('T1', 1), /1\. a is red\n2\. b is red\n3\. c stays/);
	});

	test('UI-246: each command of the look is said with the cases it is for: those it names, those it printed something for, and the one its proof is about', async () => {
		const points = ['a is red', 'b is red'].map((point, i) => ({ from: 'request', point, cases: [`${'ab'[i]}.txt is right`] }));
		const b = bench({ 'a.txt': 'blue', 'b.js': '1', 'out.txt': 'all\ncase 2.1: fine' }, {
			list: () => act({ name: LIST_POINTS_TOOL, args: { points } }),
			look: (_user, n) => n === 0 ? act(attempt('echo case 2.1')) : n === 1 ? act(attempt('has out.txt nothing')) : { right: [{ case: '2.1', seen: 'right' }], wrong: [{ case: '1.1', what: 'It says green', seen: 'green', proof: 'has a.txt red' }] },
			work: { T1: [act(write('a.txt', 'green')), act(write('b.js', '2')), say('Both are red.'), act(write('a.txt', 'red')), say('Now it is.')] }
		});
		const checking: (string | undefined)[] = [];
		disposables.add(b.store.onDidAdd(e => { if (e.e === 'req_now') { checking.push(e.checking?.join()); } }));
		await b.run(runOneAi);
		const tried = b.store.job.tasks[0].steps[0].attempts.map(a => a.tries?.filter(t => !t.command.startsWith(PRINTS)).map((t, i) => [i + 1, t.command, t.cases.join(), typeof t.ms, t.notRun]));
		assert.deepStrictEqual(tried, [
			[[1, 'echo case 2.1', 'T1/S1/C2', 'number', undefined], [2, 'has out.txt nothing', 'T1/S1/C2', 'number', undefined], [3, 'has a.txt red', 'T1/S1/C1', 'number', undefined], [4, 'has a.txt red  # on the files from before the work', 'T1/S1/C1', 'number', undefined]],
			[[1, 'has a.txt red', 'T1/S1/C1', 'number', undefined]]
		]);
		assert.deepStrictEqual(checking.filter(c => c !== undefined), ['R2', 'R1', '', 'R2', 'R1', '']);
	});

	test('UI-246: a part of the work begins with the call that names it; the same name again is the same part', async () => {
		const on = (file: string, new_part?: string) => ({ name: 'write_file', args: { path: file, content: 'red', ...(new_part ? { new_part } : {}) } });
		const b = bench({ 'a.txt': 'blue' }, { work: { T1: [act(on('a.txt', 'Paint it')), act(on('b.txt')), act(on('c.txt', 'Paint it')), act(on('d.txt', 'Clean up')), say('Done.')] } });
		await b.run(runOneAi);
		const now = b.store.events.flatMap(e => e.e === 'part' ? [`${e.id} ${e.title}`] : e.e === 'action' && e.state === 'running' ? [e.target] : []);
		assert.deepStrictEqual(now, ['P1 Paint it', 'a.txt', 'b.txt', 'c.txt', 'P2 Clean up', 'd.txt']);
		assert.ok(b.sent.some(t => /"new_part"/.test(t)));
	});

	test('UI-272: a part that begins without its points is asked for them once, beside its first result; what it says then is true of the whole part', async () => {
		const points = ['a is red', 'b is red', 'c is red'].map((point, i) => ({ from: 'request', point, cases: [`${'abc'[i]}.txt is right`], stage: i < 2 ? 'Red' : 'Check' }));
		const on = (file: string, new_part?: string, ...for_points: number[]) => ({ name: 'write_file', args: { path: file, content: 'red', ...(new_part ? { new_part } : {}), ...(for_points.length ? { for_points } : {}) } });
		const b = bench({ 'a.txt': 'blue' }, {
			list: () => act({ name: LIST_POINTS_TOOL, args: { points, stages: [{ title: 'Red' }, { title: 'Check' }] } }),
			look: () => ({ right: ['1.1', '2.1', '3.1'].map(c => ({ case: c, seen: 'right' })) }),
			work: { T1: [act(read('a.txt')), act(on('c.txt', 'Try it', 3)), act(on('a.txt', 'Paint')), act(on('d.txt')), act(on('b.txt', undefined, 1, 2)), act(on('e.txt', 'Clean')), act(on('f.txt', 'Paint')), act(on('g.txt', 'Look', 9)), say('Done.')] }
		}, { request: points.map(p => p.point).join('\n') });
		const now: string[] = [];
		disposables.add(b.store.onDidAdd(e => {
			if (e.e === 'part') {
				now.push(`${e.title}${e.unsaid ? '?' : ''}`);
			} else if (e.e === 'req_now') {
				now.push(`now ${e.working?.join(',')}${e.part ? ' of the part' : ''}`);
			} else if (e.e === 'action' && e.state === 'running') {
				now.push(e.target);
			}
		}));
		await b.run(runOneAi);
		assert.deepStrictEqual(now.filter(x => x !== 'now undefined'), ['a.txt', 'Try it', 'now R3', 'c.txt', 'Paint?', 'a.txt', 'd.txt', 'now R1,R2 of the part', 'b.txt', 'Clean?', 'e.txt', 'Paint?', 'f.txt', 'Look?', 'g.txt']);
		assert.deepStrictEqual(b.store.job.tasks[0].steps[0].attempts[0].actions.map(x => x.unsaid ? '?' : x.serves?.join()), [undefined, 'R3', 'R1,R2', 'R1,R2', 'R1,R2', '?', '?', '?']);
		const last = b.sent.reduce((x, y) => y.split('you did not say for which points').length > x.split('you did not say for which points').length ? y : x);
		assert.deepStrictEqual([...last.matchAll(/you did not say for which points of the request the part \W*(\w+)/g)].map(m => m[1]), ['Paint', 'Clean', 'Look'], 'each part once');
	});

	test('AI-68: a check that takes minutes fails again and again: it is told once what to do first, and the page has it', async () => {
		const run = command('has a.txt red && node check.mjs');
		const { now } = Date;
		let late = 0;
		const b = bench({ 'a.txt': 'blue' }, { work: { T1: [act(write('a.txt', 'green')), ...Array.from({ length: 5 }, (_, i) => act({ ...run, args: { command: `${run.args.command} ${i}` } })), say('It is green.')] } });
		Date.now = () => now() + late;
		b.meanwhile = () => { late += 200_000; };
		try {
			await b.run(runOneAi);
		} finally {
			Date.now = now;
		}
		const told = b.store.events.flatMap(e => e.e === 'note' && e.progress ? [e.text] : []);
		assert.strictEqual(told.length, 1);
		assert.match(told[0], /^AnyAgent told the AI: "check\.mjs" ran 4 times in a row, [^.]*\. That took 13 (?:of the 13 )?minutes/);
		assert.ok(b.sent.some(t => /ran 4 times in a row[^]*Judge this anew before your next call/.test(t)), 'the one who works reads it');
		// (AI-83: the word about the part of a check stands beside the result, and the page has nothing of it)
		assert.ok(b.sent.some(t => /AnyAgent note: \\"check\.mjs\\" took 3 min 20 s\. Read each value/.test(t)) && !b.store.events.some(e => /took 3 min/.test(JSON.stringify(e))));
	});
	test('UI-250: that the AI was told is noted when it is handed over: after all calls of that reply, before the next one, and never when the run was stopped before', async () => {
		const run = command('has a.txt red && node check.mjs');
		const again = (i: number) => ({ ...run, args: { command: `${run.args.command} ${i}` } });
		const told = async (stop: boolean) => {
			const { now } = Date;
			let late = 0;
			const b = bench({ 'a.txt': 'blue' }, { work: { T1: [act(write('a.txt', 'green')), act(again(0)), act(again(1)), act(again(2)), act(again(3), write('b.txt', 'x')), act(write('c.txt', 'x')), say('It is green.')] } });
			Date.now = () => now() + late;
			b.meanwhile = (_line, n) => { late += 200_000; if (stop && n === 4) { b.stop.cancel(); } };
			try {
				await b.run(runOneAi);
			} finally {
				Date.now = now;
			}
			const [a] = b.store.job.tasks[0].steps[0].attempts;
			return { told: a.told?.map(t => [t.why, a.actions[t.after - 1].on, a.actions[t.after]?.on]), notes: b.store.job.notes.filter(n => /told/.test(n.text)).length };
		};
		assert.deepStrictEqual(await told(false), { told: [['"check.mjs" ran 4 times in a row, and it was not seen here that one of them passed', 'b.txt', 'c.txt']], notes: 0 });
		assert.deepStrictEqual(await told(true), { told: undefined, notes: 0 });
	});


	test('Continue: what has to be as before still has to be', async () => {
		const list = () => act({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'Make it red', cases: ['a.txt says red'], as_before: ['b.txt says blue'] }] } });
		const one = bench({ 'a.txt': 'blue' }, { list, work: { T1: [act(write('a.txt', 'green')), () => { one.stop.cancel(); return say('It is done.'); }] } });
		await one.run(runOneAi);
		const two = bench({ 'a.txt': 'green' }, { look: () => ({ right: [{ case: '1.1', seen: 'red' }, { case: '1.2', seen: 'blue' }] }), work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } }, {}, one.store.events);
		await two.run(runOneAi);
		assert.match(two.readBy('look'), /1\.1 a\.txt says red\n   1\.2 \[as before\] b\.txt says blue/);
	});

	test('a later verdict is only about the cases it names', async () => {
		const points = { points: [{ from: 'request', point: 'Make it red', cases: ['a.txt says red', 'b.txt says red'] }] };
		const b = bench({ 'a.txt': 'blue' }, {
			list: () => act({ name: LIST_POINTS_TOOL, args: points }), look: (_user, n) => n ? { right: [{ case: '1.2', seen: 'red' }] } : RIGHT, work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] }
		});
		const r = await b.run(runOneAi);
		assert.match(b.readBy('look', 1), /says nothing about these cases: 1\.2/);
		assert.deepStrictEqual([r.finalText, b.story('got')], ['It is red now.', ['got T1/S1/C1 pass', 'got T1/S1/C2 pass']]);
	});

	test('what trying changes in the project goes back', async () => {
		const b = bench({ 'a.txt': 'blue', 'data.json': 'mine' }, { look: (_user, n) => n ? RIGHT : act(attempt('spoil data.json')), work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
		await b.run(runOneAi);
		assert.strictEqual(b.files.get('data.json'), 'mine');
	});

	test('nobody can tell from the command who wrote the file: it goes back all the same, and what somebody saved meanwhile stays', async () => {
		const b = bench({ 'a.txt': 'blue', 'data.json': 'mine', 'notes.txt': 'old' }, {
			look: (_user, n) => n < 3 ? act(attempt(`pnpm try ${n}`)) : RIGHT, work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] }
		});
		b.meanwhile = (_line, n) => {
			b.save('data.json', 'mine, and an example');
			if (n === 1) {
				b.save('notes.txt', 'what the user wrote just then');
			}
		};
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([b.files.get('data.json'), b.files.get('notes.txt'), r.stopReason], ['mine', 'what the user wrote just then', 'done']);
		assert.match(b.readBy('look', 1), /It changed data\.json[^\n]*in the project\. That is not kept/);
		// (said once, not after every command)
		assert.strictEqual(b.story('note').filter(x => /data\.json/.test(x)).length, 1);
	});

	test('a try with the old files: what no copy is kept of stays where it is, and nothing is called lost', async () => {
		const seen: string[] = [];
		const b = bench({ 'a.txt': 'blue' }, {
			list: AS_OLD, look: (user, n) => { seen.push(user); return n ? RIGHT : act(attempt('has a.txt red', true)); }, work: { T1: [act(write('a.txt', 'red'), write('big.db', 'rows')), say('It is red now.')] }
		});
		b.noCopy.add('big.db');
		await b.run(runOneAi);
		assert.match(seen[1], /Not all files are as before\. No copy: big\.db\.\)\nexit_code: 1\na\.txt says: blue/);
		assert.deepStrictEqual([b.files.get('a.txt'), b.files.get('big.db'), b.story('note')], ['red', 'rows', []]);
	});

	test('a try with the old files after Continue, and the old copies are gone: an error, not the finished work called old', async () => {
		const one = bench({ 'a.txt': 'blue' }, { list: AS_OLD, work: { T1: [act(write('a.txt', 'green')), say('It is done.'), say('Really.')] }, look: () => wrong('has a.txt red') });
		await one.run(runOneAi);
		const two = bench({ 'a.txt': 'green' }, { look: (_user, n) => n ? RIGHT : act(attempt('has a.txt red', true)), work: { T1: [act(read('a.txt')), act(write('a.txt', 'red')), say('It is red now.')] } }, {}, one.store.events.map(e => e.e === 'before' ? { ...e, ref: '99' } : e));
		await two.run(runOneAi);
		assert.match(two.readBy('look', 1), /There is no copy of the files as they were before the work/);
		assert.deepStrictEqual([two.files.get('a.txt'), two.commands], ['red', []]);
	});

	test('a try with the old files does not build: the old program would stay', async () => {
		const b = bench({ 'a.txt': 'blue' }, { list: AS_OLD, look: (_user, n) => n ? RIGHT : act(attempt('npm run build && has a.txt red', true)), work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
		await b.run(runOneAi);
		assert.match(b.readBy('look', 1), /Not run: what a build makes would stay in the project/);
		assert.deepStrictEqual(b.commands, []);
	});

	test('answered in other words, and nothing was changed: it is still open', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: () => wrong(), work: { T1: [act(write('a.txt', 'green')), say('It is done.'), say('I looked again, and it is right.')] } });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([r.stopReason, b.story('end'), b.story('judge').at(-1)], ['no_progress', ['end not_done'], 'rule: continue, partial']);
		assert.match(r.finalText, /Does not work:\n- Make it red\n {2}- a\.txt says red: It says green\n/);
	});

	test('two things are wrong in one case, and only one is put right: it is still open, and the other one is named', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			look: () => ({ wrong: [{ case: '1.1', what: 'It is not red', seen: 'green', proof: 'has a.txt red' }, { case: '1.1', what: 'It is not round', seen: 'flat', proof: 'has a.txt round' }] }),
			work: { T1: [act(write('a.txt', 'green')), say('It is done.'), act(write('a.txt', 'red')), say('It is red now.')] }
		});
		const r = await b.run(runOneAi);
		assert.strictEqual(r.stopReason, 'no_progress');
		assert.match(r.finalText, /Does not work:\n- Make it red\n {2}- a\.txt says red: It is not round\n/);
	});

	test('a fault no case is about goes back like the others', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			look: () => ({ ...RIGHT, wrong: [{ case: '7.3', what: 'b.txt is gone', seen: 'there is no b.txt', proof: 'has b.txt here' }] }),
			work: { T1: [act(write('a.txt', 'red')), say('It is red now.'), act(write('b.txt', 'here')), say('It is there again.')] }
		});
		const r = await b.run(runOneAi);
		assert.match(b.readBy('T1', 2), /\d\. Nothing else is wrong \(AnyAgent\)\n   Wrong: [^\n]*b\.txt is gone[^]*has b\.txt here/);
		assert.deepStrictEqual([r.finalText, r.stopReason, b.story('got').slice(-2)], ['It is there again.', 'done', ['got T1/S1/C1 pass', 'got T1/S1/C2 pass']]);
	});

	test('the one who compares reads what was printed for a case, as it was printed', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: (_user, n) => n ? { right: [{ case: '1.1', seen: 'fine' }] } : act(attempt('has 1.1 red')), work: { T1: [act(write('a.txt', 'red'), write('1.1', 'red, and green')), say('It is red now.')] } });
		b.save('1.1', 'green');
		await b.run(runOneAi);
		assert.doesNotMatch(b.readBy('compare'), /red, and green/);
		const c = bench({ 'a.txt': 'blue' }, { look: (_user, n) => n ? { right: [{ case: '1.1', seen: 'fine' }] } : act(attempt('has 1.1 red')), work: { T1: [act(write('a.txt', 'red'), write('1.1', 'green')), say('It is red now.')] } });
		await c.run(runOneAi);
		assert.match(c.readBy('compare'), /1\.1\n   Asked for: Make it red\n   Must come out: a\.txt says red\n   Printed: 1\.1 says: green\n   He says he saw: fine/);
	});

	test('a goal that cannot be reached: the reason is masked everywhere', async () => {
		const b = bench({ 'a.txt': 'blue' }, { work: { T1: [act({ name: 'cannot', args: { reason: 'The key SECRET is not valid.' } })] } }, { options: { maxWorkers: 1, verifyAnswersByReading: false, cannotTool: 'cannot' }, mask: t => t.replaceAll('SECRET', '***') });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([r.notReached, JSON.stringify([b.store.events, r]).includes('SECRET')], ['The key *** is not valid.', false]);
	});

	test('the work does not wait for the list, and a list nobody needs any more is not waited for', async () => {
		const points = { points: [{ from: 'request', point: 'Make it red', cases: ['a.txt says red'] }] };
		const b = bench({ 'a.txt': 'blue' }, {
			list: (_user, n) => n < 5 ? act(read('a.txt')) : act({ name: LIST_POINTS_TOOL, args: points }), work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] }
		});
		await b.run(runOneAi);
		const kinds = b.store.events.map(e => e.e);
		assert.ok(kinds.indexOf('before') < kinds.indexOf('req'), 'the first change comes before the list');
		assert.strictEqual(b.count('look'), 1);

		const c = bench({ 'a.txt': 'blue' }, { list: () => act(read('a.txt')), work: { T1: [act({ name: 'cannot', args: { reason: 'There is no red.' } })] } }, { options: { maxWorkers: 1, verifyAnswersByReading: false, cannotTool: 'cannot' } });
		await c.run(runOneAi);
		assert.ok(c.count('list') < 4, `${c.count('list')} calls for a list nobody reads`);
	});

	test('a slow command on the same files is not run again by the one who works; the one who looks runs it once himself, and not twice', async () => {
		const seen: string[] = [];
		const b = bench({ 'a.txt': 'blue' }, {
			look: (user, n) => { seen.push(user); return n > 1 ? { right: [{ case: '1.1', seen: 'red', call: 1, quote: 'exit_code: 0' }] } : act(attempt('has a.txt red')); },
			work: { T1: [act(command('has a.txt red')), act(write('a.txt', 'red')), act(command('has a.txt red')), act(command('has a.txt red')), text => { assert.match(text, /Not run again: this command ran before \(60 s\)[^]*ok/); return say('It is red now.'); }] }
		});
		await slowly(b, async () => { await b.run(runOneAi); });
		assert.deepStrictEqual(b.commands, ['has a.txt red', 'has a.txt red', 'has a.txt red'], 'once before the change, once after it, and once by the one who looks');
		assert.match(seen[0], /WHAT THE OTHER ONE RAN \(how it is run[^]*\$ has a\.txt red\n\(60 s\)/);
		assert.match(seen[1], /^call 1:\nexit_code: 0/);
		assert.match(seen[2], /^call 1 gave this:\n/);
		assert.ok(b.story('action').includes('anyagent_run_command blocked'));
	});

	test('AI-83: all of a long check once more after a change: the AI is asked once, also for one in the background, and sent again it runs', async () => {
		const run = command('node check.mjs dark');
		const inBackground = { ...run, args: { ...run.args, background: true } };
		const b = bench({ 'a.txt': 'blue' }, { work: { T1: [act(run), act(write('a.txt', 'red')), act(inBackground), act(inBackground), say('It is red.')] } });
		const invoke = b.invoke.bind(b);
		b.invoke = call => call.name === RUN_COMMAND_TOOL ? { ...invoke({ ...call, args: { command: 'has a.txt red' } }), text: JSON.stringify({ exit_code: 0, stdout: 'moves: false' }) } : invoke(call);
		await slowly(b, async () => { await b.run(runOneAi); });
		const runs = b.store.events.flatMap(e => e.e === 'action' && e.tool === RUN_COMMAND_TOOL && e.state !== 'running' ? [[e.state === 'blocked', e.notRun]] : []);
		assert.deepStrictEqual(runs, [[false, undefined], [true, 'Not run yet (first only the part that is needed)'], [false, undefined]]);
		assert.strictEqual(b.commands.length, 2);
		assert.ok(b.sent.some(t => /Not started yet[^]*it is all of \\"check\.mjs[^]* once more \(run 2, 1 min 0 s the last time\)/.test(t)));
	});

	/** AI-96: the same check after each repair, each run with a folder of results of its own; it ends with 0 whatever it saw. */
	const rounds = async (turns: readonly IWorkTurn[], printed: (n: number) => string, contents: 'read' | 'fails' | 'none' = 'read', folders?: readonly string[], gives = (n: number): object => ({ exit_code: 0, stdout: printed(n) })) => {
		const results = new Set<string>();
		const of = async (paths: readonly string[]) => contents === 'fails' ? Promise.reject(new Error('no shell')) : new Map(paths.map(p => [p, results.has(p) || p.startsWith('shown/') ? 'folder' : b.files.get(p) ?? '']));
		const b: EngineBench = bench({ 'a.txt': 'blue' }, { work: { T1: [...turns, say('It is red.')] } }, contents === 'none' ? {} : { contents: { of, repository: async () => undefined }, ...(folders ? { folders: () => folders } : {}) });
		const invoke = b.invoke.bind(b);
		let n = 0;
		b.invoke = call => {
			if (call.name !== RUN_COMMAND_TOOL) {
				// (as the real tools say it: the file with its whole path, and by the name that is shown of it)
				const done = invoke(call);
				return { ...done, ...(done.changedFiles ? { made: done.changedFiles.map(f => `shown/${f.replace(/^.*\//, '')}`) } : {}) };
			}
			results.add(`/work/${/OUT=(\S+)/.exec(String(call.args.command))?.[1]}`);
			return { ...invoke({ ...call, args: { command: 'has a.txt e' } }), text: JSON.stringify(gives(++n)) };
		};
		await slowly(b, async () => { await b.run(runOneAi); });
		return {
			b, rows: b.store.events.flatMap(e => e.e === 'action' && e.tool === RUN_COMMAND_TOOL && e.state !== 'running' ? [e.notRun ?? e.state] : []),
			told: b.store.events.flatMap(e => e.e === 'note' && e.told ? [e.told] : [])
		};
	};
	const checkNo = (n: number | string) => command(`cd /work && OUT=out/run-${n} node check.mjs`);
	const inWork = (t: IWorkTurn): IWorkTurn => ({ ...t, tools: t.tools?.map(c => c.args.path ? { ...c, args: { ...c.args, path: `/work/${c.args.path}` } } : c) });
	const SAME_CODE = 'Not run yet (the code is the same as at an earlier run)';

	test('AI-96: the repair was taken back, and the check is to try the same once more: it is asked about before, once; sent again it runs', async () => {
		const back = [act(write('a.txt', 'red }')), act(write('a.txt', 'red'))];
		const turns = [act(write('a.txt', 'red')), act(checkNo(1)), ...back, act(checkNo(2)), act(checkNo(2))];
		const { b, rows, told } = await rounds(turns, () => 'CHECK DONE');
		assert.deepStrictEqual([rows, told, b.commands.length], [['ok', SAME_CODE, 'ok'], ['The changed files are to the letter as they were when "check.mjs" ran the last time'], 2]);
		assert.ok(b.sent.some(t => /Not started yet[^]*ran the last time: a\.txt\. What was changed in between[^]*What is different this time that will change the result\?/.test(t)), 'the one who works reads it');
		// (a file outside the folders of the run, a script for one try: of the others it is known all the same)
		const asks = async (...folders: string[]) => (await rounds([act(write('/tmp/try.mjs', '1')), ...turns.slice(0, -1).map(inWork)], () => 'CHECK DONE', 'read', folders)).rows;
		assert.deepStrictEqual([await asks('/work'), await asks('/other')], [['ok', SAME_CODE], ['ok', 'ok']]);
		// (nobody can say what is in the files: nothing is asked)
		assert.deepStrictEqual([(await rounds([...turns.slice(0, -1)], () => 'CHECK DONE', 'fails')).rows, (await rounds([...turns.slice(0, -1)], () => 'CHECK DONE', 'none')).rows], [['ok', 'ok'], ['ok', 'ok']]);
	});

	test('AI-96: one question, not one of each kind, also when the line has another end the second time; the facts are in it', async () => {
		const run = (end = '') => command(`cd /work && node check.mjs${end}`);
		const says = 'The total is still 118 and not 120. The discount is taken off after the tax, so I will change the order of the two.';
		const seen = ['basket', 'invoice', 'mail'].map(p => `${p} total: 118, items: 3, shown: false`).join('\n');
		const round = (last: string) => [{ ...act(write('a.txt', 'red }')), text: says }, act(write('a.txt', 'red')), act(run(last))];
		const { b, rows, told } = await rounds([...round(''), ...round(''), act(run()), ...round(''), act(run(' | tail -20')), ...round(''), act(run())], () => seen);
		assert.deepStrictEqual([rows, told.length, b.commands.length], [['ok', SAME_CODE, 'ok', 'Not run yet (first only the part that is needed)', 'ok', SAME_CODE, 'ok'], 2, 4]);
		assert.ok(b.sent.some(t => /It ran 3 times with this code\.[^]*After each of the last 3 runs these values were the same: basket\.total 118, invoice\.total 118, mail\.total 118\.[^]*You wrote the same words 4 times/.test(t)), 'the one who works reads the facts');
	});

	test('AI-96: no second question right after the one about a failure that comes again and again', async () => {
		const run = act(command('cd /work && node check.mjs'));
		const turns = [1, 2, 3, 4].flatMap(n => [act(write('a.txt', `red ${n}`)), run, ...(n > 1 ? [run] : [])]);
		const { rows, told } = await rounds([...turns, act(write('a.txt', 'red }')), act(write('a.txt', 'red 4')), run], () => '', 'read', undefined, () => ({ exit_code: 1, stdout: 'FAIL the total is 118 and not 120' }));
		const PART = 'Not run yet (first only the part that is needed)';
		assert.deepStrictEqual([rows, told.length], [['ok', PART, 'ok', PART, 'ok', PART, 'ok', PART], 1]);
	});

	test('AI-99: the whole check once more after a repair is asked about too when each run has another place for its results', async () => {
		const turns = [1, 2].flatMap(n => [act(write('a.txt', `red ${n}`)), act(checkNo(n))]);
		const PART = 'Not run yet (first only the part that is needed)';
		const { b, rows } = await rounds([...turns, act(checkNo(2)), act(write('a.txt', 'red 3')), act(checkNo(3))], () => 'CHECK DONE');
		assert.deepStrictEqual([rows, b.commands.length], [['ok', PART, 'ok', PART], 2]);
		assert.ok(b.sent.some(t => /once more \(run 2, 1 min 0 s the last time\), after a change of a\.txt\.[^]*What differs in the line: another place for its results\./.test(t)), 'the one who works reads it');
		// (a part of it ran in between, and after that something was changed again)
		const part = command('cd /work && OUT=out/run-part node check.mjs --only autoplay');
		assert.deepStrictEqual((await rounds([...turns.slice(0, 2), act(write('a.txt', 'red 2')), act(part), act(write('a.txt', 'red 3')), act(checkNo(3))], () => 'CHECK DONE')).rows, ['ok', 'ok', PART]);
		// (nobody can say what is there, or it is nothing of this run: nothing is asked)
		assert.deepStrictEqual([(await rounds(turns, () => '', 'fails')).rows, (await rounds(turns, () => '', 'none')).rows, (await rounds(turns, () => '', 'read', ['/other'])).rows], [['ok', 'ok'], ['ok', 'ok'], ['ok', 'ok']]);
	});

	test('AI-96: a check in the background is a run too, and one that never came to its end is none', async () => {
		const run = command('cd /work && node check.mjs');
		const inBackground = { ...run, args: { ...run.args, background: true } };
		const wait = { ...run, args: { background_id: 'bg1', wait_sec: 200 } };
		const waitForServer = { ...run, args: { background_id: 'bg0', wait_sec: 5 } };
		const asks = async (end: Record<string, unknown>) => {
			const turns = [act(write('a.txt', 'red')), act(inBackground), act(wait), act(waitForServer), act(write('a.txt', 'red }')), act(write('a.txt', 'red')), act(run)];
			const goesOn = (id: string) => ({ background_id: id, status: 'running in the background' });
			const { rows } = await rounds(turns, () => 'CHECK DONE', 'read', undefined, n => n === 1 ? goesOn('bg1') : n === 3 ? goesOn('bg0') : { ...(n === 2 ? { background_id: 'bg1', command: run.args.command, ...end } : { exit_code: 0 }), duration_ms: 100_000, stdout: 'CHECK DONE' });
			return rows;
		};
		assert.deepStrictEqual([await asks({ exit_code: 0, status: 'succeeded' }), await asks({ exit_code: 143, status: 'stopped after the time limit of 120 s' })], [['ok', 'ok', 'ok', SAME_CODE], ['ok', 'ok', 'ok', 'ok']]);
	});

	test('whoever asks for it again after that gets it: a server may only be ready now', async () => {
		const again = act(command('has a.txt red'));
		const b = bench({ 'a.txt': 'red' }, { work: { T1: [again, again, again, say('It is red.')] } });
		await slowly(b, async () => { await b.run(runOneAi); });
		assert.strictEqual(b.commands.length, 2);
	});

	test('AI-60: what a command said that goes on in the background is not its result', async () => {
		const seen: string[] = [];
		const b = bench({ 'a.txt': 'red' }, {
			look: user => { seen.push(user); return RIGHT; },
			work: { T1: [act(command('has a.txt red')), act(command('has a.txt red')), text => { assert.doesNotMatch(text, /Not run again/); return say('It is red.'); }] }
		});
		const invoke = b.invoke.bind(b);
		let first = true;
		b.invoke = call => {
			if (call.name !== RUN_COMMAND_TOOL || !first) {
				return invoke(call);
			}
			first = false;
			b.meanwhile?.('', 0);
			return { text: JSON.stringify({ success: true, background_id: 'bg1', status: 'running in the background' }, undefined, 2) };
		};
		await slowly(b, async () => { await b.run(runOneAi); });
		assert.strictEqual(b.commands.length, 1, 'the second one ran');
		assert.doesNotMatch(seen[0], /running in the background/);
	});

	test('a proof is put right once at most; after that it is only what the check thinks: nobody corrects it, and it is told', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: () => wrong('has a.txt green'), work: { T1: [act(write('a.txt', 'green')), say('It is done.')] } });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([b.count('look'), b.count('T1')], [2, 2]);
		assert.match(r.finalText, /Not checked:\n- a\.txt says red: the check did not see this happen, it only suspects: It says green/);
		assert.deepStrictEqual(b.commands, ['has a.txt green'], 'the same proof on the same files runs once');
	});

	test('nothing was changed after the finding: its command is not run again', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: () => wrong('has a.txt red'), work: { T1: [act(write('a.txt', 'green')), say('It is done.'), say('It is right.')] } });
		assert.deepStrictEqual([(await b.run(runOneAi)).stopReason, b.commands], ['no_progress', ['has a.txt red']]);
	});

	test('what could not be tried at first and is right later is not open any more', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			look: (_user, n) => n ? RIGHT : { right: [{ case: '1.1', seen: 'pink' }] }, compare: (_user, n) => ({ other: n ? [] : [{ case: '1.1', why: 'pink is not red' }] }), work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] }
		});
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([r.finalText, b.story('got', 'step_state').slice(-2), b.store.job.requirements[0].state], ['It is red now.', ['got T1/S1/C1 pass', 'T1/S1 accepted'], 'met']);
	});

	test('AI-123: three replies nobody can read: the answer names the case that is not checked', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: () => 'It looks fine to me.', work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([b.count('look'), b.story('step_state').at(-1)], [3, 'T1/S1 unproven']);
		assert.match(r.finalText, /Not checked:\n- a\.txt says red: What the check said about this could not be read/);
		assert.doesNotMatch(r.finalText, /Nobody else looked/);
	});

	test('who writes the list reads what the request names', async () => {
		const points = { points: [{ from: 'wish.md', point: 'red', cases: ['a.txt says red'] }] };
		const b = bench({ 'a.txt': 'blue', 'wish.md': 'red, please' }, {
			list: (_user, n) => n ? act({ name: LIST_POINTS_TOOL, args: points }) : act(read('wish.md')), work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] }
		});
		await b.run(runOneAi);
		assert.match(b.readBy('list', 1), /red, please/);
		assert.deepStrictEqual(b.store.job.requirements.map(q => q.quote), ['red']);
	});

	test('without a list from the request the look writes one', async () => {
		const points = { points: [{ from: 'request', point: 'Make it red', cases: ['a.txt says red'] }] };
		const b = bench({ 'a.txt': 'blue' }, {
			list: () => 'I would rather not.', look: (_user, n) => n ? RIGHT : act({ name: LIST_POINTS_TOOL, args: points }),
			work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] }
		});
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([r.stopReason, r.finalText, b.story('got')], ['done', 'It is red now.', ['got T1/S1/C1 pass']]);
	});

	test('while it is corrected a requirement is no verdict; the last look, or the end of the run, says how it stands', async () => {
		const states = (b: EngineBench) => b.store.events.flatMap(e => e.e === 'req_state' ? [[e.state, e.now, e.why, e.missing].filter(x => x).join(' | ')] : []);
		const script = (last: IScript['work']['T1'][number]): IScript => ({ look: () => wrong('has a.txt red'), work: { T1: [act(write('a.txt', 'green')), say('It is done.'), act(write('a.txt', 'red')), last] } });
		const b = bench({ 'a.txt': 'blue' }, script(say('It is red now.')));
		await b.run(runOneAi);
		assert.deepStrictEqual(states(b), ['not_met | a.txt says red: It says green', 'open | correcting | a.txt says red: It says green', 'met']);
		const stopped: EngineBench = bench({ 'a.txt': 'blue' }, script(() => { stopped.stop.cancel(); return say('It is red now.'); }));
		await stopped.run(runOneAi);
		const outdated = 'It was wrong before the last changes (a.txt says red: It says green), and it was not checked again';
		assert.deepStrictEqual([states(stopped).at(-1), stopped.story('end')], [`open | not_checked | ${outdated}`, ['end stopped']]);
		// what was open goes on being corrected with Continue
		const two = bench({ 'a.txt': 'green' }, { work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } }, {}, stopped.store.events);
		await two.run(runOneAi);
		assert.deepStrictEqual(states(two).slice(-2), [`open | correcting | ${outdated}`, 'met']);
		assert.match(two.readBy('T1', 0), /Open since then:\n[^]*- "[^"]*": It was wrong before the last changes \(a\.txt says red: It says green\)/);
	});

	test('a requirement nobody could try is not called met', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: () => ({ not_tried: [{ case: '1.1', why: 'it needs a screen' }] }), work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([b.store.job.requirements.map(q => [q.state, q.now, q.why]), r.open, b.count('T1')], [[['open', 'not_checked', 'a.txt says red: could not be tried: it needs a screen']], [], 2]);
	});

	test('Run commands is off: said once at the first command that is refused, and no try that cannot change anything', async () => {
		const read: string[] = [];
		const refused = act(command('npm run build'));
		const b: EngineBench = bench({ 'a.txt': 'blue' }, { look: () => ({ not_tried: [{ case: '1.1', why: 'it has to be run' }] }), work: { T1: [act(write('a.txt', 'red')), refused, text => { read.push(text); return refused; }, text => { read.push(text); return say('It is red now. It was not built.'); }] } }, { runCheck: undefined });
		b.refuse = 'Not run: nobody answered.';
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([b.story('note').length, b.count('T1'), read.map(t => /Not run: nobody answered\.\n\nRun commands is off for this card/.test(t))], [1, 4, [true, true]]);
		assert.match(b.story('note')[0], /Switch Run commands on in the card to have that done/);
		assert.match(r.finalText, /Not checked:\n- The finished work was only read/);
	});

	/** What was suspected is case 2.1. */
	const NOTHING_IN_IT = { right: [...RIGHT.right, { case: '2.1', seen: 'nothing is written' }] };
	/** `on: 'none'`: it belongs to no case of the list. */
	const suspects = (is: 'right' | 'wrong', on = 'none'): IScript => ({
		faults: () => ({ faults: [{ must: 'b.txt is not there: nothing is written', from: 'a new folder has no b.txt', what: 'a.js:1 writes it all the same' }, { must: '', from: 'a.js', what: 'a guess' }, { must: 'a.js gets 7', what: 'a guess: nothing here gives a number' }] }),
		look: (_user, n) => n < 2 ? act(attempt('has a.js red')) : { ...(is === 'right' ? NOTHING_IN_IT : RIGHT), ...(is === 'wrong' ? { right: RIGHT.right.filter(x => x.case !== on), wrong: [{ case: on, seen: 'tried', what: 'It is written', proof: 'has b.txt here' }] } : {}) },
		work: { T1: [act(write('a.js', 'red')), say('It is red now.'), ...(is === 'wrong' ? [act(write('b.txt', 'here')), say('It is red.')] : [])] }
	});

	test('somebody reads the changes meanwhile: the look finds out whether he is right; when he is not, nothing is left of it', async () => {
		const fine = bench({ 'a.js': 'blue' }, suspects('right'));
		const r = await fine.run(runOneAi);
		assert.match(fine.readBy('faults'), /=== THE REQUEST[^]*-blue[^]*\+red/);
		const told = [0, 1, 2, 3].map(n => fine.readBy('look', n)).filter(t => /tried nothing, thinks that this goes wrong/.test(t));
		assert.match(told[0], /Each is a case of your list from now on:\n- 2\.1 He says this goes wrong: a\.js:1 writes it all the same\n  The situation: b\.txt is not there: nothing is written\n  What leads there: a new folder has no b\.txt\n[^]*\nThis does not end the check\. Go on with the list\./);
		assert.doesNotMatch(told[0], /a guess/);
		assert.deepStrictEqual([r.finalText, r.stopReason, fine.count('faults'), fine.count('compare'), fine.count('T1'), fine.store.job.requirements.map(x => x.title)], ['It is red now.', 'done', 1, 1, 2, ['Make it red']]);
		assert.deepStrictEqual([r.notices, fine.store.events.flatMap(e => e.e === 'note' && e.progress ? [e.text] : [])], [[REST_WAS_READ], ['Suspected by whoever read the changes: 1) b.txt is not there: nothing is written He says: a.js:1 writes it all the same', 'Suspected, and not found wrong: b.txt is not there: nothing is written (seen: shown for 2.1)']]);
	});

	test('AI-121, AI-123: a reply nobody can read does not lose what the one who reads the changes suspects', async () => {
		let isBroken = false;
		const script = suspects('right');
		const b = bench({ 'a.js': 'blue' }, {
			...script,
			faults: async (user, n) => { for (let i = 0; i < 200 && !isBroken; i++) { await new Promise(done => setTimeout(done, 1)); } return (script.faults as (user: string, n: number) => object)(user, n); },
			look: (_user, n) => { isBroken ||= n === 2; return n < 2 ? act(attempt('has a.js red')) : n === 2 ? 'It looks fine to me.' : n === 3 ? RIGHT : NOTHING_IN_IT; }
		});
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([[3, 4].map(n => /for these cases only: ([\d., ]*\d)/.exec(b.readBy('look', n))?.[1]), r.stopReason, b.count('T1')], [['1.1', '2.1'], 'done', 2]);
		assert.match(b.story('note').at(-1)!, /Suspected, and not found wrong: b\.txt is not there: nothing is written \(seen: /);
	});

	test('AI-121: a suspicion told in between is not forgotten: the look is asked for it, and what nobody tried is said', async () => {
		const run = async (...replies: object[]) => {
			const b = bench({ 'a.js': 'blue' }, { ...suspects('wrong'), look: (_user, n) => n < 2 ? act(attempt('has a.js red')) : replies[Math.min(n - 2, replies.length - 1)] });
			const r = await b.run(runOneAi);
			return { b, r, asked: Array.from({ length: b.count('look') }, (_, n) => b.readBy('look', n)).filter(t => /Your reply says nothing about these cases: 2\.1\./.test(t)).length, notes: b.store.events.flatMap(e => e.e === 'note' && /, and /.test(e.text) ? [e.text] : []) };
		};
		const isWrong = { wrong: [{ case: '2.1', seen: 'tried', what: 'It is written', proof: 'has b.txt here' }] };
		const forgotten = await run(RIGHT, isWrong);
		assert.match(forgotten.b.readBy('T1', 2), /2\. Nothing else is wrong \(AnyAgent\)\n   Wrong: It is written\n/);
		assert.deepStrictEqual([forgotten.r.finalText, forgotten.asked, forgotten.notes, forgotten.b.store.job.requirements.flatMap(x => x.doneWhen)], ['It is red.', 1, [], ['a.txt says red', 'Also found: It is written']]);

		const never = await run(RIGHT);
		const text = 'Suspected by whoever read the changes, and nobody tried it: b.txt is not there: nothing is written';
		assert.deepStrictEqual([never.r.stopReason, never.b.count('T1'), never.r.notices, never.b.store.job.requirements.length], ['done', 2, [REST_WAS_READ, text], 1]);

		const leadsNowhere = await run({ ...RIGHT, not_tried: [{ case: '2.1', why: 'every folder here has a b.txt' }] });
		assert.deepStrictEqual([leadsNowhere.asked, leadsNowhere.r.notices, leadsNowhere.notes, leadsNowhere.b.store.job.requirements.length], [0, [REST_WAS_READ], ['Suspected, and not found wrong: b.txt is not there: nothing is written (could not be tried: every folder here has a b.txt)'], 1]);
	});

	test('AI-130: one cause that shows in two places: each place goes back, runs again after the corrections, and one that is left is not done', async () => {
		const run = async (last: object, ...repair: IWorkTurn[]) => {
			const b = bench({ 'a.js': 'blue' }, {
				faults: () => ({ faults: ['b', 'c'].map(f => ({ must: `${f}.txt says here`, from: 'a new folder', what: `a.js:1 empties ${f}.txt.` })) }),
				look: (_user, n) => n < 2 ? act(attempt('has a.js red')) : { ...RIGHT, wrong: [{ case: '2.1', seen: 'tried b', what: 'The shared code empties it', proof: 'has b.txt here' }, { case: '2.2', what: 'same as 2.1', ...last }] },
				work: { T1: [act(write('a.js', 'red')), say('It is red now.'), ...repair, say('It is red.')] }
			});
			const r = await b.run(runOneAi);
			return { r, told: b.readBy('T1', 2), got: b.story('got').slice(-3), commands: b.commands.filter(c => c === 'has c.txt here').length };
		};
		const c = { seen: 'tried c', proof: 'has c.txt here' };
		const one = await run(c, act(write('b.txt', 'here')));
		assert.match(one.told, /Wrong: The shared code empties it\n[^]*has b\.txt here[^]*Wrong: a\.js:1 empties c\.txt\. The situation: c\.txt says here\n   Seen: tried c\n[^]*has c\.txt here/);
		assert.doesNotMatch(one.told, /same as/);
		assert.deepStrictEqual([one.r.stopReason, one.got, one.commands], ['no_progress', ['got T1/S1/C1 pass', 'got T1/S1/C2 pass', 'got T1/S1/C3 fail'], 3]);
		// (what fails then ran once more by itself)
		assert.match(one.r.finalText, /Also wrong now:\n- a\.js empties c\.txt\. The situation: c\.txt says here\n/);

		const both = await run(c, act(write('b.txt', 'here')), act(write('c.txt', 'here')));
		assert.deepStrictEqual([both.r.stopReason, both.got], ['done', ['got T1/S1/C1 pass', 'got T1/S1/C2 pass', 'got T1/S1/C3 pass']]);

		// nobody shows the other place to be right again: it is not checked, and the answer says so
		const unseen = await run({}, act(write('b.txt', 'here')));
		assert.deepStrictEqual(unseen.got, ['got T1/S1/C1 pass', 'got T1/S1/C2 pass', 'got T1/S1/C3 not_run']);
		assert.match(unseen.r.finalText, /\nNot checked:\n- a\.js:1 empties c\.txt/);
	});

	test('... and when he is right it goes back, with the case it belongs to or as something beside the list', async () => {
		const beside = bench({ 'a.js': 'blue' }, suspects('wrong'));
		await beside.run(runOneAi);
		assert.match(beside.readBy('T1', 2), /\d\. Nothing else is wrong \(AnyAgent\)\n   Wrong: It is written\n   Seen: tried\n   This command shows it/);
		const mine = bench({ 'a.js': 'blue' }, suspects('wrong', '1.1'));
		const r = await mine.run(runOneAi);
		assert.match(mine.readBy('T1', 2), /1\. Make it red\n   Wrong: a\.txt says red\. It is written/);
		assert.deepStrictEqual([r.finalText, r.stopReason], ['It is red.', 'done']);
	});

	test('the look is through before the one who reads the changes: it is told after its reply, and what it said is compared meanwhile', async () => {
		let compared = false;
		const b = bench({ 'a.js': 'blue' }, {
			...suspects('right'), look: (_user, n) => n ? NOTHING_IN_IT : RIGHT, compare: () => { compared = true; return { other: [] }; },
			faults: async () => { for (let i = 0; i < 200 && !compared; i++) { await new Promise(done => setTimeout(done, 1)); } return { faults: compared ? [{ must: 'x', from: 'y', what: 'z' }] : [] }; }
		});
		const r = await b.run(runOneAi);
		assert.match(b.readBy('look', 1), /- 2\.1 He says this goes wrong: z\n  The situation: x\n/);
		assert.deepStrictEqual([r.stopReason, r.finalText, b.count('look'), b.count('compare')], ['done', 'It is red now.', 2, 2]);
	});

	test('AI-121: who reads the changes does not wait for a try on the finished work, and never reads the files from before', async () => {
		const [reads, until] = [[] as string[], async (is: () => boolean) => { for (let i = 0; i < 300 && !is(); i++) { await new Promise(done => setTimeout(done, 1)); } }];
		let running = '';
		const b: EngineBench = bench({ 'a.js': 'blue' }, {
			list: AS_OLD, look: (_user, n) => n ? RIGHT : act(attempt('has a.js red', true)), work: { T1: [act(write('a.js', 'red')), say('It is red now.')] },
			faults: async (_user, n) => { await until(() => running === ['old', 'new', ''][n]); return n < 2 ? act({ name: 'read_file', args: { path: 'a.js' } }) : { faults: [] }; }
		}, {
			read: async () => { reads.push(`${running}: ${b.files.get('a.js')}`); return { text: 'read' }; },
			runCheck: async command => {
				if (command.startsWith(PRINTS)) {
					return { exitCode: 0, output: command.slice(PRINTS.length + 1), ms: 1, changed: [] };
				}
				running = b.files.get('a.js') === 'blue' ? 'old' : 'new';
				await (running === 'old' ? new Promise(done => setTimeout(done, 20)) : until(() => reads.length > 1));
				running = '';
				return { exitCode: 0, output: 'ok', ms: 1, changed: [] };
			}
		});
		await b.run(runOneAi);
		assert.deepStrictEqual([reads.length, reads.map(x => x.split(': ')[1]), reads[1]], [2, ['red', 'red'], 'new: red']);
	});

	test('AI-121: what nobody ran again is said in the notes of the run, and in the answer where that says more than the AI did', async () => {
		const run = async (file: string, faults: () => object | string, look: () => object) => {
			const { finalText, notices } = await bench({ [file]: 'blue' }, { faults, look, work: { T1: [act(write(file, 'red')), say('It is red now.')] } }).run(runOneAi);
			return [finalText.endsWith(`\n\n${notices.at(-1)}`), notices];
		};
		const notSeen = () => ({ not_tried: [{ case: '1.1', why: 'nothing opens it' }] });
		assert.deepStrictEqual(await Promise.all([run('a.js', () => ({ faults: [] }), () => RIGHT), run('a.js', () => 'It looks fine.', () => RIGHT), run('a.js', () => ({ faults: [] }), notSeen), run('a.txt', () => ({ faults: [] }), () => RIGHT)]),
			[[false, [REST_WAS_READ]], [false, [REST_NOT_READ]], [true, [REST_WAS_READ]], [false, []]]);
	});

	test('Stop while it waits for the one who reads the changes: what the look proved is kept', async () => {
		const b: EngineBench = bench({ 'a.js': 'blue' }, { look: () => wrong('has a.js red'), faults: async () => { await new Promise(done => setTimeout(done, 30)); b.stop.cancel(); return { faults: [] }; }, work: { T1: [act(write('a.js', 'green')), say('It is red now.')] } });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([r.stopReason, b.story('got'), b.store.job.requirements[0].state], ['cancelled', ['got T1/S1/C1 fail'], 'not_met']);
	});

	test('a suspicion that is told after the look has proved something: both go back', async () => {
		let compared = false;
		const b = bench({ 'a.js': 'blue' }, {
			...suspects('wrong'), compare: () => { compared = true; return { other: [] }; },
			look: (_user, n) => n ? { wrong: [{ case: '2.1', what: 'It is written', seen: 'tried', proof: 'has b.txt here' }] } : wrong('has a.js red'),
			faults: async () => { for (let i = 0; i < 200 && !compared; i++) { await new Promise(done => setTimeout(done, 1)); } return { faults: [{ must: 'x', from: 'y', what: 'z' }] }; },
			work: { T1: [act(write('a.js', 'green')), say('It is red now.'), act(write('a.js', 'red'), write('b.txt', 'here')), say('It is red.')] }
		});
		const r = await b.run(runOneAi);
		assert.match(b.readBy('look', 1), /- 2\.1 He says this goes wrong: z\n  The situation: x\n/);
		assert.match(b.readBy('T1', 2), /It says green[^]*has a\.js red[^]*It is written[^]*has b\.txt here/);
		assert.deepStrictEqual([r.stopReason, r.finalText], ['done', 'It is red.']);
	});

	test('Stop: what was only claimed, disproved or not compared yet is no verdict', async () => {
		const claims = async (proof: string) => {
			const b: EngineBench = bench({ 'a.txt': 'blue' }, { look: (_user, n) => { if (n) { b.stop.cancel(); } return n ? RIGHT : wrong(proof); }, work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
			const r = await b.run(runOneAi);
			return [r.stopReason, b.story('got'), b.store.job.requirements[0].state, /not met/.test(r.finalText)];
		};
		assert.deepStrictEqual(await claims('has a.txt red'), ['cancelled', ['got T1/S1/C1 not_run'], 'open', false], 'its proof ends with 0');

		const b: EngineBench = bench({ 'a.txt': 'blue' }, { look: () => RIGHT, compare: () => { b.stop.cancel(); return { other: [] }; }, work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
		await b.run(runOneAi);
		assert.deepStrictEqual([b.story('got'), b.store.job.requirements[0].state], [['got T1/S1/C1 not_run'], 'open'], 'not compared');
	});

	test('Stop while the corrections are tried: what was wrong before is told again, also to the next run', async () => {
		const one = bench({ 'a.txt': 'blue' }, { look: () => wrong('has a.txt red'), work: { T1: [act(write('a.txt', 'green')), say('It is done.'), act(write('a.txt', 'dark green')), say('It is done.')] } });
		one.meanwhile = () => { if (one.commands.length === 2) { one.stop.cancel(); } };
		const r = await one.run(runOneAi);
		const { state, missing } = one.store.job.requirements[0];
		assert.deepStrictEqual([r.stopReason, state, missing], ['cancelled', 'not_met', 'a.txt says red: It says green']);
		const two = bench({ 'a.txt': 'dark green' }, { work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } }, {}, one.store.events);
		await two.run(runOneAi);
		assert.match(two.readBy('T1', 0), /Open since then:[^]*- "Make it red" is not met: a\.txt says red: It says green/);
	});

	test('the project lies in a folder called "test": its programs are programs all the same, and called as in the project', async () => {
		const at = '/me/test/shop';
		const b = bench({ [`${at}/a.js`]: 'blue' }, { look: () => RIGHT, work: { T1: [act(write(`${at}/a.js`, 'red')), say('It is red now.')] } }, { folders: () => [at] });
		await b.run(runOneAi);
		assert.deepStrictEqual([b.count('faults'), b.store.job.requirements.length], [1, 1]);
	});

	test('a JSON answer, and the time is over while somebody looks: the answer counts, and it does not say that nobody looked', async () => {
		const late = async (reply: object) => { await new Promise(done => setTimeout(done, 400)); return reply; };
		const b = bench({ 'a.txt': 'red' }, { look: (_user, n) => n ? late(RIGHT) : wrong('has a.txt red'), work: { T1: [act({ name: 'answer', args: { answer: { color: 'red' } } })] } }, { options: { maxWorkers: 1, verifyAnswersByReading: false, answerTool: 'answer' }, limits: { maxSteps: Infinity, timeLimitMs: 300 } });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([r.answer, /Nobody else looked/.test(r.finalText), /was stopped before its end/.test(r.finalText)], [{ color: 'red' }, false, true], r.finalText);
	});

	test('Continue: a fault beside the list can be tried again, for its case says what must not happen', async () => {
		const one = bench({ 'a.js': 'blue' }, { ...suspects('wrong'), work: { T1: [act(write('a.js', 'red')), say('It is red now.'), act(write('b.txt', 'nothing')), say('It is red.')] } });
		await one.run(runOneAi);
		assert.strictEqual(one.store.job.requirements[1].missing, 'Also found: It is written');
		const two = bench({ 'a.js': 'red', 'b.txt': 'nothing' }, { work: { T1: [act(write('b.txt', 'here')), say('It is red now.')] } }, {}, one.store.events);
		await two.run(runOneAi);
		assert.match(two.readBy('look', 0), /2\.1 This does not happen: It is written/);
	});

	test('nobody wrote the list: the look is asked for it, also when AnyAgent has points of its own', async () => {
		const b = bench({ 'a.json': 'blue' }, { list: () => ({}), look: (_user, n) => n === 1 ? act({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'Make it red', cases: ['a.json says red'] }] } }) : n ? { right: [{ case: '2.1', seen: 'red' }] } : { right: [{ case: '1.1', seen: 'as before' }] }, work: { T1: [act(write('a.json', 'red')), say('It is red now.')] } });
		await b.run(runOneAi);
		assert.match(b.readBy('look', 1), /First write your list with list_points/);
	});

	test('AI-92: a sentence of the request that is in no point is asked about by its number; what is added then is tried like the rest', async () => {
		const points = (point: string, text: string, more = {}) => act({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point, cases: [text] }], ...more } });
		const request = 'Make it red.\nThis must not break:\n- The second file stays small.\n- Its title was green once.';
		const world = (...then: (object | string)[]) => bench({ 'a.txt': 'blue' }, { list: (_user, n) => n ? then[n - 1] : points('Make it red', 'a.txt says red'), look: () => RIGHT, work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } }, { request, userMessage: request });
		const cases = (b: EngineBench) => b.store.job.requirements.map(r => r.doneWhen[0]);
		const added = world(points('The second file stays small', 'the second file is small', { only_told: [2] }));
		await added.run(runOneAi);
		assert.match(added.readBy('list', 1), /nowhere in your list:\n\nThis must not break:\n1\. The second file stays small\.\n2\. Its title was green once\.\n\nCall/);
		assert.deepStrictEqual([added.count('list'), cases(added)], [2, ['a.txt says red', 'the second file is small']]);
		assert.match(added.readBy('look', 0), /2\.1 the second file is small/);
		// "complete" is no answer: it is asked once more, and then the list stays as it is
		const lazy = world('complete', 'complete');
		await lazy.run(runOneAi);
		assert.match(lazy.readBy('list', 2), /1\. The second file stays small\.\n2\. Its title/);
		assert.deepStrictEqual([lazy.count('list'), cases(lazy)], [3, ['a.txt says red']]);
		const late = world('complete', points('The second file stays small', 'the second file is small', { only_told: [2] }));
		await late.run(runOneAi);
		assert.deepStrictEqual([late.count('list'), cases(late)], [3, ['a.txt says red', 'the second file is small']]);
		// two calls in one turn: he is asked when both are in, and the second is no answer to a question he has not read
		const two = bench({ 'a.txt': 'blue' }, { list: (_user, n) => n ? act({ name: LIST_POINTS_TOOL, args: { points: [], only_told: [1] } }) : act(...['Make it red', 'The second file stays small'].map(point => ({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point, cases: [] }] } }))), look: () => RIGHT, work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } }, { request, userMessage: request });
		await two.run(runOneAi);
		assert.match(two.readBy('list', 1), /^The words[^\n]*\n\nThis must not break:\n1\. Its title was green once\.\n\nCall/);
		assert.deepStrictEqual([two.count('list'), two.store.job.requirements.length, two.story('note')], [2, 2, []]);
	});

	test('AI-92: no answer about these sentences, an error of the server or no end of it: the run goes on, and the record says that nobody went through them', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const request = 'Make it red.\n- The second file stays small.';
		const after = async (second: () => object | string | Promise<string>) => {
			const b = bench({ 'a.txt': 'blue' }, { list: (_user, n) => n ? second() as object : act({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'Make it red', cases: ['a.txt says red'] }] } }), look: () => RIGHT, work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } }, { request, userMessage: request });
			const from = Date.now();
			const r = await b.run(runOneAi);
			assert.ok(Date.now() - from < 200_000);
			return [r.stopReason, b.store.job.end?.state, b.store.job.requirements.map(x => x.state), b.count('look') > 0, b.story('note')];
		};
		const goesOn = (note: string[]) => ['done', 'done', ['met'], true, note];
		const said = ['note: The list was not compared with every sentence of the request. Nobody said whether these are in it or ask for nothing (1): "The second file stays small."'];
		assert.deepStrictEqual(await after(() => ({ status: 400, error: 'no' })), goesOn(said));
		assert.deepStrictEqual(await after(() => new Promise<string>(() => { })), goesOn(said));
		assert.deepStrictEqual(await after(() => 'complete'), goesOn(said));
		assert.deepStrictEqual(await after(() => act({ name: LIST_POINTS_TOOL, args: { points: [], only_told: [1] } })), goesOn([]));
	}));

	test('AI-92: Stop while he is asked: the record says it too', async () => {
		const request = 'Make it red.\n- The second file stays small.';
		const b: EngineBench = bench({ 'a.txt': 'blue' }, { list: (_user, n) => { if (n) { b.stop.cancel(); return new Promise<string>(() => { }); } return act({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'Make it red', cases: ['a.txt says red'] }] } }); }, work: { T1: Array.from({ length: 40 }, () => act(read('a.txt'))) } }, { request, userMessage: request });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([r.stopReason, b.store.job.requirements.length, b.story('note').length], ['cancelled', 1, 1]);
	});

	test('AI-92: what goes into the list of the look with the words of the user is shown to it', async () => {
		const request = 'Make it red.\n- The second file stays small.\n- Its title was green once.';
		const points = (args: Record<string, unknown>) => act({ name: LIST_POINTS_TOOL, args });
		const red = [{ from: 'request', point: 'Make it red', cases: ['a.txt says red'] }];
		const b = bench({ 'a.txt': 'blue' }, { list: () => ({ status: 400, error: 'no' }), look: (_user, n) => n === 0 ? points({ points: red }) : n === 1 ? points({ points: [], only_told: [2] }) : n === 2 ? points({ points: red }) : RIGHT, work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } }, { request, userMessage: request });
		await b.run(runOneAi);
		assert.match(b.readBy('look', 3), /^Your list now:\n1\. \(request\) Make it red\n[^]*2\.1 What the request asks for with these words is so: "The second file stays small\."/);
	});

	test('AI-92: the look that has to write the list itself is asked too, and goes on', async () => {
		const request = 'Make it red.\n- The second file stays small.';
		const b = bench({ 'a.txt': 'blue' }, { list: () => 'I would rather not.', look: (_user, n) => n > 1 ? RIGHT : act({ name: LIST_POINTS_TOOL, args: n ? { points: [], only_told: [1] } : { points: [{ from: 'request', point: 'Make it red', cases: ['a.txt says red'] }] } }), work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } }, { request, userMessage: request });
		const r = await b.run(runOneAi);
		assert.match(b.readBy('look', 1), /\n1\. The second file stays small\.\n\nCall/);
		assert.doesNotMatch(b.readBy('look', 2), /The second file stays small/);
		assert.strictEqual(r.finalText, 'It is red now.');
	});

	test('nobody reads the changes when there are none, and a reply nobody can read stops nothing', async () => {
		const question = bench({ 'a.txt': 'blue' }, { work: { T1: [act(read('a.txt')), say('It is blue.')] } });
		await question.run(runOneAi);
		const b = bench({ 'a.js': 'blue' }, { faults: () => 'It looks fine.', look: () => RIGHT, work: { T1: [act(write('a.js', 'red')), say('It is red now.')] } });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([question.count('faults'), b.count('faults'), r.finalText, r.stopReason], [0, 2, 'It is red now.', 'done']);
	});

	test('a run without commands: the look reads, that is said once, and nothing goes back because it was not run', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: (_user, n) => n ? RIGHT : act(read('a.txt')), compare: () => ({ other: [], nothing_seen: ['1.1'] }), work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } }, { runCheck: undefined });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([r.stopReason, b.commands, b.count('look'), b.story('step_state').at(-1)], ['done', [], 2, 'T1/S1 unproven']);
		assert.strictEqual(r.finalText, 'It is red now.\n\nNot checked:\n- The finished work was only read and not tried: Run commands is off for this card\n\n"Not checked" does not mean wrong. Try what matters to you.');
		assert.match(b.sent.find(t => /HOW YOU LOOK/.test(t))!, /Everything that only shows when it is run, or that only a command can do/);
		assert.match(b.readBy('look', 1), /red/);
		assert.match(b.readBy('look', 0), /It is red now/);
	});

	test('a card with a JSON answer: the look tries the answer, and what is wrong goes back before it is taken', async () => {
		const answer = (color: string) => act({ name: 'answer', args: { answer: { color } } });
		const b = bench({ 'a.txt': 'red' }, {
			look: (_user, n) => n ? { wrong: [{ case: '1.1', what: 'It says green', call: 1, quote: 'color: green' }] } : act({ name: TRY_COMMAND_TOOL, args: { command: 'node show.js "$ANSWER"' } }),
			seenAgain: () => ({ right: [{ n: 1, quote: 'color: red' }] }), work: { T1: [answer('green'), answer('red')] }
		}, { options: { maxWorkers: 1, verifyAnswersByReading: false, answerTool: 'answer' }, runCheck: async command => ({ exitCode: 0, output: /color":\s*"red/.test(command) ? 'color: red' : 'color: green', ms: 1, changed: [] }) });
		const r = await b.run(runOneAi);
		assert.match(b.readBy('T1', 1), /Somebody else tried your work/);
		assert.deepStrictEqual([r.answer, r.stopReason, b.count('T1')], [{ color: 'red' }, 'done', 2]);
	});

	test('Stop while it works and while somebody looks: stopped, and what is done stays', async () => {
		const works = bench({ 'a.txt': 'blue' }, { work: { T1: [act(write('a.txt', 'red')), () => { works.stop.cancel(); return act(write('a.txt', 'pink')); }] } });
		const one = await works.run(runOneAi);
		assert.deepStrictEqual([one.stopReason, works.story('end'), works.files.get('a.txt'), works.count('look')], ['cancelled', ['end stopped'], 'red', 0]);

		const looks = bench({ 'a.txt': 'blue' }, { look: () => { looks.stop.cancel(); return RIGHT; }, work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
		const two = await looks.run(runOneAi);
		assert.deepStrictEqual([two.stopReason, looks.story('end'), looks.files.get('a.txt')], ['cancelled', ['end stopped'], 'red']);
	});

	test('Continue: the same list, what was open is told, and the changes of both runs are looked at', async () => {
		const one = bench({ 'a.txt': 'blue' }, { look: () => wrong('has a.txt red'), work: { T1: [act(write('a.txt', 'green')), say('It is done.'), act(write('a.txt', 'dark green')), say('It is done.')] } });
		await one.run(runOneAi);
		const two = bench({ 'a.txt': 'dark green' }, { work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } }, {}, one.store.events);
		const r = await two.run(runOneAi);
		assert.match(two.readBy('T1', 0), /You began this work in an earlier run[^]*Open since then:\n- "Make it red" is not met/);
		assert.deepStrictEqual([r.stopReason, r.open, two.count('list'), two.count('look'), two.story('end')], ['done', [], 0, 1, ['end not_done', 'end done']]);
	});

	test('a long conversation: the older steps become a summary with fixed parts, and the work goes on with it', async () => {
		const steps = Array.from({ length: 12 }, (_, i) => act(write(`f${i}.txt`, `${i} `.repeat(400))));
		const b = bench({ 'a.txt': 'blue' }, {
			summary: () => 'GOAL: make it red\nDONE: twelve files\nNEXT: a.txt', work: { T1: [...steps, act(write('a.txt', 'red')), say('It is red now.')] }
		}, { loop: { systemPrompt: 'THE WORKER', effort: 'default', tools: [tool('read_file'), tool('write_file')], longRun: { foldAtChars: 5000 } } });
		const r = await b.run(runOneAi);
		assert.ok(b.count('summary') > 0);
		assert.match(b.readBy('summary', 0), /Make it red[^]*f0\.txt/);
		assert.ok(b.sent.some(t => t.includes('NEXT: a.txt') && !t.includes('f0.txt')), 'the worker reads the summary and not the first steps');
		assert.deepStrictEqual([r.stopReason, r.finalText, b.files.get('a.txt')], ['done', 'It is red now.', 'red']);
	});

	test('a server that says nothing: an error, no answer that sounds finished', async () => {
		const b = bench({ 'a.txt': 'blue' }, { work: { T1: [act(write('a.txt', 'red')), () => ({ status: 400, error: 'bad request' }) as object] } });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([r.stopReason, b.story('end'), b.count('look')], ['error', ['end error'], 0]);
	});

	suite('AI-125: a slip in the list', () => {
		const PRICE = 'The parcel of 1 kg costs 8.90';
		const list = { tools: [{ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'The price is by the table: 8.90, and 0.90 more for each further half kilo', cases: [PRICE, 'The price has a sign'] }] } }] };
		const ASKED = 'The price is by the table: 8.90, and 0.90 more for each further half kilo. It has a sign.';
		const other = (more = {}) => ({ cases: [{ case: '1.1', is: 'other', words: '8.90, and 0.90 more for each further half kilo', steps: '8.90 + 0.90 = 9.80', text: 'The parcel of 1 kg costs 9.80', ...more }] });
		// (by the letters the case of the list is A here)
		const B = { cases: [{ case: '1.1', steps: '8.90 + 0.90 = 9.80', is: 'B' }] };
		const run = async (o: Partial<IScript>, prints = 'costs 9.80') => {
			const b = bench({ 'a.txt': 'blue' }, {
				list: (_user, n) => n ? say('') : list, bare: true,
				look: (_user, n) => n ? { wrong: [{ case: '1.1', what: 'It costs something else than 8.90', call: 1, quote: `case 1.1: ${prints}` }], right: [{ case: '1.2', call: 1, quote: 'case 1.2: sign EUR' }] } : act(attempt(`${PRINTS} case 1.1: ${prints} / case 1.2: sign EUR`)),
				work: { T1: [act(write('a.txt', 'red')), say('It has a price now.'), say('It stays.')] }, ...o
			}, { request: ASKED, userMessage: ASKED });
			const r = await b.run(runOneAi);
			const cases = b.store.job.tasks[0].steps[0].cases;
			return { b, r, cases, got: b.story('got') };
		};

		test('two who do not know what the work gives come to another result: the case is put right, and nothing goes back to work', async () => {
			const { b, r, cases, got } = await run({ recount: () => other(), choose: () => B });
			assert.deepStrictEqual([r.finalText, r.stopReason, b.count('T1')], ['It has a price now.', 'done', 2]);
			assert.deepStrictEqual(cases.map(c => [c.what, c.out?.why]), [
				[PRICE, 'The list had a slip here. By the words "8.90, and 0.90 more for each further half kilo": 8.90 + 0.90 = 9.80. The case says now: The parcel of 1 kg costs 9.80'], ['The price has a sign', undefined], ['The parcel of 1 kg costs 9.80', undefined]
			]);
			assert.strictEqual(got.filter(g => / pass$/.test(g)).length, 2);
			assert.ok(b.store.job.requirements[0].doneWhen.includes('The parcel of 1 kg costs 9.80'));
			// (neither of them reads what came out)
			for (const who of ['recount', 'choose'] as const) {
				assert.doesNotMatch(b.readBy(who), /case 1\.1: costs|something else than/);
			}
		});

		test('only the first one comes to it: the list stands, and it goes back to work', async () => {
			const { b, cases } = await run({ recount: () => other(), choose: () => ({ cases: [{ case: '1.1', is: 'none' }] }) });
			assert.deepStrictEqual([cases.map(c => c.out), b.count('T1') > 2], [[undefined, undefined], true]);
		});

		test('no correction: it is another example, or it asks for less', async () => {
			for (const more of [{ text: 'The letter of 5 g is sent to Rome' }, { text: 'The parcel costs' }, { steps: '' }]) {
				const { b, cases } = await run({ recount: () => other(more), choose: () => B });
				assert.deepStrictEqual([cases.map(c => c.out), b.count('choose')], [[undefined, undefined], 0], JSON.stringify(more));
			}
		});

		test('the words are not exact: the second one decides, and they are not told as a quotation', async () => {
			const { cases } = await run({ recount: () => other({ words: 'the table of the project' }), choose: () => B });
			assert.strictEqual(cases[0].out?.why, 'The list had a slip here. Worked out anew: 8.90 + 0.90 = 9.80. The case says now: The parcel of 1 kg costs 9.80');
			const { cases: same } = await run({ recount: () => other({ words: 'the table of the project' }), choose: () => ({ cases: [{ case: '1.1', is: 'none' }] }) });
			assert.strictEqual(same[0].out, undefined);
		});

		test('the same came out before the work: the slip is put right first, and it is told as no older problem', async () => {
			const { b, r, cases } = await run({ recount: () => other(), choose: () => B, older: () => ({ things: [{ n: 1, is: 'older', line: 'case 1.1: costs 9.80', title: 'The price is wrong', how: 'Run it' }] }) });
			assert.deepStrictEqual([b.count('older'), r.stopReason, /9\.80/.test(cases[0].out?.why ?? '')], [0, 'done', true]);
		});

		test('the one who tried it calls it right and only the comparison does not: it is worked out anew as well', async () => {
			const saysRight = (_user: string, n: number) => n ? { wrong: [], right: [{ case: '1.1', call: 1, quote: 'case 1.1: costs 9.80' }, { case: '1.2', call: 1, quote: 'case 1.2: sign EUR' }] } : act(attempt(`${PRINTS} case 1.1: costs 9.80 / case 1.2: sign EUR`));
			// (whoever compares goes by the words of the case)
			const compare = (user: string) => ({ other: user.includes(PRICE) ? [{ case: '1.1', why: 'It costs 9.80, not 8.90' }] : [] });
			const slip = await run({ look: saysRight, compare, recount: () => other(), choose: () => B });
			assert.deepStrictEqual([slip.r.finalText, slip.r.stopReason, slip.b.count('T1'), slip.cases.map(c => c.what), slip.got.filter(g => / pass$/.test(g)).length],
				['It has a price now.', 'done', 2, [PRICE, 'The price has a sign', 'The parcel of 1 kg costs 9.80'], 2]);
			const stands = await run({ look: saysRight, compare, recount: () => ({ cases: [{ case: '1.1', is: 'holds' }] }) });
			assert.deepStrictEqual([stands.cases.map(c => c.out), stands.b.count('choose'), stands.b.count('T1') > 2], [[undefined, undefined], 0, true]);
		});

		test('the work gives neither: it goes back with the new result', async () => {
			const { b } = await run({ recount: () => other(), choose: () => B, compare: (_user, n) => n ? { other: [{ case: '1.3', why: 'It costs 9.70' }] } : { other: [] } }, 'costs 9.70');
			assert.match(b.sent.join('\n'), /It costs 9\.70\. It must be: The parcel of 1 kg costs 9\.80/);
		});

		test('a file the work has changed is not read for it', async () => {
			const { b } = await run({ recount: (_user, n) => n ? other() : act({ name: 'anyagent_read_file', args: { path: 'a.txt' } }), choose: () => B });
			assert.match(b.sent.join('\n'), /This file was changed since\. It decides nothing here/);
		});
	});

	suite('AI-123: a reply of the look that cannot be read', () => {
		const ids = Array.from({ length: 20 }, (_, i) => `1.${i + 1}`);
		const list = { tools: [{ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'red', cases: ids.map((_, i) => `line ${i + 1} is red`) }] } }] };
		const prints = act(attempt(`${PRINTS} ${ids.map(id => `case ${id}: red`).join(' / ')}`));
		const right = (all: readonly string[]) => ({ right: all.map(id => ({ case: id, call: 1, quote: `case ${id}: red` })), wrong: [], not_tried: [] });
		const asked = (text: string) => /for these cases only: ([\d., ]+)\. /.exec(text)?.[1].split(', ') ?? [];
		const run = async (first: string, then: (asked: readonly string[], n: number) => object | string) => {
			const b = bench({ 'a.txt': 'blue' }, {
				list: (_user, n) => n ? say('') : list, bare: true, look: (user, n) => n === 0 ? prints : n === 1 ? first : then(asked(user), n),
				work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] }
			});
			const r = await b.run(runOneAi);
			const got = b.story('got');
			const notes = b.events.flatMap(({ event }) => event.kind === 'notice' && /could not be read/.test(event.text) ? [event.text] : []);
			return { b, r, notes, pass: got.filter(g => / pass$/.test(g)).length, open: got.filter(g => / not_run$/.test(g)).length };
		};

		test('cut off in the middle: what stands there counts, and only the others are asked for, a few at a time', async () => {
			const whole = JSON.stringify(right(ids));
			const { b, r, notes, pass } = await run(whole.slice(0, whole.indexOf('"1.6"') + 20), of => right(of));
			assert.deepStrictEqual([asked(b.readBy('look', 2)), asked(b.readBy('look', 3)), pass, r.stopReason], [ids.slice(5, 13), ids.slice(13), 20, 'done']);
			assert.strictEqual(notes.length, 1);
			assert.ok(notes[0].includes(whole.slice(0, 200)), notes[0]);
			assert.strictEqual(r.finalText, 'It is red now.');
		});

		test('text around the JSON is no slip', async () => {
			const { b, notes, pass } = await run(`I tried {all} of it.\n\`\`\`json\n${JSON.stringify(right(ids))}\n\`\`\`\nThat is all.`, of => right(of));
			assert.deepStrictEqual([b.count('look'), notes.length, pass], [2, 0, 20]);
		});

		test('one broken entry among good ones: only that one is asked for', async () => {
			const { b, notes, pass } = await run(JSON.stringify(right(ids)).replace('{"case":"1.7","call":1,"quote":"case 1.7: red"}', '{"case":"1.7","quote":"case 1.7: red,"call":1}'), () => right(['1.7']));
			assert.match(b.readBy('look', 2), /nothing about these cases: 1\.7\./);
			assert.deepStrictEqual([b.count('look'), notes.length, pass], [3, 1, 20]);
		});

		test('nothing usable at first: small parts; one that cannot be read either is asked for in a smaller one', async () => {
			const { b, notes, pass } = await run('All of it is red.', (of, n) => n === 2 ? 'Yes, red.' : right(of));
			assert.deepStrictEqual([2, 3, 4].map(n => asked(b.readBy('look', n)).length), [8, 4, 4]);
			assert.deepStrictEqual([notes.length, pass], [2, 20]);
		});

		test('nothing usable at all: it ends after three, every case is not checked, with what its command printed', async () => {
			const { b, r, notes, pass, open } = await run('All of it is red.', () => 'Yes, red.');
			assert.deepStrictEqual([b.count('look'), notes.length, pass, open], [4, 3, 0, 20]);
			assert.match(r.finalText, /Not checked:\n- line 1 is red: What the check said about this could not be read\. Its command printed: case 1\.1: red/);
			assert.doesNotMatch(r.finalText, /Nobody else looked/);
		});

		test('some parts come, the others never do: what was read stays, the others are not checked', async () => {
			const { r, pass, open } = await run('All of it is red.', (of, n) => n === 2 ? right(of) : 'Yes, red.');
			assert.deepStrictEqual([pass, open], [8, 12]);
			assert.match(r.finalText, /Not checked:\n- line 9 is red: What the check said/);
		});

		test('a fault that was read goes back to work, whatever the other parts are', async () => {
			const wrong = { right: [], wrong: [{ case: '1.2', what: 'line 2 is blue', call: 1, quote: 'case 1.2: red' }], not_tried: [] };
			const b = bench({ 'a.txt': 'blue' }, {
				list: (_user, n) => n ? say('') : list, bare: true, look: (_user, n) => n === 0 ? prints : n === 1 ? wrong : 'Yes, red.',
				work: { T1: [act(write('a.txt', 'red')), say('It is red now.'), act(write('a.txt', 'red red')), say('Now it is.')] }
			});
			await b.run(runOneAi);
			assert.match(b.readBy('T1', 2), /Wrong: line 2 is red/);
		});
	});
});
