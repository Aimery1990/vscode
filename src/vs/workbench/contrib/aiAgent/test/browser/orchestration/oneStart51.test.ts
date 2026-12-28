/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICheckCommandResult } from '../../../browser/orchestration/jobHost.js';
import { act, EngineBench, IScript, planOf, proof, say, write } from './engineBench.js';

/* AI-51: in a whole job, the program that several tests of a step start runs once for all of them. */
suite('AI-51 the tests of a step share the start of a program', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const FACTS = '/p/results/facts.json';
	const P = 'node check.mjs dark', LINE = 'a says red', TWO = 'the page is there';
	const looks = [`${P} && grep -q red ${FACTS}`, `${P}; test $? -eq 0`, `${P} && grep -q page ${FACTS}`];
	const giveUp = { causes: ['executor: it is white'], progress: 'none', decision: 'abort', why: 'No', evidence: ['C1'], next: '', wrong_cases: [], expected: [], keep: true, question: '' };

	interface ISetup {
		readonly cases?: readonly string[];
		readonly script?: Partial<IScript>;
		/** What the program gives when it starts for several tests, or the look of one of them. */
		readonly start?: (r: ICheckCommandResult, starts: number) => ICheckCommandResult;
		readonly look?: (r: ICheckCommandResult, command: string) => ICheckCommandResult;
		/** A file the program writes beside its results. */
		readonly writes?: string;
		/** What a test gives that starts the program itself. */
		readonly alone?: (r: ICheckCommandResult, command: string) => ICheckCommandResult;
		/** The end of a test; undefined: as below. */
		readonly ends?: (command: string, starts: number, files: ReadonlyMap<string, string>) => number | undefined;
	}

	async function run(o: ISetup = {}) {
		const commands: string[] = [];
		const seconds: number[] = [];
		let starts = 0, forgotten = 0;
		/** The program writes what it sees, and each look finds a word in it. */
		const one = (command: string): number => o.ends?.(command, starts, b.files) ?? (command.includes('grep -q red') ? Number(b.files.get('/p/a.txt') !== 'red') : command.includes('grep -q page') ? Number(!b.files.has('/p/page.txt')) : 0);
		const b: EngineBench = disposables.add(new EngineBench({ '/p/a.txt': 'white', '/p/page.txt': 'x' }, {
			planner: () => planOf([{ title: 'Make a red', done_when: [LINE, TWO], changes: ['/p/a.txt'] }]),
			cases: () => ({ cases: (o.cases ?? looks).map((c, i) => proof(i === 2 ? TWO : LINE, c, i === 2 ? { kind: 'still' } : {})) }),
			work: { T1: [act(write('/p/a.txt', 'red')), say('a is red.')] }, ...o.script
		}, {
			folders: () => ['/p'], runCheck: async (command, timeoutSec) => {
				if (command.startsWith('rm -f /tmp/')) {
					forgotten++;
					return { exitCode: 0, output: '', changed: [], ms: 1 };
				}
				commands.push(command);
				seconds.push(timeoutSec);
				if (command.includes('anyagent_program()')) {
					const r = { exitCode: one(command), output: 'looked', changed: [], ms: 10 };
					return o.look?.(r, command) ?? r;
				}
				starts++;
				b.files.set(FACTS, `{ "run": "${['one', 'two', 'three', 'four', 'five'][starts % 5]}" }`);
				if (o.writes) {
					b.files.set(o.writes, `the page, ${starts}`);
				}
				const isShared = command.includes('anyagent_c');
				const r: ICheckCommandResult = { exitCode: isShared ? 0 : one(command), output: isShared ? 'the program' : 'alone', changed: [FACTS], ms: 9000 };
				return isShared ? o.start?.(r, starts) ?? r : o.alone?.(r, command) ?? r;
			}
		}));
		await b.run();
		const step = b.store.job.tasks[0].steps[0];
		return {
			b, commands, seconds, starts: () => starts, forgotten, before: step.cases.filter(c => c.by === 'verifier').map(c => c.before?.got),
			/** What ran: P: the program for several, L: one look, A: a test by itself. */
			ran: commands.map(c => c.includes('anyagent_program()') ? 'L' : c.includes('anyagent_c') ? 'P' : 'A').join(''),
			got: step.attempts[0]?.check.filter(r => r.ms).map(r => [r.id, r.got, r.evidence, r.ms])
		};
	}

	test('before the work and after it: one start for all three (a second one only the first time, to see who wrote the file), each with its own result', async () => {
		const r = await run();
		assert.deepStrictEqual([r.ran, r.before], ['PLLLPLLL' + 'PLLL', ['fail', 'pass', 'pass']], r.commands.join('\n---\n'));
		assert.deepStrictEqual(r.got, [['T1/S1/C1', 'pass', 'looked', 9010], ['T1/S1/C2', 'pass', 'looked', 9010], ['T1/S1/C3', 'pass', 'looked', 9010]]);
		assert.strictEqual(r.b.store.job.requirements[0].state, 'met', r.b.story().join('\n'));
		assert.strictEqual(r.b.files.has(FACTS), false, 'what the program wrote went back');
		assert.deepStrictEqual([r.seconds[0], r.seconds[1]], [300, 120], 'the program has the time they would have together, up to 300 s');
	});

	test('whoever looks sees which tests the start is for, and a look at what it left is no second run', async () => {
		const told = (r: Awaited<ReturnType<typeof run>>) => r.b.store.events.flatMap(e => e.e === 'trying' && e.id ? [[e.id.slice(-2), e.as ?? '', (e.also ?? []).map(id => id.slice(-2)).join()].join(' ')] : []);
		assert.deepStrictEqual(told(await run()), ['C1 before C2,C3', 'C1 again C2,C3', 'C1  C2,C3']);
		// (the start gave nothing: each of them runs by itself, and says so)
		const r = await run({ start: s => ({ ...s, exitCode: 127 }) });
		assert.deepStrictEqual(told(r).filter(t => !t.includes('again')), ['C1 before C2,C3', 'C1 before ', 'C2 before ', 'C3 before ', 'C1  ', 'C2  ', 'C3  '], r.commands.join('\n---\n'));
	});

	test('one of them fails: only that one', async () => {
		const r = await run({ script: { work: { T1: [act(write('/p/b.txt', 'red')), say('a is red.')] }, judge: () => giveUp } });
		assert.deepStrictEqual([r.got?.map(x => x[1]), r.ran], [['fail', 'pass', 'pass'], 'PLLLPLLL' + 'PLLL'], r.b.story().join('\n'));
	});

	test('one that fails at a start that was for another one starts the program itself before that counts: it may need the second start', async () => {
		// (the program says "still there" when it was started before)
		const cases = [`${P} && grep -q red ${FACTS}`, `${P} | grep -c "still there"`];
		const second = (command: string) => command.includes('still there') ? Number(command.includes('anyagent_program()')) : undefined;
		const r = await run({ cases, ends: second });
		assert.deepStrictEqual([r.got?.map(x => [x[1], x[2]]), r.ran.slice(-4), r.b.store.job.requirements[0].state], [[['pass', 'looked'], ['pass', 'alone']], 'PLLA', 'met'], r.b.story().join('\n'));
		// (also where the first one failed, or gave nothing)
		const first = await run({ cases: [`${P} && grep -q blue ${FACTS}`, cases[1]], ends: command => command.includes('blue') ? 1 : second(command), script: { judge: () => giveUp } });
		assert.deepStrictEqual([first.got?.map(x => x[1]), first.ran.slice(-4)], [['fail', 'pass'], 'PLLA'], first.b.story().join('\n'));
		let looked = 0;
		const none = await run({ cases, ends: second, look: (x, command) => command.includes('grep -q red') && ++looked > 2 ? { ...x, notRun: 'The program "jq" was not found on this computer.' } : x });
		assert.deepStrictEqual([none.b.store.job.tasks[0].steps[0].attempts[0]?.check.slice(0, 2).map(x => x.got), none.ran.slice(-4)], [['not_run', 'pass'], 'PLLA'], none.b.story().join('\n'));
		// (several of them share that start: a test that is wrong costs one more, however many there are)
		const wrong = await run({ cases: [cases[0], ...['a', 'b', 'c'].map(x => `${P} && grep -q ${x} ${FACTS}`)], ends: command => /grep -q [abc] /.test(command) ? 1 : undefined, script: { judge: () => giveUp } });
		assert.deepStrictEqual([wrong.got?.map(x => x[1]), wrong.ran.slice(-9)], [['pass', 'fail', 'fail', 'fail'], 'PLLLL' + 'PLLL'], wrong.b.story().join('\n'));
	});

	test('the program cannot be started, prints too much, or left another one running: each test runs by itself, and nobody tries again to share it', async () => {
		for (const start of [(r: ICheckCommandResult) => ({ ...r, notRun: 'It was stopped by AnyAgent: memory was nearly used up.' }), (r: ICheckCommandResult) => ({ ...r, exitCode: 127 }), (r: ICheckCommandResult) => ({ ...r, leftRunning: true })]) {
			const r = await run({ start });
			assert.deepStrictEqual([r.got?.map(x => [x[1], x[2]]), r.ran.lastIndexOf('P'), r.b.store.job.requirements[0].state], [[['pass', 'alone'], ['pass', 'alone'], ['pass', 'alone']], 1, 'met'], r.b.story().join('\n'));
			assert.strictEqual(r.forgotten, start({ exitCode: 0, output: '', changed: [], ms: 1 }).leftRunning ? 2 : 0, 'what was kept is not left there');
		}
	});

	test('the program changed something that is no result of a test: only the test whose fault that is loses its answer', async () => {
		// (the command tool names the page only for a test that names it itself)
		const PAGE = '/p/public/index.html';
		const cases = [`${P} | grep -c red`, `${P} && grep -q page ${PAGE}`, `${P}; test $? -eq 0`];
		const r = await run({ cases, writes: PAGE, start: x => ({ ...x, changed: [PAGE] }), alone: (x, command) => ({ ...x, changed: command.includes(PAGE) ? [PAGE] : [] }), ends: (command, _starts, files) => Number(command.includes('grep -c red') && files.get('/p/a.txt') !== 'red') });
		assert.deepStrictEqual([r.before, r.ran.lastIndexOf('P')], [['fail', 'not_run', 'pass'], 4], r.b.story().join('\n'));
		assert.deepStrictEqual(r.got?.filter(x => x[2] === 'alone').map(x => [x[0], x[1]]), [['T1/S1/C1', 'pass'], ['T1/S1/C3', 'pass']], r.b.story().join('\n'));
	});

	test('the program was stopped: that holds for all of them', async () => {
		const start = (x: ICheckCommandResult, starts: number): ICheckCommandResult => starts > 2 ? { ...x, output: '', exitCode: -1, timedOut: true, stoppedAfter: 300 } : x;
		const r = await run({ start });
		assert.deepStrictEqual([r.got?.map(x => x[1]), r.ran], [['not_run', 'not_run', 'not_run'], 'PLLLPLLL' + 'P'], r.b.story().join('\n'));
		// (also when it had changed something that counts: nobody waits for the same once more, three times)
		const PAGE = '/p/public/index.html';
		const changed = await run({ writes: PAGE, start: x => ({ ...start(x, 3), changed: [PAGE] }), alone: x => ({ ...x, changed: [PAGE] }) });
		assert.deepStrictEqual([changed.ran, changed.before], ['PP', ['not_run', 'not_run', 'not_run']]);
	});

	test('a look that hangs, or whose program is missing, takes nothing from the others', async () => {
		const r = await run({ look: (x, command) => command.includes('test $?') ? { ...x, notRun: 'The program "jq" was not found on this computer.' } : command.includes('grep -q page') ? { ...x, timedOut: true } : x });
		assert.deepStrictEqual([r.before, r.ran, r.got?.map(x => x.slice(0, 2))], [['fail', 'not_run', 'not_run'], 'PLLLPLLL' + 'A', [['T1/S1/C1', 'pass']]], r.b.story().join('\n'));
	});

	test('other programs, and one that builds first, have a start of their own', async () => {
		const r = await run({ cases: [`${P} && grep -q red ${FACTS}`, 'node other.mjs dark; test $? -eq 0', `npm run build && grep -q page ${FACTS}`] });
		assert.deepStrictEqual([/^A+$/.test(r.ran), r.got?.map(x => x[1])], [true, ['pass', 'pass', 'pass']], r.commands.join('\n---\n'));
	});

	test('what builds the program runs first, before the work and in the last check too: nobody tries the old one', async () => {
		const cases = [`${P} && grep -q red ${FACTS}`, `${P}; test $? -eq 0`, `npm run build && grep -q page ${FACTS}`];
		const two = [{ title: 'Make a red', done_when: [LINE, TWO], changes: ['/p/a.txt'] }, { title: 'Make b red', done_when: ['b says red'], changes: ['/p/b.txt'], needs: ['T1'] }];
		const r = await run({
			script: {
				planner: () => planOf(two), cases: (_text, n) => ({ cases: n ? [proof('b says red', 'node other.mjs; test $? -eq 0')] : cases.map((c, i) => proof(i === 2 ? TWO : LINE, c, i === 2 ? { kind: 'still' } : {})) }),
				work: { T1: [act(write('/p/a.txt', 'red')), say('a is red.')], T2: [act(write('/p/b.txt', 'red')), say('b is red.')] }
			}
		});
		const builds = r.commands.map((c, i) => c.startsWith('npm run build') ? i : -1).filter(i => i >= 0);
		assert.deepStrictEqual([builds.length > 2, builds[0], r.commands.slice(builds.at(-1)! + 1).map(c => c.includes('anyagent_c')).slice(0, 1)], [true, 0, [true]], r.commands.join('\n---\n'));
	});
});
