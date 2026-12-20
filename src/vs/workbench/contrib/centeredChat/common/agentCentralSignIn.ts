/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AnyAgentIdentityState } from '../../accountManagement/common/anyagentIdentity.js';

/**
 * UI-182 (ANYAG-0898): Agent Central shows a person's chats only once their account is confirmed.
 *
 * The chats are kept per account (`anyagent.centeredChat.sessions.v1:acct:<account key>`). Until the sign-in is
 * confirmed, the account key of the window is the one of the LAST window (`anyagent.account.current`, see
 * anyagentAccountData.ts), so reading the chats at startup showed the last account's chats before anybody was signed in.
 *
 * - `resolving`: the sign-in is not confirmed yet, or another account than the window's was confirmed (the window
 *   reloads for it): "Signing in…", no chats, no history, no input;
 * - `signedOut`: nobody is signed in: "Not signed in" with Sign In;
 * - `allowed`: the confirmed account is the window's account: its chats are read and shown.
 */
export type AgentCentralAccess = 'resolving' | 'signedOut' | 'allowed';

/**
 * @param state the identity state (UI-40)
 * @param confirmedAccountKey the account key of the confirmed identity (undefined when none)
 * @param windowAccountKey the account key the window's per-account storage keys use (undefined when signed out)
 */
export function decideAgentCentralAccess(state: AnyAgentIdentityState, confirmedAccountKey: string | undefined, windowAccountKey: string | undefined): AgentCentralAccess {
	if (state === 'resolving') {
		return 'resolving';
	}
	if (state !== 'signedIn' || !confirmedAccountKey) {
		return 'signedOut';
	}
	return confirmedAccountKey === windowAccountKey ? 'allowed' : 'resolving';
}

/** What Agent Central shows over its body: the placeholder kind, or '' for the chat itself. */
export type AgentCentralPlaceholder = '' | 'resolving' | 'signedOut' | 'signedIn';

/** The placeholder for `access`; `successHoldActive` (UI-42): "Signed in as <email>" stays up for a moment. */
export function agentCentralPlaceholder(access: AgentCentralAccess, successHoldActive: boolean): AgentCentralPlaceholder {
	if (access !== 'allowed') {
		return access;
	}
	return successHoldActive ? 'signedIn' : '';
}

/** The error of a website request for the chats before the account is confirmed. */
export const AGENT_CENTRAL_NOT_SIGNED_IN_MESSAGE = 'Not signed in yet on the computer: the chats are not shown until the sign-in is confirmed.';
