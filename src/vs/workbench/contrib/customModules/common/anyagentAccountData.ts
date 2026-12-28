/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { normalizeAccountIdentifier } from '../../accountManagement/common/anyagentIdentity.js';

/**
 * CI-186: AnyAgent data belongs to the signed-in account, not to the computer.
 *
 * Every per-account store uses the helpers of this file; no store builds an account path or key on its own:
 * - files:        `<AnyAgent folder>/accounts/<account folder>/...` (see `getAnyAgentGlobalFolders` in anyagentGlobalPaths.ts);
 * - storage keys: `<base key>:acct:<accountKey>` ({@link accountStorageKey});
 * - secret keys:  `<base key>:acct:<accountKey>` ({@link accountSecretKey});
 * - folders in the app's globalStorage: `<folder>/<account folder>` ({@link accountFolderName}).
 *
 * `accountKey` is the first 16 hex characters of a SHA-256 of the normalized account (lower-case e-mail): stable, and
 * the e-mail cannot be read back from it. It stays the identity of the account in storage and secret keys.
 * CI-199 (ANYAG-0865): the account FOLDERS are named by the e-mail so a person can tell them apart:
 * `accounts/someone@example.com/` ({@link accountFolderNameOf}; only characters a file system refuses are replaced).
 * The folder of a window is known once the sign-in is confirmed; it is kept in APPLICATION storage
 * ({@link ANYAGENT_ACCOUNT_FOLDER_STORAGE_KEY}) for the next start. An account folder still named by its key (before
 * CI-199) is renamed by the account switch (anyagentAccountFolderMove.ts).
 *
 * Signed out, the key is {@link SIGNED_OUT_ACCOUNT}: a place nothing is shown from (and AnyAgent data writes are refused
 * while signed out, see anyagentIdentityService.ts).
 *
 * The account of a window is fixed for the window's life: when the signed-in account changes, the window reloads
 * (see anyagentAccountSwitch.contribution.ts). At startup the account of the last window is used until the sign-in is
 * confirmed ({@link ANYAGENT_ACCOUNT_CURRENT_STORAGE_KEY}).
 */

/** APPLICATION storage: the account key of the last confirmed sign-in ('' = signed out). Read at startup. */
export const ANYAGENT_ACCOUNT_CURRENT_STORAGE_KEY = 'anyagent.account.current';
/** The subfolder of the AnyAgent folder that holds one folder per account. */
export const ANYAGENT_ACCOUNTS_SUBFOLDER = 'accounts';
/** The account part of storage keys while nobody is signed in (nothing is shown from it). */
export const SIGNED_OUT_ACCOUNT = 'signed-out';
/** CI-199: the account folder while nobody is signed in (`accounts/not_signed_in`; was `accounts/signed-out`). Nothing is written there. */
export const NOT_SIGNED_IN_FOLDER = 'not_signed_in';
/** CI-199: before CI-199 the signed-out folder was named like the storage part. */
export const OLD_SIGNED_OUT_FOLDER = SIGNED_OUT_ACCOUNT;
/** CI-199: APPLICATION storage: `<accountKey>|<account folder name>` of the last confirmed sign-in. */
export const ANYAGENT_ACCOUNT_FOLDER_STORAGE_KEY = 'anyagent.account.currentFolder';
/** Test / power-user override of the AnyAgent folder (default `~/.anyagent`); wins over the setting. */
export const ANYAGENT_DATA_ROOT_ENV = 'ANYAGENT_DATA_ROOT';
/** The file in an account folder that marks it as created (no e-mail in it). */
export const ACCOUNT_MARKER_FILE = 'account.json';
/** The file in the AnyAgent folder that records that the data from before CI-186 was taken by one account. */
export const LEGACY_CLAIMED_FILE = 'legacy_claimed.json';

// ---------------------------------------------------------------- key derivation

const K = new Uint32Array([
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
	0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
	0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
	0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
	0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
	0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

/** SHA-256 of the UTF-8 bytes of `text`, as lower-case hex (synchronous; small inputs only). */
export function sha256Hex(text: string): string {
	const data = new TextEncoder().encode(text);
	const bitLen = data.length * 8;
	const total = Math.ceil((data.length + 9) / 64) * 64;
	const buf = new Uint8Array(total);
	buf.set(data);
	buf[data.length] = 0x80;
	const view = new DataView(buf.buffer);
	view.setUint32(total - 8, Math.floor(bitLen / 0x100000000));
	view.setUint32(total - 4, bitLen >>> 0);
	const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
	const w = new Uint32Array(64);
	const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
	for (let off = 0; off < total; off += 64) {
		for (let i = 0; i < 16; i++) {
			w[i] = view.getUint32(off + i * 4);
		}
		for (let i = 16; i < 64; i++) {
			const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
			const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
			w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
		}
		let [a, b, c, d, e, f, g, hh] = h;
		for (let i = 0; i < 64; i++) {
			const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
			const ch = (e & f) ^ (~e & g);
			const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
			const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
			const maj = (a & b) ^ (a & c) ^ (b & c);
			const t2 = (S0 + maj) >>> 0;
			hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
		}
		h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
		h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
	}
	return Array.from(h, x => x.toString(16).padStart(8, '0')).join('');
}

/**
 * The account key of a signed-in account: 16 hex characters from the normalized account (`Name (mail@x.com)`,
 * `google:Name (mail@x.com)` and `MAIL@x.com` give the same key). Undefined for an empty account.
 */
export function deriveAccountKey(account: string | undefined): string | undefined {
	const normalized = normalizeAccountIdentifier(account);
	if (!normalized) {
		return undefined;
	}
	return sha256Hex(`anyagent-account:v1:${normalized}`).slice(0, 16);
}

/**
 * CI-199: the folder name of an account: its e-mail in lower case (`someone@example.com`). '@' and '.' are allowed on
 * macOS, Windows and Linux and are kept; only characters a file system refuses (Windows: < > : " / \ | ? * and control
 * characters) become '_', a trailing dot or space is dropped, and a Windows device name (CON, NUL, COM1, ...) gets a
 * leading '_'. Undefined for an empty account.
 */
export function accountFolderNameOf(account: string | undefined): string | undefined {
	const normalized = normalizeAccountIdentifier(account);
	if (!normalized) {
		return undefined;
	}
	let name = normalized.toLowerCase().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').slice(0, 200).replace(/[. ]+$/, '');
	if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i.test(name)) {
		name = `_${name}`;
	}
	return name && name !== '.' && name !== '..' ? name : undefined;
}

/** True for a value {@link deriveAccountKey} can return. */
export function isAccountKey(value: string | undefined): value is string {
	return !!value && /^[0-9a-f]{16}$/.test(value);
}

// ---------------------------------------------------------------- the account of this window

interface ICurrentAccount {
	/** Undefined = signed out. */
	readonly key: string | undefined;
	/** CI-199: the account folder name (undefined: not known yet, the stored one or the key is used). */
	readonly folder?: string;
}

let current: ICurrentAccount | undefined;
let readBeforeSet = false;

/**
 * Sets the account of this window (the account switch logic and the identity service only). `undefined` = signed out.
 */
export function setCurrentAnyAgentAccount(key: string | undefined, folder?: string): void {
	current = { key: isAccountKey(key) ? key : undefined, ...(isAccountKey(key) && folder ? { folder } : {}) };
}

/** For unit tests: forget the account of this window (the next read loads it from storage again). */
export function resetCurrentAnyAgentAccountForTests(): void {
	current = undefined;
	readBeforeSet = false;
	folderReady = undefined;
}

/** True when a store already read the account before the identity service set it (then a change needs a reload). */
export function wasAnyAgentAccountReadBeforeSet(): boolean {
	return readBeforeSet;
}

/**
 * The account key of this window, or undefined when signed out. Before the identity service has decided, the account
 * of the last window (APPLICATION storage) is used.
 */
export function getCurrentAnyAgentAccountKey(storage?: Pick<IStorageService, 'get'>): string | undefined {
	if (!current) {
		readBeforeSet = true;
		const stored = storage?.get(ANYAGENT_ACCOUNT_CURRENT_STORAGE_KEY, StorageScope.APPLICATION);
		if (!storage) {
			return undefined; // not decided and nothing to read it from: signed out (not cached)
		}
		current = { key: isAccountKey(stored) ? stored : undefined };
	}
	return current.key;
}

/** The account part of storage and secret keys: the account key, or {@link SIGNED_OUT_ACCOUNT}. */
export function currentAccountPart(storage?: Pick<IStorageService, 'get'>): string {
	return getCurrentAnyAgentAccountKey(storage) ?? SIGNED_OUT_ACCOUNT;
}

/** CI-199: the folder name stored for `key` (`<key>|<folder>` in APPLICATION storage), if any. */
export function storedAccountFolder(storage: Pick<IStorageService, 'get'> | undefined, key: string): string | undefined {
	const raw = storage?.get(ANYAGENT_ACCOUNT_FOLDER_STORAGE_KEY, StorageScope.APPLICATION) ?? '';
	const bar = raw.indexOf('|');
	return bar > 0 && raw.slice(0, bar) === key && raw.slice(bar + 1) ? raw.slice(bar + 1) : undefined;
}

/**
 * CI-199: the account folder name of this window (`accounts/<this>/`, and the account's folder in the app's
 * globalStorage): the e-mail folder once known (set by the identity service, or stored at the last sign-in); before
 * CI-199 renamed the folder, the account key; signed out: {@link NOT_SIGNED_IN_FOLDER}.
 */
export function currentAccountFolderPart(storage?: Pick<IStorageService, 'get'>): string {
	const key = getCurrentAnyAgentAccountKey(storage);
	if (!key) {
		return NOT_SIGNED_IN_FOLDER;
	}
	return current?.folder ?? storedAccountFolder(storage, key) ?? key;
}

let folderReady: { readonly promise: Promise<void>; readonly resolve: () => void } | undefined;
function readyState(): { readonly promise: Promise<void>; readonly resolve: () => void } {
	if (!folderReady) {
		let resolve!: () => void;
		const promise = new Promise<void>(r => { resolve = r; });
		folderReady = { promise, resolve };
	}
	return folderReady;
}

/** CI-199: the account switch decided this window's account folder (renamed when needed; no reload follows). */
export function markAnyAgentAccountFolderReady(): void {
	readyState().resolve();
}

/** CI-199: resolves once the account folder of this window is final (moves of account data wait for it). */
export function whenAnyAgentAccountFolderReady(): Promise<void> {
	return readyState().promise;
}

/** `<base>:acct:<accountKey or signed-out>` for an explicit account part. */
export function storageKeyForAccount(base: string, accountPart: string): string {
	return `${base}:acct:${accountPart}`;
}

/** The storage key of `base` for the account of this window. */
export function accountStorageKey(base: string, storage?: Pick<IStorageService, 'get'>): string {
	return storageKeyForAccount(base, currentAccountPart(storage));
}

/** The secret storage key of `base` for the account of this window (same form as storage keys). */
export function accountSecretKey(base: string, storage?: Pick<IStorageService, 'get'>): string {
	return storageKeyForAccount(base, currentAccountPart(storage));
}

/**
 * The name of the account's own subfolder inside a shared app folder (e.g. globalStorage/agentCentralChatImages).
 * CI-199: the account folder name (the e-mail), like `accounts/<e-mail>/` (was `acct-<accountKey>`).
 */
export function accountFolderName(storage?: Pick<IStorageService, 'get'>): string {
	return currentAccountFolderPart(storage);
}

/** True when the window has a signed-in account (per-account data may be shown). */
export function hasCurrentAnyAgentAccount(storage?: Pick<IStorageService, 'get'>): boolean {
	return !!getCurrentAnyAgentAccountKey(storage);
}

// ---------------------------------------------------------------- which data is per account

/** Where a per-account storage value was kept before CI-186. */
export const enum LegacyKeyForm {
	/** One value for the whole computer under the base key itself (e.g. Agent Central chats). */
	Unscoped = 'unscoped',
	/** Already one value per e-mail: `<base>:<email>` (and `<base>:unauthenticated` while signed out). */
	PerEmail = 'perEmail'
}

export interface IPerAccountStorageKey {
	readonly base: string;
	readonly scope: StorageScope;
	readonly legacy: LegacyKeyForm;
	/** Plain words for the audit doc and logs. */
	readonly what: string;
}

/** Every per-account storage value (CI-186 audit). Stores read and write them through {@link accountStorageKey}. */
export const PER_ACCOUNT_STORAGE_KEYS: readonly IPerAccountStorageKey[] = [
	{ base: 'workspacesExplorer.savedWorkspaces', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.PerEmail, what: 'Managed Workspaces list' },
	{ base: 'workspacesExplorer.removedWorkspaces', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.PerEmail, what: 'workspaces removed from the list' },
	{ base: 'anyagent.workspacesExplorer.pinnedWorkspaces', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.Unscoped, what: 'pinned workspaces' },
	{ base: 'anyagent.entityPersistence.snapshots', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.PerEmail, what: 'ticket snapshots' },
	{ base: 'workflowsManager.savedWorkflows', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.PerEmail, what: 'saved workflows list' },
	{ base: 'workflowsManager.removedWorkflows', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.PerEmail, what: 'removed workflows list' },
	{ base: 'anyagent.subWorkflows.library', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.Unscoped, what: 'old sub-workflow library' },
	{ base: 'anyagent.workflow.latestSubWorkflowRuns.v1', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.Unscoped, what: 'latest sub-workflow runs' },
	{ base: 'anyagent.quickNotes.items', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.PerEmail, what: 'quick notes' },
	{ base: 'anyagent.quickNotes.defaultConversion', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.PerEmail, what: 'quick notes: remembered conversion' },
	{ base: 'anyagent.quickNotes.rememberPromptSuppressed', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.PerEmail, what: 'quick notes: "remember" question turned off' },
	{ base: 'anyagent.centeredChat.sessions.v1', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.Unscoped, what: 'Agent Central chats' },
	{ base: 'anyagent.centeredChat.deletedSessions.v1', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.Unscoped, what: 'Agent Central chats deleted lately (CI-240: no window brings them back)' },
	{ base: 'anyagent.centeredChat.activeSessionId.v1', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.Unscoped, what: 'open Agent Central chat' },
	{ base: 'anyagent.centeredChat.activeCredentialId', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.Unscoped, what: 'Agent Central chosen AI key' },
	{ base: 'anyagent.centeredChat.activeModelId', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.Unscoped, what: 'Agent Central chosen model' },
	{ base: 'workbench.agentsManager.credentials', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.PerEmail, what: 'AI keys (list; the keys themselves are secrets)' },
	{ base: 'workbench.agentsManager.defaultModel', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.PerEmail, what: 'default AI model' },
	{ base: 'workbench.agentsManager.speechModel', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.PerEmail, what: 'speech model' },
	{ base: 'anyagent.credentialVault.entries', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.PerEmail, what: 'credentials (list; values are secrets)' },
	{ base: 'workbench.voiceModels.models', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.Unscoped, what: 'voice models' },
	{ base: 'workbench.voiceModels.activeId', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.Unscoped, what: 'chosen voice model' },
	{ base: 'workbench.voiceModels.removedBuiltIns', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.Unscoped, what: 'removed built-in voice models' },
	{ base: 'customModules.categories', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.Unscoped, what: 'template categories' },
	{ base: 'anyagent.globalEntityTypePath', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.Unscoped, what: 'own templates folder setting' },
	{ base: 'anyagent.globalEntityComponentPath', scope: StorageScope.PROFILE, legacy: LegacyKeyForm.Unscoped, what: 'own components folder setting' },
];

/** Every per-account secret (CI-186 audit). `prefix` secrets are `<prefix>:<who>:<rest>` before CI-186. */
export const PER_ACCOUNT_SECRETS: readonly { readonly base: string; readonly legacy: LegacyKeyForm; readonly what: string }[] = [
	{ base: 'credential', legacy: LegacyKeyForm.PerEmail, what: 'AI keys' },
	{ base: 'anyagent.credentialVault', legacy: LegacyKeyForm.PerEmail, what: 'credential values' },
	{ base: 'anyagentWeb.deviceToken', legacy: LegacyKeyForm.Unscoped, what: 'AnyAgent Web device token (pairing)' },
];

/**
 * File subfolders of the AnyAgent folder that are per account (shared by everybody before CI-186). `logs` = SQL Change
 * Log. Not here: `workspace_requests` stays the computer's drop box for scripts (handled requests are recorded per
 * account), `extensions` / `argv.json` belong to the app.
 */
export const PER_ACCOUNT_SUBFOLDERS: readonly string[] = [
	'run_history', 'workflow_history', 'workflows', 'market', 'memory', 'entity_type',
	'entity_component', 'entity_type_history', 'diagrams', 'logs'
];

/**
 * For a pre-CI-186 per-e-mail key `<base>:<who>` (or secret `<base>:<who>:<rest>`): the `<who>` part as written and
 * the rest (`''` for storage keys). Recognised `<who>` forms: `mail@x.com`, `Name (mail@x.com)`,
 * `google:Name (mail@x.com)`, `unauthenticated`. Undefined when `key` is not a per-e-mail key of `base`.
 */
export function splitPerEmailKey(key: string, base: string): { who: string; rest: string } | undefined {
	if (!key.startsWith(base + ':')) {
		return undefined;
	}
	const tail = key.slice(base.length + 1);
	if (tail.startsWith('acct:')) {
		return undefined; // already a CI-186 key
	}
	const paren = /^([^()]*\([^()]+\))(?::(.*))?$/s.exec(tail);
	if (paren) {
		return { who: paren[1], rest: paren[2] ?? '' };
	}
	const colon = tail.indexOf(':');
	return colon < 0 ? { who: tail, rest: '' } : { who: tail.slice(0, colon), rest: tail.slice(colon + 1) };
}

/** True when the `<who>` of a per-e-mail key names the given (normalized) account. */
export function perEmailWhoIs(who: string, normalizedAccount: string): boolean {
	return !!normalizedAccount && normalizeAccountIdentifier(who) === normalizedAccount;
}

/** True when the `<who>` of a per-e-mail key is the signed-out value of the old app (legacy, owned by nobody). */
export function perEmailWhoIsSignedOut(who: string): boolean {
	return who === 'unauthenticated' || who === '';
}
