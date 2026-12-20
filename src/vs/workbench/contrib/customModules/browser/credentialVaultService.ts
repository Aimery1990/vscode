/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IAnyAgentIdentityService } from '../../accountManagement/common/anyagentIdentity.js';
import { findCredentialItem, ICredentialEntry, ICredentialEntryInput, ICredentialItem, ICredentialNameSummary, ICredentialResolvedValue, ICredentialVaultService, isCredentialKind, isSecretKind, toNameSummary, validateCredentialItems, validateCredentialTitle } from '../common/credentialVault.js';
import { accountSecretKey, accountStorageKey, SIGNED_OUT_ACCOUNT, storageKeyForAccount } from '../common/anyagentAccountData.js';

/**
 * Settings → Credentials (CI-34). Same storage pattern as the AI LLM Providers API keys (AgentCredentialService):
 * - the entry list (titles, item names, kinds, non-secret values) in profile storage, per signed-in account;
 * - every secret value in `ISecretStorageService` under `anyagent.credentialVault:<account>:<entryId>:<itemId>`.
 * Secret values are never written to profile storage, files or logs.
 */
export class CredentialVaultService extends Disposable implements ICredentialVaultService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	private _account = '';
	private _entries: ICredentialEntry[] = [];
	private _ready: Promise<void>;

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@ISecretStorageService private readonly secretStorageService: ISecretStorageService,
		@IAnyAgentIdentityService private readonly identityService: IAnyAgentIdentityService
	) {
		super();
		this._ready = this._resolveAccount();
		this._register(this.identityService.onDidChangeIdentity(() => {
			this._ready = this._resolveAccount().then(() => this._onDidChange.fire());
		}));
		this._register(this.storageService.onDidChangeValue(StorageScope.PROFILE, undefined, this._store)(e => {
			// another window changed the list (own writes fire their own change event)
			if (e.key === this._entriesKey && !this._writing) {
				this._load();
				this._onDidChange.fire();
			}
		}));
	}

	private get _entriesKey(): string {
		// CI-186: per signed-in account; nothing while the account is not confirmed
		return this._account ? accountStorageKey('anyagent.credentialVault.entries', this.storageService) : storageKeyForAccount('anyagent.credentialVault.entries', SIGNED_OUT_ACCOUNT);
	}

	private _secretKey(entryId: string, itemId: string): string {
		const base = this._account ? accountSecretKey('anyagent.credentialVault', this.storageService) : storageKeyForAccount('anyagent.credentialVault', SIGNED_OUT_ACCOUNT);
		return `${base}:${entryId}:${itemId}`;
	}

	private async _resolveAccount(): Promise<void> {
		let account = '';
		try {
			account = (await this.identityService.whenIdentityResolved())?.email ?? '';
		} catch {
			account = '';
		}
		this._account = account;
		this._load();
	}

	private _load(): void {
		const raw = this.storageService.get(this._entriesKey, StorageScope.PROFILE);
		this._entries = [];
		if (!raw) {
			return;
		}
		try {
			const parsed: unknown = JSON.parse(raw);
			if (Array.isArray(parsed)) {
				this._entries = parsed.filter((e): e is ICredentialEntry => !!e && typeof e === 'object' && typeof e.id === 'string' && typeof e.title === 'string' && Array.isArray(e.items))
					.map(e => ({ ...e, items: e.items.filter(i => i && typeof i.id === 'string' && typeof i.name === 'string' && isCredentialKind(i.kind)) }));
			}
		} catch {
			this._entries = [];
		}
	}

	private _writing = false;

	private _save(): void {
		this._writing = true;
		try {
			this.storageService.store(this._entriesKey, JSON.stringify(this._entries), StorageScope.PROFILE, StorageTarget.USER);
		} finally {
			this._writing = false;
		}
	}

	async getEntries(): Promise<readonly ICredentialEntry[]> {
		await this._ready;
		return this._entries.map(e => ({ ...e, items: [...e.items] }));
	}

	async listNames(): Promise<readonly ICredentialNameSummary[]> {
		await this._ready;
		return this._entries.map(toNameSummary);
	}

	async createEntry(input: ICredentialEntryInput): Promise<ICredentialEntry> {
		await this._ready;
		const titleError = validateCredentialTitle(input.title, this._entries.map(e => e.title));
		const itemsError = validateCredentialItems(input.items);
		if (titleError || itemsError) {
			throw new Error(titleError || itemsError);
		}
		const now = Date.now();
		const id = generateUuid();
		const items = await this._writeItems(id, input, []);
		const entry: ICredentialEntry = { id, title: input.title.trim(), ...(input.note?.trim() ? { note: input.note.trim() } : {}), items, createdAt: now, updatedAt: now };
		this._entries.push(entry);
		this._save();
		this._onDidChange.fire();
		return entry;
	}

	async updateEntry(id: string, input: ICredentialEntryInput): Promise<ICredentialEntry> {
		await this._ready;
		const index = this._entries.findIndex(e => e.id === id);
		if (index < 0) {
			throw new Error('Credential not found.');
		}
		const old = this._entries[index];
		const titleError = validateCredentialTitle(input.title, this._entries.filter(e => e.id !== id).map(e => e.title));
		const itemsError = validateCredentialItems(input.items);
		if (titleError || itemsError) {
			throw new Error(titleError || itemsError);
		}
		const title = input.title.trim();
		const previousTitles = [...new Set([...(old.previousTitles ?? []), ...(old.title !== title ? [old.title] : [])])].filter(t => t !== title);
		const items = await this._writeItems(id, input, old.items);
		// secrets of removed items are deleted from secret storage
		for (const gone of old.items.filter(o => !items.some(i => i.id === o.id))) {
			if (gone.secret) {
				await this.secretStorageService.delete(this._secretKey(id, gone.id));
			}
		}
		const entry: ICredentialEntry = {
			id, title, ...(input.note?.trim() ? { note: input.note.trim() } : {}), items,
			...(previousTitles.length ? { previousTitles } : {}),
			createdAt: old.createdAt, updatedAt: Date.now()
		};
		this._entries[index] = entry;
		this._save();
		this._onDidChange.fire();
		return entry;
	}

	/** Writes secret values to secret storage and returns the item metadata (no secret values). */
	private async _writeItems(entryId: string, input: ICredentialEntryInput, oldItems: readonly ICredentialItem[]): Promise<ICredentialItem[]> {
		const out: ICredentialItem[] = [];
		for (const itemInput of input.items) {
			const old = itemInput.id ? oldItems.find(o => o.id === itemInput.id) : undefined;
			const itemId = old?.id ?? generateUuid();
			const name = itemInput.name.trim();
			const secret = isSecretKind(itemInput.kind, itemInput.secret);
			const previousNames = old ? [...new Set([...(old.previousNames ?? []), ...(old.name !== name ? [old.name] : [])])].filter(n => n !== name) : [];
			const key = this._secretKey(entryId, itemId);
			let plainValue: string | undefined;
			if (secret) {
				if (itemInput.value !== undefined) {
					await this.secretStorageService.set(key, itemInput.value);
				} else if (old && !old.secret) {
					// a plain item became secret without retyping: move its value into secret storage
					await this.secretStorageService.set(key, old.value ?? '');
				}
			} else {
				plainValue = itemInput.value !== undefined ? itemInput.value : (old?.secret ? await this.secretStorageService.get(key) ?? '' : old?.value ?? '');
				if (old?.secret) {
					await this.secretStorageService.delete(key);
				}
			}
			out.push({ id: itemId, name, kind: itemInput.kind, secret, ...(plainValue !== undefined ? { value: plainValue } : {}), ...(previousNames.length ? { previousNames } : {}) });
		}
		return out;
	}

	async deleteEntry(id: string): Promise<void> {
		await this._ready;
		const index = this._entries.findIndex(e => e.id === id);
		if (index < 0) {
			return;
		}
		const [entry] = this._entries.splice(index, 1);
		for (const item of entry.items) {
			if (item.secret) {
				await this.secretStorageService.delete(this._secretKey(entry.id, item.id));
			}
		}
		this._save();
		this._onDidChange.fire();
	}

	async revealValue(entryId: string, itemId: string): Promise<string | undefined> {
		await this._ready;
		const entry = this._entries.find(e => e.id === entryId);
		const item = entry?.items.find(i => i.id === itemId);
		if (!entry || !item) {
			return undefined;
		}
		return item.secret ? this.secretStorageService.get(this._secretKey(entry.id, item.id)) : item.value ?? '';
	}

	async resolveValue(title: string, itemName: string): Promise<ICredentialResolvedValue | undefined> {
		await this._ready;
		const hit = findCredentialItem(this._entries, title, itemName);
		if (!hit) {
			return undefined;
		}
		if (!hit.item.secret) {
			return { value: hit.item.value ?? '', secret: false };
		}
		const value = await this.secretStorageService.get(this._secretKey(hit.entry.id, hit.item.id));
		return value === undefined ? undefined : { value, secret: true };
	}
}
