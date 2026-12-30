/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise } from '../../../../../base/common/async.js';
import { ICheckCommandResult, ISilentCheck, WhenSilent } from './jobHost.js';

/*
 * AI-107: a command the look tries can hang: it prints nothing new for minutes and its programs use almost no CPU. Nobody
 * but the look can tell whether that is normal. So the look is told while the command still runs, and says whether it
 * waits on or the command is stopped. Nothing is ever stopped by itself.
 * (Seen in a real run: three times a script waited for something that never came, 33 minutes in all, and the look learned
 * of it only at the time limit it had given.)
 */

/** `isOld`: it runs on the files from before the work. */
export type ISilentRun = ISilentCheck & { readonly isOld: boolean };
export type SilentOr<T> = { readonly result: T; readonly silent?: undefined } | { readonly silent: ISilentRun; readonly result?: undefined };

/** One try at a time: all the runs of its command (before the work, on the finished work, once more), as long as the look waits for them. */
export class SilentTry<T> {
	private work: Promise<T> | undefined;
	private told = new DeferredPromise<ISilentRun>();
	private answer: DeferredPromise<boolean> | undefined;
	private isStopped = false;
	/** So long an earlier run of this try took. The same command may be silent as long again. */
	private took = 0;
	/** How often the look was told: each time it needs one more turn to answer. */
	asked = 0;

	get isRunning(): boolean {
		return !!this.work;
	}

	/** The result, or the first time it is silent. `work` runs its commands through `run`. */
	begin(work: () => Promise<T>): Promise<SilentOr<T>> {
		this.isStopped = false;
		this.took = 0;
		this.told = new DeferredPromise();
		this.work = work();
		return this.next();
	}

	/** The look said whether it goes on. Then the result, or the next time it is silent. */
	goOn(goesOn: boolean): Promise<SilentOr<T>> {
		this.isStopped ||= !goesOn;
		this.told = new DeferredPromise();
		const { answer } = this;
		this.answer = undefined;
		void answer?.complete(goesOn);
		return this.next();
	}

	/** Nobody waits for it any more. */
	async end(): Promise<void> {
		while (this.work) {
			await this.goOn(false).catch(() => undefined);
		}
	}

	async run(start: (whenSilent: WhenSilent) => Promise<ICheckCommandResult>, isOld: boolean): Promise<ICheckCommandResult> {
		const r = await start(so => this.whenSilent({ ...so, isOld }));
		this.took = Math.max(this.took, r.ms);
		return r;
	}

	private async whenSilent(so: ISilentRun): Promise<boolean> {
		if (this.isStopped || so.ms < this.took) {
			return !this.isStopped;
		}
		this.asked++;
		const answer = this.answer = new DeferredPromise<boolean>();
		void this.told.complete(so);
		return answer.p;
	}

	private async next(): Promise<SilentOr<T>> {
		const work = this.work;
		if (!work) {
			throw new Error('Nothing runs.');
		}
		try {
			const r = await Promise.race([work.then(result => ({ result })), this.told.p.then(silent => ({ silent }))]);
			if (!(r as SilentOr<T>).silent) {
				this.work = undefined;
			}
			return r;
		} catch (err) {
			this.work = undefined;
			throw err;
		}
	}
}
