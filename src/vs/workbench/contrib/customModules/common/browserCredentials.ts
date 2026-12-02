/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CREDENTIAL_MASK, containsCredentialRef, parseSingleCredentialRef } from './credentialVault.js';

/**
 * Credentials of the `browser` component: any number of `name -> value` pairs set by the template author. The URL
 * references a credential as `{name}`; at run time the placeholder is replaced with the (URL-encoded) value. UI-76: a
 * variable that the URL does not reference is not used at all (no request header, nothing else). Values are
 * secrets: everything that is shown, logged or stored uses the masked URL, where each credential is `***`.
 */

/** Text that replaces a credential value wherever it would be shown, logged or stored (UI-76: the same •••• as credentials). */
export const MASKED_SECRET = CREDENTIAL_MASK;

/** One credential as stored in the template config or in the ticket value (`id` is optional). */
export interface IBrowserCredentialLike {
	readonly id?: string;
	readonly key?: unknown;
	readonly value?: unknown;
}

export interface IBrowserCredentialUrl {
	/** URL to request: credential placeholders replaced by their encoded values, then context variables interpolated. */
	readonly url: string;
	/** Same URL with every credential value shown as `***`: the only form that may be logged, shown or stored. */
	readonly maskedUrl: string;
	/** Credential names that were found in the URL. */
	readonly usedNames: readonly string[];
	/** Every secret string (resolved values and their encoded forms) to hide with {@link maskSecrets}. */
	readonly secrets: readonly string[];
	/**
	 * Request headers from the variables: UI-76 always empty (a variable not referenced in the URL is not used). Kept
	 * for the callers that merge it into the request headers.
	 */
	readonly headers: Readonly<Record<string, string>>;
}


/**
 * `{name}` and `{{name}}`. Unlike the runtime interpolation a leading `@` is not part of the placeholder, because in a
 * URL it separates the user info from the host (`https://{user}:{password}@{host}`).
 */
const PLACEHOLDER_PATTERN = /\{\{?([^{}]+)\}?\}/g;

/**
 * Turns the stored credentials into a name -> raw value map. Rows without a name are ignored, names are trimmed and a
 * later row with the same name wins. Accepts anything (stored JSON may be malformed).
 */
export function normalizeBrowserCredentials(raw: unknown): Map<string, string> {
	const result = new Map<string, string>();
	if (!Array.isArray(raw)) {
		return result;
	}
	for (const entry of raw) {
		if (!entry || typeof entry !== 'object') {
			continue;
		}
		const cred = entry as IBrowserCredentialLike;
		const name = typeof cred.key === 'string' ? cred.key.trim() : '';
		if (!name) {
			continue;
		}
		const value = typeof cred.value === 'string' ? cred.value : (cred.value === undefined || cred.value === null ? '' : String(cred.value));
		result.set(name, value);
	}
	return result;
}

/**
 * True when the placeholder at `index` sits in the scheme or the host/port part of the URL template. A value placed
 * there is inserted as is (it forms the address itself); everywhere else (user info, path, query, fragment) it is
 * URL-encoded.
 */
export function isPlaceholderInUrlHost(template: string, index: number): boolean {
	const schemeSep = template.indexOf('://');
	if (schemeSep < 0) {
		// No scheme: a placeholder at the very start forms the address (e.g. `{base_url}/path`)
		return index === 0;
	}
	const authorityStart = schemeSep + 3;
	if (index < authorityStart) {
		return true;
	}
	let authorityEnd = template.length;
	for (const sep of ['/', '?', '#']) {
		const pos = template.indexOf(sep, authorityStart);
		if (pos >= 0 && pos < authorityEnd) {
			authorityEnd = pos;
		}
	}
	if (index >= authorityEnd) {
		return false;
	}
	const at = template.lastIndexOf('@', authorityEnd - 1);
	const inUserInfo = at >= authorityStart && index < at;
	return !inUserInfo;
}

function findCredential(creds: Map<string, string>, name: string): [string, string] | undefined {
	const exact = creds.get(name);
	if (exact !== undefined) {
		return [name, exact];
	}
	const lower = name.toLowerCase();
	for (const [k, v] of creds) {
		if (k.toLowerCase() === lower) {
			return [k, v];
		}
	}
	return undefined;
}

/**
 * Resolves a browser URL template.
 *
 * 1. Each `{name}` that names a credential is replaced with that credential's value. A credential wins over a context
 *    variable with the same name. The value may itself reference variables (`{SSH_PASSWORD}`); they are resolved with
 *    `interpolate` first. Values are URL-encoded unless the placeholder is in the scheme or host.
 * 2. The rest of the template is passed to `interpolate` (context variables). Unknown `{x}` stay as they are, as the
 *    runtime interpolation leaves them.
 *
 * @param interpolate the caller's context-variable interpolation (identity when there is no context)
 */
export function resolveBrowserCredentialUrl(template: string, rawCredentials: unknown, interpolate: (text: string) => string = t => t, secretNames?: ReadonlySet<string>): IBrowserCredentialUrl {
	const creds = normalizeBrowserCredentials(rawCredentials);
	const resolvedValues = new Map<string, string>();
	const secretSet = new Set<string>();
	// UI-76: without `secretNames` every value is a secret (as before); with it, only the named ones are
	const isSecret = (name: string) => !secretNames || secretNames.has(name.toLowerCase());
	for (const [name, value] of creds) {
		const resolved = value ? interpolate(value) : '';
		resolvedValues.set(name, resolved);
		if (resolved && isSecret(name)) {
			secretSet.add(resolved);
			secretSet.add(encodeURIComponent(resolved));
		}
	}

	const usedNames: string[] = [];
	let realTemplate = '';
	let maskedTemplate = '';
	let last = 0;
	const source = template || '';
	PLACEHOLDER_PATTERN.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = PLACEHOLDER_PATTERN.exec(source)) !== null) {
		const found = findCredential(resolvedValues, m[1].trim());
		if (!found) {
			continue;
		}
		const [name, value] = found;
		if (!usedNames.includes(name)) {
			usedNames.push(name);
		}
		const before = source.substring(last, m.index);
		const placed = isPlaceholderInUrlHost(source, m.index) ? value : encodeURIComponent(value);
		realTemplate += before + placed;
		maskedTemplate += before + (isSecret(name) ? MASKED_SECRET : placed);
		last = m.index + m[0].length;
	}
	realTemplate += source.substring(last);
	maskedTemplate += source.substring(last);

	// UI-76 (user decision): a variable not referenced in the URL is not used at all: never a request header
	const headers: Record<string, string> = Object.create(null);

	return {
		url: interpolate(realTemplate),
		maskedUrl: interpolate(maskedTemplate),
		usedNames,
		secrets: Array.from(secretSet),
		headers
	};
}

/** True when the resolved credentials include at least one request header. */
export function hasBrowserCredentialHeaders(resolved: IBrowserCredentialUrl): boolean {
	return Object.keys(resolved.headers).length > 0;
}

/**
 * Request headers of a browser fetch: `base` (User-Agent, Accept ...) plus the credential headers. A credential header
 * replaces a base header with the same name in any letter case, so a request never carries both.
 */
export function mergeBrowserRequestHeaders(base: Readonly<Record<string, string>>, credentialHeaders: Readonly<Record<string, string>> | undefined): Record<string, string> {
	const result: Record<string, string> = Object.create(null);
	const credNames = new Set(Object.keys(credentialHeaders ?? {}).map(n => n.toLowerCase()));
	for (const name of Object.keys(base)) {
		if (!credNames.has(name.toLowerCase())) {
			result[name] = base[name];
		}
	}
	for (const name of Object.keys(credentialHeaders ?? {})) {
		result[name] = credentialHeaders![name];
	}
	return result;
}

/** Credential headers as they may be logged or shown: names kept, values replaced with `***`. */
export function maskBrowserCredentialHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
	const result: Record<string, string> = Object.create(null);
	for (const name of Object.keys(headers)) {
		result[name] = MASKED_SECRET;
	}
	return result;
}

/** Replaces every occurrence of each secret (longest first) with `***`. Use it on logs, errors and stored URLs. */
export function maskSecrets(text: string, secrets: readonly string[]): string {
	if (!text || secrets.length === 0) {
		return text;
	}
	let result = text;
	const ordered = secrets.filter(s => s.length > 0).sort((a, b) => b.length - a.length);
	for (const secret of ordered) {
		result = result.split(secret).join(MASKED_SECRET);
	}
	return result;
}

/** Credentials as they may be shown or put into run details: names kept, values replaced with `***`. */
export function maskBrowserCredentials(rawCredentials: unknown): { key: string; value: string }[] {
	return Array.from(normalizeBrowserCredentials(rawCredentials).keys()).map(key => ({ key, value: MASKED_SECRET }));
}

/**
 * Names of secret-looking variables (token, password, API key ...) whose value is written in plain text, i.e. contains
 * no `{VAR}` / credential reference. Used to reject secrets written by the AI tool (the user may type plain values in
 * the UI). UI-76: plain values of other names (e.g. region=us) are normal.
 */
export function findPlaintextBrowserCredentials(rawCredentials: unknown): string[] {
	const names: string[] = [];
	for (const [name, value] of normalizeBrowserCredentials(rawCredentials)) {
		if (looksLikeSecretVariableName(name) && value.trim() && !/\{[^{}]+\}/.test(value)) {
			names.push(name);
		}
	}
	return names;
}

/**
 * The credentials a run uses: always the template's (or the workflow node's). Only the template author knows how to
 * fill them. A credential list stored on a ticket (older tickets carry stale copies) is ignored; it is left on disk
 * untouched.
 */
export function pickBrowserCredentials<T>(_ticketCredentials: unknown, templateCredentials: T[] | undefined): T[] {
	return Array.isArray(templateCredentials) ? templateCredentials : [];
}

/** Names of the "Login credentials" row of a browser card (UI-71): used in the URL as {username} / {password}. */
export const BROWSER_LOGIN_CREDENTIAL_KEYS = ['username', 'password'] as const;

/**
 * UI-71: login credentials a ticket adds to its browser card (ticket value `loginCredentials`). Only entries whose value
 * is exactly one credential reference `{{credential:Title/item}}` are used (a ticket never holds a secret value); they
 * replace a template credential of the same name (case ignored) and are otherwise added.
 */
export function withTicketLoginCredentials<T extends IBrowserCredentialLike>(credentials: readonly T[], ticketLogin: unknown): Array<T | { id: string; key: string; value: string }> {
	const out: Array<T | { id: string; key: string; value: string }> = [...credentials];
	if (!Array.isArray(ticketLogin)) {
		return out;
	}
	for (const entry of ticketLogin) {
		if (!entry || typeof entry !== 'object') {
			continue;
		}
		const key = typeof (entry as IBrowserCredentialLike).key === 'string' ? String((entry as IBrowserCredentialLike).key).trim() : '';
		const value = typeof (entry as IBrowserCredentialLike).value === 'string' ? String((entry as IBrowserCredentialLike).value).trim() : '';
		if (!key || !parseSingleCredentialRef(value)) {
			continue;
		}
		const idx = out.findIndex(c => typeof c.key === 'string' && c.key.trim().toLowerCase() === key.toLowerCase());
		const item = { id: `login_${key}`, key, value };
		if (idx >= 0) {
			out[idx] = item;
		} else {
			out.push(item);
		}
	}
	return out;
}

// ---------------------------------------------------------------------------------------------
// UI-76: the Browser variable table
// ---------------------------------------------------------------------------------------------

/** Names that look like secrets (token, password, API key, cookie ...): a plain value gets the credential hint. */
const SECRET_VARIABLE_NAME = /(PASSWORD|PASSWD|SECRET|TOKEN|API[-_]?KEY|APIKEY|ACCESS[-_]?KEY|PRIVATE[-_]?KEY|CREDENTIAL|AUTH|COOKIE|SESSION|(^|[-_])KEY($|[-_]))/i;

/** True when a variable name looks like a secret (TOKEN, PASSWORD, SECRET, API_KEY, KEY, Authorization ...). */
export function looksLikeSecretVariableName(name: string): boolean {
	return SECRET_VARIABLE_NAME.test(name.trim());
}

/** One row of the variable table: `name = value` (value: plain text, a {variable} or a credential reference). */
export interface IBrowserVariableRow {
	readonly name: string;
	readonly value: string;
}

/** A stored variable (`credentials` of the template / Freestyle schema, `variables` of a ticket). */
export interface IBrowserVariable {
	readonly id: string;
	readonly key: string;
	readonly value: string;
}

/** Stored variables (any shape: older data, `credentials` / `loginCredentials` lists) as table rows, in order. */
export function browserVariableRows(raw: unknown): IBrowserVariableRow[] {
	if (!Array.isArray(raw)) {
		return [];
	}
	const rows: IBrowserVariableRow[] = [];
	for (const entry of raw) {
		if (!entry || typeof entry !== 'object') {
			continue;
		}
		const cred = entry as IBrowserCredentialLike;
		const name = typeof cred.key === 'string' ? cred.key.trim() : '';
		const value = typeof cred.value === 'string' ? cred.value : (cred.value === undefined || cred.value === null ? '' : String(cred.value));
		if (name || value.trim()) {
			rows.push({ name, value });
		}
	}
	return rows;
}

/**
 * Table rows as stored variables `{ id, key, value }`. Rows without a name are left out (a row just added); the ids of
 * `previous` are kept by position so a row keeps its id while it is edited.
 */
export function browserVariablesFromRows(rows: readonly IBrowserVariableRow[], previous?: readonly IBrowserCredentialLike[]): IBrowserVariable[] {
	const out: IBrowserVariable[] = [];
	const used = new Set<string>();
	rows.forEach((row, idx) => {
		const key = row.name.trim();
		if (!key) {
			return;
		}
		const prevId = previous?.[idx]?.id;
		let id = typeof prevId === 'string' && prevId && !used.has(prevId) ? prevId : `var_${idx + 1}_${key.replace(/[^A-Za-z0-9_]/g, '_')}`;
		for (let n = 2; used.has(id); n++) {
			id = `var_${idx + 1}_${n}`;
		}
		used.add(id);
		out.push({ id, key, value: row.value.trim() });
	});
	return out;
}

/** Characters a variable name may not contain (it is written as {name} in the URL). */
const INVALID_VARIABLE_NAME = /[\s{}=]/;

/**
 * Problems of the table rows, by row index: an invalid name, a value without a name, or a name used twice (letter case
 * ignored, as {name} in the URL; the later row wins). Empty rows have no problem.
 */
export function browserVariableRowProblems(rows: readonly IBrowserVariableRow[]): Map<number, string> {
	const problems = new Map<number, string>();
	const seen = new Set<string>();
	rows.forEach((row, idx) => {
		const name = row.name.trim();
		if (!name) {
			if (row.value.trim()) {
				problems.set(idx, 'Enter a name');
			}
			return;
		}
		const lower = name.toLowerCase();
		if (INVALID_VARIABLE_NAME.test(name)) {
			problems.set(idx, `'${name}' is not a valid name (no spaces, braces or =)`);
		} else if (seen.has(lower)) {
			problems.set(idx, `${name} is set twice; the last one is used`);
		}
		seen.add(lower);
	});
	return problems;
}

/**
 * The variables a ticket's Browser card uses (UI-76):
 * - the ticket's own `variables` list when it has one (it replaces the template's, like the Shell environment);
 * - otherwise (older tickets) the template's credentials plus the UI-71 login credentials of the ticket
 *   (`loginCredentials`: username / password references), which load as rows `username` / `password`.
 */
export function effectiveBrowserVariables(templateCredentials: readonly IBrowserCredentialLike[] | undefined, ticketValue: unknown): { readonly variables: IBrowserCredentialLike[]; readonly own: boolean } {
	const own: unknown = ticketValue && typeof ticketValue === 'object' ? Reflect.get(ticketValue, 'variables') : undefined;
	if (Array.isArray(own)) {
		return { variables: own.filter(e => e && typeof e === 'object') as IBrowserCredentialLike[], own: true };
	}
	const login: unknown = ticketValue && typeof ticketValue === 'object' ? Reflect.get(ticketValue, 'loginCredentials') : undefined;
	return { variables: withTicketLoginCredentials(pickBrowserCredentials(undefined, templateCredentials ? [...templateCredentials] : undefined), login), own: false };
}

/**
 * Names (lower case) of the variables whose values are secrets, from the stored (unresolved) values: a credential
 * reference, a {variable} (it may hold a secret), or a secret-looking name. Only these are masked as ••••; a plain
 * value of another name (e.g. region=us) is shown as it is.
 */
export function browserSecretVariableNames(raw: unknown): Set<string> {
	const names = new Set<string>();
	for (const [name, value] of normalizeBrowserCredentials(raw)) {
		if (containsCredentialRef(value) || /\{[^{}]+\}/.test(value) || looksLikeSecretVariableName(name)) {
			names.add(name.toLowerCase());
		}
	}
	return names;
}

/** Variable names offered as "+ {name}" chips for the URL (rows with a name, first occurrence, in order). */
export function browserVariableNames(raw: unknown): string[] {
	const seen = new Set<string>();
	const names: string[] = [];
	for (const row of browserVariableRows(raw)) {
		const lower = row.name.toLowerCase();
		if (row.name && !seen.has(lower) && !INVALID_VARIABLE_NAME.test(row.name)) {
			seen.add(lower);
			names.push(row.name);
		}
	}
	return names;
}

/** UI-76: help of the Browser "Variables" heading (designer and ticket card). */
export const BROWSER_VARIABLES_TOOLTIP = 'Credentials to log in to a site: write {name} in the URL and at run time it is replaced by the value (URL-encoded). A value is a stored credential (key icon in the value field), plain text or a {variable}; credential and secret values are shown as •••• in the card, outputs and logs. A row not written in the URL is not used.';

/**
 * UI-83: the Browser table is called "Credentials" in every visible text (it exists to log in to sites); the stored
 * data (`credentials` of the template, `variables` of a ticket) and the class names keep their names.
 */
export const BROWSER_CREDENTIALS_TABLE_TEXT = {
	heading: 'Credentials',
	fieldLabelPrefix: 'Credential',
	rowNoun: { one: 'credential', many: 'credentials' },
	addTitle: 'Add a credential: a name to write as {name} in the URL, and its value (a stored credential, plain text or a {variable})'
} as const;
