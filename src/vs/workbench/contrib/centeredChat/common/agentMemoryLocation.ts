/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-222 (ANYAG-0944): where the memories of one Agent Central chat go, always visible to the user.
 *
 * A chat has ONE base location:
 *   This chat (default)  `<account folder>/memory/chats/<chat-slug>-<short id>/`: the chat's own folder.
 *   Folder               a folder the user picked on the computer (checked: not protected, not inside AnyAgent's own data
 *                        except the account's memory folder).
 * Over time a chat relates to workspaces ("memory places"): each new memory goes where it belongs, decided from explicit
 * facts only: the workspace_id(s) of the tool call (the memory is about that workspace; several: one file in each), the
 * workspace the chat is linked to (the "Workspace" chip) when the AI names the workspace scope; anything else, and
 * anything unclear, goes to the base location. A memory is always stored somewhere. Earlier memories stay where they
 * were saved (nothing moves by itself).
 * The chat keeps its places (the base, Shared, every workspace it saved to or read from). The user can Disconnect a place
 * or one memory (the chat stops reading and writing it; files untouched; Reconnect later) or Delete memory files.
 * The account's `memory/` root is "Shared (all chats)" for lasting preferences.
 * This file holds the pure rules (names, labels, places, the folder checks, the folder browser's filter).
 */

/** The user's choice of the chat's base location. */
export type ChatMemoryChoice =
	| { readonly kind: 'chat' }
	| { readonly kind: 'folder'; readonly path: string };

/** A workspace this chat saved memories to or read them from. */
export interface IChatMemoryPlace {
	/** The workspace code, e.g. "DEMOW". */
	readonly workspace: string;
	/** The user disconnected it: the chat does not read or write it (its files stay). */
	disconnected?: boolean;
	/** When it was first used (ms). */
	readonly at: number;
}

/** What a chat keeps about its memory (saved with the chat). */
export interface IChatMemorySettings {
	/** The user's choice of the base location (undefined: This chat). */
	choice?: ChatMemoryChoice;
	/** The name of the chat's own folder under `memory/chats/`, fixed the first time it is used. */
	folder?: string;
	/** The user allowed the AI to read private memories for this chat (after the identity check). */
	privateAllowed?: boolean;
	/** The workspaces of this chat (saved to or read from), in the order first used. */
	places?: IChatMemoryPlace[];
	/** The user disconnected Shared memory from this chat. */
	sharedDisconnected?: boolean;
	/** Single memories the user disconnected from this chat: `<folder path>/<name>`. */
	offMemories?: string[];
}

/** The chat's base location. */
export type ChatMemoryLocation =
	| { readonly kind: 'chat'; readonly folderName: string }
	| { readonly kind: 'folder'; readonly path: string };

/** The subfolder of the account's memory folder that holds the chats' own folders. */
export const CHAT_MEMORY_SUBFOLDER = 'chats';

/** The longest slug part of a chat's folder name. */
const SLUG_MAX = 40;

/** A short, readable id from the chat's id: its last 6 letters or digits (lower case). */
export function shortChatId(sessionId: string): string {
	const clean = (sessionId || '').toLowerCase().replace(/[^a-z0-9]/g, '');
	return clean.slice(-6) || 'chat';
}

/**
 * The folder name of a chat's own memory: a slug of the chat's name plus a short id, e.g. "plan-the-week-a1b2c3". A chat
 * without a usable name gets "chat-<short id>".
 */
export function chatMemoryFolderName(title: string, sessionId: string): string {
	const slug = (title || '').toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, SLUG_MAX).replace(/-+$/g, '');
	const name = slug && slug !== 'new-chat' && slug !== 'untitled-chat' ? slug : 'chat';
	return `${name}-${shortChatId(sessionId)}`;
}

/**
 * UI-200 (ANYAG-0957): the folder name of a chat that has no message yet ("new-chat-<short id>"). It is what the chip
 * shows (and Copy path copies) before the first message; once the user used it (a choice, Copy path, Open folder) it is
 * kept for the chat, so the path never changes after it was shown.
 */
export function newChatMemoryFolderName(id: string): string {
	return `new-chat-${shortChatId(id)}`;
}

/**
 * UI-200: what a web chat chose for its memory before its first message (kept on the website, sent with the first
 * chat.send): the draft id of the new chat (its folder is "new-chat-<short id>") and the base location the user picked.
 */
export interface IPendingChatMemory {
	readonly draftId: string;
	readonly choice?: ChatMemoryChoice;
}

/** UI-200: the pending memory choice sent with a first message, checked (undefined when it is not one). */
export function parsePendingChatMemory(raw: unknown): IPendingChatMemory | undefined {
	const p = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
	// the website sends draft_id; the request plan passes it on already read (draftId)
	const given = typeof p?.draft_id === 'string' ? p.draft_id : p?.draftId;
	const draftId = typeof given === 'string' && /^[A-Za-z0-9_-]{4,64}$/.test(given) ? given : undefined;
	if (!draftId) {
		return undefined;
	}
	const c = p?.choice && typeof p.choice === 'object' && !Array.isArray(p.choice) ? p.choice as Record<string, unknown> : undefined;
	if (c?.kind === 'folder' && typeof c.path === 'string' && c.path.trim() && c.path.length <= 1000) {
		return { draftId, choice: { kind: 'folder', path: c.path } };
	}
	return c?.kind === 'chat' ? { draftId, choice: { kind: 'chat' } } : { draftId };
}

/** UI-200: the settings a new chat starts with from a pending choice (its folder name fixed; the choice, if any). */
export function settingsFromPending(pending: IPendingChatMemory, checkedChoice: ChatMemoryChoice | undefined): IChatMemorySettings {
	return { folder: newChatMemoryFolderName(pending.draftId), ...(checkedChoice && checkedChoice.kind !== 'chat' ? { choice: checkedChoice } : {}) };
}

/** True for a folder name {@link chatMemoryFolderName} could have made (a plain name, never a path). */
export function isChatMemoryFolderName(name: unknown): name is string {
	return typeof name === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && name.length <= 60;
}

/** The chat's base location: the folder the user picked, else its own folder. */
export function effectiveChatMemoryLocation(settings: IChatMemorySettings | undefined, title: string, sessionId: string): ChatMemoryLocation {
	const folderName = isChatMemoryFolderName(settings?.folder) ? settings.folder : chatMemoryFolderName(title, sessionId);
	const c = settings?.choice;
	if (c?.kind === 'folder' && c.path) {
		return { kind: 'folder', path: c.path };
	}
	return { kind: 'chat', folderName };
}

/** A key that is the same for the same base location ("chat", "folder:/a/b"). */
export function chatMemoryLocationKey(loc: ChatMemoryLocation): string {
	return loc.kind === 'chat' ? 'chat' : `folder:${loc.path}`;
}

/** A path with the home folder as `~` (for labels; tooltips keep the full path). */
export function tildePath(path: string, home: string | undefined): string {
	const h = (home || '').replace(/[\\/]+$/, '');
	if (h && (path === h || path.startsWith(`${h}/`) || path.startsWith(`${h}\\`))) {
		return `~${path.slice(h.length)}`;
	}
	return path;
}

/** The words of a base location: "This chat", "~/Notes/ai". */
export function chatMemoryLocationLabel(loc: ChatMemoryLocation, home: string | undefined): string {
	return loc.kind === 'chat' ? 'This chat' : tildePath(loc.path, home);
}

/** The words of a workspace place: "Workspace DEMOW". */
export function workspacePlaceLabel(code: string): string {
	return `Workspace ${code.toUpperCase()}`;
}

/** The chip's text: "Memory: This chat", "Memory: This chat + DEMOW, FIRST". */
export function chatMemoryChipText(label: string, workspaces: readonly string[] = []): string {
	return `Memory: ${label}${workspaces.length ? ` + ${workspaces.join(', ')}` : ''}`;
}

/** The chip's tooltip: the full paths and what clicking does. */
export function chatMemoryChipTooltip(label: string, folder: string, places: readonly { readonly label: string; readonly folder: string; readonly disconnected?: boolean }[] = []): string {
	const lines = [`New memories of this chat go to ${label}:`, folder];
	if (places.length) {
		lines.push('A memory about a workspace goes to that workspace:');
		for (const p of places) {
			lines.push(`${p.label}${p.disconnected ? ' (disconnected)' : ''}: ${p.folder}`);
		}
	}
	lines.push('Click to open the folder, manage the memories or change where they go.');
	return lines.join('\n');
}

/** The step row's note of a memory write: "Saved to This chat: reply-in-english.md". */
export function memorySavedNote(done: 'added' | 'updated' | 'deleted', label: string, fileName: string): string {
	return `${done === 'deleted' ? 'Deleted from' : done === 'updated' ? 'Updated in' : 'Saved to'} ${label}: ${fileName}`;
}

/** The workspace codes a tool call names ("DEMOW", "DEMOW, FIRST", ["A", "B"]), upper case, each once. */
export function workspaceIdsOf(raw: unknown): string[] {
	const parts = Array.isArray(raw) ? raw.map(x => String(x ?? '')) : typeof raw === 'string' ? raw.split(/[,;]/) : [];
	const out: string[] = [];
	for (const p of parts) {
		const t = p.trim();
		if (t && !out.some(x => x.toLowerCase() === t.toLowerCase())) {
			out.push(t);
		}
	}
	return out;
}

/** Adds a workspace to the chat's places (once; a disconnected one stays disconnected). True when it was new. */
export function addChatMemoryPlace(settings: IChatMemorySettings, workspace: string, now: number): boolean {
	const code = workspace.trim().toUpperCase();
	if (!code) {
		return false;
	}
	const places = settings.places ??= [];
	if (places.some(p => p.workspace === code)) {
		return false;
	}
	places.push({ workspace: code, at: now });
	return true;
}

/** True when the chat may not use the workspace (the user disconnected it). */
export function isPlaceDisconnected(settings: IChatMemorySettings | undefined, workspace: string): boolean {
	const code = workspace.trim().toUpperCase();
	return !!settings?.places?.some(p => p.workspace === code && p.disconnected);
}

/** The key of one memory for {@link IChatMemorySettings.offMemories}. */
export function memoryOffKey(folder: string, name: string): string {
	return `${folder.replace(/[\\/]+$/, '')}/${name}`;
}

/** True when the user disconnected this memory from the chat. */
export function isMemoryOff(settings: IChatMemorySettings | undefined, folder: string, name: string): boolean {
	return !!settings?.offMemories?.includes(memoryOffKey(folder, name));
}

// ---------------------------------------------------------------------------------------------------------------------
// A folder the user picks
// ---------------------------------------------------------------------------------------------------------------------

export interface ICustomFolderRules {
	/** The home folder (for `~`). */
	readonly home: string;
	/** AnyAgent's own data folders (the global folder, the app's user data); a memory folder may not be inside them ... */
	readonly appData: readonly string[];
	/** ... except inside these (the account's memory folder). */
	readonly allowedInside: readonly string[];
	/** Paths compare without case (macOS, Windows). */
	readonly ignoreCase?: boolean;
}

/** A clean absolute path ('/'-separated; no trailing '/', no '.' or '..' parts); undefined when it is not absolute. */
export function cleanFolderPath(raw: string, home: string): string | undefined {
	let p = (raw || '').trim().replace(/\\/g, '/');
	if (!p) {
		return undefined;
	}
	if (p === '~' || p.startsWith('~/')) {
		p = `${home.replace(/[\\/]+$/, '')}${p.slice(1)}`;
	}
	if (!p.startsWith('/') && !/^[a-zA-Z]:\//.test(p)) {
		return undefined;
	}
	const drive = /^[a-zA-Z]:/.test(p) ? p.slice(0, 2) : '';
	const parts: string[] = [];
	for (const part of p.slice(drive.length).split('/')) {
		if (!part || part === '.') {
			continue;
		}
		if (part === '..') {
			parts.pop();
			continue;
		}
		parts.push(part);
	}
	return `${drive}/${parts.join('/')}`;
}

function isInside(path: string, folder: string, ignoreCase: boolean): boolean {
	const a = ignoreCase ? path.toLowerCase() : path;
	const b = (ignoreCase ? folder.toLowerCase() : folder).replace(/\/+$/, '');
	return a === b || a.startsWith(`${b}/`);
}

/** True when `path` is AnyAgent's own data (and not inside an allowed folder such as the account's memory). */
export function isAppDataPath(path: string, rules: ICustomFolderRules): boolean {
	const ic = !!rules.ignoreCase;
	const clean = (p: string) => cleanFolderPath(p, rules.home) ?? p;
	if (rules.allowedInside.some(a => isInside(path, clean(a), ic))) {
		return false;
	}
	return rules.appData.some(a => isInside(path, clean(a), ic));
}

/**
 * The first check of a folder the user picked for a chat's memory (the rest needs the disk and the protected
 * locations): an absolute path (or `~/...`), not the top folder or the home folder itself, not inside AnyAgent's own data
 * (the account's memory folder is fine). One plain sentence when it is refused.
 */
export function checkCustomFolderPath(raw: string, rules: ICustomFolderRules): { readonly ok: true; readonly path: string } | { readonly ok: false; readonly error: string } {
	const path = cleanFolderPath(raw, rules.home);
	if (!path) {
		return { ok: false, error: `"${raw}" is not a full folder path. Give the whole path, e.g. ~/Notes/ai or /Users/me/Notes/ai.` };
	}
	const home = cleanFolderPath(rules.home, rules.home) ?? rules.home;
	if (path === '/' || /^[a-zA-Z]:\/$/.test(path) || isInside(home, path, !!rules.ignoreCase)) {
		return { ok: false, error: `${path} is too wide for memories. Pick or make a folder inside it, e.g. ${tildePath(`${home}/Notes/ai`, rules.home)}.` };
	}
	if (isAppDataPath(path, rules)) {
		return { ok: false, error: `${path} is inside AnyAgent's own data. Pick a folder of your own, e.g. ${tildePath(`${home}/Notes/ai`, rules.home)}.` };
	}
	return { ok: true, path };
}

// ---------------------------------------------------------------------------------------------------------------------
// The folder browser of AnyAgent Web ("Choose folder…" on the phone)
// ---------------------------------------------------------------------------------------------------------------------

/** One folder the browser shows. */
export interface IWebFolderEntry {
	readonly name: string;
	/** The folder's path with the home folder as `~`. */
	readonly path: string;
}

/** What the folder browser gets for one folder (read only: folders only). */
export interface IWebFolderListing {
	/** The folder shown, with the home folder as `~`. */
	readonly path: string;
	/** The folder above (undefined at the home folder: the browser does not go above it). */
	readonly parent?: string;
	readonly folders: readonly IWebFolderEntry[];
	/** How many folders were left out (protected locations and AnyAgent's own data are never named). */
	readonly hidden: number;
	/** More folders than the list holds. */
	readonly truncated?: boolean;
}

/** At most this many folders per listing. */
export const WEB_FOLDER_LIST_MAX = 300;

/**
 * The folders of one listing for the browser: folders only, no hidden ones (".name"), none that are protected or
 * AnyAgent's own data (`hide`), sorted by name. The browser never goes above the home folder.
 */
export function webFolderListing(folder: string, children: readonly { readonly name: string; readonly isDirectory: boolean }[], home: string, hide: (path: string) => boolean): IWebFolderListing {
	const base = folder.replace(/\/+$/, '') || '/';
	const join = (n: string) => base === '/' ? `/${n}` : `${base}/${n}`;
	const dirs = children.filter(c => c.isDirectory && !c.name.startsWith('.')).map(c => c.name).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
	const shown: IWebFolderEntry[] = [];
	let hidden = 0;
	for (const name of dirs) {
		if (hide(join(name))) {
			hidden++;
			continue;
		}
		shown.push({ name, path: tildePath(join(name), home) });
	}
	const homeClean = home.replace(/\/+$/, '');
	const atHome = base === homeClean;
	const parent = atHome || !base.startsWith(`${homeClean}/`) ? undefined : base.slice(0, base.lastIndexOf('/')) || '/';
	return {
		path: tildePath(base, home),
		...(parent ? { parent: tildePath(parent, home) } : {}),
		folders: shown.slice(0, WEB_FOLDER_LIST_MAX),
		hidden,
		...(shown.length > WEB_FOLDER_LIST_MAX ? { truncated: true } : {})
	};
}

/** True for a plain new folder name ("New folder" on the web): no path parts, not hidden. */
export function isPlainFolderName(name: unknown): name is string {
	return typeof name === 'string' && name.trim() === name && name.length > 0 && name.length <= 120 && !/[\\/:*?"<>|]/.test(name) && ![...name].some(ch => ch.charCodeAt(0) < 32) && !name.startsWith('.');
}
