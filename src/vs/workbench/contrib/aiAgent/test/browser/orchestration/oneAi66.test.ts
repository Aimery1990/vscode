/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IJobHost } from '../../../browser/orchestration/jobHost.js';
import { runOneAi } from '../../../browser/orchestration/oneAi.js';
import { isOneAi, JobEvent } from '../../../common/orchestration/jobModel.js';
import { LIST_POINTS_TOOL, TRY_COMMAND_TOOL } from '../../../common/orchestration/oneAiText.js';
import { RUN_COMMAND_TOOL } from '../../../common/codingTools.js';
import { act, EngineBench, IScript, read, say, tool, write } from './engineBench.js';

const attempt = (command: string, before?: boolean) => ({ name: TRY_COMMAND_TOOL, args: { command, ...(before ? { before } : {}) } });
const wrong = (proof?: string, more = {}) => ({ wrong: [{ case: '1.1', what: 'It says green', seen: 'a.txt says: green', ...(proof ? { proof } : {}) }], ...more });
const RIGHT = { right: [{ case: '1.1', seen: 'a.txt says: red' }] };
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
		assert.deepStrictEqual(b.story('attempt', 'got', 'judge', 'end'), [
			'attempt T1/S1#1 first', 'got T1/S1/C1 fail', 'rule: retry, partial', 'attempt T1/S1#2 retry', 'got T1/S1/C1 pass', 'rule: continue, progress', 'end done'
		]);
		assert.match(b.readBy('T1', 2), /Wrong: a\.txt says red\. It says green[^]*has a\.txt red[^]*Now it prints: a\.txt says: green/);
		assert.deepStrictEqual([r.finalText, r.stopReason, b.count('look'), b.commands], ['It is red now.', 'done', 1, ['has a.txt red', 'has a.txt red']]);
	});

	test('still wrong after the repair: it is not done, and the answer says what is open', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			look: () => wrong('has a.txt red'),
			work: { T1: [act(write('a.txt', 'green')), say('It is done.'), act(write('a.txt', 'dark green')), say('All is well.')] }
		});
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([b.story('end'), r.stopReason, b.count('look'), r.open.length], [['end not_done'], 'no_progress', 1, 1]);
		assert.match(r.finalText, /^All is well\.\n\nNot finished:\n- "Make it red" is not met: a\.txt says red: It says green/);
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
		assert.match(r.finalText, /^It is red now\.\n\nNot checked:\n- a\.txt says red: It was wrong \(It says green\)/);
	});

	test('a finding that is answered without a change stays open', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: () => wrong(), work: { T1: [act(write('a.txt', 'green')), say('It is done.'), say('It is done.')] } });
		assert.deepStrictEqual([(await b.run(runOneAi)).stopReason, b.story('end')], ['no_progress', ['end not_done']]);
	});

	test('a proof that ends with 0 proves nothing: it is asked for once more', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: (_user, n) => n ? RIGHT : wrong('has a.txt red'), work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
		const r = await b.run(runOneAi);
		assert.match(b.readBy('look', 1), /These proofs do not show that something is wrong:\n- 1\.1 \(It says green\): it ends with 0 now/);
		assert.deepStrictEqual([r.stopReason, b.count('look'), b.count('T1')], ['done', 2, 2]);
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

	test('called right, but something else was seen: somebody who only compares the two says so, and it is tried once more', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			look: (_user, n) => n ? wrong('lacks a.txt green') : { right: [{ case: '1.1', seen: 'red, and green is still there so old readers can use it' }] },
			compare: () => ({ other: [{ case: '1.1', why: 'red has to come out, and green came out too' }, { case: '7.7', why: 'no such case' }] }),
			work: { T1: [act(write('a.txt', 'red green')), say('It is red now.'), act(write('a.txt', 'red')), say('Only red now.')] }
		});
		const r = await b.run(runOneAi);
		assert.match(b.readBy('compare'), /1\.1\n   Asked for: Make it red\n   Must come out: a\.txt says red\n   He says he saw: red, and green/);
		assert.match(b.readBy('look', 1), /called these cases right[^]*- 1\.1: red has to come out/);
		assert.doesNotMatch(b.readBy('look', 1), /7\.7/);
		assert.deepStrictEqual([r.finalText, r.stopReason, b.count('compare'), b.count('look')], ['Only red now.', 'done', 1, 2]);
	});

	test('the same command on the files from before the work: the work is there again after it', async () => {
		const seen: string[] = [];
		const b = bench({ 'a.txt': 'blue' }, {
			look: (user, n) => { seen.push(user); return n === 0 ? act(attempt('has a.txt red && none b.txt', true)) : n === 1 ? act(attempt('has a.txt red && has b.txt new')) : RIGHT; },
			work: { T1: [act(write('a.txt', 'red'), write('b.txt', 'new')), say('It is red now.')] }
		});
		await b.run(runOneAi);
		assert.match(seen[1], /exit_code: 1\na\.txt says: blue/);
		assert.match(seen[2], /exit_code: 0/);
		assert.deepStrictEqual([b.files.get('a.txt'), b.files.get('b.txt')], ['red', 'new']);
	});

	test('files that were there and are different now: the list gets a case for each, whatever the request says', async () => {
		const looked = { right: [{ case: '1.1', seen: 'red' }, { case: '2.1', seen: 'before 3, now 3' }], wrong: [{ case: '3.1', what: 'An example was added', seen: 'Cy' }] };
		const b = bench({ 'a.txt': 'blue', 'src/sum.py': '1', 'test/sum.test.js': '1', 'data.json': 'Ann, Bo', 'package.json': '{}' }, {
			look: () => looked, work: { T1: [act(write('a.txt', 'red'), write('src/sum.py', '2'), write('src/new.py', '2'), write('test/sum.test.js', '2'), write('data.json', 'Ann, Bo, Cy'), write('new.json', '{}'), write('package.json', '{ }')), say('It is red now.'), act(write('data.json', 'Ann, Bo')), say('Taken out.')] }
		});
		await b.run(runOneAi);
		assert.match(b.readBy('look'), /2\. \(AnyAgent\) Everything else is as before\n   2\.1 src\/sum\.py: [^\n]*\n3\. \(AnyAgent\) The data of the user is still his\n   3\.1 data\.json: everything[^\n]*(?!\n {3}3\.2)$/);
		assert.match(b.readBy('T1', 2), /1\. The data of the user is still his \(AnyAgent\)\n   Wrong: data\.json/);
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
			look: (user, n) => { seen.push(user); return n ? RIGHT : act(attempt('has a.txt red', true)); }, work: { T1: [act(write('a.txt', 'red'), write('big.db', 'rows')), say('It is red now.')] }
		});
		b.noCopy.add('big.db');
		await b.run(runOneAi);
		assert.match(seen[1], /Not all files are as before\. No copy: big\.db\.\)\nexit_code: 1\na\.txt says: blue/);
		assert.deepStrictEqual([b.files.get('a.txt'), b.files.get('big.db'), b.story('note')], ['red', 'rows', []]);
	});

	test('a try with the old files after Continue, and the old copies are gone: an error, not the finished work called old', async () => {
		const one = bench({ 'a.txt': 'blue' }, { work: { T1: [act(write('a.txt', 'green')), say('It is done.'), say('Really.')] }, look: () => wrong('has a.txt red') });
		await one.run(runOneAi);
		const two = bench({ 'a.txt': 'green' }, { look: (_user, n) => n ? RIGHT : act(attempt('has a.txt red', true)), work: { T1: [act(read('a.txt')), act(write('a.txt', 'red')), say('It is red now.')] } }, {}, one.store.events.map(e => e.e === 'before' ? { ...e, ref: '99' } : e));
		await two.run(runOneAi);
		assert.match(two.readBy('look', 1), /There is no copy of the files as they were before the work/);
		assert.deepStrictEqual([two.files.get('a.txt'), two.commands], ['red', []]);
	});

	test('a try with the old files does not build: the old program would stay', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: (_user, n) => n ? RIGHT : act(attempt('npm run build && has a.txt red', true)), work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
		await b.run(runOneAi);
		assert.match(b.readBy('look', 1), /Not run: what a build makes would stay in the project/);
		assert.deepStrictEqual(b.commands, []);
	});

	test('answered in other words, and nothing was changed: it is still open', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: () => wrong(), work: { T1: [act(write('a.txt', 'green')), say('It is done.'), say('I looked again, and it is right.')] } });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([r.stopReason, b.story('end'), b.story('judge').at(-1)], ['no_progress', ['end not_done'], 'rule: continue, partial']);
		assert.match(r.finalText, /Not finished:\n- "Make it red" is not met: a\.txt says red: It says green/);
	});

	test('two things are wrong in one case, and only one is put right: it is still open, and the other one is named', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			look: () => ({ wrong: [{ case: '1.1', what: 'It is not red', seen: 'green', proof: 'has a.txt red' }, { case: '1.1', what: 'It is not round', seen: 'flat', proof: 'has a.txt round' }] }),
			work: { T1: [act(write('a.txt', 'green')), say('It is done.'), act(write('a.txt', 'red')), say('It is red now.')] }
		});
		const r = await b.run(runOneAi);
		assert.strictEqual(r.stopReason, 'no_progress');
		assert.match(r.finalText, /Not finished:\n- "Make it red" is not met: a\.txt says red: It is not round\.?$/);
	});

	test('a fault no case is about goes back like the others', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			look: () => ({ ...RIGHT, wrong: [{ case: '7.3', what: 'b.txt is gone', seen: 'there is no b.txt', proof: 'has b.txt here' }] }),
			work: { T1: [act(write('a.txt', 'red')), say('It is red now.'), act(write('b.txt', 'here')), say('It is there again.')] }
		});
		const r = await b.run(runOneAi);
		assert.match(b.readBy('T1', 2), /1\. Nothing else is wrong \(AnyAgent\)\n   Wrong: [^\n]*b\.txt is gone[^]*has b\.txt here/);
		assert.deepStrictEqual([r.finalText, r.stopReason, b.story('got').slice(-2)], ['It is there again.', 'done', ['got T1/S1/C1 pass', 'got T1/S1/C2 pass']]);
	});

	test('something else was seen, and it says nothing new about that: not checked, and why', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			look: (_user, n) => n ? { right: [] } : RIGHT, compare: () => ({ other: [{ case: '1.1', why: 'red has to come out, and pink came out' }] }), work: { T1: [act(write('a.txt', 'pink')), say('It is red now.')] }
		});
		const r = await b.run(runOneAi);
		assert.match(r.finalText, /Not checked:\n- a\.txt says red: Something else was seen than has to come out: red has to come out, and pink came out/);
		assert.strictEqual(b.count('compare'), 1);
	});

	test('the one who compares reads what was printed for a case, as it was printed', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: (_user, n) => n ? { right: [{ case: '1.1', seen: 'fine' }] } : act(attempt('has 1.1 red')), work: { T1: [act(write('a.txt', 'red'), write('1.1', 'red, and green')), say('It is red now.')] } });
		b.save('1.1', 'green');
		await b.run(runOneAi);
		assert.doesNotMatch(b.readBy('compare'), /Printed/);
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

	test('a slow command on the same files is not run again, not by the one who works and not by the one who looks', async () => {
		const seen: string[] = [];
		const b = bench({ 'a.txt': 'blue' }, {
			look: (user, n) => { seen.push(user); return n ? RIGHT : act(attempt('has a.txt red')); },
			work: { T1: [act(command('has a.txt red')), act(write('a.txt', 'red')), act(command('has a.txt red')), act(command('has a.txt red')), text => { assert.match(text, /Not run again: this command ran before \(60 s\)[^]*ok/); return say('It is red now.'); }] }
		});
		await slowly(b, async () => { await b.run(runOneAi); });
		assert.deepStrictEqual(b.commands, ['has a.txt red', 'has a.txt red'], 'once before the change and once after it');
		assert.match(seen[0], /WHAT THE OTHER ONE RAN ON THESE VERY FILES[^]*\$ has a\.txt red\n\(60 s\)/);
		assert.match(seen[1], /Not run again/);
		assert.ok(b.story('action').includes('anyagent_run_command blocked'));
	});

	test('whoever asks for it again after that gets it: a server may only be ready now', async () => {
		const again = act(command('has a.txt red'));
		const b = bench({ 'a.txt': 'red' }, { work: { T1: [again, again, again, say('It is red.')] } });
		await slowly(b, async () => { await b.run(runOneAi); });
		assert.strictEqual(b.commands.length, 2);
	});

	test('a proof is put right once at most; after that the finding goes back without it and is not called checked', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: () => wrong('has a.txt green'), work: { T1: [act(write('a.txt', 'green')), say('It is done.'), act(write('a.txt', 'red')), say('It is red now.')] } });
		const r = await b.run(runOneAi);
		assert.strictEqual(b.count('look'), 2);
		assert.doesNotMatch(b.readBy('T1', 2), /This command shows it/);
		assert.match(r.finalText, /Not checked:\n- a\.txt says red: It was wrong \(It says green\)/);
		assert.deepStrictEqual(b.commands, ['has a.txt green'], 'the same proof on the same files runs once');
	});

	test('nothing was changed after the finding: its command is not run again', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: () => wrong('has a.txt red'), work: { T1: [act(write('a.txt', 'green')), say('It is done.'), say('It is right.')] } });
		assert.deepStrictEqual([(await b.run(runOneAi)).stopReason, b.commands], ['no_progress', ['has a.txt red']]);
	});

	test('what could not be tried at first and is right later is not open any more', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			look: (_user, n) => n ? RIGHT : { right: [{ case: '1.1', seen: 'pink' }] }, compare: () => ({ other: [{ case: '1.1', why: 'pink is not red' }] }), work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] }
		});
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([r.finalText, b.story('got', 'step_state').slice(-2), b.store.job.requirements[0].state], ['It is red now.', ['got T1/S1/C1 pass', 'T1/S1 accepted'], 'met']);
	});

	test('nobody could look: three replies nobody can read, and the answer says so', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: () => 'It looks fine to me.', work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([b.count('look'), b.story('step_state').at(-1)], [3, 'T1/S1 unproven']);
		assert.match(r.finalText, /^It is red now\.\n\nNot checked:\n- Nobody else looked at the finished work/);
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

	test('a run without commands: the look reads', async () => {
		const b = bench({ 'a.txt': 'blue' }, { look: (_user, n) => n ? RIGHT : act(read('a.txt')), work: { T1: [act(write('a.txt', 'red')), say('It is red now.')] } }, { runCheck: undefined });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([r.stopReason, b.commands], ['done', []]);
		assert.match(b.readBy('look', 1), /red/);
		assert.match(b.readBy('look', 0), /It is red now/);
	});

	test('a card with a JSON answer: the look tries the answer, and what is wrong goes back before it is taken', async () => {
		const answer = (color: string) => act({ name: 'answer', args: { answer: { color } } });
		const b = bench({ 'a.txt': 'red' }, { look: () => wrong(), still: () => ({ things: [{ n: 1, is: 'corrected' }] }), work: { T1: [answer('green'), answer('red')] } }, { options: { maxWorkers: 1, verifyAnswersByReading: false, answerTool: 'answer' } });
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
});
