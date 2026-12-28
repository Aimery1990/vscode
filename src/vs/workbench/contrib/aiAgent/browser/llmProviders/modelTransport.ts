/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { newWriteableBufferStream } from '../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { listenStream } from '../../../../../base/common/stream.js';
import { Event } from '../../../../../base/common/event.js';
import { markAsSingleton } from '../../../../../base/common/lifecycle.js';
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
 *
 * No answer to that question says less than a refused connection: a small server that does one thing after the other
 * answers when the reply is written. So it has to come more often, and it does not count while the same server writes
 * another reply. The question has a connection of its own: the six that are opened to a server may all be held by requests
 * like this one, and then it would never be asked.
 */
export interface IPatience {
	/** The server is asked when nothing came for so long, and again after each such time. */
	readonly quietMs: number;
	/** It has so long to say anything. */
	readonly answerMs: number;
	/** Not there so many times in a row (refused, or nobody behind the proxy): the request is lost. */
	readonly away: number;
	/** The same when it did not answer the last time. */
	readonly unanswered: number;
	/** It is there, but nothing more of a reply that had begun came all these times. */
	readonly stopped: number;
}

const PATIENCE: IPatience = { quietMs: 60_000, answerMs: 20_000, away: 3, unanswered: 15, stopped: 60 };

/** When something of a reply came last, for each server (also to another window of this computer). */
const heard = new Map<string, number>();
/** This server writes now, to whatever window. */
export const hears = (server: string) => {
	heard.set(server, Date.now());
};

/** AI-37: how the windows tell each other which server writes to them now (its address). */
export interface IOtherWindows {
	readonly onDidReceiveData: Event<string>;
	postData(server: string): void;
}
/** They are told at most so often. */
const TELL_MS = 5000;

/** What a proxy says when the server behind it is not there. */
const NOBODY_BEHIND: readonly (number | undefined)[] = [502, 503, 504];

/** Where the same server lists its models: asking for that costs nothing, and any answer will do. The key is not sent. */
export function listAddress(url: string): string {
	return url.replace(/[?#].*$/, '').replace(/\/(?:chat\/completions|responses|messages)$/, '/models').replace(/\/models\/[^/]*$/, '/models');
}

export class PatientTransport implements ILlmTransport {
	private told = 0;

	constructor(private readonly inner: ILlmTransport, private readonly patience: IPatience = PATIENCE, private readonly others?: IOtherWindows) { }

	get live(): boolean | undefined {
		return this.inner.live;
	}

	async request(options: IRequestOptions, token: CancellationToken): Promise<IRequestContext> {
		const stop = new CancellationTokenSource(token);
		const questions = new CancellationTokenSource(token);
		const server = listAddress(options.url ?? '');
		let signs = 0;
		let began = false;
		let lost: SilentModelError | undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let over = false;
		const end = () => {
			over = true;
			clearTimeout(timer);
			stop.dispose();
			questions.dispose(true);
		};
		const watch = (seen: number, quiet: number, away: number) => {
			timer = setTimeout(async () => {
				if (signs !== seen) {
					return watch(signs, 0, 0);
				}
				const why = await this.whyAway(options, questions.token);
				if (over || questions.token.isCancellationRequested) {
					return;
				}
				quiet++;
				const writes = Date.now() - (heard.get(server) ?? 0) < this.patience.quietMs + this.patience.answerMs;
				away = why === undefined || (why.late && writes) ? 0 : away + 1;
				const isAway = away >= (why?.late ? this.patience.unanswered : this.patience.away);
				const minutes = Math.max(1, Math.round(quiet * this.patience.quietMs / 60_000));
				const since = `for ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
				if (signs === seen && isAway) {
					lost = new SilentModelError(`Nothing came ${since}, and its server does not answer: ${why!.text}`);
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
					hears(server);
					this.tell(server);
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

	/** A request of another window that only waits its turn there knows then why it is quiet. */
	private tell(server: string): void {
		if (this.others && Date.now() - this.told >= TELL_MS) {
			this.told = Date.now();
			this.others.postData(server);
		}
	}

	/** Why the server does not count as there; undefined: it said something, whatever it is. */
	private async whyAway(of: IRequestOptions, token: CancellationToken): Promise<{ readonly text: string; readonly late?: boolean } | undefined> {
		const stop = new CancellationTokenSource(token);
		let late = false;
		const timer = setTimeout(() => {
			late = true;
			stop.cancel();
		}, this.patience.answerMs);
		try {
			const { res } = await this.inner.request({ type: 'GET', url: listAddress(of.url ?? ''), callSite: 'aiAgent.isTheServerThere', ownConnection: true }, stop.token);
			return NOBODY_BEHIND.includes(res.statusCode) ? { text: `HTTP ${res.statusCode}` } : undefined;
		} catch (err) {
			return late ? { text: `no answer in ${this.patience.answerMs / 1000} seconds`, late } : { text: err instanceof Error ? err.message : String(err) };
		} finally {
			clearTimeout(timer);
			// (what it says is not read)
			stop.dispose(true);
		}
	}
}

let listens = false;

/** The transport for requests to a model, over the request channel of the main process. */
export function modelTransport(requests: IChannel, others: IOtherWindows): ILlmTransport {
	if (!listens) {
		listens = true;
		markAsSingleton(others.onDidReceiveData(hears));
	}
	return new PatientTransport(new LiveRequestClient(requests), PATIENCE, others);
}
