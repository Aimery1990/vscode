/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { newWriteableBufferStream } from '../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { listenStream } from '../../../../../base/common/stream.js';
import { IChannel } from '../../../../../base/parts/ipc/common/ipc.js';
import { IRequestContext, IRequestOptions } from '../../../../../base/parts/request/common/request.js';
import { LiveRequestClient } from '../../../../../platform/request/common/liveRequest.js';
import { SilentModelError } from '../../common/modelReach.js';
import { ILlmTransport } from './llmHttp.js';

/*
 * AI-37: how requests go to a model: their replies come while they are written, and a request that is quiet is not waited
 * for blindly.
 *
 * How long it is quiet says little. A server with much to do lets a request wait for its turn, and many write a whole call
 * of a tool before they send any of it (measured: 99 seconds without a byte for a file of 47,000 characters). So after a
 * quiet minute the server is asked whether it is there. As long as it is, a request whose reply has not begun waits on. Two
 * things end a request, and the caller may send it again: the server is not there several times in a row, and a reply that
 * had begun does not go on for an hour. Every byte counts as a sign, also the empty lines some servers send meanwhile.
 */
export interface IPatience {
	/** The server is asked when nothing came for so long, and again after each such time. */
	readonly quietMs: number;
	/** It has so long to say anything. */
	readonly answerMs: number;
	/** Not there so many times in a row: the request is lost. */
	readonly away: number;
	/** It is there, but nothing more of a reply that had begun came all these times. */
	readonly stopped: number;
}

const PATIENCE: IPatience = { quietMs: 60_000, answerMs: 20_000, away: 3, stopped: 60 };

/** What a proxy says when the server behind it is not there. */
const NOBODY_BEHIND: readonly (number | undefined)[] = [502, 503, 504];

/** Where the same server lists its models: asking for that costs nothing, and any answer will do. The key is not sent. */
export function listAddress(url: string): string {
	return url.replace(/[?#].*$/, '').replace(/\/(?:chat\/completions|responses|messages)$/, '/models').replace(/\/models\/[^/]*$/, '/models');
}

export class PatientTransport implements ILlmTransport {
	constructor(private readonly inner: ILlmTransport, private readonly patience: IPatience = PATIENCE) { }

	get live(): boolean | undefined {
		return this.inner.live;
	}

	async request(options: IRequestOptions, token: CancellationToken): Promise<IRequestContext> {
		const stop = new CancellationTokenSource(token);
		let signs = 0;
		let began = false;
		let lost: SilentModelError | undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let over = false;
		const end = () => {
			over = true;
			clearTimeout(timer);
			stop.dispose();
		};
		const watch = (seen: number, quiet: number, away: number) => {
			timer = setTimeout(async () => {
				if (signs !== seen) {
					return watch(signs, 0, 0);
				}
				const why = await this.whyAway(options, stop.token);
				if (over || stop.token.isCancellationRequested) {
					return;
				}
				quiet++;
				away = why === undefined ? 0 : away + 1;
				const minutes = Math.max(1, Math.round(quiet * this.patience.quietMs / 60_000));
				const since = `for ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
				if (signs === seen && away >= this.patience.away) {
					lost = new SilentModelError(`Nothing came ${since}, and its server does not answer: ${why}`);
				} else if (signs === seen && began && quiet >= this.patience.stopped) {
					lost = new SilentModelError(`The reply stopped in the middle: nothing more came ${since}, though its server is there`);
				}
				if (lost) {
					stop.cancel();
				} else {
					watch(seen, quiet, away);
				}
			}, this.patience.quietMs);
		};
		watch(0, 0, 0);
		try {
			const { res, stream } = await this.inner.request(options, stop.token);
			const reply = newWriteableBufferStream();
			listenStream(stream, {
				onData: piece => {
					signs++;
					began = true;
					reply.write(piece);
				},
				onError: err => {
					end();
					reply.error(lost ?? err);
				},
				onEnd: () => {
					end();
					reply.end();
				}
			});
			return { res, stream: reply };
		} catch (err) {
			end();
			throw lost ?? err;
		}
	}

	/** Why the server does not count as there; undefined: it said something, whatever it is. */
	private async whyAway(of: IRequestOptions, token: CancellationToken): Promise<string | undefined> {
		const stop = new CancellationTokenSource(token);
		let late = false;
		const timer = setTimeout(() => {
			late = true;
			stop.cancel();
		}, this.patience.answerMs);
		try {
			const { res } = await this.inner.request({ type: 'GET', url: listAddress(of.url ?? ''), callSite: 'aiAgent.isTheServerThere' }, stop.token);
			return NOBODY_BEHIND.includes(res.statusCode) ? `HTTP ${res.statusCode}` : undefined;
		} catch (err) {
			return late ? `no answer in ${this.patience.answerMs / 1000} seconds` : err instanceof Error ? err.message : String(err);
		} finally {
			clearTimeout(timer);
			// (what it says is not read)
			stop.dispose(true);
		}
	}
}

/** The transport for requests to a model, over the request channel of the main process. */
export function modelTransport(requests: IChannel): ILlmTransport {
	return new PatientTransport(new LiveRequestClient(requests));
}
