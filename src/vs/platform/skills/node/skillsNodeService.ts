/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import { createWriteStream, promises as fs } from 'fs';
import { Queue } from '../../../base/common/async.js';
import { streamToBuffer, VSBuffer } from '../../../base/common/buffer.js';
import { CancellationTokenSource } from '../../../base/common/cancellation.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { dirname, join } from '../../../base/common/path.js';
import { generateUuid, isUUID } from '../../../base/common/uuid.js';
import { IRequestContext } from '../../../base/parts/request/common/request.js';
import { ILogService } from '../../log/common/log.js';
import { IRequestService, NO_FETCH_TELEMETRY } from '../../request/common/request.js';
import { IFoundSkill, ISkillAllowance, ISkillFile, ISkillFileChange, ISkillPick, ISkillRecord, ISkillsFound, ISkillsNodeService, isSameSkillSource, isSkillScript, newSkillId, SKILL_LIMITS, SkillAddress, SKILLS_LIST_FILE, SkillSource } from '../common/skills.js';
import { copySkills, unpackSkills } from './skillArchive.js';

/** Downloads that were never added are deleted after this time. */
const STAGE_KEPT_MS = 24 * 60 * 60 * 1000;
const STAGES = '.downloads';
const REFS_TIMEOUT_MS = 30_000;
const COMMIT = /^[0-9a-f]{40}$/i;

export interface ISkillsNodeOptions {
	/** Tests: a server in place of github.com. */
	readonly server?: string;
}

/** CI-210: downloads, stores and compares skills. Files are only written and read here, never run. */
export class SkillsNodeService extends Disposable implements ISkillsNodeService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private readonly writes = this._register(new Queue<unknown>());
	private readonly stages = new Map<string, ISkillsFound>();

	constructor(
		private readonly options: ISkillsNodeOptions,
		@IRequestService private readonly requestService: IRequestService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
	}

	async list(root: string): Promise<ISkillRecord[]> {
		const there = await Promise.all((await this.records(root)).map(async r => await isFile(join(root, r.id, 'SKILL.md')) ? r : undefined));
		return there.filter((r): r is ISkillRecord => !!r).sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
	}

	private async records(root: string): Promise<ISkillRecord[]> {
		let text: string;
		try {
			text = await fs.readFile(join(root, SKILLS_LIST_FILE), 'utf8');
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
				return [];
			}
			throw err;
		}
		// (a damaged list is an error, never an empty list that the next change would write over it)
		const read: unknown = JSON.parse(text);
		return Array.isArray(read) ? read.filter(isRecord) : [];
	}

	private async write(root: string, records: readonly ISkillRecord[]): Promise<void> {
		await fs.mkdir(root, { recursive: true });
		const file = join(root, SKILLS_LIST_FILE);
		const next = `${file}.${generateUuid()}`;
		await fs.writeFile(next, `${JSON.stringify(records, undefined, 2)}\n`);
		await fs.rename(next, file);
	}

	async look(root: string, address: SkillAddress): Promise<ISkillsFound> {
		await this.dropOld(root);
		const stage = generateUuid();
		const folder = join(root, STAGES, stage);
		await fs.mkdir(folder, { recursive: true });
		try {
			let sourceOf: (path: string) => SkillSource;
			let unpacked;
			if (address.kind === 'folder') {
				const s = await fs.stat(address.path).catch(() => undefined);
				if (!s) {
					throw new Error(`There is no folder ${address.path}`);
				}
				const from = s.isDirectory() ? address.path : dirname(address.path);
				unpacked = await copySkills(from, folder);
				sourceOf = path => ({ kind: 'folder', path: path ? join(from, path) : from });
			} else {
				const { owner, repo } = address;
				const at = await this.placeOf(owner, repo, address.tree, address.folder);
				const zip = join(folder, 'download.zip');
				await this.download(`${this.codeload}/${owner}/${repo}/zip/${at.commit}`, zip);
				unpacked = await unpackSkills(zip, at.path, folder);
				await fs.rm(zip, { force: true });
				sourceOf = path => ({ kind: 'github', owner, repo, ...(at.ref ? { ref: at.ref } : {}), commit: at.commit, path });
			}
			const found: ISkillsFound = { stage, leftOut: unpacked.leftOut, ...(unpacked.license ? { license: unpacked.license } : {}), skills: unpacked.skills.map((s): IFoundSkill => ({ ...s, source: sourceOf(s.path) })) };
			if (!found.skills.length) {
				throw new Error(['There is no skill here: no folder with a SKILL.md was found.', ...found.leftOut].join(' '));
			}
			this.stages.set(stage, found);
			return found;
		} catch (err) {
			await fs.rm(folder, { recursive: true, force: true });
			throw err;
		}
	}

	private get github(): string { return this.options.server ?? 'https://github.com'; }
	private get codeload(): string { return this.options.server ?? 'https://codeload.github.com'; }

	async commitOf(owner: string, repo: string, ref: string): Promise<string> {
		const { refs } = await this.refsOf(owner, repo);
		const commit = refs.get(ref);
		if (!commit) {
			throw new Error(`github.com/${owner}/${repo} no longer has the branch or tag ${ref}.`);
		}
		return commit;
	}

	/** The commit and the folder an address means. */
	private async placeOf(owner: string, repo: string, tree: string | undefined, folder = ''): Promise<{ readonly ref?: string; readonly commit: string; readonly path: string }> {
		const { refs, main } = await this.refsOf(owner, repo);
		if (!tree) {
			const commit = refs.get('HEAD');
			if (!commit) {
				throw new Error(`github.com/${owner}/${repo} is empty.`);
			}
			return { commit, path: folder, ...(main ? { ref: main } : {}) };
		}
		const parts = tree.split('/');
		for (let n = parts.length; n > 0; n--) {
			const ref = parts.slice(0, n).join('/');
			const commit = ref === 'HEAD' ? undefined : refs.get(ref);
			if (commit) {
				return { ref, commit, path: parts.slice(n).join('/') };
			}
		}
		if (COMMIT.test(parts[0])) {
			return { commit: parts[0].toLowerCase(), path: parts.slice(1).join('/') };
		}
		throw new Error(`github.com/${owner}/${repo} has no branch or tag ${parts[0]}.`);
	}

	/** The branches and tags of a repository, from the list git itself asks for (it needs no account and has no hourly limit). */
	private async refsOf(owner: string, repo: string): Promise<{ readonly refs: ReadonlyMap<string, string>; readonly main?: string }> {
		const cts = new CancellationTokenSource();
		const timer = setTimeout(() => cts.cancel(), REFS_TIMEOUT_MS);
		try {
			const r = await this.get(`${this.github}/${owner}/${repo}.git/info/refs?service=git-upload-pack`, cts);
			if (r.res.statusCode === 401 || r.res.statusCode === 403 || r.res.statusCode === 404) {
				throw new Error(`There is no public repository github.com/${owner}/${repo}. Private repositories cannot be added yet.`);
			}
			if (r.res.statusCode !== 200) {
				throw new Error(`GitHub did not answer as expected. Original error: HTTP ${r.res.statusCode}`);
			}
			const refs = new Map<string, string>();
			let main: string | undefined;
			for (const line of (await streamToBuffer(r.stream)).toString().split('\n')) {
				main ??= /\bsymref=HEAD:refs\/heads\/(\S+)/.exec(line)?.[1];
				const m = /([0-9a-f]{40}) (HEAD|refs\/(?:heads|tags)\/[^\s\0]+)/.exec(line);
				if (m) {
					// (a tag of its own points at a commit with "^{}")
					const name = m[2].replace(/^refs\/(?:heads|tags)\//, '');
					const isBranch = m[2].startsWith('refs/heads/');
					if (name.endsWith('^{}')) {
						refs.set(name.slice(0, -3), m[1]);
					} else if (isBranch || !refs.has(name)) {
						refs.set(name, m[1]);
					}
				}
			}
			return { refs, ...(main ? { main } : {}) };
		} finally {
			clearTimeout(timer);
			cts.dispose();
		}
	}

	private async get(url: string, cts: CancellationTokenSource): Promise<IRequestContext> {
		try {
			return await this.requestService.request({ type: 'GET', url, callSite: NO_FETCH_TELEMETRY, disableCache: true }, cts.token);
		} catch (err) {
			throw new Error(`GitHub could not be reached. Original error: ${err instanceof Error && err.message ? err.message : 'no answer in time'}`);
		}
	}

	private async download(url: string, file: string): Promise<void> {
		const cts = new CancellationTokenSource();
		try {
			const r = await this.get(url, cts);
			if (r.res.statusCode !== 200) {
				throw new Error(r.res.statusCode === 404 ? 'GitHub has no such commit in this repository.' : `The download did not start. Original error: HTTP ${r.res.statusCode}`);
			}
			await new Promise<void>((done, failed) => {
				const out = createWriteStream(file, { flags: 'wx' });
				let bytes = 0;
				let over = false;
				const stop = (err: Error) => {
					if (!over) {
						over = true;
						cts.cancel();
						r.stream.destroy();
						out.destroy();
						failed(err);
					}
				};
				out.once('error', stop);
				out.once('finish', done);
				out.on('drain', () => r.stream.resume());
				r.stream.on('error', err => stop(new Error(`The download broke off. Original error: ${err.message}`)));
				r.stream.on('end', () => { if (!over) { out.end(); } });
				r.stream.on('data', (chunk: VSBuffer) => {
					bytes += chunk.byteLength;
					if (bytes > SKILL_LIMITS.download) {
						stop(new Error(`This repository is larger than ${SKILL_LIMITS.download / 1024 / 1024} MB, so it was not downloaded.`));
					} else if (!over && !out.write(chunk.buffer)) {
						r.stream.pause();
					}
				});
			});
		} finally {
			cts.dispose();
		}
	}

	install(root: string, stage: string, picks: readonly ISkillPick[]): Promise<ISkillRecord[]> {
		return this.changeList(async () => {
			const found = this.stages.get(stage);
			if (!found) {
				throw new Error('This download is no longer there. Look for the skills again.');
			}
			let records = await this.records(root);
			// (a folder somebody put there by hand is never touched)
			const there = new Set([SKILLS_LIST_FILE, ...await fs.readdir(root)].map(n => n.toLowerCase()));
			const added: ISkillRecord[] = [];
			for (const pick of picks) {
				const skill = found.skills.find(s => s.path === pick.path);
				if (!skill || !await isFile(join(skill.folder, 'SKILL.md'))) {
					throw new Error('This download is no longer there. Look for the skills again.');
				}
				// the same skill again takes the place of the installed one
				const before = records.find(r => pick.replaces ? r.id === pick.replaces : isSameSkillSource(r.source, skill.source));
				const id = before?.id ?? newSkillId(pick.record.name, skill.source, t => there.has(t) || records.some(r => r.id === t));
				const target = join(root, id);
				const old = join(root, STAGES, generateUuid());
				// (the old version comes back when something goes wrong)
				const moved = await fs.rename(target, old).then(() => true, err => { if (err.code === 'ENOENT') { return false; } throw err; });
				const record: ISkillRecord = { ...pick.record, id, source: skill.source, addedAt: new Date().toISOString(), files: skill.files.length, scripts: skill.files.filter(f => f.script).length, ...(before?.allowed ? { allowed: before.allowed } : {}) };
				try {
					await fs.rename(skill.folder, target);
					records = [...records.filter(r => r.id !== id), record];
					await this.write(root, records);
				} catch (err) {
					await fs.rename(target, skill.folder).catch(() => undefined);
					if (moved) {
						await fs.rename(old, target).catch(e => this.logService.error('[skills] the old version could not be put back', e));
					}
					throw err;
				}
				if (moved) {
					await fs.rm(old, { recursive: true, force: true });
				}
				there.add(id);
				added.push(record);
			}
			return added;
		});
	}

	async changes(root: string, id: string, folder: string): Promise<ISkillFileChange[]> {
		const staged = this.stagedFolder(folder);
		const [before, after] = await Promise.all([this.digests(await this.folderOf(root, id)), this.digests(staged)]);
		return [...new Set([...before.keys(), ...after.keys()])].sort().flatMap((path): ISkillFileChange[] => {
			const change = !before.has(path) ? 'added' : !after.has(path) ? 'removed' : before.get(path) !== after.get(path) ? 'changed' : undefined;
			return change ? [{ path, change }] : [];
		});
	}

	private async digests(folder: string): Promise<Map<string, string>> {
		const out = new Map<string, string>();
		for (const f of await filesIn(folder)) {
			out.set(f.path, createHash('sha256').update(await fs.readFile(join(folder, f.path))).digest('hex'));
		}
		return out;
	}

	async files(root: string, id: string): Promise<ISkillFile[]> {
		return filesIn(await this.folderOf(root, id));
	}

	/** The folder of a skill of the list; only a name that is in it is used as a path. */
	private async folderOf(root: string, id: string): Promise<string> {
		if (!(await this.records(root)).some(r => r.id === id)) {
			throw new Error(`The skill ${id} is not installed.`);
		}
		return join(root, id);
	}

	private stagedFolder(folder: string): string {
		if (![...this.stages.values()].some(s => s.skills.some(k => k.folder === folder))) {
			throw new Error('This download is no longer there. Look for the skills again.');
		}
		return folder;
	}

	remove(root: string, id: string): Promise<void> {
		return this.changeList(async () => {
			const folder = await this.folderOf(root, id);
			await this.write(root, (await this.records(root)).filter(r => r.id !== id));
			await fs.rm(folder, { recursive: true, force: true });
		});
	}

	allow(root: string, changes: readonly ISkillAllowance[]): Promise<void> {
		return this.changeList(async () => this.write(root, (await this.records(root)).map(r => changes.filter(c => c.id === r.id).reduce(withAllowance, r))));
	}

	async drop(root: string, stage: string): Promise<void> {
		this.stages.delete(stage);
		if (isUUID(stage)) {
			await fs.rm(join(root, STAGES, stage), { recursive: true, force: true });
		}
	}

	private async dropOld(root: string): Promise<void> {
		for (const name of await fs.readdir(join(root, STAGES)).catch(() => [])) {
			const s = await fs.stat(join(root, STAGES, name)).catch(() => undefined);
			if (s && Date.now() - s.mtimeMs > STAGE_KEPT_MS) {
				await this.drop(root, name);
			}
		}
	}

	private async changeList<T>(work: () => Promise<T>): Promise<T> {
		const result = await this.writes.queue(work) as T;
		this._onDidChange.fire();
		return result;
	}
}

function isRecord(value: unknown): value is ISkillRecord {
	const r = value as Partial<ISkillRecord> | undefined;
	return !!r && typeof r === 'object' && typeof r.id === 'string' && /^[a-z0-9][a-z0-9._-]*$/.test(r.id) && typeof r.name === 'string' && typeof r.description === 'string' && !!r.source && typeof r.addedAt === 'string';
}

function withAllowance(record: ISkillRecord, change: ISkillAllowance): ISkillRecord {
	const { allowed, ...rest } = record;
	if (change.place === undefined) {
		return change.allow ? { ...rest, allowed: { ...allowed, always: true } } : rest;
	}
	const others = (allowed?.places ?? []).filter(p => p !== change.place);
	return { ...rest, allowed: { ...allowed, places: change.allow ? [...others, change.place] : others } };
}

function isFile(path: string): Promise<boolean> {
	return fs.stat(path).then(s => s.isFile(), () => false);
}

async function filesIn(folder: string): Promise<ISkillFile[]> {
	const out: ISkillFile[] = [];
	const walk = async (at: string): Promise<void> => {
		for (const e of await fs.readdir(join(folder, at), { withFileTypes: true })) {
			const path = at ? `${at}/${e.name}` : e.name;
			if (e.isDirectory()) {
				await walk(path);
			} else if (e.isFile() && e.name !== '.DS_Store') {
				const s = await fs.stat(join(folder, path));
				out.push({ path, size: s.size, ...(isSkillScript(path, (s.mode & 0o111) !== 0) ? { script: true } : {}) });
			}
		}
	};
	await walk('');
	return out.sort((a, b) => a.path < b.path ? -1 : 1);
}
