/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-34 Credentials (Settings → Credentials).
 *
 * A credential entry has a unique Title (e.g. "aimery.link API"), an optional note and one or more items. Each item
 * has a name, a kind (Username, Password, Token, API Key, Custom) and a value. Secret values live only in the app's
 * secret storage (`ISecretStorageService`, the same store the AI LLM Providers settings use for API keys); the entry
 * list itself (titles, item names, kinds and non-secret values such as a username) is profile storage.
 *
 * A component setting references an item with a visible text reference: `{{credential:Title/item}}`. It is stored
 * as is in the template / ticket / workflow file (never the value) and is resolved only while a component runs.
 */

import { Event } from '../../../../base/common/event.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

export type CredentialItemKind = 'username' | 'password' | 'token' | 'apiKey' | 'custom';

/** Display labels of the kinds (English UI). */
export const CREDENTIAL_KIND_LABELS: Readonly<Record<CredentialItemKind, string>> = {
	username: 'Username',
	password: 'Password',
	token: 'Token',
	apiKey: 'API Key',
	custom: 'Custom'
};

export const CREDENTIAL_KINDS: readonly CredentialItemKind[] = ['username', 'password', 'token', 'apiKey', 'custom'];

/** Text that replaces a credential value wherever it would be shown, logged or stored. */
export const CREDENTIAL_MASK = '••••';

/** Secrets shorter than this are not masked inside other text (masking "a" would garble every output). */
export const MIN_MASKED_SECRET_LENGTH = 4;

export interface ICredentialItem {
	readonly id: string;
	readonly name: string;
	readonly kind: CredentialItemKind;
	/** True: the value is in secret storage and shown masked. Password / Token / API Key always; Custom by choice. */
	readonly secret: boolean;
	/** The value of a NON-secret item (e.g. a username). Never set for a secret item. */
	readonly value?: string;
	/** Earlier names of the item: references written with an old name keep working after a rename. */
	readonly previousNames?: readonly string[];
}

export interface ICredentialEntry {
	readonly id: string;
	readonly title: string;
	readonly note?: string;
	readonly items: readonly ICredentialItem[];
	/** Earlier titles: references written with an old title keep working after a rename. */
	readonly previousTitles?: readonly string[];
	readonly createdAt: number;
	readonly updatedAt: number;
}

/** One item of {@link ICredentialEntryInput}. `value` undefined keeps the stored value (edit without retyping). */
export interface ICredentialItemInput {
	readonly id?: string;
	readonly name: string;
	readonly kind: CredentialItemKind;
	/** Only read for `custom` (default true); the other kinds decide it. */
	readonly secret?: boolean;
	readonly value?: string;
}

export interface ICredentialEntryInput {
	readonly title: string;
	readonly note?: string;
	readonly items: readonly ICredentialItemInput[];
}

/** Names only: what the AI tools and pickers may see. */
export interface ICredentialNameSummary {
	readonly title: string;
	readonly note?: string;
	readonly items: ReadonlyArray<{ readonly name: string; readonly kind: CredentialItemKind; readonly secret: boolean; readonly reference: string }>;
}

export interface ICredentialResolvedValue {
	readonly value: string;
	readonly secret: boolean;
}

export const ICredentialVaultService = createDecorator<ICredentialVaultService>('credentialVaultService');

export interface ICredentialVaultService {
	readonly _serviceBrand: undefined;
	/** Fires after any entry is added, changed or deleted (also when the signed-in account changes). */
	readonly onDidChange: Event<void>;
	/** All entries (metadata only: secret values are never part of an entry). */
	getEntries(): Promise<readonly ICredentialEntry[]>;
	/** Titles and item names only (for pickers and AI tools). */
	listNames(): Promise<readonly ICredentialNameSummary[]>;
	createEntry(input: ICredentialEntryInput): Promise<ICredentialEntry>;
	updateEntry(id: string, input: ICredentialEntryInput): Promise<ICredentialEntry>;
	deleteEntry(id: string): Promise<void>;
	/** The value of one item, for the "Show" toggle of Settings → Credentials only. */
	revealValue(entryId: string, itemId: string): Promise<string | undefined>;
	/** Resolves `Title/item` (current or earlier names). For the component runner only; never for AI tools. */
	resolveValue(title: string, item: string): Promise<ICredentialResolvedValue | undefined>;
}

// ---------------------------------------------------------------------------------------------------------------
// Kinds
// ---------------------------------------------------------------------------------------------------------------

export function isCredentialKind(value: unknown): value is CredentialItemKind {
	return typeof value === 'string' && (CREDENTIAL_KINDS as readonly string[]).includes(value);
}

/** Whether an item of this kind is a secret (Username: never; Custom: as chosen, default secret). */
export function isSecretKind(kind: CredentialItemKind, customSecret: boolean | undefined = true): boolean {
	if (kind === 'username') {
		return false;
	}
	if (kind === 'custom') {
		return customSecret !== false;
	}
	return true;
}

// ---------------------------------------------------------------------------------------------------------------
// References
// ---------------------------------------------------------------------------------------------------------------

export interface ICredentialRef {
	readonly title: string;
	readonly item: string;
	/** The reference as written. */
	readonly raw: string;
}

const REF_PREFIX = '{{credential:';
/** `{{credential:Title/item}}`: the title may contain `/` (the LAST `/` separates the item name). */
const CREDENTIAL_REF_SOURCE = '\\{\\{\\s*credential:\\s*([^{}]+?)\\s*\\/\\s*([^{}/]+?)\\s*\\}\\}';

function refPattern(): RegExp {
	return new RegExp(CREDENTIAL_REF_SOURCE, 'g');
}

/** The visible reference stored in a component setting, e.g. `{{credential:aimery.link API/token}}`. */
export function formatCredentialRef(title: string, item: string): string {
	return `${REF_PREFIX}${title.trim()}/${item.trim()}}}`;
}

/** Every credential reference in `text`, in order. */
export function parseCredentialRefs(text: string | undefined | null): ICredentialRef[] {
	if (!text || typeof text !== 'string' || !text.includes('credential:')) {
		return [];
	}
	const out: ICredentialRef[] = [];
	for (const m of text.matchAll(refPattern())) {
		out.push({ title: m[1].trim(), item: m[2].trim(), raw: m[0] });
	}
	return out;
}

/** The reference when `text` is exactly one reference (surrounding spaces allowed), else undefined. */
export function parseSingleCredentialRef(text: string | undefined | null): ICredentialRef | undefined {
	if (!text || typeof text !== 'string') {
		return undefined;
	}
	const trimmed = text.trim();
	const refs = parseCredentialRefs(trimmed);
	return refs.length === 1 && refs[0].raw === trimmed ? refs[0] : undefined;
}

export function containsCredentialRef(text: string | undefined | null): boolean {
	return parseCredentialRefs(text).length > 0;
}

/** Label shown instead of a reference: `Title > item`. */
export function credentialRefLabel(ref: Pick<ICredentialRef, 'title' | 'item'>): string {
	return `${ref.title} \u203A ${ref.item}`;
}

/**
 * True when a secret setting holds typed text: not empty, no `{variable}` and no credential reference. Such a value
 * still works (backward compatibility) but the editor warns "Stored as plain text — use a credential instead".
 */
export function isPlaintextSecretValue(value: unknown): boolean {
	if (typeof value !== 'string') {
		return false;
	}
	const v = value.trim();
	return v.length > 0 && !/\{[^{}]+\}/.test(v);
}

export function credentialNotFoundMessage(title: string, item: string): string {
	return `Credential '${title}/${item}' not found — open Settings → Credentials`;
}

export class CredentialNotFoundError extends Error {
	constructor(readonly title: string, readonly item: string) {
		super(credentialNotFoundMessage(title, item));
		this.name = 'CredentialNotFoundError';
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------------------------

/** Error text for a title, or undefined when it can be used. Titles are unique (ignoring case). */
export function validateCredentialTitle(title: string, otherTitles: readonly string[]): string | undefined {
	const t = (title || '').trim();
	if (!t) {
		return 'Title is required.';
	}
	if (/[{}]/.test(t)) {
		return 'Title cannot contain { or }.';
	}
	if (t.length > 120) {
		return 'Title is too long (max 120 characters).';
	}
	const lower = t.toLowerCase();
	if (otherTitles.some(o => o.trim().toLowerCase() === lower)) {
		return `A credential titled '${t}' already exists.`;
	}
	return undefined;
}

/** Error text for the items of an entry, or undefined. Names are unique within the entry (ignoring case). */
export function validateCredentialItems(items: readonly Pick<ICredentialItemInput, 'name' | 'kind'>[]): string | undefined {
	if (!items.length) {
		return 'Add at least one item.';
	}
	const seen = new Set<string>();
	for (const item of items) {
		const n = (item.name || '').trim();
		if (!n) {
			return 'Every item needs a name.';
		}
		if (/[{}/]/.test(n)) {
			return `Item name '${n}' cannot contain {, } or /.`;
		}
		if (!isCredentialKind(item.kind)) {
			return `Item '${n}' has an unknown kind.`;
		}
		const lower = n.toLowerCase();
		if (seen.has(lower)) {
			return `Item name '${n}' is used twice.`;
		}
		seen.add(lower);
	}
	return undefined;
}

/** The entry an AI tool / picker may see: names only. */
export function toNameSummary(entry: ICredentialEntry): ICredentialNameSummary {
	return {
		title: entry.title,
		...(entry.note ? { note: entry.note } : {}),
		items: entry.items.map(i => ({ name: i.name, kind: i.kind, secret: i.secret, reference: formatCredentialRef(entry.title, i.name) }))
	};
}

/**
 * Finds the entry and item for `Title/item`: current titles / names first, then earlier ones (renames). Case is
 * ignored when there is no exact match.
 */
export function findCredentialItem(entries: readonly ICredentialEntry[], title: string, item: string): { entry: ICredentialEntry; item: ICredentialItem } | undefined {
	const t = title.trim();
	const n = item.trim();
	const eq = (a: string, b: string, exact: boolean) => exact ? a === b : a.toLowerCase() === b.toLowerCase();
	for (const exact of [true, false]) {
		const entry = entries.find(e => eq(e.title, t, exact)) ?? entries.find(e => (e.previousTitles ?? []).some(p => eq(p, t, exact)));
		if (!entry) {
			continue;
		}
		const hit = entry.items.find(i => eq(i.name, n, exact)) ?? entry.items.find(i => (i.previousNames ?? []).some(p => eq(p, n, exact)));
		if (hit) {
			return { entry, item: hit };
		}
	}
	return undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Masking
// ---------------------------------------------------------------------------------------------------------------

/** Replaces every secret (and its URL-encoded form) in `text` with {@link CREDENTIAL_MASK}. Longest first. */
export function maskCredentialSecrets(text: string, secrets: readonly string[]): string {
	if (!text || !secrets.length) {
		return text;
	}
	const all = new Set<string>();
	for (const s of secrets) {
		if (s && s.length >= MIN_MASKED_SECRET_LENGTH) {
			all.add(s);
			const enc = encodeURIComponent(s);
			if (enc !== s) {
				all.add(enc);
			}
		}
	}
	let out = text;
	for (const s of [...all].sort((a, b) => b.length - a.length)) {
		out = out.split(s).join(CREDENTIAL_MASK);
	}
	return out;
}

/** {@link maskCredentialSecrets} on every string inside a JSON-like value (objects and arrays are copied). */
export function maskCredentialSecretsDeep<T>(value: T, secrets: readonly string[]): T {
	if (!secrets.length) {
		return value;
	}
	const walk = (v: unknown): unknown => {
		if (typeof v === 'string') {
			return maskCredentialSecrets(v, secrets);
		}
		if (Array.isArray(v)) {
			return v.map(walk);
		}
		if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
			const out: Record<string, unknown> = {};
			for (const [k, child] of Object.entries(v)) {
				out[k] = walk(child);
			}
			return out;
		}
		return v;
	};
	return walk(value) as T;
}

// ---------------------------------------------------------------------------------------------------------------
// Run-time resolution
// ---------------------------------------------------------------------------------------------------------------

export type CredentialLookup = (title: string, item: string) => Promise<ICredentialResolvedValue | undefined>;

const SENTINEL_PREFIX = '\u0000CREDREF';
const SENTINEL_PATTERN = /\u0000CREDREF(\d+)\u0000/g;

/**
 * Resolves credential references for ONE component run and remembers every secret value it handed out, so the
 * caller can mask them in whatever it shows, logs or stores. References are resolved only here, at execution time.
 */
export class CredentialRunResolver {

	private readonly _secrets = new Set<string>();

	constructor(private readonly lookup: CredentialLookup | undefined) { }

	/** Secret values handed out so far (never log these). */
	get secrets(): readonly string[] {
		return [...this._secrets];
	}

	/** Registers extra secret text (e.g. a derived `Basic` header value) for masking. */
	addSecret(value: string | undefined): void {
		if (value && value.length >= MIN_MASKED_SECRET_LENGTH) {
			this._secrets.add(value);
		}
	}

	/**
	 * Replaces the references in `text` with their values. `interpolate` (the runtime's `{variable}` interpolation)
	 * runs first with the references protected, so a value is never interpolated again; a reference that a variable
	 * brings in is resolved as well. Throws {@link CredentialNotFoundError} for a missing credential.
	 */
	async resolveText(text: string | undefined, interpolate?: (text: string) => string): Promise<string> {
		const source = text ?? '';
		const refs: ICredentialRef[] = [];
		const protect = (t: string) => t.replace(refPattern(), (raw, title: string, item: string) => {
			refs.push({ raw, title: title.trim(), item: item.trim() });
			return `${SENTINEL_PREFIX}${refs.length - 1}\u0000`;
		});
		let out = protect(source);
		if (interpolate) {
			out = protect(interpolate(out));
		}
		if (!refs.length) {
			return out;
		}
		const values: string[] = [];
		for (const ref of refs) {
			values.push(await this.resolveRef(ref));
		}
		return out.replace(SENTINEL_PATTERN, (_m, idx: string) => values[Number(idx)] ?? '');
	}

	private async resolveRef(ref: ICredentialRef): Promise<string> {
		const hit = this.lookup ? await this.lookup(ref.title, ref.item) : undefined;
		if (!hit) {
			throw new CredentialNotFoundError(ref.title, ref.item);
		}
		if (hit.secret) {
			this.addSecret(hit.value);
		}
		return hit.value;
	}

	mask(text: string): string {
		return maskCredentialSecrets(text, this.secrets);
	}

	maskDeep<T>(value: T): T {
		return maskCredentialSecretsDeep(value, this.secrets);
	}
}

/**
 * `[{key, value}]` credential pairs (browser component) with every credential reference in a value resolved. Other
 * entries are kept as they are. Throws {@link CredentialNotFoundError} for a missing credential.
 */
export async function resolveCredentialRefsInPairs(pairs: unknown, resolver: CredentialRunResolver): Promise<unknown[]> {
	if (!Array.isArray(pairs)) {
		return [];
	}
	const out: unknown[] = [];
	for (const pair of pairs) {
		if (pair && typeof pair === 'object' && typeof (pair as { value?: unknown }).value === 'string' && containsCredentialRef((pair as { value: string }).value)) {
			out.push({ ...pair, value: await resolver.resolveText((pair as { value: string }).value) });
		} else {
			out.push(pair);
		}
	}
	return out;
}

/**
 * CI-108: how an SSH target is shown: `(lock) Title > item @ host:port` when the user is a credential reference (the same
 * label as the picker; never the value), else `user@host:port`. `port` is optional.
 */
export function sshTargetLabel(user: string | undefined, host: string, port?: number | string): string {
	const u = (user || '').trim() || 'root';
	const ref = parseSingleCredentialRef(u);
	const where = port !== undefined && port !== '' ? `${host}:${port}` : host;
	return ref ? `\u{1F512} ${credentialRefLabel(ref)} @ ${where}` : `${u}@${where}`;
}
