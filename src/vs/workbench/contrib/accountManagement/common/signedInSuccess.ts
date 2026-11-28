/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { AnyAgentIdentityState } from './anyagentIdentity.js';

/** UI-42: how long "Signed in as <email>" stays up once the identity resolves to signed in. */
export const SIGNED_IN_SUCCESS_HOLD_MS = 500;

/**
 * UI-42: the success moment is shown only on the transition `resolving` → `signedIn`, and only while a
 * "Confirming sign-in…" / "Signing in…" placeholder is on screen (never when the view opens after sign-in happened).
 */
export function shouldShowSignedInSuccess(previous: AnyAgentIdentityState | undefined, next: AnyAgentIdentityState, resolvingPlaceholderVisible: boolean): boolean {
	return previous === 'resolving' && next === 'signedIn' && resolvingPlaceholderVisible;
}

/**
 * UI-42: keeps the success placeholder up for a minimum time. Data loading is not delayed by it: callers start loading
 * right away and only defer revealing the content until {@link isActive} is false (the `onEnd` callback runs then).
 */
export class SignedInSuccessHold extends Disposable {
	private _timer: ReturnType<typeof setTimeout> | undefined;
	private _onEnd: (() => void) | undefined;

	constructor(private readonly _durationMs: number = SIGNED_IN_SUCCESS_HOLD_MS) {
		super();
	}

	/** Whether the success placeholder must still be kept up. */
	get isActive(): boolean {
		return this._timer !== undefined;
	}

	/** Starts (or restarts) the hold; `onEnd` runs once when the time is up (not when cancelled). */
	start(onEnd: () => void): void {
		this._clear();
		this._onEnd = onEnd;
		this._timer = setTimeout(() => {
			const cb = this._onEnd;
			this._timer = undefined;
			this._onEnd = undefined;
			cb?.();
		}, this._durationMs);
	}

	/** Stops the hold without running `onEnd` (e.g. signed out again, the view reset). */
	cancel(): void {
		this._clear();
	}

	private _clear(): void {
		if (this._timer !== undefined) {
			clearTimeout(this._timer);
		}
		this._timer = undefined;
		this._onEnd = undefined;
	}

	override dispose(): void {
		this._clear();
		super.dispose();
	}
}
