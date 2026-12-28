/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AgentLoopEvent, IAgentLoopProvider, IAgentToolCall, IAgentToolOutcome, IMAGES_NOT_SUPPORTED_NOTICE } from '../../../common/agentLoop.js';
import { TOOLS_OFF_MESSAGE } from '../../../common/agentLongRun.js';
import { JobEvent, JobRole, JobStore } from '../../../common/orchestration/jobModel.js';
import { runAgentLoop } from '../../../browser/agentLoopEngine.js';
import { ILlmTransport } from '../../../browser/llmProviders/llmHttp.js';
import { JobBudget } from '../../../browser/orchestration/jobBudget.js';
import { IJobHost, IJobLimits, IJobPlace } from '../../../browser/orchestration/jobHost.js';
import { SlottedTransport } from '../../../browser/orchestration/modelSlots.js';
import { IRoleAsk, RoleCalls } from '../../../browser/orchestration/roleCalls.js';
import { FakeLlmTransport, ScriptedReply } from '../fakeLlmTransport.js';

suite('AI-07 RoleCalls', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const KEY = 'sk-test-secret-key-1234567890';
	const provider: IAgentLoopProvider = { providerId: 'custom-openai', model: 'gpt-5.5', apiKey: KEY, baseUrl: 'http://127.0.0.1:1/v1' };
	const tool = (name: string) => ({ name, description: name, inputSchema: { type: 'object', properties: {} } });

	interface IWorker { readonly name: string; readonly role: JobRole; readonly events: { readonly event: AgentLoopEvent; readonly place: IJobPlace }[]; disposed: number }
	interface IVerdict { readonly ok: boolean }
	interface IMessage { readonly role: string; readonly content: string; readonly tool_call_id?: string }

	const messages = (t: FakeLlmTransport, n: number) => t.requests[n].body.messages as IMessage[];
	const toolNames = (t: FakeLlmTransport, n: number) => ((t.requests[n].body.tools ?? []) as { function: { name: string } }[]).map(x => x.function.name);
	const read = (path: string, id?: string): ScriptedReply => ({ tools: [{ name: 'read_file', args: { path }, ...(id ? { id } : {}) }], usage: { input: 100, output: 10 } });

	const setUp = (replies: ScriptedReply[] | FakeLlmTransport, over: Partial<IJobHost> = {}, limits: IJobLimits = { maxSteps: Infinity }) => {
		const transport = replies instanceof FakeLlmTransport ? replies : new FakeLlmTransport(replies);
		const workers: IWorker[] = [];
		const reads: IAgentToolCall[] = [];
		const host: IJobHost = {
			transport, provider, limits,
			loop: { systemPrompt: 'THE WORKER', tools: [tool('edit_file')], effort: 'high' },
			options: { maxWorkers: 2, verifyAnswersByReading: true },
			request: 'THE REQUEST', userMessage: 'THE MESSAGE',
			gather: async () => [],
			worker: (name, role) => {
				const w: IWorker = { name, role, events: [], disposed: 0 };
				workers.push(w);
				return {
					invokeTool: async () => { throw new Error('a role never uses the tools of the work'); },
					onEvent: (event, place) => { w.events.push({ event, place }); },
					repeated: () => undefined, approachChanged: () => { }, bind: () => { },
					readLast: () => [],
					dispose: () => { w.disposed++; }
				};
			},
			changes: () => undefined,
			readFile: async () => undefined,
			testsOf: async () => ({ files: [], commands: [] }),
			readTools: [tool('read_file')],
			read: async (call): Promise<IAgentToolOutcome> => { reads.push(call); return { text: `CONTENT OF ${call.args.path}` }; },
			mask: text => text, maskSecrets: text => text,
			...over
		};
		const store = disposables.add(new JobStore('job1', 'THE REQUEST'));
		const budget = new JobBudget(limits);
		return { host, transport, workers, reads, store, budget, roles: new RoleCalls(host, store, budget) };
	};

	const question: IRoleAsk<IVerdict> = {
		role: 'judge', what: 'decision', system: 'YOU DECIDE', user: 'THE CASE',
		read: json => typeof json.ok === 'boolean' ? { ok: json.ok } : 'The field "ok" must be true or false.'
	};
	const uses = (store: JobStore) => store.events.filter((e): e is Extract<JobEvent, { e: 'use' }> => e.e === 'use').map(({ at: _at, ms, ...rest }) => { assert.ok(ms >= 0); return rest; });

	suite('ask', () => {
		test('one request without tools; the value, the use event, the tokens in the budget', async () => {
			const s = setUp([{ text: '{"ok": true}', usage: { input: 120, output: 8, cached: 100 } }], {}, { maxSteps: 5, maxTotalTokens: 1000 });
			const r = await s.roles.ask({ ...question, task: 'T1' }, CancellationToken.None);
			assert.deepStrictEqual(r, { value: { ok: true }, text: '{"ok": true}' });
			assert.strictEqual(s.transport.requests.length, 1);
			assert.deepStrictEqual(messages(s.transport, 0), [{ role: 'system', content: 'YOU DECIDE' }, { role: 'user', content: 'THE CASE' }]);
			assert.deepStrictEqual(toolNames(s.transport, 0), []);
			assert.deepStrictEqual(uses(s.store), [{ e: 'use', role: 'judge', what: 'decision', task: 'T1', on: undefined, model: 'gpt-5.5', calls: 1, input: 120, output: 8, cached: 100 }]);
			assert.deepStrictEqual([s.store.job.use.judge.calls, s.store.job.use.judge.input, s.store.job.use.judge.cached], [1, 120, 100]);
			// 20 + 20% of 100 + 8 tokens, and no turn
			assert.deepStrictEqual([s.budget.tokenLimitFor('T1'), s.budget.stepLimitFor('T1')], [952, 5]);
		});

		test('the JSON may stand in a code block, after thinking, or with words around it', async () => {
			for (const text of ['```json\n{"ok": true}\n```', '<think>maybe {"ok": false}?</think>{"ok": true}', 'Here it is: {"ok": true} That is all.']) {
				const s = setUp([{ text }]);
				const r = await s.roles.ask(question, CancellationToken.None);
				assert.deepStrictEqual([r.value, r.error, r.text], [{ ok: true }, undefined, text]);
				assert.strictEqual(s.transport.requests.length, 1);
			}
		});

		test('the reader gets the answer as it came, too', async () => {
			const s = setUp([{ text: 'Sure. {"ok": true}' }]);
			const got: string[] = [];
			await s.roles.ask({ ...question, read: (json, text) => { got.push(JSON.stringify(json), text); return { ok: true }; } }, CancellationToken.None);
			assert.deepStrictEqual(got, ['{"ok":true}', 'Sure. {"ok": true}']);
		});

		test('a value that counts as false is still a value', async () => {
			const s = setUp([{ text: '{"n": 0}' }]);
			const r = await s.roles.ask<number>({ ...question, read: json => json.n as number }, CancellationToken.None);
			assert.deepStrictEqual([r.value, r.error, s.transport.requests.length], [0, undefined, 1]);
		});

		test('a refused answer is asked for once more, in the same conversation, with the exact problem', async () => {
			const s = setUp([{ text: '{"ok": "yes"}', usage: { input: 100, output: 10 } }, { text: '{"ok": true}', usage: { input: 150, output: 5 } }]);
			const r = await s.roles.ask(question, CancellationToken.None);
			assert.deepStrictEqual(r, { value: { ok: true }, text: '{"ok": true}' });
			assert.deepStrictEqual(messages(s.transport, 1).map(m => [m.role, m.content]), [
				['system', 'YOU DECIDE'], ['user', 'THE CASE'], ['assistant', '{"ok": "yes"}'],
				['user', 'Your reply could not be used: The field "ok" must be true or false.\n\nReply again with the whole corrected JSON only.']
			]);
			// one use event for both requests
			assert.deepStrictEqual(uses(s.store).map(u => [u.calls, u.input, u.output, u.error]), [[2, 250, 15, undefined]]);
		});

		test('small slips in the JSON are put right without a second call', async () => {
			const s = setUp([{ text: '{"ok": true,}' }]);
			const r = await s.roles.ask(question, CancellationToken.None);
			assert.deepStrictEqual([r.value, s.transport.requests.length], [{ ok: true }, 1]);
		});

		test('the requests go through the model access of the job; its tokens are kept with the model that answered', async () => {
			const s = setUp([]);
			const shared = new FakeLlmTransport([{ text: '{"ok": true}', usage: { input: 30, output: 3 } }]);
			const r = await new RoleCalls(s.host, s.store, s.budget, shared).ask(question, CancellationToken.None);
			assert.deepStrictEqual([r.value, s.transport.requests.length, shared.requests.length], [{ ok: true }, 0, 1]);
			assert.deepStrictEqual(s.budget.total(), { turns: 0, usage: { input: 30, output: 3 }, byModel: { 'gpt-5.5': { input: 30, output: 3 } } });
		});

		test('refused twice: no third try, the error says the last problem', async () => {
			const s = setUp([{ text: 'I think it is fine.' }, { text: '{"ok": 1}' }, { text: '{"ok": true}' }]);
			const r = await s.roles.ask(question, CancellationToken.None);
			assert.deepStrictEqual(r, { error: 'The reply could not be used: The field "ok" must be true or false.', text: '{"ok": 1}' });
			assert.strictEqual(s.transport.requests.length, 2);
			// (the log keeps what it said: nobody has to guess it later)
			assert.deepStrictEqual(uses(s.store).map(u => [u.calls, u.error, u.said]), [[2, r.error, '{"ok": 1}']]);
		});

		test('no JSON twice is a slip of the pen: it is asked for a third time, and then it is over', async () => {
			const broken = ['{"ok": true, "why": "because', '{"ok": tru'];
			const s = setUp([...broken.map(text => ({ text })), { text: '{"ok": true}' }]);
			assert.deepStrictEqual([(await s.roles.ask(question, CancellationToken.None)).value, uses(s.store).map(u => [u.calls, u.said])], [{ ok: true }, [[3, undefined]]]);
			const never = setUp([...broken, '{"ok": t', '{"ok": true}'].map(text => ({ text })));
			assert.match((await never.roles.ask(question, CancellationToken.None)).error!, /it is not valid JSON/);
			assert.strictEqual(never.transport.requests.length, 3);
		});

		test('an answer that cannot be read: the model is told what is wrong with it', async () => {
			const cases: [string, RegExp][] = [
				['', /: it was empty\.\n/],
				['  \n ', /: it was empty\.\n/],
				['<think>only {"thoughts": 1}</think>', /: it was empty\.\n/],
				['It is fine.', /: there is no JSON object in it\.\n/],
				['["ok"]', /: there is no JSON object in it\.\n/],
				// cut off
				['{"ok": true, "why": "because', /: it is not valid JSON \(.+\)\.\n/],
				['{ok: true}', /: it is not valid JSON \(.+\)\.\n/],
			];
			for (const [text, problem] of cases) {
				const s = setUp([{ text }, { text: '{"ok": true}' }]);
				const r = await s.roles.ask(question, CancellationToken.None);
				assert.deepStrictEqual([r.value, s.transport.requests.length], [{ ok: true }, 2], text);
				assert.match(messages(s.transport, 1).at(-1)!.content, problem, text);
			}
		});

		test('a reader that breaks on damaged JSON is a refused answer, not a crash', async () => {
			const s = setUp([{ text: '{"items": null}' }, { text: '{"items": 5}' }]);
			const r = await s.roles.ask<number>({ ...question, read: json => (json.items as { n: number }[]).map(x => x.n).length }, CancellationToken.None);
			assert.match(messages(s.transport, 1).at(-1)!.content, /it does not have the fields as described \(.*null.*\)/);
			assert.match(r.error!, /^The reply could not be used: it does not have the fields as described/);
			assert.strictEqual(r.value, undefined);
		});
	});

	suite('look', () => {
		test('reads with the read tools of the host, in a conversation of its own', async () => {
			const s = setUp([read('a.ts'), { text: '{"ok": true}', usage: { input: 200, output: 5 } }]);
			const r = await s.roles.look({ ...question, role: 'verifier', task: 'T1', maxTurns: 6 }, CancellationToken.None);
			assert.deepStrictEqual(r, { value: { ok: true }, text: '{"ok": true}', seen: ['CONTENT OF a.ts'] });
			assert.deepStrictEqual(toolNames(s.transport, 0), ['read_file']);
			assert.deepStrictEqual(messages(s.transport, 1).map(m => m.role), ['system', 'user', 'assistant', 'tool']);
			assert.strictEqual(messages(s.transport, 1)[3].content, 'CONTENT OF a.ts');
			assert.deepStrictEqual(uses(s.store).map(u => [u.role, u.calls, u.input, u.output]), [['verifier', 2, 300, 15]]);
			assert.strictEqual(s.budget.stepLimitFor('T1'), Infinity);
		});

		test('call ids are unique in the job, also when the provider repeats its own; the events carry the same ids', async () => {
			const s = setUp([read('a.ts', 'call_0'), read('b.ts', 'call_0'), { text: '{"ok": true}' }, read('c.ts', 'call_0'), { text: '{"ok": true}' }, read('d.ts', 'call_0'), { text: '{"ok": true}' }]);
			const ask = { ...question, role: 'verifier' as const, maxTurns: 6 };
			await s.roles.look({ ...ask, task: 'T1' }, CancellationToken.None);
			await s.roles.look({ ...ask, task: 'T1' }, CancellationToken.None);
			await s.roles.look(ask, CancellationToken.None);
			assert.deepStrictEqual(s.reads.map(c => c.id), ['T1-check/call_0', 'T1-check/call_0#2', 'T1-check/call_0#3', 'job-check/call_0']);
			const shown = (kind: 'tool_call' | 'tool_result') => s.workers.flatMap(w => w.events).flatMap(x => x.event.kind === kind ? [x.event.call.id] : []);
			assert.deepStrictEqual(shown('tool_call'), s.reads.map(c => c.id));
			assert.deepStrictEqual(shown('tool_result'), s.reads.map(c => c.id));
			// the model itself sees the ids it gave
			assert.strictEqual(messages(s.transport, 1)[3].tool_call_id, 'call_0');
		});

		test('two at the same time never share an id', async () => {
			const s = setUp(new FakeLlmTransport(req => (req.body.messages as IMessage[]).length < 4 ? { ...read('a.ts', 'call_0'), delayMs: 2 } : { text: '{"ok": true}' }));
			await Promise.all([1, 2, 3].map(() => s.roles.look({ ...question, role: 'verifier', task: 'T1', maxTurns: 4 }, CancellationToken.None)));
			assert.strictEqual(new Set(s.reads.map(c => c.id)).size, 3);
		});

		test('a tool that is not one of them is not run, and the model is told', async () => {
			const s = setUp([{ tools: [{ name: 'edit_file', args: { path: 'a.ts' } }] }, { text: '{"ok": false}' }]);
			const r = await s.roles.look({ ...question, role: 'verifier', maxTurns: 6 }, CancellationToken.None);
			assert.deepStrictEqual([r.value, s.reads.length], [{ ok: false }, 0]);
			assert.strictEqual(messages(s.transport, 1)[3].content, 'Not run: only the read tools can be used here.');
			const result = s.workers[0].events.find(x => x.event.kind === 'tool_result')!.event;
			assert.ok(result.kind === 'tool_result' && result.outcome.blocked);
		});

		test('a read that fails or throws is a result for the model', async () => {
			const s = setUp([read('a.ts'), read('b.ts'), { text: '{"ok": false}' }], { read: async call => { if (call.args.path === 'a.ts') { return { text: 'File not found: a.ts', isError: true }; } throw new Error('disk gone'); } });
			const r = await s.roles.look({ ...question, role: 'verifier', maxTurns: 6 }, CancellationToken.None);
			assert.deepStrictEqual([r.value, r.seen], [{ ok: false }, ['File not found: a.ts', 'Tool execution error: disk gone']]);
		});

		test('what it saw is what the model saw: a long result is cut there too', async () => {
			const s = setUp([read('a.ts'), { text: '{"ok": true}' }], { loop: { systemPrompt: '', tools: [], effort: 'default', toolResultLimit: 50 }, read: async () => ({ text: `${'x'.repeat(50)}THE END` }) });
			const r = await s.roles.look({ ...question, role: 'verifier', maxTurns: 6 }, CancellationToken.None);
			assert.deepStrictEqual(r.seen, [messages(s.transport, 1)[3].content]);
			assert.ok(!r.seen![0].includes('THE END'));
		});

		test('the last turn is without tools, and every message of the loop asks for the JSON', async () => {
			const s = setUp([read('a.ts'), read('b.ts'), { text: '{"ok": true}' }]);
			const r = await s.roles.look({ ...question, role: 'verifier', maxTurns: 3 }, CancellationToken.None);
			assert.deepStrictEqual(r.value, { ok: true });
			assert.deepStrictEqual([toolNames(s.transport, 1), toolNames(s.transport, 2)], [['read_file'], []]);
			const said = messages(s.transport, 2).slice(2).filter(m => m.role === 'user').map(m => m.content);
			assert.ok(said.some(t => t.startsWith(TOOLS_OFF_MESSAGE)), said.join('\n'));
			assert.ok(said.every(t => t.endsWith('Reply with the JSON only, as described at the start.')), said.join('\n'));
		});

		test('no answer within its turns: an error, and no more requests; words beside a tool call are no answer', async () => {
			const s = setUp([read('a.ts'), { ...read('b.ts'), text: 'I look on.' }, read('c.ts'), { text: '{"ok": true}' }]);
			const r = await s.roles.look({ ...question, role: 'verifier', maxTurns: 3 }, CancellationToken.None);
			assert.deepStrictEqual([r.value, r.error, r.text, s.transport.requests.length], [undefined, 'No reply after 3 turns.', '', 3]);
		});

		test('an answer that cannot be used in the last turn still gets its second try', async () => {
			const s = setUp([read('a.ts'), read('b.ts'), { text: 'It is fine.' }, { text: '{"ok": true}' }, { text: 'never asked' }]);
			const r = await s.roles.look({ ...question, role: 'verifier', maxTurns: 3 }, CancellationToken.None);
			assert.deepStrictEqual([r.value, s.transport.requests.length], [{ ok: true }, 4]);
		});

		test('an empty answer after reading gets exactly one more try, not another one by the loop itself', async () => {
			const s = setUp([read('a.ts'), { text: '' }, { text: '' }, { text: '{"ok": true}' }]);
			const r = await s.roles.look({ ...question, role: 'verifier', maxTurns: 9 }, CancellationToken.None);
			assert.deepStrictEqual([r.value, r.error, r.text, s.transport.requests.length], [undefined, 'The reply could not be used: it was empty.', '', 3]);
		});

		test('what was read is shortened when it does not fit the model, as in the work', async () => {
			const replies = (): ScriptedReply[] => [read('a.ts'), read('b.ts'), read('c.ts'), { text: '{"ok": true}' }];
			const sent = async (over: Partial<IJobHost['loop']>) => {
				const s = setUp(replies(), { loop: { systemPrompt: '', tools: [], effort: 'default', ...over }, read: async () => ({ text: 'x'.repeat(4000) }) });
				await s.roles.look({ ...question, role: 'verifier', maxTurns: 9 }, CancellationToken.None);
				return messages(s.transport, 3).filter(m => m.role === 'tool').reduce((n, m) => n + m.content.length, 0);
			};
			assert.strictEqual(await sent({}), 12000);
			assert.ok(await sent({ maxInputChars: 8000 }) < 8000);
			// the real size of a model on the user's own server
			assert.strictEqual(await sent({ maxInputChars: 8000, longRun: { contextTokens: 100000 } }), 12000);
		});

		test('after a refused answer it may read again, but not without end', async () => {
			const s = setUp([{ text: '{"ok": 1}' }, read('a.ts'), read('b.ts'), read('c.ts'), read('d.ts')]);
			const r = await s.roles.look({ ...question, role: 'verifier', maxTurns: 2 }, CancellationToken.None);
			assert.deepStrictEqual([s.transport.requests.length, r.error], [3, 'The reply could not be used: The field "ok" must be true or false.']);
		});
	});

	suite('the host sees it', () => {
		test('every event, with its place; the object of the conversation is given back', async () => {
			const s = setUp([read('a.ts'), { text: '{"ok": true}', thinking: 'hm' }]);
			for (const ev of [
				{ e: 'task', id: 'T1', title: 'A', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' },
				{ e: 'plan', task: 'T1', v: 1, by: 'program' },
				{ e: 'step', id: 'T1/S1', title: 'S', expected: ['x'] },
				{ e: 'attempt', on: 'T1/S1', n: 1, start: 'first' },
				{ e: 'attempt', on: 'T1/S1', n: 2, start: 'retry' }
			] satisfies Parameters<JobStore['add']>[0][]) {
				s.store.add(ev);
			}
			await s.roles.look({ ...question, role: 'verifier', task: 'T1', on: 'T1/S1/C2', maxTurns: 6 }, CancellationToken.None);
			assert.deepStrictEqual(s.workers.map(w => [w.name, w.role, w.disposed]), [['T1-check', 'verifier', 1]]);
			assert.deepStrictEqual([...new Set(s.workers[0].events.map(x => x.event.kind))], ['step_start', 'usage', 'tool_call', 'tool_result', 'thinking', 'text_delta']);
			for (const x of s.workers[0].events) {
				assert.deepStrictEqual(x.place, { role: 'verifier', task: 'T1', step: 'T1/S1', attempt: 2 });
			}
			assert.strictEqual(uses(s.store)[0].on, 'T1/S1/C2');
			assert.strictEqual(s.store.job.tasks[0].use.calls, 2, 'the task has them too');
		});

		test('a call that belongs to no step, or to one the job does not have', async () => {
			const s = setUp(new FakeLlmTransport(() => ({ text: '{"ok": true}' })));
			await s.roles.ask({ ...question, role: 'planner' }, CancellationToken.None);
			await s.roles.ask({ ...question, task: 'T9', on: 'T9/S4' }, CancellationToken.None);
			await s.roles.ask({ ...question, task: 'T9', on: '' }, CancellationToken.None);
			assert.deepStrictEqual(s.workers.map(w => w.name), ['job-planner', 'T9-judge', 'T9-judge']);
			assert.deepStrictEqual(s.workers.map(w => w.events[0].place), [
				{ role: 'planner', task: undefined, step: undefined, attempt: undefined },
				{ role: 'judge', task: 'T9', step: undefined, attempt: undefined },
				{ role: 'judge', task: 'T9', step: undefined, attempt: undefined }
			]);
		});

		test('a screen that throws does not hurt the call', async () => {
			const s = setUp([{ text: '{"ok": true}', usage: { input: 500, output: 0 } }], {}, { maxSteps: 5, maxTotalTokens: 1000 });
			const worker = s.host.worker;
			(s.host as { worker: IJobHost['worker'] }).worker = (name, role) => ({ ...worker(name, role), onEvent: () => { throw new Error('no screen'); } });
			assert.deepStrictEqual((await s.roles.ask(question, CancellationToken.None)).value, { ok: true });
			assert.strictEqual(s.budget.tokenLimitFor('T1'), 500);
		});

		test('it never throws: what fails in the host is the error', async () => {
			const s = setUp([{ text: '{"ok": true}' }], { worker: () => { throw new Error('no worker here'); } });
			assert.deepStrictEqual(await s.roles.ask(question, CancellationToken.None), { error: 'no worker here', text: '' });
			assert.strictEqual(s.transport.requests.length, 0);
		});
	});

	suite('Stop and the limits', () => {
		test('stopped before it begins: nothing is asked', async () => {
			const s = setUp([{ text: '{"ok": true}' }]);
			assert.deepStrictEqual(await s.roles.ask(question, CancellationToken.Cancelled), { error: 'stopped', text: '' });
			assert.deepStrictEqual([s.transport.requests.length, s.workers.length, uses(s.store).length], [0, 0, 0]);
		});

		test('stopped while the model answers', async () => {
			const s = setUp([{ text: '{"ok": true}', delayMs: 5000 }]);
			const cts = new CancellationTokenSource();
			const p = s.roles.ask(question, cts.token);
			setTimeout(() => cts.cancel(), 10);
			const r = await p;
			cts.dispose();
			assert.deepStrictEqual([r.value, r.error, s.workers[0].disposed], [undefined, 'stopped', 1]);
			assert.deepStrictEqual(uses(s.store).map(u => [u.calls, u.error]), [[1, 'stopped']]);
		});

		test('stopped just when the answer was read: it does not count any more', async () => {
			const s = setUp([{ text: '{"ok": true}' }]);
			const cts = new CancellationTokenSource();
			const r = await s.roles.ask({ ...question, read: () => { cts.cancel(); return { ok: true }; } }, cts.token);
			cts.dispose();
			assert.deepStrictEqual([r.value, r.error], [undefined, 'stopped']);
		});

		test('stopped while it reads: the read tool is told, nothing more is asked', async () => {
			const cts = new CancellationTokenSource();
			let told = false;
			const s = setUp([read('a.ts'), { text: '{"ok": true}' }], { read: async (_call, token) => { cts.cancel(); told = token.isCancellationRequested; return { text: '' }; } });
			const r = await s.roles.look({ ...question, role: 'verifier', maxTurns: 5 }, cts.token);
			cts.dispose();
			assert.deepStrictEqual([r.error, told, s.transport.requests.length], ['stopped', true, 1]);
		});

		test('the token or the time limit of the job is used up: nothing is asked', async () => {
			const tokens = setUp([{ text: '{"ok": true}' }], {}, { maxSteps: Infinity, maxTotalTokens: 100 });
			tokens.budget.addTokens({ input: 100, output: 0 }, 'T1');
			assert.deepStrictEqual(await tokens.roles.ask(question, CancellationToken.None), { error: 'Token limit reached', text: '' });
			assert.deepStrictEqual([tokens.transport.requests.length, uses(tokens.store).length], [0, 0]);

			const time = setUp([{ text: '{"ok": true}' }], {}, { maxSteps: Infinity, timeLimitMs: 5 });
			await new Promise(resolve => setTimeout(resolve, 10));
			assert.deepStrictEqual(await time.roles.ask(question, CancellationToken.None), { error: 'Time limit reached', text: '' });
			assert.strictEqual(time.transport.requests.length, 0);
		});

		test('the step limit is for the work: what was done in its last turn can still be checked', async () => {
			const s = setUp([{ text: '{"ok": true}' }], {}, { maxSteps: 1 });
			s.budget.addTurn('T1');
			assert.strictEqual(s.budget.reached(), 'max_steps');
			assert.deepStrictEqual((await s.roles.ask(question, CancellationToken.None)).value, { ok: true });
		});

		test('the time limit comes while the model answers', async () => {
			const s = setUp([{ text: '{"ok": true}', delayMs: 5000 }], {}, { maxSteps: Infinity, timeLimitMs: 30 });
			const r = await s.roles.ask(question, CancellationToken.None);
			assert.deepStrictEqual([r.value, r.error], [undefined, 'Time limit reached']);
		});

		test('another loop uses up the tokens while it reads: it ends', async () => {
			const s = setUp([read('a.ts'), { text: '{"ok": true}' }], {}, { maxSteps: Infinity, maxTotalTokens: 5000 });
			const reading = s.host.read;
			(s.host as { read: IJobHost['read'] }).read = (call, token) => { s.budget.addTokens({ input: 6000, output: 0 }, 'T2'); return reading(call, token); };
			const r = await s.roles.look({ ...question, role: 'verifier', maxTurns: 5 }, CancellationToken.None);
			assert.deepStrictEqual([r.value, r.error, s.transport.requests.length], [undefined, 'Token limit reached', 1]);
		});

		test('no second try when the tokens are used up', async () => {
			const s = setUp([{ text: 'It is fine.', usage: { input: 900, output: 200 } }, { text: '{"ok": true}' }], {}, { maxSteps: Infinity, maxTotalTokens: 1000 });
			const r = await s.roles.ask(question, CancellationToken.None);
			assert.deepStrictEqual([r.error, s.transport.requests.length], ['The reply could not be used: there is no JSON object in it.', 1]);
		});

		test('a second look of the same task does not end early for the tokens of the first', async () => {
			const s = setUp(new FakeLlmTransport(req => (req.body.messages as IMessage[]).length < 6 ? { ...read('a.ts'), usage: { input: 1000, output: 0 } } : { text: '{"ok": true}', usage: { input: 1000, output: 0 } }), {}, { maxSteps: Infinity, maxTotalTokens: 7000 });
			const ask = { ...question, role: 'verifier' as const, task: 'T1', maxTurns: 9 };
			// 3000 tokens each
			assert.deepStrictEqual((await s.roles.look(ask, CancellationToken.None)).value, { ok: true });
			assert.deepStrictEqual((await s.roles.look(ask, CancellationToken.None)).value, { ok: true });
			assert.strictEqual((await s.roles.look(ask, CancellationToken.None)).error, 'Token limit reached');
			assert.strictEqual(s.transport.requests.length, 7);
		});

		test('close to the token limit of the job it is told to finish, also in a second look of the same task', async () => {
			const s = setUp(new FakeLlmTransport(req => (req.body.messages as IMessage[]).length < 8 ? { ...read('a.ts'), usage: { input: 1000, output: 0 } } : { text: '{"ok": true}', usage: { input: 1000, output: 0 } }), {}, { maxSteps: Infinity, maxTotalTokens: 7000 });
			const ask = { ...question, role: 'verifier' as const, task: 'T1', maxTurns: 50 };
			const told = () => s.transport.requests.map(r => JSON.stringify(r.body).includes('You are close to your token limit'));
			await s.roles.look(ask, CancellationToken.None);
			assert.deepStrictEqual(told(), [false, false, false, false]);
			await s.roles.look(ask, CancellationToken.None);
			// 3000 are left for it: after the second turn one more fits
			assert.deepStrictEqual(told().slice(4), [false, false, true]);
		});
	});

	suite('the model', () => {
		/** Refuses the connection as long as `down` says so, then answers. */
		const flaky = (down: () => boolean, model: ILlmTransport): ILlmTransport => ({ request: async (o, token) => { if (down()) { throw new Error('net::ERR_CONNECTION_REFUSED'); } return model.request(o, token); } });

		test('cannot be reached at first: tried again as the host says, and the host sees it', async () => {
			let tries = 0;
			const model = new FakeLlmTransport([{ text: '{"ok": true}' }]);
			const s = setUp(model, { transport: flaky(() => ++tries < 3, model), loop: { systemPrompt: '', tools: [], effort: 'default', reach: { waitsMs: [1, 1, 1], maxMs: 1000 } } });
			const r = await s.roles.ask(question, CancellationToken.None);
			assert.deepStrictEqual([r.value, tries], [{ ok: true }, 3]);
			assert.deepStrictEqual(s.workers[0].events.flatMap(x => x.event.kind === 'reach' ? [x.event.reach.state] : []), ['waiting', 'trying', 'waiting', 'trying', 'reached']);
		});

		test('cannot be reached at all: the error with the original one, and the flag', async () => {
			const s = setUp([], { transport: flaky(() => true, new FakeLlmTransport([])), loop: { systemPrompt: '', tools: [], effort: 'default', reach: { waitsMs: [1], maxMs: 1000 } } });
			const r = await s.roles.ask(question, CancellationToken.None);
			assert.strictEqual(r.unreachable, true);
			assert.match(r.error!, /^Could not reach the model "gpt-5\.5" \(http:\/\/127\.0\.0\.1:1\/v1\).*\n\nOriginal error: net::ERR_CONNECTION_REFUSED$/s);
			assert.strictEqual(uses(s.store)[0].error, r.error);
		});

		test('an error of the provider comes back as it is, without the key, and is no refused answer', async () => {
			const s = setUp([{ status: 401, error: `invalid key ${KEY}` }, { text: '{"ok": true}' }]);
			const r = await s.roles.ask(question, CancellationToken.None);
			assert.match(r.error!, /HTTP 401/);
			assert.ok(!r.error!.includes(KEY));
			assert.deepStrictEqual([r.unreachable, s.transport.requests.length], [undefined, 1]);

			const later = setUp([{ text: 'no JSON' }, { status: 500, error: 'overloaded' }]);
			assert.match((await later.roles.ask(question, CancellationToken.None)).error!, /HTTP 500.*overloaded/);
		});

		test('gets the images of the request; one that refuses them is not sent them again', async () => {
			const loop: IJobHost['loop'] = { systemPrompt: '', tools: [], effort: 'default', userImages: [{ name: 'a.png', mimeType: 'image/png', base64: 'AAAA' }] };
			const withImage = (t: FakeLlmTransport) => t.requests.map(r => JSON.stringify(r.body).includes('data:image/png;base64,AAAA'));
			const sees = setUp(new FakeLlmTransport(() => ({ text: '{"ok": true}' })), { loop });
			await sees.roles.ask(question, CancellationToken.None);
			await sees.roles.ask(question, CancellationToken.None);
			assert.deepStrictEqual(withImage(sees.transport), [true, true]);

			const blind = setUp(new FakeLlmTransport(req => JSON.stringify(req.body).includes('data:image/png') ? { status: 400, error: 'image_url is not supported' } : { text: '{"ok": true}' }), { loop });
			assert.deepStrictEqual((await blind.roles.ask(question, CancellationToken.None)).value, { ok: true });
			assert.deepStrictEqual((await blind.roles.ask(question, CancellationToken.None)).value, { ok: true });
			assert.deepStrictEqual(withImage(blind.transport), [true, false, false]);
			assert.deepStrictEqual(blind.workers.map(w => w.events.filter(x => x.event.kind === 'notice' && x.event.text === IMAGES_NOT_SUPPORTED_NOTICE).length), [1, 0]);
		});

		test('gets nothing of the work: no system prompt, tools, history or strength of the worker', async () => {
			const s = setUp([{ text: '{"ok": true}' }], { loop: { systemPrompt: 'THE WORKER', tools: [tool('edit_file')], effort: 'high', history: [{ role: 'user', text: 'EARLIER' }], languageRule: 'Answer in Chinese.' } });
			await s.roles.ask(question, CancellationToken.None);
			const body = JSON.stringify(s.transport.requests[0].body);
			assert.ok(!/THE WORKER|edit_file|EARLIER|Answer in Chinese|reasoning_effort/.test(body), body);
		});
	});

	test('with the loop of a worker: one slot, one budget. The worker never waits for a role that waits for its slot', async () => {
		const model = new FakeLlmTransport(req => JSON.stringify(req.body).includes('YOU DECIDE') ? { text: '{"ok": true}', usage: { input: 500, output: 0 }, delayMs: 1 }
			: (req.body.messages as IMessage[]).length < 9 ? { ...read('a.ts'), delayMs: 1 } : { text: 'The report.', usage: { input: 100, output: 10 } });
		const s = setUp(model, { transport: new SlottedTransport(model, 1) }, { maxSteps: 10, maxTotalTokens: 100000 });
		const work = (worker: string) => runAgentLoop(s.host.transport, { provider, systemPrompt: 'THE WORKER', userMessage: worker, tools: s.host.readTools, effort: 'default', maxSteps: Infinity }, {
			stepLimit: () => s.budget.stepLimitFor(worker), tokenLimit: () => s.budget.tokenLimitFor(worker),
			invokeTool: async () => ({ text: 'RESULT' }),
			onEvent: e => {
				if (e.kind === 'step_start') {
					s.budget.addTurn(worker);
				} else if (e.kind === 'usage') {
					s.budget.addTokens(e.usage, worker);
				}
			},
			onTurnEnd: async (_turn, token) => ({ say: `Decision: ${JSON.stringify((await s.roles.ask({ ...question, task: worker }, token)).value)}` })
		}, CancellationToken.None);
		const done = await Promise.all([work('T1'), work('T2')]);
		// 3 turns with a tool call and a decision each, then the report
		assert.deepStrictEqual(done.map(r => [r.stopReason, r.finalText, r.steps]), [['done', 'The report.', 4], ['done', 'The report.', 4]]);
		assert.strictEqual(messages(model, model.requests.length - 1).at(-1)!.content, 'Decision: {"ok":true}');
		assert.deepStrictEqual(s.store.job.use.judge, { calls: 6, input: 3000, output: 0, ms: s.store.job.use.judge.ms });
		// 8 turns of the work (110 tokens each), 6 decisions (500 each) which are no turns
		assert.deepStrictEqual([s.budget.stepLimitFor('T3'), s.budget.tokenLimitFor('T3')], [2, 100000 - 8 * 110 - 6 * 500]);
	});
});
