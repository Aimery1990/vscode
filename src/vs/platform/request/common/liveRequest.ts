/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { newWriteableBufferStream, VSBuffer } from '../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { CancellationError } from '../../../base/common/errors.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { listenStream } from '../../../base/common/stream.js';
import { IChannel } from '../../../base/parts/ipc/common/ipc.js';
import { IRequestContext, IRequestOptions } from '../../../base/parts/request/common/request.js';

/*
 * AI-37: a request whose reply is handed on while it comes, and that really ends when nobody wants it any more. The call
 * 'request' of the request channel gathers the whole reply first, and once its headers are there a cancel does not reach the
 * server: a model goes on writing for nobody. This stands beside it, for requests to a model; every other one stays as it was.
 */

/** The event of the request channel, with the options of the request. */
export const LIVE_REQUEST = 'liveRequest';

/** What comes of a request, in this order: `head` once, `data` any number of times, and `end` or `error` once. */
export type LivePart = readonly ['head', IRequestContext['res']] | readonly ['data', VSBuffer] | readonly ['end'] | readonly ['error', string, string];

/** Pieces that come this close to each other are sent together: a model writes some hundred a second. */
export const GATHERED_MS = 50;

/**
 * The side that asks the server. The request begins with the first listener and is ended with the last one: when the reply
 * is not wanted any more, and also when the connection of the window is closed (it was closed or loaded anew). `gone`: the
 * window ended without closing it (its process crashed).
 */
export function liveRequest(ask: (token: CancellationToken) => Promise<IRequestContext>, gone: Event<unknown> = Event.None): Event<readonly LivePart[]> {
	let stop: CancellationTokenSource | undefined;
	const emitter: Emitter<readonly LivePart[]> = new Emitter<readonly LivePart[]>({
		onDidAddFirstListener: () => {
			stop = new CancellationTokenSource();
			void run(stop.token);
		},
		onDidRemoveLastListener: () => {
			stop?.dispose(true);
			stop = undefined;
		}
	});

	async function run(token: CancellationToken): Promise<void> {
		const store = new DisposableStore();
		let first = true;
		let pieces: VSBuffer[] = [];
		let timer: ReturnType<typeof setTimeout> | undefined;
		const send = (...parts: LivePart[]) => {
			clearTimeout(timer);
			timer = undefined;
			const all: LivePart[] = pieces.length ? [['data', pieces.length > 1 ? VSBuffer.concat(pieces) : pieces[0]], ...parts] : parts;
			pieces = [];
			if (all.length && !token.isCancellationRequested) {
				emitter.fire(all);
			}
		};
		const failed = (err: unknown) => {
			store.dispose();
			const { message, name, code } = err instanceof Error ? err as Error & { readonly code?: unknown } : { message: String(err), name: 'Error', code: undefined };
			// (of a connection that broke, only the code says what it was: "aborted")
			send(['error', typeof code === 'string' && !message.includes(code) ? `${message} (${code})` : message, name]);
		};
		store.add(token.onCancellationRequested(() => {
			store.dispose();
			clearTimeout(timer);
		}));
		store.add(gone(() => emitter.dispose()));
		try {
			const { res, stream } = await ask(token);
			send(['head', { statusCode: res.statusCode, headers: res.headers }]);
			listenStream(stream, {
				onData: piece => {
					// (the first one at once: that the model has begun is worth knowing)
					pieces.push(piece);
					if (first) {
						first = false;
						send();
					} else {
						timer ??= setTimeout(() => send(), GATHERED_MS);
					}
				},
				onError: failed,
				onEnd: () => {
					store.dispose();
					send(['end']);
				}
			}, token);
		} catch (err) {
			failed(err);
		}
	}
	return emitter.event;
}

/** The side of the window: asks for a request over the request channel and gives its reply as it comes. */
export class LiveRequestClient {
	/** The pieces of a reply come while it is written, and the end of a request reaches the server. */
	readonly live = true;

	constructor(private readonly channel: IChannel) { }

	request(options: IRequestOptions, token: CancellationToken): Promise<IRequestContext> {
		return new Promise<IRequestContext>((resolve, reject) => {
			if (token.isCancellationRequested) {
				return reject(new CancellationError());
			}
			const store = new DisposableStore();
			const stream = newWriteableBufferStream();
			let began = false;
			const end = (err?: Error) => {
				store.dispose();
				if (!began) {
					// (an end without a beginning: there is no reply to give)
					return reject(err ?? new Error('The request ended without a reply'));
				}
				if (err) {
					stream.error(err);
				}
				stream.end();
			};
			store.add(token.onCancellationRequested(() => end(new CancellationError())));
			store.add(this.channel.listen<readonly LivePart[]>(LIVE_REQUEST, [options])(parts => {
				for (const part of parts) {
					switch (part[0]) {
						case 'head':
							began = true;
							resolve({ res: part[1], stream });
							break;
						case 'data': stream.write(part[1]); break;
						case 'end': return end();
						case 'error': {
							const err = new Error(part[1]);
							err.name = part[2];
							return end(err);
						}
					}
				}
			}));
		});
	}
}
