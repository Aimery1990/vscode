/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { parseSavedSessions } from '../../centeredChat/common/agentCentralSessions.js';
import { ACCOUNT_MARKER_FILE, ANYAGENT_ACCOUNTS_SUBFOLDER, deriveAccountKey, isAccountKey, LEGACY_CLAIMED_FILE, LegacyKeyForm, PER_ACCOUNT_SECRETS, PER_ACCOUNT_STORAGE_KEYS, PER_ACCOUNT_SUBFOLDERS, perEmailWhoIs, perEmailWhoIsSignedOut, splitPerEmailKey, storageKeyForAccount } from '../../customModules/common/anyagentAccountData.js';
import { findDeletedGlobalTemplate, readDeletedGlobalTemplates } from '../../customModules/common/deletedTemplates.js';
import { formatRunHistoryIndex, parseRunHistoryIndex, RUN_HISTORY_FOLDER_NAME, RUN_HISTORY_INDEX_FILE_NAME } from '../../workflowsManager/common/ticketRunHistory.js';
import { isUnknownOwner, readOwnerAccount } from './anyagentIdentity.js';

/**
 * CI-186 / CI-187: moving to per-account data without losing or leaking anything, and WITHOUT asking anybody.
 *
 * - Values the old app already kept per e-mail (`<key>:<email>`, secrets `credential:<email>:<id>`, ...) are that
 *   account's own: copied to the account key when it signs in ({@link migrateOwnPerEmailData}).
 * - Data from before accounts were separated that names no owner ("legacy": the files directly in the AnyAgent folder,
 *   the storage values kept for the whole computer or for "unauthenticated") goes to the account the old app's own data
 *   names as its owner ({@link collectLegacyEvidence}, {@link decideLegacyOwner}): exactly one account named -> that
 *   account; several -> the account the old app was last signed in as, if known; none -> nobody (it stays unassigned and
 *   is shown to nobody). The decision is made once per computer and written to legacy_owner.json (account keys and
 *   counts only, no e-mails). The owner's copy happens silently when it signs in ({@link startAccount}); any other
 *   account starts empty. No question is ever asked (2026-12-17: a user must never decide whether somebody else's data
 *   becomes theirs).
 * Everything here only copies; nothing is moved or deleted except this code's own temp folder; files the account
 * already has are never replaced (the run history index is merged: the account's runs plus the earlier ones).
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

/** `accounts/<folder>` (CI-199: the folder is named by the e-mail; before, by the account key). */
export function accountFolder(base: URI, folder: string): URI {
	return URI.joinPath(base, ANYAGENT_ACCOUNTS_SUBFOLDER, folder);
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

// ---------------------------------------------------------------- who owns the earlier data (CI-187)

/** The version of the ownership rule; accounts evaluated under an older rule are evaluated again once. */
export const LEGACY_EVALUATION_VERSION = 2;
/** The file in the AnyAgent folder with the one decision about the earlier data (account keys and counts only). */
export const LEGACY_OWNER_FILE = 'legacy_owner.json';
/** APPLICATION storage key written by the account switch: the account key of the last confirmed sign-in. */
const LAST_WINDOW_ACCOUNT_KEY = 'anyagent.account.current';
const AUTH_PROVIDERS = ['google', 'github', 'microsoft', 'apple'];

/** What the earlier data says about one account (counts only). */
export interface IAccountEvidence {
	/** Per-e-mail storage values of this account (`<key>:<email>`). */
	storageValues: number;
	/** Per-e-mail secrets of this account (`credential:<email>:<id>`, ...). */
	secrets: number;
	/** Workspaces used by the earlier data (listed or run) whose Owner Account is this account. */
	workspaces: number;
}

export interface ILegacyEvidence {
	/** Account key -> what names it. Only accounts named by the old app's data. */
	readonly accounts: { readonly [accountKey: string]: IAccountEvidence };
	/** The account the app was last signed in as, if it is known. */
	readonly lastAccount?: { readonly key: string; readonly source: 'authUsage' | 'lastWindow' };
}

export type LegacyOwnerReason = 'alreadyClaimed' | 'oneAccount' | 'lastSignedIn' | 'severalAccounts' | 'noEvidence' | 'noLegacyData';

export interface ILegacyOwnerDecision {
	readonly version: number;
	readonly decidedAt: string;
	/** The owner's account key; undefined = unassigned (shown to nobody). */
	readonly owner?: string;
	readonly reason: LegacyOwnerReason;
	readonly evidence: ILegacyEvidence;
	/** What the earlier data holds (counts). */
	readonly legacy: { readonly folders: readonly string[]; readonly values: number; readonly workspaces: number; readonly runs: number; readonly chats: number };
}

/** Plain words for a decision (logs and account.json). Account keys only. */
export function describeLegacyDecision(d: Pick<ILegacyOwnerDecision, 'owner' | 'reason' | 'evidence'>): string {
	const named = Object.keys(d.evidence.accounts);
	switch (d.reason) {
		case 'alreadyClaimed': return `already taken by account ${d.owner}`;
		case 'oneAccount': return `the earlier data names one account (${d.owner}): it is that account's`;
		case 'lastSignedIn': return `the earlier data names ${named.length} accounts (${named.join(', ')}); it goes to the account the app was last signed in as (${d.owner})`;
		case 'severalAccounts': return `the earlier data names ${named.length} accounts (${named.join(', ')}) and the last signed-in account is not known: it stays unassigned and is shown to nobody`;
		case 'noEvidence': return 'nothing in the earlier data names its owner: it stays unassigned and is shown to nobody';
		case 'noLegacyData': return 'there is no earlier data';
	}
}

function bump(map: { [k: string]: IAccountEvidence }, account: string | undefined, field: keyof IAccountEvidence): void {
	const key = deriveAccountKey(account);
	if (!key) {
		return;
	}
	map[key] ??= { storageValues: 0, secrets: 0, workspaces: 0 };
	map[key][field]++;
}

/** The workspace folders the earlier data used: its "unauthenticated" list and the workspaces of its runs (at most 100). */
async function legacyWorkspaceFolders(fileService: IFileService, storage: Pick<IStorageService, 'get'>, base: URI): Promise<URI[]> {
	const found = new Map<string, URI>();
	const add = (raw: unknown) => {
		if (typeof raw !== 'string' || !raw || found.size >= 100) {
			return;
		}
		try {
			const uri = URI.parse(raw);
			if (uri.scheme === 'file') {
				found.set(uri.path.replace(/\/+$/, ''), uri);
			}
		} catch {
			// not a URI
		}
	};
	try {
		const list = JSON.parse(storage.get('workspacesExplorer.savedWorkspaces:unauthenticated', StorageScope.PROFILE) || '[]');
		(Array.isArray(list) ? list : []).forEach(add);
	} catch {
		// broken list
	}
	for (const run of parseRunHistoryIndex(await readText(fileService, URI.joinPath(base, RUN_HISTORY_FOLDER_NAME, RUN_HISTORY_INDEX_FILE_NAME))).runs) {
		add(run.workspace);
	}
	return [...found.values()];
}

/**
 * Reads every piece of ownership evidence the old app left (read only):
 * - per-e-mail storage values (`<key>:<email>`, `<key>:google:Name (<email>)`) of the per-account stores;
 * - per-e-mail secrets (`credential:<email>:<id>`, `anyagent.credentialVault:<email>:...`);
 * - the `Owner Account` of the workspaces the earlier data used (its workspace list and its runs);
 * - the account the app was last signed in as: the newest authentication usage record (`<provider>-<account>-usages`),
 *   else the account of the last window (`anyagent.account.current`).
 * Run records only say who ran (User / AI Agent / Workflow), never which account, so they are not evidence.
 */
export async function collectLegacyEvidence(fileService: IFileService, storage: IAccountStorage, secrets: IAccountSecretStore | undefined, base: URI): Promise<ILegacyEvidence> {
	const accounts: { [k: string]: IAccountEvidence } = {};
	for (const def of PER_ACCOUNT_STORAGE_KEYS) {
		if (def.legacy !== LegacyKeyForm.PerEmail) {
			continue;
		}
		for (const key of new Set([...storage.keys(def.scope, StorageTarget.USER), ...storage.keys(def.scope, StorageTarget.MACHINE)])) {
			const parts = splitPerEmailKey(key, def.base);
			if (parts && !parts.rest && !perEmailWhoIsSignedOut(parts.who) && hasValue(storage.get(key, def.scope))) {
				bump(accounts, parts.who, 'storageValues');
			}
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
				if (parts && parts.rest && !perEmailWhoIsSignedOut(parts.who)) {
					bump(accounts, parts.who, 'secrets');
				}
			}
		}
	}
	for (const folder of await legacyWorkspaceFolders(fileService, storage, base)) {
		for (const segments of [['.agents', 'ticket.md'], ['ticket.md']]) {
			const owner = readOwnerAccount((await readText(fileService, URI.joinPath(folder, ...segments))) ?? '');
			if (owner) {
				if (!isUnknownOwner(owner)) {
					bump(accounts, owner, 'workspaces');
				}
				break;
			}
		}
	}
	let lastAccount: ILegacyEvidence['lastAccount'];
	let newest = -1;
	const appKeys = new Set([...storage.keys(StorageScope.APPLICATION, StorageTarget.USER), ...storage.keys(StorageScope.APPLICATION, StorageTarget.MACHINE)]);
	for (const key of appKeys) {
		const m = /^([a-z]+)-(.+)-usages$/.exec(key);
		if (!m || !AUTH_PROVIDERS.includes(m[1]) || m[2].endsWith('-mcpserver')) {
			continue;
		}
		let usages: unknown;
		try {
			usages = JSON.parse(storage.get(key, StorageScope.APPLICATION) || '[]');
		} catch {
			continue;
		}
		const last = Math.max(-1, ...(Array.isArray(usages) ? usages : []).map(u => typeof u?.lastUsed === 'number' ? u.lastUsed : -1));
		const accountKey = deriveAccountKey(m[2]);
		if (accountKey && last > newest) {
			newest = last;
			lastAccount = { key: accountKey, source: 'authUsage' };
		}
	}
	if (!lastAccount) {
		const stored = storage.get(LAST_WINDOW_ACCOUNT_KEY, StorageScope.APPLICATION);
		if (isAccountKey(stored)) {
			lastAccount = { key: stored, source: 'lastWindow' };
		}
	}
	return { accounts, lastAccount };
}

/**
 * The rule (pure): already claimed -> that account; no earlier data -> nothing to do; one account named -> it; several
 * -> the last signed-in account when it is one of them; otherwise (several without a known last account, or none
 * named at all) -> unassigned. Never "whoever signs in first".
 */
export function decideLegacyOwner(evidence: ILegacyEvidence, hasLegacy: boolean, claimedBy?: string): { owner?: string; reason: LegacyOwnerReason } {
	if (claimedBy) {
		return { owner: claimedBy, reason: 'alreadyClaimed' };
	}
	if (!hasLegacy) {
		return { reason: 'noLegacyData' };
	}
	const named = Object.keys(evidence.accounts);
	if (named.length === 1) {
		return { owner: named[0], reason: 'oneAccount' };
	}
	if (named.length > 1) {
		return evidence.lastAccount && named.includes(evidence.lastAccount.key) ? { owner: evidence.lastAccount.key, reason: 'lastSignedIn' } : { reason: 'severalAccounts' };
	}
	return { reason: 'noEvidence' };
}

async function readJson<T>(fileService: IFileService, uri: URI): Promise<T | undefined> {
	try {
		return JSON.parse((await fileService.readFile(uri)).value.toString()) as T;
	} catch {
		return undefined;
	}
}

async function writeJson(fileService: IFileService, uri: URI, value: unknown): Promise<void> {
	await fileService.writeFile(uri, VSBuffer.fromString(JSON.stringify(value, undefined, '\t') + '\n'));
}

/**
 * The one decision about the earlier data of this computer: read from legacy_owner.json when it was made under the
 * current rule, else made now from the evidence and written there. `fresh` is true when it was made now.
 */
export async function readOrDecideLegacyOwner(fileService: IFileService, storage: IAccountStorage, secrets: IAccountSecretStore | undefined, base: URI, legacy: ILegacyDataSummary, now = new Date()): Promise<{ decision: ILegacyOwnerDecision; fresh: boolean }> {
	const file = URI.joinPath(base, LEGACY_OWNER_FILE);
	const claimedBy = (await readJson<{ account?: string }>(fileService, URI.joinPath(base, LEGACY_CLAIMED_FILE)))?.account;
	const stored = await readJson<ILegacyOwnerDecision>(fileService, file);
	if (stored && stored.version >= LEGACY_EVALUATION_VERSION && (!claimedBy || stored.owner === claimedBy)) {
		return { decision: stored, fresh: false };
	}
	const evidence = await collectLegacyEvidence(fileService, storage, secrets, base);
	const rule = decideLegacyOwner(evidence, legacy.hasLegacy, isAccountKey(claimedBy) ? claimedBy : undefined);
	const decision: ILegacyOwnerDecision = {
		version: LEGACY_EVALUATION_VERSION,
		decidedAt: now.toISOString(),
		...rule,
		evidence,
		legacy: { folders: legacy.folders, values: legacy.storageKeys.length, workspaces: legacy.workspaces, runs: legacy.runs, chats: legacy.chats }
	};
	if (legacy.hasLegacy || claimedBy) {
		await writeJson(fileService, file, { ...decision, note: describeLegacyDecision(decision) });
	}
	return { decision, fresh: true };
}

interface IAccountMarker {
	version?: number;
	createdAt?: string;
	legacyData?: 'claimed' | 'declined' | 'none' | 'notOwner';
	legacyEvaluation?: number;
	legacyDecision?: { owner?: string; reason: LegacyOwnerReason; note: string };
	/** CI-227: the one-time repair of the earlier templates was done (or not needed: the claim copied file by file). */
	legacyTemplatesRepair?: ILegacyTemplatesRepairRecord;
}

interface ILegacyTemplatesRepairRecord {
	readonly version: number;
	readonly at: string;
	readonly copied: number;
	readonly keptExisting: number;
	readonly skippedDeleted: number;
	readonly note?: string;
}

/** CI-227: version of the one-time repair of earlier templates (see {@link repairLegacyTemplates}). */
export const LEGACY_TEMPLATES_REPAIR_VERSION = 1;
const ENTITY_TYPE_SUBFOLDER = 'entity_type';

async function updateMarker(fileService: IFileService, base: URI, folder: string, change: IAccountMarker, now: Date): Promise<void> {
	const uri = URI.joinPath(accountFolder(base, folder), ACCOUNT_MARKER_FILE);
	const old = await readJson<IAccountMarker>(fileService, uri) ?? {};
	await writeJson(fileService, uri, { version: 1, createdAt: now.toISOString(), ...old, ...change });
}

export interface IClaimResult {
	readonly copiedFiles: number;
	/** Files the account already had (kept as they were). */
	readonly skippedFiles: number;
	/** Earlier runs added to the account's own run history. */
	readonly mergedRuns: number;
	readonly copiedKeys: number;
	readonly copiedSecrets: number;
	/** Where the original files stay (the AnyAgent folder). */
	readonly backupFolder: URI;
}

const RUN_INDEX_REL = `${RUN_HISTORY_FOLDER_NAME}/${RUN_HISTORY_INDEX_FILE_NAME}`;

/** Copies the files of `src` that `dest` does not have yet (temp copy, then rename); merges the run history index. */
async function copyMissing(fileService: IFileService, src: URI, dest: URI, temp: URI, rel: string, out: { copied: number; skipped: number; mergedRuns: number }): Promise<void> {
	const stat = await fileService.resolve(src);
	if (stat.isDirectory) {
		for (const child of stat.children ?? []) {
			await copyMissing(fileService, child.resource, URI.joinPath(dest, child.name), temp, `${rel}/${child.name}`, out);
		}
		return;
	}
	const staged = URI.joinPath(temp, rel);
	if (!await fileService.exists(dest)) {
		await fileService.copy(src, staged, false);
		await fileService.move(staged, dest, false);
		out.copied++;
		return;
	}
	if (rel === RUN_INDEX_REL) {
		const mine = parseRunHistoryIndex(await readText(fileService, dest));
		const earlier = parseRunHistoryIndex(await readText(fileService, src));
		const ids = new Set(mine.runs.map(r => r.id));
		const added = earlier.runs.filter(r => !ids.has(r.id));
		if (added.length) {
			const counters: { [k: string]: number } = { ...earlier.counters };
			for (const [k, v] of Object.entries(mine.counters)) {
				counters[k] = Math.max(v, counters[k] ?? 0);
			}
			await fileService.writeFile(staged, VSBuffer.fromString(formatRunHistoryIndex({ version: 1, runs: [...mine.runs, ...added], counters })));
			await fileService.move(staged, dest, true);
			out.mergedRuns += added.length;
		}
		return;
	}
	out.skipped++;
}

/**
 * Gives the earlier data to its owner: COPIES the files the account does not have yet (temp folder, then rename; the
 * run history is merged), the storage values and secrets the account has none of yet, and the image folders of the
 * earlier chats; then marks the account and writes legacy_claimed.json. Never deletes or changes earlier data.
 */
export async function claimLegacyData(fileService: IFileService, storage: IAccountStorage, secrets: IAccountSecretStore | undefined, base: URI, accountKey: string, now = new Date(), chatImagesRoot?: URI, decision?: ILegacyOwnerDecision, folder = accountKey): Promise<IClaimResult> {
	const legacy = await inspectLegacyData(fileService, storage, base);
	const target = accountFolder(base, folder);
	const out = { copied: 0, skipped: 0, mergedRuns: 0 };
	let copiedKeys = 0;
	let copiedSecrets = 0;
	const claimedBy = (await readJson<{ account?: string }>(fileService, URI.joinPath(base, LEGACY_CLAIMED_FILE)))?.account;
	if (claimedBy && claimedBy !== accountKey) {
		return { copiedFiles: 0, skippedFiles: 0, mergedRuns: 0, copiedKeys, copiedSecrets, backupFolder: base };
	}
	const temp = URI.joinPath(base, ANYAGENT_ACCOUNTS_SUBFOLDER, `.claim-${accountKey}-${now.getTime()}`);
	try {
		for (const sub of legacy.folders) {
			await copyMissing(fileService, URI.joinPath(base, sub), URI.joinPath(target, sub), temp, sub, out);
		}
	} finally {
		if (await fileService.exists(temp)) {
			await fileService.del(temp, { recursive: true }); // only this code's own temp copy
		}
	}
	if (chatImagesRoot) {
		// the image folders of the earlier chats (`<chatImagesRoot>/<chat id>/`) go with the chats
		const own = URI.joinPath(chatImagesRoot, folder);
		let children: { name: string; resource: URI; isDirectory: boolean }[] = [];
		try {
			children = (await fileService.resolve(chatImagesRoot)).children ?? [];
		} catch {
			children = [];
		}
		for (const child of children) {
			// CI-199: only chat folders (`session_...`); account folders (`acct-<key>`, `<e-mail>`) are not chats
			if (!child.isDirectory || !child.name.startsWith('session_') || await fileService.exists(URI.joinPath(own, child.name))) {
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
	const note = decision ? describeLegacyDecision(decision) : 'copied';
	// CI-227: this claim copies file by file (templates included), so the one-time template repair is not needed
	const repair: ILegacyTemplatesRepairRecord = { version: LEGACY_TEMPLATES_REPAIR_VERSION, at: now.toISOString(), copied: 0, keptExisting: 0, skippedDeleted: 0, note: 'not needed: the earlier data was copied file by file' };
	await updateMarker(fileService, base, folder, { legacyData: 'claimed', legacyEvaluation: LEGACY_EVALUATION_VERSION, legacyDecision: { owner: accountKey, reason: decision?.reason ?? 'oneAccount', note }, legacyTemplatesRepair: repair }, now);
	if (!claimedBy) {
		await writeJson(fileService, URI.joinPath(base, LEGACY_CLAIMED_FILE), {
			version: LEGACY_EVALUATION_VERSION,
			claimedAt: now.toISOString(),
			account: accountKey,
			reason: decision?.reason,
			evidence: decision?.evidence,
			copied: { files: out.copied, skippedExisting: out.skipped, mergedRuns: out.mergedRuns, values: copiedKeys, secrets: copiedSecrets },
			note: `${note}. The data was copied into accounts/<account>/; the original files here are kept as a backup and are no longer used.`
		});
	}
	return { copiedFiles: out.copied, skippedFiles: out.skipped, mergedRuns: out.mergedRuns, copiedKeys, copiedSecrets, backupFolder: base };
}

export interface IAccountStartResult {
	/** `alreadyDone`: evaluated before under the current rule; `claimed`: the earlier data was copied in now. */
	readonly action: 'alreadyDone' | 'claimed' | 'startEmpty';
	readonly decision?: ILegacyOwnerDecision;
	/** The decision about the earlier data was made by this call (log it once). */
	readonly freshDecision?: boolean;
	readonly claim?: IClaimResult;
}

/**
 * At a sign-in (silently, no question): evaluates the account once under the current rule. The owner of the earlier
 * data gets it copied in; every other account starts empty. Accounts evaluated under the old rule (CI-186 question:
 * "declined" / "none") are evaluated again once; an account that already took the data keeps it as it is.
 */
export async function startAccount(fileService: IFileService, storage: IAccountStorage, secrets: IAccountSecretStore | undefined, base: URI, accountKey: string, now = new Date(), chatImagesRoot?: URI, folder = accountKey): Promise<IAccountStartResult> {
	const marker = await readJson<IAccountMarker>(fileService, URI.joinPath(accountFolder(base, folder), ACCOUNT_MARKER_FILE));
	if ((marker?.legacyEvaluation ?? 0) >= LEGACY_EVALUATION_VERSION) {
		return { action: 'alreadyDone' };
	}
	const claimedBy = (await readJson<{ account?: string }>(fileService, URI.joinPath(base, LEGACY_CLAIMED_FILE)))?.account;
	if (marker?.legacyData === 'claimed' || claimedBy === accountKey) {
		await updateMarker(fileService, base, folder, { legacyData: 'claimed', legacyEvaluation: LEGACY_EVALUATION_VERSION }, now);
		return { action: 'alreadyDone' };
	}
	const legacy = await inspectLegacyData(fileService, storage, base);
	const { decision, fresh } = await readOrDecideLegacyOwner(fileService, storage, secrets, base, legacy, now);
	if (decision.owner === accountKey && !claimedBy && legacy.hasLegacy) {
		const claim = await claimLegacyData(fileService, storage, secrets, base, accountKey, now, chatImagesRoot, decision, folder);
		return { action: 'claimed', decision, freshDecision: fresh, claim };
	}
	await updateMarker(fileService, base, folder, {
		legacyData: legacy.hasLegacy ? 'notOwner' : 'none',
		legacyEvaluation: LEGACY_EVALUATION_VERSION,
		legacyDecision: { owner: decision.owner, reason: decision.reason, note: describeLegacyDecision(decision) }
	}, now);
	return { action: 'startEmpty', decision, freshDecision: fresh };
}

export interface ILegacyTemplatesRepairResult {
	/** `notOwner`: the earlier data is not this account's (nothing done, nothing recorded); `alreadyDone`: ran before. */
	readonly action: 'repaired' | 'alreadyDone' | 'notOwner';
	readonly copied: number;
	/** Earlier templates the account already has (kept as they are). */
	readonly keptExisting: number;
	/** Earlier templates the account deleted after the copy (in its `.deleted_templates.json`): not added again. */
	readonly skippedDeleted: number;
}

function isTemplateFileName(name: string): boolean {
	return name.endsWith('.yaml') || name.endsWith('.yml');
}

function templateStem(name: string): string {
	return name.replace(/\.ya?ml$/, '');
}

/** The top-level `id:` of a template file (without parsing the whole YAML; files can be large). */
function templateIdOf(text: string | undefined): string | undefined {
	const m = text ? /^id:[ \t]*['"]?([^'"\s#]+)/m.exec(text) : null;
	return m?.[1];
}

/**
 * CI-227 (ANYAG-0972), once per account at start: the CI-186 copy of 2026-12-17 skipped a whole earlier folder when
 * the account already had that folder, and the built-in templates are written into the account's `entity_type` as soon
 * as templates are first read (before the copy) - so the account got only the built-in templates. For the account that
 * took the earlier data (legacy_claimed.json), this copies every earlier template (`entity_type/*.yaml|yml`) the account
 * still does not have: never over an existing file, never one the account deleted after the copy (UI-95 record
 * `.deleted_templates.json`, matched by file name, template id or name). Recorded in the account's account.json
 * (`legacyTemplatesRepair`, counts only) so it runs once.
 */
export async function repairLegacyTemplates(fileService: IFileService, base: URI, accountKey: string, folder = accountKey, now = new Date()): Promise<ILegacyTemplatesRepairResult> {
	const none = { copied: 0, keptExisting: 0, skippedDeleted: 0 };
	const marker = await readJson<IAccountMarker>(fileService, URI.joinPath(accountFolder(base, folder), ACCOUNT_MARKER_FILE));
	if ((marker?.legacyTemplatesRepair?.version ?? 0) >= LEGACY_TEMPLATES_REPAIR_VERSION) {
		return { action: 'alreadyDone', ...none };
	}
	const claimedBy = (await readJson<{ account?: string }>(fileService, URI.joinPath(base, LEGACY_CLAIMED_FILE)))?.account;
	if (!claimedBy || claimedBy !== accountKey) {
		return { action: 'notOwner', ...none };
	}
	const src = URI.joinPath(base, ENTITY_TYPE_SUBFOLDER);
	const dest = URI.joinPath(accountFolder(base, folder), ENTITY_TYPE_SUBFOLDER);
	let children: { name: string; resource: URI; isDirectory: boolean }[] = [];
	try {
		children = (await fileService.resolve(src)).children ?? [];
	} catch {
		children = []; // no earlier templates folder
	}
	const deleted = await readDeletedGlobalTemplates(fileService, dest);
	const out = { copied: 0, keptExisting: 0, skippedDeleted: 0 };
	for (const child of children) {
		if (child.isDirectory || !isTemplateFileName(child.name)) {
			continue;
		}
		const target = URI.joinPath(dest, child.name);
		if (await fileService.exists(target)) {
			out.keptExisting++;
			continue;
		}
		if (deleted.length > 0) {
			const id = templateIdOf(await readText(fileService, child.resource));
			if (findDeletedGlobalTemplate(deleted, templateStem(child.name)) || (id && findDeletedGlobalTemplate(deleted, id))) {
				out.skippedDeleted++;
				continue;
			}
		}
		await fileService.copy(child.resource, target, false);
		out.copied++;
	}
	await updateMarker(fileService, base, folder, { legacyTemplatesRepair: { version: LEGACY_TEMPLATES_REPAIR_VERSION, at: now.toISOString(), ...out } }, now);
	return { action: 'repaired', ...out };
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
