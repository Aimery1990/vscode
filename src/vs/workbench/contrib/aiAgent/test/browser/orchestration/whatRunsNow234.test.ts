/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { bufferToStream, VSBuffer } from '../../../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IJobHost } from '../../../browser/orchestration/jobHost.js';
import { jobNow } from '../../../common/orchestration/atWork.js';
import { JobEvent, jobOfEvents } from '../../../common/orchestration/jobModel.js';
import { CASES_AGAIN_PROMPT, WRITER_PROMPT } from '../../../common/orchestration/rolePrompts.js';
import { act, EngineBench, IScript, planOf, proof, say, write } from './engineBench.js';

/** UI-234: whoever looks at a job sees which test runs now, and which role is at work, from its beginning on. */
suite('UI-234 what runs now', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const bench = (script: Partial<IScript>, over: Partial<IJobHost> = {}): EngineBench => disposables.add(new EngineBench({ 'a.txt': 'blue', 'b.txt': 'blue' }, { work: { T1: [act(write('a.txt', 'red')), say('It is red.')] }, ...script }, over));
	/** The tests of the job: when each begins, waits and is over, in order. */
	const tests = (b: EngineBench) => b.store.events.flatMap(e => {
		switch (e.e) {
			case 'trying': return [e.id === undefined ? `${e.on}#${e.n} none` : `${e.id}#${e.n} ${e.as ?? 'runs'}${e.for ? ` for ${e.for.join()}` : ''}`];
			case 'case_before': return [`${e.id} was ${e.got}`];
			// (but for the check of the text, which is no test that runs)
			case 'got': return b.store.job.tasks.some(t => t.steps.some(s => s.cases.some(c => c.id === e.id && c.how === 'auto'))) ? [] : [`${e.id} ${e.got}`];
			default: return [];
		}
	});
	const calls = (b: EngineBench) => b.store.events.flatMap((e: JobEvent) => e.e === 'asks' ? [`${e.role} begins: ${e.what}${e.on ? ` ${e.on}` : ''}`] : e.e === 'use' && e.role !== 'executor' ? [`${e.role} ends: ${e.what}${e.on ? ` ${e.on}` : ''}`] : []);
	const none = (b: EngineBench) => assert.deepStrictEqual([b.store.job.asking, b.store.job.tasks.flatMap(t => t.steps.flatMap(s => s.trying ?? []))], [[], []]);
	/** Waits for something to be in the record; the test ends in any case. */
	const until = async (b: EngineBench, is: (e: JobEvent) => boolean) => {
		for (let i = 0; i < 1000 && !b.store.events.some(is); i++) {
			await timeout(1);
		}
	};

	test('one task: a test runs before the work and after it, and each call of a role has a beginning and an end', async () => {
		const seen: string[] = [];
		const b = bench({}, { runCheck: async command => { seen.push(b.store.job.tasks[0].steps[0].trying!.id); return { ...b['runCheck'](command), ms: 1 }; } });
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, tests(b), seen], ['done', ['T1/S1/C1#1 before', 'T1/S1/C1 was fail', 'T1/S1/C1#1 runs', 'T1/S1/C1 pass'], ['T1/S1/C1', 'T1/S1/C1']], b.story().join('\n'));
		const all = calls(b);
		const open: string[] = [];
		for (const c of all) {
			const [role, state, what] = [c.split(' ')[0], c.split(' ')[1], c.slice(c.indexOf(':'))];
			if (state === 'begins:') {
				open.push(role + what);
			} else {
				assert.ok(open.includes(role + what), `${c} never began\n${all.join('\n')}`);
				open.splice(open.indexOf(role + what), 1);
			}
		}
		assert.deepStrictEqual([open, all.length > 3, all.includes('verifier begins: write the test cases T1/S1')], [[], true, true], all.join('\n'));
		none(b);
	});

	test('the Verifier that reads the work and the Judge that decides are seen while they do it', async () => {
		const seen: string[] = [];
		const note = () => seen.push(...b.store.job.asking.map(a => `${a.role}: ${a.what} ${a.on ?? ''}`));
		const b = bench({
			cases: () => ({ cases: [{ covers: 'a.txt says red', what: 'Is it red?', kind: 'new', how: 'look' }] }),
			check: (_u, n) => { note(); return { results: [{ id: 'C1', got: n ? 'pass' : 'fail', why: n ? 'It is' : 'It is not', evidence: n ? '+red' : '+green' }], false_claim: '', wrong_language: false }; },
			judge: () => { note(); return { causes: ['executor: the wrong word'], progress: 'none', decision: 'retry', why: 'It is not red', evidence: ['C1'], next: 'Write red', wrong_cases: [], expected: [], keep: true, question: '' }; },
			work: { T1: [act(write('a.txt', 'green')), say('It is red.'), act(write('a.txt', 'red')), say('Now it is red.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, [...new Set(seen)].sort()], ['done', ['judge: decide T1/S1', 'verifier: check the text T1/S1', 'verifier: look at the work T1/S1']], `${seen.join('\n')}\n${b.story().join('\n')}`);
		none(b);
	});

	const two = (more: object[] = [{}, {}]) => planOf([{ title: 'Red', done_when: ['a.txt says red'], changes: ['a.txt'], ...more[0] }, { title: 'Whole', done_when: ['b.txt is whole'], changes: ['b.txt'], ...more[1] }]);
	const limits = { options: { maxWorkers: 2, verifyAnswersByReading: false } } satisfies Partial<IJobHost>;

	test('two tasks: the test of one waits while that of the other runs, and says for which task', async () => {
		let first = true;
		const b = bench({
			planner: () => two(), cases: user => ({ cases: user.includes('b.txt is whole') ? [proof('b.txt is whole', 'has b.txt whole')] : [proof('a.txt says red', 'has a.txt red')] }),
			work: { T1: [act(write('a.txt', 'red')), say('It is red.')], T2: [act(write('b.txt', 'whole')), say('It is whole.')] }
		}, {
			...limits, runCheck: async command => {
				if (first) {
					first = false;
					await until(b, e => e.e === 'trying' && e.as === 'waits');
				}
				return { ...b['runCheck'](command), ms: 1 };
			}
		});
		const r = await b.run();
		const all = tests(b);
		const waits = all.findIndex(l => l.includes('waits'));
		const [, own, other] = /^(T\d)\/S1\/C1#\d waits for (T\d)$/.exec(all[waits]) ?? [];
		assert.ok(own && other && own !== other, all.join('\n'));
		// (after it waited, it runs, and the other one has its result)
		assert.deepStrictEqual(all.slice(waits + 1, waits + 3).map(l => l.slice(0, 8)).sort(), ['T1/S1/C1', 'T2/S1/C1'], all.join('\n'));
		assert.ok(all.slice(waits + 1, waits + 3).includes(`${own}/S1/C1#1 before`), all.join('\n'));
		assert.strictEqual(r.stopReason, 'done', b.story().join('\n'));
		none(b);
	});

	test('a test that failed while another task was writing waits for it, and then runs again', async () => {
		const b = bench({
			planner: () => two(), cases: user => ({ cases: user.includes('b.txt is whole') ? [proof('b.txt is whole', 'has b.txt whole')] : [proof('a.txt says red', 'has a.txt red && lacks b.txt half')] }),
			work: { T1: [act(write('a.txt', 'red')), say('It is red.')], T2: [act(write('b.txt', 'whole')), say('It is whole.')] }
		}, {
			...limits, worker: () => ({
				invokeTool: async call => {
					if (call.args.path === 'b.txt') {
						b.files.set('b.txt', 'half');
						await until(b, e => e.e === 'trying' && e.as === 'waits' && e.id === 'T1/S1/C1' && e.n === 1);
					} else {
						// (T2 is in the middle of its change when T1 is done)
						for (let i = 0; i < 1000 && b.files.get('b.txt') !== 'half'; i++) {
							await timeout(1);
						}
					}
					return b.invoke(call);
				},
				onEvent: () => { }, repeated: () => undefined, approachChanged: () => { }, bind: () => { }, readLast: () => [], dispose: () => { }
			})
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, tests(b).filter(l => l.startsWith('T1/S1/C1') && !/before|was/.test(l)).slice(0, 4)], ['done', ['T1/S1/C1#1 runs', 'T1/S1/C1#1 waits for T2', 'T1/S1/C1#1 again', 'T1/S1/C1 pass']], `${tests(b).join('\n')}\n${b.story().join('\n')}`);
		none(b);
	});

	test('a test that changed a file runs a second time, and that is said', async () => {
		const b = bench({ cases: (_u, n) => ({ cases: n ? [] : [proof('a.txt says red', 'has a.txt red'), proof('a.txt says red', 'spoil b.txt')] }) });
		await b.run();
		assert.deepStrictEqual(tests(b).filter(l => l.startsWith('T1/S1/C2')).slice(0, 2), ['T1/S1/C2#1 before', 'T1/S1/C2#1 again'], tests(b).join('\n'));
		none(b);
	});

	test('a result that is not told yet, for the test is looked at once more: no test runs meanwhile', async () => {
		let meanwhile: unknown = 'nobody looked';
		const b: EngineBench = bench({ cases: () => ({ cases: [proof('a.txt says red', 'has a.txt crimson')] }), again: () => ({ cases: [{ id: 'C1', goes: 'a.txt has red', right: false, why: 'The request does not say crimson', what: 'a.txt says red', command: 'has a.txt red' }] }) }, {
			transport: {
				request: async (options, token) => {
					// (the second look comes only when the test has failed)
					if ((options.data as string).includes(JSON.stringify(CASES_AGAIN_PROMPT).slice(1, 200))) {
						await until(b, e => e.e === 'trying' && e.id === undefined);
						meanwhile = b.store.job.tasks[0].steps[0].trying;
					}
					return b.server.request(options, token);
				}
			}
		});
		const r = await b.run();
		const all = tests(b);
		assert.deepStrictEqual([r.stopReason, all.slice(all.indexOf('T1/S1/C1#1 runs')), meanwhile], ['done', ['T1/S1/C1#1 runs', 'T1/S1#1 none', 'T1/S1/C2#1 runs', 'T1/S1/C2 pass'], undefined], `${all.join('\n')}\n${b.story().join('\n')}`);
		none(b);
	});

	test('Stop while a test runs, and while a role writes: nothing runs any more; Continue does not bring it back', async () => {
		const b = bench({}, { runCheck: async command => { b.stop.cancel(); return { ...b['runCheck'](command), ms: 1 }; } });
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, tests(b)], ['cancelled', ['T1/S1/C1#1 before']], b.story().join('\n'));
		none(b);
		const c = bench({ planner: () => { c.stop.cancel(); return planOf([{ title: 'Make it red', done_when: ['a.txt says red'] }]); } });
		await c.run();
		none(c);
		// (AnyAgent itself was ended in the middle of the test: the record has no end of it)
		const cut = b.store.events.slice(0, b.store.events.findIndex(e => e.e === 'trying') + 1);
		const d = disposables.add(new EngineBench({ 'a.txt': 'blue', 'b.txt': 'blue' }, { work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } }, {}, cut));
		assert.strictEqual((await d.run()).stopReason, 'done', d.story().join('\n'));
		none(d);
	});

	test('a test ends with an error of the host, the right to run commands is taken back while one waits: no test looks as if it still ran', async () => {
		let asks = 0;
		const b = bench({ judge: () => ({ causes: ['environment: no commands'], progress: 'none', decision: 'block', why: 'No test may run', evidence: ['C1'], next: '', wrong_cases: [], expected: [], keep: true, question: '' }) }, {
			runCheck: async command => {
				if (asks++) {
					throw new Error('disk full');
				}
				return { ...b['runCheck'](command), ms: 1 };
			}
		});
		const still: string[] = [];
		disposables.add(b.store.onDidAdd(e => { if (e.e === 'judge' || e.e === 'task_state') { still.push(...b.store.job.tasks.flatMap(t => t.steps.flatMap(s => s.trying ? [`${e.e}: ${s.trying.id}`] : []))); } }));
		await b.run();
		assert.deepStrictEqual([asks > 1, still], [true, []], b.story().join('\n'));
		none(b);

		// (Agent Central gives no runCheck any more once the user has taken the tick away)
		let allowed = true;
		const c: EngineBench = bench({
			planner: () => two(), cases: user => ({ cases: user.includes('b.txt is whole') ? [proof('b.txt is whole', 'has b.txt whole')] : [proof('a.txt says red', 'has a.txt red')] }),
			work: { T1: [act(write('a.txt', 'red')), say('It is red.')], T2: [act(write('b.txt', 'whole')), say('It is whole.')] }
		}, Object.defineProperty({ ...limits }, 'runCheck', {
			enumerable: true, get: () => !allowed ? undefined : async (command: string) => {
				await until(c, e => e.e === 'trying' && e.as === 'waits');
				allowed = false;
				await timeout(5);
				allowed = true;
				return { ...c['runCheck'](command), ms: 1 };
			}
		}) as Partial<IJobHost>);
		await c.run();
		assert.ok(!c.store.events.some(e => JSON.stringify(e).includes('is not a function')), c.story().join('\n'));
		none(c);
	});

	test('UI-237: the final check of the engine: the number of each test and of all is the one that is told', async () => {
		const seen: string[] = [];
		const b: EngineBench = bench({
			planner: () => two(), cases: user => ({ cases: user.includes('b.txt is whole') ? [proof('b.txt is whole', 'has b.txt whole')] : [proof('a.txt says red', 'has a.txt red'), proof('a.txt says red', 'has a.txt re')] }),
			work: { T1: [act(write('a.txt', 'red')), say('It is red.')], T2: [act(write('b.txt', 'whole')), say('It is whole.')] }
		}, {
			runCheck: async command => {
				if (b.store.job.phase === 'accepting') {
					seen.push(`${command} | ${jobNow(b.store.job, b.store.events)?.words}`);
				}
				return { ...b['runCheck'](command), ms: 1 };
			}
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, seen], ['done', ['has a.txt red', 'has a.txt re', 'has b.txt whole'].map((c, i) => `${c} | Final check: running the tests of all tasks again, test ${i + 1} of 3`)], b.story().join('\n'));
	});

	test('the Writer gets no answer from the server: its beginning has an end all the same', async () => {
		const b: EngineBench = bench({
			planner: () => two(), cases: user => ({ cases: user.includes('b.txt is whole') ? [proof('b.txt is whole', 'has b.txt whole')] : [proof('a.txt says red', 'has a.txt red')] }),
			work: { T1: [act(write('a.txt', 'red')), say('It is red.')], T2: [act(write('b.txt', 'whole')), say('It is whole.')] }
		}, {
			transport: {
				request: async (options, token) => (options.data as string).includes(JSON.stringify(WRITER_PROMPT).slice(1, 200))
					? { res: { statusCode: 400, headers: {} }, stream: bufferToStream(VSBuffer.fromString('{"error":{"message":"bad request"}}')) } : b.server.request(options, token)
			}
		});
		await b.run();
		assert.deepStrictEqual(calls(b).filter(c => c.startsWith('writer')), ['writer begins: write the answer', 'writer ends: write the answer'], calls(b).join('\n'));
		none(b);
	});

	test('a record that ends in the middle of a test (AnyAgent was ended by force): what is read from it does not say that the test runs', async () => {
		const b = bench({});
		await b.run();
		const cut = b.store.events.slice(0, b.store.events.findIndex(e => e.e === 'trying') + 1);
		const job = jobOfEvents(cut)!;
		assert.deepStrictEqual([cut.at(-1)?.e, job.tasks[0].steps[0].trying, job.asking], ['trying', undefined, []]);
	});

	test('the host fails in a call of a role: its beginning has an end', async () => {
		const b: EngineBench = bench({}, {
			worker: (_name, role) => {
				if (role === 'verifier') {
					throw new Error('disk full');
				}
				return { invokeTool: async call => b.invoke(call), onEvent: () => { }, repeated: () => undefined, approachChanged: () => { }, bind: () => { }, readLast: () => [], dispose: () => { } };
			}
		});
		await b.run();
		assert.ok(b.store.events.some(e => e.e === 'use' && e.role === 'verifier' && e.calls === 0 && e.error === 'disk full'), calls(b).join('\n'));
		none(b);
	});
});
