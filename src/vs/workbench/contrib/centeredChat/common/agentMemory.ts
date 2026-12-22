/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ChatMemoryLocation, IChatMemorySettings, IWebFolderListing } from './agentMemoryLocation.js';

/*
 * CI-161 (ANYAG-0702): long-term memory of Agent Central (memory phase P2).
 *
 * Two scopes, each a folder of plain Markdown files the user can also edit by hand:
 *   User       `<AnyAgent global folder>/memory/` (default `~/.anyagent/memory/`): the user's own preferences.
 *   Workspace  `<workspace folder>/.agents/memory/`: the conventions and decisions of one workspace.
 * One file per memory, `<name>.md`, with a front matter (name, description, type, created, updated, source) and the
 * memory text as body. `MEMORY.md` in the same folder is the index, one line per memory:
 *   - [name](name.md) — description
 * The index is rebuilt from the memory files every time a memory is added, changed or deleted.
 *
 * This file has the pure rules (parse / write a memory, the index, the secret check, the system prompt block) and the
 * store that applies them to a folder through a small file access interface (the desktop gives it the file service;
 * the unit tests give it a map). Workflow AI Agent / AI Prompt cards never use memory: only Agent Central does.
 */

/**
 * CI-222 (ANYAG-0944): where a memory folder belongs. `user` = Shared (all chats; the account's `memory/` root, the user's
 * lasting preferences), `workspace` = `<workspace>/.agents/memory/`, `chat` = one chat's own folder
 * (`<account>/memory/chats/<chat-slug>-<short id>/`), `folder` = a folder the user picked for a chat.
 */
export type MemoryScope = 'user' | 'workspace' | 'chat' | 'folder';
/** CI-199: `project` = what the AI learned about a code folder of the workspace (how it is built, where things are). */
export type MemoryType = 'preference' | 'correction' | 'decision' | 'fact' | 'project';

export const MEMORY_SCOPES: readonly MemoryScope[] = ['user', 'workspace', 'chat', 'folder'];
export const MEMORY_TYPES: readonly MemoryType[] = ['preference', 'correction', 'decision', 'fact', 'project'];
export const MEMORY_INDEX_FILE = 'MEMORY.md';
/** At most this many lines of one scope's index go into the system prompt. */
export const MEMORY_INDEX_MAX_LINES = 200;
/** A memory's text may not be longer than this (memories are short notes). */
export const MEMORY_BODY_MAX_CHARS = 8000;
/** The folder of a workspace's memories, below the workspace folder. */
export const WORKSPACE_MEMORY_SUBPATH = ['.agents', 'memory'] as const;
/** The folder of the user's memories, below the AnyAgent global folder. */
export const USER_MEMORY_SUBFOLDER = 'memory';

/** Env var that replaces the User memory folder (tests run on a temporary folder). */
export const MEMORY_USER_ROOT_ENV = 'ANYAGENT_MEMORY_USER_ROOT';
/** Hidden setting (application storage) that replaces the User memory folder; the env var wins. */
export const MEMORY_USER_ROOT_STORAGE_KEY = 'anyagent.memory.userRoot';
/** The "Use memory" switch of the Memory panel (application storage, on when never set). */
export const MEMORY_ENABLED_STORAGE_KEY = 'anyagent.memory.enabled';

export const MEMORY_LIST_TOOL_ID = 'anyagent_memory_list';
export const MEMORY_READ_TOOL_ID = 'anyagent_memory_read';
export const MEMORY_WRITE_TOOL_ID = 'anyagent_memory_write';
export const MEMORY_TOOL_IDS: readonly string[] = [MEMORY_LIST_TOOL_ID, MEMORY_READ_TOOL_ID, MEMORY_WRITE_TOOL_ID];
/** CI-162 (ANYAG-0708): searches the saved Agent Central chats (read only). */
export const CHAT_HISTORY_SEARCH_TOOL_ID = 'anyagent_search_chat_history';

export interface IMemoryRecord {
	readonly scope: MemoryScope;
	/** The file name without `.md`: lower case letters, digits and `-`. */
	readonly name: string;
	readonly description: string;
	readonly type: MemoryType;
	readonly created: string;
	readonly updated: string;
	/** Where the memory came from, e.g. `Agent Central chat "Plan the week" 2026-12-14 (session: session_123)`. */
	readonly source: string;
	readonly body: string;
	/** The memory file (absolute path). */
	readonly file: string;
	/**
	 * CI-222: a private memory (`private: true` in its front matter): never in the prompt or the index the AI sees; the AI
	 * reads it only after the user allowed it (PIN / Touch ID).
	 */
	readonly private?: boolean;
}

/** CI-222: the words for a scope in the app ("Shared", "Workspace", "This chat", "Folder"). */
export function memoryScopeWords(scope: MemoryScope): string {
	return scope === 'user' ? 'Shared' : scope === 'workspace' ? 'Workspace' : scope === 'chat' ? 'This chat' : 'Folder';
}

/** The chat a memory was written from (the Memory panel jumps back to it). */
export interface IMemoryChatSource {
	readonly sessionId: string;
	readonly title: string;
	/** `YYYY-MM-DD` */
	readonly date: string;
}

export const MEMORY_OFF_MESSAGE = 'Memory is off: the user turned off "Use memory" in Agent Central (Memory button). Nothing is read or saved. Tell the user they can turn it on there.';

// ---------------------------------------------------------------------------------------------------------------
// Names, dates, sources
// ---------------------------------------------------------------------------------------------------------------

/**
 * The file name of a memory from what the AI or the user typed: lower case, every run of other characters becomes one
 * `-`, at most 60 characters ("Favourite test colour" -> "favourite-test-colour"). Empty when nothing is left.
 */
export function normalizeMemoryName(raw: unknown): string {
	const text = String(raw ?? '').trim().replace(/\.md$/i, '').toLowerCase();
	return text.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/g, '');
}

export function isMemoryScope(value: unknown): value is MemoryScope {
	return value === 'user' || value === 'workspace' || value === 'chat' || value === 'folder';
}

export function isMemoryType(value: unknown): value is MemoryType {
	return typeof value === 'string' && (MEMORY_TYPES as readonly string[]).includes(value);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** `YYYY-MM-DD HH:mm:ss` in local time. */
export function formatMemoryTime(date: Date): string {
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** The `source` text of a memory written from an Agent Central chat. */
export function formatChatSource(source: IMemoryChatSource): string {
	const title = source.title.replace(/["\s]+/g, ' ').trim() || 'New chat';
	return `Agent Central chat "${title}" ${source.date} (session: ${source.sessionId})`;
}

/** The chat of a `source` text written by {@link formatChatSource}, or undefined when it is not a chat. */
export function parseChatSource(source: string): IMemoryChatSource | undefined {
	const m = /^Agent Central chat "(.*)" (\d{4}-\d{2}-\d{2}) \(session: ([^)\s]+)\)\s*$/.exec(source.trim());
	return m ? { title: m[1], date: m[2], sessionId: m[3] } : undefined;
}

/** One line of text: newlines and runs of spaces become one space. */
function oneLine(text: string): string {
	return text.replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------------------------------------------
// Memory file: front matter + body
// ---------------------------------------------------------------------------------------------------------------

export interface IParsedMemoryFile {
	readonly name?: string;
	readonly description?: string;
	readonly type?: string;
	readonly created?: string;
	readonly updated?: string;
	readonly source?: string;
	/** CI-222: `private: true` */
	readonly private?: boolean;
	readonly body: string;
}

function unquote(value: string): string {
	const v = value.trim();
	if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
		try {
			const parsed = JSON.parse(v);
			if (typeof parsed === 'string') {
				return parsed;
			}
		} catch { /* keep as typed */ }
	}
	if (v.length >= 2 && v.startsWith('\'') && v.endsWith('\'')) {
		return v.slice(1, -1).replace(/''/g, '\'');
	}
	return v;
}

/** Reads a memory file. A file without a front matter is all body (a hand-written note still counts). */
export function parseMemoryFile(text: string): IParsedMemoryFile {
	const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
	const m = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)([\s\S]*)$/.exec(normalized);
	if (!m) {
		return { body: normalized.trim() };
	}
	const fields: Record<string, string> = {};
	for (const line of m[1].split('\n')) {
		const kv = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s?(.*)$/.exec(line);
		if (kv) {
			fields[kv[1].toLowerCase()] = unquote(kv[2]);
		}
	}
	const priv = /^(true|yes)$/i.test((fields.private ?? '').trim());
	return { name: fields.name, description: fields.description, type: fields.type, created: fields.created, updated: fields.updated, source: fields.source, ...(priv ? { private: true } : {}), body: m[2].replace(/^\n+/, '').replace(/\s+$/, '') };
}

/** A front matter value on one line; quoted (JSON style) only when YAML would misread it. */
function fmValue(value: string): string {
	const v = oneLine(value);
	return v === '' || /^[\s"'`{[>|&*!%@#-]|: | #|:$/.test(v) ? JSON.stringify(v) : v;
}

/** The text of a memory file. */
export function serializeMemoryFile(m: Pick<IMemoryRecord, 'name' | 'description' | 'type' | 'created' | 'updated' | 'source' | 'body' | 'private'>): string {
	return [
		'---',
		`name: ${fmValue(m.name)}`,
		`description: ${fmValue(m.description)}`,
		`type: ${m.type}`,
		`created: ${fmValue(m.created)}`,
		`updated: ${fmValue(m.updated)}`,
		`source: ${fmValue(m.source)}`,
		// CI-222: visible in the file (the user can also set it by hand)
		...(m.private ? ['private: true'] : []),
		'---',
		m.body.replace(/\r\n/g, '\n').trim(),
		''
	].join('\n');
}

// ---------------------------------------------------------------------------------------------------------------
// Index
// ---------------------------------------------------------------------------------------------------------------

/** Newest first, then by name. */
export function sortMemories<T extends Pick<IMemoryRecord, 'name' | 'updated'>>(memories: readonly T[]): T[] {
	return [...memories].sort((a, b) => (b.updated || '').localeCompare(a.updated || '') || a.name.localeCompare(b.name));
}

/** One index line: `- [name](name.md) — description`. */
export function memoryIndexLine(m: Pick<IMemoryRecord, 'name' | 'description'>): string {
	const description = oneLine(m.description) || '(no description)';
	return `- [${m.name}](${m.name}.md) — ${description}`;
}

/** CI-222: the heading of a folder's `MEMORY.md`. */
function indexHeading(scope: MemoryScope): string {
	return scope === 'user' ? 'Shared memory (all chats)' : scope === 'workspace' ? 'Workspace memory' : scope === 'chat' ? 'Memory of one chat' : 'Memory';
}

/**
 * The text of `MEMORY.md`: a heading, one plain line, then one line per memory (newest first). CI-222: private memories
 * are not listed (one line says how many there are).
 */
export function buildMemoryIndex(scope: MemoryScope, memories: readonly Pick<IMemoryRecord, 'name' | 'description' | 'updated' | 'private'>[]): string {
	const shown = memories.filter(m => !m.private);
	const hidden = memories.length - shown.length;
	const lines = sortMemories(shown).map(memoryIndexLine);
	return [
		`# ${indexHeading(scope)}`,
		'',
		'One line per memory. AnyAgent rebuilds this list from the memory files whenever a memory is added, changed or deleted.',
		...(hidden ? ['', privateCountLine(hidden)] : []),
		'',
		...lines,
		''
	].join('\n');
}

/** CI-222: "2 private memories are not listed here." */
export function privateCountLine(n: number): string {
	return `${n} private ${n === 1 ? 'memory is' : 'memories are'} not listed here.`;
}

/**
 * The index lines for the system prompt: at most {@link MEMORY_INDEX_MAX_LINES} lines. When there are more memories, the
 * last line says how many are not shown (the AI can list them with the list tool).
 */
export function capMemoryIndexLines(lines: readonly string[], max = MEMORY_INDEX_MAX_LINES): string[] {
	if (lines.length <= max) {
		return [...lines];
	}
	const shown = lines.slice(0, max - 1);
	return [...shown, `- (${lines.length - shown.length} more memories are not listed here; call ${MEMORY_LIST_TOOL_ID} to see all of them.)`];
}

// ---------------------------------------------------------------------------------------------------------------
// Secrets
// ---------------------------------------------------------------------------------------------------------------

const SECRET_PATTERNS: readonly { readonly re: RegExp; readonly what: string }[] = [
	{ re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, what: 'a private key' },
	{ re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}/, what: 'an API key (sk-...)' },
	{ re: /\bAKIA[0-9A-Z]{16}\b/, what: 'an AWS access key' },
	{ re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/, what: 'a GitHub token' },
	{ re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/, what: 'a Slack token' },
	{ re: /\bAIza[0-9A-Za-z_-]{30,}/, what: 'a Google API key' },
	{ re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/, what: 'a login token (JWT)' },
	{ re: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i, what: 'a bearer token' },
	// "password: hunter22", "api key = abc123xyz", "my token is x9!f..." (the value has a digit or a symbol, so "the token
	// is valid" is not refused)
	{ re: /\b(?:password|passwd|pwd|passcode|api[ _-]?key|apikey|secret|client[ _-]?secret|access[ _-]?key|private[ _-]?key|token|auth[ _-]?token)s?\b\s*(?:is|=|:)\s*["']?(?=[^\s"']*[0-9!@#$%^&*_+=/])[^\s"']{6,}/i, what: 'a password, key or token' }
];

/** True for a long run of letters and digits that looks random (both letters and digits, 32+ characters). */
function looksLikeRandomKey(word: string): boolean {
	return word.length >= 32 && /[A-Za-z]/.test(word) && /\d/.test(word) && !/^[a-z]+(?:-[a-z]+)*$/.test(word);
}

/**
 * Why `text` must not be saved as a memory (it looks like a password, API key or token), or undefined when it is fine.
 * The reason never repeats the secret.
 */
export function findSecretInMemory(text: string): string | undefined {
	for (const p of SECRET_PATTERNS) {
		if (p.re.test(text)) {
			return p.what;
		}
	}
	for (const word of text.split(/[^A-Za-z0-9_+/=-]+/)) {
		if (looksLikeRandomKey(word)) {
			return 'a long random string (it looks like a key or token)';
		}
	}
	return undefined;
}

/** The refusal text for a memory that looks like it holds a secret. */
export function secretRefusal(what: string): string {
	return `Not saved: the memory looks like it contains ${what}. Passwords, API keys and tokens are never kept in memory. Keep secrets in Settings → Credentials instead.`;
}

// ---------------------------------------------------------------------------------------------------------------
// Close names (for "not found")
// ---------------------------------------------------------------------------------------------------------------

function editDistance(a: string, b: string): number {
	const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		let prev = dp[0];
		dp[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const tmp = dp[j];
			dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
			prev = tmp;
		}
	}
	return dp[b.length];
}

/** Up to 5 names close to `wanted` (shared words, one contains the other, or a few letters apart), best first. */
export function closeMemoryNames(wanted: string, names: readonly string[]): string[] {
	const w = normalizeMemoryName(wanted);
	if (!w) {
		return [...names].slice(0, 5);
	}
	const words = new Set(w.split('-').filter(x => x.length > 2));
	const scored = names.map(n => {
		const shared = n.split('-').filter(x => words.has(x)).length;
		const contains = n.includes(w) || w.includes(n);
		const dist = editDistance(w, n);
		const score = (contains ? 10 : 0) + shared * 3 + (dist <= Math.max(2, Math.floor(w.length / 4)) ? 5 : 0);
		return { n, score, dist };
	}).filter(x => x.score > 0);
	scored.sort((a, b) => b.score - a.score || a.dist - b.dist || a.n.localeCompare(b.n));
	return scored.slice(0, 5).map(x => x.n);
}

// ---------------------------------------------------------------------------------------------------------------
// CI-162: a memory change made by the AI in a chat, kept with the answer so the user can Undo it (also after a restart)
// ---------------------------------------------------------------------------------------------------------------

/** One memory write of an Agent Central answer: what the chat's "Memory updated" line shows and what Undo needs. */
export interface IMemoryChange {
	readonly scope: MemoryScope;
	/** The scope folder (absolute path) the memory is in. */
	readonly folder: string;
	readonly name: string;
	readonly done: 'added' | 'updated' | 'deleted';
	/** The memory file before the change (undefined when it was added). */
	readonly before?: string;
	/** The memory file after the change (undefined when it was deleted). */
	readonly after?: string;
	/** When it was written (ms). */
	readonly at: number;
	/** The workspace of a Workspace memory (for the Memory panel). */
	readonly workspaceId?: string;
	/** CI-222: where it was saved, in the app's words ("This chat", "Workspace DEMOW", "~/Notes/ai", "Shared"). */
	readonly label?: string;
	/** Set once the user clicked Undo. */
	undone?: boolean;
}

/** Text endings do not count when a file is compared with the saved copy. */
function sameFileText(a: string | undefined, b: string | undefined): boolean {
	return (a ?? '').replace(/\r\n/g, '\n').trimEnd() === (b ?? '').replace(/\r\n/g, '\n').trimEnd();
}

/**
 * CI-162: what Undo does for a change, given the memory file as it is now (`current`, undefined when it does not exist):
 * added -> delete the file; updated -> write the old file back; deleted -> write the old file back. Refused when the file
 * is no longer what the change left (someone changed it since: Undo would lose that), or when the old text is missing.
 */
export function planMemoryUndo(change: Pick<IMemoryChange, 'name' | 'done' | 'before' | 'after'>, current: string | undefined): { ok: true; action: 'delete' } | { ok: true; action: 'write'; text: string } | { ok: false; error: string } {
	const changedSince = `The memory "${change.name}" was changed again after this, so Undo would lose the newer change. Open it in the Memory panel to change it by hand.`;
	if (change.done === 'added') {
		if (current === undefined) {
			return { ok: false, error: `The memory "${change.name}" is already gone. Nothing to undo.` };
		}
		return sameFileText(current, change.after) ? { ok: true, action: 'delete' } : { ok: false, error: changedSince };
	}
	if (typeof change.before !== 'string' || !change.before.trim()) {
		return { ok: false, error: `The old text of the memory "${change.name}" was not kept, so this change cannot be undone.` };
	}
	if (change.done === 'updated') {
		if (current === undefined) {
			return { ok: false, error: `The memory "${change.name}" was deleted after this change. Nothing to undo.` };
		}
		return sameFileText(current, change.after) ? { ok: true, action: 'write', text: change.before } : { ok: false, error: changedSince };
	}
	if (change.done === 'deleted') {
		return current === undefined ? { ok: true, action: 'write', text: change.before } : { ok: false, error: `A memory named "${change.name}" exists again, so the deleted one is not put back over it.` };
	}
	return { ok: false, error: `Unknown change "${String(change.done)}".` };
}

/**
 * The words of the chat's line for a change: "added to Shared memory", "updated in Workspace DEMOW", ... CI-222: the
 * location's words when the change has them (`label`).
 */
export function describeMemoryChange(change: Pick<IMemoryChange, 'scope' | 'done'> & { readonly label?: string }): string {
	const where = change.label || (change.scope === 'user' ? 'Shared memory' : change.scope === 'workspace' ? 'Workspace memory' : change.scope === 'chat' ? 'This chat' : 'Folder');
	return change.done === 'added' ? `added to ${where}` : change.done === 'updated' ? `updated in ${where}` : `deleted from ${where}`;
}

// ---------------------------------------------------------------------------------------------------------------
// The store: one scope folder
// ---------------------------------------------------------------------------------------------------------------

/** The file operations the store needs (the desktop uses the file service, tests a map). */
export interface IMemoryFileAccess {
	/** The text of the file, or undefined when it does not exist. */
	readText(file: URI): Promise<string | undefined>;
	/** Writes the file (creating its folders). */
	writeText(file: URI, text: string): Promise<void>;
	/** Deletes the file (no error when it is already gone). */
	delete(file: URI): Promise<void>;
	/** The names of the files directly in `folder`; empty when the folder does not exist. */
	listFileNames(folder: URI): Promise<string[]>;
}

export interface IMemoryWriteRequest {
	readonly action: 'add' | 'update' | 'delete';
	readonly name: string;
	readonly description?: string;
	readonly type?: string;
	readonly body?: string;
	/** What the AI or the panel gives as source; replaced by the chat when the write comes from a chat. */
	readonly source?: string;
	/**
	 * CI-199: text AnyAgent itself put into the memory (e.g. the code folder's path) that the secret check leaves out (a
	 * long folder path can look like a random key).
	 */
	readonly trustedParts?: readonly string[];
}

export type MemoryWriteResult =
	| {
		readonly ok: true; readonly done: 'added' | 'updated' | 'deleted'; readonly memory: IMemoryRecord; readonly indexFile: string; readonly note?: string;
		/** CI-162: the memory file as it was before (undefined: there was none) and as it is now (undefined: deleted). */
		readonly before?: string; readonly after?: string;
	}
	| { readonly ok: false; readonly error: string; readonly closeNames?: readonly string[] };

/** The memories of one scope folder. */
export class MemoryFolderStore {

	constructor(
		readonly scope: MemoryScope,
		readonly folder: URI,
		private readonly files: IMemoryFileAccess,
		private readonly now: () => Date = () => new Date()
	) { }

	get indexFile(): URI {
		return URI.joinPath(this.folder, MEMORY_INDEX_FILE);
	}

	fileOf(name: string): URI {
		return URI.joinPath(this.folder, `${name}.md`);
	}

	/** Every memory file of the folder (newest first). A file that cannot be read is left out. */
	async list(): Promise<IMemoryRecord[]> {
		const names = (await this.files.listFileNames(this.folder))
			.filter(f => /\.md$/i.test(f) && f !== MEMORY_INDEX_FILE && !f.startsWith('.'))
			.map(f => f.replace(/\.md$/i, ''));
		const out: IMemoryRecord[] = [];
		for (const fileName of names) {
			const memory = await this.readFile(fileName);
			if (memory) {
				out.push(memory);
			}
		}
		return sortMemories(out);
	}

	/** One memory by name (normalized), or undefined. */
	async read(name: string): Promise<IMemoryRecord | undefined> {
		const clean = normalizeMemoryName(name);
		return clean ? this.readFile(clean) : undefined;
	}

	/** The whole memory file as it is on disk (front matter and text), or undefined. */
	async readRaw(name: string): Promise<string | undefined> {
		const clean = normalizeMemoryName(name);
		return clean ? this.files.readText(this.fileOf(clean)) : undefined;
	}

	private async readFile(fileName: string): Promise<IMemoryRecord | undefined> {
		const file = URI.joinPath(this.folder, `${fileName}.md`);
		let text: string | undefined;
		try {
			text = await this.files.readText(file);
		} catch {
			return undefined;
		}
		if (text === undefined) {
			return undefined;
		}
		const p = parseMemoryFile(text);
		return {
			scope: this.scope,
			name: fileName,
			description: oneLine(p.description || '') || oneLine(p.body).slice(0, 120),
			type: isMemoryType(p.type) ? p.type : 'fact',
			created: p.created || '',
			updated: p.updated || p.created || '',
			source: p.source || '',
			body: p.body,
			file: file.fsPath,
			...(p.private ? { private: true } : {})
		};
	}

	/** Rebuilds `MEMORY.md` from the memory files. */
	async rebuildIndex(): Promise<void> {
		const memories = await this.list();
		await this.files.writeText(this.indexFile, buildMemoryIndex(this.scope, memories));
	}

	/**
	 * Adds, updates or deletes one memory and rebuilds the index. Adding a name that exists updates it (never a
	 * duplicate). A text that looks like a password, key or token is refused. Nothing is written on an error.
	 */
	async write(req: IMemoryWriteRequest): Promise<MemoryWriteResult> {
		const name = normalizeMemoryName(req.name);
		if (!name) {
			return { ok: false, error: 'The memory needs a name (letters or digits, e.g. "reply-in-english").' };
		}
		const existing = await this.read(name);
		if (req.action === 'delete') {
			if (!existing) {
				const close = closeMemoryNames(name, (await this.list()).map(m => m.name));
				return { ok: false, error: `No ${this.scope} memory named "${name}". Nothing was deleted.${close.length ? ` Close names: ${close.join(', ')}.` : ''}`, closeNames: close };
			}
			const before = await this.files.readText(this.fileOf(name));
			await this.files.delete(this.fileOf(name));
			await this.rebuildIndex();
			return { ok: true, done: 'deleted', memory: existing, indexFile: this.indexFile.fsPath, before };
		}
		if (req.action !== 'add' && req.action !== 'update') {
			return { ok: false, error: `Unknown action "${String(req.action)}". Use add, update or delete.` };
		}
		if (req.action === 'update' && !existing) {
			const close = closeMemoryNames(name, (await this.list()).map(m => m.name));
			return { ok: false, error: `No ${memoryScopeWords(this.scope)} memory named "${name}" to update.${close.length ? ` Close names: ${close.join(', ')}.` : ''} Use action "add" to make a new one.`, closeNames: close };
		}
		if (req.type !== undefined && req.type !== null && req.type !== '' && !isMemoryType(req.type)) {
			return { ok: false, error: `Unknown type "${String(req.type)}". Use one of: ${MEMORY_TYPES.join(', ')}.` };
		}
		const body = (req.body ?? existing?.body ?? '').replace(/\r\n/g, '\n').trim();
		const description = oneLine(req.description ?? existing?.description ?? '') || oneLine(body).slice(0, 120);
		if (!body && !description) {
			return { ok: false, error: 'The memory is empty: give its text (body) or a description.' };
		}
		if (body.length > MEMORY_BODY_MAX_CHARS) {
			return { ok: false, error: `The memory text is too long (${body.length} characters; at most ${MEMORY_BODY_MAX_CHARS}). Keep a memory to a short note.` };
		}
		let checked = `${name}\n${description}\n${body}`;
		for (const part of req.trustedParts ?? []) {
			checked = part ? checked.split(part).join(' ') : checked;
		}
		const secret = findSecretInMemory(checked);
		if (secret) {
			return { ok: false, error: secretRefusal(secret) };
		}
		const now = formatMemoryTime(this.now());
		const memory: IMemoryRecord = {
			scope: this.scope,
			name,
			description,
			type: isMemoryType(req.type) ? req.type : (existing?.type ?? 'fact'),
			created: existing?.created || now,
			updated: now,
			source: oneLine(req.source ?? '') || existing?.source || 'Unknown',
			body: body || description,
			file: this.fileOf(name).fsPath,
			// CI-222: a change keeps the memory private
			...(existing?.private ? { private: true } : {})
		};
		const before = existing ? await this.files.readText(this.fileOf(name)) : undefined;
		const after = serializeMemoryFile(memory);
		await this.files.writeText(this.fileOf(name), after);
		await this.rebuildIndex();
		const note = req.action === 'add' && existing ? `A ${memoryScopeWords(this.scope)} memory named "${name}" already existed, so it was updated instead of adding a duplicate.` : undefined;
		return { ok: true, done: existing ? 'updated' : 'added', memory, indexFile: this.indexFile.fsPath, note, before, after };
	}

	/**
	 * CI-162: undoes one change made by {@link write} (see {@link planMemoryUndo}): an added memory is removed, an updated
	 * one gets its old file back, a deleted one is written again; the index is rebuilt. Refused (nothing changed) when the
	 * memory was changed again since.
	 */
	async undo(change: Pick<IMemoryChange, 'name' | 'done' | 'before' | 'after'>): Promise<{ ok: true; result: 'removed' | 'restored' } | { ok: false; error: string }> {
		const name = normalizeMemoryName(change.name);
		if (!name) {
			return { ok: false, error: 'This change has no memory name, so it cannot be undone.' };
		}
		const plan = planMemoryUndo(change, await this.files.readText(this.fileOf(name)));
		if (!plan.ok) {
			return plan;
		}
		if (plan.action === 'delete') {
			await this.files.delete(this.fileOf(name));
		} else {
			await this.files.writeText(this.fileOf(name), plan.text);
		}
		await this.rebuildIndex();
		return { ok: true, result: plan.action === 'delete' ? 'removed' : 'restored' };
	}

	/**
	 * CI-222: marks a memory private (`private: true` in its front matter) or not; the rest of the file stays as it is.
	 * The index is rebuilt (a private memory is not listed in it).
	 */
	async setPrivate(name: string, on: boolean): Promise<{ ok: true; memory: IMemoryRecord } | { ok: false; error: string }> {
		const clean = normalizeMemoryName(name);
		const existing = clean ? await this.read(clean) : undefined;
		if (!existing) {
			return { ok: false, error: `No memory named "${clean || name}" in ${this.folder.fsPath}.` };
		}
		if (!!existing.private !== on) {
			await this.files.writeText(this.fileOf(clean), serializeMemoryFile({ ...existing, private: on }));
			await this.rebuildIndex();
		}
		return { ok: true, memory: { ...existing, private: on || undefined } };
	}

	/**
	 * CI-222: moves or copies memories (the whole files) to another folder; a name that exists there is skipped (never
	 * overwritten). Both indexes are rebuilt.
	 */
	async transferTo(target: MemoryFolderStore, names: readonly string[], move: boolean): Promise<{ done: string[]; skipped: string[] }> {
		const done: string[] = [];
		const skipped: string[] = [];
		if (target.folder.toString() === this.folder.toString()) {
			return { done, skipped: [...names] };
		}
		for (const raw of names) {
			const name = normalizeMemoryName(raw);
			const text = name ? await this.files.readText(this.fileOf(name)) : undefined;
			if (text === undefined) {
				continue;
			}
			if (await target.files.readText(target.fileOf(name)) !== undefined) {
				skipped.push(name);
				continue;
			}
			await target.files.writeText(target.fileOf(name), text);
			if (move) {
				await this.files.delete(this.fileOf(name));
			}
			done.push(name);
		}
		if (done.length) {
			await target.rebuildIndex();
			if (move) {
				await this.rebuildIndex();
			}
		}
		return { done, skipped };
	}

	/** CI-222: deletes some memories (all of them when `names` is undefined); the index is rebuilt once. */
	async deleteMany(names?: readonly string[]): Promise<string[]> {
		const all = await this.list();
		const wanted = names ? new Set(names.map(normalizeMemoryName)) : undefined;
		const gone: string[] = [];
		for (const m of all) {
			if (!wanted || wanted.has(m.name)) {
				await this.files.delete(this.fileOf(m.name));
				gone.push(m.name);
			}
		}
		if (gone.length || !wanted) {
			await this.rebuildIndex();
		}
		return gone;
	}
}

// ---------------------------------------------------------------------------------------------------------------
// System prompt block
// ---------------------------------------------------------------------------------------------------------------

export interface IMemoryPromptScope {
	/** e.g. `Shared memory (all chats)` or `Workspace memory of "Demo" (workspace_id DEMO)` */
	readonly label: string;
	readonly scope: MemoryScope;
	readonly folder: string;
	/** CI-222: private ones are counted, never listed. */
	readonly memories: readonly Pick<IMemoryRecord, 'name' | 'description' | 'updated' | 'private'>[];
	/** CI-222: the private memories of the folder (left out of `memories`). */
	readonly privateCount?: number;
}

/**
 * CI-197 (ANYAG-0860): what the AI that gets the block may do with memories. Agent Central: everything (the default). An
 * AI Agent card: read (its "Read memory" tick); write only with "Change memory" ticked.
 */
export interface IMemoryPromptOptions {
	/** The AI has the write tool (anyagent_memory_write). Default true. */
	readonly canChange?: boolean;
	/** CI-222: an Agent Central chat: where its memory goes ("This chat", "Workspace DEMOW", "~/Notes/ai") and the folder. */
	readonly chat?: { readonly label: string; readonly folder: string };
}

/** CI-197: the memories of each scope with their full text, as the prompt blocks are built from them. */
export interface IMemoryPromptScopes {
	/** The user's "Use memory" switch of Agent Central (off: no memories are given to any AI). */
	readonly enabled: boolean;
	readonly scopes: readonly (IMemoryPromptScope & { readonly memories: readonly IMemoryRecord[] })[];
	/** How to name the workspace to the memory tools, or why there is no Workspace memory. */
	readonly note?: string;
}

/** CI-222: the scope word the AI uses in the tools (`shared` for the account's Shared memory). */
export function scopeToolWord(scope: MemoryScope): string {
	return scope === 'user' ? 'shared' : scope === 'folder' ? 'chat' : scope;
}

/**
 * The long-term memory block of the Agent Central system prompt: the rules and the index of each scope (at most
 * {@link MEMORY_INDEX_MAX_LINES} lines each). With memory off: one line saying so, no index. CI-222: private memories are
 * never listed (only "N private memories").
 */
export function buildMemoryPromptBlock(enabled: boolean, scopes: readonly IMemoryPromptScope[], workspaceNote?: string, options: IMemoryPromptOptions = {}): string {
	if (!enabled) {
		return `=== LONG-TERM MEMORY (OFF) ===
The user turned off "Use memory" (Agent Central → Memory). Do not read or save memories. If the user asks you to remember or forget something, say that memory is off and that they can turn on "Use memory" in Agent Central → Memory.`;
	}
	const parts: string[] = [];
	for (const s of scopes) {
		const shown = s.memories.filter(m => !m.private);
		const hidden = (s.privateCount ?? 0) + (s.memories.length - shown.length);
		const lines = capMemoryIndexLines(sortMemories(shown).map(memoryIndexLine));
		const priv = hidden ? `\n- (${hidden} private ${hidden === 1 ? 'memory' : 'memories'}: names not shown)` : '';
		parts.push(`${s.label} (scope "${scopeToolWord(s.scope)}", folder ${s.folder}, ${shown.length} ${shown.length === 1 ? 'memory' : 'memories'}):\n${lines.length ? lines.join('\n') : '(none yet)'}${priv}`);
	}
	if (workspaceNote) {
		parts.push(workspaceNote);
	}
	if (options.canChange === false) {
		// CI-197: an AI Agent card with "Read memory" but not "Change memory"
		return `=== LONG-TERM MEMORY (read only) ===
Memories are short notes kept between conversations. Shared memory: the user's lasting preferences, used everywhere. Workspace memory: the conventions, terms and decisions of one workspace. Below are the indexes (one line per memory: - [name](file) — description). They may be outdated: when one disagrees with the ticket, the card values or the instructions, follow those.
1. When a memory looks relevant to your goal, read its full text with ${MEMORY_READ_TOOL_ID} (scope + name) before you rely on it.
2. When the goal refers to an earlier chat, search the saved chats with ${CHAT_HISTORY_SEARCH_TOOL_ID} (keywords).
3. You cannot add, change or delete memories (this card does not have "Change memory").

${parts.join('\n\n')}`;
	}
	if (options.chat) {
		// CI-222: an Agent Central chat: its own memory location first, Shared only for lasting preferences
		return `=== LONG-TERM MEMORY ===
Memories are short notes kept between chats, one Markdown file per memory. Below are the indexes (one line per memory: - [name](file) — description).
Where a new memory goes (one file per memory; earlier memories stay where they are):
- About a workspace (its tickets, folders, conventions): pass that workspace's workspace_id to ${MEMORY_WRITE_TOOL_ID}; about several: "A, B" (one file in each).
- The user's clearly lasting preference: scope "shared" (every chat); say that you saved it to Shared.
- Anything else, or when unsure: this chat's base memory, now ${options.chat.label} (${options.chat.folder}); the default. The user sees it as "Memory: ${options.chat.label}" under the input.
1. When a memory looks relevant to the request, read its full text with ${MEMORY_READ_TOOL_ID} before you rely on it.
2. When the user says "remember ...", "from now on ..." or similar, save it with ${MEMORY_WRITE_TOOL_ID} (action "add"; one memory per file: a short name like "reply-in-english", a one-line description, a type: preference, correction, decision, fact or project). Several things to remember are several memories. Then tell the user what was saved and where.
3. When the user says "forget ...", delete the matching memory (action "delete") and say which one.
4. Before adding, check the indexes: update a memory about the same thing instead of adding a second one.
5. Never save passwords, API keys or tokens (they are refused).
6. When you notice a lasting preference of the user or a correction of how you work, save it yourself (scope "shared", type preference or correction) and say so in one short sentence. The user sees a "Memory updated" line with an Undo button under your answer.
7. When the user refers to an earlier chat ("last time", "as we discussed", "the chat about ..."), search the saved chats with ${CHAT_HISTORY_SEARCH_TOOL_ID} (keywords) before you answer, and say which chat you found.
8. Private memories are not listed. Only when the request clearly needs them, call ${MEMORY_READ_TOOL_ID} with private true and a reason; the user must allow it.

${parts.join('\n\n')}`;
	}
	return `=== LONG-TERM MEMORY ===
Memories are short notes kept between conversations. Shared memory: the user's lasting preferences, used everywhere. Workspace memory: the conventions, terms and decisions of one workspace. Below are the indexes (one line per memory: - [name](file) — description).
1. When a memory looks relevant to the request, read its full text with ${MEMORY_READ_TOOL_ID} (scope + name) before you rely on it.
2. When the user says "remember ...", "from now on ...", "always ..." or similar, save it with ${MEMORY_WRITE_TOOL_ID} (action "add"; scope "shared" for the user's own preferences, "workspace" for this workspace's conventions; a short name like "reply-in-english", a one-line description, a type: preference, correction, decision, fact, or project for what you learned about a code folder). Then tell the user what was saved and where.
3. When the user says "forget ..." or "don't remember ...", delete the matching memory with ${MEMORY_WRITE_TOOL_ID} (action "delete") and tell the user which memory was deleted.
4. Before adding, check the indexes: when a memory about the same thing exists, update it (action "update" with its name) instead of adding a second one.
5. Never save passwords, API keys or tokens (they are refused).
6. When you notice a lasting preference of the user or a correction of how you work, save it yourself with ${MEMORY_WRITE_TOOL_ID} without asking (type preference or correction), and say in one short sentence what you saved. The user sees a "Memory updated" line with an Undo button under your answer.
7. When the user refers to an earlier chat ("last time", "as we discussed", "the chat about ..."), search the saved chats with ${CHAT_HISTORY_SEARCH_TOOL_ID} (keywords) before you answer, and say which chat you found.

${parts.join('\n\n')}`;
}

// ---------------------------------------------------------------------------------------------------------------
// The service (desktop): both scopes, the "Use memory" switch, the tools and the Memory panel use it
// ---------------------------------------------------------------------------------------------------------------

export interface IMemoryWorkspaceTarget {
	readonly folder: URI;
	/** The workspace's name (its folder name). */
	readonly name: string;
	readonly code?: string;
}

export type MemoryWorkspaceResolution = { readonly ok: true; readonly target: IMemoryWorkspaceTarget } | { readonly ok: false; readonly error: string };

/** CI-222: the chat a memory call is for, with what decides where its memory goes. */
export interface IChatMemoryRef {
	readonly sessionId: string;
	/** The chat's name (its own folder is named after it the first time it is used). */
	readonly title: string;
	readonly settings?: IChatMemorySettings;
	/** The workspace the chat is linked to now (the "Workspace" chip; undefined: none). */
	readonly workspace?: string;
}

/** CI-222: where a chat's memory goes, resolved. */
export interface IResolvedChatMemory {
	readonly ok: true;
	readonly location: ChatMemoryLocation;
	readonly store: MemoryFolderStore;
	/** "This chat", "Workspace DEMOW", "~/Notes/ai" */
	readonly label: string;
	readonly key: string;
	readonly workspace?: IMemoryWorkspaceTarget;
}

/** CI-222: the store of one scope as the tools and the panel use it, with its words. */
export type MemoryStoreResult = { readonly ok: true; readonly store: MemoryFolderStore; readonly label: string; readonly workspace?: IMemoryWorkspaceTarget } | { readonly ok: false; readonly error: string };

/** CI-222: what a memory tool call of an Agent Central chat knows about its chat (set by Agent Central per call). */
export interface IMemoryCallContext {
	readonly chat?: IMemoryChatSource;
	readonly ref?: IChatMemoryRef;
	/**
	 * Asks the user to let the AI read the private memories of a location (the identity check, then Once / For this chat).
	 * Resolves true when allowed. Undefined: nobody can be asked (the private memories stay closed).
	 */
	readonly askPrivate?: (label: string, count: number, reason: string) => Promise<boolean>;
	/** The chat saved to or read from a workspace: it becomes one of the chat's memory places. */
	readonly notePlace?: (workspace: string) => void;
}

export interface IAgentMemoryService {
	readonly _serviceBrand: undefined;
	/** A memory was added, changed or deleted here, or "Use memory" changed. */
	readonly onDidChange: Event<void>;
	/** The "Use memory" switch (on by default). */
	isEnabled(): boolean;
	/** CI-199: a memory was written by other code (the project map's note tool): the Memory panel shows it. */
	notifyChanged(): void;
	setEnabled(enabled: boolean): void;
	/** The Shared memory folder (the account's `memory/`; CI-222: "Shared (all chats)"). */
	userFolder(): URI;
	/** CI-222: the folder that holds the chats' own memory folders (`<Shared folder>/chats`). */
	chatsFolder(): URI;
	/** CI-222: a store on a folder (the file service). */
	storeFolder(scope: MemoryScope, folder: URI): MemoryFolderStore;
	/**
	 * The workspace of the Workspace scope: `workspaceId` (code, root ticket ID, name or folder path). CI-222: without one
	 * there is no Workspace memory (an error; it never picks a workspace by itself).
	 */
	resolveWorkspace(workspaceId?: string): Promise<MemoryWorkspaceResolution>;
	/** The store of one scope (Workspace: of the resolved workspace). */
	store(scope: MemoryScope, workspaceId?: string): Promise<{ ok: true; store: MemoryFolderStore; workspace?: IMemoryWorkspaceTarget } | { ok: false; error: string }>;
	/**
	 * CI-222: the store of a scope as the AI names it: "chat" (the chat's base location), "shared" / "user", "workspace"
	 * (`workspaceId`, else the chat's linked workspace). A place the user disconnected from the chat is an error.
	 */
	storeFor(scope: string, workspaceId: string | undefined, ref: IChatMemoryRef | undefined): Promise<MemoryStoreResult>;
	/** CI-222: the chat's base location (where a memory goes that is about no workspace). */
	resolveChatLocation(ref: IChatMemoryRef): Promise<IResolvedChatMemory | { readonly ok: false; readonly error: string }>;
	/**
	 * CI-222: the memory block of an Agent Central chat's system prompt: its base location, Shared, its workspaces (the
	 * linked one and the places it used), without the disconnected places and memories. `read`: the workspaces it reads.
	 */
	buildChatPromptBlock(ref: IChatMemoryRef, read?: (workspace: string) => void): Promise<string>;
	/**
	 * CI-222: checks a folder the user picked for a chat's memory: a full path, not too wide, not inside AnyAgent's own data
	 * (the account's memory folder is fine), not a protected location, a folder (not a file). `exists`: false when it would
	 * be made (the user confirms that first).
	 */
	checkCustomFolder(raw: string): Promise<{ readonly ok: true; readonly path: string; readonly exists: boolean } | { readonly ok: false; readonly error: string }>;
	/** CI-222: makes the checked folder (after the user confirmed it). */
	createFolder(path: string): Promise<void>;
	/** CI-222: the folder browser of AnyAgent Web: the folders in one folder (home when none), read only. */
	listFoldersForWeb(raw?: string): Promise<IWebFolderListing>;
	/** CI-222: Agent Central tells which chat a memory tool call is for. */
	setCallContext(callId: string, ctx: IMemoryCallContext | undefined): void;
	callContext(callId: string): IMemoryCallContext | undefined;
	/** Adds / updates / deletes a memory; `chat` (the chat the request came from) becomes its source. */
	write(scope: MemoryScope, req: IMemoryWriteRequest, workspaceId?: string, chat?: IMemoryChatSource): Promise<MemoryWriteResult>;
	/** CI-222: the same in a given store (a chat's location). */
	writeIn(store: MemoryFolderStore, req: IMemoryWriteRequest, chat?: IMemoryChatSource): Promise<MemoryWriteResult>;
	/**
	 * The long-term memory block of the Agent Central system prompt (see {@link buildMemoryPromptBlock}). CI-197: an AI
	 * Agent card with "Read memory" ticked gets the same block (`options.canChange` false without "Change memory").
	 */
	buildPromptBlock(workspaceId?: string, options?: IMemoryPromptOptions): Promise<string>;
	/** CI-197: the memories of the Shared and the Workspace scope with their full text (CI-222: no private ones). */
	loadPromptScopes(workspaceId?: string): Promise<IMemoryPromptScopes>;
	/** Agent Central tells which chat a tool call comes from (so a written memory gets that chat as source). */
	setChatSourceForCall(callId: string, source: IMemoryChatSource | undefined): void;
	chatSourceForCall(callId: string): IMemoryChatSource | undefined;
	/** CI-162: the memory write tool keeps the change of a call here; Agent Central takes it (once) for the answer. */
	noteChangeForCall(callId: string, change: IMemoryChange): void;
	takeChangeForCall(callId: string): IMemoryChange | undefined;
	/** CI-222: every change of a call (a memory about two workspaces is two files). */
	takeChangesForCall(callId: string): IMemoryChange[];
	/** CI-162: undoes a change of a chat answer (see {@link MemoryFolderStore.undo}). */
	undo(change: IMemoryChange): Promise<{ ok: true; result: 'removed' | 'restored' } | { ok: false; error: string }>;
}

export const IAgentMemoryService = createDecorator<IAgentMemoryService>('agentMemoryService');
