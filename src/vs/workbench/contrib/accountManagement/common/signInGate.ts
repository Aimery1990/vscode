/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AnyAgentIdentityState } from './anyagentIdentity.js';

/** What the forced "Sign in to use Any Agent" modal does now. */
export type SignInGateDecision = 'show' | 'hide' | 'wait';

export interface ISignInGateInput {
	/** The identity state (UI-40): `resolving` while the auth providers are still answering. */
	readonly identityState: AnyAgentIdentityState;
	/** The installed extensions are registered: the declared auth providers are final. */
	readonly extensionsRegistered: boolean;
	/** Workspace trust is initialized: which extensions Restricted Mode disables is known. */
	readonly trustInitialized: boolean;
}

/**
 * CI-114: the forced sign-in modal is shown only when "signed out" is certain. A signed-in account hides it at once;
 * while anything is still unknown (the identity is resolving, the extensions are not registered yet, workspace trust
 * is not initialized) nothing changes: no modal is shown, and one already shown stays.
 */
export function decideSignInGate(input: ISignInGateInput): SignInGateDecision {
	if (input.identityState === 'signedIn') {
		return 'hide';
	}
	if (input.identityState === 'resolving' || !input.extensionsRegistered || !input.trustInitialized) {
		return 'wait';
	}
	return 'show';
}
