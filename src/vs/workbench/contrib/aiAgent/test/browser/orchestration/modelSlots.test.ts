/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { newWriteableBufferStream, VSBuffer, VSBufferWriteableStream } from '../../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../../base/common/errors.js';
import { setTimeout0 } from '../../../../../../base/common/platform.js';
import { IRequestContext, IRequestOptions } from '../../../../../../base/parts/request/common/request.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { runAgentLoop } from '../../../browser/agentLoopEngine.js';
import { ILlmTransport, readBody } from '../../../browser/llmProviders/llmHttp.js';
import { SlottedTransport } from '../../../browser/orchestration/modelSlots.js';
import { FakeLlmTransport } from '../fakeLlmTransport.js';

/** A request the model server has: the test says when it answers, what it writes and how it ends. */
interface IOpenRequest {
	readonly name: string;
	readonly stream: VSBufferWriteableStream;
	/** The first bytes: `request()` resolves. */
	answer(): void;
	write(text: string): void;
	end(): void;
	fail(error: Error): void;
	/** The request itself fails (no answer). */
	reject(error: Error): void;
}

/** A model server that never looks at the token: what the slots do on Stop is their own doing. */
class ModelServer implements ILlmTransport {
	readonly got: IOpenRequest[] = [];
	throwAtOnce: Error | undefined;

	request(options: IRequestOptions, _token: CancellationToken): Promise<IRequestContext> {
		if (this.throwAtOnce) {
			throw this.throwAtOnce;
		}
		const response = new DeferredPromise<IRequestContext>();
		const stream = newWriteableBufferStream();
		this.got.push({
			name: options.url!, stream,
			answer: () => { response.complete({ res: { statusCode: 200, headers: { 'x-name': options.url } }, stream }); },
			write: text => { stream.write(VSBuffer.fromString(text)); },
			end: () => stream.end(),
			fail: error => stream.error(error),
			reject: error => { response.error(error); }
		});
		return response.p;
	}

	get names(): string {
		return this.got.map(r => r.name).join(' ');
	}

	of(name: string): IOpenRequest {
		return this.got.find(r => r.name === name)!;
	}
}

suite('AI-07 SlottedTransport', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	/** Everything that can go on without the server has gone on. */
	const settled = () => new Promise<void>(resolve => setTimeout0(resolve));

	/** Sends a request; keeps how it went without throwing. */
	const ask = (t: ILlmTransport, name: string, token: CancellationToken = CancellationToken.None) => {
		const r: { response?: IRequestContext; error?: Error } = {};
		const p = t.request({ type: 'POST', url: name, callSite: 'test' }, token).then(x => { r.response = x; }, e => { r.error = e; });
		return { r, p };
	};

	/** Exactly `n` slots are free now: `n` new requests go out, one more waits. */
	const assertFree = async (t: SlottedTransport, server: ModelServer, n: number) => {
		const before = server.got.length;
		const cts = new CancellationTokenSource();
		const probes = Array.from({ length: n + 1 }, (_, i) => ask(t, `probe${i}`, cts.token));
		await settled();
		assert.strictEqual(server.got.length - before, n, 'free slots');
		cts.cancel();
		cts.dispose();
		await Promise.all(probes.map(p => p.p));
	};

	test('AI-25: one more at once, and one less again: nobody is lost, nobody is cut off', async () => {
		const server = new ModelServer();
		const t = new SlottedTransport(server, 1);
		const all = ['a', 'b', 'c', 'd'].map(n => ask(t, n));
		await settled();
		const seen = [server.names];
		const over = async (name: string) => {
			server.of(name).answer();
			server.of(name).end();
			await settled();
			seen.push(server.names);
		};
		t.addSlots(1);
		await settled();
		seen.push(server.names);
		t.addSlots(-1);
		await over('a');
		await over('b');
		await over('c');
		await over('d');
		await Promise.all(all.map(x => x.p));
		assert.deepStrictEqual(seen, ['a', 'a b', 'a b', 'a b c', 'a b c d', 'a b c d']);
		await assertFree(t, server, 1);
	});

	test('at most so many at once; the others follow in the order they came', async () => {
		const server = new ModelServer();
		const t = new SlottedTransport(server, 2);
		const all = ['a', 'b', 'c', 'd', 'e'].map(n => ask(t, n));
		await settled();
		assert.strictEqual(server.names, 'a b');
		server.of('b').answer();
		server.of('b').end();
		await settled();
		assert.strictEqual(server.names, 'a b c');
		// somebody who comes now does not overtake the ones that wait
		const late = ask(t, 'late');
		server.of('a').answer();
		server.of('a').end();
		server.of('c').answer();
		server.of('c').end();
		await settled();
		assert.strictEqual(server.names, 'a b c d e');
		for (const n of ['d', 'e']) {
			server.of(n).answer();
			server.of(n).end();
		}
		await settled();
		server.of('late').answer();
		server.of('late').end();
		await Promise.all([...all, late].map(x => x.p));
		await assertFree(t, server, 2);
	});

	test('a request is open until its whole answer is there, not until it begins', async () => {
		const server = new ModelServer();
		const t = new SlottedTransport(server, 1);
		const a = ask(t, 'a');
		ask(t, 'b');
		await settled();
		server.of('a').answer();
		server.of('a').write('part');
		await settled();
		assert.ok(a.r.response, 'the answer began');
		assert.strictEqual(server.names, 'a');
		server.of('a').end();
		await settled();
		assert.strictEqual(server.names, 'a b');
	});

	test('the answer passes as it comes: status, headers, every piece before the end', async () => {
		const server = new ModelServer();
		const t = new SlottedTransport(server, 1);
		const a = ask(t, 'a');
		await settled();
		server.of('a').answer();
		server.of('a').write('one ');
		await a.p;
		assert.deepStrictEqual(a.r.response!.res, { statusCode: 200, headers: { 'x-name': 'a' } });
		const pieces: string[] = [];
		const body = readBody(a.r.response!, CancellationToken.None, piece => pieces.push(piece));
		assert.deepStrictEqual(pieces, ['one ']);
		server.of('a').write('two ');
		assert.deepStrictEqual(pieces, ['one ', 'two ']);
		server.of('a').write('three');
		server.of('a').end();
		assert.strictEqual(await body, 'one two three');
	});

	test('nobody reads the answer: the slot is free when the server is done', async () => {
		const server = new ModelServer();
		const t = new SlottedTransport(server, 1);
		const a = ask(t, 'a');
		await settled();
		server.of('a').answer();
		await a.p;
		server.of('a').write('nobody reads this');
		await assertFree(t, server, 0);
		server.of('a').end();
		await assertFree(t, server, 1);
		// it is still there for a caller that reads late
		assert.strictEqual(await readBody(a.r.response!, CancellationToken.None), 'nobody reads this');
	});

	test('the answer breaks off: the caller gets the error, the slot is free, once', async () => {
		const server = new ModelServer();
		const t = new SlottedTransport(server, 1);
		for (const endsAfterwards of [false, true]) {
			const name = `a${endsAfterwards}`;
			const a = ask(t, name);
			await settled();
			server.of(name).answer();
			server.of(name).write('part');
			await a.p;
			const body = readBody(a.r.response!, CancellationToken.None);
			server.of(name).fail(new Error('ECONNRESET'));
			if (endsAfterwards) {
				server.of(name).end();
			}
			await assert.rejects(body, /ECONNRESET/);
			await assertFree(t, server, 1);
		}
	});

	test('the answer breaks off and nobody reads it: the slot is free', async () => {
		const server = new ModelServer();
		const t = new SlottedTransport(server, 1);
		const a = ask(t, 'a');
		await settled();
		server.of('a').answer();
		await a.p;
		server.of('a').fail(new Error('ECONNRESET'));
		await assertFree(t, server, 1);
	});

	test('the request fails, later or at once: the caller gets that error, the slot is free', async () => {
		const server = new ModelServer();
		const t = new SlottedTransport(server, 1);
		const a = ask(t, 'a');
		await settled();
		server.of('a').reject(new Error('net::ERR_CONNECTION_REFUSED'));
		await a.p;
		assert.strictEqual(a.r.error?.message, 'net::ERR_CONNECTION_REFUSED');
		await assertFree(t, server, 1);

		server.throwAtOnce = new Error('no such host');
		const b = ask(t, 'b');
		const c = ask(t, 'c');
		await Promise.all([b.p, c.p]);
		assert.deepStrictEqual([b.r.error?.message, c.r.error?.message], ['no such host', 'no such host']);
		server.throwAtOnce = undefined;
		await assertFree(t, server, 1);
	});

	test('an answer without a readable stream does not keep the slot', async () => {
		const server = new ModelServer();
		let broken = true;
		const t = new SlottedTransport({ request: async (o, token) => broken ? { res: { headers: {} } } as unknown as IRequestContext : server.request(o, token) }, 1);
		const a = ask(t, 'a');
		await a.p;
		assert.ok(a.r.error);
		broken = false;
		await assertFree(t, server, 1);
	});

	test('Stop while it waits: it is never sent and gives up its place; the others keep theirs', async () => {
		const server = new ModelServer();
		const t = new SlottedTransport(server, 1);
		const cts = new CancellationTokenSource();
		ask(t, 'a');
		ask(t, 'b');
		const stopped = ask(t, 'stopped', cts.token);
		ask(t, 'c');
		await settled();
		cts.cancel();
		cts.dispose();
		await stopped.p;
		assert.ok(isCancellationError(stopped.r.error));
		for (const n of ['a', 'b']) {
			server.of(n).answer();
			server.of(n).end();
			await settled();
		}
		assert.strictEqual(server.names, 'a b c');
	});

	test('Stop before it begins: nothing is sent, also when a slot is free', async () => {
		const server = new ModelServer();
		const t = new SlottedTransport(server, 1);
		const free = ask(t, 'free', CancellationToken.Cancelled);
		await free.p;
		assert.ok(isCancellationError(free.r.error));
		ask(t, 'a');
		const full = ask(t, 'full', CancellationToken.Cancelled);
		await full.p;
		assert.ok(isCancellationError(full.r.error));
		assert.strictEqual(server.names, 'a');
		server.of('a').answer();
		server.of('a').end();
		await assertFree(t, server, 1);
	});

	test('Stop before the answer begins: the caller hears it at once, a late answer frees nothing twice', async () => {
		const server = new ModelServer();
		const t = new SlottedTransport(server, 1);
		const cts = new CancellationTokenSource();
		const a = ask(t, 'a', cts.token);
		ask(t, 'b');
		await settled();
		cts.cancel();
		cts.dispose();
		await a.p;
		assert.ok(isCancellationError(a.r.error));
		assert.strictEqual(server.names, 'a b');
		// the server did not notice: its answer still comes, and ends
		server.of('a').answer();
		server.of('a').write('late');
		await settled();
		server.of('a').end();
		await settled();
		await assertFree(t, server, 0);
		server.of('b').answer();
		server.of('b').end();
		await assertFree(t, server, 1);
	});

	test('Stop, then the request fails too: one slot is free, not two', async () => {
		const server = new ModelServer();
		const t = new SlottedTransport(server, 1);
		const cts = new CancellationTokenSource();
		const a = ask(t, 'a', cts.token);
		await settled();
		cts.cancel();
		cts.dispose();
		server.of('a').reject(new Error('aborted'));
		await a.p;
		assert.ok(isCancellationError(a.r.error));
		await assertFree(t, server, 1);
	});

	test('Stop in the middle of an answer: the slot is free, the stream does not end like a whole answer', async () => {
		const server = new ModelServer();
		const t = new SlottedTransport(server, 1);
		const cts = new CancellationTokenSource();
		const a = ask(t, 'a', cts.token);
		await settled();
		server.of('a').answer();
		server.of('a').write('part');
		await a.p;
		// a reader that does not know the token
		const body = readBody(a.r.response!, CancellationToken.None);
		cts.cancel();
		cts.dispose();
		await assert.rejects(body, e => isCancellationError(e));
		server.of('a').write('more');
		server.of('a').end();
		await assertFree(t, server, 1);
	});

	test('Stop after the end changes nothing', async () => {
		const server = new ModelServer();
		const t = new SlottedTransport(server, 1);
		const cts = new CancellationTokenSource();
		const a = ask(t, 'a', cts.token);
		await settled();
		server.of('a').answer();
		server.of('a').write('whole');
		server.of('a').end();
		await a.p;
		cts.cancel();
		cts.dispose();
		assert.strictEqual(await readBody(a.r.response!, CancellationToken.None), 'whole');
		await assertFree(t, server, 1);
	});

	test('Stop for all at once: the ones that wait are not sent while the slots are given on', async () => {
		// whose listener hears Stop first decides whether a slot is still given on: both orders
		for (const together of [true, false]) {
			const server = new ModelServer();
			const t = new SlottedTransport(server, 2);
			const cts = new CancellationTokenSource();
			const all = ['a', 'b'].map(n => ask(t, n, cts.token));
			if (!together) {
				await settled();
			}
			all.push(...['c', 'd', 'e'].map(n => ask(t, n, cts.token)));
			await settled();
			cts.cancel();
			cts.dispose();
			await Promise.all(all.map(x => x.p));
			assert.ok(all.every(x => isCancellationError(x.r.error)));
			assert.strictEqual(server.names, 'a b', `together: ${together}`);
			await assertFree(t, server, 2);
		}
	});

	test('a number of slots that makes no sense still lets the work go on', async () => {
		for (const [slots, n] of [[0, 1], [-3, 1], [NaN, 1], [0.5, 1], [2.9, 2], [3, 3]]) {
			const server = new ModelServer();
			await assertFree(new SlottedTransport(server, slots), server, n);
		}
		const server = new ModelServer();
		const t = new SlottedTransport(server, Infinity);
		for (let i = 0; i < 50; i++) {
			ask(t, `r${i}`);
		}
		await settled();
		assert.strictEqual(server.got.length, 50);
	});

	test('whatever happens in whatever order: never too many open, nobody waits beside a free slot, no slot is lost', async () => {
		// a fixed sequence of "random" numbers, so a failure can be repeated
		let seed = 7;
		const random = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
		const SLOTS = 3;
		const server = new ModelServer();
		const t = new SlottedTransport(server, SLOTS);
		const open = new Map<string, 'sent' | 'answering'>();
		const waiting: string[] = [];
		const tokens = new Map<string, CancellationTokenSource>();
		const all: Promise<void>[] = [];
		let known = 0;
		const over = (name: string) => open.delete(name);
		for (let i = 0; i < 600; i++) {
			const names = [...open.keys()];
			const name = names[random(Math.max(1, names.length))];
			switch (random(7)) {
				case 0: case 1: {
					const cts = new CancellationTokenSource();
					tokens.set(`r${i}`, cts);
					waiting.push(`r${i}`);
					all.push(ask(t, `r${i}`, cts.token).p);
					break;
				}
				case 2: if (name && open.get(name) === 'sent') { server.of(name).answer(); open.set(name, 'answering'); } break;
				case 3: if (name && open.get(name) === 'answering') { server.of(name).end(); over(name); } break;
				case 4: if (name && open.get(name) === 'answering') { server.of(name).fail(new Error('broken')); over(name); } break;
				case 5: if (name && open.get(name) === 'sent') { server.of(name).reject(new Error('refused')); over(name); } break;
				case 6: {
					const stop = random(2) && waiting.length ? waiting[random(waiting.length)] : name;
					if (stop) {
						tokens.get(stop)!.cancel();
						over(stop);
						if (waiting.includes(stop)) {
							waiting.splice(waiting.indexOf(stop), 1);
						}
					}
					break;
				}
			}
			await settled();
			for (; known < server.got.length; known++) {
				// always the one that came first
				assert.strictEqual(server.got[known].name, waiting.shift(), `step ${i}`);
				open.set(server.got[known].name, 'sent');
			}
			assert.ok(open.size <= SLOTS, `step ${i}: ${open.size} open`);
			assert.ok(open.size === SLOTS || !waiting.length, `step ${i}: ${waiting.length} wait, ${open.size} open`);
		}
		assert.ok(known > 100, `${known} were sent`);
		for (const cts of tokens.values()) {
			cts.cancel();
			cts.dispose();
		}
		await Promise.all(all);
		await assertFree(t, server, SLOTS);
	});

	test('the agent loop runs through it as before, and loops at the same time share the slots', async () => {
		const provider = { providerId: 'custom-openai', model: 'gpt-5.5', apiKey: 'sk-test-1234567890', baseUrl: 'http://127.0.0.1:1/v1' };
		const model = new FakeLlmTransport((_req, _n) => ({ text: 'The answer.', usage: { input: 10, output: 1 }, delayMs: 3 }));
		let now = 0;
		let most = 0;
		const t = new SlottedTransport({
			request: async (o, token) => {
				most = Math.max(most, ++now);
				try { return await model.request(o, token); } finally { now--; }
			}
		}, 2);
		const results = await Promise.all([1, 2, 3, 4, 5].map(() => runAgentLoop(t, { provider, systemPrompt: 'SYS', userMessage: 'GOAL', tools: [], effort: 'default', maxSteps: 3 }, { invokeTool: async () => ({ text: '' }) }, CancellationToken.None)));
		assert.deepStrictEqual(results.map(r => [r.stopReason, r.finalText]), Array(5).fill(['done', 'The answer.']));
		assert.strictEqual(most, 2);
	});

	test('Stop in the middle of a streamed answer: the loop keeps the text it has, as without slots', async () => {
		const provider = { providerId: 'custom-openai', model: 'gpt-5.5', apiKey: 'sk-test-1234567890', baseUrl: 'http://127.0.0.1:1/v1' };
		for (const slots of [undefined, 1]) {
			const server = new ModelServer();
			const cts = new CancellationTokenSource();
			const p = runAgentLoop(slots ? new SlottedTransport(server, slots) : server, { provider, systemPrompt: 'SYS', userMessage: 'GOAL', tools: [], effort: 'default', maxSteps: 3 }, { invokeTool: async () => ({ text: '' }) }, cts.token);
			while (!server.got.length) {
				await settled();
			}
			server.got[0].answer();
			server.got[0].write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'Half of it' } }] })}\n\n`);
			await settled();
			cts.cancel();
			cts.dispose();
			const r = await p;
			assert.deepStrictEqual([r.stopReason, r.finalText], ['cancelled', 'Half of it'], `slots: ${slots}`);
		}
	});
});
