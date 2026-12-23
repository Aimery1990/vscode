/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import { dirname, join, sep } from '../../../base/common/path.js';
import { ILogService } from '../../log/common/log.js';
import { buildOverview, buildProjectIndex, findSymbols, IIndexFs, IProjectIndex, IProjectMapStats, ISubtreeRequest, ISubtreeResult, PROJECT_MAP_VERSION, sameFiles, statsOf, subtreeText, summaryMarkdown } from '../common/projectMapIndex.js';
import { IProjectMapNodeService, IProjectMapRequest, IProjectPlaceRequest, ISymbolSearchResult, PROJECT_MAP_MAX_AGE_MS } from '../common/projectMapService.js';
import { codeMapFileStart, folderOfCodeMap, ICodeMapPlace, IProjectFs, isWorkspaceCodeMapFile, placeCodeMap } from '../common/workspaceCodeMaps.js';
import { excludeIndexFromGit, fallbackIndexFile, folderIndexFile, IFolderIndexPlace } from '../common/folderIndexPlace.js';
import { closestSymbol, INameRefAnswer, IPathRefAnswer, IReferenceAnswer, IReferenceQuery, REFERENCE_LIMITS, resolveReferences, symbolPlaces, wordLine } from '../common/projectReferences.js';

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
}

const MAX_HELD = 6;

const DEFAULT_SECRET_FILE = /^(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx|jks|keystore|keychain|ppk|asc|gpg)|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|\.netrc|\.git-credentials|\.npmrc|\.pypirc|\.pgpass|credentials(?:\.json)?|\.htpasswd)$/i;
const DEFAULT_SECRET_FOLDER = /^(?:\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|keychains)$/i;

export class ProjectMapNodeService implements IProjectMapNodeService {
	declare readonly _serviceBrand: undefined;

	private readonly held = new Map<string, IHeldMap>();
	private readonly running = new Map<string, Promise<IHeldMap>>();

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
		const usable = (index: IProjectIndex | undefined) => !!index && index.version === PROJECT_MAP_VERSION && index.folder === request.folder.replace(/[/\\]+$/, '') && Array.isArray(index.files);
		let index = (await readMapFile(request))?.index;
		if (!usable(index) && request.seedFile) {
			// UI-181: an older map of the folder (the workspace store of CI-199) seeds the new index once
			index = (await readMapFile({ ...request, mapFile: request.seedFile }))?.index;
		}
		if (!index || !usable(index)) {
			return undefined;
		}
		// the map on disk is used as the previous map: its age is not known to be fresh
		return { index, stats: statsOf(index, 0, 0, request.mapFile), checkedAt: 0 };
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
		const leaveOut = (request.leaveOut ?? []).filter(Boolean).map(x => request.hiddenIgnoreCase ? x.toLowerCase() : x);
		const isLeftOut = (rel: string) => { const n = request.hiddenIgnoreCase ? rel.toLowerCase() : rel; return leaveOut.some(h => n === h || n.startsWith(`${h}/`)); };
		const { index, reused, read } = await buildProjectIndex(nodeIndexFs, request.folder, { previous: before?.index, isSecret: this.secretTest(request), ...(leaveOut.length ? { isLeftOut } : {}), now: Date.now(), head });
		const map: IHeldMap = { index, stats: statsOf(index, reused, read, request.mapFile), checkedAt: Date.now() };
		this.hold(request.folder, map);
		if (request.mapFile) {
			try {
				// CI-199: one file: the folder first (its name is found from the first bytes), the numbers, then the map
				const unchanged = !!before && sameFiles(before.index, index) && !!(await readMapFile(request))?.index;
				if (!unchanged) {
					await fs.promises.mkdir(dirname(request.mapFile), { recursive: true });
					const tmp = `${request.mapFile}.${process.pid}.tmp`;
					await fs.promises.writeFile(tmp, `${codeMapFileStart(request.folder.replace(/[/\\]+$/, ''))},"stats":${JSON.stringify(map.stats)},"index":${JSON.stringify(index)}}\n`);
					await fs.promises.rename(tmp, request.mapFile);
				} else {
					await nodeProjectFs.touch(request.mapFile);
				}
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

	/** CI-216: the map without the request's hidden paths (protected locations); the held map stays whole. */
	private view(map: IHeldMap, request: IProjectMapRequest): IHeldMap {
		const hidden = (request.hidden ?? []).filter(Boolean);
		if (hidden.length === 0 && !request.hideSecret) {
			return map;
		}
		const norm = (p: string) => request.hiddenIgnoreCase ? p.toLowerCase() : p;
		const out = (p: string) => { const n = norm(p); return hidden.some(h => n === h || n.startsWith(`${h}/`)); };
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

	async overview(request: IProjectMapRequest, budgetChars: number): Promise<{ readonly text: string; readonly stats: IProjectMapStats }> {
		const map = this.view(await this.get(request), request);
		return { text: buildOverview(map.index, budgetChars), stats: map.stats };
	}

	async subtree(request: IProjectMapRequest, query: ISubtreeRequest): Promise<ISubtreeResult> {
		return subtreeText(this.view(await this.get(request), request).index, query);
	}

	async findSymbol(request: IProjectMapRequest, query: { readonly name: string; readonly kind?: string; readonly references?: boolean }): Promise<ISymbolSearchResult> {
		const map = this.view(await this.get(request), request);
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

	async summary(request: IProjectMapRequest): Promise<string> {
		const map = this.view(await this.get(request), request);
		return summaryMarkdown(map.index, map.stats);
	}

	async checkReferences(request: IProjectMapRequest, query: IReferenceQuery): Promise<IReferenceAnswer> {
		// CI-201: a map at most a few seconds old (the AI may have just written the files it names)
		const map = this.view(await this.get(request, { maxAgeMs: 3000 }), request);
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
			const deadline = Date.now() + REFERENCE_LIMITS.searchMs;
			// generated files (minified libraries ...) are searched too: an API named in a plan may only be there; documents
			// are not (the plan itself, or another note, names the wrong thing too)
			const files = map.index.files.filter(f => f.l !== undefined && f.f !== 's' && f.f !== 'b' && f.f !== 'L' && !/\.(?:md|markdown|txt|rst)$/i.test(f.p));
			complete = !map.index.truncated && files.length <= REFERENCE_LIMITS.searchFiles;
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
							if (line > 0) {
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
		return { folder: map.index.folder, paths, names };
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
