/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { READ_FILE_TOOL } from '../../../common/codingTools.js';
import { outcomeOf } from '../../../common/orchestration/jobModel.js';
import { CASES_AGAIN_PROMPT } from '../../../common/orchestration/rolePrompts.js';
import { act, EngineBench, IScript, planOf, proof, say, tool, write } from './engineBench.js';

/** AI-36: a test that starts the program writes what it found into the project. It counts, the files go back at once, and only the Verifier still reads what it wrote. */
suite('AI-36 a test leaves results', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const FACTS = '/p/results/facts.json', LINE = 'a.txt says red', RUN = `found ${FACTS} && has a.txt red`, SHOWN = 'WRITTEN BY THE TESTS THAT RAN JUST NOW';
	const WELL = 'The commands of the test ran and ended well. But';
	const eye = { covers: LINE, what: 'Look at what the program showed', kind: 'new', how: 'look' };
	const seen = (user: string) => ({ results: [...user.matchAll(/^(C\d+): /gm)].map(m => ({ id: m[1], got: 'pass', why: 'It is so', evidence: 'write_file a.txt' })), false_claim: '', wrong_language: false });
	const bench = (script: Partial<IScript>, files: Record<string, string> = {}, over: object = {}): EngineBench =>
		disposables.add(new EngineBench({ 'a.txt': 'blue', ...files }, { work: { T1: [act(write('a.txt', 'red')), say('It is red.')] }, ...script }, { folders: () => ['/p'], readTools: [tool(READ_FILE_TOOL)], ...over }));
	const read = (path: string) => act({ name: READ_FILE_TOOL, args: { path } });
	const results = (b: EngineBench) => { const step = b.store.job.tasks[0].steps[0], a = step.attempts.at(-1)!; return step.cases.flatMap(c => outcomeOf(a, c.id) ? [`${c.how} ${outcomeOf(a, c.id)!.got} ${outcomeOf(a, c.id)!.why ?? ''}`.trim()] : []); };
	const found = (b: EngineBench) => [...b.commandsOnOld, ...b.commands].filter(c => c === RUN).length;

	test('the test counts, it runs twice only the first time, and the Verifier reads what it wrote while the project is as the work left it', async () => {
		for (const mine of [undefined, 'of the user']) {
			const there: (string | undefined)[] = [], got: string[] = [];
			let asked = '';
			const b: EngineBench = bench({
				cases: () => ({ cases: [proof(LINE, RUN), eye] }),
				check: user => {
					there.push(b.files.get(FACTS));
					if (user.includes(SHOWN)) {
						asked = user;
						return read(FACTS);
					}
					if (user.startsWith('===')) {
						return seen(user);
					}
					return got.push(user) < 2 ? read('results/facts.json') : seen(asked);
				}
			}, mine === undefined ? {} : { [FACTS]: mine });
			const r = await b.run();
			// (twice before the work, once after it)
			assert.deepStrictEqual([r.stopReason, found(b), there.every(t => t === mine), b.files.get(FACTS), b.files.get('a.txt'), results(b).slice(0, 2)], ['done', 3, true, mine, 'red', ['command pass', 'look pass It is so']], b.story().join('\n'));
			assert.ok(asked.includes(SHOWN) && asked.slice(asked.indexOf(SHOWN)).includes(FACTS), asked);
			assert.deepStrictEqual(got, ['{ "run": "three" }', '{ "run": "three" }']);
			// (nobody else is told of them, and the AI that works reads the project as it is)
			assert.ok(!b.asked.some(a => a.by !== 'check' && a.text.includes(SHOWN)));
		}
	});

	test('nothing is said of such files when no test wrote one', async () => {
		const b = bench({ cases: () => ({ cases: [proof(LINE, 'has a.txt red'), eye] }), check: seen });
		assert.deepStrictEqual([(await b.run()).stopReason, b.readBy('check').includes(SHOWN)], ['done', false], b.story().join('\n'));
	});

	test('the request names this file: the test that makes it itself counts only when it is there and says the same. Else the Judge is asked, with the facts', async () => {
		const line = `${FACTS} has what the program found`;
		const run = async (before: string | undefined, wrote?: string, changesCode = false) => {
			const b = bench({
				planner: () => planOf([{ title: 'Make it red', done_when: [LINE, line], changes: ['a.txt'] }]), cases: (_u, n) => ({ cases: n ? [] : [proof(LINE, 'has a.txt red'), proof(line, `has a.txt red && found ${FACTS}`)] }),
				judge: () => ({ causes: ['executor: something is missing'], progress: 'none', decision: 'abort', why: 'It is not there', evidence: ['C2'], next: '', wrong_cases: [], expected: [], keep: true, question: '' }),
				work: { T1: [act(...(wrote === undefined ? [] : [write(FACTS, wrote)]), write('a.txt', 'red'), ...(changesCode ? [write('app.js', 'red')] : [])), ...Array(9).fill(say('It is red.'))] }
			}, before === undefined ? {} : { [FACTS]: before });
			await b.run();
			assert.strictEqual(b.files.get(FACTS), wrote ?? before);
			const got = results(b)[1];
			assert.strictEqual(b.count('judge') > 0, got.includes('Only the request can say'), got);
			return got;
		};
		const no = `command not_run The test itself changed files (${FACTS}), so it does not count`;
		assert.strictEqual(await run('{ "run": "ten" }'), 'command pass');
		assert.strictEqual(await run(undefined), `command not_run ${WELL} ${FACTS} is not there: only the test made one, and that was taken away again. Only the request can say whether this is a fault. It is one when the request wants the file itself: whoever looks for it now finds nothing. It is none when the request only says what the program does whenever somebody starts it, or when only the test needs the file. If it is none, nothing is left to do for this test`);
		const other = await run('{ "run": "ten", "failed": "all" }', undefined, true);
		assert.ok(other.startsWith(`command not_run ${WELL} ${FACTS} was made before the last change of the code (or is the same as then), and it says something else than the one the test made ("`) && other.includes('failed'), other);
		// (nothing says that the file is older than the code: the program may write something else each time)
		const unsure = await run('{ "run": "ten", "failed": "all" }');
		assert.ok(unsure.startsWith(`command not_run ${WELL} ${FACTS} says something else than the one the test made ("`), unsure);
		// (what a tool of the worker wrote is the work: a test that writes over it does not count)
		assert.strictEqual(await run(undefined, '{ "run": "ten" }'), no);
	});

	test('before the work how the test ended counts, whatever is in the file it wrote. Only a file that is asked for and not there is a fault of now', async () => {
		const line = `${FACTS} has what the program found`;
		for (const [before, kind, got] of [['{ "run": "ten", "failed": "all" }', 'still', 'pass'], [undefined, 'new', 'fail']] as const) {
			const b = bench({
				planner: () => planOf([{ title: 'Make it red', done_when: [LINE, line], changes: ['a.txt'] }]),
				cases: () => ({ cases: [proof(LINE, 'has a.txt red'), { ...proof(line, `has a.txt e && found ${FACTS}`), kind }] })
			}, before === undefined ? {} : { [FACTS]: before });
			await b.run();
			assert.ok(b.story('case_before').includes(`before T1/S1/C2 ${got}`), b.story().join('\n'));
		}
	});

	test('a test of the project that an earlier plan broke is no test that failed before: the next plan cannot end with it broken', async () => {
		const judged: string[] = [];
		const b: EngineBench = disposables.add(new EngineBench({ 'app.js': 'blue, 2 tests' }, {
			planner: () => planOf([{ title: 'Make it red', done_when: ['app.js says red'], changes: ['app.js'] }]), cases: () => ({ cases: [proof('app.js says red', 'has app.js red')] }),
			judge: user => { judged.push(user); return { causes: ['planning: it does not work like this'], progress: 'none', decision: judged.length > 1 ? 'retry' : 'replan', why: 'Another way', evidence: ['C2'], next: 'Keep the tests', wrong_cases: [], expected: [], keep: true, question: '' }; },
			work: { T1: [act(write('app.js', 'green')), say('Done.'), act(write('app.js', 'red')), say('It is red.'), act(write('app.js', 'red, 2 tests')), say('It is red, and the tests are there.')] }
		}, { folders: () => ['/p'], testsOf: async () => ({ files: ['test.js'], commands: ['has app.js tests'] }) }));
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.files.get('app.js'), b.story('case_before')], ['done', 'red, 2 tests', ['before T1/S1/C1 fail', 'before T1/S1/C2 pass', 'before T1/S2/C1 fail', 'before T1/S2/C2 pass']], b.story().join('\n'));
		assert.ok(judged[1].includes('before the work: PASS, now: FAIL'), judged[1]);
	});

	test('the Judge takes the step, by the request the file is no fault: the user has nothing to look after. Sent back for it before and never put right: that stays open', async () => {
		const line = `Each run adds a line to ${FACTS}`;
		for (const first of ['continue', 'retry']) {
			const b = bench({
				planner: () => planOf([{ title: 'Count the runs', done_when: [line], changes: ['a.txt'] }]), cases: (_u, n) => ({ cases: n ? [] : [proof(line, `has a.txt red && found ${FACTS}`)] }),
				judge: (_u, n) => ({ causes: ['executor: no run yet'], progress: 'partial', decision: n ? 'continue' : first, why: 'By the request each run adds one', evidence: ['C1'], next: 'Run it once', wrong_cases: [], expected: [], keep: true, question: '' }),
				work: { T1: [act(write('a.txt', 'red')), ...Array(3).fill(say('It is red.'))] }
			});
			const r = await b.run();
			const [step] = b.store.job.tasks[0].steps;
			assert.deepStrictEqual([r.stopReason, step.state, r.finalText.includes('is not there')], ['done', ...(first === 'continue' ? ['accepted', false] : ['unproven', true])], `${r.finalText}\n${b.story().join('\n')}`);
		}
	});

	test('it is asked for only in a ticket, in a requirement of the plan, or as what another task needs: the test that makes it itself does not count either', async () => {
		const run = async (task: Record<string, unknown>, more: Record<string, unknown>, ticket = '') => {
			const b: EngineBench = disposables.add(new EngineBench({ 'a.txt': 'blue' }, {
				planner: () => planOf([{ title: 'Make it red', done_when: [LINE], changes: ['a.txt'], ...task }], more), cases: () => ({ cases: [proof(LINE, `has a.txt red && found ${FACTS}`)] }),
				judge: () => ({ causes: ['executor: something is missing'], progress: 'none', decision: 'abort', why: 'It is not there', evidence: ['C1'], next: '', wrong_cases: [], expected: [], keep: true, question: '' }),
				work: { T1: [act(write('a.txt', 'red')), say('It is red.'), say('It is red.')] }
			}, { folders: () => ['/p'], gather: async () => ticket ? [{ kind: 'ticket', name: 'SHOP-7', text: ticket }] : [] }));
			await b.run();
			return results(b)[0] ?? b.story().join('\n');
		};
		// (what the lines of the task itself name has to be there; what only stands elsewhere may be the work of another one)
		const no = `command not_run ${FACTS} is not there: only the test made one, and that was taken away again, so the test does not show whether it is right`;
		const asks = `command not_run ${WELL} ${FACTS} is not there: only the test made one, and that was taken away again. Only the request can say whether this is a fault. It is one when the request wants the file itself: whoever looks for it now finds nothing. It is none when the request only says what the program does whenever somebody starts it, or when only the test needs the file. If it is none, nothing is left to do for this test`;
		const needs = (line: string) => ({ requirements: [{ id: 'R1', title: 'What the user wants', quote: '', done_when: [LINE, line] }] });
		assert.deepStrictEqual([
			await run({}, {}), await run({}, {}, 'Write what the program found to results/facts.json'), await run({}, needs('results/facts.json has what the program found')), await run({ gives: ['results/facts.json with what it found'] }, {})
		], ['command pass', no, no, asks]);
	});

	test('the file is missing: the work goes back until it is there. A later task changes what it shows: whoever checks the finished work is told, and decides whether it has to be made anew or was to stay', async () => {
		const SEEN = '/p/results/seen.txt', line = `${SEEN} has what the program shows`;
		const says = `- ${SEEN}: it says "red", and the test wrote "red and bold"`;
		for (const isLeft of [false, true]) {
			const judged: string[] = [], looks: string[] = [];
			// (the worker starts the program itself)
			const makes = (text: string) => () => { b.save(SEEN, b.files.get('a.txt')); return say(text); };
			const b: EngineBench = bench({
				planner: () => planOf([{ title: 'Make it red', done_when: [LINE, line], changes: ['a.txt'] }, { title: 'Make it bold', done_when: ['a.txt says bold'], changes: ['a.txt'], needs: [{ task: 'T1', what: 'red', if: '' }] }]),
				cases: user => ({ cases: user.includes(`- ${line}`) ? [proof(LINE, 'has a.txt red'), proof(line, `shows ${SEEN} a.txt && has ${SEEN} red`)] : [proof('a.txt says bold', 'has a.txt bold')] }),
				judge: user => { judged.push(user); return { causes: ['executor: the file is missing'], progress: 'partial', decision: 'retry', why: 'Nobody made the file', evidence: ['C2'], next: 'Start the program once', wrong_cases: [], expected: [], keep: true, question: '' }; },
				accept: user => {
					looks.push(user);
					const isOut = !isLeft && user.includes(says);
					return { requirements: [{ id: 'R1', state: isOut ? 'partly' : 'met', why: 'Looked at', missing: isOut ? `${SEEN} shows the program as it was before` : '', quote: isOut ? 'Make it red' : '', untested: '' }], left_out: [] };
				},
				work: {
					T1: [act(write('a.txt', 'red')), say('It is red.'), makes('The file is there.')], T2: [act(write('a.txt', 'red and bold')), say('It is bold.')],
					T3: [makes('I made it anew.')]
				}
			});
			const r = await b.run();
			assert.deepStrictEqual(b.story('got', 'judge', 'task', 'end').filter(s => /^got T1.*C2 |judge|^task|end/.test(s)).map(s => s.slice(0, 40)), [
				'task T1 by plan: Make it red', 'task T2 by plan: Make it bold', 'got T1/S1/C2 not_run', 'judge: retry, partial', 'got T1/S1/C2 pass', ...(isLeft ? [] : ['task T3 by acceptance: Put right: Make it red'.slice(0, 40)]), 'end done'
			], b.story().join('\n'));
			assert.deepStrictEqual([r.stopReason, b.files.get(SEEN), judged.length, judged[0].includes('is not there: only the test made one, and that was taken away again')], ['done', isLeft ? 'red' : 'red and bold', 1, true]);
			// (made anew: nothing is told any more)
			assert.deepStrictEqual(looks.map(l => l.includes('=== FILES OF THE WORK THAT A TEST WROTE ANOTHER WAY JUST NOW ===') && l.includes(says)), isLeft ? [true] : [true, false], looks[0]);
		}
	});

	test('a later step of the same task changes what the file shows: that is told, and the step does not go back for it', async () => {
		const SEEN = '/p/results/seen.txt', line = `${SEEN} has what the program shows`;
		const steps = [{ title: 'Red', why: 'It was asked for', expected: [line], files: ['a.txt'] }, { title: 'Bold', why: 'It was asked for', expected: ['a.txt says bold'], files: ['a.txt'] }];
		const b: EngineBench = bench({
			planner: () => planOf([{ title: 'Make it red and bold', done_when: [line, 'a.txt says bold'], size: 'large' }]),
			cases: user => ({ cases: [/=== THE STEP ===[^=]*Expected:\n- a\.txt says bold/.test(user) ? proof('a.txt says bold', 'has a.txt bold') : proof(line, `shows ${SEEN} a.txt && has ${SEEN} red`)] }),
			work: {
				T1: [
					act({ name: 'submit_plan', args: { steps } }), act(write('a.txt', 'red')), () => { b.save(SEEN, b.files.get('a.txt')); return act({ name: 'submit_step_result', args: { result: 'It is red' } }); },
					act(write('a.txt', 'red and bold')), act({ name: 'submit_step_result', args: { result: 'It is bold' } }), say('It is red and bold.')
				]
			}
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.store.job.tasks[0].steps.map(s => s.state), b.files.get(SEEN), b.count('judge')], ['done', ['unproven', 'accepted'], 'red', 0], b.story().join('\n'));
		assert.match(b.store.job.tasks[0].steps[0].stateWhy ?? '', /seen\.txt says something else than the one the test made \(.*\), so the test does not show whether it is right/);
	});

	test('the command prints that all is well: the Judge is asked all the same, and the worker who is sent back reads which file is not there, or is older than the code', async () => {
		const judged: string[] = [];
		const b: EngineBench = bench({
			planner: () => planOf([{ title: 'Make it red', done_when: [`${FACTS} has what the program found`], changes: ['app.js'] }]), cases: (_u, n) => ({ cases: n ? [] : [proof(`${FACTS} has what the program found`, `has a.txt blue && found ${FACTS}`)] }),
			judge: user => { judged.push(user); return { causes: ['executor: the file'], progress: 'none', decision: judged.length > 1 ? 'abort' : 'retry', why: 'It has to be there', evidence: ['C1'], next: 'Correct it', wrong_cases: [], expected: [], keep: true, question: '' }; },
			// (the second time the file is there, and the code is newer)
			work: { T1: [act(write('app.js', 'one')), say('It is done.'), () => { b.save(FACTS, '{ "of": "yesterday" }'); return act(write('app.js', 'two')); }, say('It is there.'), say('It is there.')] }
		});
		await b.run();
		const open = b.store.job.tasks[0].steps[0].attempts.map(a => { const [r] = a.check; return [r?.got, r?.evidence, /is not there|made before the last change/.exec(r?.why ?? '')?.[0]]; });
		assert.deepStrictEqual(open.slice(0, 2), [['not_run', 'ok', 'is not there'], ['not_run', 'ok', 'made before the last change']], b.story().join('\n'));
		assert.match(b.readBy('T1'), /NOT DONE YET\.\n+Nobody could see whether this is right:\n- .*\n  The commands of the test ran and ended well\. But \/p\/results\/facts\.json is not there: only the test made one, and that was taken away again, so the test does not show whether it is right\n/);
		assert.ok(judged[1].includes('- continue: by the request what is open is no fault. The step is taken'), judged[1]);
	});

	test('a test of an earlier step ends with a fault, and it wrote the file another way as well: the fault counts, and the step goes back', async () => {
		const SEEN = '/p/results/seen.txt', line = `${SEEN} has what the program shows`;
		const steps = [{ title: 'Red', why: 'It was asked for', expected: [line], files: ['a.txt'] }, { title: 'Bold', why: 'It was asked for', expected: ['a.txt says bold'], files: ['a.txt'] }];
		const judged: string[] = [];
		const step = (result: string) => act({ name: 'submit_step_result', args: { result } });
		const b: EngineBench = bench({
			planner: () => planOf([{ title: 'Make it red and bold', done_when: [line, 'a.txt says bold'], size: 'large' }]),
			cases: user => ({ cases: [/=== THE STEP ===[^=]*Expected:\n- a\.txt says bold/.test(user) ? proof('a.txt says bold', 'has a.txt bold') : proof(line, `shows ${SEEN} a.txt && has ${SEEN} red`)] }),
			judge: user => { judged.push(user); return { causes: ['executor: red is gone'], progress: 'regression', decision: 'retry', why: 'Red is gone', evidence: ['C1'], next: 'Write red as well', wrong_cases: [], expected: [], keep: true, question: '' }; },
			work: { T1: [act({ name: 'submit_plan', args: { steps } }), act(write('a.txt', 'red')), () => { b.save(SEEN, b.files.get('a.txt')); return step('It is red'); }, act(write('a.txt', 'bold')), step('It is bold'), act(write('a.txt', 'red and bold')), step('It is both'), say('It is red and bold.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, judged.length, b.files.get('a.txt')], ['done', 1, 'red and bold'], b.story().join('\n'));
		assert.ok(b.story('got').includes('got T1/S1/C1 fail'), b.story('got').join('\n'));
	});

	test('two tests write the same file: the Verifier is told which test wrote which, and reads the one it names', async () => {
		const LIGHT = `found ${FACTS} && has a.txt re`;
		const got: string[] = [];
		let asked = '';
		const names = [FACTS, 'results/facts.json (1)', `${FACTS} (2)`, 'results/facts.json (3)'];
		const b = bench({
			cases: () => ({ cases: [proof(LINE, RUN), proof(LINE, LIGHT), eye] }),
			check: user => {
				if (user.includes(SHOWN)) {
					asked = user;
				} else if (user.startsWith('===')) {
					return seen(user);
				} else {
					got.push(user);
				}
				return got.length < names.length ? read(names[got.length]) : seen(asked);
			}
		});
		assert.strictEqual((await b.run()).stopReason, 'done', b.story().join('\n'));
		const which = `${FACTS} (1) (${RUN}), ${FACTS} (2) (${LIGHT})`;
		assert.ok(asked.includes(`${FACTS} (1) (written by: ${RUN})\n${FACTS} (2) (written by: ${LIGHT})\n`), asked);
		// (each ran twice before the work; the third name is one there is not)
		assert.deepStrictEqual([got[0].includes(which), got[1], got[2], got[3].startsWith('Error')], [true, '{ "run": "five" }', '{ "run": "six" }', true], got.join('\n'));
	});

	test('what a test wrote that turned out to be wrong is not shown', async () => {
		const WRONG = 'found /p/results/failure.json && has a.txt RED';
		let asked = '';
		const b = bench({
			cases: () => ({ cases: [proof(LINE, WRONG), eye] }),
			again: () => ({ cases: [{ id: 'C1', right: false, why: 'It is written small', what: 'It is red', command: RUN }] }),
			check: user => { asked = user.includes(SHOWN) ? user : asked; return seen(user); }
		});
		const { request } = b.server;
		// (the second look at the tests is over only when the wrong one failed)
		b.server.request = async (o, token) => { if (String(o.data).includes(JSON.stringify(CASES_AGAIN_PROMPT).slice(1, 80))) { await new Promise<void>(done => setTimeout(done, 50)); } return request(o, token); };
		assert.strictEqual((await b.run()).stopReason, 'done', b.story().join('\n'));
		assert.deepStrictEqual([b.commands.includes(WRONG), asked.includes(FACTS), asked.includes('failure.json')], [true, true, false], `${b.story().join('\n')}\n${asked.slice(-1500)}`);
	});

	const judged = (decision: string, more: object = {}) => ({ causes: ['executor: see why'], progress: 'partial', decision, why: 'By the request', evidence: ['C1'], next: decision === 'continue' ? '' : 'Do it', wrong_cases: [], expected: [], keep: true, question: '', ...more });
	const TOTALS = '{ "total": 5 }', SAVED = `The totals are saved in ${FACTS}`, part = (text: string, name: string) => { const at = text.indexOf(`=== ${name}`), end = text.indexOf('\n=== ', at + 5); return at < 0 ? '' : text.slice(at, end < 0 ? undefined : end); };

	test('the test made the file that is missing and changed another one as well: it does not count, everybody reads how it ended, and the step is not taken as fully done', async () => {
		for (const end of [' && has b.txt green', '']) {
			const b = bench({
				planner: () => planOf([{ title: 'Make it red', done_when: [SAVED], changes: ['a.txt'] }]), cases: (_u, n) => ({ cases: n ? [] : [proof(SAVED, `has a.txt red && found ${FACTS} && shows /p/data/orders.db a.txt${end}`)] }),
				judge: () => judged('continue'), work: { T1: [act(write('a.txt', 'red')), ...Array(9).fill(say('It is red.'))] }
			}, { 'b.txt': 'blue', '/p/data/orders.db': 'orders' });
			await b.run();
			const why = results(b)[0], report = part(b.readBy('judge', 0), 'THE TEST REPORT'), step = b.store.job.tasks[0].steps[0];
			assert.ok(why.startsWith(`command not_run The test itself changed files (/p/data/orders.db, ${FACTS}), so it does not count${end ? '. It ended with exit code 1' : ''}. ${FACTS} is not there: only the test made one`) && !why.includes('Only the request can say'), why);
			assert.deepStrictEqual([step.state, report.includes('exit code 1'), /facts\.json/.test(step.stateWhy ?? '')], ['unproven', !!end, true], report);
		}
	});

	test('something else is open besides the file: the Judge is told that the user reads what was not checked, so the user reads of both', async () => {
		const b = bench({
			planner: () => planOf([{ title: 'Make it red', done_when: [SAVED, 'The window opens'], changes: ['a.txt'] }]),
			cases: (_u, n) => ({ cases: n ? [] : [proof(SAVED, `has a.txt red && found ${FACTS}`), proof('The window opens', 'hangs a.txt red')] }), judge: () => judged('continue'), work: { T1: [act(write('a.txt', 'red')), ...Array(9).fill(say('It is red.'))] }
		});
		await b.run();
		const step = b.store.job.tasks[0].steps[0];
		assert.ok(part(b.readBy('judge', 0), 'DECISIONS').includes('and the user reads what was not checked'), b.readBy('judge', 0));
		assert.ok(step.state === 'unproven' && step.stateWhy!.includes('facts.json is not there') && step.stateWhy!.includes('stopped after 120 seconds'), step.stateWhy);
	});

	test('the test failed and the file is missing: whoever works on it reads both at once', async () => {
		const b = bench({
			planner: () => planOf([{ title: 'The totals', done_when: [SAVED], changes: ['a.txt'] }]), cases: (_u, n) => ({ cases: n ? [] : [proof(SAVED, `shows ${FACTS} totals.txt && has a.txt red`)] }), judge: () => judged('retry'),
			work: { T1: [act(write('a.txt', 'green')), say('It is done.'), act(write('a.txt', 'red'), write(FACTS, TOTALS)), say('It is red now, and the file is there.')] }
		}, { 'totals.txt': TOTALS });
		const r = await b.run();
		const told = b.asked.filter(a => a.by === 'T1')[2].text;
		assert.ok(told.includes('a.txt says: green') && told.includes(`${FACTS} is not there: only the test made one`) && !told.includes('Only the request can say'), told);
		assert.deepStrictEqual([r.stopReason, b.count('judge')], ['done', 1], b.story().join('\n'));
	});

	test('the test of an earlier step runs again at the end, and the file is still missing: the Judge reads which one', async () => {
		const second = 'readme.txt names the program', steps = [{ title: 'The program', why: 'asked', expected: [SAVED], files: ['a.txt'] }, { title: 'The readme', why: 'asked', expected: [second], files: ['readme.txt'] }];
		const step = (result: string) => act({ name: 'submit_step_result', args: { result } });
		const b = bench({
			planner: () => planOf([{ title: 'Report and readme', done_when: [SAVED, second], size: 'large' }]),
			cases: user => ({ cases: [/=== THE STEP ===[^=]*Expected:\n- readme/.test(user) ? proof(second, 'has readme.txt report') : proof(SAVED, `has a.txt red && found ${FACTS}`)] }), judge: () => judged('continue'),
			work: { T1: [act({ name: 'submit_plan', args: { steps } }), act(write('a.txt', 'red')), step('The program is there'), act(write('readme.txt', 'report')), step('The readme is there'), ...Array(5).fill(say('All is there.'))] }
		});
		await b.run();
		assert.strictEqual(b.count('judge'), 2, b.story().join('\n'));
		assert.match(part(b.readBy('judge', 1), 'THE TEST REPORT'), /a test of an earlier step, which was taken with this open\)\n {2}now: NOT RUN \([^]*facts\.json is not there/);
	});

	test('a later task takes a file away that the work had brought: at the end that is a failure with a repair', async () => {
		const b: EngineBench = bench({
			planner: () => planOf([{ title: 'The totals', done_when: [SAVED], changes: ['a.txt'] }, { title: 'Tidy up', done_when: ['b.txt says tidy'], changes: ['b.txt'] }]),
			cases: user => ({ cases: user.includes(`- ${SAVED}`) ? [proof(SAVED, `has a.txt red && shows ${FACTS} totals.txt`)] : [proof('b.txt says tidy', 'has b.txt tidy')] }), judge: () => judged('continue'),
			accept: () => ({ requirements: [{ id: 'R1', state: 'met', why: '', missing: '', untested: '' }], left_out: [] }),
			work: {
				// (a program of the work writes it, no file tool)
				T1: [act(write('a.txt', 'red')), () => { b.save(FACTS, TOTALS); return say('It is there.'); }], T3: [() => { b.save(FACTS, TOTALS); return say('It is there again.'); }],
				T2: [act(write('b.txt', 'tidy')), () => { b.save(FACTS, undefined); return say('It is tidy.'); }]
			}
		}, { 'totals.txt': TOTALS });
		const r = await b.run();
		const repair = b.store.job.tasks[2];
		assert.ok(repair?.by === 'acceptance' && repair.why.includes('It passed before, and now a file is gone') && repair.why.includes('facts.json is not there'), repair?.why ?? b.story().join('\n'));
		assert.deepStrictEqual([r.stopReason, b.files.get(FACTS)], ['done', TOTALS]);
	});

	test('an earlier plan broke the test of the project, and the Verifier names that test itself: it still has to pass', async () => {
		const b = bench({
			planner: () => planOf([{ title: 'Make it red', done_when: ['app.js says red'], changes: ['app.js'] }]),
			cases: () => ({ cases: [proof('app.js says red', 'has app.js red'), { ...proof('app.js says red', 'has app.js tests'), what: 'The tests of the project still pass', kind: 'still' }] }),
			judge: (_u, n) => n ? judged('retry', { next: 'Keep the tests' }) : judged('replan', { causes: ['planning: it does not work like this'], next: 'Another way' }),
			work: { T1: [act(write('app.js', 'green')), say('Done.'), act(write('app.js', 'red')), say('It is red.'), act(write('app.js', 'red, 2 tests')), say('It is red, and the tests are there.')] }
		}, { 'app.js': 'blue, 2 tests' }, { testsOf: async () => ({ files: ['test.js'], commands: ['has app.js tests'] }) });
		assert.deepStrictEqual([(await b.run()).stopReason, b.files.get('app.js')], ['done', 'red, 2 tests'], b.story().join('\n'));
	});
});
