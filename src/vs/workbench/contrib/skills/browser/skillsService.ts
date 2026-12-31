/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { isSafeSkillPath, isSkillAllowed, ISkillAllowance, ISkillFile, ISkillRecord, ISkillsFound, ISkillsNodeService, parseSkillAddress, SkillAddress, SKILLS_FOLDER } from '../../../../platform/skills/common/skills.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { getAnyAgentBaseFolder } from '../../customModules/common/anyagentGlobalPaths.js';
import { allowancesOf, describeSkill, fillSkillText, findSkill, ISkillForRun, missingSkillsText, skillBody, skillFilePart, skillSet } from '../common/skillText.js';
import { ISkillPlace, ISkillSet, ISkillsService, ISkillUpdate, SKILLS_VIEW_ID } from '../common/skillsService.js';

const words = (err: unknown) => err instanceof Error ? err.message : String(err);

export class SkillsService extends Disposable implements ISkillsService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private _skills: readonly ISkillRecord[] = [];
	get skills(): readonly ISkillRecord[] { return this._skills; }
	private _problem: string | undefined;
	get problem(): string | undefined { return this._problem; }
	private loading: Promise<void> | undefined;

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IFileService private readonly fileService: IFileService,
		@IPathService private readonly pathService: IPathService,
		@IStorageService private readonly storageService: IStorageService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		const node = this.optionalNode();
		if (node) {
			this._register(node.onDidChange(() => { this.loading = this.load(); }));
		}
	}

	private optionalNode(): ISkillsNodeService | undefined {
		return this.instantiationService.invokeFunction(a => {
			try { return a.get(ISkillsNodeService); } catch { return undefined; }
		});
	}

	private get node(): ISkillsNodeService {
		const node = this.optionalNode();
		if (!node) {
			throw new Error('Skills can only be used in the Any Agent desktop app.');
		}
		return node;
	}

	private get rootUri(): URI {
		return URI.joinPath(getAnyAgentBaseFolder(this.storageService, this.pathService.userHome({ preferLocal: true })), SKILLS_FOLDER);
	}
	private get root(): string { return this.rootUri.fsPath; }

	whenLoaded(): Promise<void> {
		return this.loading ??= this.load();
	}

	private async load(): Promise<void> {
		const before = JSON.stringify([this._skills, this._problem]);
		try {
			this._skills = await (this.optionalNode()?.list(this.root) ?? []);
			this._problem = undefined;
		} catch (err) {
			// (what was read before stays)
			this._problem = `The list of the installed skills could not be read. Original error: ${words(err)}`;
			this.logService.error('[skills]', err);
		}
		if (JSON.stringify([this._skills, this._problem]) !== before) {
			this._onDidChange.fire();
		}
	}

	folderOf(id: string): URI {
		return URI.joinPath(this.rootUri, id);
	}

	parse(typed: string): SkillAddress | string {
		return parseSkillAddress(typed, this.pathService.userHome({ preferLocal: true }).fsPath);
	}

	look(address: SkillAddress): Promise<ISkillsFound> {
		return this.node.look(this.root, address);
	}

	async install(found: ISkillsFound, paths: readonly string[]): Promise<readonly ISkillRecord[]> {
		const picks = found.skills.filter(s => paths.includes(s.path)).map(s => ({ path: s.path, record: describeSkill(s, found.license) }));
		const added = await this.node.install(this.root, found.stage, picks);
		await (this.loading = this.load());
		return added;
	}

	async drop(stage: string): Promise<void> {
		await this.node.drop(this.root, stage).catch(err => this.logService.warn('[skills] a download could not be deleted', err));
	}

	files(id: string): Promise<readonly ISkillFile[]> {
		return this.node.files(this.root, id);
	}

	async remove(id: string): Promise<void> {
		await this.node.remove(this.root, id);
		await (this.loading = this.load());
	}

	async allow(changes: readonly ISkillAllowance[]): Promise<void> {
		if (changes.length) {
			try {
				await this.node.allow(this.root, changes);
				await (this.loading = this.load());
			} catch (err) {
				this.logService.error('[skills] what the user allowed could not be stored, so it is asked again', err);
			}
		}
	}

	async checkForUpdate(id: string): Promise<ISkillUpdate | undefined> {
		const record = this.skills.find(s => s.id === id);
		if (!record) {
			throw new Error('This skill is not installed any more.');
		}
		const { source } = record;
		let address: SkillAddress;
		if (source.kind === 'github') {
			if (!source.ref || await this.node.commitOf(source.owner, source.repo, source.ref) === source.commit) {
				return undefined;
			}
			address = { kind: 'github', owner: source.owner, repo: source.repo, tree: [source.ref, ...(source.path ? [source.path] : [])].join('/') };
		} else {
			address = { kind: 'folder', path: source.path };
		}
		const found = await this.look(address);
		const same = found.skills.find(s => s.path === (source.kind === 'github' ? source.path : ''));
		if (!same) {
			await this.drop(found.stage);
			throw new Error('The skill is no longer there. The installed one stays as it is.');
		}
		const changes = await this.node.changes(this.root, id, same.folder);
		if (!changes.length) {
			await this.drop(found.stage);
			return undefined;
		}
		return { found: same, stage: found.stage, changes, ...(found.license ? { license: found.license } : {}) };
	}

	async update(id: string, update: ISkillUpdate): Promise<void> {
		await this.node.install(this.root, update.stage, [{ path: update.found.path, record: describeSkill(update.found, update.license), replaces: id }]);
		await this.drop(update.stage);
		await (this.loading = this.load());
	}

	async prepare(refs: readonly string[], said: string, place: ISkillPlace, onRemove: (rest: readonly string[]) => void | Promise<void>): Promise<ISkillSet | string> {
		// (read again: another window may have changed the list a moment ago)
		await (this.loading = this.load());
		if (this._problem) {
			return this._problem;
		}
		const found = refs.map(ref => ({ ref, record: findSkill(this._skills, ref) }));
		const missing = found.filter(f => !f.record).map(f => f.ref);
		if (missing.length) {
			return missingSkillsText(missing);
		}
		const skills: ISkillForRun[] = [];
		for (const record of new Set(found.map(f => f.record!))) {
			try {
				const text = (await this.fileService.readFile(URI.joinPath(this.folderOf(record.id), 'SKILL.md'))).value.toString();
				skills.push({ record, folder: this.folderOf(record.id).fsPath, body: skillBody(text), files: await this.files(record.id) });
			} catch (err) {
				return `the skill "${record.id}" could not be read. Original error: ${words(err)}`;
			}
		}
		return skillSet(skills, said, place.where, {
			allowed: record => isSkillAllowed(record, place.key),
			read: (open, args) => this.read(open, said, args),
			store: async choices => {
				await this.allow(allowancesOf(choices, place.key));
				const rest = found.filter(f => choices[f.record!.id] !== 'remove').map(f => f.ref);
				if (rest.length < found.length) {
					await onRemove(rest);
				}
			}
		});
	}

	private async read(skills: readonly ISkillForRun[], said: string, args: Readonly<Record<string, unknown>>): Promise<{ text: string; isError?: boolean }> {
		const failed = (error: string) => ({ text: JSON.stringify({ success: false, error }), isError: true });
		const name = String(args.skill ?? '').trim();
		const skill = skills.find(s => s.record.id === name) ?? skills.find(s => s.record.name === name) ?? (skills.length === 1 && !name ? skills[0] : undefined);
		if (!skill) {
			return failed(`There is no skill "${name}" in this run. There are: ${skills.map(s => s.record.id).join(', ')}.`);
		}
		const file = String(args.file ?? '').trim().replace(/^\.\//, '') || 'SKILL.md';
		const path = file.startsWith(`${skill.folder}/`) ? file.slice(skill.folder.length + 1) : file;
		// (only a file of the list: a link or a path that leads out is not in it)
		if (!isSafeSkillPath(path) || !skill.files.some(f => f.path === path)) {
			return failed(`The skill ${skill.record.id} has no file "${file}". It has: ${skill.files.slice(0, 200).map(f => f.path).join(', ')}.`);
		}
		try {
			const bytes = (await this.fileService.readFile(URI.joinPath(this.folderOf(skill.record.id), path), { limits: { size: 20 * 1024 * 1024 } })).value;
			if (bytes.slice(0, Math.min(bytes.byteLength, 8000)).buffer.includes(0)) {
				return failed(`${path} is not a text file (${bytes.byteLength} bytes). Its full path is ${skill.folder}/${path}.`);
			}
			const text = path === 'SKILL.md' ? skillBody(bytes.toString()) : bytes.toString();
			return { text: skillFilePart(/\.md$/i.test(path) ? fillSkillText(text, skill.folder, said) : text, Number(args.start_line ?? 1)) };
		} catch (err) {
			return failed(`${path} could not be read. Original error: ${words(err)}`);
		}
	}

	async open(): Promise<void> {
		await this.instantiationService.invokeFunction(a => a.get(IViewsService)).openView(SKILLS_VIEW_ID, true);
	}
}

registerSingleton(ISkillsService, SkillsService, InstantiationType.Delayed);
