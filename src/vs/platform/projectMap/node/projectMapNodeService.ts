/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import { dirname, join, sep } from '../../../base/common/path.js';
import { ILogService } from '../../log/common/log.js';
import { buildOverview, buildProjectIndex, findSymbols, IIndexFs, IProjectIndex, IProjectMapStats, ISubtreeRequest, ISubtreeResult, PROJECT_MAP_VERSION, sameFiles, statsOf, subtreeText, summaryMarkdown } from '../common/projectMapIndex.js';
import { ILegacyMigrationRequest, IProjectMapNodeService, IProjectMapRequest, IProjectPlaceRequest, ISymbolSearchResult, PROJECT_MAP_INDEX_FILE, PROJECT_MAP_MAX_AGE_MS, PROJECT_MAP_META_FILE, PROJECT_MAP_SUMMARY_FILE } from '../common/projectMapService.js';
import { identifyProject, ILegacyMigration, IProjectFs, IProjectIdentity, IProjectPlace, migrateLegacyProjectMaps, placeProject, workspaceContaining } from '../common/workspaceProjects.js';

/*
 * CI-192 (ANYAG-0848): the project maps in the shared process (see common/projectMapService.ts). Only reads inside the
 * mapped folder; writes only into the given cacheDir. Symbolic links are not followed, so a map never leaves its folder.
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

/** CI-198: Node's file system as workspaceProjects.ts needs it. */
export const nodeProjectFs: IProjectFs = {
	async readText(path) {
		try {
			return await fs.promises.readFile(path, 'utf8');
		} catch {
			return undefined;
		}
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
}

const MAX_HELD = 6;

const DEFAULT_SECRET_FILE = /^(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx|jks|keystore|keychain|ppk|asc|gpg)|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|\.netrc|\.git-credentials|\.npmrc|\.pypirc|\.pgpass|credentials(?:\.json)?|\.htpasswd)$/i;
const DEFAULT_SECRET_FOLDER = /^(?:\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|keychains)$/i;

export class ProjectMapNodeService implements IProjectMapNodeService {
	declare readonly _serviceBrand: undefined;

	private readonly held = new Map<string, IHeldMap>();
	private readonly running = new Map<string, Promise<IHeldMap>>();
	/** CI-198: the project of a folder, for a minute (read from its .git files). */
	private readonly identities = new Map<string, { readonly identity: IProjectIdentity; readonly at: number }>();

	constructor(@ILogService private readonly logService: ILogService) { }

	private secretTest(request: IProjectMapRequest): (rel: string) => boolean {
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

	private async load(request: IProjectMapRequest): Promise<IHeldMap | undefined> {
		const mem = this.held.get(request.folder);
		if (mem) {
			return mem;
		}
		if (!request.cacheDir) {
			return undefined;
		}
		try {
			const index = JSON.parse(await fs.promises.readFile(join(request.cacheDir, PROJECT_MAP_INDEX_FILE), 'utf8')) as IProjectIndex;
			if (index.version !== PROJECT_MAP_VERSION || index.folder !== request.folder.replace(/[/\\]+$/, '') || !Array.isArray(index.files)) {
				return undefined;
			}
			// the map on disk is used as the previous map: its age is not known to be fresh
			return { index, stats: statsOf(index, 0, 0, request.cacheDir), checkedAt: 0 };
		} catch {
			return undefined;
		}
	}

	private hold(folder: string, map: IHeldMap): void {
		this.held.delete(folder);
		this.held.set(folder, map);
		while (this.held.size > MAX_HELD) {
			this.held.delete(this.held.keys().next().value!);
		}
	}

	private get(request: IProjectMapRequest, options?: { readonly force?: boolean; readonly maxAgeMs?: number }): Promise<IHeldMap> {
		const mem = this.held.get(request.folder);
		const maxAge = options?.maxAgeMs ?? PROJECT_MAP_MAX_AGE_MS;
		if (mem && !options?.force && Date.now() - mem.checkedAt < maxAge) {
			return Promise.resolve(mem);
		}
		const key = `${request.folder}\n${options?.force ? 'force' : ''}`;
		let job = this.running.get(key);
		if (!job) {
			job = this.build(request, !!options?.force).finally(() => this.running.delete(key));
			this.running.set(key, job);
		}
		return job;
	}

	private async build(request: IProjectMapRequest, force: boolean): Promise<IHeldMap> {
		const st = await fs.promises.stat(request.folder);
		if (!st.isDirectory()) {
			throw new Error(`"${request.folder}" is not a folder.`);
		}
		const before = force ? undefined : await this.load(request);
		const head = await gitHeadOf(request.folder);
		const { index, reused, read } = await buildProjectIndex(nodeIndexFs, request.folder, { previous: before?.index, isSecret: this.secretTest(request), now: Date.now(), head });
		const map: IHeldMap = { index, stats: statsOf(index, reused, read, request.cacheDir), checkedAt: Date.now() };
		this.hold(request.folder, map);
		if (request.cacheDir) {
			try {
				await fs.promises.mkdir(request.cacheDir, { recursive: true });
				const unchanged = !!before && sameFiles(before.index, index) && fs.existsSync(join(request.cacheDir, PROJECT_MAP_INDEX_FILE));
				if (!unchanged) {
					const tmp = join(request.cacheDir, `${PROJECT_MAP_INDEX_FILE}.tmp`);
					await fs.promises.writeFile(tmp, JSON.stringify(index));
					await fs.promises.rename(tmp, join(request.cacheDir, PROJECT_MAP_INDEX_FILE));
				}
				await fs.promises.writeFile(join(request.cacheDir, PROJECT_MAP_META_FILE), JSON.stringify(map.stats, undefined, 2));
			} catch (err) {
				this.logService.warn(`[ProjectMap] The map of ${request.folder} could not be saved: ${err instanceof Error ? err.message : String(err)}`);
			}
		}
		this.logService.trace(`[ProjectMap] ${request.folder}: ${index.files.length} files in ${index.buildMs} ms (${read} read, ${reused} reused)`);
		return map;
	}

	async refresh(request: IProjectMapRequest, options?: { readonly force?: boolean; readonly maxAgeMs?: number }): Promise<IProjectMapStats> {
		return (await this.get(request, options)).stats;
	}

	async stats(request: IProjectMapRequest): Promise<IProjectMapStats | undefined> {
		const mem = this.held.get(request.folder);
		if (mem) {
			return mem.stats;
		}
		if (!request.cacheDir) {
			return undefined;
		}
		try {
			const stats = JSON.parse(await fs.promises.readFile(join(request.cacheDir, PROJECT_MAP_META_FILE), 'utf8')) as IProjectMapStats;
			return typeof stats.files === 'number' && typeof stats.builtAt === 'number' ? stats : undefined;
		} catch {
			return undefined;
		}
	}

	async overview(request: IProjectMapRequest, budgetChars: number): Promise<{ readonly text: string; readonly stats: IProjectMapStats }> {
		const map = await this.get(request);
		return { text: buildOverview(map.index, budgetChars), stats: map.stats };
	}

	async subtree(request: IProjectMapRequest, query: ISubtreeRequest): Promise<ISubtreeResult> {
		return subtreeText((await this.get(request)).index, query);
	}

	async findSymbol(request: IProjectMapRequest, query: { readonly name: string; readonly kind?: string; readonly references?: boolean }): Promise<ISymbolSearchResult> {
		const map = await this.get(request);
		const found = findSymbols(map.index, query.name, query.kind);
		// the line each symbol starts on, read from the files now
		const lines = new Map<string, string[]>();
		for (const path of new Set(found.hits.map(h => h.path))) {
			const text = await readTextFile(join(map.index.folder, ...path.split('/')));
			if (text !== undefined) {
				lines.set(path, text.split('\n'));
			}
		}
		const hits = found.hits.map(h => {
			const text = lines.get(h.path)?.[h.line - 1]?.trim();
			return text ? { ...h, text: text.length > 200 ? `${text.slice(0, 197)}...` : text } : h;
		});
		if (!query.references || found.hits.length === 0) {
			return { hits, total: found.total };
		}
		// a few lines elsewhere that use the name (whole word), for at most 4 seconds
		const word = found.hits[0].name;
		const re = new RegExp(`(?<![\\w$])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`);
		const defined = new Set(found.hits.map(h => `${h.path}:${h.line}`));
		const references: string[] = [];
		const deadline = Date.now() + 4000;
		const files = map.index.files.filter(f => f.l !== undefined && !f.f);
		for (let i = 0; i < files.length && references.length < 12 && Date.now() < deadline; i += 24) {
			const batch = files.slice(i, i + 24);
			const texts = await Promise.all(batch.map(f => readTextFile(join(map.index.folder, ...f.p.split('/')))));
			for (let j = 0; j < batch.length && references.length < 12; j++) {
				const text = texts[j];
				if (!text || !text.includes(word)) {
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
		return { hits, total: found.total, references };
	}

	async writeSummary(request: IProjectMapRequest): Promise<string | undefined> {
		if (!request.cacheDir) {
			return undefined;
		}
		const map = await this.get(request);
		const path = join(request.cacheDir, PROJECT_MAP_SUMMARY_FILE);
		await fs.promises.mkdir(request.cacheDir, { recursive: true });
		await fs.promises.writeFile(path, summaryMarkdown(map.index, map.stats));
		return path;
	}

	private async identify(folder: string): Promise<IProjectIdentity> {
		const known = this.identities.get(folder);
		if (known && Date.now() - known.at < 60000) {
			return known.identity;
		}
		const identity = await identifyProject(nodeProjectFs, folder);
		this.identities.set(folder, { identity, at: Date.now() });
		return identity;
	}

	async place(request: IProjectPlaceRequest): Promise<IProjectPlace> {
		const identity = await this.identify(request.folder);
		const place = await placeProject(nodeProjectFs, request.workspace, request.folder, identity, new Date());
		if (request.legacyDir && await nodeProjectFs.exists(request.legacyDir)) {
			// notes saved before CI-198 for this project (this folder, or another copy of it) move in now
			const sameProject = async (folder: string) => folder === request.folder || (await this.identify(folder)).keys.some(k => identity.keys.includes(k));
			try {
				const r = await migrateLegacyProjectMaps(nodeProjectFs, request.legacyDir, async f => await sameProject(f) ? request.workspace : undefined, async () => place);
				for (const m of r.moved) {
					this.logService.info(`[ProjectMap] Moved ${m.notes} project notes of ${m.folder} from ${m.from} to ${m.to}`);
				}
			} catch (err) {
				this.logService.warn(`[ProjectMap] Old project notes could not be moved: ${err instanceof Error ? err.message : String(err)}`);
			}
		}
		return place;
	}

	async migrateLegacy(request: ILegacyMigrationRequest): Promise<ILegacyMigration> {
		const r = await migrateLegacyProjectMaps(nodeProjectFs, request.legacyDir, async f => workspaceContaining(f, request.workspaces), async (f, ws) => placeProject(nodeProjectFs, ws, f, await this.identify(f), new Date()));
		for (const m of r.moved) {
			this.logService.info(`[ProjectMap] Moved ${m.notes} project notes of ${m.folder} from ${m.from} to ${m.to}`);
		}
		for (const k of r.kept) {
			this.logService.info(`[ProjectMap] Kept the old project notes in ${k.dir} (folder ${k.folder ?? 'unknown'}): no workspace has used that folder yet; they move into the first workspace that does.`);
		}
		if (r.removed.length) {
			this.logService.info(`[ProjectMap] Removed ${r.removed.length} old project map folders (caches; maps are now kept in the workspaces).`);
		}
		return r;
	}
}
