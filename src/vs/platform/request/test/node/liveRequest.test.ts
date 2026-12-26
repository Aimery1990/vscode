/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type * as http from 'http';
import { AddressInfo } from 'net';
import { timeout } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { listenStream } from '../../../../base/common/stream.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ChannelClient, ChannelServer, IMessagePassingProtocol } from '../../../../base/parts/ipc/common/ipc.js';
import { IRequestContext } from '../../../../base/parts/request/common/request.js';
import { LIVE_REQUEST, liveRequest, LiveRequestClient } from '../../common/liveRequest.js';
import { nodeRequest } from '../../node/requestService.js';

/** AI-37: with a real server on this computer, the real request and the real channel, as between a window and the main process. */
suite('Live request', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** Two ends of a connection; what is sent arrives a moment later. */
	function ends(): [IMessagePassingProtocol, IMessagePassingProtocol] {
		const [a, b] = [store.add(new Emitter<VSBuffer>()), store.add(new Emitter<VSBuffer>())];
		const to = (e: Emitter<VSBuffer>) => (m: VSBuffer) => { setTimeout(() => e.fire(m), 0); };
		return [{ onMessage: a.event, send: to(b) }, { onMessage: b.event, send: to(a) }];
	}

	/** What the server does with a request, and what it sees of it. */
	async function world(answer: (req: http.IncomingMessage, res: http.ServerResponse) => unknown, gone?: Event<unknown>) {
		const seen = { asked: 0, left: 0, body: '' };
		const { createServer } = await import('http');
		const server = createServer((req, res) => {
			seen.asked++;
			res.on('close', () => { seen.left += Number(!res.writableEnded); });
			req.setEncoding('utf8').on('data', t => { seen.body += t; }).on('end', () => { void answer(req, res); });
		});
		await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
		store.add({ dispose: () => { server.close(); server.closeAllConnections(); } });
		const [here, there] = ends();
		const main = store.add(new ChannelServer(there, 'window:1'));
		main.registerChannel('request', {
			call: () => { throw new Error('Nobody calls it'); },
			listen: (_ctx, event, arg) => {
				assert.strictEqual(event, LIVE_REQUEST);
				// (as in the main process: without a proxy)
				return liveRequest(token => nodeRequest({ ...(arg as [object])[0], agent: undefined, callSite: 'test', endsReply: true }, token), gone) as Event<never>;
			}
		});
		const client = new LiveRequestClient(store.add(new ChannelClient(here)).getChannel('request'));
		const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
		return { seen, main, server, ask: (token: CancellationToken = CancellationToken.None, data = '{}') => client.request({ type: 'POST', url, data, callSite: 'test' }, token) };
	}

	/** Reads a reply: its pieces with the time they came, and how it ended. */
	function read(context: IRequestContext) {
		const got = { text: '', pieces: 0, end: undefined as string | undefined };
		const over = new Promise<void>(done => listenStream(context.stream, {
			onData: piece => { got.text += piece.toString(); got.pieces++; },
			onError: err => { got.end = err.message; done(); },
			onEnd: () => { got.end ??= 'end'; done(); }
		}));
		return { got, over };
	}
	const until = async (is: () => boolean) => {
		for (let i = 0; i < 400 && !is(); i++) {
			await timeout(5);
		}
		assert.ok(is(), 'it did not come');
	};

	test('the pieces come while the server writes, in their order and whole, also many at once', async () => {
		let go = () => { };
		const w = await world(async (_req, res) => {
			res.writeHead(201, { 'content-type': 'text/event-stream', 'x-served-by': 'me' });
			res.write('one ');
			await new Promise<void>(done => { go = done; });
			for (let i = 0; i < 2000; i++) {
				res.write(`${i} `);
			}
			res.end('last');
		});
		const context = await w.ask(undefined, 'the question');
		const { got, over } = read(context);
		await until(() => got.text === 'one ');
		assert.deepStrictEqual([context.res.statusCode, context.res.headers['x-served-by'], got.end, w.seen.body], [201, 'me', undefined, 'the question']);
		go();
		await over;
		assert.deepStrictEqual([got.end, got.text === `one ${Array.from({ length: 2000 }, (_, i) => `${i} `).join('')}last`, got.pieces < 200], ['end', true, true], `${got.pieces} pieces`);
	});

	test('a cancel reaches the server: before it answers, after its headers, and in the middle of the reply', async () => {
		for (const at of ['before', 'headers', 'middle'] as const) {
			const w = await world((_req, res) => {
				if (at !== 'before') {
					res.writeHead(200);
					res.flushHeaders();
				}
				if (at === 'middle') {
					const timer = setInterval(() => res.write('again '), 5);
					res.on('close', () => clearInterval(timer));
				}
			});
			const stop = store.add(new CancellationTokenSource());
			const asked = w.ask(stop.token).then(read, (err: Error) => err);
			await until(() => w.seen.asked === 1);
			await timeout(at === 'before' ? 10 : 60);
			assert.strictEqual(w.seen.left, 0, at);
			stop.cancel();
			const r = await asked;
			if (r instanceof Error) {
				assert.deepStrictEqual([at, r instanceof CancellationError], ['before', true]);
			} else {
				await r.over;
				assert.deepStrictEqual([at !== 'before', r.got.end], [true, new CancellationError().message], at);
			}
			await until(() => w.seen.left === 1);
		}
	});

	test('the window is closed or loaded anew (its connection ends), or its process crashes: the server hears it', async () => {
		for (const how of ['connection', 'crash'] as const) {
			const gone = store.add(new Emitter<void>());
			const w = await world((_req, res) => { res.writeHead(200); res.write('one'); }, gone.event);
			const end = store.add(new CancellationTokenSource());
			const { got } = read(await w.ask(end.token));
			await until(() => got.text === 'one');
			if (how === 'crash') {
				gone.fire();
			} else {
				w.main.dispose();
			}
			await until(() => w.seen.left === 1);
			// (the window of this test is still there)
			end.cancel();
		}
	});

	test('errors: no server there; the connection breaks in the middle; an answer that says no', async () => {
		const w = await world((_req, res) => { res.writeHead(200); res.write('half a re'); setTimeout(() => res.destroy(), 20); });
		const { got, over } = read(await w.ask());
		await over;
		assert.deepStrictEqual([got.text, got.end], ['half a re', 'aborted (ECONNRESET)']);
		w.server.close();
		w.server.closeAllConnections();
		await assert.rejects(w.ask(), /ECONNREFUSED/);
		const no = await world((_req, res) => { res.writeHead(400); res.end('{"error":"no such model"}'); });
		const context = await no.ask();
		const said = read(context);
		await said.over;
		assert.deepStrictEqual([context.res.statusCode, said.got.text, said.got.end], [400, '{"error":"no such model"}', 'end']);
	});

	test('nothing goes on for a request that is over: no listener, no second one; one that is cancelled already is not sent', async () => {
		const w = await world((_req, res) => { res.end('all'); });
		const stop = store.add(new CancellationTokenSource());
		const first = read(await w.ask(stop.token));
		await first.over;
		stop.cancel();
		await timeout(20);
		assert.deepStrictEqual([w.seen, first.got.end], [{ asked: 1, left: 0, body: '{}' }, 'end']);
		await assert.rejects(w.ask(stop.token), CancellationError);
		await timeout(20);
		assert.strictEqual(w.seen.asked, 1);
	});

	test('every other request is as it was: a cancel in the middle of its reply does not end it', async () => {
		const w = await world((_req, res) => { res.writeHead(200); res.write('one '); setTimeout(() => res.end('two'), 60); });
		const stop = store.add(new CancellationTokenSource());
		const context = await nodeRequest({ type: 'POST', url: `http://127.0.0.1:${(w.server.address() as AddressInfo).port}/`, data: '{}', callSite: 'test' }, stop.token);
		const { got, over } = read(context);
		stop.cancel();
		await over;
		assert.deepStrictEqual([got.text, got.end, w.seen.left], ['one two', 'end', 0]);
	});
});
