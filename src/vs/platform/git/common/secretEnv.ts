/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-188: names of environment variables that look like secrets (token, password, API key, cookie ...). The same
 * pattern the Browser card's variable table uses (customModules/common/browserCredentials.ts) and the one the AI
 * Agent's commands use to leave such variables out of the environment they inherit.
 */

/** Names that look like secrets: TOKEN, PASSWORD, SECRET, API_KEY, ACCESS_KEY, PRIVATE_KEY, CREDENTIAL, AUTH, COOKIE, SESSION, KEY ... */
export const SECRET_VARIABLE_NAME = /(PASSWORD|PASSWD|SECRET|TOKEN|API[-_]?KEY|APIKEY|ACCESS[-_]?KEY|PRIVATE[-_]?KEY|CREDENTIAL|AUTH|COOKIE|SESSION|(^|[-_])KEY($|[-_]))/i;

/** True when a variable name looks like a secret. */
export function looksLikeSecretVariableName(name: string): boolean {
	return SECRET_VARIABLE_NAME.test(name.trim());
}

/** The names of `env` that look like secrets and are not in `keep` (compared without case). */
export function secretEnvNamesToRemove(env: Readonly<Record<string, string | undefined>>, keep: readonly string[] = []): string[] {
	const kept = new Set(keep.map(k => k.trim().toUpperCase()).filter(Boolean));
	return Object.keys(env).filter(name => looksLikeSecretVariableName(name) && !kept.has(name.toUpperCase()));
}
