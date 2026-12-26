/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { newWriteableBufferStream, VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { ILlmTransport, untilItGoesRound } from '../../browser/llmProviders/llmHttp.js';
import { AgentLoopEvent, endlessReplyMessage, endlessReplyNotice, IAgentLoopProvider, IAgentLoopRequest, IReplyWriting } from '../../common/agentLoop.js';
import { RunLogView } from '../../common/aiAgentRunLog.js';
import { AiAgentRunRecorder, IRunLogRaw } from '../../common/aiAgentRunRecorder.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

/** AI-37: a reply that goes round is ended, asked for once more, and then counts as one that says nothing. */
suite('AI-37 endless replies in a run', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const ROUND = 'I will check the window again. '.repeat(3000);
	const chat: IAgentLoopProvider = { providerId: 'custom-openai', model: 'gpu-llm', apiKey: 'sk-test-1234567890', baseUrl: 'http://127.0.0.1:1/v1' };
	const tools = [{ name: 'write_file', description: 'write', inputSchema: { type: 'object', properties: {} } }];
	const run = async (replies: ScriptedReply[], provider = chat, over: Partial<IAgentLoopRequest> = {}, live = true) => {
		const transport = new FakeLlmTransport(replies, { live });
		const events: AgentLoopEvent[] = [];
		const ran: string[] = [];
		const result = await runAgentLoop(transport, { provider, systemPrompt: 'SYS', userMessage: 'GOAL', tools, effort: 'default', maxSteps: 10, ...over }, {
			invokeTool: async c => { ran.push(c.name); return { text: 'ok' }; }, onEvent: e => events.push(e)
		}, CancellationToken.None);
		return { result, events, ran, sent: transport.requests.map(r => JSON.stringify(r.body)), requests: transport.requests };
	};
	const WORD = endlessReplyMessage('').slice(0, 40);

	test('text, thinking and the arguments of a call: ended and asked for once more, with a word about it; nothing of it stays in the conversation', async () => {
		const kinds: [string, ScriptedReply][] = [['text', { text: ROUND }], ['thinking', { thinking: ROUND, text: 'Done.' }], ['arguments', { tools: [{ name: 'write_file', args: {}, rawArgs: `{"path":"a.txt","content":"${ROUND}"}` }] }]];
		for (const [kind, reply] of kinds) {
			const { result, sent, ran, events } = await run([reply, { text: 'All is there.' }]);
			assert.deepStrictEqual([result.finalText, result.stopReason, result.notices, ran], ['All is there.', 'done', [endlessReplyNotice(false)], []], kind);
			assert.strictEqual(sent.length, 2, kind);
			assert.ok(sent[1].includes(WORD) && !sent[1].includes('again. I will check the window again. I will check the window again. I will check the window again. I will check the window again. I'), `${kind}: ${sent[1].slice(0, 900)}`);
			assert.deepStrictEqual(events.filter(e => e.kind === 'notice').length, 1, kind);
			assert.ok(result.usage.output > 3000, `${kind}: what it wrote counts, ${result.usage.output}`);
		}
	});

	test('over a transport that brings the reply only as a whole nothing is ended: it is written already, and what is in it is used', async () => {
		const providers: IAgentLoopProvider[] = [chat, ...(['anthropic', 'gemini'] as const).map(providerId => ({ providerId, model: providerId === 'gemini' ? 'gemini-3-pro' : 'claude-sonnet-5-6', apiKey: 'sk-test-1234567890' }))];
		for (const provider of providers) {
			const { result, sent, ran } = await run([{ tools: [{ name: 'write_file', args: { path: 'a.txt', content: ROUND } }] }, { text: ROUND }], provider, {}, false);
			assert.deepStrictEqual([result.finalText, result.stopReason, result.notices, ran, sent.length], [ROUND, 'done', [], ['write_file'], 2], provider.providerId);
		}
	});

	test('the same with the other providers', async () => {
		for (const providerId of ['anthropic', 'gemini'] as const) {
			const { result, sent } = await run([{ text: ROUND }, { text: 'All is there.' }], { providerId, model: providerId === 'gemini' ? 'gemini-3-pro' : 'claude-sonnet-5-6', apiKey: 'sk-test-1234567890' });
			assert.deepStrictEqual([result.finalText, result.notices, sent.length, sent[1].includes(WORD), sent[1].length < 5000], ['All is there.', [endlessReplyNotice(false)], 2, true, true], providerId);
		}
	});

	test('twice in a row: it counts as a reply that says nothing; one that says something in between begins the count anew', async () => {
		const twice = await run([{ tools: [{ name: 'write_file', args: { path: 'a' } }] }, { text: ROUND }, { text: ROUND }, { text: 'All is there.' }]);
		// (a run that used tools is told once that it said nothing)
		assert.deepStrictEqual([twice.result.finalText, twice.result.notices, twice.sent.length], ['All is there.', [endlessReplyNotice(false), endlessReplyNotice(true)], 4]);
		const first = await run([{ text: ROUND }, { text: ROUND }, { text: 'Nobody asks for this one.' }]);
		assert.deepStrictEqual([first.result.finalText, first.result.stopReason, first.sent.length], ['I will check the window again.', 'done', 2]);
		const apart = await run([{ text: ROUND }, { tools: [{ name: 'write_file', args: { path: 'a' } }] }, { text: ROUND }, { text: 'All is there.' }]);
		assert.deepStrictEqual([apart.result.finalText, apart.result.notices, apart.events.filter(e => e.kind === 'notice').length], ['All is there.', [endlessReplyNotice(false)], 2]);
	});

	test('a right answer that never stops: the first time it is asked for once more, the second time what it said is the answer, and the user is told', async () => {
		const ANSWER = 'All three files are there: a.txt, b.txt and c.txt.', reply = { text: `${ANSWER}${'<|im_end|>\n'.repeat(9000)}` };
		const kept = `${ANSWER}<|im_end|>`;
		const { result, events } = await run([reply, reply]);
		assert.deepStrictEqual([result.finalText, result.stopReason, result.notices], [kept, 'done', [endlessReplyNotice(false), endlessReplyNotice(true, true)]]);
		assert.deepStrictEqual(events.filter(e => e.kind === 'reply_dropped').map(e => [e.because, e.kept]), [[endlessReplyNotice(false), undefined], [endlessReplyNotice(true, true), kept]]);
		// a run that used tools is told to go on first: these words may only announce the next step
		const worked = await run([{ tools: [{ name: 'write_file', args: { path: 'a' } }] }, reply, reply, reply]);
		assert.deepStrictEqual([worked.result.finalText, worked.result.emptyAnswer, worked.sent.length], [kept, undefined, 4]);
		// (told to go on for another reason, long before: that does not count)
		const next = { text: 'Now I will write the second file. '.repeat(3000) }, call = { tools: [{ name: 'write_file', args: { path: 'a' } }] };
		const later = await run([call, { text: '' }, call, next, next, call, { text: 'Finished all.' }]);
		assert.deepStrictEqual([later.result.finalText, later.ran.length, later.sent.length], ['Finished all.', 3, 7]);
		// (without its tools it cannot go on: what it said is the answer at once)
		const last = await run([call, call, reply, reply], chat, { maxSteps: 4, longRun: { wrapUp: { fraction: 0.5, reserveSteps: 2, toolsOffAtStepsLeft: 2 } } });
		assert.deepStrictEqual([last.result.finalText, last.result.stopReason, last.sent.length], [kept, 'done', 4]);
		// what it only thought is no answer
		const thought = await run([{ thinking: ROUND }, { thinking: ROUND }]);
		assert.deepStrictEqual([thought.result.finalText, thought.result.notices.at(-1)], ['', endlessReplyNotice(true)]);
	});

	test('an answer that is checked and sent back for being empty: that is a word to go on too', async () => {
		const reply = { text: `{"ok": true}${'<|im_end|>\n'.repeat(9000)}` };
		const transport = new FakeLlmTransport([{ tools: [{ name: 'read_file', args: { path: 'a' } }] }, reply, reply, reply, { text: 'Nobody asks for this one.' }], { live: true });
		const result = await runAgentLoop(transport, { provider: chat, systemPrompt: 'SYS', userMessage: 'GOAL', tools, effort: 'default', maxSteps: 10 }, {
			invokeTool: async () => ({ text: 'ok' }), onAnswer: async text => text ? {} : { retry: 'It was empty.' }
		}, CancellationToken.None);
		assert.deepStrictEqual([result.finalText, transport.requests.length], ['{"ok": true}<|im_end|>', 4]);
	});

	/** A server that writes on and on until the request is ended. `field`: where it puts what the model thinks. */
	const endless = (delta: (n: number) => object, last: ScriptedReply, onEnd = () => { }) => {
		const seen = { ended: 0, pieces: 0 };
		const whole = new FakeLlmTransport([last]);
		const transport: ILlmTransport = {
			live: true,
			async request(options, token) {
				if (seen.ended) {
					return whole.request(options, token);
				}
				const stream = newWriteableBufferStream();
				void (async () => {
					while (!token.isCancellationRequested && seen.pieces < 100_000) {
						stream.write(VSBuffer.fromString(`data: ${JSON.stringify({ choices: [{ index: 0, delta: delta(seen.pieces++) }] })}\n\n`));
						if (seen.pieces % 200 === 0) {
							await new Promise<void>(done => setTimeout(done, 0));
						}
					}
					seen.ended++;
					onEnd();
					stream.end();
				})();
				return { res: { statusCode: 200, headers: {} }, stream };
			}
		};
		return { transport, seen };
	};

	test('the request itself is ended, long before the model has no room left; also when it goes round in what it thinks and the server calls that "reasoning"', async () => {
		for (const field of ['content', 'reasoning', 'reasoning_content']) {
			const { transport, seen } = endless(() => ({ [field]: 'I will check the window again. ' }), { text: 'All is there.' });
			const writing: IReplyWriting[] = [];
			const result = await runAgentLoop(transport, { provider: chat, systemPrompt: 'SYS', userMessage: 'GOAL', tools, effort: 'default', maxSteps: 10 }, { invokeTool: async () => ({ text: 'ok' }), onWriting: w => writing.push(w) }, CancellationToken.None);
			assert.deepStrictEqual([result.finalText, seen.ended], ['All is there.', 1], field);
			assert.ok(seen.pieces < 1500, `${field}: ended after ${seen.pieces} pieces`);
			assert.deepStrictEqual([writing[0].part, writing[0].chars > 0, writing.some(w => w.chars === 0)], [field === 'content' ? 'text' : 'thinking', true, true], field);
		}
	});

	test('the log of the run says which part went round, how long the reply was and how long it took, with a short sample', async () => {
		const raws: IRunLogRaw[] = [];
		let now = Date.UTC(2026, 11, 26, 9);
		const log = new AiAgentRunRecorder(r => raws.push(r), () => now);
		log.start({ card: 'Builder', goal: 'g', model: 'gpu-llm', provider: 'p', limits: {}, round: 1 });
		const { events } = await run([{ thinking: ROUND, text: 'Done.' }, { text: ROUND }]);
		for (const e of events) {
			log.event(e, undefined, { role: 'verifier', task: 'T1', step: 'T1/S1', attempt: 1 });
			now += e.kind === 'step_start' ? 70_000 : 0;
		}
		const lines = raws.map(r => r.line).filter(l => l.t === 'reply_ended');
		assert.deepStrictEqual(lines.map(l => [l.part, Number(l.chars) >= 16_000, l.duration_ms, l.model, l.role, l.on, String(l.repeats).length <= 160, String(l.repeats).includes('I will check the window again.')]),
			[['thinking', true, 70_000, 'gpu-llm', 'verifier', 'T1/S1', true, true], ['text', true, 70_000, 'gpu-llm', 'verifier', 'T1/S1', true, true]]);
		const view = new RunLogView();
		raws.forEach(r => view.add(r.line));
		assert.match(view.render('running', 'x.log.jsonl', now), /A reply of the AI \(verifier\) was ended after \d+ characters, for its thinking said the same again and again: .*I will check the window again\./);
	});

	test('a server that never answers and does not hear the end of its request: nothing goes on listening for the stop (else this suite fails for it)', async () => {
		const seen: CancellationToken[] = [];
		const silent = { request: (_options: unknown, token: CancellationToken) => { seen.push(token); return new Promise(() => { }); } } as unknown as ILlmTransport;
		for (const before of [false, true]) {
			const stop = new CancellationTokenSource();
			if (before) {
				stop.cancel();
			}
			void untilItGoesRound({ token: stop.token, onText: () => { }, onThinking: () => { }, onNotice: () => { } }, { live: true }, async c => { await silent.request({ callSite: 'test' }, c.token); return { text: '', toolCalls: [] }; });
			assert.strictEqual(seen.at(-1)!.isCancellationRequested, before);
			stop.cancel();
			assert.strictEqual(seen.at(-1)!.isCancellationRequested, true);
			stop.dispose();
		}
	});

	test('Stop by the user stays a stop, also while it goes round', async () => {
		const stop = new CancellationTokenSource();
		const { transport } = endless(n => { if (n === 20) { stop.cancel(); } return { content: 'I will check the window again. ' }; }, { text: 'Nobody asks for this one.' });
		const result = await runAgentLoop(transport, { provider: chat, systemPrompt: 'SYS', userMessage: 'GOAL', tools, effort: 'default', maxSteps: 10 }, { invokeTool: async () => ({ text: 'ok' }) }, stop.token);
		assert.deepStrictEqual([result.stopReason, result.notices], ['cancelled', []]);
		stop.dispose();
		// (at the very moment it is ended for going round: those words are not the answer)
		const late = new CancellationTokenSource();
		const both = endless(() => ({ content: 'I will check the window again. ' }), { text: 'Nobody asks for this one.' }, () => late.cancel());
		const last = await runAgentLoop(both.transport, { provider: chat, systemPrompt: 'SYS', userMessage: 'GOAL', tools, effort: 'default', maxSteps: 10 }, { invokeTool: async () => ({ text: 'ok' }) }, late.token);
		assert.deepStrictEqual([last.stopReason, last.finalText, both.seen.ended], ['cancelled', '', 1]);
		late.dispose();
	});
});
