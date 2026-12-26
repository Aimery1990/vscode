/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { bufferToStream, newWriteableBufferStream, VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IRequestContext, IRequestOptions } from '../../../../../base/parts/request/common/request.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentLoopEvent } from '../../common/agentLoop.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { ILlmTransport, readBody } from '../../browser/llmProviders/llmHttp.js';
import { hears, listAddress, PatientTransport } from '../../browser/llmProviders/modelTransport.js';

const URL = 'http://127.0.0.1:1/v1/chat/completions';
const KEY = 'sk-test-secret-key-1234567890';
const PATIENCE = { quietMs: 10, answerMs: 15, away: 3, unanswered: 5, stopped: 6 };
type Reply = ReturnType<typeof newWriteableBufferStream>;

suite('AI-37 a model that gives no sign of life', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const words = (content: string, end = false) => `data: ${JSON.stringify({ choices: [{ delta: { content }, ...(end ? { finish_reason: 'stop' } : {}) }] })}\n\n`;
	/** A server: `answer` writes the reply of a request (`n`: from 1), `there` says what comes of the question whether it is there. */
	const serverOf = (answer: (write: (text: string, end?: boolean) => void, n: number) => unknown, there: (n: number) => number | string | undefined) => {
		const seen = { asks: 0, ended: 0, requests: 0, questions: [] as IRequestOptions[] };
		const inner: ILlmTransport = {
			live: true,
			request: (o, token) => new Promise<IRequestContext>((resolve, reject) => {
				if (o.type === 'GET') {
					seen.questions.push(o);
					const says = there(++seen.asks);
					const heard = token.onCancellationRequested(() => { heard.dispose(); reject(new CancellationError()); });
					if (typeof says === 'string') {
						heard.dispose();
						reject(new Error(says));
					} else if (says !== undefined) {
						heard.dispose();
						resolve({ res: { statusCode: says, headers: {} }, stream: bufferToStream(VSBuffer.fromString('{}')) });
					}
					return;
				}
				const reply: Reply = newWriteableBufferStream();
				let over = false;
				const heard = token.onCancellationRequested(() => {
					over = true;
					heard.dispose();
					seen.ended++;
					reply.error(new CancellationError());
					reply.end();
				});
				resolve({ res: { statusCode: 200, headers: {} }, stream: reply });
				void answer((text, end) => {
					if (over) {
						return;
					}
					reply.write(VSBuffer.fromString(text));
					if (end) {
						over = true;
						heard.dispose();
						reply.end();
					}
				}, ++seen.requests);
			})
		};
		return { seen, inner, transport: new PatientTransport(inner, PATIENCE) };
	};
	const read = async (transport: ILlmTransport, token: CancellationToken = CancellationToken.None) => readBody(await transport.request({ type: 'POST', url: URL, headers: { Authorization: `Bearer ${KEY}` }, data: '{}', callSite: 'test' }, token), token);

	test('it waits its turn: as long as the server is there nothing ends the request, and the key is not sent with the question', async () => {
		const { seen, transport } = serverOf(async write => { await timeout(180); write(words('Done.', true), true); }, n => [200, 404, 401][n % 3]);
		assert.strictEqual(await read(transport), words('Done.', true));
		assert.ok(seen.asks > PATIENCE.stopped && !seen.ended, `${seen.asks} questions`);
		assert.deepStrictEqual(seen.questions[0], { type: 'GET', url: 'http://127.0.0.1:1/v1/models', callSite: 'aiAgent.isTheServerThere', ownConnection: true });
		const asks = seen.asks;
		await timeout(40);
		assert.strictEqual(seen.asks, asks);
	});

	test('a sign of life is enough, also an empty line: no question', async () => {
		const { seen, transport } = serverOf(async write => {
			for (let i = 0; i < 40; i++) {
				await timeout(3);
				write(': ping\n\n');
			}
			write(words('Done.', true), true);
		}, () => 'net::ERR_CONNECTION_REFUSED');
		assert.ok((await read(transport)).endsWith(words('Done.', true)));
		// (a busy computer may be late once or twice, never three times in a row)
		assert.strictEqual(seen.ended, 0);
	});

	test('the server is not there three times in a row: the request ends, with the reason as it came; once in between does not count', async () => {
		for (const [away, reason, times] of [['net::ERR_CONNECTION_REFUSED', 'net::ERR_CONNECTION_REFUSED', PATIENCE.away], [502, 'HTTP 502', PATIENCE.away], [undefined, 'no answer in 0.015 seconds', PATIENCE.unanswered]] as const) {
			await timeout(PATIENCE.quietMs + PATIENCE.answerMs); // (nothing of the last test counts as a sign of this server)
			const { seen, transport } = serverOf(() => { }, n => n === 3 ? 200 : away);
			await assert.rejects(read(transport), { message: `Nothing came for 1 minute, and its server does not answer: ${reason}` });
			assert.deepStrictEqual([seen.asks, seen.ended], [3 + times, 1]);
		}
	});

	test('a server that does one thing after the other: while it writes a reply it answers no question, and the requests that wait for it are not ended', async () => {
		const { seen, transport } = serverOf(async (write, n) => {
			for (let i = 0; i < 60; i++) {
				await timeout(5);
				if (n === 1) {
					write(words(`${i} `));
				}
			}
			write(words('Done.', true), true);
		}, () => undefined);
		const both = await Promise.all([read(transport), read(transport)]);
		assert.deepStrictEqual([both.every(t => t.endsWith(words('Done.', true))), seen.ended, seen.asks > PATIENCE.unanswered], [true, 0, true], `${seen.asks} questions`);
	});

	test('the windows tell each other which server writes to them, now and then: a request of another window that waits its turn there goes on', async () => {
		const told: string[] = [];
		const { inner } = serverOf(async write => {
			for (let i = 0; i < 20; i++) {
				await timeout(2);
				write(words(`${i} `));
			}
			write(words('Done.', true), true);
		}, () => undefined);
		await read(new PatientTransport(inner, PATIENCE, { onDidReceiveData: Event.None, postData: server => told.push(server) }));
		assert.deepStrictEqual(told, ['http://127.0.0.1:1/v1/models']);
		// (what the other window hears; its own requests get nothing meanwhile)
		await timeout(PATIENCE.quietMs + PATIENCE.answerMs);
		const waits = serverOf(async write => { await timeout(250); write(words('Done.', true), true); }, () => undefined);
		const others = new Emitter<string>();
		const heard = others.event(hears);
		let over = false;
		const tells = (async () => {
			for (; !over; await timeout(5)) {
				others.fire(told[0]);
			}
		})();
		assert.strictEqual(await read(waits.transport), words('Done.', true));
		over = true;
		await tells;
		heard.dispose();
		others.dispose();
		assert.ok(waits.seen.asks > PATIENCE.unanswered && !waits.seen.ended, `${waits.seen.asks} questions`);
	});

	test('a reply that had begun and does not go on, though the server is there: it ends, but only after much longer', async () => {
		const { seen, transport } = serverOf(async write => { await timeout(50); write(words('Half an ans')); }, () => 200);
		await assert.rejects(read(transport), { message: 'The reply stopped in the middle: nothing more came for 1 minute, though its server is there' });
		assert.ok(seen.asks >= PATIENCE.stopped && seen.ended === 1);
	});

	test('the run: the half reply is dropped and asked for again; when it stays silent, a plain sentence and the reason', async () => {
		const run = async (transport: ILlmTransport) => {
			const events: AgentLoopEvent[] = [];
			const result = await runAgentLoop(transport, {
				provider: { providerId: 'custom-openai', model: 'qwen-local', apiKey: KEY, baseUrl: 'http://127.0.0.1:1/v1' }, systemPrompt: 'SYS', userMessage: 'Q', effort: 'default', maxSteps: 3,
				reach: { waitsMs: [1, 1], maxMs: 10_000 }, tools: []
			}, { invokeTool: async () => ({ text: '' }), onEvent: e => { events.push(e); } }, CancellationToken.None);
			return { result, dropped: events.filter(e => e.kind === 'reply_dropped').length };
		};
		const once = serverOf((write, n) => n === 1 ? write(words('Half an ans')) : write(words('Done.', true), true), () => 200);
		const good = await run(once.transport);
		assert.deepStrictEqual([good.result.stopReason, good.result.finalText, good.dropped, once.seen.requests, once.seen.ended], ['done', 'Done.', 1, 2, 1]);
		const never = await run(serverOf(() => { }, () => 'net::ERR_CONNECTION_REFUSED').transport);
		assert.strictEqual(never.result.error, 'No answer from the model "qwen-local" (http://127.0.0.1:1/v1): its service may be off, busy or restarting.\n\nOriginal error: Nothing came for 1 minute, and its server does not answer: net::ERR_CONNECTION_REFUSED');
	});

	test('stopped by the user: the request ends at once and nobody asks any more, also during a question', async () => {
		for (const there of [() => 200, () => undefined]) {
			const { seen, transport } = serverOf(() => { }, there);
			const stop = new CancellationTokenSource();
			const reading = read(transport, stop.token);
			await timeout(16);
			stop.cancel();
			assert.strictEqual(await reading, '');
			const asks = seen.asks;
			await timeout(40);
			assert.deepStrictEqual([seen.ended, seen.asks], [1, asks]);
			stop.dispose();
		}
	});

	test('where the server is asked: next to the address of the request, without its parameters', () => {
		assert.deepStrictEqual([
			URL, 'https://api.openai.com/v1/responses', 'https://api.anthropic.com/v1/messages', `https://g.com/v1beta/models/gemini-3:streamGenerateContent?alt=sse&key=${KEY}`, 'http://box/v1/models'
		].map(listAddress), ['http://127.0.0.1:1/v1/models', 'https://api.openai.com/v1/models', 'https://api.anthropic.com/v1/models', 'https://g.com/v1beta/models', 'http://box/v1/models']);
	});
});
