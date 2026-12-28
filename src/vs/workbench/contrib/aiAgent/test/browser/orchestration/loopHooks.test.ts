/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AgentLoopEvent, IAgentLoopCallbacks, IAgentLoopProvider, IAgentLoopRequest, IAgentToolBudget, IAgentToolOutcome } from '../../../common/agentLoop.js';
import { runAgentLoop } from '../../../browser/agentLoopEngine.js';
import { FakeLlmTransport, ScriptedReply } from '../fakeLlmTransport.js';

/*
 * AI-07: the two hooks of the agent loop for the agent engine (onTurnEnd, tokenLimit). That nothing changes without them
 * is what all the other tests of the loop show.
 */
suite('AI-07 hooks of the agent loop', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const KEY = 'sk-test-secret-key-1234567890';
	const provider: IAgentLoopProvider = { providerId: 'custom-openai', model: 'gpt-5.5', apiKey: KEY, baseUrl: 'http://127.0.0.1:1/v1' };
	const tools = [{ name: 'look', description: 'read', inputSchema: { type: 'object', properties: {} } }];
	const call = (over: Partial<Exclude<ScriptedReply, { status: number }>> = {}): ScriptedReply => ({ tools: [{ name: 'look', args: {} }], usage: { input: 900, output: 100 }, ...over });

	interface IMessage { readonly role: string; readonly content: string }
	const messages = (t: FakeLlmTransport, n: number) => t.requests[n].body.messages as IMessage[];

	const run = async (replies: ScriptedReply[], callbacks: Partial<IAgentLoopCallbacks>, over: Partial<IAgentLoopRequest> = {}, token: CancellationToken = CancellationToken.None) => {
		const transport = new FakeLlmTransport(replies);
		const events: AgentLoopEvent[] = [];
		const result = await runAgentLoop(transport, { provider, systemPrompt: 'SYS', userMessage: 'GOAL', tools, effort: 'default', maxSteps: 10, ...over }, {
			invokeTool: async (): Promise<IAgentToolOutcome> => ({ text: 'RESULT' }),
			onEvent: e => events.push(e),
			...callbacks
		}, token);
		return { result, transport, events };
	};

	suite('onTurnEnd', () => {
		test('comes after every turn with tool calls, with its number, before onStepDone; not after the answer', async () => {
			const order: string[] = [];
			const { result, transport } = await run([call(), call(), { text: 'The answer.' }], {
				invokeTool: async () => { order.push('tool'); return { text: 'RESULT' }; },
				onTurnEnd: async turn => { order.push(`end ${turn}`); return undefined; },
				onStepDone: () => order.push('done')
			});
			assert.deepStrictEqual(order, ['tool', 'end 1', 'done', 'tool', 'end 2', 'done']);
			assert.deepStrictEqual([result.stopReason, result.finalText, result.steps], ['done', 'The answer.', 3]);
			// it said nothing, so nothing was added
			assert.deepStrictEqual(messages(transport, 2).map(m => m.role), ['system', 'user', 'assistant', 'tool', 'assistant', 'tool']);
		});

		test('comes when all calls of the turn have ended', async () => {
			const seen: string[] = [];
			await run([{ tools: [{ name: 'look', args: { n: 1 } }, { name: 'look', args: { n: 2 } }] }, { text: 'ok' }], {
				invokeTool: async c => { await timeout(5); seen.push(`tool ${c.args.n}`); return { text: 'RESULT' }; },
				onTurnEnd: async () => { seen.push('end'); return undefined; }
			});
			assert.deepStrictEqual(seen, ['tool 1', 'tool 2', 'end']);
		});

		test('what it says is read with the next turn, after the results', async () => {
			const { transport } = await run([call(), { text: 'ok' }], { onTurnEnd: async () => ({ say: 'Now finish the step.' }) });
			assert.deepStrictEqual(messages(transport, 1).slice(2).map(m => [m.role, m.role === 'assistant' ? '' : m.content]), [['assistant', ''], ['tool', 'RESULT'], ['user', 'Now finish the step.']]);
		});

		test('stop ends the loop with done: no other model call, what it says is not used, the last text stays', async () => {
			let done = 0;
			const { result, transport } = await run([call({ text: 'I look first.' }), { text: 'never asked' }], { onTurnEnd: async () => ({ stop: true, say: 'nobody reads this' }), onStepDone: () => done++ });
			assert.deepStrictEqual([result.stopReason, result.steps, result.toolCalls, result.finalText, transport.requests.length, done], ['done', 1, 1, 'I look first.', 1, 0]);
		});

		test('comes also when every call of the turn was refused', async () => {
			const refused: [string, ScriptedReply, () => Promise<IAgentToolOutcome>][] = [
				['not allowed', call(), async () => ({ text: 'Not run: not allowed', blocked: 'not allowed', isError: true })],
				['the tool throws', call(), async () => { throw new Error('disk full'); }],
				['arguments that cannot be read', { tools: [{ name: 'look', args: {}, rawArgs: '{"path": ' }] }, async () => { throw new Error('must not run'); }]
			];
			for (const [name, reply, invokeTool] of refused) {
				const turns: number[] = [];
				const { result } = await run([reply, { text: 'ok' }], { invokeTool, onTurnEnd: async turn => { turns.push(turn); return undefined; } });
				assert.deepStrictEqual([turns, result.stopReason], [[1], 'done'], name);
			}
		});

		test('does not come after the final outcome of a tool', async () => {
			let ends = 0;
			const { result } = await run([call()], { invokeTool: async () => ({ text: 'taken', final: true }), onTurnEnd: async () => { ends++; return undefined; } });
			assert.deepStrictEqual([result.stopReason, ends], ['done', 0]);
		});

		test('does not come after Stop', async () => {
			const cts = new CancellationTokenSource();
			let ends = 0;
			const { result, transport } = await run([call()], { invokeTool: async () => { cts.cancel(); return { text: 'RESULT' }; }, onTurnEnd: async () => { ends++; return undefined; } }, {}, cts.token);
			cts.dispose();
			assert.deepStrictEqual([result.stopReason, ends, transport.requests.length], ['cancelled', 0, 1]);
		});

		test('does not come when the token limit is used up', async () => {
			let ends = 0;
			const { result } = await run([call(), call()], { onTurnEnd: async () => { ends++; return undefined; } }, { maxTotalTokens: 2000 });
			assert.deepStrictEqual([result.stopReason, result.steps, ends], ['token_budget', 2, 1]);
		});

		test('Stop while it works: the loop ends as stopped, whatever it answers', async () => {
			for (const answer of [undefined, { stop: true }, { say: 'go on' }]) {
				const cts = new CancellationTokenSource();
				let told = false;
				const { result, transport, events } = await run([call(), { text: 'never asked' }], {
					onTurnEnd: async (_turn, token) => {
						cts.cancel();
						told = token.isCancellationRequested;
						return answer;
					}
				}, {}, cts.token);
				cts.dispose();
				assert.deepStrictEqual([result.stopReason, transport.requests.length, told], ['cancelled', 1, true], JSON.stringify(answer));
				assert.ok(!events.some(e => e.kind === 'notice'));
			}
		});

		test('Stop makes it fail: that is no failure of the check', async () => {
			const cts = new CancellationTokenSource();
			const { result } = await run([call(), { text: 'never asked' }], { onTurnEnd: async () => { cts.cancel(); throw new Error('Canceled'); } }, {}, cts.token);
			cts.dispose();
			assert.deepStrictEqual([result.stopReason, result.notices], ['cancelled', []]);
		});

		test('the time limit ends it too', async () => {
			const { result, transport } = await run([call(), { text: 'never asked' }], { onTurnEnd: (_turn, token) => new Promise(resolve => { const sub = token.onCancellationRequested(() => { sub.dispose(); resolve({ say: 'late' }); }); }) }, { timeLimitMs: 40 });
			assert.deepStrictEqual([result.stopReason, transport.requests.length], ['timeout', 1]);
		});

		test('when it fails the loop goes on, and says so without the key', async () => {
			const fails: NonNullable<IAgentLoopCallbacks['onTurnEnd']>[] = [
				async () => { throw new Error(`no answer for ${KEY}`); },
				() => { throw new Error(`no answer for ${KEY}`); }
			];
			for (const onTurnEnd of fails) {
				const { result } = await run([call(), { text: 'The answer.' }], { onTurnEnd });
				assert.deepStrictEqual([result.stopReason, result.finalText, result.notices.length], ['done', 'The answer.', 1]);
				assert.match(result.notices[0], /^The check after a step failed, so the work goes on without it\.\n\nOriginal error: no answer for /);
				assert.ok(!result.notices[0].includes(KEY));
			}
		});

		test('its own model calls count: in the totals, per model, and toward the token limit', async () => {
			const { result, events } = await run([call(), { text: 'ok', usage: { input: 10, output: 1 } }], { onTurnEnd: async () => ({ subUsage: { judge: { input: 300, output: 30, cached: 200 } } }) });
			assert.deepStrictEqual(result.usage, { input: 1210, output: 131, cached: 200 });
			assert.deepStrictEqual(result.usageByModel, { 'gpt-5.5': { input: 910, output: 101 }, judge: { input: 300, output: 30, cached: 200 } });
			assert.deepStrictEqual(events.filter(e => e.kind === 'usage').map(e => e.kind === 'usage' && [e.step, e.model, e.total.input]), [[1, 'gpt-5.5', 900], [1, 'judge', 1200], [2, 'gpt-5.5', 1210]]);

			const used = await run([call(), { text: 'never asked' }], { onTurnEnd: async () => ({ say: 'go on', subUsage: { judge: { input: 4000, output: 0 } } }) }, { maxTotalTokens: 5000 });
			assert.deepStrictEqual([used.result.stopReason, used.transport.requests.length], ['token_budget', 1]);
		});

		test('it may give the work more turns: the step limit is asked after it', async () => {
			let limit = 1;
			const { result } = await run([call(), { text: 'ok' }], { stepLimit: () => limit, onTurnEnd: async () => { limit = 2; return undefined; } });
			assert.deepStrictEqual([result.stopReason, result.steps], ['done', 2]);
		});
	});

	suite('tokenLimit', () => {
		// a turn of call() counts 1000 tokens
		test('takes the place of maxTotalTokens, in both directions', async () => {
			const lower = await run([call(), call(), call(), { text: 'ok' }], { tokenLimit: () => 2000 }, { maxTotalTokens: 100000 });
			assert.deepStrictEqual([lower.result.stopReason, lower.result.steps], ['token_budget', 2]);
			const higher = await run([call(), call(), call(), { text: 'ok' }], { tokenLimit: () => 100000 }, { maxTotalTokens: 2000 });
			assert.deepStrictEqual([higher.result.stopReason, higher.result.steps], ['done', 4]);
			const alone = await run([call(), call(), call(), { text: 'ok' }], { tokenLimit: () => 2000 });
			assert.deepStrictEqual([alone.result.stopReason, alone.result.steps], ['token_budget', 2]);
		});

		test('undefined: the limit of the request counts', async () => {
			const { result } = await run([call(), call(), call(), { text: 'ok' }], { tokenLimit: () => undefined }, { maxTotalTokens: 2000 });
			assert.deepStrictEqual([result.stopReason, result.steps], ['token_budget', 2]);
			const none = await run([call(), call(), call(), { text: 'ok' }], { tokenLimit: () => undefined });
			assert.deepStrictEqual([none.result.stopReason, none.result.steps], ['done', 4]);
		});

		test('is asked anew: others use it up while a tool runs, or while the turn is looked at', async () => {
			let limit = 100000;
			const inTool = await run([call(), call(), { text: 'never asked' }], { tokenLimit: () => limit, invokeTool: async () => { limit = 0; return { text: 'RESULT' }; } });
			assert.deepStrictEqual([inTool.result.stopReason, inTool.result.steps], ['token_budget', 1]);
			limit = 100000;
			const atEnd = await run([call(), call(), { text: 'never asked' }], { tokenLimit: () => limit, onTurnEnd: async () => { limit = 500; return undefined; } });
			assert.deepStrictEqual([atEnd.result.stopReason, atEnd.result.steps], ['token_budget', 1]);
		});

		test('a limit that grew lets the loop go on', async () => {
			let limit = 1500;
			const { result } = await run([call(), call(), { text: 'ok' }], { tokenLimit: () => limit, invokeTool: async () => { limit += 1000; return { text: 'RESULT' }; } });
			assert.deepStrictEqual([result.stopReason, result.steps], ['done', 3]);
		});

		test('a tool call and the check of an answer are told what is left of it', async () => {
			const left: IAgentToolBudget[] = [];
			await run([call(), { text: 'ok', usage: { input: 400, output: 100 } }], {
				tokenLimit: () => 5000,
				invokeTool: async (_call, _token, budget) => { left.push(budget!); return { text: 'RESULT' }; },
				onAnswer: (_text, budget) => { left.push(budget); return undefined; }
			}, { maxSteps: Infinity, maxTotalTokens: 77 });
			assert.deepStrictEqual(left, [{ tokensLeft: 4000 }, { tokensLeft: 3500 }]);
		});

		test('calls that run at the same time share what is left', async () => {
			const left: (number | undefined)[] = [];
			await run([{ tools: [{ name: 'look', args: { n: 1 } }, { name: 'look', args: { n: 2 } }, { name: 'look', args: { n: 3 } }], usage: { input: 900, output: 100 } }, { text: 'ok' }], {
				tokenLimit: () => 5000,
				invokeTool: async (_call, _token, budget) => { left.push(budget?.tokensLeft); return { text: 'RESULT' }; }
			}, { parallelTools: ['look'] });
			assert.deepStrictEqual(left, [1333, 1333, 1333]);
		});

		test('the model is told to finish when this limit is near, with what is left of it', async () => {
			const { result, transport } = await run([call({ usage: { input: 5000, output: 1000 } }), { text: 'ok' }], { tokenLimit: () => 10000 }, { longRun: { wrapUp: { fraction: 0.5, reserveSteps: 1 } } });
			assert.strictEqual(result.wrappedUp, 'tokens');
			assert.match(messages(transport, 1).at(-1)!.content, /^You are close to your token limit \(about 4k tokens left\)/);
			const far = await run([call(), { text: 'ok' }], { tokenLimit: () => 100000 }, { maxTotalTokens: 1500, longRun: { wrapUp: { fraction: 0.5, reserveSteps: 1 } } });
			assert.strictEqual(far.result.wrappedUp, undefined);
		});
	});
});
