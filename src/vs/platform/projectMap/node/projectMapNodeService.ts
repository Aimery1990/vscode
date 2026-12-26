/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import { basename, dirname, isAbsolute, join, relative, sep } from '../../../base/common/path.js';
import { isLinux, isWindows } from '../../../base/common/platform.js';
import { ILogService } from '../../log/common/log.js';
import { buildOverview, buildProjectIndex, findSymbols, IIndexFs, IProjectIndex, IProjectMapStats, ISubtreeRequest, ISubtreeResult, PROJECT_MAP_LIMITS, PROJECT_MAP_VERSION, sameFiles, statsOf, subtreeText, summaryMarkdown, withoutEntries } from '../common/projectMapIndex.js';
import { ICleanMapRequest, IFindMapsRequest, IFindMapsResult, IFoundMapFile, IMapAge, IMapProtection, IProjectMapNodeService, IProjectMapRequest, IProjectOverviewAnswer, IProjectPlaceRequest, ISymbolSearchResult, PROJECT_MAP_MAX_AGE_MS } from '../common/projectMapService.js';
import { countLines } from '../common/projectOutline.js';
import { codeMapFileStart, folderOfCodeMap, ICodeMapPlace, IProjectFs, isWorkspaceCodeMapFile, placeCodeMap, WORKSPACE_CACHE_SUBPATH } from '../common/workspaceCodeMaps.js';
import { excludeIndexFromGit, FALLBACK_INDEX_FOLDER, fallbackIndexFile, FOLDER_INDEX_FILE, FOLDER_INDEX_SUBPATH, folderIndexFile, IFolderIndexPlace } from '../common/folderIndexPlace.js';
import { closestSymbol, INameRefAnswer, IPathRefAnswer, IPathRefQuery, IReferenceAnswer, IReferenceQuery, REFERENCE_LIMITS, resolveReferences, symbolPlaces, wordLine } from '../common/projectReferences.js';

/*
 * CI-192 (ANYAG-0848): the project maps in the shared process (see common/projectMapService.ts). Only reads inside the
 * mapped folder; writes only the given map file (CI-199: `<workspace>/.agents/cache/code_map_<name>.json`). Symbolic
 * links are not followed, so a map never leaves its folder.
 */

/** Node's file system as the indexer needs it. */
export const nodeIndexFs: IIndexFs = {
	sep,
	async readdir(dir) {
		const entries = await fs.promises.readdir(dir, { withFileTypes: true });
		return entries.map(e => ({ name: e.name, kind: e.isDirectory() ? 'dir' as const : e.isFile() ? 'file' as const : 'other' as const }));
	},
	async stat(path) {
		try {
			const st = await fs.promises.stat(path);
			return { size: st.size, mtime: st.mtimeMs };
		} catch {
			return undefined;
		}
	},
	async read(path) {
		try {
			return await fs.promises.readFile(path);
		} catch {
			return undefined;
		}
	}
};

/** CI-199: Node's file system as workspaceCodeMaps.ts needs it. */
export const nodeProjectFs: IProjectFs = {
	async readText(path) {
		try {
			return await fs.promises.readFile(path, 'utf8');
		} catch {
			return undefined;
		}
	},
	async readHead(path, bytes) {
		let handle: fs.promises.FileHandle | undefined;
		try {
			handle = await fs.promises.open(path, 'r');
			const buf = Buffer.alloc(bytes);
			const { bytesRead } = await handle.read(buf, 0, bytes, 0);
			return buf.subarray(0, bytesRead).toString('utf8');
		} catch {
			return undefined;
		} finally {
			await handle?.close().catch(() => undefined);
		}
	},
	async mtime(path) {
		try {
			return (await fs.promises.stat(path)).mtimeMs;
		} catch {
			return undefined;
		}
	},
	async touch(path) {
		const now = new Date();
		await fs.promises.utimes(path, now, now).catch(() => undefined);
	},
	async writeText(path, text) {
		await fs.promises.mkdir(dirname(path), { recursive: true });
		const tmp = `${path}.${process.pid}-${Math.random().toString(36).slice(2)}.tmp`;
		await fs.promises.writeFile(tmp, text);
		await fs.promises.rename(tmp, path);
	},
	async list(dir) {
		try {
			const entries = await fs.promises.readdir(dir, { withFileTypes: true });
			return entries.map(e => ({ name: e.name, kind: e.isDirectory() ? 'dir' as const : e.isFile() ? 'file' as const : 'other' as const }));
		} catch {
			return [];
		}
	},
	async exists(path) {
		try {
			await fs.promises.lstat(path);
			return true;
		} catch {
			return false;
		}
	},
	async remove(path) {
		await fs.promises.rm(path, { recursive: true, force: true });
	}
};

async function readTextFile(path: string): Promise<string | undefined> {
	try {
		return await fs.promises.readFile(path, 'utf8');
	} catch {
		return undefined;
	}
}

/** The commit a git folder is on (read from its .git files; undefined when it is not a repository). */
export async function gitHeadOf(folder: string): Promise<string | undefined> {
	try {
		let gitDir = join(folder, '.git');
		const st = await fs.promises.stat(gitDir);
		if (st.isFile()) {
			// a worktree or submodule: ".git" is a file that names the real folder
			const m = /^gitdir:\s*(.+)$/m.exec(await fs.promises.readFile(gitDir, 'utf8'));
			if (!m) {
				return undefined;
			}
			gitDir = m[1].trim().startsWith('/') || /^[A-Za-z]:/.test(m[1].trim()) ? m[1].trim() : join(folder, m[1].trim());
		}
		const head = ((await readTextFile(join(gitDir, 'HEAD'))) ?? '').trim();
		const ref = /^ref:\s*(.+)$/.exec(head)?.[1];
		if (!ref) {
			return /^[0-9a-f]{7,64}$/.test(head) ? head : undefined;
		}
		const common = ((await readTextFile(join(gitDir, 'commondir'))) ?? '').trim();
		const commonDir = common ? (common.startsWith('/') ? common : join(gitDir, common)) : gitDir;
		for (const dir of [gitDir, commonDir]) {
			const sha = ((await readTextFile(join(dir, ref))) ?? '').trim();
			if (/^[0-9a-f]{7,64}$/.test(sha)) {
				return sha;
			}
		}
		const packed = (await readTextFile(join(commonDir, 'packed-refs'))) ?? '';
		const line = packed.split('\n').find(l => l.endsWith(` ${ref}`));
		return line ? line.split(' ')[0] : undefined;
	} catch {
		return undefined;
	}
}

interface IHeldMap {
	index: IProjectIndex;
	stats: IProjectMapStats;
	checkedAt: number;
	/** CI-250: the protection list the map was built with (IMapProtection.sig). */
	sig?: string;
	/** AI-39: when the build of this map began (what was written since may be missing in it), and how long it took. */
	since?: number;
	tookMs?: number;
}

/** AI-39: a map being built, and the one that is there until then. */
interface IBuild {
	done: Promise<IHeldMap>;
	readonly since: number;
	/** The folder's map from before, once it is read; never one that may name something protected since. */
	before?: IHeldMap;
}

const DOCUMENT = /\.(?:md|markdown|txt|rst)$/i;

/** AI-39: a map that took longer than this is one nobody can wait for each time. */
const SLOW_MS = 5000;
/** It is brought up to date for at most this part of the time (1/10). */
const RESTS = 10;

/** CI-250: how far a folder is searched for map files, and how long the found ones are used. */
const FIND_MAPS = { maxFolders: 60000, maxMs: 4000, ttlMs: 5 * 60000, concurrency: 32, leftoverMs: 10 * 60000 } as const;

const trimmed = (folder: string) => folder.replace(/[/\\]+$/, '') || folder;

const MAX_HELD = 6;

const DEFAULT_SECRET_FILE = /^(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx|jks|keystore|keychain|ppk|asc|gpg)|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|\.netrc|\.git-credentials|\.npmrc|\.pypirc|\.pgpass|credentials(?:\.json)?|\.htpasswd)$/i;
const DEFAULT_SECRET_FOLDER = /^(?:\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|keychains)$/i;

export class ProjectMapNodeService implements IProjectMapNodeService {
	declare readonly _serviceBrand: undefined;

	private readonly held = new Map<string, IHeldMap>();
	private readonly running = new Map<string, IBuild>();

	constructor(@ILogService private readonly logService: ILogService) { }

	/** CI-250: the newest protection list seen for each folder. */
	private readonly newest = new Map<string, IMapProtection>();
	/** CI-250: the map files known to be clean: the list they were checked against, and the file as it was then. */
	private readonly checked = new Map<string, { readonly sig: string; readonly mtime: number; readonly size: number }>();
	/** CI-250: one write or clean at a time per map file. */
	private readonly queues = new Map<string, Promise<unknown>>();
	private readonly found = new Map<string, { job: Promise<{ files: string[]; incomplete: boolean }>; readonly at: number; readonly sig: string }>();
	/** The map files this process wrote (a search of a folder may be older than them). */
	private readonly written = new Set<string>();

	private note(folder: string, p: IMapProtection | undefined): void {
		const known = this.newest.get(trimmed(folder));
		if (p && (!known || p.at >= known.at)) {
			this.newest.set(trimmed(folder), p);
		}
	}

	/** True when the request was made from an older protection list than the newest one known. */
	private outdated(request: IProjectMapRequest): boolean {
		const known = this.newest.get(trimmed(request.folder));
		return !!known && known.sig !== request.protection?.sig;
	}

	private queued<T>(file: string, fn: () => Promise<T>): Promise<T> {
		const job = (this.queues.get(file) ?? Promise.resolve()).then(fn, fn);
		const done = job.then(() => undefined, () => undefined).then(() => { if (this.queues.get(file) === done) { this.queues.delete(file); } });
		this.queues.set(file, done);
		return job;
	}

	private async markChecked(file: string, sig: string): Promise<void> {
		const st = await nodeIndexFs.stat(file);
		if (st) {
			this.checked.set(file, { sig, mtime: st.mtime, size: st.size });
		} else {
			this.checked.delete(file);
		}
	}

	private leftOutTest(request: { readonly leaveOut?: readonly string[]; readonly hiddenIgnoreCase?: boolean }): ((rel: string) => boolean) | undefined {
		const leaveOut = (request.leaveOut ?? []).filter(Boolean).map(x => request.hiddenIgnoreCase ? x.toLowerCase() : x);
		return leaveOut.length ? rel => { const n = request.hiddenIgnoreCase ? rel.toLowerCase() : rel; return leaveOut.some(h => n === h || n.startsWith(`${h}/`)); } : undefined;
	}

	/** CI-250: see IProjectMapNodeService.cleanMap. The entries are filtered in the file; nothing of the folder is read. */
	cleanMap(request: ICleanMapRequest): Promise<boolean> {
		for (const f of request.folders) {
			this.note(f, request.protection);
			const held = this.held.get(trimmed(f));
			if (held && held.sig !== request.protection.sig) {
				this.held.delete(trimmed(f));
			}
		}
		return this.queued(request.file, () => this.cleanNow(request));
	}

	private async cleanNow(request: Omit<ICleanMapRequest, 'folders'>): Promise<boolean> {
		const { file, protection } = request;
		const st = await nodeIndexFs.stat(file);
		if (!st) {
			this.checked.delete(file);
			return true;
		}
		const known = this.checked.get(file);
		if (!request.remove && known && known.sig === protection.sig && known.mtime === st.mtime && known.size === st.size) {
			return true;
		}
		try {
			await this.dropLeftovers(file);
			let data: { folder?: string; index?: IProjectIndex; stats?: IProjectMapStats } | undefined;
			try {
				data = JSON.parse(await fs.promises.readFile(file, 'utf8'));
			} catch {
				data = undefined;
			}
			if (request.remove || !data || typeof data !== 'object' || (data.index && !Array.isArray(data.index.files))) {
				// protected as a whole, or not readable: a map is a cache, it is built again when it is needed
				await fs.promises.rm(file, { force: true });
				this.checked.delete(file);
				return true;
			}
			const isSecret = this.secretTest(request);
			const isLeftOut = this.leftOutTest(request);
			const index = data.index ? withoutEntries(data.index, rel => isSecret(rel) || !!isLeftOut?.(rel)) : undefined;
			if (index) {
				await this.writeMap(file, index, { ...statsOf(index, 0, 0, file), buildMs: data.stats?.buildMs ?? index.buildMs });
				this.logService.info('[ProjectMap] Took entries out of a project map: the protection list changed.');
			}
			await this.markChecked(file, protection.sig);
			return true;
		} catch (err) {
			// no path in the log (CI-217)
			this.logService.warn(`[ProjectMap] A project map could not be checked against the protection list (${(err as NodeJS.ErrnoException)?.code ?? 'error'}).`);
			return false;
		}
	}

	/** Temporary files a stopped write left next to a map (they hold the map too). */
	private async dropLeftovers(file: string): Promise<void> {
		const dir = dirname(file);
		const start = `${basename(file)}.`;
		for (const e of await nodeProjectFs.list(dir)) {
			if (e.kind === 'file' && e.name.startsWith(start) && e.name.endsWith('.tmp')) {
				const st = await nodeIndexFs.stat(join(dir, e.name));
				if (st && Date.now() - st.mtime > FIND_MAPS.leftoverMs) {
					await fs.promises.rm(join(dir, e.name), { force: true });
				}
			}
		}
	}

	/** CI-199: one file: the folder first (its name is found from the first bytes), the numbers, then the map. */
	private async writeMap(file: string, index: IProjectIndex, stats: IProjectMapStats): Promise<void> {
		await fs.promises.mkdir(dirname(file), { recursive: true });
		const tmp = `${file}.${process.pid}.tmp`;
		try {
			await fs.promises.writeFile(tmp, `${codeMapFileStart(trimmed(index.folder))},"stats":${JSON.stringify(stats)},"index":${JSON.stringify(index)}}\n`);
			await fs.promises.rename(tmp, file);
		} catch (err) {
			await fs.promises.rm(tmp, { force: true }).catch(() => undefined);
			throw err;
		}
	}

	/** CI-250: see IProjectMapNodeService.findMaps. A folder is searched once for a protection list, then every 5 minutes. */
	async findMaps(request: IFindMapsRequest): Promise<IFindMapsResult> {
		const sig = request.protection.sig;
		const files = new Set<string>();
		let incomplete = false;
		// (all at the same time: a large folder takes some seconds)
		await Promise.all([...new Set(request.roots)].map(async raw => {
			let root: string;
			try {
				root = await fs.promises.realpath(raw);
			} catch {
				return;
			}
			// AI-39: a map that is being built now with an older list is not kept
			this.note(raw, request.protection);
			this.note(root, request.protection);
			// the root's own maps are always looked at, the ones further down after a search
			files.add(folderIndexFile(root));
			const cache = join(root, ...WORKSPACE_CACHE_SUBPATH);
			(await nodeProjectFs.list(cache)).map(c => join(cache, c.name)).filter(isWorkspaceCodeMapFile).forEach(f => files.add(f));
			if (!request.shallow) {
				const known = this.found.get(root);
				let job = known?.sig === sig ? known.job : undefined;
				if (!job || Date.now() - known!.at > FIND_MAPS.ttlMs) {
					// an old search is still used while the folder is searched again
					const next = this.searchMaps(root);
					job ??= next;
					const entry = { job, at: Date.now(), sig };
					this.found.set(root, entry);
					void next.then(() => { entry.job = next; });
				}
				const r = await job;
				r.files.forEach(f => files.add(f));
				incomplete = incomplete || r.incomplete;
			}
			// maps made since the search
			this.written.forEach(f => { if (f.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)) { files.add(f); } });
		}));
		if (request.ownData) {
			const dir = join(os.homedir(), '.anyagent', FALLBACK_INDEX_FOLDER);
			(await nodeProjectFs.list(dir)).filter(e => e.kind === 'file' && e.name.endsWith('.json')).forEach(e => files.add(join(dir, e.name)));
		}
		const out: IFoundMapFile[] = [];
		for (const file of files) {
			const st = await nodeIndexFs.stat(file);
			if (!st) {
				continue;
			}
			const known = this.checked.get(file);
			if (known && known.sig === sig && known.mtime === st.mtime && known.size === st.size) {
				out.push({ file, folders: [], clean: true });
				continue;
			}
			const owner = folderOfCodeMap(await nodeProjectFs.readHead(file, 8192));
			const lies = basename(file) === FOLDER_INDEX_FILE ? dirname(dirname(dirname(file))) : undefined;
			out.push({ file, folders: [...new Set([owner, lies].filter((x): x is string => !!x).map(trimmed))], clean: false });
		}
		return { files: out, incomplete };
	}

	/** The map files below `root`: `.anyagent/index/code_index.json` and the older `.agents/cache/code_map_*.json`. */
	private async searchMaps(root: string): Promise<{ files: string[]; incomplete: boolean }> {
		const files: string[] = [];
		const home = os.homedir();
		if (root === home || home.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)) {
			// the home folder (or a disk): never searched as a whole
			return { files, incomplete: true };
		}
		const deadline = Date.now() + FIND_MAPS.maxMs;
		let level = [root];
		let seen = 0;
		while (level.length) {
			const next: string[] = [];
			for (let i = 0; i < level.length; i += FIND_MAPS.concurrency) {
				if (seen > FIND_MAPS.maxFolders || Date.now() > deadline) {
					return { files, incomplete: true };
				}
				const batch = level.slice(i, i + FIND_MAPS.concurrency);
				seen += batch.length;
				await Promise.all(batch.map(async dir => {
					for (const e of await nodeProjectFs.list(dir)) {
						if (e.kind !== 'dir' || e.name === 'node_modules' || e.name === '.git') {
							continue;
						}
						if (e.name === FOLDER_INDEX_SUBPATH[0]) {
							files.push(join(dir, ...FOLDER_INDEX_SUBPATH, FOLDER_INDEX_FILE));
						} else {
							if (e.name === WORKSPACE_CACHE_SUBPATH[0]) {
								const cache = join(dir, ...WORKSPACE_CACHE_SUBPATH);
								(await nodeProjectFs.list(cache)).map(c => join(cache, c.name)).filter(isWorkspaceCodeMapFile).forEach(f => files.push(f));
							}
							next.push(join(dir, e.name));
						}
					}
				}));
			}
			level = next;
		}
		return { files, incomplete: false };
	}

	private secretTest(request: { readonly secretFile: string; readonly secretFolder: string }): (rel: string) => boolean {
		// the caller's rules (the ones of the file tools); when they cannot be used, the built-in ones: never no rule
		let file = DEFAULT_SECRET_FILE;
		let folder = DEFAULT_SECRET_FOLDER;
		try {
			file = request.secretFile ? new RegExp(request.secretFile, 'i') : file;
			folder = request.secretFolder ? new RegExp(request.secretFolder, 'i') : folder;
		} catch {
			file = DEFAULT_SECRET_FILE;
			folder = DEFAULT_SECRET_FOLDER;
		}
		return rel => {
			const segs = rel.split('/');
			return file.test(segs[segs.length - 1]) || segs.some(s => folder.test(s));
		};
	}

	private async load(request: IProjectMapRequest): Promise<IHeldMap & { readonly seed?: boolean } | undefined> {
		const mem = this.held.get(request.folder);
		if (mem && mem.sig === request.protection?.sig) {
			return mem;
		}
		const usable = (index: IProjectIndex | undefined) => !!index && index.version === PROJECT_MAP_VERSION && index.folder === request.folder.replace(/[/\\]+$/, '') && Array.isArray(index.files);
		let index = (await readMapFile(request))?.index;
		const seed = !usable(index) && !!request.seedFile;
		if (seed) {
			// UI-181: an older map of the folder (the workspace store of CI-199) seeds the new index once
			index = (await readMapFile({ ...request, mapFile: request.seedFile }))?.index;
		}
		if (!index || !usable(index)) {
			// (one of another protection list: only to build on)
			return mem;
		}
		// the map on disk is used as the previous map: its age is not known to be fresh
		return { index, stats: statsOf(index, 0, 0, request.mapFile), checkedAt: 0, sig: request.protection?.sig, ...(seed ? { seed } : {}) };
	}

	/** Keeps the maps that were used last. */
	private hold(folder: string, map: IHeldMap): void {
		this.held.delete(folder);
		this.held.set(folder, map);
		while (this.held.size > MAX_HELD) {
			this.held.delete(this.held.keys().next().value!);
		}
	}

	private get(request: IProjectMapRequest, options?: { readonly force?: boolean; readonly maxAgeMs?: number }): Promise<IHeldMap> {
		this.note(request.folder, request.protection);
		const mem = this.held.get(request.folder);
		const maxAge = options?.maxAgeMs ?? PROJECT_MAP_MAX_AGE_MS;
		if (mem && mem.sig === request.protection?.sig && !options?.force && Date.now() - mem.checkedAt < maxAge) {
			this.hold(request.folder, mem);
			return Promise.resolve(mem);
		}
		return this.start(request, !!options?.force).done;
	}

	private start(request: IProjectMapRequest, force: boolean): IBuild {
		const key = `${request.folder}\n${force ? 'force' : ''}\n${request.protection?.sig ?? ''}`;
		const running = this.running.get(key);
		if (running) {
			return running;
		}
		const since = Date.now();
		const build: IBuild = { since, done: undefined! };
		build.done = this.build(request, force, before => { build.before = before; })
			// (a computer that slept meanwhile did not work for all that time)
			.then(map => { map.since = since; map.tookMs = Math.min(Date.now() - since, PROJECT_MAP_LIMITS.maxBuildMs); return map; })
			.finally(() => this.running.delete(key));
		// (whoever waits for it is told; nobody has to)
		build.done.catch(() => undefined);
		this.running.set(key, build);
		return build;
	}

	/**
	 * AI-39 (ANYAG-1182): the map for an answer that must not hold anybody up. Up to date when that takes `waitMs` at most
	 * (counted from the start of the build, so nobody waits for the same build again), else the one that is there (`old`),
	 * else nothing. The map is brought up to date beside it. One that took long the last time is not waited for at all, and
	 * not made again and again: a folder with 150,000 files needs more than a minute each time. A map counts from the
	 * moment its build began: what was written while a large folder was read may be missing in it.
	 */
	private async within(request: IProjectMapRequest, maxAgeMs: number, waitMs: number): Promise<{ readonly map: IHeldMap; readonly old?: boolean } | undefined> {
		this.note(request.folder, request.protection);
		const asked = Date.now();
		const held = this.held.get(request.folder);
		const mem = held && held.sig === request.protection?.sig ? held : undefined;
		if (mem) {
			this.hold(request.folder, mem);
			if (asked - (mem.since ?? 0) < maxAgeMs) {
				return { map: mem };
			}
		}
		// (the first build reads the files: the next one, which reads what changed, can be much faster)
		const slow = mem?.tookMs !== undefined && mem.tookMs > Math.min(waitMs, SLOW_MS) && mem.stats.read <= mem.stats.reused + mem.stats.files / 20 ? mem.tookMs : 0;
		if (mem && asked - mem.checkedAt < slow * RESTS) {
			return { map: mem, old: true };
		}
		const build = this.start(request, false);
		const left = slow ? 0 : waitMs - (Date.now() - build.since);
		if (left > 0) {
			let timer: ReturnType<typeof setTimeout> | undefined;
			const map = await Promise.race([build.done, new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), left); })]).finally(() => clearTimeout(timer));
			if (map) {
				return build.since < asked - maxAgeMs ? { map, old: true } : { map };
			}
		}
		const older = mem ?? build.before;
		return older && { map: older, old: true };
	}

	/** The map for an answer: up to date, or with `waitMs` what there is by then (see `within`), without what the request hides. */
	private async viewed(request: IProjectMapRequest, waitMs: number | undefined): Promise<{ readonly map: IHeldMap; readonly age: IMapAge } | undefined> {
		const got = waitMs === undefined ? { map: await this.get(request) } : await this.within(request, PROJECT_MAP_MAX_AGE_MS, waitMs);
		const map = got && this.view(got.map, request);
		return map && { map, age: { ...(got.old ? { asOf: map.since ?? map.stats.builtAt } : {}), ...(map.index.truncated ? { part: true } : {}) } };
	}

	private async build(request: IProjectMapRequest, force: boolean, found: (before: IHeldMap) => void): Promise<IHeldMap> {
		const st = await fs.promises.stat(request.folder);
		if (!st.isDirectory()) {
			throw new Error(`"${request.folder}" is not a folder.`);
		}
		let clean = true;
		if (request.mapFile && request.protection) {
			// CI-250: the file first: a build of a large folder takes a while, and only a changed map is written after it
			const { protection, mapFile } = request;
			clean = await this.queued(mapFile, () => this.cleanNow({ file: mapFile, leaveOut: request.leaveOut ?? [], hiddenIgnoreCase: request.hiddenIgnoreCase, secretFile: request.secretFile, secretFolder: request.secretFolder, protection }));
		}
		const before = force ? undefined : await this.load(request);
		if (before && clean && !before.seed && before.sig === request.protection?.sig) {
			found(before);
		}
		const head = await gitHeadOf(request.folder);
		const isLeftOut = this.leftOutTest(request);
		const { index, reused, read } = await buildProjectIndex(nodeIndexFs, request.folder, { previous: before?.index, isSecret: this.secretTest(request), ...(isLeftOut ? { isLeftOut } : {}), now: Date.now(), head });
		const map: IHeldMap = { index, stats: statsOf(index, reused, read, request.mapFile), checkedAt: Date.now(), sig: request.protection?.sig };
		if (this.outdated(request)) {
			// CI-250: the protection list changed while this was built: neither kept nor saved (the caller asks again)
			return map;
		}
		this.hold(request.folder, map);
		if (request.mapFile) {
			try {
				const mapFile = request.mapFile;
				await this.queued(mapFile, async () => {
					const unchanged = !!before && sameFiles(before.index, index) && !!(await readMapFile(request))?.index;
					if (this.outdated(request)) {
						return;
					}
					if (!unchanged) {
						await this.writeMap(mapFile, index, map.stats);
						this.written.add(mapFile);
					} else {
						await nodeProjectFs.touch(mapFile);
					}
					if (request.protection) {
						await this.markChecked(mapFile, request.protection.sig);
					}
				});
				// CI-245: the folder index now holds the map: the older seed file is a stale copy, removed
				await this.dropSeed(request);
			} catch (err) {
				this.logService.warn(`[ProjectMap] The map of ${request.folder} could not be saved: ${err instanceof Error ? err.message : String(err)}`);
			}
		}
		this.logService.trace(`[ProjectMap] ${request.folder}: ${index.files.length} files in ${index.buildMs} ms (${read} read, ${reused} reused)`);
		return map;
	}

	/**
	 * CI-245 (ANYAG-1005): removes the request's older map file (CI-199, `<workspace>/.agents/cache/code_map_*.json`)
	 * once the folder index is saved. Only that AnyAgent cache file: its name, its place and the folder it names are
	 * checked first; anything else is left alone.
	 */
	private async dropSeed(request: IProjectMapRequest): Promise<void> {
		const seed = request.seedFile;
		if (!seed || !request.mapFile || seed === request.mapFile || !isWorkspaceCodeMapFile(seed)) {
			return;
		}
		const owner = folderOfCodeMap(await nodeProjectFs.readHead(seed, 4096));
		if (!owner || owner.replace(/[/\\]+$/, '') !== request.folder.replace(/[/\\]+$/, '')) {
			return;
		}
		try {
			await fs.promises.unlink(seed);
			this.logService.info(`[ProjectMap] Removed the older map ${seed}: the folder index ${request.mapFile} replaced it.`);
		} catch (err) {
			if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
				this.logService.warn(`[ProjectMap] The older map ${seed} could not be removed: ${err instanceof Error ? err.message : String(err)}`);
			}
		}
	}

	private hiddenTest(request: IProjectMapRequest): ((rel: string) => boolean) | undefined {
		const hidden = (request.hidden ?? []).filter(Boolean);
		const norm = (p: string) => request.hiddenIgnoreCase ? p.toLowerCase() : p;
		return hidden.length ? p => { const n = norm(p); return hidden.some(h => n === h || n.startsWith(`${h}/`)); } : undefined;
	}

	/** CI-216: the map without the request's hidden paths (protected locations); the held map stays whole. */
	private view(map: IHeldMap, request: IProjectMapRequest): IHeldMap {
		const isHidden = this.hiddenTest(request);
		if (!isHidden && !request.hideSecret) {
			return map;
		}
		const out = (p: string) => !!isHidden?.(p);
		return { ...map, index: { ...map.index, files: map.index.files.filter(f => !out(f.p) && !(request.hideSecret && f.f === 's')), guides: map.index.guides.filter(g => !out(g.path)) } };
	}

	async refresh(request: IProjectMapRequest, options?: { readonly force?: boolean; readonly maxAgeMs?: number }): Promise<IProjectMapStats> {
		return (await this.get(request, options)).stats;
	}

	async stats(request: IProjectMapRequest): Promise<IProjectMapStats | undefined> {
		const mem = this.held.get(request.folder);
		if (mem) {
			return mem.stats;
		}
		const stats = (await readMapFile(request))?.stats;
		return stats && typeof stats.files === 'number' && typeof stats.builtAt === 'number' ? { ...stats, ...(request.mapFile ? { mapFile: request.mapFile } : {}) } : undefined;
	}

	async overview(request: IProjectMapRequest, budgetChars: number, waitMs?: number): Promise<IProjectOverviewAnswer> {
		const got = await this.viewed(request, waitMs);
		return got ? { text: buildOverview(got.map.index, budgetChars), stats: got.map.stats, ...got.age } : { text: '' };
	}

	async subtree(request: IProjectMapRequest, query: ISubtreeRequest, waitMs?: number): Promise<(ISubtreeResult & IMapAge) | undefined> {
		const got = await this.viewed(request, waitMs);
		return got && { ...subtreeText(got.map.index, query), ...got.age };
	}

	async findSymbol(request: IProjectMapRequest, query: { readonly name: string; readonly kind?: string; readonly references?: boolean }, waitMs?: number): Promise<(ISymbolSearchResult & IMapAge) | undefined> {
		const got = await this.viewed(request, waitMs);
		if (!got) {
			return undefined;
		}
		const { map, age } = got;
		const found = findSymbols(map.index, query.name, query.kind);
		// the line each symbol starts on, read from the files now
		const lines = new Map<string, string[]>();
		const gone = new Set<string>();
		for (const path of new Set(found.hits.map(h => h.path))) {
			// (AI-39: a map can be older: the file may be gone, or be a link to a protected one now)
			if (!await this.onDisk(request, { path })) {
				gone.add(path);
				continue;
			}
			const text = await readTextFile(join(map.index.folder, ...path.split('/')));
			if (text !== undefined) {
				lines.set(path, text.split('\n'));
			}
		}
		const there = found.hits.filter(h => !gone.has(h.path));
		const total = found.total - (found.hits.length - there.length);
		const hits = there.map(h => {
			const text = lines.get(h.path)?.[h.line - 1]?.trim();
			return text ? { ...h, text: text.length > 200 ? `${text.slice(0, 197)}...` : text } : h;
		});
		if (!query.references || hits.length === 0) {
			return { hits, total, ...age };
		}
		// a few lines elsewhere that use the name (whole word), for at most 4 seconds
		const word = hits[0].name;
		const re = new RegExp(`(?<![\\w$])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`);
		const defined = new Set(hits.map(h => `${h.path}:${h.line}`));
		const references: string[] = [];
		const deadline = Date.now() + 4000;
		const files = map.index.files.filter(f => f.l !== undefined && !f.f);
		for (let i = 0; i < files.length && references.length < 12 && Date.now() < deadline; i += 24) {
			const batch = files.slice(i, i + 24);
			const texts = await Promise.all(batch.map(f => readTextFile(join(map.index.folder, ...f.p.split('/')))));
			for (let j = 0; j < batch.length && references.length < 12; j++) {
				const text = texts[j];
				if (!text || !text.includes(word) || !await this.onDisk(request, { path: batch[j].p })) {
					continue;
				}
				let perFile = 0;
				const fileLines = text.split('\n');
				for (let n = 0; n < fileLines.length && perFile < 3 && references.length < 12; n++) {
					if (re.test(fileLines[n]) && !defined.has(`${batch[j].p}:${n + 1}`)) {
						const t = fileLines[n].trim();
						references.push(`${batch[j].p}:${n + 1}: ${t.length > 200 ? `${t.slice(0, 197)}...` : t}`);
						perFile++;
					}
				}
			}
		}
		return { hits, total, references, ...age };
	}

	async summary(request: IProjectMapRequest): Promise<string> {
		const map = this.view(await this.get(request), request);
		return summaryMarkdown(map.index, map.stats);
	}

	/**
	 * AI-39: a file the map cannot tell about, looked up at the very place it was named at. Undefined: it is not there, or
	 * the map would not name it either (a protected location, a file that likely holds secrets, a place outside).
	 */
	private async onDisk(request: IProjectMapRequest, q: IPathRefQuery): Promise<IPathRefAnswer | undefined> {
		const segments = q.path.split('/').filter(x => x && x !== '.');
		const [isSecret, isLeftOut, isHidden] = [this.secretTest(request), this.leftOutTest(request), this.hiddenTest(request)];
		const isClosed = (rel: string) => isSecret(rel) || !!isLeftOut?.(rel) || !!isHidden?.(rel);
		// (the place that was named first: a link there can lead to a file that is not protected)
		if (!segments.length || segments.includes('..') || isClosed(segments.join('/'))) {
			return undefined;
		}
		try {
			const root = await fs.promises.realpath(request.folder);
			const file = await fs.promises.realpath(join(root, ...segments));
			const match = relative(root, file).split(sep).join('/');
			if (!match || match.startsWith('../') || isAbsolute(match) || isClosed(match)) {
				return undefined;
			}
			const st = await fs.promises.stat(file);
			if (!st.isFile()) {
				return undefined;
			}
			const found: IPathRefAnswer = { path: q.path, state: 'found', match };
			if (q.line === undefined) {
				return found;
			}
			const text = st.size <= PROJECT_MAP_LIMITS.maxReadBytes ? await readTextFile(file) : undefined;
			const lines = text === undefined ? undefined : countLines(text);
			return { ...found, line: q.line, ...(lines === undefined ? {} : { lines, lineOk: q.line <= lines }) };
		} catch {
			return undefined;
		}
	}

	async checkReferences(request: IProjectMapRequest, query: IReferenceQuery, waitMs?: number): Promise<IReferenceAnswer> {
		const asked = Date.now();
		// CI-201: a map at most a few seconds old (the AI may have just written the files that are named; and the card that ran
		// before this one just before it began)
		const got = request.temporary ? undefined : waitMs === undefined ? { map: await this.get(request, { maxAgeMs: 3000 }) } : await this.within(request, query.before ? 1000 : 3000, waitMs);
		if (!got) {
			const paths = await Promise.all(query.paths.slice(0, REFERENCE_LIMITS.refs).map(async q => await this.onDisk(request, q) ?? { ...q, state: 'unchecked' as const }));
			const inChanged = await this.namesInChanged(request, query, query.names.slice(0, REFERENCE_LIMITS.refs).map(name => ({ name, state: 'unchecked' as const })));
			// (in a place for temporary files no code is looked for but what the run wrote: its answer says nothing about the other names)
			const names = request.temporary ? inChanged.filter(n => n.state === 'found') : inChanged;
			return { folder: trimmed(request.folder), paths, names, knows: request.temporary ? 'part' : 'none' };
		}
		const map = this.view(got.map, request);
		// AI-39: a map like this one tells what is there, never that something is not
		const part = !!got.old || !!map.index.truncated;
		const symbols = symbolPlaces(map.index);
		const first = resolveReferences(map.index, query, symbols);
		// names that are no symbol, and the file name of a missing path with nothing close: a bounded search of the texts
		const words = new Set<string>(first.names.filter(n => n.state === 'unchecked').map(n => n.name));
		const stemOf = (p: string) => p.slice(p.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
		// a file name that is a code name (camelCase / snake_case) and appears in the code: the path is about this
		// project even when its folder is not there ("customModules/browser/componentPalette.ts")
		const codeStem = (p: string) => /[a-z0-9][A-Z]|[A-Za-z]_[A-Za-z]/.test(stemOf(p)) && stemOf(p).length >= 6;
		for (const p of first.paths) {
			if ((p.state === 'missing' && !p.suggestion && stemOf(p.path).length >= 4) || (p.state === 'unchecked' && p.path.includes('/') && codeStem(p.path))) {
				words.add(stemOf(p.path));
			}
		}
		const seen = new Map<string, string>();
		let complete = true;
		if (words.size > 0) {
			// AI-39: the search is part of the time somebody waits (a second is left for it in any case)
			const deadline = Math.min(Date.now() + (query.before ? 1000 : REFERENCE_LIMITS.searchMs), waitMs === undefined ? Infinity : Math.max(asked + waitMs, Date.now() + 1000));
			// generated files (minified libraries ...) are searched too: an API named in a plan may only be there; documents
			// are not (the plan itself, or another note, names the wrong thing too)
			const files = map.index.files.filter(f => f.l !== undefined && f.f !== 's' && f.f !== 'b' && f.f !== 'L' && !DOCUMENT.test(f.p));
			complete = !part && files.length <= REFERENCE_LIMITS.searchFiles;
			const max = Math.min(files.length, REFERENCE_LIMITS.searchFiles);
			for (let i = 0; i < max && seen.size < words.size; i += 24) {
				if (Date.now() > deadline) {
					complete = false;
					break;
				}
				const batch = files.slice(i, i + 24);
				const texts = await Promise.all(batch.map(f => readTextFile(join(map.index.folder, ...f.p.split('/')))));
				for (let j = 0; j < batch.length; j++) {
					const text = texts[j];
					if (!text) {
						continue;
					}
					for (const w of words) {
						if (!seen.has(w)) {
							const line = wordLine(text, w);
							if (line > 0 && await this.onDisk(request, { path: batch[j].p })) {
								seen.set(w, `${batch[j].p}:${line}`);
							}
						}
					}
				}
			}
		}
		const names: INameRefAnswer[] = first.names.map(n => {
			if (n.state !== 'unchecked') {
				return n;
			}
			const where = seen.get(n.name);
			if (where) {
				return { name: n.name, state: 'found', where };
			}
			if (!complete) {
				return n;
			}
			const suggestion = closestSymbol(symbols, n.name);
			return { name: n.name, state: 'missing', ...(suggestion ? { suggestion } : {}) };
		});
		const paths: IPathRefAnswer[] = first.paths.map(p => {
			const where = (p.state === 'missing' && !p.suggestion) || (p.state === 'unchecked' && p.path.includes('/') && codeStem(p.path)) ? seen.get(stemOf(p.path)) : undefined;
			return where ? { ...p, state: 'missing', suggestion: `${where.replace(/:\d+$/, '')}, which has ${stemOf(p.path)} (line ${where.slice(where.lastIndexOf(':') + 1)})` } : p;
		});
		if (!part) {
			// (written since the map was made, or not in it because it is build output)
			const all = await Promise.all(paths.map(async p => p.state === 'missing' ? await this.onDisk(request, { path: p.path, line: p.line }) ?? p : p));
			return { folder: map.index.folder, paths: all, names: await this.namesInChanged(request, query, names) };
		}
		const looked = await Promise.all(paths.map(async (p): Promise<IPathRefAnswer> => {
			// a file the map knows can be gone or moved since, and it can have become longer
			const there = p.match === undefined ? undefined : await this.onDisk(request, { path: p.match, line: p.line });
			if (!there) {
				const { path, line, suggestion } = p;
				return await this.onDisk(request, { path, line }) ?? { path, ...(line === undefined ? {} : { line }), state: 'unchecked', ...(suggestion ? { suggestion } : {}) };
			}
			const found: IPathRefAnswer = { path: p.path, state: 'found', match: p.match };
			if (p.line === undefined) {
				return found;
			}
			// (the very file that was named, as it is now; of another one with this ending "past the end" says nothing, one more may have the line)
			const isIt = p.match === p.path.replace(/^\.\//, '');
			return { ...found, line: p.line, ...(there.lineOk || (isIt && there.lineOk === false) ? { lines: there.lines, lineOk: there.lineOk } : {}) };
		}));
		const still = await Promise.all(names.map(async (n): Promise<INameRefAnswer> => {
			const file = n.state === 'found' ? n.where?.replace(/:\d+$/, '') : undefined;
			// (the file can be gone since, or the name in it)
			const text = file && await this.onDisk(request, { path: file }) ? await readTextFile(join(map.index.folder, ...file.split('/'))) : undefined;
			return file && !(text && wordLine(text, n.name) > 0) ? { name: n.name, state: 'unchecked' } : n;
		}));
		return { folder: map.index.folder, paths: looked, names: await this.namesInChanged(request, query, still), knows: 'part' };
	}

	/** The names nobody found yet, looked for in the files the run changed, as they are now. A document can name what is not there. */
	private async namesInChanged(request: IProjectMapRequest, query: IReferenceQuery, names: readonly INameRefAnswer[]): Promise<INameRefAnswer[]> {
		const open = new Set(names.filter(n => n.state !== 'found').map(n => n.name));
		const found = new Map<string, string>();
		for (const path of query.changed?.slice(-REFERENCE_LIMITS.refs) ?? []) {
			if (found.size === open.size) {
				break;
			}
			const text = !DOCUMENT.test(path) && await this.onDisk(request, { path }) ? await readTextFile(join(request.folder, ...path.split('/'))) : undefined;
			for (const name of text === undefined ? [] : open) {
				const line = found.has(name) ? 0 : wordLine(text!, name);
				if (line > 0) {
					found.set(name, `${path}:${line}`);
				}
			}
		}
		return names.map(n => found.has(n.name) ? { name: n.name, state: 'found', where: found.get(n.name)! } : n);
	}

	private readonly folderPlaces = new Map<string, { readonly job: Promise<IFolderIndexPlace>; readonly at: number }>();

	folderPlace(request: { readonly folder: string }): Promise<IFolderIndexPlace> {
		const folder = request.folder.replace(/[/\\]+$/, '') || request.folder;
		const known = this.folderPlaces.get(folder);
		// looked up again after a minute (the folder may become writable, or a repository)
		if (known && Date.now() - known.at < 60000) {
			return known.job;
		}
		const job = this.findFolderPlace(folder);
		this.folderPlaces.set(folder, { job, at: Date.now() });
		return job;
	}

	private async findFolderPlace(folder: string): Promise<IFolderIndexPlace> {
		if (await isTemporaryPlace(folder)) {
			return { inFolder: false, temporary: true };
		}
		const mapFile = folderIndexFile(folder);
		try {
			await fs.promises.mkdir(dirname(mapFile), { recursive: true });
			await fs.promises.access(dirname(mapFile), fs.constants.W_OK);
		} catch {
			// not writable: AnyAgent's own data folder, one file per folder path (silently)
			const hash = crypto.createHash('sha256').update(folder).digest('hex');
			const fallback = fallbackIndexFile(join(os.homedir(), '.anyagent'), folder, hash);
			await fs.promises.mkdir(dirname(fallback), { recursive: true }).catch(() => undefined);
			return { mapFile: fallback, inFolder: false };
		}
		let gitExcluded: string | undefined;
		try {
			gitExcluded = await excludeIndexFromGit(nodeProjectFs, folder);
			if (gitExcluded) {
				this.logService.info(`[ProjectMap] Added the index folder of ${folder} to ${gitExcluded} (kept out of Git on this computer only).`);
			}
		} catch (err) {
			this.logService.warn(`[ProjectMap] Could not keep the index of ${folder} out of Git: ${err instanceof Error ? err.message : String(err)}`);
		}
		return { mapFile, inFolder: true, ...(gitExcluded ? { gitExcluded } : {}) };
	}

	async place(request: IProjectPlaceRequest): Promise<ICodeMapPlace> {
		const place = await placeCodeMap(nodeProjectFs, request.workspace, request.folder, new Date());
		for (const file of place.removed) {
			this.logService.info(`[ProjectMap] Removed the map ${file}: its folder is gone or it was not used for a long time (it is built again when needed).`);
		}
		return place;
	}
}

/** AI-39: the computer's own places for temporary files (IFolderIndexPlace.temporary): the places, not what lies in them. */
async function isTemporaryPlace(folder: string): Promise<boolean> {
	const same = (p: string) => isLinux ? trimmed(p) : trimmed(p).toLowerCase();
	const places = [os.tmpdir(), ...(isWindows ? [join(process.env['SystemRoot'] ?? 'C:\\Windows', 'Temp')] : ['/tmp', '/var/tmp'])];
	const real = await Promise.all([folder, ...places].map(p => fs.promises.realpath(p).catch(() => p)));
	return real.slice(1).some(p => same(p) === same(real[0]));
}

/** CI-199: the map file of a request (undefined: none, a placeholder, or not readable). */
async function readMapFile(request: IProjectMapRequest): Promise<{ readonly index?: IProjectIndex; readonly stats?: IProjectMapStats } | undefined> {
	if (!request.mapFile) {
		return undefined;
	}
	try {
		const data = JSON.parse(await fs.promises.readFile(request.mapFile, 'utf8')) as { index?: IProjectIndex; stats?: IProjectMapStats };
		return data && typeof data === 'object' ? data : undefined;
	} catch {
		return undefined;
	}
}
