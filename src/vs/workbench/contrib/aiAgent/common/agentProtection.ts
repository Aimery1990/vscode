/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-216 (ANYAG-0927): the pure parts of the AI's access rules per project.
 *
 * 1. Projects: a project is a folder the AI may use (an Agent Central folder or an AI Agent card folder). Grants are
 *    kept per project path and shared by Agent Central and the cards: "Always allow changing files and running commands
 *    in this project" (`change`) and "Always allow git push in this project" (`push`).
 * 2. Protected locations: folders or files the AI never sees unless the user allows it on this device after an identity
 *    check. Three sources: built-in ones, the user's entries for all projects, and per-project entries. A user entry is
 *    stored only as a salted hash (HMAC-SHA256 with a random key of this installation) of its normalised absolute path;
 *    a path is protected when the hash of the path itself or of one of its parent folders is stored. The plain list is
 *    kept encrypted elsewhere (the secret storage) and is never part of a prompt or a tool description.
 * 3. Grants on protected locations: once (not stored), for 15 minutes / 1 hour / today, or always in one project.
 * Nothing here reads files or settings; the service (browser/agentPermissionsService.ts) keeps the state.
 */

/** How paths are compared on this computer. */
export interface IPathFlavor {
	readonly windows: boolean;
	/** macOS and Windows file systems ignore case by default: paths are compared in lower case there. */
	readonly caseInsensitive: boolean;
	/** The user's home folder (for ~). */
	readonly home: string;
}

/** The usual flavor of a platform. */
export function pathFlavor(platform: 'mac' | 'windows' | 'linux', home: string): IPathFlavor {
	return { windows: platform === 'windows', caseInsensitive: platform !== 'linux', home };
}

function sepOf(f: IPathFlavor): string {
	return f.windows ? '\\' : '/';
}

/** True for an absolute path of this flavor. */
export function isAbsolutePath(p: string, f: IPathFlavor): boolean {
	return f.windows ? /^(?:[A-Za-z]:[\\/]|\\\\)/.test(p) : p.startsWith('/');
}

/**
 * The normalised absolute form of a path: quotes and file:// taken off, ~ expanded, `.` / `..` resolved, separators
 * made one kind, no trailing separator (except the root), lower case on a case-insensitive file system. A relative
 * path is taken from `base` (undefined without one). Symlinks are not resolved here (the caller passes a real path).
 */
export function normalizeLocation(raw: string, f: IPathFlavor, base?: string): string | undefined {
	let p = String(raw ?? '').trim().replace(/^["']|["']$/g, '');
	if (!p) {
		return undefined;
	}
	if (/^file:\/\//i.test(p)) {
		p = p.replace(/^file:\/\//i, '');
		try {
			p = decodeURIComponent(p);
		} catch {
			// keep it as it is
		}
		if (f.windows && /^\/[A-Za-z]:/.test(p)) {
			p = p.slice(1);
		}
	}
	if (p === '~' || p.startsWith('~/') || (f.windows && p.startsWith('~\\'))) {
		p = `${f.home.replace(/[\\/]+$/, '')}${p.slice(1)}`;
	} else if (p === '$HOME' || p.startsWith('$HOME/')) {
		p = `${f.home.replace(/[\\/]+$/, '')}${p.slice(5)}`;
	}
	if (!isAbsolutePath(p, f)) {
		if (!base) {
			return undefined;
		}
		const b = normalizeLocation(base, f);
		if (!b) {
			return undefined;
		}
		p = `${b}${sepOf(f)}${p}`;
	}
	const sep = sepOf(f);
	let prefix = '';
	let rest = p;
	if (f.windows) {
		rest = rest.replace(/\//g, '\\');
		const drive = /^([A-Za-z]:)\\/.exec(rest);
		if (drive) {
			prefix = `${drive[1].toUpperCase()}\\`;
			rest = rest.slice(3);
		} else if (rest.startsWith('\\\\')) {
			prefix = '\\\\';
			rest = rest.slice(2);
		}
	} else {
		prefix = '/';
		rest = rest.replace(/^\/+/, '');
	}
	const parts: string[] = [];
	for (const seg of rest.split(f.windows ? /\\+/ : /\/+/)) {
		if (!seg || seg === '.') {
			continue;
		}
		if (seg === '..') {
			parts.pop();
			continue;
		}
		parts.push(seg);
	}
	const joined = `${prefix}${parts.join(sep)}`;
	return f.caseInsensitive ? joined.toLowerCase() : joined;
}

/** The path and each of its parent folders, up to the root (the path first). */
export function selfAndParents(normalized: string, f: IPathFlavor): string[] {
	const sep = sepOf(f);
	const rootLen = f.windows ? (/^[A-Za-z]:\\/.test(normalized) ? 3 : normalized.startsWith('\\\\') ? 2 : 0) : 1;
	const out = [normalized];
	let cur = normalized;
	while (cur.length > rootLen) {
		const at = cur.lastIndexOf(sep);
		if (at < 0) {
			break;
		}
		const up = at < rootLen ? cur.slice(0, rootLen) : cur.slice(0, at);
		if (!up || up === cur) {
			break;
		}
		out.push(up);
		cur = up;
	}
	return out;
}

/** The normalised form of a stored absolute path (itself when it cannot be normalised). */
function norm(p: string, f: IPathFlavor): string {
	return normalizeLocation(p, f) ?? p;
}

/** True when `p` is `folder` or inside it (both normalised). */
export function isInsideLocation(p: string, folder: string, f: IPathFlavor): boolean {
	if (p === folder) {
		return true;
	}
	const sep = sepOf(f);
	return p.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// Hashes (HMAC-SHA256 with the installation's key; Web Crypto, so it runs in the window and in tests)
// ---------------------------------------------------------------------------------------------------------------------

const encoder = new TextEncoder();

export function toHex(bytes: Uint8Array): string {
	let s = '';
	for (const b of bytes) {
		s += b.toString(16).padStart(2, '0');
	}
	return s;
}

export function fromHex(hex: string): Uint8Array {
	const out = new Uint8Array(Math.floor(hex.length / 2));
	for (let i = 0; i < out.length; i++) {
		out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	}
	return out;
}

/** `n` random bytes (crypto.getRandomValues). */
export function randomBytes(n: number): Uint8Array {
	const b = new Uint8Array(n);
	globalThis.crypto.getRandomValues(b);
	return b;
}

/** Hashes texts with one HMAC-SHA256 key (the key is imported once). */
export class LocationHasher {
	private key: Promise<CryptoKey> | undefined;

	constructor(private readonly secret: Uint8Array) { }

	private cryptoKey(): Promise<CryptoKey> {
		this.key ??= globalThis.crypto.subtle.importKey('raw', this.secret as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']) as Promise<CryptoKey>;
		return this.key;
	}

	/** The hex HMAC of a normalised path ("v1:" + path). */
	async hash(normalized: string): Promise<string> {
		const sig = await globalThis.crypto.subtle.sign('HMAC', await this.cryptoKey(), encoder.encode(`v1:${normalized}`) as BufferSource);
		return toHex(new Uint8Array(sig));
	}
}

/**
 * The stored hash that matches `normalized` or one of its parent folders, or undefined. `hashes` maps each stored hash
 * to its entry id.
 */
export async function matchProtectedHash(normalized: string, f: IPathFlavor, hashes: ReadonlyMap<string, string>, hasher: Pick<LocationHasher, 'hash'>): Promise<{ readonly entry: string; readonly at: string } | undefined> {
	if (hashes.size === 0) {
		return undefined;
	}
	for (const p of selfAndParents(normalized, f)) {
		const h = await hasher.hash(p);
		const entry = hashes.get(h);
		if (entry !== undefined) {
			return { entry, at: p };
		}
	}
	return undefined;
}

// ---------------------------------------------------------------------------------------------------------------------
// Built-in protected locations
// ---------------------------------------------------------------------------------------------------------------------

export interface IBuiltInProtected {
	readonly id: string;
	/** What the user reads ("~/.ssh", "Browser profile data"). */
	readonly label: string;
	/** Paths (~ allowed) that are protected with everything in them. */
	readonly paths: readonly string[];
	/**
	 * True: the AI never reads it, even when the user allows it (files that likely hold secrets: the older rule of the
	 * file tools refuses them first). False: the user is asked (with the identity check).
	 */
	readonly never: boolean;
}

/** CI-216: the protected locations every installation has (the only ones named in documents). */
export const BUILT_IN_PROTECTED: readonly IBuiltInProtected[] = [
	{ id: 'builtin:ssh', label: '~/.ssh (SSH keys)', paths: ['~/.ssh'], never: true },
	{ id: 'builtin:env', label: '.env files', paths: [], never: true },
	{ id: 'builtin:keychain', label: 'macOS keychains', paths: ['~/Library/Keychains', '/Library/Keychains'], never: true },
	{
		id: 'builtin:browser', label: 'Browser profile data (cookies, saved passwords)', never: false, paths: [
			'~/Library/Application Support/Google/Chrome', '~/Library/Application Support/Chromium', '~/Library/Application Support/Firefox',
			'~/Library/Application Support/Microsoft Edge', '~/Library/Application Support/BraveSoftware', '~/Library/Application Support/Arc',
			'~/Library/Safari', '~/Library/Cookies', '~/.config/google-chrome', '~/.config/chromium', '~/.config/BraveSoftware', '~/.config/microsoft-edge',
			'~/.mozilla', '~/AppData/Local/Google/Chrome/User Data', '~/AppData/Local/Microsoft/Edge/User Data', '~/AppData/Roaming/Mozilla/Firefox',
			'~/AppData/Local/BraveSoftware'
		]
	},
	{ id: 'builtin:anyagent', label: '~/.anyagent (AnyAgent\'s own data)', paths: ['~/.anyagent'], never: false }
];

/** The built-in location (that asks the user) a normalised path is in, or undefined. */
export function builtInProtectedOf(normalized: string, f: IPathFlavor): IBuiltInProtected | undefined {
	for (const b of BUILT_IN_PROTECTED) {
		if (b.never) {
			continue;
		}
		for (const raw of b.paths) {
			const loc = normalizeLocation(raw, f);
			if (loc && isInsideLocation(normalized, loc, f)) {
				return b;
			}
		}
	}
	return undefined;
}

/** The normalised paths of the built-in locations that ask the user (for listings that must skip them). */
export function builtInProtectedPaths(f: IPathFlavor): string[] {
	return BUILT_IN_PROTECTED.filter(b => !b.never).flatMap(b => b.paths.map(p => normalizeLocation(p, f)).filter((p): p is string => !!p));
}

// ---------------------------------------------------------------------------------------------------------------------
// The stored state (account data of this device): entries, grants
// ---------------------------------------------------------------------------------------------------------------------

/** One protected location the user added (its path only as hashes; the plain path is in the encrypted list). */
export interface IProtectedEntry {
	readonly id: string;
	/** HMAC of the normalised path, and of its real path when that differs (a symlink). */
	readonly hashes: readonly string[];
	/** Undefined: all projects; else the normalised path of the one project it is for. */
	readonly project?: string;
	readonly at: number;
}

/** What a project grant allows. */
export type ProjectGrantWhat = 'change' | 'push';

export interface IProjectGrant {
	readonly id: string;
	readonly type: 'project';
	/** Normalised project folder. */
	readonly project: string;
	readonly what: ProjectGrantWhat;
	readonly at: number;
}

/** How long a protected location stays allowed. */
export type ProtectedGrantLength = '15m' | '1h' | 'today' | 'project';

export interface IProtectedGrant {
	readonly id: string;
	readonly type: 'protected';
	/** The entry id (a user entry) or a built-in id. */
	readonly entry: string;
	/** Normalised project folder the grant is for. */
	readonly project: string;
	readonly length: ProtectedGrantLength;
	/** Epoch ms the grant ends; undefined: always (in this project). */
	readonly until?: number;
	readonly at: number;
}

export type IAgentGrant = IProjectGrant | IProtectedGrant;

export interface IProtectionState {
	readonly v: 1;
	readonly entries: readonly IProtectedEntry[];
	readonly grants: readonly IAgentGrant[];
}

export const EMPTY_PROTECTION_STATE: IProtectionState = { v: 1, entries: [], grants: [] };

/** A stored value read back (anything else: the empty state). */
export function readProtectionState(raw: string | undefined): IProtectionState {
	try {
		const o = JSON.parse(raw || 'null') as Partial<IProtectionState> | null;
		if (!o || o.v !== 1) {
			return EMPTY_PROTECTION_STATE;
		}
		const entries = (Array.isArray(o.entries) ? o.entries : []).filter(e => e && typeof e.id === 'string' && Array.isArray(e.hashes) && (e.hashes as unknown[]).every(h => typeof h === 'string'));
		const grants = (Array.isArray(o.grants) ? o.grants : []).filter(g => g && typeof g.id === 'string' && typeof g.project === 'string' && (g.type === 'project' ? (g.what === 'change' || g.what === 'push') : g.type === 'protected' && typeof g.entry === 'string'));
		return { v: 1, entries, grants };
	} catch {
		return EMPTY_PROTECTION_STATE;
	}
}

/** When a grant of this length ends (undefined: always in the project). "today" ends at local midnight. */
export function grantUntil(length: ProtectedGrantLength, now: number): number | undefined {
	switch (length) {
		case '15m': return now + 15 * 60_000;
		case '1h': return now + 60 * 60_000;
		case 'today': {
			const d = new Date(now);
			d.setHours(24, 0, 0, 0);
			return d.getTime();
		}
		default: return undefined;
	}
}

/** "for 15 minutes", "for 1 hour", "for today", "always in this project". */
export function grantLengthWords(length: ProtectedGrantLength): string {
	switch (length) {
		case '15m': return 'for 15 minutes';
		case '1h': return 'for 1 hour';
		case 'today': return 'for today';
		default: return 'always in this project';
	}
}

export function isGrantActive(g: IAgentGrant, now: number): boolean {
	return g.type === 'project' || g.until === undefined || g.until > now;
}

/** The grants still in force (expired time windows left out). */
export function activeGrants(s: IProtectionState, now: number): IAgentGrant[] {
	return s.grants.filter(g => isGrantActive(g, now));
}

/** The project grant that covers `project` (itself or a folder that holds it), or undefined. */
export function projectGrantFor(s: IProtectionState, project: string, what: ProjectGrantWhat, f: IPathFlavor): IProjectGrant | undefined {
	const p = norm(project, f);
	return s.grants.find((g): g is IProjectGrant => g.type === 'project' && g.what === what && isInsideLocation(p, norm(g.project, f), f));
}

/** The grant in force on a protected entry for `project`, or undefined. */
export function protectedGrantFor(s: IProtectionState, entry: string, project: string | undefined, now: number, f: IPathFlavor): IProtectedGrant | undefined {
	const p = project ? norm(project, f) : undefined;
	return s.grants.find((g): g is IProtectedGrant => g.type === 'protected' && g.entry === entry && isGrantActive(g, now) && !!p && isInsideLocation(p, norm(g.project, f), f));
}

/** Adds a grant (a project grant replaces an equal one; a protected grant replaces the one of the same entry and project). */
export function withGrant(s: IProtectionState, g: IAgentGrant, f?: IPathFlavor): IProtectionState {
	const same = (a: string, b: string) => f ? norm(a, f) === norm(b, f) : a === b;
	const others = s.grants.filter(x => !(x.type === g.type && same(x.project, g.project) && (x.type === 'project' ? x.what === (g as IProjectGrant).what : x.entry === (g as IProtectedGrant).entry)));
	return { ...s, grants: [...others, g] };
}

export function withoutGrant(s: IProtectionState, id: string): IProtectionState {
	return { ...s, grants: s.grants.filter(g => g.id !== id) };
}

/** Drops grants whose time ran out. */
export function withoutExpired(s: IProtectionState, now: number): IProtectionState {
	const grants = activeGrants(s, now);
	return grants.length === s.grants.length ? s : { ...s, grants };
}

/** True when a user entry applies to a path: an entry for all projects always; a project entry when the path or one of the run's projects is in that project. */
export function entryApplies(e: IProtectedEntry, target: string, projects: readonly string[], f: IPathFlavor): boolean {
	if (!e.project) {
		return true;
	}
	const ep = norm(e.project, f);
	return isInsideLocation(norm(target, f), ep, f) || projects.some(p => isInsideLocation(norm(p, f), ep, f));
}

/**
 * CI-216 (F): what is left when a project (or a workspace that holds projects) is removed: its per-project entries and
 * every grant of it or of a folder inside it. Returns the new state and the ids of the entries removed (their plain
 * paths are dropped from the encrypted list too).
 */
export function withoutProject(s: IProtectionState, project: string, f: IPathFlavor): { readonly state: IProtectionState; readonly removedEntries: string[]; readonly removedGrants: number } {
	const gone = norm(project, f);
	const removedEntries = s.entries.filter(e => !!e.project && isInsideLocation(norm(e.project, f), gone, f)).map(e => e.id);
	const grants = s.grants.filter(g => !isInsideLocation(norm(g.project, f), gone, f));
	return {
		state: { ...s, entries: s.entries.filter(e => !removedEntries.includes(e.id)), grants: grants.filter(g => g.type !== 'protected' || !removedEntries.includes(g.entry)) },
		removedEntries,
		removedGrants: s.grants.length - grants.length
	};
}

/** The project folders the state names (entries and grants), for the "Project not found" check. */
export function projectsNamed(s: IProtectionState): string[] {
	return [...new Set([...s.entries.map(e => e.project).filter((p): p is string => !!p), ...s.grants.map(g => g.project)])];
}

/** Every stored hash with its entry id. */
export function hashIndex(s: IProtectionState): Map<string, string> {
	const m = new Map<string, string>();
	for (const e of s.entries) {
		for (const h of e.hashes) {
			m.set(h, e.id);
		}
	}
	return m;
}

/**
 * The project of a path: the allowed folder that holds it (the closest), else the first allowed folder. Returned as the
 * folder is written (shown to the user); compared normalised.
 */
export function projectOfPath(target: string | undefined, allowedFolders: readonly string[], f: IPathFlavor): string | undefined {
	const folders = allowedFolders.map(a => ({ raw: a.trim().replace(/[\\/]+$/, '') || a, n: normalizeLocation(a, f) })).filter((a): a is { raw: string; n: string } => !!a.n);
	if (target) {
		const t = norm(target, f);
		const inside = folders.filter(a => isInsideLocation(t, a.n, f)).sort((a, b) => b.n.length - a.n.length)[0];
		if (inside) {
			return inside.raw;
		}
	}
	return folders[0]?.raw;
}

/** "••••••" for a masked row. */
export const MASKED_LOCATION = '•'.repeat(6);

/** One line of the private access log (kept encrypted; shown after the identity check). */
export interface IProtectionLogLine {
	readonly at: number;
	/** grant: the user allowed it; use: the AI used it under a grant; revoke; deny; add / remove: an entry. */
	readonly event: 'grant' | 'use' | 'revoke' | 'deny' | 'add' | 'remove' | 'pin';
	/** The real path (encrypted with the log). */
	readonly path?: string;
	readonly who?: string;
	readonly detail?: string;
}

/** At most this many log lines are kept (the oldest go first). */
export const PROTECTION_LOG_MAX = 500;
