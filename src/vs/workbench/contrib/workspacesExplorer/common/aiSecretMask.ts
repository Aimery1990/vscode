/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CREDENTIAL_MASK, isPlaintextSecretValue } from '../../customModules/common/credentialVault.js';
import { formatShellEnvRows, parseShellEnvRows, shouldHintCredential } from '../../customModules/common/shellComponent.js';

/*
 * CI-136: what an AI tool reading a ticket (anyagent_get_ticket_data) may see of a card value. A plain-text secret that
 * an older ticket still stores in a card (an HTTP token, an API key value, a password, a secret-looking header / query
 * parameter / Shell environment value, a browser variable value) is replaced with •••• (CREDENTIAL_MASK). Credential
 * references {{credential:Title/item}} and {variables} are no secrets and are kept. The stored ticket is not changed.
 */

/** The card value keys that hold a secret: they may only be a credential reference or a {variable}. */
const SECRET_VALUE_KEYS: readonly string[] = ['httpAuthToken', 'httpApiKeyValue', 'httpAuthPassword', 'sshPassword'];

/** A header / query parameter name that carries a secret (the same rule as the template tools). */
const SECRET_NAME = /authorization|token|api[-_]?key|apikey|secret|password|passwd|cookie|session/i;

type IJsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is IJsonRecord {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** `list` with the plain value of each item replaced, when `mask(item)` says so. Unchanged list: the same object. */
function maskItemValues(list: unknown, mask: (item: IJsonRecord) => boolean): unknown {
	if (!Array.isArray(list)) {
		return list;
	}
	let changed = false;
	const out = list.map(item => {
		if (isRecord(item) && isPlaintextSecretValue(item.value) && mask(item)) {
			changed = true;
			return { ...item, value: CREDENTIAL_MASK };
		}
		return item;
	});
	return changed ? out : list;
}

/**
 * A runnable card's JSON value as an AI tool may see it: plain secrets replaced with ••••. Returns the same object when
 * there is nothing to hide.
 */
export function maskCardValueObjectForAi(value: IJsonRecord): IJsonRecord {
	let copy: IJsonRecord | undefined;
	const set = (key: string, next: unknown) => {
		copy ??= { ...value };
		copy[key] = next;
	};
	for (const key of SECRET_VALUE_KEYS) {
		if (isPlaintextSecretValue(value[key])) {
			set(key, CREDENTIAL_MASK);
		}
	}
	for (const key of ['httpHeaders', 'httpParams']) {
		const next = maskItemValues(value[key], item => SECRET_NAME.test(String(item.key ?? '')));
		if (next !== value[key]) {
			set(key, next);
		}
	}
	// browser: the ticket's variable table (template setting `credentials`) and older `credentials`: every plain value
	for (const key of ['variables', 'credentials', 'loginCredentials']) {
		const next = maskItemValues(value[key], () => true);
		if (next !== value[key]) {
			set(key, next);
		}
	}
	// CI-140: an AI Agent card's steps (tool arguments / results, thinking) and answer: token-like texts are masked
	if (typeof value.stopReason === 'string' && Array.isArray(value.trace)) {
		const trace = value.trace.map(t => {
			if (!isRecord(t)) {
				return t;
			}
			const args = typeof t.args === 'string' ? maskSecretsInTextForWeb(t.args) : t.args;
			const text = typeof t.text === 'string' ? maskSecretsInTextForWeb(t.text) : t.text;
			return args === t.args && text === t.text ? t : { ...t, args, text };
		});
		if (trace.some((t, i) => t !== (value.trace as unknown[])[i])) {
			set('trace', trace);
		}
		if (typeof value.output === 'string') {
			const output = maskSecretsInTextForWeb(value.output);
			if (output !== value.output) {
				set('output', output);
			}
		}
	}
	if (typeof value.shellEnv === 'string' && value.shellEnv) {
		const rows = parseShellEnvRows(value.shellEnv);
		if (rows.some(shouldHintCredential)) {
			set('shellEnv', formatShellEnvRows(rows.map(r => shouldHintCredential(r) ? { ...r, value: CREDENTIAL_MASK } : r), value.shellEnv));
		}
	}
	return copy ?? value;
}

/**
 * The card values of a ticket (`self_defined_data`: card title -> stored value, mostly text) as an AI tool may see
 * them: a value that is a JSON object (stored as text or as an object) gets {@link maskCardValueObjectForAi}; a JSON
 * value stored as text stays text. Values without secrets are returned unchanged.
 */
export function maskCardValuesForAi(values: Readonly<Record<string, unknown>>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [key, raw] of Object.entries(values)) {
		out[key] = isRecord(raw) ? maskCardValueObjectForAi(raw) : maskJsonTextForAi(raw);
	}
	return out;
}

/**
 * A value that may be a card's JSON object stored as text (e.g. an old / new value in the change history): masked like
 * {@link maskCardValueObjectForAi} when it is one, otherwise returned unchanged.
 */
export function maskJsonTextForAi<T>(raw: T): T | string {
	if (typeof raw !== 'string' || !raw.trim().startsWith('{')) {
		return raw;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return raw;
	}
	if (!isRecord(parsed)) {
		return raw;
	}
	const masked = maskCardValueObjectForAi(parsed);
	return masked === parsed ? raw : JSON.stringify(masked);
}

/**
 * ANYAG-0586 (UI-111): free text (a Work Log entry, a label, a tooltip) as AnyAgent Web may see it. Card values are
 * masked by their keys above; free text has no keys, so common token shapes are replaced with •••• instead: OpenAI-style
 * `sk-…`, Google OAuth `GOCSPX-…`, GitHub `ghp_…` / `github_pat_…`, Slack `xoxb-…`, AWS `AKIA…`, `Bearer <token>`, and
 * the value after `key=` / `token:` / `secret=` / `password=` (and similar names). Credential references
 * {{credential:…}} and {variables} are kept. Conservative: ordinary words and IDs stay as they are.
 */
const TOKEN_SHAPES: readonly RegExp[] = [
	/\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}/g,
	/\bGOCSPX-[A-Za-z0-9_-]{10,}/g,
	/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g,
	/\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
	/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
	/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g
];
const BEARER = /\b(Bearer|Basic)(\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
// (a value that is masked already ends at an escaped line break: in JSON text the next line must not go with it)
const NAMED_SECRET = /\b((?:[A-Za-z_-]*(?:api[-_]?key|apikey|token|secret|password|passwd|pwd|access[-_]?key|client[-_]?secret))\s*["']?\s*[=:]\s*["']?)(\u2022{4}(?=\\[nrt])|[^\s"'&,;<>]{4,})/gi;

export function maskSecretsInTextForWeb(text: string): string {
	if (!text) {
		return text;
	}
	let out = text;
	for (const re of TOKEN_SHAPES) {
		out = out.replace(re, CREDENTIAL_MASK);
	}
	out = out.replace(BEARER, (_m, kind: string, space: string) => `${kind}${space}${CREDENTIAL_MASK}`);
	out = out.replace(NAMED_SECRET, (m, name: string, value: string) => (value.startsWith('{') || value === CREDENTIAL_MASK ? m : `${name}${CREDENTIAL_MASK}`));
	return out;
}
