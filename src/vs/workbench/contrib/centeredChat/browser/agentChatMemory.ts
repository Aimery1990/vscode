/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { chatDisplayName } from '../common/agentCentralSessions.js';
import { IAgentMemoryService, IChatMemoryRef, IMemoryRecord, IResolvedChatMemory, MemoryFolderStore, MemoryScope, parseChatSource } from '../common/agentMemory.js';
import {
	addChatMemoryPlace, ChatMemoryChoice, chatMemoryFolderName, IChatMemorySettings, isChatMemoryFolderName, isMemoryOff, memoryOffKey, newChatMemoryFolderName, workspacePlaceLabel
} from '../common/agentMemoryLocation.js';

/*
 * CI-222 (ANYAG-0944): the memory of each Agent Central chat, shared by the chat (chip, step rows), the Memory panel and
 * AnyAgent Web: its base location (This chat or a folder the user picked), its memory places (Shared and every
 * workspace it saved to or read from), Disconnect / Reconnect of a place or one memory, Delete. Kept with the chat
 * (`memory` of the saved chat); see agentMemoryLocation.
 */

/** The part of a saved chat the controller uses. */
export interface IChatMemorySession {
	readonly id: string;
	readonly title: string;
	readonly customTitle?: string;
	readonly messages: readonly unknown[];
	memory?: IChatMemorySettings;
}

/** One memory of a place, with whether this chat may use it. */
export interface IChatMemoryItem extends IMemoryRecord {
	/** The user disconnected this memory from the chat. */
	readonly off?: boolean;
	/** This chat wrote it (its source). */
	readonly mine?: boolean;
}

/** One memory place of the chat (a group of the Memory panel / the web Memory list). */
export interface IChatMemoryGroup {
	/** "chat" (the base location), "shared", "workspace:<CODE>" */
	readonly key: string;
	readonly scope: MemoryScope;
	readonly label: string;
	readonly store?: MemoryFolderStore;
	readonly memories: IChatMemoryItem[];
	readonly error?: string;
	/** The base location (new memories that are about no workspace go here). */
	readonly here?: boolean;
	/** The workspace code of a workspace place. */
	readonly workspace?: string;
	/** The user disconnected this place from the chat. */
	readonly disconnected?: boolean;
	/** The workspace the chat is linked to now (the "Workspace" chip). */
	readonly linked?: boolean;
}

export interface IChatMemoryHost {
	session(id: string): IChatMemorySession | undefined;
	/** The workspace the chat is linked to now (the "Workspace" chip), or undefined. */
	linkedWorkspace(id: string): string | undefined;
	/** Saves the chats (the chat's memory settings changed). */
	save(id: string): void;
}

export class ChatMemoryController {

	constructor(private readonly memory: IAgentMemoryService, private readonly host: IChatMemoryHost) { }

	/** What decides where the chat's memories go. The chat's own folder name is fixed once the chat has messages. */
	ref(id: string): IChatMemoryRef | undefined {
		const s = this.host.session(id);
		if (!s) {
			return undefined;
		}
		const title = chatDisplayName(s);
		if (s.messages.length && !isChatMemoryFolderName(s.memory?.folder)) {
			s.memory = { ...(s.memory ?? {}), folder: chatMemoryFolderName(title, s.id) };
		}
		// UI-200: a chat with no message yet: the provisional "new-chat-<id>" folder (kept once the user used it)
		const settings = !s.messages.length && !isChatMemoryFolderName(s.memory?.folder) ? { ...(s.memory ?? {}), folder: newChatMemoryFolderName(s.id) } : s.memory;
		return { sessionId: s.id, title, settings, workspace: this.host.linkedWorkspace(id) };
	}

	/**
	 * UI-200: the user used the chat's memory before its first message (a choice, Copy path, Open folder): its folder
	 * name is kept from now on, so the path they saw stays the chat's folder.
	 */
	pinFolder(id: string): void {
		const s = this.host.session(id);
		if (s && !isChatMemoryFolderName(s.memory?.folder)) {
			s.memory = { ...(s.memory ?? {}), folder: s.messages.length ? chatMemoryFolderName(chatDisplayName(s), s.id) : newChatMemoryFolderName(s.id) };
			this.host.save(id);
		}
	}

	/** The chat's base location. */
	async resolve(id: string): Promise<IResolvedChatMemory | { readonly ok: false; readonly error: string }> {
		const ref = this.ref(id);
		return ref ? this.memory.resolveChatLocation(ref) : { ok: false, error: 'This chat is not on the computer any more.' };
	}

	private settings(id: string): IChatMemorySettings | undefined {
		const s = this.host.session(id);
		if (!s) {
			return undefined;
		}
		s.memory ??= {};
		return s.memory;
	}

	/** The chat saved to or read from a workspace: it is one of its places from now on. */
	notePlace(id: string, workspace: string): void {
		const st = this.settings(id);
		if (st && addChatMemoryPlace(st, workspace, Date.now())) {
			this.host.save(id);
		}
	}

	/** The connected workspaces of the chat (the linked one first), for the chip. */
	connectedWorkspaces(id: string): string[] {
		const st = this.host.session(id)?.memory;
		const out: string[] = [];
		for (const c of [this.host.linkedWorkspace(id), ...(st?.places ?? []).filter(p => !p.disconnected).map(p => p.workspace)]) {
			const code = c?.toUpperCase();
			if (code && !out.includes(code) && !st?.places?.some(p => p.workspace === code && p.disconnected)) {
				out.push(code);
			}
		}
		return out;
	}

	/** The user picked the base location ("Save to": This chat or a folder; a folder is checked and made before). */
	async setChoice(id: string, choice: ChatMemoryChoice): Promise<void> {
		const s = this.host.session(id);
		if (!s) {
			throw new Error('This chat is not on the computer any more.');
		}
		this.pinFolder(id);
		s.memory = { ...(s.memory ?? {}), choice };
		this.host.save(id);
	}

	/** Disconnect / Reconnect a place ("shared" or "workspace:<CODE>"): the chat stops / starts using it; files stay. */
	setPlaceDisconnected(id: string, key: string, off: boolean): void {
		const st = this.settings(id);
		if (!st) {
			throw new Error('This chat is not on the computer any more.');
		}
		if (key === 'shared') {
			st.sharedDisconnected = off || undefined;
		} else {
			const m = /^workspace:([A-Za-z0-9_-]{1,40})$/.exec(key);
			if (!m) {
				throw new Error(key === 'chat' ? 'The base memory of a chat cannot be disconnected: new memories must go somewhere. Pick another folder with "Save to".' : `Unknown memory place "${key}".`);
			}
			const code = m[1].toUpperCase();
			addChatMemoryPlace(st, code, Date.now());
			const place = st.places!.find(p => p.workspace === code)!;
			place.disconnected = off || undefined;
		}
		this.host.save(id);
		this.memory.notifyChanged();
	}

	/** Disconnect / Reconnect one memory from this chat (the file stays). */
	setMemoryOff(id: string, store: MemoryFolderStore, name: string, off: boolean): void {
		const st = this.settings(id);
		if (!st) {
			throw new Error('This chat is not on the computer any more.');
		}
		const key = memoryOffKey(store.folder.fsPath, name);
		const list = (st.offMemories ?? []).filter(k => k !== key);
		st.offMemories = off ? [...list, key] : list.length ? list : undefined;
		this.host.save(id);
		this.memory.notifyChanged();
	}

	/** The chat's own folder ("This chat"), also when its base location is a folder now. */
	ownStore(id: string): MemoryFolderStore | undefined {
		const ref = this.ref(id);
		if (!ref) {
			return undefined;
		}
		const folder = isChatMemoryFolderName(ref.settings?.folder) ? ref.settings.folder : chatMemoryFolderName(ref.title, ref.sessionId);
		return this.memory.storeFolder('chat', URI.joinPath(this.memory.chatsFolder(), folder));
	}

	/**
	 * The memories this chat wrote in one place (`key`), or in all its places: everything in its own folder, and elsewhere
	 * the ones with this chat as source. Exactly these files are deleted by "Delete all of this chat".
	 */
	async chatMemories(id: string, key?: string): Promise<{ store: MemoryFolderStore; names: string[] }[]> {
		const out: { store: MemoryFolderStore; names: string[] }[] = [];
		const seen = new Set<string>();
		const add = async (store: MemoryFolderStore | undefined, all: boolean) => {
			if (!store || seen.has(store.folder.toString())) {
				return;
			}
			seen.add(store.folder.toString());
			const names = (await store.list().catch(() => [] as IMemoryRecord[])).filter(m => all || parseChatSource(m.source)?.sessionId === id).map(m => m.name);
			if (names.length) {
				out.push({ store, names });
			}
		};
		if (!key || key === 'chat') {
			const own = this.ownStore(id);
			await add(own, true);
			const base = await this.resolve(id);
			if (base.ok) {
				await add(base.store, base.store.scope === 'chat');
			}
		}
		if (!key || key === 'shared') {
			await add(this.memory.storeFolder('user', this.memory.userFolder()), false);
		}
		const codes = key?.startsWith('workspace:') ? [key.slice('workspace:'.length)] : key ? [] : (this.host.session(id)?.memory?.places ?? []).map(p => p.workspace);
		for (const code of codes) {
			const ws = await this.memory.storeFor('workspace', code, undefined);
			if (ws.ok) {
				await add(ws.store, false);
			}
		}
		return out;
	}

	async countChatMemories(id: string, key?: string): Promise<number> {
		return (await this.chatMemories(id, key)).reduce((n, g) => n + g.names.length, 0);
	}

	/** The exact files "Delete all of this chat" would remove (the confirmation names them). */
	async chatMemoryFiles(id: string, key?: string): Promise<string[]> {
		return (await this.chatMemories(id, key)).flatMap(g => g.names.map(n => g.store.fileOf(n).fsPath));
	}

	/** Deletes the memories of this chat (in one place, or everywhere); returns how many. */
	async deleteChatMemories(id: string, key?: string): Promise<number> {
		let n = 0;
		for (const g of await this.chatMemories(id, key)) {
			n += (await g.store.deleteMany(g.names)).length;
		}
		this.memory.notifyChanged();
		return n;
	}

	/**
	 * The places of the Memory panel: the base location, Shared, and each workspace of the chat (the linked one and the
	 * ones it used; disconnected ones too, shown as disconnected). `onlyHere`: the base location and Shared.
	 */
	async groups(id: string | undefined, onlyHere = false): Promise<IChatMemoryGroup[]> {
		const groups: IChatMemoryGroup[] = [];
		const st = id ? this.host.session(id)?.memory : undefined;
		const read = async (store: MemoryFolderStore) => {
			try {
				const all = await store.list();
				return { memories: all.map(m => ({ ...m, ...(isMemoryOff(st, store.folder.fsPath, m.name) ? { off: true } : {}), ...(id && parseChatSource(m.source)?.sessionId === id ? { mine: true } : {}) })) };
			} catch (err) {
				return { memories: [], error: `Could not read the memories. Original error: ${(err as Error)?.message || err}` };
			}
		};
		const here = id ? await this.resolve(id) : undefined;
		if (here?.ok) {
			groups.push({ key: 'chat', scope: here.store.scope, label: here.label, store: here.store, here: true, ...(await read(here.store)) });
		} else if (here && !here.ok) {
			groups.push({ key: 'chat', scope: 'chat', label: 'This chat', memories: [], error: here.error, here: true });
		}
		const shared = this.memory.storeFolder('user', this.memory.userFolder());
		groups.push({ key: 'shared', scope: 'user', label: 'Shared (all chats)', store: shared, ...(st?.sharedDisconnected ? { disconnected: true } : {}), ...(await read(shared)) });
		if (onlyHere || !id) {
			return groups;
		}
		const linked = this.host.linkedWorkspace(id)?.toUpperCase();
		const codes: string[] = [];
		for (const c of [linked, ...(st?.places ?? []).map(p => p.workspace)]) {
			if (c && !codes.includes(c)) {
				codes.push(c);
			}
		}
		for (const code of codes) {
			const ws = await this.memory.storeFor('workspace', code, undefined);
			const disconnected = !!st?.places?.some(p => p.workspace === code && p.disconnected);
			const base = { key: `workspace:${code}`, scope: 'workspace' as MemoryScope, workspace: code, ...(disconnected ? { disconnected: true } : {}), ...(code === linked ? { linked: true } : {}) };
			if (ws.ok) {
				groups.push({ ...base, label: ws.label, store: ws.store, ...(await read(ws.store)) });
			} else {
				groups.push({ ...base, label: workspacePlaceLabel(code), memories: [], error: ws.error });
			}
		}
		return groups;
	}

	/** The store of a place key ("chat", "shared", "workspace:<CODE>") for a delete / Private / Disconnect. */
	async storeOfKey(id: string | undefined, key: string): Promise<MemoryFolderStore> {
		if (key === 'shared' || key === 'user') {
			return this.memory.storeFolder('user', this.memory.userFolder());
		}
		if (key === 'chat') {
			const here = id ? await this.resolve(id) : undefined;
			if (!here?.ok) {
				throw new Error(here?.error ?? 'Open a chat first.');
			}
			return here.store;
		}
		const m = /^workspace:([A-Za-z0-9_-]{1,40})$/.exec(key);
		if (m) {
			const ws = await this.memory.storeFor('workspace', m[1], undefined);
			if (!ws.ok) {
				throw new Error(ws.error);
			}
			return ws.store;
		}
		throw new Error(`Unknown memory place "${key}".`);
	}
}
