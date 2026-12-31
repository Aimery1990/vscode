/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { isLinux, isWindows } from '../../../../base/common/platform.js';
import { env as processEnv } from '../../../../base/common/process.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { FileChangeType, IFileService } from '../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { IAnyAgentIdentityService } from '../../accountManagement/common/anyagentIdentity.js';
import { accountSecretKey, accountStorageKey } from '../../customModules/common/anyagentAccountData.js';
import { CENTRAL_CODING_FOLDERS_SETTING } from '../common/agentCentralSettings.js';
import { onDidRemoveAnyAgentWorkspace } from '../../workspacesExplorer/common/workspaceRemoved.js';
import {
	AccessLevel, allowedOnce, isInAllowedSkill, builtInProtectedOf, BUILT_IN_PROTECTED, EMPTY_PROTECTION_STATE, entryApplies, fromHex, grantUntil, hashIndex, IAgentGrant, IPathFlavor, IProtectedEntry,
	IProtectionLogLine, IProtectionState, isInsideLocation, LocationHasher, matchProtectedHash, normalizeLocation, pathFlavor, projectGrantFor, ProjectGrantWhat,
	projectOfPath, projectsNamed, protectedGrantFor, ProtectedGrantLength, PROTECTION_LOG_MAX, randomBytes, readProtectionState, toHex, withGrant, withoutExpired,
	withoutGrant, withoutProject
} from '../common/agentProtection.js';
import { afterWrongPin, hashPin, IPinHash, IPlatformIdentity, newPinProblem, pinTryState, pinWaitText, readPinHash, readPinTries, verifyPinHash } from '../common/identityPin.js';

/*
 * CI-216 (ANYAG-0927): the AI's access rules of this device, shared by Agent Central and every AI Agent card:
 * - project grants ("Always allow changing files and running commands in this project", "Always allow git push in
 *   this project");
 * - protected locations (built-in, the user's for all projects, per project): stored as salted hashes in the account's
 *   data of this device (APPLICATION storage, never inside a project folder); the plain list, the HMAC key, the PIN hash
 *   and the private access log only in the secret storage (encrypted by the operating system);
 * - grants on protected locations (once / 15 minutes / 1 hour / today / always in a project), each after the identity
 *   check (a 6-digit PIN, or Touch ID where the window registered it);
 * - cleanup when a project or workspace is removed.
 * Nothing here is ever put in a prompt or a tool description.
 */

export const IAgentPermissionsService = createDecorator<IAgentPermissionsService>('anyagentPermissionsService');

/** A protected location a path hit (not covered by a grant). */
export interface IProtectedHit {
	/** CI-217: what the call does there (a change needs a "Read and change" grant). */
	readonly access?: AccessLevel;
	/** CI-217: it is allowed for reading only; this call would change it. */
	readonly readOnly?: boolean;
	/** The user entry id, or the built-in id ("builtin:browser"). */
	readonly entry: string;
	/** The real path that was asked for (normalised). */
	readonly path: string;
	/** The project the call works in (normalised; undefined: the run has no folder). */
	readonly project?: string;
	/** A built-in location: its label. */
	readonly builtIn?: string;
}

/** CI-217: the protected locations near one folder, for one check (see IAgentPermissionsService.lookup). */
export interface IProtectedLookup {
	/** How many user entries this lookup holds (only the ones under or above its folder). */
	readonly entryCount: number;
	/** The protected location a path is in, when no grant covers it (built-in ones by path or name, and the user's). */
	isProtected(path: string): IProtectedHit | undefined;
	/** A protected location inside a folder (user entries and built-in folders; not by file name). */
	inside(realFolder: string): IProtectedHit | undefined;
	/** CI-217: every protected location inside a folder (user entries and built-in folders). */
	insideAll(realFolder: string): IProtectedHit[];
	/** The protected locations inside a folder, relative to it ('/'-separated, lower case where case is ignored). */
	hiddenInside(realFolder: string): string[];
	/** The same with the names as written by the user (for excludes of programs that compare names exactly). */
	hiddenInsideExact(realFolder: string): string[];
}

export interface IIdentityStatus {
	readonly hasPin: boolean;
	readonly locked: boolean;
	readonly waitMs: number;
	readonly triesLeft: number;
	/** The sentence when a try cannot be made now ('' when it can). */
	readonly waitText: string;
	/** The user signed in again on this computer: a new PIN may be set without the old one. */
	readonly resetAllowed: boolean;
	/** "Touch ID" when the computer offers it. */
	readonly platform?: string;
}

/** One protected entry for the settings list (never the plain path; that needs the identity check). */
export interface IProtectedEntryRow {
	readonly id: string;
	/** Undefined: all projects. */
	readonly project?: string;
	readonly at: number;
}

export interface IAgentPermissionsService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	/** How paths compare on this computer. */
	flavor(): IPathFlavor;

	/** The project a path belongs to among `allowedFolders` (normalised). */
	projectOf(path: string | undefined, allowedFolders: readonly string[]): string | undefined;
	hasProjectGrant(project: string | undefined, what: ProjectGrantWhat): boolean;
	addProjectGrant(project: string, what: ProjectGrantWhat): Promise<void>;

	/**
	 * The protected location `realPath` is in (or is), when no grant covers it for the run's folders; undefined when it
	 * is not protected or a grant allows it (a use under a grant is written to the private log). `allowOnce`: entries
	 * the user allowed for this one call.
	 */
	protectedHit(realPath: string, allowedFolders: readonly string[], who: string, allowOnce?: readonly string[], access?: AccessLevel, workspace?: string, ignoreGrants?: boolean): Promise<IProtectedHit | undefined>;
	/**
	 * CI-217: a short-lived lookup for one check: the plain paths of the user's entries under (or above) `scope` are
	 * decrypted from the secret storage now, kept only in the returned object, and gone when the caller drops it.
	 * Nothing of the plain list is kept in the service, in a cache, a log or anything a model reads.
	 */
	/** `ignoreGrants` (CI-234): every protected location counts, allowed or not (what the project map leaves out). */
	lookup(scope: string, allowedFolders: readonly string[], allowOnce?: readonly string[], workspace?: string, ignoreGrants?: boolean): Promise<IProtectedLookup>;
	/**
	 * CI-217: a protected location inside `realFolder` (a listing, a copy or a search of it would show it), also files
	 * protected by their name (.env, keys ...) found by a short bounded walk; undefined when none (or all allowed).
	 */
	protectedInsideDeep(realFolder: string, allowedFolders: readonly string[], allowOnce?: readonly string[], workspace?: string, ignoreGrants?: boolean): Promise<IProtectedHit | undefined>;
	/**
	 * CI-217: every protected location (distinct entries, at most 50) a listing / search of `realFolder` would leave out:
	 * its children only (`deep` false: ls), or the whole tree by a short bounded walk. Nothing of it is kept.
	 */
	protectedEntriesInside(realFolder: string, allowedFolders: readonly string[], deep: boolean, allowOnce?: readonly string[], workspace?: string, ignoreGrants?: boolean): Promise<IProtectedHit[]>;
	/** CI-217: the built-in locations matched by name that are not allowed in this project (for search excludes). */
	ungrantedBuiltIns(project: string | undefined, allowOnce?: readonly string[], workspace?: string): string[];
	/** The protected locations inside `realFolder` as paths relative to it ('/'-separated), for the project map. */
	hiddenInside(realFolder: string, allowedFolders: readonly string[], allowOnce?: readonly string[], workspace?: string, ignoreGrants?: boolean): Promise<string[]>;
	/** True when there is no user entry at all (listings can skip the hash checks). */
	hasNoEntries(): boolean;
	/**
	 * CI-312: whether the user's whole list can be read and checked (also true without entries). False: the secret key is
	 * gone, new or unreadable, or an entry has no readable path; then no path would count as protected.
	 */
	protectedListReadable(): Promise<boolean>;

	/** Records an allowed protected location (after the identity check; false: not verified, nothing allowed). */
	allowProtected(hit: IProtectedHit, length: ProtectedGrantLength | 'once', who: string, level?: AccessLevel): Promise<boolean>;
	/**
	 * CI-217: grants on several protected locations with one identity check (the user opened access to what a result
	 * left out, or from Settings ahead of time). False: the check was not passed; nothing allowed.
	 */
	allowProtectedMany(hits: readonly IProtectedHit[], length: ProtectedGrantLength | 'once', who: string, level?: AccessLevel, scope?: { readonly workspace?: string; readonly until?: number }): Promise<boolean>;
	/** CI-217: the plain paths of some entries (built-in ones: their label), after a fresh identity check (undefined: not verified). */
	revealSome(ids: readonly string[]): Promise<Map<string, string> | undefined>;
	/** Records that the user did not allow it. */
	noteDenied(hit: IProtectedHit, who: string): void;

	/** The user's entries (no plain paths). */
	entries(): IProtectedEntryRow[];
	/** Adds a location (a typed or picked path); '' or the problem. */
	addEntry(path: string, project?: string): Promise<string>;
	removeEntry(id: string): Promise<void>;
	/** The plain paths of the entries, after a fresh identity check (undefined: not verified). */
	revealEntries(): Promise<Map<string, string> | undefined>;
	/** The plain path of a protected grant's entry for the settings list, after a fresh identity check. */
	grants(): IAgentGrant[];
	revokeGrant(id: string): Promise<void>;
	/** Projects named by entries or grants whose folder does not exist any more. */
	missingProjects(): Promise<string[]>;
	/** Removes the entries and grants of a project (and of the projects inside it). */
	removeProject(path: string): Promise<{ readonly entries: number; readonly grants: number }>;
	/** The private log, after a fresh identity check (undefined: not verified). */
	readLog(): Promise<IProtectionLogLine[] | undefined>;

	identityStatus(): Promise<IIdentityStatus>;
	/** Sets the PIN ('' or the problem). `oldPin` is needed when one is set, unless a reset is allowed. */
	setPin(pin: string, repeat: string, oldPin?: string): Promise<string>;
	/** Checks the PIN ('' or the problem; wrong tries count). */
	verifyPin(pin: string): Promise<string>;
	/** The system check (Touch ID) instead of the PIN. */
	verifyPlatform(reason: string): Promise<boolean>;
	/** Uses up a successful identity check of the last 2 minutes (true when there was one). */
	takeVerification(): boolean;
}

const STATE_KEY = 'anyagent.agentPermissions.state';
const TRIES_KEY = 'anyagent.agentPermissions.pinTries';
const RESET_KEY = 'anyagent.agentPermissions.pinResetUntil';
const SECRET_HMAC = 'anyagent.agentPermissions.key';
const SECRET_PLAIN = 'anyagent.agentPermissions.protectedPaths';
const SECRET_PIN = 'anyagent.agentPermissions.pin';
const SECRET_LOG = 'anyagent.agentPermissions.log';

/** A successful identity check counts for this long (one answer or one Show). */
const VERIFIED_FOR_MS = 2 * 60_000;
/** A new PIN may be set without the old one for this long after the user signed in again. */
const RESET_FOR_MS = 30 * 60_000;

/** CI-216: the service of this window, for the request views (they are drawn by plain functions). */
let current: IAgentPermissionsService | undefined;
export function agentPermissionsForViews(): IAgentPermissionsService | undefined {
	return current;
}

/** The system identity check the window registered (Touch ID); none on the web. */
let platformIdentity: IPlatformIdentity | undefined;
export function registerPlatformIdentity(p: IPlatformIdentity | undefined): void {
	platformIdentity = p;
}

/** One plain entry: the path as the user gave it (shown), its normalised form and its real path when that differs. */
interface IPlainEntry {
	readonly path: string;
	readonly norm?: string;
	readonly real?: string;
}

export class AgentPermissionsService extends Disposable implements IAgentPermissionsService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	private readonly _flavor: IPathFlavor;
	private state: IProtectionState = EMPTY_PROTECTION_STATE;
	private stateKey = '';
	private index = new Map<string, string>();
	private hasher: LocationHasher | undefined;
	private secretKey: Uint8Array | undefined;
	private loaded: Promise<void> | undefined;
	private verifiedAt = 0;
	private lastIdentityState: string | undefined;
	private signedOutAfterSignIn = false;

	private codingFolders: string[] = [];

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@ISecretStorageService private readonly secretStorageService: ISecretStorageService,
		@IFileService private readonly fileService: IFileService,
		@IPathService pathService: IPathService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IAnyAgentIdentityService identityService: IAnyAgentIdentityService,
		@ILogService private readonly logService: ILogService
	) {
		super();
		current = this;
		this._register(toDisposable(() => { if (current === this) { current = undefined; } }));
		let home = '';
		try {
			const h = pathService.userHome({ preferLocal: true }) as URI | undefined;
			home = typeof h?.fsPath === 'string' ? h.fsPath : '';
		} catch {
			home = '';
		}
		home ||= processEnv['HOME'] || processEnv['USERPROFILE'] || '';
		this._flavor = pathFlavor(isWindows ? 'windows' : isLinux ? 'linux' : 'mac', home);
		this.readState();
		void this.ensureLoaded();
		// another window changed the state (the same account on this device)
		this._register(this.storageService.onDidChangeValue(StorageScope.APPLICATION, undefined, this._store)(e => {
			if (e.key === this.stateKey) {
				this.readState();
				this._onDidChange.fire();
			}
		}));
		// F: a workspace removed from the Workspaces pane takes its projects' grants and entries with it
		this._register(onDidRemoveAnyAgentWorkspace(uri => { if (uri.scheme === 'file') { void this.removeProject(uri.fsPath); } }));
		// F: a folder removed from "Agent Central: Coding Folders"
		this.codingFolders = this.readCodingFolders();
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (!e.affectsConfiguration(CENTRAL_CODING_FOLDERS_SETTING)) {
				return;
			}
			const now = this.readCodingFolders();
			const gone = this.codingFolders.filter(f => !now.includes(f));
			this.codingFolders = now;
			for (const f of gone) {
				void this.removeProject(f);
			}
		}));
		// F: a project folder deleted on disk
		this._register(this.fileService.onDidFilesChange(e => {
			if (!e.gotDeleted()) {
				return;
			}
			for (const p of projectsNamed(this.state)) {
				if (e.contains(URI.file(p), FileChangeType.DELETED)) {
					void this.removeProject(p);
				}
			}
		}));
		// E: signing in again (after a sign-out in this window) allows a new PIN without the old one
		// CI-217: only a real sign-out of a signed-in account followed by a sign-in counts (not a start-up that settled as
		// signed out first and found the account later)
		this.lastIdentityState = identityService.identityState;
		this._register(identityService.onDidChangeIdentity(e => {
			const was = this.lastIdentityState;
			this.lastIdentityState = e.state;
			if (e.state === 'signedOut' && was === 'signedIn') {
				this.signedOutAfterSignIn = true;
			}
			if (e.state === 'signedIn' && was === 'signedOut' && this.signedOutAfterSignIn) {
				this.signedOutAfterSignIn = false;
				this.storageService.store(accountStorageKey(RESET_KEY, this.storageService), String(Date.now() + RESET_FOR_MS), StorageScope.APPLICATION, StorageTarget.MACHINE);
				this.logService.info('[AgentPermissions] Signed in again: a new PIN may be set without the old one for 30 minutes.');
			}
			// the account may have changed: its own state and secrets
			this.loaded = undefined;
			this.readState();
			void this.ensureLoaded().then(() => this._onDidChange.fire());
		}));
	}

	flavor(): IPathFlavor {
		return this._flavor;
	}

	private readCodingFolders(): string[] {
		const v = this.configurationService.getValue<unknown>(CENTRAL_CODING_FOLDERS_SETTING);
		return (Array.isArray(v) ? v : []).map(x => String(x ?? '').trim()).filter(Boolean);
	}

	// ----- state -----

	private readState(): void {
		this.stateKey = accountStorageKey(STATE_KEY, this.storageService);
		this.state = withoutExpired(readProtectionState(this.storageService.get(this.stateKey, StorageScope.APPLICATION)), Date.now());
		this.index = hashIndex(this.state);
	}

	private saveState(next: IProtectionState): void {
		this.state = next;
		this.index = hashIndex(next);
		this.stateKey = accountStorageKey(STATE_KEY, this.storageService);
		if (next.entries.length === 0 && next.grants.length === 0) {
			this.storageService.remove(this.stateKey, StorageScope.APPLICATION);
		} else {
			this.storageService.store(this.stateKey, JSON.stringify(next), StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
		this._onDidChange.fire();
	}

	private secret(base: string): string {
		return accountSecretKey(base, this.storageService);
	}

	/** Loads the HMAC key (made on first use) and the plain list from the secret storage. */
	private ensureLoaded(): Promise<void> {
		this.loaded ??= (async () => {
			try {
				let hex = await this.secretStorageService.get(this.secret(SECRET_HMAC));
				if (!hex || !/^[0-9a-f]{64}$/.test(hex)) {
					hex = toHex(randomBytes(32));
					await this.secretStorageService.set(this.secret(SECRET_HMAC), hex);
				}
				this.secretKey = fromHex(hex);
				this.hasher = new LocationHasher(this.secretKey);
			} catch (err) {
				this.logService.warn(`[AgentPermissions] The secret key could not be read: ${err instanceof Error ? err.message : String(err)}`);
			}
		})();
		return this.loaded;
	}

	/** CI-217: the plain list, decrypted now for one use (never kept by the service). */
	private async readPlain(): Promise<Map<string, IPlainEntry>> {
		try {
			const o = JSON.parse(await this.secretStorageService.get(this.secret(SECRET_PLAIN)) || '{}') as Record<string, IPlainEntry>;
			return new Map(Object.entries(o).filter(([, v]) => v && typeof v.path === 'string'));
		} catch {
			return new Map();
		}
	}

	private async savePlain(plain: Map<string, IPlainEntry>): Promise<void> {
		await this.secretStorageService.set(this.secret(SECRET_PLAIN), JSON.stringify(Object.fromEntries(plain)));
	}

	private async log(line: Omit<IProtectionLogLine, 'at'>): Promise<void> {
		try {
			const raw = await this.secretStorageService.get(this.secret(SECRET_LOG));
			const lines = (JSON.parse(raw || '[]') as IProtectionLogLine[]).slice(-(PROTECTION_LOG_MAX - 1));
			lines.push({ at: Date.now(), ...line });
			await this.secretStorageService.set(this.secret(SECRET_LOG), JSON.stringify(lines));
		} catch (err) {
			this.logService.warn(`[AgentPermissions] The private log could not be written: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	// ----- projects -----

	projectOf(path: string | undefined, allowedFolders: readonly string[]): string | undefined {
		const norm = path ? normalizeLocation(path, this._flavor) : undefined;
		return projectOfPath(norm, allowedFolders, this._flavor);
	}

	hasProjectGrant(project: string | undefined, what: ProjectGrantWhat): boolean {
		const p = project ? normalizeLocation(project, this._flavor) : undefined;
		return !!p && !!projectGrantFor(this.state, p, what, this._flavor);
	}

	async addProjectGrant(project: string, what: ProjectGrantWhat): Promise<void> {
		const p = project.trim().replace(/[\\/]+$/, '') || project;
		if (!normalizeLocation(p, this._flavor)) {
			return;
		}
		this.saveState(withGrant(this.state, { id: generateUuid(), type: 'project', project: p, what, at: Date.now() }, this._flavor));
	}

	// ----- protected locations -----

	hasNoEntries(): boolean {
		return this.state.entries.length === 0;
	}

	async protectedListReadable(): Promise<boolean> {
		if (this.hasNoEntries()) {
			return true;
		}
		await this.ensureLoaded();
		const hasher = this.hasher;
		if (!hasher) {
			return false;
		}
		const plain = await this.readPlain();
		for (const e of this.state.entries) {
			const p = plain.get(e.id);
			const norm = p && (p.norm ?? normalizeLocation(p.path, this._flavor));
			// (a key made anew gives other hashes than the stored ones)
			if (!p || !norm || !e.hashes.includes(await hasher.hash(norm)) || (p.real && !e.hashes.includes(await hasher.hash(p.real)))) {
				return false;
			}
		}
		return true;
	}

	private projectsOf(allowedFolders: readonly string[]): string[] {
		return allowedFolders.map(a => normalizeLocation(a, this._flavor)).filter((a): a is string => !!a);
	}

	async protectedHit(realPath: string, allowedFolders: readonly string[], who: string, allowOnce?: readonly string[], access: AccessLevel = 'read', workspace?: string, ignoreGrants?: boolean): Promise<IProtectedHit | undefined> {
		const target = normalizeLocation(realPath, this._flavor);
		if (!target) {
			return undefined;
		}
		const projects = this.projectsOf(allowedFolders);
		const project = projectOfPath(target, allowedFolders, this._flavor);
		let hit: IProtectedHit | undefined;
		// CI-210: the skills: only those the user allowed for this run are read without a question
		const builtIn = builtInProtectedOf(target, this._flavor, access === 'change' || !ignoreGrants && !isInAllowedSkill(target, allowOnce, this._flavor));
		if (builtIn) {
			hit = { entry: builtIn.id, path: realPath, project, builtIn: builtIn.label };
		} else if (this.state.entries.length) {
			await this.ensureLoaded();
			if (this.hasher) {
				const applicable = new Map([...this.index].filter(([, id]) => {
					const e = this.state.entries.find(x => x.id === id);
					return !!e && entryApplies(e, target, projects, this._flavor);
				}));
				const m = await matchProtectedHash(target, this._flavor, applicable, this.hasher);
				if (m) {
					hit = { entry: m.entry, path: realPath, project };
				}
			}
		}
		if (!hit || ignoreGrants) {
			return hit;
		}
		if (allowedOnce(allowOnce, hit.entry, access)) {
			void this.log({ event: 'use', path: realPath, who, detail: `allowed once (${access === 'change' ? 'change' : 'read'})` });
			return undefined;
		}
		const grant = protectedGrantFor(this.state, hit.entry, project, Date.now(), this._flavor, access, workspace);
		if (grant) {
			void this.log({ event: 'use', path: realPath, who, detail: `under the grant ${grant.length} (${access === 'change' ? 'change' : 'read'})` });
			return undefined;
		}
		// CI-217: a change of a location allowed for reading only: the request asks to raise the level
		const readOnly = access === 'change' && (allowedOnce(allowOnce, hit.entry) || !!protectedGrantFor(this.state, hit.entry, project, Date.now(), this._flavor, 'read', workspace));
		return { ...hit, access, ...(readOnly ? { readOnly: true } : {}) };
	}

	async lookup(scope: string, allowedFolders: readonly string[], allowOnce?: readonly string[], workspace?: string, ignoreGrants?: boolean): Promise<IProtectedLookup> {
		const f = this._flavor;
		const near = normalizeLocation(scope, f);
		const projects = this.projectsOf(allowedFolders);
		const state = this.state;
		const now = Date.now();
		// only the entries under or above the scope are kept, only in this object
		const kept: { id: string; locs: string[]; shown: string; entry: IProtectedEntry }[] = [];
		if (near && state.entries.length) {
			const plain = await this.readPlain();
			for (const e of state.entries) {
				const p = plain.get(e.id);
				if (!p) {
					continue;
				}
				const locs = [p.norm ?? normalizeLocation(p.path, f), p.real].filter((x): x is string => !!x);
				if (locs.some(l => isInsideLocation(l, near, f) || isInsideLocation(near, l, f))) {
					kept.push({ id: e.id, locs, shown: p.path, entry: e });
				}
			}
		}
		const builtInFolders = BUILT_IN_PROTECTED.filter(b => !b.never).flatMap(b => b.paths.map(raw => ({ id: b.id, label: b.label, loc: normalizeLocation(raw, f), shown: raw.replace(/^~/, f.home) }))).filter((x): x is { id: string; label: string; loc: string; shown: string } => !!x.loc);
		const free = (id: string, project: string | undefined) => !ignoreGrants && (allowedOnce(allowOnce, id) || !!protectedGrantFor(state, id, project, now, f, 'read', workspace));
		const sep = f.windows ? '\\' : '/';
		const insideList = (realFolder: string) => {
			const folder = normalizeLocation(realFolder, f);
			if (!folder) {
				return [];
			}
			const project = projectOfPath(folder, allowedFolders, f);
			const out: { id: string; loc: string; shown: string; builtIn?: string; project?: string }[] = [];
			for (const k of kept) {
				for (const loc of k.locs) {
					if (loc !== folder && isInsideLocation(loc, folder, f) && entryApplies(k.entry, loc, projects, f) && !free(k.id, project)) {
						out.push({ id: k.id, loc, shown: k.shown, project });
					}
				}
			}
			for (const b of builtInFolders) {
				if (b.loc !== folder && isInsideLocation(b.loc, folder, f) && !free(b.id, project)) {
					out.push({ id: b.id, loc: b.loc, shown: b.shown, builtIn: b.label, project });
				}
			}
			return out.map(x => ({ ...x, folder }));
		};
		return {
			entryCount: kept.length,
			isProtected: (path: string) => {
				const target = normalizeLocation(path, f);
				if (!target) {
					return undefined;
				}
				const b = builtInProtectedOf(target, f, !ignoreGrants && !isInAllowedSkill(target, allowOnce, f));
				const at = kept.filter(k => k.locs.some(l => isInsideLocation(target, l, f)));
				if (!b && !at.length) {
					return undefined; // (UI-218: the usual case; the project is looked up only for a hit)
				}
				const project = projectOfPath(target, allowedFolders, f);
				if (b && !free(b.id, project)) {
					return { entry: b.id, path, project, builtIn: b.label };
				}
				const k = at.find(x => !free(x.id, project) && entryApplies(x.entry, target, projects, f));
				return k && { entry: k.id, path, project };
			},
			insideAll: (realFolder: string) => insideList(realFolder).map(x => ({ entry: x.id, path: x.shown, project: x.project, ...(x.builtIn ? { builtIn: x.builtIn } : {}) })),
			inside: (realFolder: string) => {
				const x = insideList(realFolder)[0];
				return x ? { entry: x.id, path: x.shown, project: x.project, ...(x.builtIn ? { builtIn: x.builtIn } : {}) } : undefined;
			},
			hiddenInside: (realFolder: string) => [...new Set(insideList(realFolder).map(x => x.loc.slice(x.folder.length + (x.folder.endsWith(sep) ? 0 : 1)).split(sep).join('/')))],
			hiddenInsideExact: (realFolder: string) => [...new Set(insideList(realFolder).map(x => {
				// the user's own spelling when it is the same path (only the case differs)
				const exact = normalizeLocation(x.shown, f) === x.loc ? x.shown.replace(/[\\/]+$/, '') : x.loc;
				return exact.slice(x.folder.length + (x.folder.endsWith(sep) ? 0 : 1)).split(/[\\/]/).join('/');
			}))]
		};
	}

	async hiddenInside(realFolder: string, allowedFolders: readonly string[], allowOnce?: readonly string[], workspace?: string, ignoreGrants?: boolean): Promise<string[]> {
		return (await this.lookup(realFolder, allowedFolders, allowOnce, workspace, ignoreGrants)).hiddenInside(realFolder);
	}

	ungrantedBuiltIns(project: string | undefined, allowOnce?: readonly string[], workspace?: string): string[] {
		const now = Date.now();
		return BUILT_IN_PROTECTED.filter(b => !b.never && !allowedOnce(allowOnce, b.id) && !protectedGrantFor(this.state, b.id, project, now, this._flavor, 'read', workspace)).map(b => b.id);
	}

	async protectedInsideDeep(realFolder: string, allowedFolders: readonly string[], allowOnce?: readonly string[], workspace?: string, ignoreGrants?: boolean): Promise<IProtectedHit | undefined> {
		const look = await this.lookup(realFolder, allowedFolders, allowOnce, workspace, ignoreGrants);
		const near = look.inside(realFolder);
		if (near) {
			return near;
		}
		// files protected by their name: a short walk (nothing of it is kept)
		let hit: IProtectedHit | undefined;
		let seen = 0;
		const walk = async (dir: URI, depth: number): Promise<void> => {
			if (hit || depth > 8 || seen > 4000) {
				return;
			}
			let children: { resource: URI; name: string; isDirectory: boolean }[];
			try {
				children = (await this.fileService.resolve(dir)).children ?? [];
			} catch {
				return;
			}
			for (const c of children) {
				if (hit || ++seen > 4000) {
					return;
				}
				if (c.isDirectory && (c.name === 'node_modules' || c.name === '.git')) {
					continue;
				}
				hit = look.isProtected(c.resource.fsPath);
				if (!hit && c.isDirectory) {
					await walk(c.resource, depth + 1);
				}
			}
		};
		await walk(URI.file(realFolder), 0);
		return hit;
	}

	async protectedEntriesInside(realFolder: string, allowedFolders: readonly string[], deep: boolean, allowOnce?: readonly string[], workspace?: string, ignoreGrants?: boolean): Promise<IProtectedHit[]> {
		const look = await this.lookup(realFolder, allowedFolders, allowOnce, workspace, ignoreGrants);
		const found = new Map<string, IProtectedHit>();
		const add = (h: IProtectedHit | undefined) => { if (h && !found.has(h.entry)) { found.set(h.entry, h); } };
		if (deep) {
			look.insideAll(realFolder).forEach(add);
		}
		let seen = 0;
		const walk = async (dir: URI, depth: number): Promise<void> => {
			if (depth > 8 || seen > 4000 || found.size >= 50) {
				return;
			}
			let children: { resource: URI; name: string; isDirectory: boolean }[];
			try {
				children = (await this.fileService.resolve(dir)).children ?? [];
			} catch {
				return;
			}
			for (const c of children) {
				if (++seen > 4000 || found.size >= 50) {
					return;
				}
				if (c.isDirectory && (c.name === 'node_modules' || c.name === '.git')) {
					continue;
				}
				const hit = look.isProtected(c.resource.fsPath);
				add(hit);
				if (!hit && c.isDirectory && deep) {
					await walk(c.resource, depth + 1);
				}
			}
		};
		await walk(URI.file(realFolder), 0);
		return [...found.values()];
	}

	takeVerification(): boolean {
		const ok = Date.now() - this.verifiedAt < VERIFIED_FOR_MS;
		this.verifiedAt = 0;
		return ok;
	}

	async allowProtected(hit: IProtectedHit, length: ProtectedGrantLength | 'once', who: string, level: AccessLevel = 'read'): Promise<boolean> {
		return this.allowProtectedMany([hit], length, who, level);
	}

	async allowProtectedMany(hits: readonly IProtectedHit[], length: ProtectedGrantLength | 'once', who: string, level: AccessLevel = 'read', scope?: { readonly workspace?: string; readonly until?: number }): Promise<boolean> {
		if (!this.takeVerification()) {
			for (const hit of hits) {
				await this.log({ event: 'deny', path: hit.path, who, detail: 'not allowed: the identity check was not passed' });
			}
			return false;
		}
		// the keychains and AnyAgent's own accounts are never allowed
		const allowed = hits.filter(h => !BUILT_IN_PROTECTED.some(b => b.never && b.id === h.entry));
		if (length !== 'once') {
			let state = withoutExpired(this.state, Date.now());
			for (const hit of allowed) {
				const project = hit.project ?? hit.path;
				const until = length === 'until' ? scope?.until : grantUntil(length, Date.now());
				state = withGrant(state, { id: generateUuid(), type: 'protected', entry: hit.entry, project: scope?.workspace ? '' : project, length, until, at: Date.now(), level, ...(scope?.workspace ? { workspace: scope.workspace.toUpperCase() } : {}) }, this._flavor);
			}
			this.saveState(state);
		}
		for (const hit of allowed) {
			await this.log({ event: 'grant', path: hit.path, who, detail: `${length === 'once' ? 'allowed once' : `allowed ${length}`} (${level === 'change' ? 'read and change' : 'read'})` });
		}
		return allowed.length > 0;
	}

	async revealSome(ids: readonly string[]): Promise<Map<string, string> | undefined> {
		if (!this.takeVerification()) {
			return undefined;
		}
		const plain = await this.readPlain();
		const out = new Map<string, string>();
		for (const id of ids) {
			const b = BUILT_IN_PROTECTED.find(x => x.id === id);
			const p = b ? b.label : plain.get(id)?.path;
			if (p) {
				out.set(id, p);
			}
		}
		// the check counts for the choice that follows (the grant)
		this.verifiedAt = Date.now();
		return out;
	}

	noteDenied(hit: IProtectedHit, who: string): void {
		void this.log({ event: 'deny', path: hit.path, who, detail: 'not allowed by the user' });
	}

	entries(): IProtectedEntryRow[] {
		return this.state.entries.map(e => ({ id: e.id, ...(e.project ? { project: e.project } : {}), at: e.at }));
	}

	private async realOf(path: string): Promise<string | undefined> {
		try {
			const uri = URI.file(path);
			if (!(await this.fileService.exists(uri))) {
				return undefined;
			}
			return (await this.fileService.realpath(uri))?.fsPath;
		} catch {
			return undefined;
		}
	}

	async addEntry(path: string, project?: string): Promise<string> {
		const norm = normalizeLocation(path, this._flavor);
		if (!norm) {
			return 'Give the full path of a folder or file (it starts with / or ~).';
		}
		const projRaw = project?.trim() ? project.trim().replace(/^~(?=$|[\\/])/, this._flavor.home).replace(/[\\/]+$/, '') : undefined;
		const proj = projRaw && normalizeLocation(projRaw, this._flavor) ? projRaw : undefined;
		if (projRaw && !proj) {
			return 'Give the full path of the project folder.';
		}
		await this.ensureLoaded();
		if (!this.hasher) {
			return 'The secure storage of this computer is not available, so protected locations cannot be saved.';
		}
		const realRaw = await this.realOf(path.replace(/^~(?=$|[\\/])/, this._flavor.home));
		const real = realRaw ? normalizeLocation(realRaw, this._flavor) : undefined;
		const hashes = [await this.hasher.hash(norm), ...(real && real !== norm ? [await this.hasher.hash(real)] : [])];
		const same = this.state.entries.find(e => e.hashes.some(h => hashes.includes(h)) && normalizeLocation(e.project ?? '/', this._flavor) === normalizeLocation(proj ?? '/', this._flavor));
		if (same) {
			return 'This location is already protected.';
		}
		const entry: IProtectedEntry = { id: generateUuid(), hashes, ...(proj ? { project: proj } : {}), at: Date.now() };
		const shown = path.trim().replace(/^["']|["']$/g, '').replace(/^~(?=$|[\\/])/, this._flavor.home).replace(/(.)[\\/]+$/, '$1');
		const plain = await this.readPlain();
		plain.set(entry.id, { path: shown, norm, ...(real && real !== norm ? { real } : {}) });
		await this.savePlain(plain);
		this.saveState({ ...this.state, entries: [...this.state.entries, entry] });
		await this.log({ event: 'add', path: shown, detail: proj ? `for the project ${proj}` : 'for all projects' });
		return '';
	}

	async removeEntry(id: string): Promise<void> {
		await this.ensureLoaded();
		const plain = await this.readPlain();
		const p = plain.get(id);
		plain.delete(id);
		await this.savePlain(plain);
		this.saveState({ ...this.state, entries: this.state.entries.filter(e => e.id !== id), grants: this.state.grants.filter(g => g.type !== 'protected' || g.entry !== id) });
		await this.log({ event: 'remove', path: p?.path });
	}

	async revealEntries(): Promise<Map<string, string> | undefined> {
		if (!this.takeVerification()) {
			return undefined;
		}
		await this.ensureLoaded();
		const out = new Map<string, string>();
		const plain = await this.readPlain();
		for (const e of this.state.entries) {
			out.set(e.id, plain.get(e.id)?.path ?? '(not readable on this computer)');
		}
		for (const b of BUILT_IN_PROTECTED) {
			out.set(b.id, b.label);
		}
		return out;
	}

	grants(): IAgentGrant[] {
		return withoutExpired(this.state, Date.now()).grants.slice();
	}

	async revokeGrant(id: string): Promise<void> {
		const g = this.state.grants.find(x => x.id === id);
		this.saveState(withoutGrant(this.state, id));
		if (g?.type === 'protected') {
			await this.ensureLoaded();
			await this.log({ event: 'revoke', path: (await this.readPlain()).get(g.entry)?.path ?? g.entry, detail: `the grant ${g.length} in ${g.project}` });
		}
	}

	async missingProjects(): Promise<string[]> {
		const out: string[] = [];
		for (const p of projectsNamed(this.state)) {
			try {
				if (!(await this.fileService.exists(URI.file(p)))) {
					out.push(p);
				}
			} catch {
				out.push(p);
			}
		}
		return out;
	}

	async removeProject(path: string): Promise<{ readonly entries: number; readonly grants: number }> {
		if (!normalizeLocation(path, this._flavor)) {
			return { entries: 0, grants: 0 };
		}
		const r = withoutProject(this.state, path, this._flavor);
		if (r.removedEntries.length === 0 && r.removedGrants === 0) {
			return { entries: 0, grants: 0 };
		}
		await this.ensureLoaded();
		if (r.removedEntries.length) {
			const plain = await this.readPlain();
			r.removedEntries.forEach(id => plain.delete(id));
			await this.savePlain(plain);
		}
		this.saveState(r.state);
		this.logService.info(`[AgentPermissions] A project was removed: ${r.removedEntries.length} protected location(s) and ${r.removedGrants} grant(s) of it removed.`);
		return { entries: r.removedEntries.length, grants: r.removedGrants };
	}

	async readLog(): Promise<IProtectionLogLine[] | undefined> {
		if (!this.takeVerification()) {
			return undefined;
		}
		try {
			return JSON.parse(await this.secretStorageService.get(this.secret(SECRET_LOG)) || '[]') as IProtectionLogLine[];
		} catch {
			return [];
		}
	}

	// ----- identity check -----

	private async pinHash(): Promise<IPinHash | undefined> {
		try {
			return readPinHash(await this.secretStorageService.get(this.secret(SECRET_PIN)));
		} catch {
			return undefined;
		}
	}

	private resetAllowed(): boolean {
		const until = Number(this.storageService.get(accountStorageKey(RESET_KEY, this.storageService), StorageScope.APPLICATION) ?? 0);
		return Number.isFinite(until) && until > Date.now();
	}

	async identityStatus(): Promise<IIdentityStatus> {
		const tries = readPinTries(this.storageService.get(accountStorageKey(TRIES_KEY, this.storageService), StorageScope.APPLICATION));
		const state = pinTryState(tries, Date.now());
		let platform: string | undefined;
		try {
			platform = platformIdentity && await platformIdentity.available() ? platformIdentity.label : undefined;
		} catch {
			platform = undefined;
		}
		return { hasPin: !!(await this.pinHash()), locked: state.locked, waitMs: state.waitMs, triesLeft: state.triesLeft, waitText: pinWaitText(state), resetAllowed: this.resetAllowed(), ...(platform ? { platform } : {}) };
	}

	async setPin(pin: string, repeat: string, oldPin?: string): Promise<string> {
		const problem = newPinProblem(pin, repeat);
		if (problem) {
			return problem;
		}
		await this.ensureLoaded();
		const had = await this.pinHash();
		const reset = this.resetAllowed();
		if (had && !reset) {
			const check = await this.verifyPin(oldPin ?? '');
			if (check) {
				return check.startsWith('Wrong PIN') ? `The current PIN is not right. ${check.replace(/^Wrong PIN\.\s*/, '')}`.trim() : check;
			}
		}
		await this.secretStorageService.set(this.secret(SECRET_PIN), JSON.stringify(await hashPin(pin, this.secretKey)));
		if (reset) {
			this.storageService.remove(accountStorageKey(RESET_KEY, this.storageService), StorageScope.APPLICATION);
			if (had) {
				// a PIN reset by signing in again ends every grant on protected locations
				this.saveState({ ...this.state, grants: this.state.grants.filter(g => g.type !== 'protected') });
			}
		}
		this.storageService.remove(accountStorageKey(TRIES_KEY, this.storageService), StorageScope.APPLICATION);
		this.verifiedAt = Date.now();
		await this.log({ event: 'pin', detail: had ? (reset ? 'a new PIN was set after signing in again' : 'the PIN was changed') : 'the PIN was set' });
		this._onDidChange.fire();
		return '';
	}

	async verifyPin(pin: string): Promise<string> {
		const key = accountStorageKey(TRIES_KEY, this.storageService);
		const tries = readPinTries(this.storageService.get(key, StorageScope.APPLICATION));
		const now = Date.now();
		const state = pinTryState(tries, now);
		if (state.locked || state.waitMs > 0) {
			return pinWaitText(state);
		}
		await this.ensureLoaded();
		const stored = await this.pinHash();
		if (!stored) {
			return 'No PIN is set yet.';
		}
		if (await verifyPinHash(pin, stored, this.secretKey)) {
			this.storageService.remove(key, StorageScope.APPLICATION);
			this.verifiedAt = Date.now();
			return '';
		}
		const next = afterWrongPin(tries, Date.now());
		this.storageService.store(key, JSON.stringify(next), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const after = pinTryState(next, Date.now());
		return after.locked ? pinWaitText(after) : `Wrong PIN. ${after.triesLeft} ${after.triesLeft === 1 ? 'try' : 'tries'} left before a 5-minute lock.`;
	}

	async verifyPlatform(reason: string): Promise<boolean> {
		try {
			if (platformIdentity && await platformIdentity.available() && await platformIdentity.verify(reason)) {
				this.verifiedAt = Date.now();
				return true;
			}
		} catch (err) {
			this.logService.warn(`[AgentPermissions] The system identity check failed: ${err instanceof Error ? err.message : String(err)}`);
		}
		return false;
	}
}
