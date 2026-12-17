/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-183: the "Continue with X" buttons the sign-in screen shows. An installed app shows only the providers it can
 * really sign in with (a provider with a sign-in command: Google today); a source build keeps every configured button
 * (the others answer "not available yet", which the UI tests check).
 */
export function usableSignInProviders<T extends { readonly command?: string }>(providers: readonly T[], isSourceBuild: boolean): T[] {
	return isSourceBuild ? [...providers] : providers.filter(p => !!p.command);
}
