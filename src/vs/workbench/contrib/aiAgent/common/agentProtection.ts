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
	const p = expandLocation(raw, f);
	if (p === undefined) {
		return undefined;
	}
	if (isAbsolutePath(p, f)) {
		return resolveLocation(p, f);
	}
	const b = base ? normalizeLocation(base, f) : undefined;
	return b ? resolveLocation(`${b}${sepOf(f)}${p}`, f) : undefined;
}

/** UI-218: `normalizeLocation(raw, f, base)` for each of `bases`, which are normalised already; an absolute path is the same from all of them. */
export function locationsFrom(raw: string, f: IPathFlavor, bases: readonly string[]): string[] {
	const p = expandLocation(raw, f);
	return p === undefined ? [] : isAbsolutePath(p, f) ? [resolveLocation(p, f)] : bases.map(b => resolveLocation(`${b}${sepOf(f)}${p}`, f));
}

/** Without quotes and file://, ~ expanded. */
function expandLocation(raw: string, f: IPathFlavor): string | undefined {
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
	return p;
}

/** `.` / `..` resolved, separators made one kind. */
function resolveLocation(p: string, f: IPathFlavor): string {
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
	/** CI-217: a folder name anywhere in the path (`.ssh`): the folder and everything in it. */
	readonly folders?: RegExp;
	/** CI-217: a file name anywhere (`.env`, `*.pem`). */
	readonly files?: RegExp;
	/** CI-217: a pattern of the whole normalised path ('/'-separated). */
	readonly pattern?: RegExp;
	/** CI-210: folders in `paths` whose content is no secret (a run may keep and show it). Reading them still needs the user's OK. */
	readonly open?: readonly string[];
	/**
	 * True: the AI never reads it, even when the user allows it (the keychains only; AnyAgent's own secret storage is
	 * refused by the file tools themselves). False: the user is asked, with the identity check.
	 */
	readonly never: boolean;
}

/**
 * CI-216 / CI-217: the protected locations every installation has (the only ones named in documents). CI-217: the
 * files that likely hold secrets (.ssh, .env, keys, credential files, cloud tool keys) moved from "never readable" to
 * here: the user can allow them once, for a while or always in a project, after the identity check.
 */
export const BUILT_IN_PROTECTED: readonly IBuiltInProtected[] = [
	{ id: 'builtin:ssh', label: '.ssh folders (SSH keys)', paths: ['~/.ssh'], folders: /^\.ssh$/i, never: false },
	{ id: 'builtin:env', label: '.env files', paths: [], files: /^\.env(?:\..*)?$/i, never: false },
	{ id: 'builtin:keys', label: 'key and certificate files (*.pem, *.key, id_rsa ...)', paths: [], files: /^(?:.*\.(?:pem|key|p12|pfx|jks|keystore|ppk|asc|gpg)|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?)$/i, never: false },
	{ id: 'builtin:credentials', label: 'credential files (.netrc, .npmrc, .git-credentials, credentials.json ...)', paths: [], files: /^(?:\.netrc|_netrc|\.git-credentials|\.npmrc|\.pypirc|\.pgpass|credentials(?:\.json)?|\.htpasswd)$/i, never: false },
	{ id: 'builtin:cloud', label: 'cloud and tool keys (.aws, .azure, .kube, .docker, .gnupg, gcloud)', paths: ['~/.config/gcloud'], folders: /^(?:\.aws|\.azure|\.kube|\.docker|\.gnupg)$/i, never: false },
	{ id: 'builtin:keychain', label: 'macOS keychains', paths: ['~/Library/Keychains', '/Library/Keychains'], folders: /^keychains$/i, files: /\.(?:keychain|keychain-db)$/i, never: true },
	{
		id: 'builtin:browser', label: 'Browser profile data (cookies, saved passwords)', never: false, paths: [
			'~/Library/Application Support/Google/Chrome', '~/Library/Application Support/Chromium', '~/Library/Application Support/Firefox',
			'~/Library/Application Support/Microsoft Edge', '~/Library/Application Support/BraveSoftware', '~/Library/Application Support/Arc',
			'~/Library/Safari', '~/Library/Cookies', '~/.config/google-chrome', '~/.config/chromium', '~/.config/BraveSoftware', '~/.config/microsoft-edge',
			'~/.mozilla', '~/AppData/Local/Google/Chrome/User Data', '~/AppData/Local/Microsoft/Edge/User Data', '~/AppData/Roaming/Mozilla/Firefox',
			'~/AppData/Local/BraveSoftware'
		]
	},
	// CI-234: the project map index (`<project>/.anyagent/index`) is no longer protected: it leaves every protected entry out itself
	{ id: 'builtin:anyagent', label: '~/.anyagent (AnyAgent\'s own data)', paths: ['~/.anyagent'], open: ['~/.anyagent/skills'], never: false }
];

/**
 * CI-268: the built-in locations the system itself keeps closed to the programs of an AI run (macOS), by the paths below
 * the home folder only. The others are watched by the check of the command alone: ordinary programs need them (npm reads
 * .npmrc, a program under test its own .env, the window checks a copy of ~/.anyagent).
 */
export const CLOSED_TO_PROGRAMS: readonly string[] = ['builtin:ssh', 'builtin:browser'];
export function closedToPrograms(ids: readonly string[], home: string | undefined): string[] {
	return home ? BUILT_IN_PROTECTED.filter(b => CLOSED_TO_PROGRAMS.includes(b.id) && ids.includes(b.id)).flatMap(b => b.paths.map(p => p.replace(/^~/, home))) : [];
}

/** CI-234: what a credential file is, in plain words, by its name. */
const CREDENTIAL_FILE_WORDS: Readonly<Record<string, string>> = {
	'.npmrc': 'an npm settings file', '.netrc': 'a login file', '_netrc': 'a login file', '.git-credentials': 'a Git password file',
	'.pypirc': 'a Python package settings file', '.pgpass': 'a database password file', 'credentials': 'a credentials file',
	'credentials.json': 'a credentials file', '.htpasswd': 'a web server password file'
};

/**
 * CI-234 (ANYAG-0987): a built-in protected location in plain words, with the name of the file or folder that was hit
 * ("an npm settings file (.npmrc)", "the SSH keys folder (.ssh)"). `id` is the built-in id (`builtin:...`), `path` the
 * path that was hit. undefined for a location the user added: it stays unnamed until the PIN.
 */
export function builtInPlainName(id: string, path: string): string | undefined {
	const segs = path.split(/[\\/]+/).filter(Boolean);
	const name = segs[segs.length - 1] ?? '';
	const folderOf = (re: RegExp) => segs.find(x => re.test(x));
	switch (id) {
		case 'builtin:ssh': return 'the SSH keys folder (.ssh)';
		case 'builtin:env': return `a .env file (${/^\.env/i.test(name) ? name : '.env'})`;
		case 'builtin:keys': return `a key or certificate file (${name || 'key file'})`;
		case 'builtin:credentials': {
			const words = CREDENTIAL_FILE_WORDS[name.toLowerCase()];
			return words ? `${words} (${name})` : 'a password or login file';
		}
		case 'builtin:cloud': {
			const folder = folderOf(/^(?:\.aws|\.azure|\.kube|\.docker|\.gnupg|gcloud)$/i);
			return `a cloud or tool keys folder (${folder ?? 'cloud keys'})`;
		}
		case 'builtin:browser': return 'browser profile data (cookies, saved passwords)';
		case 'builtin:anyagent': return 'AnyAgent\'s own data folder (~/.anyagent)';
		case 'builtin:keychain': return 'the macOS keychains';
		default: {
			const b = BUILT_IN_PROTECTED.find(x => x.id === id);
			return b ? b.label : undefined;
		}
	}
}

/** CI-234: a protected location as the request names it: built-in ones by name, the user's unnamed until the PIN. */
export function protectedPlaceWords(hit: { readonly entry: string; readonly path: string }): string {
	return (hit.entry.startsWith('builtin:') ? builtInPlainName(hit.entry, hit.path) : undefined) ?? 'one of the folders or files you protected';
}

/** UI-218: the normalised paths of the built-in locations, made once per flavor (a long text asks for thousands of paths). */
const builtInPaths = new WeakMap<IPathFlavor, Map<IBuiltInProtected, readonly string[]>>();
function builtInPathsOf(b: IBuiltInProtected, f: IPathFlavor): readonly string[] {
	let all = builtInPaths.get(f);
	if (!all) {
		all = new Map();
		builtInPaths.set(f, all);
	}
	let paths = all.get(b);
	if (!paths) {
		paths = b.paths.map(raw => normalizeLocation(raw, f)).filter((p): p is string => !!p);
		all.set(b, paths);
	}
	return paths;
}

/** True when a normalised path is in (or is) the built-in location `b`. `forAccess`: also where the content is no secret (IBuiltInProtected.open). */
export function isInBuiltIn(normalized: string, b: IBuiltInProtected, f: IPathFlavor, forAccess = false): boolean {
	const isOpen = () => !forAccess && !!b.open?.some(raw => { const loc = normalizeLocation(raw, f); return !!loc && isInsideLocation(normalized, loc, f); });
	if (builtInPathsOf(b, f).some(loc => isInsideLocation(normalized, loc, f)) && !isOpen()) {
		return true;
	}
	if (b.pattern && b.pattern.test(normalized.replace(/\\/g, '/'))) {
		return true;
	}
	if (b.folders || b.files) {
		const segs = normalized.split(/[\\/]+/).filter(Boolean);
		if (b.files && segs.length && b.files.test(segs[segs.length - 1])) {
			return true;
		}
		if (b.folders && segs.some(x => b.folders!.test(x))) {
			return true;
		}
	}
	return false;
}

/** The built-in location a normalised path is in, or undefined: whose content is not kept or shown, or with `forAccess`, that asks the user before the AI goes there. */
export function builtInProtectedOf(normalized: string, f: IPathFlavor, forAccess = false): IBuiltInProtected | undefined {
	return BUILT_IN_PROTECTED.find(b => !b.never && isInBuiltIn(normalized, b, f, forAccess));
}

/** CI-210: the mark (beside those of allowedOnce) of the folder of a skill the user allowed reading for this run. */
export function skillReadMark(folder: string): string {
	return `skill:${folder}`;
}

/** CI-210: whether a normalised path is in the folder of such a skill. */
export function isInAllowedSkill(normalized: string, marks: readonly string[] | undefined, f: IPathFlavor): boolean {
	return !!marks?.some(m => {
		const folder = m.startsWith('skill:') ? normalizeLocation(m.slice(6), f) : undefined;
		return !!folder && isInsideLocation(normalized, folder, f);
	});
}

/** CI-217: true when a normalised path is in a built-in location the AI never reads (the keychains). */
export function isNeverReadableBuiltIn(normalized: string, f: IPathFlavor): boolean {
	return BUILT_IN_PROTECTED.some(b => b.never && isInBuiltIn(normalized, b, f));
}

/** CI-217: the file and folder names of the built-in locations matched by name (for grep / rg / find / tree excludes). */
export function builtInNameRules(ids?: readonly string[]): { readonly files: string[]; readonly folders: string[] } {
	const files: string[] = [];
	const folders: string[] = [];
	const add = (id: string, f: string[], d: string[]) => { if (!ids || ids.includes(id)) { files.push(...f); folders.push(...d); } };
	add('builtin:ssh', [], ['.ssh']);
	add('builtin:env', ['.env', '.env.*'], []);
	add('builtin:keys', ['*.pem', '*.key', '*.p12', '*.pfx', '*.jks', '*.keystore', '*.ppk', '*.asc', '*.gpg', 'id_rsa*', 'id_dsa*', 'id_ecdsa*', 'id_ed25519*'], []);
	add('builtin:credentials', ['.netrc', '_netrc', '.git-credentials', '.npmrc', '.pypirc', '.pgpass', 'credentials', 'credentials.json', '.htpasswd'], []);
	add('builtin:cloud', [], ['.aws', '.azure', '.kube', '.docker', '.gnupg', 'gcloud']);
	return { files, folders };
}

/** CI-217: glob patterns of the built-in locations matched by name (for search excludes and git pathspecs). */
export function builtInNameGlobs(ids?: readonly string[]): string[] {
	const out: string[] = [];
	const add = (id: string, globs: string[]) => { if (!ids || ids.includes(id)) { out.push(...globs); } };
	add('builtin:ssh', ['**/.ssh/**']);
	add('builtin:env', ['**/.env', '**/.env.*']);
	add('builtin:keys', ['**/*.pem', '**/*.key', '**/*.p12', '**/*.pfx', '**/*.jks', '**/*.keystore', '**/*.ppk', '**/*.asc', '**/*.gpg', '**/id_rsa*', '**/id_dsa*', '**/id_ecdsa*', '**/id_ed25519*']);
	add('builtin:credentials', ['**/.netrc', '**/_netrc', '**/.git-credentials', '**/.npmrc', '**/.pypirc', '**/.pgpass', '**/credentials', '**/credentials.json', '**/.htpasswd']);
	add('builtin:cloud', ['**/.aws/**', '**/.azure/**', '**/.kube/**', '**/.docker/**', '**/.gnupg/**']);
	return out;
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
/**
 * What a project grant allows: `change` (changing files and running commands), or one high-risk kind `risk:<kind>`
 * (CI-217: each kind on its own, e.g. `risk:push`, `risk:delete`).
 */
export type ProjectGrantWhat = 'change' | `risk:${string}`;

/** CI-217: the words of a project grant ("Changing files and running commands", "git push"). */
export function projectGrantWords(what: ProjectGrantWhat, riskWords: Readonly<Record<string, string>>): string {
	return what === 'change' ? 'Changing files and running commands' : riskWords[what.slice(5)] ?? what.slice(5);
}

export interface IProjectGrant {
	readonly id: string;
	readonly type: 'project';
	/** Normalised project folder. */
	readonly project: string;
	readonly what: ProjectGrantWhat;
	readonly at: number;
}

/** How long a protected location stays allowed. */
/** CI-217: 'until': up to a date the user picked (`until`). */
export type ProtectedGrantLength = '15m' | '1h' | 'today' | 'project' | 'until';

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
	/** CI-217: what the AI may do there: read (list, search, read) or also change (write, edit, delete). Default read. */
	readonly level?: AccessLevel;
	/** CI-217: a grant for an AnyAgent workspace (its code, e.g. "DEMOW") instead of a project folder. */
	readonly workspace?: string;
}

/** CI-217: the level of a grant on a protected location. */
export type AccessLevel = 'read' | 'change';

/** "Read" / "Read and change". */
export function accessLevelWords(level: AccessLevel | undefined): string {
	return level === 'change' ? 'Read and change' : 'Read';
}

/** CI-217: an "allowed once" mark of a call: the entry id (read) or `<id>:change`. */
export function onceMark(entry: string, level: AccessLevel | undefined): string {
	return level === 'change' ? `${entry}:change` : entry;
}

/** CI-217: the entry is allowed once for this access (a change needs the change mark). */
export function allowedOnce(marks: readonly string[] | undefined, entry: string, access: AccessLevel = 'read'): boolean {
	return !!marks && (marks.includes(`${entry}:change`) || (access === 'read' && marks.includes(entry)));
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
		// CI-217: a CI-216 git push grant ("push") is the git push kind now
		const grants = (Array.isArray(o.grants) ? o.grants : [])
			.map(g => g && g.type === 'project' && (g.what as string) === 'push' ? { ...g, what: 'risk:push' as const } : g)
			.filter(g => g && typeof g.id === 'string' && typeof g.project === 'string' && (g.type === 'project' ? (g.what === 'change' || /^risk:[a-z]+$/.test(g.what)) : g.type === 'protected' && typeof g.entry === 'string'));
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
		case 'until': return 'until a date';
		default: return 'always';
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
export function protectedGrantFor(s: IProtectionState, entry: string, project: string | undefined, now: number, f: IPathFlavor, access: AccessLevel = 'read', workspace?: string): IProtectedGrant | undefined {
	const p = project ? norm(project, f) : undefined;
	const ws = workspace?.trim().toUpperCase();
	// CI-217: a change needs a "Read and change" grant; a workspace grant counts for runs of that workspace
	return s.grants.find((g): g is IProtectedGrant => g.type === 'protected' && g.entry === entry && isGrantActive(g, now) && (access === 'read' || g.level === 'change')
		&& (g.workspace ? !!ws && g.workspace.toUpperCase() === ws : !!p && isInsideLocation(p, norm(g.project, f), f)));
}

/** CI-217: "Workspace DEMOW" / "Project /path" of a grant. */
export function grantScopeWords(g: Pick<IProtectedGrant, 'workspace' | 'project'>): string {
	return g.workspace ? `Workspace ${g.workspace}` : `Project ${g.project}`;
}

/** Adds a grant (a project grant replaces an equal one; a protected grant replaces the one of the same entry and project). */
export function withGrant(s: IProtectionState, g: IAgentGrant, f?: IPathFlavor): IProtectionState {
	const same = (a: string, b: string) => f ? norm(a, f) === norm(b, f) : a === b;
	const others = s.grants.filter(x => !(x.type === g.type && same(x.project, g.project) && (x.type !== 'protected' || (x.workspace ?? '') === ((g as IProtectedGrant).workspace ?? '')) && (x.type === 'project' ? x.what === (g as IProjectGrant).what : x.entry === (g as IProtectedGrant).entry)));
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
	return [...new Set([...s.entries.map(e => e.project).filter((p): p is string => !!p), ...s.grants.map(g => g.project).filter(p => !!p)])];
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

/** CI-217: the visible setting "Wait before running with protected items left out" (seconds; 0: no wait). */
export const PROTECTED_WAIT_SETTING = 'anyagent.agentPermissions.protectedWaitSeconds';
export const PROTECTED_WAIT_DEFAULT_SECONDS = 10;

/** CI-217: the wait in ms of a setting value (not set: 10 s; 0: no wait; at most 120 s). */
export function protectedWaitMsOf(v: unknown): number {
	const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
	return (Number.isFinite(n) ? Math.max(0, Math.min(120, Math.round(n))) : PROTECTED_WAIT_DEFAULT_SECONDS) * 1000;
}
