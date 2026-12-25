/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { AuthenticationSession, AuthenticationSessionAccount, IAuthenticationService } from '../../../services/authentication/common/authentication.js';
import { LatestPassRunner } from '../../../services/authentication/common/latestPass.js';
import { IQuickNoteAttachment, IQuickNoteConversion, IQuickNoteItem, IQuickNoteLink, IQuickNotesService, isBlankQuickNote, QuickNoteStatus } from '../common/quickNotes.js';
import { migrateStoredQuickNotes, parseQuickNoteConversion, readDefaultConversion, readRememberPromptSuppressed, writeDefaultConversion, writeRememberPromptSuppressed } from '../common/quickNotesConversion.js';
import { accountStorageKey, SIGNED_OUT_ACCOUNT, storageKeyForAccount } from '../../customModules/common/anyagentAccountData.js';

const STORAGE_KEY_PREFIX = 'anyagent.quickNotes.items';
const KEEP_VOICE_AUDIO_STORAGE_KEY = 'anyagent.quickNotes.keepVoiceAudio';

export class QuickNotesService extends Disposable implements IQuickNotesService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeNotes = this._register(new Emitter<void>());
	readonly onDidChangeNotes: Event<void> = this._onDidChangeNotes.event;

	private readonly _onDidCreateNote = this._register(new Emitter<IQuickNoteItem>());
	readonly onDidCreateNote: Event<IQuickNoteItem> = this._onDidCreateNote.event;

	private notes: IQuickNoteItem[] = [];
	private activeUserEmail: string = '';
	private hasResolvedInitialUser = false;
	private readonly preInitCreatedNoteIds = new Set<string>();

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@IAuthenticationService private readonly authenticationService: IAuthenticationService
	) {
		super();

		this._register(this.authenticationService.onDidChangeSessions(async () => {
			await this.updateActiveUser();
		}));

		this._register(this.authenticationService.onDidRegisterAuthenticationProvider(async () => {
			await this.updateActiveUser();
		}));

		// CI-116: a provider declared later (its extension enabled when the folder is trusted) is asked too
		this._register(this.authenticationService.onDidChangeDeclaredProviders(async () => {
			await this.updateActiveUser();
		}));

		void this.updateActiveUser();
	}

	/**
	 * CI-186: the notes of the signed-in account of this window (anyagentAccountData.ts); `signedOutBucket` = the notes
	 * kept while nobody was signed in.
	 */
	private getStorageKey(signedOutBucket = false): string {
		return signedOutBucket ? storageKeyForAccount(STORAGE_KEY_PREFIX, SIGNED_OUT_ACCOUNT) : accountStorageKey(STORAGE_KEY_PREFIX, this.storageService);
	}

	private loadFromStorage(signedOutBucket = false): IQuickNoteItem[] {
		try {
			const raw = this.storageService.get(this.getStorageKey(signedOutBucket), StorageScope.PROFILE);
			if (!raw) {
				return [];
			}
			// UI-88: statuses normalized ("Doing" -> "In Progress"); a migrated list is written back once
			const { notes, changed } = migrateStoredQuickNotes(JSON.parse(raw));
			if (changed) {
				this.storageService.store(this.getStorageKey(signedOutBucket), JSON.stringify(notes), StorageScope.PROFILE, StorageTarget.USER);
			}
			return notes;
		} catch {
			return [];
		}
	}

	private saveToStorage(): void {
		try {
			this.storageService.store(
				this.getStorageKey(),
				JSON.stringify(this.notes),
				StorageScope.PROFILE,
				StorageTarget.USER
			);
		} catch {
			// Ignore storage quota / serialization errors
		}
	}

	/** CI-116: overlapping passes; only the latest applies its answer (a slow, older one is stale). */
	private readonly activeUserPasses = new LatestPassRunner();

	private updateActiveUser(): Promise<void> {
		return this.activeUserPasses.run(isLatest => this.doUpdateActiveUser(isLatest));
	}

	private async doUpdateActiveUser(isLatest: () => boolean): Promise<void> {
		try {
			const providers = ['google', 'github', 'microsoft', 'apple', ...this.authenticationService.declaredProviders.map(p => p.id)];
			const uniqueProviders = Array.from(new Set(providers));

			const sessionPromises = uniqueProviders.map(async providerId => {
				let timeoutId: ReturnType<typeof setTimeout> | undefined;
				try {
					const sessionsPromise = this.authenticationService.getSessions(providerId, undefined, undefined, true);
					const timeoutPromise = new Promise<readonly AuthenticationSession[]>(resolve => {
						timeoutId = setTimeout(() => resolve([]), 5000);
					});
					const sessions = await Promise.race([sessionsPromise, timeoutPromise]);
					if (timeoutId !== undefined) {
						clearTimeout(timeoutId);
					}
					if (sessions && sessions.length > 0) {
						return { providerId, session: sessions[0] };
					}
				} catch {
					if (timeoutId !== undefined) {
						clearTimeout(timeoutId);
					}
				}
				return null;
			});

			const results = await Promise.all(sessionPromises);
			if (!isLatest()) {
				return; // CI-116: a newer pass started meanwhile; its answer wins
			}
			const activeResult = results.find(r => r !== null && r !== undefined);
			let newUserIdentifier = '';

			if (activeResult) {
				// Some providers attach an `email` to the account at runtime.
				const account: AuthenticationSessionAccount & { readonly email?: string } = activeResult.session.account;
				const label = account.label || account.email || '';
				const match = label.match(/\(([^)]+)\)/);
				newUserIdentifier = (match ? match[1] : label).trim().toLowerCase();
			}

			const prevUser = this.activeUserEmail;
			const isColdInit = !this.hasResolvedInitialUser;
			this.hasResolvedInitialUser = true;

			if (isColdInit || newUserIdentifier !== prevUser) {
				const pendingSessionNotes = isColdInit
					? this.notes.filter(n => this.preInitCreatedNoteIds.has(n.id))
					: [];
				this.preInitCreatedNoteIds.clear();

				this.activeUserEmail = newUserIdentifier;
				const storedNotes = this.loadFromStorage();

				// Clean up any stale empty notes left in the unauthenticated bucket so they never resurrect
				if (newUserIdentifier) {
					const unauthNotes = this.loadFromStorage(true);
					const nonEmptyUnauth = unauthNotes.filter(n => n.content.trim().length > 0 || (n.attachments && n.attachments.length > 0));
					if (nonEmptyUnauth.length !== unauthNotes.length) {
						if (nonEmptyUnauth.length === 0) {
							this.storageService.remove(this.getStorageKey(true), StorageScope.PROFILE);
						} else {
							this.storageService.store(
								this.getStorageKey(true),
								JSON.stringify(nonEmptyUnauth),
								StorageScope.PROFILE,
								StorageTarget.USER
							);
						}
					}
				}

				if (pendingSessionNotes.length > 0) {
					const existingIds = new Set(storedNotes.map(n => n.id));
					const toMerge = pendingSessionNotes.filter(n => !existingIds.has(n.id));
					// UI-219: a blank note opened before the stored notes were loaded takes the place of the stored blank
					// one (the opened one is kept: it has the focus and the time of now)
					const replaced = toMerge.some(isBlankQuickNote) ? storedNotes.findIndex(isBlankQuickNote) : -1;
					this.notes = [...toMerge, ...storedNotes.filter((_, i) => i !== replaced)];
					if (toMerge.length > 0) {
						this.saveToStorage();
					}
				} else {
					this.notes = storedNotes;
				}
				this._onDidChangeNotes.fire();
			}
		} catch {
			this.hasResolvedInitialUser = true;
		}
	}

	getNotes(): readonly IQuickNoteItem[] {
		return this.notes;
	}

	createNote(initialContent: string = '', init?: { readonly title?: string; readonly link?: IQuickNoteLink }): IQuickNoteItem {
		const now = Date.now();
		const note: IQuickNoteItem = {
			id: generateUuid(),
			content: initialContent,
			status: 'todo',
			createdAt: now,
			updatedAt: now
		};
		if (init?.title) {
			note.title = init.title;
		}
		if (init?.link) {
			note.link = init.link;
		}
		// Newest note is always placed at the top
		this.notes.unshift(note);
		if (!this.hasResolvedInitialUser) {
			this.preInitCreatedNoteIds.add(note.id);
		} else {
			this.saveToStorage();
		}
		this._onDidChangeNotes.fire();
		this._onDidCreateNote.fire(note);
		return note;
	}

	openBlankNote(isBusy?: (id: string) => boolean): IQuickNoteItem {
		const index = this.notes.findIndex(n => isBlankQuickNote(n) && !isBusy?.(n.id));
		if (index === -1) {
			return this.createNote();
		}
		const now = Date.now();
		const note: IQuickNoteItem = { ...this.notes[index], createdAt: now, updatedAt: now };
		this.notes.splice(index, 1);
		this.notes.unshift(note);
		if (this.hasResolvedInitialUser) {
			this.saveToStorage();
		}
		this._onDidChangeNotes.fire();
		return note;
	}

	updateNote(id: string, content: string, refresh = false): void {
		const note = this.notes.find(n => n.id === id);
		if (!note) {
			return;
		}
		if (note.content === content) {
			return;
		}
		note.content = content;
		note.updatedAt = Date.now();
		this.saveToStorage();
		if (refresh) {
			this._onDidChangeNotes.fire();
		}
	}

	duplicateNote(id: string): IQuickNoteItem | undefined {
		const index = this.notes.findIndex(n => n.id === id);
		if (index === -1) {
			return undefined;
		}
		const source = this.notes[index];
		const now = Date.now();
		const copy: IQuickNoteItem = {
			id: generateUuid(),
			content: source.content,
			status: source.status ?? 'todo',
			createdAt: now,
			updatedAt: now
		};
		if (source.title) {
			copy.title = source.title;
		}
		if (source.conversion) {
			copy.conversion = { ...source.conversion };
		}
		if (source.attachments?.length) {
			copy.attachments = source.attachments.map(a => ({ ...a, id: generateUuid(), createdAt: now }));
		}
		this.notes.splice(index + 1, 0, copy);
		this.saveToStorage();
		this._onDidChangeNotes.fire();
		return copy;
	}

	updateNoteTitle(id: string, title: string): void {
		const note = this.notes.find(n => n.id === id);
		if (!note || (note.title ?? '') === title) {
			return;
		}
		if (title) {
			note.title = title;
		} else {
			delete note.title;
		}
		note.updatedAt = Date.now();
		this.saveToStorage();
	}

	setNoteConversion(id: string, conversion: IQuickNoteConversion | undefined): void {
		const note = this.notes.find(n => n.id === id);
		if (!note) {
			return;
		}
		const valid = parseQuickNoteConversion(conversion);
		if (JSON.stringify(valid) === JSON.stringify(note.conversion)) {
			return;
		}
		if (valid) {
			note.conversion = valid;
		} else {
			delete note.conversion;
		}
		note.updatedAt = Date.now();
		this.saveToStorage();
		this._onDidChangeNotes.fire();
	}

	setNoteLink(id: string, link: IQuickNoteLink | undefined): void {
		const note = this.notes.find(n => n.id === id);
		if (!note) {
			return;
		}
		if (link) {
			note.link = link;
		} else {
			delete note.link;
		}
		note.updatedAt = Date.now();
		this.saveToStorage();
		this._onDidChangeNotes.fire();
	}

	getDefaultConversion(): IQuickNoteConversion | undefined {
		return readDefaultConversion(this.storageService, this.activeUserEmail);
	}

	setDefaultConversion(conversion: IQuickNoteConversion | undefined): void {
		writeDefaultConversion(this.storageService, this.activeUserEmail, conversion);
		this._onDidChangeNotes.fire();
	}

	getRememberPromptSuppressed(): boolean {
		return readRememberPromptSuppressed(this.storageService, this.activeUserEmail);
	}

	setRememberPromptSuppressed(suppressed: boolean): void {
		writeRememberPromptSuppressed(this.storageService, this.activeUserEmail, suppressed);
	}

	updateNoteStatus(id: string, status: QuickNoteStatus): void {
		const note = this.notes.find(n => n.id === id);
		if (!note) {
			return;
		}
		if (note.status === status) {
			return;
		}
		note.status = status;
		note.updatedAt = Date.now();
		this.saveToStorage();
		this._onDidChangeNotes.fire();
	}

	addAttachment(noteId: string, attachment: Omit<IQuickNoteAttachment, 'id' | 'createdAt'>): IQuickNoteAttachment | undefined {
		const note = this.notes.find(n => n.id === noteId);
		if (!note) {
			return undefined;
		}
		const newAttachment: IQuickNoteAttachment = {
			...attachment,
			id: generateUuid(),
			createdAt: Date.now()
		};
		if (!Array.isArray(note.attachments)) {
			note.attachments = [];
		}
		note.attachments.push(newAttachment);
		note.updatedAt = Date.now();
		if (this.hasResolvedInitialUser) {
			this.saveToStorage();
		}
		this._onDidChangeNotes.fire();
		return newAttachment;
	}

	removeAttachment(noteId: string, attachmentId: string): void {
		const note = this.notes.find(n => n.id === noteId);
		if (!note || !Array.isArray(note.attachments)) {
			return;
		}
		const idx = note.attachments.findIndex(a => a.id === attachmentId);
		if (idx === -1) {
			return;
		}
		note.attachments.splice(idx, 1);
		note.updatedAt = Date.now();
		if (this.hasResolvedInitialUser) {
			this.saveToStorage();
		}
		this._onDidChangeNotes.fire();
	}

	getKeepVoiceAudio(): boolean {
		return this.storageService.getBoolean(KEEP_VOICE_AUDIO_STORAGE_KEY, StorageScope.PROFILE, false);
	}

	setKeepVoiceAudio(keep: boolean): void {
		this.storageService.store(KEEP_VOICE_AUDIO_STORAGE_KEY, keep, StorageScope.PROFILE, StorageTarget.USER);
	}

	deleteNote(id: string): void {
		const index = this.notes.findIndex(n => n.id === id);
		if (index === -1) {
			return;
		}
		this.notes.splice(index, 1);
		this.saveToStorage();
		this._onDidChangeNotes.fire();
	}

	deleteNotes(ids: readonly string[]): void {
		const remove = new Set(ids);
		const next = this.notes.filter(n => !remove.has(n.id));
		if (next.length === this.notes.length) {
			return;
		}
		this.notes = next;
		this.saveToStorage();
		this._onDidChangeNotes.fire();
	}

	clearAllNotes(): void {
		if (this.notes.length === 0) {
			return;
		}
		this.notes = [];
		this.saveToStorage();
		this._onDidChangeNotes.fire();
	}
}
