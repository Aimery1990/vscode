/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentLoopEvent, IAgentLoopRequest } from '../../common/agentLoop.js';
import { contextSizeOf } from '../../common/contextLimits.js';
import { leftOutOfLook } from '../../common/orchestration/evidence.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { FakeLlmTransport, IRecordedRequest, ScriptedReply } from './fakeLlmTransport.js';

/*
 * AI-109: the check of a finished work makes no notes. It stays within the context size of the card all the same: what it
 * thought long ago and its oldest outputs go, its list and the newest output never.
 */
suite('AI-109 a conversation without notes stays within the context size', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	interface IMessage { readonly role: string; readonly content: unknown; readonly reasoning_content?: string }
	const provider = { providerId: 'custom-openai', model: 'big', apiKey: 'k', baseUrl: 'https://llm.example.com/v1' };
	const LIST = 'Your list:\n1. It plays (request)\n   1.1 The player plays by itself';
	const messages = (r: IRecordedRequest) => r.body.messages as readonly IMessage[];
	const tokens = (r: IRecordedRequest) => Math.ceil(JSON.stringify(r.body).length / 3.5);
	const results = (r: IRecordedRequest) => messages(r).filter(m => m.role === 'tool').map(m => String(m.content));
	/** So many characters (about 6,000 tokens) for every call. */
	const output = (n: number) => `call ${n}:\nexit_code: 0\ncase 1.1: plays ${n}\n${String(n % 10).repeat(21_000)}`;

	async function run(calls: number, thinks = 0, more: Partial<IAgentLoopRequest> = {}) {
		const transport = new FakeLlmTransport((r, n): ScriptedReply => ({
			...(n < calls ? { tools: [{ name: n ? 'try_command' : 'list_points', args: { n } }] } : { text: 'END' }),
			...(thinks ? { thinking: 't'.repeat(thinks) } : {}), usage: { input: tokens(r), output: 5 }
		}));
		const notices: string[] = [];
		const { finalText } = await runAgentLoop(transport, {
			provider, systemPrompt: 'S', userMessage: 'THE REQUEST', effort: 'default', maxSteps: 200, keepsThoughts: true,
			tools: ['list_points', 'try_command'].map(name => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })),
			compactOlderToolResults: { keepRecent: Infinity, maxChars: Infinity, leftOut: leftOutOfLook }, longRun: { contextTokens: contextSizeOf(provider, undefined).tokens }, ...more
		}, {
			invokeTool: async c => ({ text: c.name === 'list_points' ? LIST : output(Number(c.args.n)) }),
			onEvent: (ev: AgentLoopEvent) => { if (ev.kind === 'notice') { notices.push(ev.text); } }
		}, CancellationToken.None);
		const { requests } = transport;
		/** How often something that was sent before was another text the next time: then the provider reads all after it anew. */
		const changed = requests.slice(1).filter((r, i) => !JSON.stringify(messages(r)).startsWith(JSON.stringify(messages(requests[i])).slice(0, -1))).length;
		return { finalText, requests, notices, changed, last: results(requests.at(-1)!) };
	}

	test('the oldest outputs go with room for some steps; the list, the lines of the cases and the newest output stay', async () => {
		const { finalText, requests, notices, changed, last } = await run(60);
		assert.strictEqual(finalText, 'END');
		const most = Math.max(...requests.map(tokens));
		assert.ok(most > 190_000 && most <= 200_000, `${most}`);
		assert.ok(changed >= 2 && changed <= 5, `${changed}`);
		assert.deepStrictEqual(notices, ['The conversation reached its context size: its oldest tool results were shortened.']);
		assert.strictEqual(last[0], LIST);
		assert.match(last[1], /^call 1:\n\[This was left out here [^\n]*\]\ncase 1\.1: plays 1$/);
		assert.deepStrictEqual(requests.map((r, i) => i > 1 && results(r).at(-1) !== output(i - 1)).filter(Boolean), []);
		assert.ok(requests.every(r => messages(r).some(m => m.content === 'THE REQUEST')));
	});

	test('what it thought long ago goes first: then every output stays', async () => {
		const { requests, notices, last } = await run(28, 20_000);
		assert.ok(Math.max(...requests.map(tokens)) <= 200_000);
		assert.deepStrictEqual([notices, last.slice(1)], [[], Array.from({ length: 27 }, (_, i) => output(i + 1))]);
		const thoughts = messages(requests.at(-1)!).filter(m => m.role === 'assistant').map(m => !!m.reasoning_content);
		assert.deepStrictEqual([thoughts[0], thoughts.at(-1)], [false, true]);
	});

	test('a newest output that is too long for it is not cut as long as the model can read it, and a short conversation stays as it is', async () => {
		const long = `call 1:\n${'z'.repeat(700_000)}`;
		const transport = new FakeLlmTransport((r, n): ScriptedReply => ({ ...(n < 1 ? { tools: [{ name: 'try_command', args: {} }] } : { text: 'END' }), usage: { input: tokens(r), output: 5 } }));
		await runAgentLoop(transport, {
			provider, systemPrompt: 'S', userMessage: `THE REQUEST ${'q'.repeat(100_000)}`, effort: 'default', maxSteps: 9, toolResultLimit: 800_000,
			tools: [{ name: 'try_command', description: 't', inputSchema: { type: 'object', properties: {} } }], longRun: { contextTokens: contextSizeOf(provider, undefined).tokens }
		}, { invokeTool: async () => ({ text: long }) }, CancellationToken.None);
		assert.strictEqual(results(transport.requests.at(-1)!)[0], long);
		const { changed, notices } = await run(20);
		assert.deepStrictEqual([changed, notices], [0, []]);
	});
});
