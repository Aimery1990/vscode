/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-116: runs "who is signed in?" passes so that only the LATEST pass may apply its result. Passes overlap (one per
 * session change / provider registration) and an older one can be much slower (it waited for a provider that was not
 * ready yet); without this, its stale answer (often "nobody") would overwrite the newer one.
 *
 * The promise returned by {@link run} settles once the latest pass started so far has applied its result, so code
 * awaiting the first pass (an init promise) never sees the state of a pass that was dropped.
 */
export class LatestPassRunner {
	private _seq = 0;
	private _latest: Promise<void> = Promise.resolve();

	/**
	 * Starts a pass. `pass` computes its answer, then calls `isLatest()` right before applying it, and applies it only
	 * when that returns true.
	 */
	run(pass: (isLatest: () => boolean) => Promise<void>): Promise<void> {
		const id = ++this._seq;
		const isLatest = () => id === this._seq;
		const done: Promise<void> = pass(isLatest).then(
			() => isLatest() ? undefined : this._latest,
			err => isLatest() ? Promise.reject(err) : this._latest
		);
		this._latest = done;
		return done;
	}
}
