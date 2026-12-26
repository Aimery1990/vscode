/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, disposableTimeout, raceCancellation } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';

/*
 * AI-07: several tasks change files at the same time. A test of one task that runs just then may fail because of a half
 * finished change of another one. Such a test is run once more in a quiet moment: calls of other tasks that change
 * something wait until it is over.
 *
 * The gate sees calls. It does not see that a change of several calls is only half done, nor what a command that was
 * left running in the background writes later.
 */

interface IChange {
	readonly task: string;
	readonly over: DeferredPromise<void>;
	/** A test has waited for its end in vain. */
	endless?: boolean;
}

export class WriteGate {
	/** The calls that change something now. */
	private readonly changes = new Set<IChange>();
	/** When the last change of each task ended. */
	private readonly ended = new Map<string, number>();
	/** A test is alone, or waits for the changes that still run: no other task begins a change or such a test. */
	private shut: { readonly opens: DeferredPromise<void>; /** The task of each test that is in it. */ readonly tests: string[] } | undefined;

	/** Runs a call that changes something. Undefined: Stop came before it could begin, so it was not run. */
	async write<T>(task: string, run: () => Promise<T>, token: CancellationToken): Promise<T | undefined> {
		while (this.isShutFor(task) && !token.isCancellationRequested) {
			await raceCancellation(this.shut!.opens.p, token);
		}
		if (token.isCancellationRequested) {
			return undefined;
		}
		// (nothing is awaited since the look at the gate: no test can shut it in between)
		const change: IChange = { task, over: new DeferredPromise<void>() };
		this.changes.add(change);
		try {
			return await run();
		} finally {
			this.ended.set(task, Date.now());
			this.changes.delete(change);
			void change.over.complete();
		}
	}

	/** Whether another task changed something since then, or does it now. */
	disturbed(task: string, since: number): boolean {
		return this.othersOf(task).length > 0 || [...this.ended].some(([t, at]) => t !== task && at >= since);
	}

	/**
	 * Runs a test while no other task changes anything; two tests that want this run one after the other. Undefined:
	 * Stop, or a change of another task still ran after `maxWaitMs` (all tasks are held up for that long at most).
	 */
	async quiet<T>(task: string, run: () => Promise<T>, token: CancellationToken, maxWaitMs = 60_000): Promise<T | undefined> {
		while (this.isShutFor(task) && !token.isCancellationRequested) {
			await raceCancellation(this.shut!.opens.p, token);
		}
		if (token.isCancellationRequested) {
			return undefined;
		}
		const shut = this.shut ??= { opens: new DeferredPromise<void>(), tests: [] };
		shut.tests.push(task);
		try {
			return await this.othersAreOver(task, token, maxWaitMs) ? await run() : undefined;
		} finally {
			shut.tests.splice(shut.tests.indexOf(task), 1);
			if (!shut.tests.length) {
				this.shut = undefined;
				void shut.opens.complete();
			}
		}
	}

	/** The other tasks that change something now, or whose test is alone. */
	others(task: string): string[] {
		return [...new Set([...this.othersOf(task).map(c => c.task), ...(this.shut?.tests ?? []).filter(t => t !== task)])];
	}

	/** A call from inside a test or a change of the same task goes on: it would wait for itself. */
	private isShutFor(task: string): boolean {
		return !!this.shut?.tests.some(t => t !== task) && ![...this.changes].some(c => c.task === task);
	}

	private othersOf(task: string): IChange[] {
		return [...this.changes].filter(c => c.task !== task);
	}

	private async othersAreOver(task: string, token: CancellationToken, maxWaitMs: number): Promise<boolean> {
		const wait = new CancellationTokenSource(token);
		const timer = disposableTimeout(() => {
			// a long command, or a question nobody answers: the next tests do not hold up everybody for it once more
			this.othersOf(task).forEach(c => c.endless = true);
			wait.cancel();
		}, maxWaitMs);
		try {
			let others = this.othersOf(task);
			while (others.length && !others.some(c => c.endless) && !wait.token.isCancellationRequested) {
				await raceCancellation(Promise.all(others.map(c => c.over.p)), wait.token);
				others = this.othersOf(task);
			}
			return !others.length && !token.isCancellationRequested;
		} finally {
			timer.dispose();
			wait.dispose();
		}
	}
}
