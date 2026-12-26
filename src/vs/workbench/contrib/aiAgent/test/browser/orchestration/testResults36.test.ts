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
	const eye = { covers: LINE, what: 'Look at what the program showed', kind: 'new', how: 'look' };
	const seen = (user: string) => ({ results: [...user.matchAll(/^(C\d+): /gm)].map(m => ({ id: m[1], got: 'pass', why: 'It is so', evidence: 'write_file a.txt' })), false_claim: '', wrong_language: false });
	const bench = (script: Partial<IScript>, files: Record<string, string> = {}): EngineBench =>
		disposables.add(new EngineBench({ 'a.txt': 'blue', ...files }, { work: { T1: [act(write('a.txt', 'red')), say('It is red.')] }, ...script }, { folders: () => ['/p'], readTools: [tool(READ_FILE_TOOL)] }));
	const read = (path: string) => act({ name: READ_FILE_TOOL, args: { path } });
	const results = (b: EngineBench) => { const step = b.store.job.tasks[0].steps[0], a = step.attempts.at(-1)!; return step.cases.flatMap(c => outcomeOf(a, c.id) ? [`${c.how} ${outcomeOf(a, c.id)!.got} ${outcomeOf(a, c.id)!.why ?? ''}`.trim()] : []); };
	const found = (b: EngineBench) => b.commands.filter(c => c === RUN).length;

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

	test('the step has to bring this file: the test that makes it itself counts only when the work brought it, and the reason says what to do', async () => {
		const line = `${FACTS} has what the program found`;
		const run = async (before: string | undefined, wrote?: string) => {
			const b = bench({
				planner: () => planOf([{ title: 'Make it red', done_when: [LINE, line], changes: ['a.txt'] }]), cases: (_u, n) => ({ cases: n ? [] : [proof(LINE, 'has a.txt red'), proof(line, `has a.txt red && found ${FACTS}`)] }),
				judge: () => ({ causes: ['executor: something is missing'], progress: 'none', decision: 'abort', why: 'It is not there', evidence: ['C2'], next: '', wrong_cases: [], expected: [], keep: true, question: '' }),
				work: { T1: [act(...(wrote === undefined ? [] : [write(FACTS, wrote)]), write('a.txt', 'red')), say('It is red.'), say('It is red.')] }
			}, before === undefined ? {} : { [FACTS]: before });
			await b.run();
			assert.strictEqual(b.files.get(FACTS), wrote ?? before);
			return results(b)[1];
		};
		const no = `command not_run The test itself changed files (${FACTS}), so it does not count`;
		assert.strictEqual(await run('{ "run": "ten" }'), 'command pass');
		assert.ok((await run(undefined)).startsWith(`${no}: the work has to bring such a file, and `));
		const other = await run('{ "run": "ten", "failed": "all" }');
		assert.ok(other.startsWith(`${no}: the work has to bring such a file, and `) && other.includes('failed'), other);
		// (what a tool of the worker wrote is the work: a test that writes over it does not count)
		assert.strictEqual(await run(undefined, '{ "run": "ten" }'), no);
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
		const no = `command not_run The test itself changed files (${FACTS}), so it does not count: the work has to bring such a file, and it is only there when the test makes it (${FACTS})`;
		const needs = (line: string) => ({ requirements: [{ id: 'R1', title: 'What the user wants', quote: '', done_when: [LINE, line] }] });
		assert.deepStrictEqual([
			await run({}, {}), await run({}, {}, 'Write what the program found to results/facts.json'), await run({}, needs('results/facts.json has what the program found')), await run({ gives: ['results/facts.json with what it found'] }, {})
		], ['command pass', no, no, no]);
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
});
