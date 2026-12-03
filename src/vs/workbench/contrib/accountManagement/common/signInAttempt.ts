/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';

/** How one "Continue with X" click ended. */
export type SignInAttemptResult =
	| { readonly kind: 'signedIn' }
	| { readonly kind: 'failed'; readonly message: string }
	| { readonly kind: 'cancelled' };

export interface ISignInAttemptOptions {
	/** The provider's label, for the messages ("Google"). */
	readonly providerLabel: string;
	/** Starts the provider's sign-in (e.g. runs `anyagent.google.login`). May resolve without signing in. */
	start(): Promise<unknown>;
	/** Whether the provider now has a session (the sign-in is confirmed). */
	isSignedIn(): Promise<boolean>;
	/** Fires when the provider's sessions may have changed. */
	readonly onDidChangeSessions: Event<unknown>;
	/** Cancels the wait (the user pressed Cancel, or the modal went away). */
	readonly token: CancellationToken;
	/** After `start` finished, how long a session may still take to show up. */
	readonly confirmGraceMs?: number;
	/** The whole attempt gives up after this long (the browser sign-in was abandoned). */
	readonly timeoutMs?: number;
}

export const SIGN_IN_CONFIRM_GRACE_MS = 3000;
export const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * CI-116: one sign-in attempt from the sign-in modal. It ends `signedIn` only once the provider really has a session
 * (a sign-in command that returns, or fails quietly, is not a sign-in); `failed` with a short message when the command
 * fails, returns without a session, or nothing happens in time; `cancelled` when the token is cancelled.
 */
export function runSignInAttempt(o: ISignInAttemptOptions): Promise<SignInAttemptResult> {
	const store = new DisposableStore();
	const graceMs = o.confirmGraceMs ?? SIGN_IN_CONFIRM_GRACE_MS;
	const timeoutMs = o.timeoutMs ?? SIGN_IN_TIMEOUT_MS;
	return new Promise<SignInAttemptResult>(resolve => {
		let done = false;
		const finish = (result: SignInAttemptResult) => {
			if (!done) {
				done = true;
				store.dispose();
				resolve(result);
			}
		};
		const check = async (): Promise<boolean> => {
			try {
				if (!done && await o.isSignedIn()) {
					finish({ kind: 'signedIn' });
					return true;
				}
			} catch {
				// a provider that cannot answer has not confirmed anything
			}
			return false;
		};
		if (o.token.isCancellationRequested) {
			finish({ kind: 'cancelled' });
			return;
		}
		store.add(o.token.onCancellationRequested(() => finish({ kind: 'cancelled' })));
		store.add(o.onDidChangeSessions(() => { void check(); }));
		const timeout = setTimeout(() => finish({ kind: 'failed', message: `${o.providerLabel} sign-in timed out. Try again.` }), timeoutMs);
		store.add(toDisposable(() => clearTimeout(timeout)));

		let started: Promise<unknown>;
		try {
			started = Promise.resolve(o.start());
		} catch (err) {
			started = Promise.reject(err);
		}
		started.then(async () => {
			if (done || await check() || done) {
				return;
			}
			const grace = setTimeout(async () => {
				if (!await check()) {
					finish({ kind: 'failed', message: `${o.providerLabel} sign-in did not complete. Try again.` });
				}
			}, graceMs);
			store.add(toDisposable(() => clearTimeout(grace)));
		}, (err: unknown) => {
			const detail = err instanceof Error && err.message ? `: ${err.message}` : '.';
			finish({ kind: 'failed', message: `${o.providerLabel} sign-in failed${detail}` });
		});
	});
}
