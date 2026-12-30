/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentLoopProvider, IAgentLoopRequest } from '../../common/agentLoop.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

/*
 * AI-105: in a tool loop the model gets back what it thought before its earlier calls. (Seen in a real run: seven replies
 * in a row planned the same change anew, 570 s, because each began without the thoughts of the one before.)
 */
suite('AI-105 the thoughts of the earlier steps go back to the model', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	interface ISent { readonly role: string; readonly content: string; readonly tool_calls?: object[]; readonly reasoning_content?: string; readonly reasoning?: string }
	const OWN: IAgentLoopProvider = { providerId: 'custom-openai', model: 'gpu-llm', apiKey: 'k-123456', baseUrl: 'http://127.0.0.1:9/v1' };
	const look = (n: number, more: Partial<Exclude<ScriptedReply, { status: number }>> = {}): ScriptedReply => ({ thinking: `thought ${n}`, tools: [{ name: 'look', args: { n } }], ...more });
	async function run(replies: ScriptedReply[], more: Partial<IAgentLoopRequest> = {}, result = 'x') {
		const transport = new FakeLlmTransport(replies);
		const r = await runAgentLoop(transport, {
			provider: OWN, systemPrompt: 'SYS', userMessage: 'Do it.', tools: [{ name: 'look', description: 'Looks.', inputSchema: { type: 'object', properties: {} } }],
			effort: 'default', maxSteps: 20, keepsThoughts: true, ...more
		}, { invokeTool: async () => ({ text: result }) }, CancellationToken.None);
		const sent = transport.requests.map(q => (q.body.messages as ISent[]).filter(m => m.role === 'assistant').map(m => m.reasoning_content ?? m.reasoning ?? '-'));
		return { r, transport, sent };
	}

	test('each request has the thoughts of all replies before it, under the name the server uses', async () => {
		const { r, transport, sent } = await run([look(1), look(2, { thinkingAs: ['reasoning'] }), { text: 'Done.' }]);
		assert.deepStrictEqual([r.finalText, sent], ['Done.', [[], ['thought 1'], ['thought 1', 'thought 2']]]);
		const [first, second] = (transport.requests[2].body.messages as ISent[]).filter(m => m.role === 'assistant');
		assert.deepStrictEqual([first.reasoning_content, first.reasoning, second.reasoning_content, second.reasoning, first.content, first.tool_calls?.length], ['thought 1', undefined, undefined, 'thought 2', '', 1]);
	});

	test('only where it is asked for; a reply without thoughts has none', async () => {
		assert.deepStrictEqual((await run([look(1), { text: 'Done.' }], { keepsThoughts: undefined })).sent, [[], ['-']]);
		assert.deepStrictEqual((await run([look(1, { thinking: undefined }), look(2), { text: 'Done.' }])).sent, [[], ['-'], ['-', 'thought 2']]);
	});

	test('a server that does not take them back gets the same request without them, and is not asked again', async () => {
		for (const [status, error] of [[400, 'messages.2.reasoning_content: Extra inputs are not permitted'], [422, 'Unknown field in messages']] as const) {
			const { r, transport, sent } = await run([look(1), { status, error }, look(2), { text: 'Done.' }]);
			assert.deepStrictEqual([r.finalText, r.stopReason, sent], ['Done.', 'done', [[], ['thought 1'], ['-'], ['-', '-']]]);
			// (the words of the error are about the thoughts, not about how much the model shall think)
			assert.strictEqual(transport.requests[2].body.reasoning_effort, transport.requests[0].body.reasoning_effort);
		}
	});

	test('an error after they were taken is no reason to take them out', async () => {
		const { r, sent } = await run([look(1), look(2), { status: 400, error: 'Something else is wrong.' }]);
		assert.deepStrictEqual([r.stopReason, sent], ['error', [[], ['thought 1'], ['thought 1', 'thought 2']]]);
	});

	test('when the conversation is too long for the model, the older thoughts go first, half of them at once, and what was seen stays', async () => {
		const long = (n: number) => look(n, { thinking: `${n}${'t'.repeat(3000)}` });
		const { transport, sent } = await run([1, 2, 3, 4, 5].map(long).concat({ text: 'Done.' }), { maxInputChars: 14_000 }, `seen ${'s'.repeat(300)}`);
		assert.deepStrictEqual(sent.map(all => all.map(t => t[0]).join('')), ['', '1', '12', '123', '--34', '--345']);
		assert.ok(transport.requests.every(q => JSON.stringify(q.body).length <= 14_000));
		assert.ok((transport.requests[5].body.messages as ISent[]).filter(m => m.role === 'tool').every(m => m.content.startsWith('seen s')));
	});

	test('before the steps are folded into notes the older thoughts go, when that is enough', async () => {
		const long = (n: number) => look(n, { thinking: `${n}${'t'.repeat(3000)}` });
		const fold = { foldAtChars: 14_000, notes: { system: 'WRITE NOTES', prompt: 'WRITE NOTES' } } as unknown as IAgentLoopRequest['longRun'];
		const { transport, sent } = await run([1, 2, 3, 4, 5].map(long).concat({ text: 'Done.' }), { longRun: fold });
		assert.deepStrictEqual([transport.requests.length, sent.map(all => all.map(t => t[0]).join(''))], [6, ['', '1', '12', '123', '1234', '---45']]);
	});
});
