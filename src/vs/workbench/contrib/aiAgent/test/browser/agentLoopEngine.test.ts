/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentEffort, AgentLoopEvent, IAgentLoopProvider, IAgentLoopRequest, IAgentToolCall, IAgentToolOutcome } from '../../common/agentLoop.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

const has = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

/*
 * CI-140: the shared agent loop (Agent Central and the AI Agent card) against a scripted model: the tool loop, the
 * stop reasons (done, step / time / token limit, cancelled, error), tool errors given back to the model, the API key
 * never in an error, and Agent Central's request shape.
 */
suite('CI-140 agent loop engine', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const KEY = 'sk-test-secret-key-1234567890';
	const openai: IAgentLoopProvider = { providerId: 'custom-openai', model: 'gpt-5.5', apiKey: KEY, baseUrl: 'http://127.0.0.1:1/v1' };
	const tools = [{ name: 'anyagent_get_ticket_data', description: 'read', inputSchema: { type: 'object', properties: {} } }, { name: 'anyagent_update_ticket', description: 'write', inputSchema: { type: 'object', properties: {} } }];
	const req = (over: Partial<IAgentLoopRequest> = {}): IAgentLoopRequest => ({ provider: openai, systemPrompt: 'SYS', userMessage: 'GOAL', tools, effort: 'default' as AgentEffort, maxSteps: 10, ...over });
	const run = async (replies: ScriptedReply[], over: Partial<IAgentLoopRequest> = {}, invoke?: (c: IAgentToolCall) => Promise<IAgentToolOutcome>, token: CancellationToken = CancellationToken.None) => {
		const transport = new FakeLlmTransport(replies);
		const events: AgentLoopEvent[] = [];
		const calls: IAgentToolCall[] = [];
		const result = await runAgentLoop(transport, req(over), {
			invokeTool: async c => { calls.push(c); return invoke ? invoke(c) : { text: JSON.stringify({ ok: true, tool: c.name }) }; },
			onEvent: e => events.push(e)
		}, token);
		return { result, transport, events, calls };
	};

	test('a tool call, then the answer: tools run, results go back, the answer ends the run', async () => {
		const { result, transport, events, calls } = await run([
			{ tools: [{ name: 'anyagent_get_ticket_data', args: { ticket_id: 'ANYAG-0001' } }], usage: { input: 100, output: 20 } },
			{ text: 'All done.', usage: { input: 150, output: 10 } }
		]);
		assert.strictEqual(result.stopReason, 'done');
		assert.strictEqual(result.finalText, 'All done.');
		assert.strictEqual(result.steps, 2);
		assert.strictEqual(result.toolCalls, 1);
		assert.deepStrictEqual(result.usage, { input: 250, output: 30 });
		assert.deepStrictEqual(calls.map(c => [c.name, c.args.ticket_id]), [['anyagent_get_ticket_data', 'ANYAG-0001']]);
		const second = transport.requests[1].body.messages as { role: string; content: string; tool_call_id?: string }[];
		assert.deepStrictEqual(second.map(m => m.role), ['system', 'user', 'assistant', 'tool']);
		assert.match(second[3].content, /"tool":"anyagent_get_ticket_data"/);
		assert.ok(events.some(e => e.kind === 'tool_result' && e.call.name === 'anyagent_get_ticket_data'));
	});

	test('several tool calls in one step all run, in order', async () => {
		const { result, calls } = await run([
			{ tools: [{ name: 'anyagent_get_ticket_data', args: { ticket_id: 'A' } }, { name: 'anyagent_get_ticket_data', args: { ticket_id: 'B' } }] },
			{ text: 'ok' }
		]);
		assert.strictEqual(result.stopReason, 'done');
		assert.deepStrictEqual(calls.map(c => c.args.ticket_id), ['A', 'B']);
	});

	test('step limit: stopReason max_steps, partial answer kept', async () => {
		const always: ScriptedReply = { text: 'still working', tools: [{ name: 'anyagent_get_ticket_data', args: {} }] };
		const { result } = await run([always, always, always, always], { maxSteps: 3 });
		assert.strictEqual(result.stopReason, 'max_steps');
		assert.strictEqual(result.steps, 3);
		assert.strictEqual(result.finalText, 'still working');
	});

	test('token limit: stopReason token_budget', async () => {
		const big: ScriptedReply = { tools: [{ name: 'anyagent_get_ticket_data', args: {} }], usage: { input: 6000, output: 1000 } };
		const { result } = await run([big, big, big], { maxTotalTokens: 10000 });
		assert.strictEqual(result.stopReason, 'token_budget');
		assert.strictEqual(result.steps, 2);
	});

	test('time limit: stopReason timeout', async () => {
		const { result } = await run([{ text: 'slow', delayMs: 2000 }], { timeLimitMs: 50 });
		assert.strictEqual(result.stopReason, 'timeout');
	});

	test('cancelled: stopReason cancelled', async () => {
		const cts = new CancellationTokenSource();
		const p = run([{ text: 'slow', delayMs: 2000 }], {}, undefined, cts.token);
		setTimeout(() => cts.cancel(), 30);
		const { result } = await p;
		cts.dispose();
		assert.strictEqual(result.stopReason, 'cancelled');
	});

	test('a tool that throws: the model gets the error as the result and goes on', async () => {
		const { result, transport } = await run([
			{ tools: [{ name: 'anyagent_update_ticket', args: {} }] },
			{ text: 'recovered' }
		], {}, async () => { throw new Error('disk full'); });
		assert.strictEqual(result.stopReason, 'done');
		const toolMsg = (transport.requests[1].body.messages as { role: string; content: string }[]).find(m => m.role === 'tool');
		assert.match(toolMsg!.content, /Tool execution error: disk full/);
	});

	test('a blocked tool result is given to the model as the result (not run by the loop)', async () => {
		const { result, transport, events } = await run([
			{ tools: [{ name: 'anyagent_update_ticket', args: {} }] },
			{ text: 'ok, I will not' }
		], {}, async () => ({ text: 'Not run: not allowed', blocked: 'Not run: not allowed', isError: true }));
		assert.strictEqual(result.stopReason, 'done');
		assert.ok(events.some(e => e.kind === 'tool_result' && !!e.outcome.blocked));
		assert.match(JSON.stringify(transport.requests[1].body), /Not run: not allowed/);
	});

	test('HTTP error: stopReason error, the message never holds the API key', async () => {
		const { result } = await run([{ status: 401, error: `invalid key ${KEY}` }]);
		assert.strictEqual(result.stopReason, 'error');
		assert.ok(result.error && !result.error.includes(KEY), result.error);
		assert.match(result.error!, /HTTP 401/);
	});

	test('tool results longer than the limit are cut before the model reads them', async () => {
		const { transport } = await run([{ tools: [{ name: 'anyagent_get_ticket_data', args: {} }] }, { text: 'ok' }], { toolResultLimit: 100 }, async () => ({ text: 'x'.repeat(5000) }));
		const toolMsg = (transport.requests[1].body.messages as { role: string; content: string }[]).find(m => m.role === 'tool')!;
		// CI-148: cut with a plain note saying how much the model did not get
		assert.ok(toolMsg.content.startsWith('x'.repeat(100)) && toolMsg.content.length < 600, String(toolMsg.content.length));
		assert.match(toolMsg.content, /\[truncated: 4900 more characters of this tool result were NOT sent to you \(you received the first 100 of 5000 characters\)/);
	});

	test('Agent Central request shape is unchanged: system + user, every tool, stream, no reasoning parameter by default', async () => {
		const { transport } = await run([{ text: 'hi' }], { maxSteps: 5 });
		const body = transport.requests[0].body;
		assert.strictEqual(transport.requests[0].url, 'http://127.0.0.1:1/v1/chat/completions');
		assert.strictEqual(transport.requests[0].headers['Authorization'], `Bearer ${KEY}`);
		assert.strictEqual(body.stream, true);
		assert.strictEqual(body.model, 'gpt-5.5');
		assert.deepStrictEqual((body.messages as { role: string }[]).map(m => m.role), ['system', 'user']);
		assert.deepStrictEqual((body.tools as { function: { name: string } }[]).map(t => t.function.name), ['anyagent_get_ticket_data', 'anyagent_update_ticket']);
		assert.ok(!has(body, 'reasoning_effort') && !has(body, 'enable_thinking'));
	});

	test('Agent Central fallbacks still work: reasoning_effort none, then no tools', async () => {
		const { result, transport } = await run([
			{ status: 400, error: 'function tools are not supported with reasoning_effort medium; use reasoning_effort none' },
			{ text: 'answer' }
		]);
		assert.strictEqual(result.stopReason, 'done');
		assert.strictEqual(transport.requests[1].body.reasoning_effort, 'none');
	});

	suite('CI-339 the user says something while the run works', () => {
		const look: ScriptedReply = { tools: [{ name: 'anyagent_get_ticket_data', args: {} }] };
		/** `saidAt`: what the user says while the reply with this number is written. */
		const talk = async (replies: ScriptedReply[], saidAt: Record<number, string>, over: Partial<IAgentLoopRequest> = {}) => {
			const waiting: string[] = [];
			const transport = new FakeLlmTransport((_r, n) => { if (saidAt[n]) { waiting.push(saidAt[n]); } return replies[n]; });
			const checked: string[] = [], answers: (string | undefined)[] = [];
			let sentBack = 0;
			let restarts = 0;
			const result = await runAgentLoop(transport, req(over), {
				invokeTool: async () => ({ text: '{"ok":true}' }),
				onAnswer: text => { checked.push(text); return undefined; },
				onAnswerSentBack: () => { sentBack++; },
				noProgress: { once: true, repeated: () => undefined, restart: () => { restarts++; } },
				takeUserMessages: answer => { const said = waiting.splice(0); if (said.length) { answers.push(answer); } return said; }
			}, CancellationToken.None);
			const users = transport.requests.map(r => (r.body.messages as { role: string; content: string }[]).filter(m => m.role === 'user').map(m => m.content));
			return { result, users, waiting, checked, answers, sentBack, restarts };
		};

		test('between two steps: the next step has it, as words of the user', async () => {
			const r = await talk([look, look, { text: 'Two mice.' }], { 0: 'Make it two' });
			assert.deepStrictEqual([r.users, r.result.finalText, r.result.stopReason, r.sentBack, r.restarts, r.answers], [[['GOAL'], ['GOAL', 'Make it two'], ['GOAL', 'Make it two']], 'Two mice.', 'done', 0, 1, [undefined]]);
		});

		test('while the answer is written: the caller gets that answer, the run goes on, and the next answer is checked', async () => {
			const r = await talk([look, { text: 'One mouse.' }, { text: 'Two mice.' }], { 1: 'Make it two' });
			assert.deepStrictEqual([r.users[2], r.checked, r.result.finalText, r.result.steps, r.sentBack, r.answers], [['GOAL', 'Make it two'], ['Two mice.'], 'Two mice.', 3, 0, ['One mouse.']]);
		});

		test('the tools go off with the next step: the words stay with the caller', async () => {
			const r = await talk([look, { text: 'One mouse.' }], { 1: 'Make it two' }, { maxSteps: 5, longRun: { wrapUp: { fraction: 1, reserveSteps: 0, toolsOffAtStepsLeft: 3 } } });
			assert.deepStrictEqual([r.waiting, r.result.finalText], [['Make it two'], 'One mouse.']);
		});

		test('no step is left: the words stay with the caller', async () => {
			const r = await talk([look, { text: 'One mouse.' }], { 1: 'Make it two' }, { maxSteps: 2 });
			assert.deepStrictEqual([r.waiting, r.result.stopReason, r.result.finalText, r.sentBack], [['Make it two'], 'done', 'One mouse.', 0]);
		});
	});
});
