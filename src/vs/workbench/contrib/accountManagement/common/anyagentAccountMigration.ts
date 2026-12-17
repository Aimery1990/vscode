/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { parseSavedSessions } from '../../centeredChat/common/agentCentralSessions.js';
import { ACCOUNT_MARKER_FILE, ANYAGENT_ACCOUNTS_SUBFOLDER, LEGACY_CLAIMED_FILE, LegacyKeyForm, PER_ACCOUNT_SECRETS, PER_ACCOUNT_STORAGE_KEYS, PER_ACCOUNT_SUBFOLDERS, perEmailWhoIs, perEmailWhoIsSignedOut, splitPerEmailKey, storageKeyForAccount } from '../../customModules/common/anyagentAccountData.js';
import { parseRunHistoryIndex, RUN_HISTORY_FOLDER_NAME, RUN_HISTORY_INDEX_FILE_NAME } from '../../workflowsManager/common/ticketRunHistory.js';

/**
 * CI-186: moving to per-account data without losing or leaking anything.
 *
 * - Data from before accounts were separated ("legacy": the files directly in the AnyAgent folder, the storage values
 *   kept for the whole computer or for "unauthenticated") is never given to whoever signs in. The first account that
 *   starts without its own folder while legacy data exists is asked whether the data is theirs. Yes: it is COPIED into
 *   that account (temp folder, then rename) and marked as claimed; the original files stay where they were as a backup.
 *   No: the account starts empty and the next new account is asked.
 * - Values already kept per e-mail (`<key>:<email>`) are that account's own: they are copied to the account key without
 *   asking ({@link migrateOwnPerEmailData}).
 * Everything here only copies; nothing is moved or deleted except this code's own temp folder.
 */

/** The secret storage functions used here (only the keys are listed; values are never logged). */
export interface IAccountSecretStore {
	get(key: string): Promise<string | undefined>;
	set(key: string, value: string): Promise<void>;
	keys?(): Promise<string[]>;
}

/** The storage functions used here. */
export type IAccountStorage = Pick<IStorageService, 'get' | 'store' | 'keys'>;

export interface ILegacyDataSummary {
	/** Some legacy data exists (files or storage values). */
	readonly hasLegacy: boolean;
	/** An account already took it (legacy_claimed.json exists). */
	readonly claimed: boolean;
	readonly workspaces: number;
	readonly runs: number;
	readonly chats: number;
	/** The legacy subfolders that hold something. */
	readonly folders: readonly string[];
	/** The legacy storage values that hold something. */
	readonly storageKeys: readonly { readonly key: string; readonly scope: StorageScope; readonly base: string }[];
}

/** What to do for an account at sign-in. */
export type AccountStartDecision = 'ready' | 'ask' | 'startEmpty';

export function accountFolder(base: URI, accountKey: string): URI {
	return URI.joinPath(base, ANYAGENT_ACCOUNTS_SUBFOLDER, accountKey);
}

/** `ready`: the account folder exists (decided before). `ask`: unclaimed legacy data exists. `startEmpty`: otherwise. */
export function decideAccountStart(accountDecided: boolean, legacy: Pick<ILegacyDataSummary, 'hasLegacy' | 'claimed'>): AccountStartDecision {
	if (accountDecided) {
		return 'ready';
	}
	return legacy.hasLegacy && !legacy.claimed ? 'ask' : 'startEmpty';
}

/** The question shown to a new account when unclaimed legacy data exists (plain words, counts included). */
export function legacyQuestionText(s: Pick<ILegacyDataSummary, 'workspaces' | 'runs' | 'chats'>): string {
	const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
	return `This computer has AnyAgent data from before accounts were separated (${n(s.workspaces, 'workspace', 'workspaces')}, ${n(s.runs, 'run', 'runs')}, ${n(s.chats, 'chat', 'chats')}). Is it yours?`;
}

/** The storage key that held a per-account value before CI-186 for nobody in particular. */
function legacyStorageKey(def: { base: string; legacy: LegacyKeyForm }): string {
	return def.legacy === LegacyKeyForm.Unscoped ? def.base : `${def.base}:unauthenticated`;
}

function hasValue(raw: string | undefined): raw is string {
	const t = raw?.trim();
	return !!t && t !== '[]' && t !== '{}' && t !== 'null';
}

async function readText(fileService: IFileService, uri: URI): Promise<string | undefined> {
	try {
		return (await fileService.readFile(uri)).value.toString();
	} catch {
		return undefined;
	}
}

/** True once the account's folder was set up (claimed, declined or started empty). */
export async function isAccountDecided(fileService: IFileService, base: URI, accountKey: string): Promise<boolean> {
	return fileService.exists(URI.joinPath(accountFolder(base, accountKey), ACCOUNT_MARKER_FILE));
}

/** Looks at the legacy data (read only). */
export async function inspectLegacyData(fileService: IFileService, storage: Pick<IStorageService, 'get'>, base: URI): Promise<ILegacyDataSummary> {
	const folders: string[] = [];
	for (const sub of PER_ACCOUNT_SUBFOLDERS) {
		try {
			const stat = await fileService.resolve(URI.joinPath(base, sub));
			if (stat.isDirectory && (stat.children?.length ?? 0) > 0) {
				folders.push(sub);
			}
		} catch {
			// missing
		}
	}
	const storageKeys: { key: string; scope: StorageScope; base: string }[] = [];
	for (const def of PER_ACCOUNT_STORAGE_KEYS) {
		const key = legacyStorageKey(def);
		if (hasValue(storage.get(key, def.scope))) {
			storageKeys.push({ key, scope: def.scope, base: def.base });
		}
	}
	const runs = folders.includes(RUN_HISTORY_FOLDER_NAME)
		? parseRunHistoryIndex(await readText(fileService, URI.joinPath(base, RUN_HISTORY_FOLDER_NAME, RUN_HISTORY_INDEX_FILE_NAME))).runs.length
		: 0;
	const chats = parseSavedSessions(storage.get('anyagent.centeredChat.sessions.v1', StorageScope.PROFILE)).length;
	let workspaces = 0;
	try {
		const list = JSON.parse(storage.get('workspacesExplorer.savedWorkspaces:unauthenticated', StorageScope.PROFILE) || '[]');
		workspaces = Array.isArray(list) ? list.length : 0;
	} catch {
		workspaces = 0;
	}
	const claimed = await fileService.exists(URI.joinPath(base, LEGACY_CLAIMED_FILE));
	return { hasLegacy: folders.length > 0 || storageKeys.length > 0, claimed, workspaces, runs, chats, folders, storageKeys };
}

async function writeMarker(fileService: IFileService, base: URI, accountKey: string, legacy: 'claimed' | 'declined' | 'none', now: Date): Promise<void> {
	const marker = URI.joinPath(accountFolder(base, accountKey), ACCOUNT_MARKER_FILE);
	if (await fileService.exists(marker)) {
		return;
	}
	await fileService.writeFile(marker, VSBuffer.fromString(JSON.stringify({ version: 1, createdAt: now.toISOString(), legacyData: legacy }, undefined, '\t') + '\n'));
}

/** The account starts empty (No, or no unclaimed legacy data). The legacy data is not touched. */
export async function startAccountEmpty(fileService: IFileService, base: URI, accountKey: string, legacy: 'declined' | 'none', now = new Date()): Promise<void> {
	await writeMarker(fileService, base, accountKey, legacy, now);
}

export interface IClaimResult {
	readonly copiedFolders: string[];
	/** Subfolders the account already had (kept as they were, the legacy copy was not put there). */
	readonly skippedFolders: string[];
	readonly copiedKeys: number;
	readonly copiedSecrets: number;
	/** Where the original files stay (the AnyAgent folder). */
	readonly backupFolder: URI;
}

/**
 * Yes, it's mine: COPIES the legacy data into the account (files: to a temp folder first, then renamed into place;
 * storage values and secrets: only where the account has none yet), then writes the account marker and
 * legacy_claimed.json. Never deletes or changes legacy data. Running it again does nothing new.
 */
export async function claimLegacyData(fileService: IFileService, storage: IAccountStorage, secrets: IAccountSecretStore | undefined, base: URI, accountKey: string, now = new Date(), chatImagesRoot?: URI): Promise<IClaimResult> {
	const legacy = await inspectLegacyData(fileService, storage, base);
	const target = accountFolder(base, accountKey);
	const copiedFolders: string[] = [];
	const skippedFolders: string[] = [];
	let copiedKeys = 0;
	let copiedSecrets = 0;
	if (legacy.claimed) {
		return { copiedFolders, skippedFolders, copiedKeys, copiedSecrets, backupFolder: base };
	}
	const temp = URI.joinPath(base, ANYAGENT_ACCOUNTS_SUBFOLDER, `.claim-${accountKey}-${now.getTime()}`);
	try {
		for (const sub of legacy.folders) {
			const dest = URI.joinPath(target, sub);
			if (await fileService.exists(dest)) {
				skippedFolders.push(sub);
				continue;
			}
			await fileService.copy(URI.joinPath(base, sub), URI.joinPath(temp, sub), false);
			await fileService.move(URI.joinPath(temp, sub), dest, false);
			copiedFolders.push(sub);
		}
	} finally {
		if (await fileService.exists(temp)) {
			await fileService.del(temp, { recursive: true }); // only this code's own temp copy
		}
	}
	if (chatImagesRoot) {
		// the image folders of the earlier chats (`<chatImagesRoot>/<chat id>/`) go with the chats: copied into the account's own folder
		const own = URI.joinPath(chatImagesRoot, `acct-${accountKey}`);
		let children: { name: string; resource: URI; isDirectory: boolean }[] = [];
		try {
			children = (await fileService.resolve(chatImagesRoot)).children ?? [];
		} catch {
			children = [];
		}
		for (const child of children) {
			if (!child.isDirectory || child.name.startsWith('acct-') || await fileService.exists(URI.joinPath(own, child.name))) {
				continue;
			}
			await fileService.copy(child.resource, URI.joinPath(own, child.name), false);
		}
	}
	for (const item of legacy.storageKeys) {
		const def = PER_ACCOUNT_STORAGE_KEYS.find(d => d.base === item.base)!;
		const dest = storageKeyForAccount(def.base, accountKey);
		const value = storage.get(item.key, item.scope);
		if (hasValue(value) && !hasValue(storage.get(dest, def.scope))) {
			storage.store(dest, value, def.scope, StorageTarget.USER);
			copiedKeys++;
		}
	}
	if (secrets) {
		const all = secrets.keys ? await secrets.keys() : [];
		for (const def of PER_ACCOUNT_SECRETS) {
			if (def.legacy === LegacyKeyForm.Unscoped) {
				const value = await secrets.get(def.base);
				const dest = storageKeyForAccount(def.base, accountKey);
				if (value && !(await secrets.get(dest))) {
					await secrets.set(dest, value);
					copiedSecrets++;
				}
				continue;
			}
			for (const key of all) {
				const parts = splitPerEmailKey(key, def.base);
				if (!parts || !parts.rest || !perEmailWhoIsSignedOut(parts.who)) {
					continue;
				}
				const dest = `${storageKeyForAccount(def.base, accountKey)}:${parts.rest}`;
				const value = await secrets.get(key);
				if (value && !(await secrets.get(dest))) {
					await secrets.set(dest, value);
					copiedSecrets++;
				}
			}
		}
	}
	await writeMarker(fileService, base, accountKey, 'claimed', now);
	await fileService.writeFile(URI.joinPath(base, LEGACY_CLAIMED_FILE), VSBuffer.fromString(JSON.stringify({
		version: 1,
		claimedAt: now.toISOString(),
		account: accountKey,
		note: 'The AnyAgent data from before accounts were separated was copied into accounts/<account>/. The original files here are kept as a backup and are no longer used.'
	}, undefined, '\t') + '\n'));
	return { copiedFolders, skippedFolders, copiedKeys, copiedSecrets, backupFolder: base };
}

/**
 * The values the old app already kept for this e-mail (`<key>:<email>`, `<key>:Name (<email>)`, ...) are this account's:
 * copies each one to the account key when the account has none yet. Returns how many values were copied.
 */
export async function migrateOwnPerEmailData(storage: IAccountStorage, secrets: IAccountSecretStore | undefined, normalizedEmail: string, accountKey: string): Promise<number> {
	if (!normalizedEmail) {
		return 0;
	}
	let copied = 0;
	for (const def of PER_ACCOUNT_STORAGE_KEYS) {
		if (def.legacy !== LegacyKeyForm.PerEmail) {
			continue;
		}
		const dest = storageKeyForAccount(def.base, accountKey);
		if (hasValue(storage.get(dest, def.scope))) {
			continue;
		}
		const exact = `${def.base}:${normalizedEmail}`;
		let value = storage.get(exact, def.scope);
		if (!hasValue(value)) {
			const keys = [...storage.keys(def.scope, StorageTarget.USER), ...storage.keys(def.scope, StorageTarget.MACHINE)];
			const match = keys.find(k => {
				const parts = splitPerEmailKey(k, def.base);
				return !!parts && !parts.rest && perEmailWhoIs(parts.who, normalizedEmail);
			});
			value = match ? storage.get(match, def.scope) : undefined;
		}
		if (hasValue(value)) {
			storage.store(dest, value, def.scope, StorageTarget.USER);
			copied++;
		}
	}
	if (secrets?.keys) {
		const all = await secrets.keys();
		for (const def of PER_ACCOUNT_SECRETS) {
			if (def.legacy !== LegacyKeyForm.PerEmail) {
				continue;
			}
			for (const key of all) {
				const parts = splitPerEmailKey(key, def.base);
				if (!parts || !parts.rest || !perEmailWhoIs(parts.who, normalizedEmail)) {
					continue;
				}
				const dest = `${storageKeyForAccount(def.base, accountKey)}:${parts.rest}`;
				if (await secrets.get(dest)) {
					continue;
				}
				const value = await secrets.get(key);
				if (value) {
					await secrets.set(dest, value);
					copied++;
				}
			}
		}
	}
	return copied;
}
