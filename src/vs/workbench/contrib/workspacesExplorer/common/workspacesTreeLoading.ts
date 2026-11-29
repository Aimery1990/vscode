/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-54: what the Managed Workspaces view shows until its tree is there. The view is never blank:
 * "Signing in…" → (UI-42) "Signed in as <email>" → "Loading workspaces…" (with progress) → the tree, or the
 * "No workspaces yet" empty state, or the error with a Retry button.
 */

import { AnyAgentIdentityState } from '../../accountManagement/common/anyagentIdentity.js';

/** The first load of the signed-in account's tree: not started, running, committed to the view, or failed. */
export type WorkspacesTreeLoadPhase = 'idle' | 'loading' | 'loaded' | 'failed';

/** The centered placeholder over the view ('' = none: the tree, the empty state or the error is shown). */
export type WorkspacesViewPlaceholder = '' | 'resolving' | 'signedOut' | 'signedIn' | 'loading';

export interface IWorkspacesTreeLoadProgress {
	/** The workspace being loaded (1-based index of `total`). */
	readonly workspaceName?: string;
	readonly index: number;
	readonly total: number;
	/** Ticket rows built so far. */
	readonly tickets: number;
}

/** Which placeholder covers the view. */
export function workspacesViewPlaceholder(identityState: AnyAgentIdentityState, signedInHoldActive: boolean, phase: WorkspacesTreeLoadPhase): WorkspacesViewPlaceholder {
	if (identityState !== 'signedIn') {
		return identityState;
	}
	if (signedInHoldActive) {
		return 'signedIn';
	}
	return phase === 'loaded' || phase === 'failed' ? '' : 'loading';
}

/** The progress line under "Loading workspaces…" ('' while nothing is known yet). */
export function describeTreeLoadProgress(progress: IWorkspacesTreeLoadProgress | undefined): string {
	if (!progress || progress.total <= 0) {
		return '';
	}
	const parts: string[] = [];
	if (progress.workspaceName) {
		parts.push(`Loading ${progress.workspaceName} (${Math.min(progress.index, progress.total)} of ${progress.total})…`);
	}
	if (progress.tickets > 0) {
		parts.push(`${progress.tickets} ${progress.tickets === 1 ? 'ticket' : 'tickets'} so far`);
	}
	return parts.join(' · ');
}

/** The error line of a failed load. */
export function describeTreeLoadError(error: unknown): string {
	const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
	return detail ? `Couldn't load workspaces: ${detail}` : `Couldn't load workspaces.`;
}

/**
 * The first-load state of the tree. Only the newest render reports: a render that a newer one replaced cannot
 * commit, fail or move the progress (its `token` is stale).
 */
export class WorkspacesTreeLoadState {
	private _phase: WorkspacesTreeLoadPhase = 'idle';
	private _progress: IWorkspacesTreeLoadProgress | undefined;
	private _error: unknown;
	private _token = 0;

	get phase(): WorkspacesTreeLoadPhase { return this._phase; }
	get progress(): IWorkspacesTreeLoadProgress | undefined { return this._progress; }
	get error(): unknown { return this._error; }
	/** The token of the newest render. */
	get currentToken(): number { return this._token; }
	/** The tree was committed once for the current account (later renders update it in place). */
	get isLoaded(): boolean { return this._phase === 'loaded'; }

	/** Another (or no) account, or Retry: the next render is a first load again. */
	reset(): void {
		this._phase = 'idle';
		this._progress = undefined;
		this._error = undefined;
		this._token++;
	}

	/** A render starts; returns its token. Before the first commit the view shows "Loading workspaces…". */
	begin(): number {
		this._token++;
		if (this._phase !== 'loaded') {
			this._phase = 'loading';
			this._error = undefined;
			this._progress = undefined;
		}
		return this._token;
	}

	isCurrent(token: number): boolean {
		return token === this._token;
	}

	/** Progress of the first load; returns whether it changed (ignored once loaded or from a stale render). */
	report(token: number, progress: IWorkspacesTreeLoadProgress): boolean {
		if (!this.isCurrent(token) || this._phase !== 'loading') {
			return false;
		}
		const prev = this._progress;
		if (prev && prev.workspaceName === progress.workspaceName && prev.index === progress.index && prev.total === progress.total && prev.tickets === progress.tickets) {
			return false;
		}
		this._progress = progress;
		return true;
	}

	/** The render put the tree on screen; returns true when this ends the first load. */
	commit(token: number): boolean {
		if (!this.isCurrent(token) || this._phase === 'loaded') {
			return false;
		}
		this._phase = 'loaded';
		this._progress = undefined;
		this._error = undefined;
		return true;
	}

	/** The render threw; returns true when the first load failed (an error after the tree is up keeps the tree). */
	fail(token: number, error: unknown): boolean {
		if (!this.isCurrent(token) || this._phase === 'loaded') {
			return false;
		}
		this._phase = 'failed';
		this._progress = undefined;
		this._error = error;
		return true;
	}
}

/**
 * UI-54: the first non-null result in list order, resolved as soon as that entry and every entry before it have
 * settled (same answer as `(await Promise.all(promises)).find(r => r)`, without waiting for the later ones).
 */
export function firstInOrder<T>(promises: readonly Promise<T | null | undefined>[]): Promise<T | undefined> {
	return new Promise<T | undefined>(resolve => {
		const settled: { done: boolean; value: T | null | undefined }[] = promises.map(() => ({ done: false, value: undefined }));
		let finished = false;
		const check = () => {
			if (finished) {
				return;
			}
			for (const entry of settled) {
				if (!entry.done) {
					return;
				}
				if (entry.value !== null && entry.value !== undefined) {
					finished = true;
					resolve(entry.value);
					return;
				}
			}
			finished = true;
			resolve(undefined);
		};
		promises.forEach((p, i) => p.then(value => {
			settled[i] = { done: true, value };
			check();
		}, () => {
			settled[i] = { done: true, value: undefined };
			check();
		}));
		check();
	});
}
