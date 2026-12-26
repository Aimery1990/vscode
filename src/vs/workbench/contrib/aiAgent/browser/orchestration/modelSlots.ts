/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { newWriteableBufferStream } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { canceled } from '../../../../../base/common/errors.js';
import { listenStream } from '../../../../../base/common/stream.js';
import { IRequestContext, IRequestOptions } from '../../../../../base/parts/request/common/request.js';
import { ILlmTransport } from '../llmProviders/llmHttp.js';

/*
 * AI-07: several workers and role calls ask the same model server at the same time. This transport has at most `slots`
 * requests open at once; the others wait in the order they came.
 *
 * A request is open until the whole answer has arrived, not only its first bytes. The answer is therefore read here as
 * it comes and handed on: a caller that never reads it (it was stopped, it only wanted the status) cannot keep a slot.
 */
export class SlottedTransport implements ILlmTransport {
	private slots: number;
	private open = 0;
	/** The requests that wait, the oldest first; each is given the slot of one that is over. */
	private waiting: (() => void)[] = [];

	constructor(private readonly inner: ILlmTransport, slots: number) {
		// with less than one, every request would wait forever
		this.slots = Math.max(1, Math.floor(slots) || 1);
	}

	get live(): boolean {
		return !!this.inner.live;
	}

	/** One more, or one less, may be open at once from now on. */
	addSlots(n: 1 | -1): void {
		this.slots += n;
		if (this.open < this.slots && this.waiting.length) {
			this.open++;
			this.waiting.shift()!();
		}
	}

	async request(options: IRequestOptions, token: CancellationToken): Promise<IRequestContext> {
		await this.takeSlot(token);
		if (token.isCancellationRequested) {
			// Stop came before, or while the slot was handed over
			this.freeSlot();
			throw canceled();
		}
		return new Promise<IRequestContext>((resolve, reject) => {
			const answer = newWriteableBufferStream();
			let over = false;
			/** The request is over, in whatever way: its slot goes on, once. */
			const end = () => {
				if (!over) {
					over = true;
					onStop.dispose();
					this.freeSlot();
				}
			};
			// Stop frees the slot at once, also when the transport does not notice it
			const onStop = token.onCancellationRequested(() => {
				end();
				reject(canceled());
				answer.error(canceled());
				answer.end();
			});
			// async: a transport that throws at once is caught like one that fails later
			(async () => {
				const response = await this.inner.request(options, token);
				listenStream(response.stream, {
					onData: chunk => { answer.write(chunk); },
					onError: err => { end(); answer.error(err); },
					onEnd: () => { end(); answer.end(); }
				});
				resolve({ ...response, stream: answer });
			})().catch(err => {
				end();
				reject(err);
			});
		});
	}

	private takeSlot(token: CancellationToken): Promise<void> {
		if (this.open < this.slots) {
			this.open++;
			return Promise.resolve();
		}
		return new Promise<void>((resolve, reject) => {
			const start = () => {
				onStop.dispose();
				resolve();
			};
			const onStop = token.onCancellationRequested(() => {
				onStop.dispose();
				this.waiting = this.waiting.filter(w => w !== start);
				reject(canceled());
			});
			this.waiting.push(start);
		});
	}

	/** The slot goes straight to the one that waits longest: nobody who comes now can take it first. */
	private freeSlot(): void {
		// (not when there are fewer places than before)
		const next = this.open <= this.slots ? this.waiting.shift() : undefined;
		if (next) {
			next();
		} else {
			this.open--;
		}
	}
}
