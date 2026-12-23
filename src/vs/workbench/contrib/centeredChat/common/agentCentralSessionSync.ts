/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-240 (ANYAG-1000): the Agent Central chats are saved in one place (profile storage), shared by every window of the
 * account. Each window keeps them in memory too; before, a window wrote its whole list over the saved one, so a second
 * window (or the window answering AnyAgent Web) silently lost the other's new chats and messages.
 *
 * Now no message can be lost that way:
 * 1. Every save reads the saved list first and merges it with this window's (chat by chat, message by message).
 * 2. When another window saves, this window merges the saved list into its memory; when it has something the saved
 *    list lacks (both saved at the same moment), it saves the merged list again.
 * 3. A deleted chat is remembered by its id (a short list in its own storage key), so a window that still has it in
 *    memory does not bring it back.
 *
 * The merge of one chat: the chat changed last wins for its settings (name, model, workspace, thinking, summary...);
 * its messages are all of the winner's, then the other's messages the winner lacks. Both windows get the same result
 * from the same two versions, so they never save back and forth.
 */

import { DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { AGENT_CENTRAL_SESSIONS_STORAGE_KEY, parseSavedSessions, serializeSessions } from './agentCentralSessions.js';

/** CI-240: the ids of the chats deleted lately (profile storage, per account like the chats). */
export const AGENT_CENTRAL_DELETED_SESSIONS_STORAGE_KEY = 'anyagent.centeredChat.deletedSessions.v1';
/** CI-240: how many deleted chat ids are remembered (the oldest are forgotten). */
export const DELETED_SESSIONS_KEPT = 500;

/** The part of a message the merge looks at (messages carry an id since CI-240; older ones are told apart by their text). */
export interface ISyncMessage {
	id?: string;
	readonly role?: string;
	readonly timestamp?: string;
	readonly content?: string;
}

/** The part of a chat the merge looks at. */
export interface ISyncSession {
	readonly id: string;
	messages: ISyncMessage[];
	/** CI-240: when the chat was last changed (in any window); the later change wins the chat's settings */
	changedAt?: number;
	updatedAt?: number;
}

/** A deleted chat. */
export interface IDeletedChat {
	readonly id: string;
	readonly at: number;
}

/** JSON with the keys of every object sorted (two windows may build the same object in a different key order). */
export function stableJson(value: unknown): string {
	return JSON.stringify(value, (_k, v) => v && typeof v === 'object' && !Array.isArray(v)
		? Object.fromEntries(Object.keys(v).sort().map(k => [k, (v as Record<string, unknown>)[k]]))
		: v);
}

/**
 * The key of each message: its id, else its role, time and text (older messages without an id). The same message
 * twice in one chat gets "#1", "#2"... so both are kept.
 */
export function messageKeys(messages: readonly ISyncMessage[]): string[] {
	const seen = new Map<string, number>();
	return messages.map(m => {
		const base = typeof m.id === 'string' && m.id ? `id:${m.id}` : `m:${String(m.role)}\u0000${String(m.timestamp)}\u0000${String(m.content)}`;
		const n = seen.get(base) ?? 0;
		seen.set(base, n + 1);
		return n ? `${base}#${n}` : base;
	});
}

function changeTime(s: ISyncSession): number {
	const n = (v: unknown) => typeof v === 'number' && isFinite(v) ? v : 0;
	return Math.max(n(s.changedAt), n(s.updatedAt));
}

/** True when `b` wins over `a`: changed later; at the same time more messages; then a fixed order of their text. */
function otherWins(a: ISyncSession, b: ISyncSession, ja: string, jb: string): boolean {
	const ta = changeTime(a), tb = changeTime(b);
	if (ta !== tb) {
		return tb > ta;
	}
	if (a.messages.length !== b.messages.length) {
		return b.messages.length > a.messages.length;
	}
	return jb > ja;
}

function isObject(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === 'object';
}

/**
 * Makes `target` equal to `source`, keeping the objects and arrays of `target` (the open chat's code holds them, e.g.
 * the message an Undo button changes).
 */
export function assignInPlace(target: Record<string, unknown> | unknown[], source: Record<string, unknown> | unknown[]): void {
	if (Array.isArray(target) && Array.isArray(source)) {
		if (target.length !== source.length) {
			target.splice(0, target.length, ...source);
			return;
		}
		source.forEach((v, i) => {
			const t = target[i];
			if (isObject(t) && isObject(v) && Array.isArray(t) === Array.isArray(v)) {
				assignInPlace(t, v);
			} else {
				target[i] = v;
			}
		});
		return;
	}
	const t = target as Record<string, unknown>, s = source as Record<string, unknown>;
	for (const k of Object.keys(t)) {
		if (s[k] === undefined) {
			delete t[k];
		}
	}
	for (const k of Object.keys(s)) {
		const v = s[k];
		if (v === undefined) {
			continue;
		}
		const cur = t[k];
		if (isObject(cur) && isObject(v) && Array.isArray(cur) === Array.isArray(v)) {
			assignInPlace(cur, v);
		} else {
			t[k] = v;
		}
	}
}

/**
 * Merges another window's version of a chat into this window's (`mine` is changed in place, its objects kept).
 * Returns true when `mine` changed.
 */
export function mergeSessionInto<T extends ISyncSession>(mine: T, other: T): boolean {
	const before = stableJson(mine);
	const theirs = stableJson(other);
	if (before === theirs) {
		return false;
	}
	const useOther = otherWins(mine, other, before, theirs);
	const win = useOther ? other : mine;
	const lose = useOther ? mine : other;
	const mineByKey = new Map<string, ISyncMessage>();
	messageKeys(mine.messages).forEach((k, i) => mineByKey.set(k, mine.messages[i]));
	const winKeys = messageKeys(win.messages);
	const winSet = new Set(winKeys);
	const ordered: [string, ISyncMessage][] = winKeys.map((k, i) => [k, win.messages[i]]);
	messageKeys(lose.messages).forEach((k, i) => {
		if (!winSet.has(k)) {
			ordered.push([k, lose.messages[i]]);
		}
	});
	const messages = ordered.map(([k, m]) => {
		const own = mineByKey.get(k);
		if (own && own !== m) {
			assignInPlace(own as unknown as Record<string, unknown>, m as unknown as Record<string, unknown>);
		}
		return own ?? m;
	});
	if (useOther) {
		const fields: Record<string, unknown> = { ...(other as unknown as Record<string, unknown>) };
		delete fields.messages;
		const target = mine as unknown as Record<string, unknown>;
		const keepMessages = mine.messages;
		delete target.messages;
		assignInPlace(target, fields);
		target.messages = keepMessages;
	}
	mine.messages.splice(0, mine.messages.length, ...messages);
	return stableJson(mine) !== before;
}

/** The deleted chats saved in storage (anything else gives none). */
export function parseDeletedChats(raw: string | undefined): IDeletedChat[] {
	try {
		const list = JSON.parse(raw || '[]');
		return Array.isArray(list) ? list.filter((d): d is IDeletedChat => isObject(d) && typeof d.id === 'string' && typeof d.at === 'number') : [];
	} catch {
		return [];
	}
}

/** The deleted chats with chat `id` added (the newest last; at most {@link DELETED_SESSIONS_KEPT}). */
export function withDeletedChat(list: readonly IDeletedChat[], id: string, at: number): IDeletedChat[] {
	return [...list.filter(d => d.id !== id), { id, at }].slice(-DELETED_SESSIONS_KEPT);
}

/**
 * Merges the saved chats into this window's list: a chat deleted anywhere goes, a chat only saved (another window's)
 * comes in, a chat in both is merged ({@link mergeSessionInto}). `mine` keeps its objects; returns the new list and the
 * ids of the chats that changed in it.
 */
export function mergeSessionLists<T extends ISyncSession>(mine: readonly T[], saved: readonly T[], deleted: ReadonlySet<string>): { sessions: T[]; changedIds: string[] } {
	const changedIds: string[] = [];
	const mineIds = new Set(mine.map(s => s.id));
	const savedById = new Map(saved.map(s => [s.id, s]));
	const sessions: T[] = [];
	for (const s of saved) {
		if (!deleted.has(s.id) && !mineIds.has(s.id)) {
			sessions.push(s);
			changedIds.push(s.id);
		}
	}
	for (const s of mine) {
		if (deleted.has(s.id)) {
			changedIds.push(s.id);
			continue;
		}
		const other = savedById.get(s.id);
		if (other && mergeSessionInto(s, other)) {
			changedIds.push(s.id);
		}
		sessions.push(s);
	}
	return { sessions, changedIds };
}

/** True when both lists have the same chats with messages with the same content (the order of the list aside). */
export function sameSavedContent(a: readonly ISyncSession[], b: readonly ISyncSession[]): boolean {
	const map = (l: readonly ISyncSession[]) => new Map(l.filter(s => s.messages?.length).map(s => [s.id, stableJson(s)]));
	const ma = map(a), mb = map(b);
	if (ma.size !== mb.size) {
		return false;
	}
	for (const [id, j] of ma) {
		if (mb.get(id) !== j) {
			return false;
		}
	}
	return true;
}

/** Where the store reads and writes (the account's profile storage in the app; a plain object in tests). */
export interface IAgentCentralSessionStorage {
	readSessions(): string | undefined;
	writeSessions(value: string): void;
	readDeleted(): string | undefined;
	writeDeleted(value: string): void;
}

/**
 * CI-240: the chats of one window (shared by its Agent Centrals), kept in step with the saved list that every window of
 * the account writes.
 */
export class AgentCentralSessionStore<T extends ISyncSession> {
	sessions: T[] = [];
	loaded = false;
	private seenSessions: string | undefined;
	private seenDeleted: string | undefined;

	constructor(private readonly storage: IAgentCentralSessionStorage, private readonly now: () => number = Date.now) { }

	/** Reads the saved chats (once; later changes come through {@link save} and {@link syncFromStorage}). */
	load(): void {
		this.seenSessions = this.storage.readSessions();
		this.seenDeleted = this.storage.readDeleted();
		this.sessions = parseSavedSessions<T>(this.seenSessions);
		this.loaded = true;
	}

	/**
	 * Saves the chats: chat `changedId` (when given) was changed in this window now. What other windows saved meanwhile
	 * is merged in first. Returns the ids of the chats that changed by that merge.
	 */
	save(changedId?: string): string[] {
		const changed = changedId ? this.sessions.find(s => s.id === changedId) : undefined;
		if (changed) {
			changed.changedAt = Math.max(this.now(), (changed.changedAt ?? 0) + 1);
		}
		const merged = this.mergeSaved();
		this.write();
		return merged;
	}

	/** Deletes chat `id` here and in every window (its id is remembered so no window brings it back). */
	delete(id: string): void {
		this.sessions = this.sessions.filter(s => s.id !== id);
		const deleted = JSON.stringify(withDeletedChat(parseDeletedChats(this.storage.readDeleted()), id, this.now()));
		this.storage.writeDeleted(deleted);
		this.seenDeleted = deleted;
		this.save();
	}

	/**
	 * The saved chats changed (another window saved): merged into this window's. When this window has something the saved
	 * list lacks, the merged list is saved. Returns the ids of the chats that changed here.
	 */
	syncFromStorage(): string[] {
		if (!this.loaded) {
			return [];
		}
		const raw = this.storage.readSessions();
		const rawDeleted = this.storage.readDeleted();
		if (raw === this.seenSessions && rawDeleted === this.seenDeleted) {
			return [];
		}
		const changed = this.mergeSaved(raw, rawDeleted);
		if (sameSavedContent(this.sessions, parseSavedSessions<T>(raw))) {
			this.seenSessions = raw;
		} else {
			this.write();
		}
		return changed;
	}

	private mergeSaved(raw = this.storage.readSessions(), rawDeleted = this.storage.readDeleted()): string[] {
		this.seenDeleted = rawDeleted;
		const deleted = new Set(parseDeletedChats(rawDeleted).map(d => d.id));
		const { sessions, changedIds } = mergeSessionLists(this.sessions, parseSavedSessions<T>(raw), deleted);
		this.sessions = sessions;
		return changedIds;
	}

	private write(): void {
		const text = serializeSessions(this.sessions);
		this.storage.writeSessions(text);
		this.seenSessions = text;
	}
}

/**
 * CI-240: the chats in the profile storage (shared by every window of the account). `keyOf` gives the account's key
 * of a storage key (accountStorageKey in the app).
 */
export function profileSessionStorage(storage: IStorageService, keyOf: (base: string) => string): IAgentCentralSessionStorage {
	return {
		readSessions: () => storage.get(keyOf(AGENT_CENTRAL_SESSIONS_STORAGE_KEY), StorageScope.PROFILE),
		writeSessions: v => storage.store(keyOf(AGENT_CENTRAL_SESSIONS_STORAGE_KEY), v, StorageScope.PROFILE, StorageTarget.USER),
		readDeleted: () => storage.get(keyOf(AGENT_CENTRAL_DELETED_SESSIONS_STORAGE_KEY), StorageScope.PROFILE),
		writeDeleted: v => storage.store(keyOf(AGENT_CENTRAL_DELETED_SESSIONS_STORAGE_KEY), v, StorageScope.PROFILE, StorageTarget.USER)
	};
}

/**
 * CI-240: another window saved the chats (or deleted one): `store` merges them in; `onChanged` gets the ids of the
 * chats that changed in this window (to show them). This window's own saves are not taken as another's.
 */
export function syncWithOtherWindows<T extends ISyncSession>(storage: IStorageService, keyOf: (base: string) => string, store: AgentCentralSessionStore<T>, onChanged: (ids: string[]) => void): IDisposable {
	const disposables = new DisposableStore();
	disposables.add(storage.onDidChangeValue(StorageScope.PROFILE, undefined, disposables)(e => {
		if (!e.external || (e.key !== keyOf(AGENT_CENTRAL_SESSIONS_STORAGE_KEY) && e.key !== keyOf(AGENT_CENTRAL_DELETED_SESSIONS_STORAGE_KEY))) {
			return;
		}
		const changed = store.syncFromStorage();
		if (changed.length) {
			onChanged(changed);
		}
	}));
	return disposables;
}
