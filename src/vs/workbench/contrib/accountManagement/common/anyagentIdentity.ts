/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

/**
 * UI-40: who is using AnyAgent.
 * - `resolving`: the app is still finding the signed-in account (auth providers are activating after a restart);
 * - `signedIn`: an account is confirmed;
 * - `signedOut`: no account (confirmed, or not found in time).
 */
export type AnyAgentIdentityState = 'resolving' | 'signedIn' | 'signedOut';

export interface IResolvedIdentity {
	/** Normalized account identifier (lower-case e-mail, as used in the per-user storage keys and `Owner Account`). */
	readonly email: string;
	/** The account label shown by the auth provider. */
	readonly accountLabel: string;
	readonly providerId: string;
	/** The automated-test identity of a dev build (ANYAGENT_AUTOTEST_IDENTITY): no ownership checks. */
	readonly isTestIdentity?: boolean;
}

export interface IAnyAgentIdentityChange {
	readonly state: AnyAgentIdentityState;
	readonly identity: IResolvedIdentity | undefined;
}

export const IAnyAgentIdentityService = createDecorator<IAnyAgentIdentityService>('anyAgentIdentityService');

export interface IAnyAgentIdentityService {
	readonly _serviceBrand: undefined;
	/** Current state (synchronous). */
	readonly identityState: AnyAgentIdentityState;
	/** The signed-in identity, when {@link identityState} is `signedIn`. */
	readonly identity: IResolvedIdentity | undefined;
	/** Fires when the state or the signed-in account changes. */
	readonly onDidChangeIdentity: Event<IAnyAgentIdentityChange>;
	/** Resolves once the state is no longer `resolving`: the identity when signed in, else undefined. */
	whenIdentityResolved(): Promise<IResolvedIdentity | undefined>;
	/** Resolves when (or as soon as) an account is signed in. Never rejects; may stay pending while signed out. */
	whenSignedIn(): Promise<IResolvedIdentity>;
}

/** The error of every AnyAgent data write refused before the signed-in account is confirmed. */
export const NOT_SIGNED_IN_WRITE_MESSAGE = 'Not signed in yet: change not saved';

export class NotSignedInError extends Error {
	constructor() {
		super(NOT_SIGNED_IN_WRITE_MESSAGE);
		this.name = 'NotSignedInError';
	}
}

/** The env variable a dev build reads to start signed in as an automated-test identity (UI test harness). */
export const ANYAGENT_AUTOTEST_IDENTITY_ENV = 'ANYAGENT_AUTOTEST_IDENTITY';

/**
 * CI-183: true only when AnyAgent runs from its sources (the dev build started by `launch.sh` / `scripts/code.sh`). An
 * installed app (the .app from the .dmg, or any other packaged build) is never a source build, whatever flags or env
 * variables it was started with: the build stamps `anyagentPackaged: true` and a commit into its product.json, and
 * either one is enough. (`isBuilt` alone is not enough: it only looks at the VSCODE_DEV env variable.)
 */
export function isAnyAgentSourceBuild(environment: { readonly isBuilt: boolean }, product: { readonly commit?: string; readonly anyagentPackaged?: boolean }): boolean {
	return !environment.isBuilt && !product.anyagentPackaged && !product.commit;
}

/**
 * Whether the automated-test hooks (ANYAGENT_AUTOTEST_* env variables, e.g. the test identity that skips Google
 * sign-in) are honoured. CI-183: only in a source build; an installed app never honours them, not even with
 * `--enable-smoke-test-driver` (the CI-181 exception is gone).
 */
export function allowsAnyAgentAutotestHooks(environment: { readonly isBuilt: boolean }, product: { readonly commit?: string; readonly anyagentPackaged?: boolean }): boolean {
	return isAnyAgentSourceBuild(environment, product);
}

/**
 * Normalizes an account string the way the per-user services do: `provider:Name (mail@x.com)`, `Name (mail@x.com)` and
 * `mail@x.com` all become `mail@x.com` (lower case).
 */
export function normalizeAccountIdentifier(raw: string | undefined): string {
	if (!raw) {
		return '';
	}
	const text = raw.trim();
	const match = text.match(/\(([^)]+)\)/);
	if (match) {
		return match[1].trim().toLowerCase();
	}
	const colon = text.indexOf(':');
	return (colon >= 0 ? text.slice(colon + 1) : text).trim().toLowerCase();
}

/** An `Owner Account` value that names nobody in particular (legacy / created signed out / preview). */
export function isUnknownOwner(owner: string | undefined): boolean {
	const v = normalizeAccountIdentifier(owner);
	return !v || v === 'unauthenticated' || v === 'none' || v === 'preview mode';
}

/** The `- **Owner Account**: …` value of a ticket.md (workspace root or ticket), if any. */
export function readOwnerAccount(ticketMd: string): string | undefined {
	const match = ticketMd.match(/^[ \t]*-[ \t]+\*\*Owner Account\*\*:[ \t]*(.*)$/m);
	const value = match?.[1].trim();
	return value ? value : undefined;
}

/** What an AnyAgent data editor may show. */
export type EditorAccessDecision = 'resolving' | 'allowed' | 'denied';

/**
 * UI-40: whether an editor may load AnyAgent data. `owner` is the `Owner Account` of the workspace holding the item
 * (undefined when unknown). Resolving: wait. Signed out: denied. Signed in: allowed unless the workspace names another
 * owner (an unknown owner is allowed, like the Workspaces view does for legacy data).
 */
export function decideEditorAccess(state: AnyAgentIdentityState, identity: IResolvedIdentity | undefined, owner: string | undefined): EditorAccessDecision {
	if (state === 'resolving') {
		return 'resolving';
	}
	if (state !== 'signedIn' || !identity) {
		return 'denied';
	}
	if (identity.isTestIdentity || isUnknownOwner(owner)) {
		return 'allowed';
	}
	return normalizeAccountIdentifier(owner) === normalizeAccountIdentifier(identity.email) ? 'allowed' : 'denied';
}

/**
 * Whether a path (file system path or URI path, `/` or `\` separators) is AnyAgent data the write guard protects: it
 * is a `.agents` folder or inside one (ticket / workspace / workflow / template files), or it is inside (or is) one of
 * the AnyAgent global data folders (`globalRoots`, e.g. ~/.anyagent). Compared case-insensitively (blocks more, never less).
 */
export function isAnyAgentDataPath(path: string, globalRoots: readonly string[]): boolean {
	const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
	const p = norm(path);
	if (!p) {
		return false;
	}
	if (p.endsWith('/.agents') || p.includes('/.agents/')) {
		return true;
	}
	return globalRoots.some(root => {
		const r = norm(root);
		return !!r && r !== '/' && (p === r || p.startsWith(r + '/'));
	});
}

/** Result of one pass over the auth providers. */
export interface IIdentityPassResult {
	/** The account found, if any. */
	readonly identity: IResolvedIdentity | undefined;
	/** No account found AND every provider that could hold one answered (none failed, timed out or is still loading). */
	readonly conclusive: boolean;
}

/**
 * UI-40: the identity state machine (pure, unit tested). Starts `resolving`; an account found → `signedIn`; a
 * conclusive pass without account → `signedOut`; an inconclusive pass keeps the current state (a slow provider never
 * signs the user out); {@link settle} turns a still-resolving state into `signedOut` (resolution timed out).
 */
export class AnyAgentIdentityStateMachine {
	private _state: AnyAgentIdentityState = 'resolving';
	private _identity: IResolvedIdentity | undefined;
	private _pinned = false;

	get state(): AnyAgentIdentityState {
		return this._state;
	}

	get identity(): IResolvedIdentity | undefined {
		return this._identity;
	}

	/** Applies a pass; returns true when the state or the account changed. */
	applyPass(result: IIdentityPassResult): boolean {
		if (this._pinned) {
			return false;
		}
		if (result.identity) {
			const same = this._state === 'signedIn' && this._identity?.email === result.identity.email && this._identity?.providerId === result.identity.providerId;
			if (same) {
				return false;
			}
			this._state = 'signedIn';
			this._identity = result.identity;
			return true;
		}
		if (!result.conclusive || this._state === 'signedOut') {
			return false;
		}
		this._state = 'signedOut';
		this._identity = undefined;
		return true;
	}

	/** Resolution took too long: a still-resolving state becomes `signedOut`. Returns true when it changed. */
	settle(): boolean {
		if (this._state !== 'resolving') {
			return false;
		}
		this._state = 'signedOut';
		this._identity = undefined;
		return true;
	}

	/** Signs in a fixed identity that later passes never change (the automated-test identity of a dev build). */
	pin(identity: IResolvedIdentity): boolean {
		this._pinned = true;
		this._state = 'signedIn';
		this._identity = identity;
		return true;
	}
}

// ---- process-wide write gate for code without the service at hand (background automation, AI tools) ----

/** What the write gate needs from the identity service. */
export interface IAnyAgentWriteGateSource {
	readonly identityState: AnyAgentIdentityState;
	whenSignedIn(): Promise<unknown>;
}

let writeGateSource: IAnyAgentWriteGateSource | undefined;

/**
 * Installs the identity service as the source of the write gate (done once by the service). Without a source (node
 * harnesses, unit tests) writes are allowed.
 */
export function setAnyAgentWriteGateSource(source: IAnyAgentWriteGateSource): IDisposable {
	writeGateSource = source;
	return toDisposable(() => {
		if (writeGateSource === source) {
			writeGateSource = undefined;
		}
	});
}

/** Whether AnyAgent data may be written now (a signed-in account is confirmed). */
export function isAnyAgentWriteAllowed(): boolean {
	return !writeGateSource || writeGateSource.identityState === 'signedIn';
}

/** Throws {@link NotSignedInError} unless AnyAgent data may be written now. */
export function assertAnyAgentWriteAllowed(): void {
	if (!isAnyAgentWriteAllowed()) {
		throw new NotSignedInError();
	}
}

/** Resolves as soon as AnyAgent data may be written (right away when it may already). */
export async function whenAnyAgentWriteAllowed(): Promise<void> {
	while (!isAnyAgentWriteAllowed()) {
		await writeGateSource!.whenSignedIn();
	}
}
