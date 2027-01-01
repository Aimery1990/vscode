/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { dirname, isEqual, isEqualOrParent, relativePath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IGitExecResult, ILocalGitService } from '../../../../platform/git/common/localGitService.js';
import { ITicketRunActivityService } from '../../workflowsManager/common/ticketRunActivity.js';
import { countGitStatus, readRepository } from './gitFolder.js';
import { isRepositoryName, isRunLog, leavesOutRunLogs, newIgnoreFile, NEW_IGNORE_FILE, OWN_TEMPORARY_FILES, repositoryName, TEMPORARY_FILES_TITLE, withRunLogsLeftOut } from './gitIgnoreFile.js';
import { checkGitRemote, explainGitFailure, gitInputProblem, gitOwnText, GitReportError, IGitLog, publicGitUrl, runGit } from './gitRemote.js';
import { GitChangeKind, GitRunLogsAnswer, IGitAdded, IGitChange, IGitChanges, IGitIgnoreFileResult, IGitRunLogsQuestion, IGitSetUpFacts, IGitSetUpOptions, IGitSetUpResult, IGitUnpushed, IWorkspaceGitService } from './workspaceGit.js';

const READ_TIMEOUT_MS = 60_000;
/** Hooks of the repository (checks, tests) run within a commit and a push. */
const WRITE_TIMEOUT_MS = 30 * 60_000;
const MAX_LIST_BYTES = 32 * 1024 * 1024;

const IGNORE_FILE = '.gitignore';
const IGNORE_FILE_PATHS = `:(top,literal)${IGNORE_FILE}`;
const RUN_LOG_PATHS = ':(top,glob)**/.agents/ai_agent_runs/**';
/** In the `.git/config` of the repository, which is never pushed. */
const RUN_LOGS_KEY = 'anyagent.runLogs';
/** The name given by Set Up Git; it also says that a repository was made with it. */
const NAME_KEY = 'anyagent.name';
/** In the upper repository: the folders that got their own one with Set Up Git. */
const SUB_REPOSITORY_KEY = 'anyagent.subRepository';
const MODULES_FILE = '.gitmodules';
const MODULES_PATHS = `:(top,literal)${MODULES_FILE}`;
const FIRST_COMMIT = 'First commit';

const MERGE_NOT_FINISHED = 'A merge is not finished in this repository. Finish it first, then commit.';

const COMMIT_REASONS: readonly (readonly [RegExp, string])[] = [
	[/tell me who you are|unable to auto-detect email|empty ident name/i, 'Git does not know your name and e-mail yet. Set them once in a terminal: git config --global user.name "Your Name" and git config --global user.email "you@example.com".'],
	[/index\.lock/i, 'Another Git program is working in this repository. Try again when it is done.'],
	[/during a merge|during a cherry-pick|unmerged files|fix conflicts/i, MERGE_NOT_FINISHED],
	[/failed to sign|gpg failed/i, 'The commit could not be signed, and your Git settings ask for a signature.'],
];
const ADD_REASONS: readonly (readonly [RegExp, string])[] = [
	[/index\.lock/i, 'Another Git program is working in this repository. Try again when it is done.'],
];
const PUSH_REASONS: readonly (readonly [RegExp, string])[] = [
	[/fetch first|non-fast-forward|\[rejected\].*behind/i, 'The server has newer commits. Pull first, then push again. Nothing was pushed.'],
	[/GH001|file size limit/i, 'The server refused the push: a file is too large.'],
	[/GH006|protected branch|remote rejected|hook declined/i, 'The server refused the push because of its rules.'],
	[/upstream branch of your current branch does not match/i, 'This branch is connected to a branch with another name on the server, so nothing was pushed.'],
];
const PULL_REASONS: readonly (readonly [RegExp, string])[] = [
	[/would be overwritten by merge|your local changes/i, 'Files that are changed here have changed on the server too. Nothing was changed. Commit your changes first.'],
	[/Not possible to fast-forward|diverg/i, 'Both this computer and the server have new commits. They have to be merged, which AnyAgent does not do by itself. Nothing was changed.'],
	[/index\.lock/i, 'Another Git program is working in this repository. Try again when it is done.'],
	[/no such ref was fetched|couldn't find remote ref/i, 'The server does not have this branch any more.'],
];

const kindOf = (state: string): GitChangeKind => state === '??' || state.includes('A') ? 'new' : state.includes('D') ? 'deleted' : 'changed';

/** `path` (relative, '/') is below `folder`. */
const isBelow = (path: string, folder: string) => path.startsWith(`${folder}/`);

/** What a commit takes: the added files, or all when none is added. */
const committed = (files: readonly IGitChange[]) => files.some(f => f.added) ? files.filter(f => f.added) : files;
const notAddedYet = (files: readonly IGitChange[]) => files.filter(f => !f.added || f.changedAfterAdd);

const failed = (text: string, raw?: string) => new GitReportError({ kind: 'failed', text, raw });

interface IRunOptions {
	readonly token?: CancellationToken;
	readonly reasons?: readonly (readonly [RegExp, string])[];
	readonly server?: boolean;
	readonly timeoutMs?: number;
	readonly address?: string;
	readonly env?: Record<string, string>;
	readonly log?: IGitLog;
}

/** A repository below another one that is to be recorded there. */
interface IFoundSubRepository {
	readonly path: string;
	readonly change?: IGitChange;
	/** Its last commit; undefined: it has none. */
	readonly head?: string;
	/** Its entry in the list of the upper repository is that of a folder with files. */
	readonly hasFiles: boolean;
	readonly address?: string;
	readonly name?: string;
}

interface IItemChanges {
	readonly files: IGitChange[];
	readonly otherRepositories: string[];
	readonly withoutCommit: string[];
	readonly ignored?: boolean;
	/** Every sub-repository in the item, and those whose commit or address is not in the list yet. */
	readonly subs: readonly IFoundSubRepository[];
	readonly toRecord: readonly IFoundSubRepository[];
	/** `.gitmodules` goes with it. */
	readonly withModules: boolean;
}

export class WorkspaceGitService implements IWorkspaceGitService {
	declare readonly _serviceBrand: undefined;

	constructor(
		@IFileService private readonly fileService: IFileService,
		@ILocalGitService private readonly git: ILocalGitService,
		@ITicketRunActivityService private readonly runActivityService: ITicketRunActivityService
	) { }

	async findRepository(item: URI, workspace: URI): Promise<URI | undefined> {
		for (let at = item; isEqualOrParent(at, workspace); at = dirname(at)) {
			if (await this.fileService.exists(URI.joinPath(at, '.git'))) {
				return at;
			}
			if (isEqual(at, dirname(at))) {
				break;
			}
		}
		return undefined;
	}

	async getChanges(repository: URI, item: URI, runLogs?: GitRunLogsAnswer): Promise<IGitChanges> {
		const { files, otherRepositories, withoutCommit, ignored } = await this.changesOf(repository, item);
		const own: IGitChanges = { branch: await this.branchOf(repository), files, otherRepositories, withoutCommit, ...(ignored ? { ignored } : {}) };
		if (runLogs !== 'leaveOut' && !await this.isLeaveOutPending(repository)) {
			return own;
		}
		// .gitignore goes with it, wherever the item is
		const ignoreFile = (await this.readChanges(repository, [IGNORE_FILE_PATHS])).files[0] ?? { path: IGNORE_FILE, kind: await this.fileService.exists(URI.joinPath(repository, IGNORE_FILE)) ? 'changed' as const : 'new' as const };
		const others = files.filter(f => f.path !== IGNORE_FILE && !isRunLog(f.path));
		// (it only counts as added next to other added files: alone it must not keep the rest of the item out of the commit)
		const mine: IGitChange = { path: IGNORE_FILE, kind: ignoreFile.kind, ...(others.some(f => f.added) ? { added: ignoreFile.kind } : {}) };
		const takenOff = runLogs === 'leaveOut' ? (await this.committedRunLogs(repository)).length : (await this.readChanges(repository, [RUN_LOG_PATHS])).files.filter(f => f.added === 'deleted').length;
		return { branch: own.branch, files: [mine, ...others], otherRepositories, withoutCommit, logsTakenOff: takenOff };
	}

	/** The changes of the item itself. */
	private async changesOf(repository: URI, item: URI): Promise<IItemChanges> {
		await this.leaveOutTemporaryFiles(repository);
		const known = await this.knownSubRepositories(repository, item);
		const changes = await this.readChanges(repository, this.pathsWithout(repository, item, known));
		// (one that was moved here together with its ticket is not known at this place)
		const unknown = await Promise.all(changes.otherRepositories.map(async path => await this.getName(URI.joinPath(repository, path)) ? path : undefined));
		const subs = await Promise.all([...known, ...unknown.filter(p => p !== undefined)].map(path => this.lookAtSubRepository(repository, path)));
		const files = [...changes.files, ...subs.flatMap(s => s.change ? [s.change] : [])];

		// `.gitmodules` goes with the item, wherever the item is: an address in it is missing, or was added
		const modules = subs.length ? await this.readModules(repository) : [];
		const withoutAddress = subs.filter(s => s.head && s.address && (s.change || s.name) && !modules.some(m => m.path === s.path));
		const modulesFile = subs.length ? (await this.readChanges(repository, [MODULES_PATHS])).files[0] : undefined;
		const withModules = withoutAddress.length > 0 || !!modulesFile?.added;
		if (withModules) {
			const kind = modulesFile?.kind ?? (await this.fileService.exists(URI.joinPath(repository, MODULES_FILE)) ? 'changed' : 'new');
			const at = files.findIndex(f => f.path === MODULES_FILE);
			files.splice(at < 0 ? files.length : at, at < 0 ? 0 : 1, {
				path: MODULES_FILE, kind,
				...(modulesFile?.added ? { added: modulesFile.added, ...(modulesFile.changedAfterAdd || withoutAddress.length ? { changedAfterAdd: true } : {}) } : {})
			});
		}
		const ignored = files.length === 0 && !isEqual(repository, item) && (await this.exec(repository, ['check-ignore', '-q', '--', relativePath(repository, item) ?? ''])).exitCode === 0;
		return {
			files, withModules, toRecord: subs.filter(s => s.change && notAddedYet([s.change]).length || withoutAddress.includes(s)), subs, otherRepositories: changes.otherRepositories.filter((_, i) => !unknown[i]),
			withoutCommit: subs.filter(s => !s.head).map(s => s.path), ...(ignored ? { ignored } : {})
		};
	}

	/** Folders in the item with a repository of their own that belongs to this one: made with Set Up Git, or a submodule. */
	private async knownSubRepositories(repository: URI, item: URI): Promise<string[]> {
		const made = (await this.exec(repository, ['config', '--local', '--null', '--get-all', SUB_REPOSITORY_KEY])).stdout.split('\0');
		const list = (await this.run(repository, ['ls-files', '--stage', '-z', '--', ...this.pathsOf(repository, item)], 'The files could not be read.')).stdout.split('\0');
		const links = list.filter(l => l.startsWith('160000 ')).map(l => l.slice(l.indexOf('\t') + 1));
		const modules = (await this.readModules(repository)).map(m => m.path);
		const folder = relativePath(repository, item);
		const inItem = [...new Set([...made, ...links, ...modules])].filter(p => p && (isEqual(repository, item) || !!folder && isBelow(p, folder)));
		const there = (await Promise.all(inItem.map(async p => await this.fileService.exists(URI.joinPath(repository, p, '.git')) ? p : undefined))).filter(p => p !== undefined);
		return there.filter(p => !there.some(other => isBelow(p, other))).sort();
	}

	private async lookAtSubRepository(repository: URI, path: string): Promise<IFoundSubRepository> {
		const sub = URI.joinPath(repository, path);
		const [head, name, origin, list, tree] = await Promise.all([
			this.exec(sub, ['rev-parse', '--verify', '-q', 'HEAD']), this.getName(sub), this.config(sub, 'remote.origin.url'),
			this.exec(repository, ['ls-files', '--stage', '-z', '--', `:(top,literal)${path}`]), this.exec(repository, ['ls-tree', '-z', 'HEAD', path])
		]);
		const link = /^160000 ([0-9a-f]+) /.exec(list.stdout)?.[1], before = /^160000 commit ([0-9a-f]+)\t/.exec(tree.stdout)?.[1];
		const address = origin ? publicGitUrl(origin) : undefined, commit = head.exitCode === 0 ? head.stdout.trim() : undefined;
		const facts = { path, name, address, head: commit, hasFiles: !link && !!list.stdout };
		if (!commit || commit === link && commit === before) {
			return facts;
		}
		const status = await this.exec(sub, ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all']);
		const kind = before ? 'changed' : 'new';
		return {
			...facts, change: {
				path, kind, ...(link && link !== before ? { added: kind, ...(link === commit ? {} : { changedAfterAdd: true }) } : {}),
				repository: {
					commit: commit.slice(0, 7), address,
					uncommitted: status.exitCode === 0 ? countGitStatus(status.stdout) : undefined,
					unpushed: address ? await this.getUnpushed(sub).then(u => u.count, () => undefined) : undefined,
					filesTakenOff: before ? 0 : (await this.exec(repository, ['ls-tree', '-r', '-z', '--name-only', 'HEAD', '--', `${path}/`])).stdout.split('\0').filter(Boolean).length
				}
			}
		};
	}

	/**
	 * Writes the commits of sub-repositories into the list, in place of their files. (`git add` does not do that as long as
	 * files of the folder are in the list.) Returns what puts `.gitmodules` back.
	 */
	private async recordSubRepositories(repository: URI, subs: readonly IFoundSubRepository[], options: IRunOptions): Promise<() => Promise<void>> {
		const file = URI.joinPath(repository, MODULES_FILE);
		const before = await this.fileService.exists(file) ? (await this.fileService.readFile(file)).value : undefined;
		const undo = async () => { await (before ? this.fileService.writeFile(file, before) : this.fileService.del(file).catch(() => { /* not made */ })); };
		const failure = 'The commit of a repository in it could not be recorded.';
		const run = (args: readonly string[]) => this.run(repository, args, failure, { ...options, reasons: ADD_REASONS });
		try {
			for (const { path, head, hasFiles, address, name } of subs) {
				if (hasFiles) {
					await run(['rm', '-r', '--cached', '--quiet', '--force', '--', `:(top,literal)${path}`]);
				}
				await run(['update-index', '--add', '--cacheinfo', `160000,${head},${path}`]);
				const modules = await this.readModules(repository);
				const set = (section: string, key: string, value: string) => run(['config', '--file', MODULES_FILE, `submodule.${section}.${key}`, value]);
				for (const inside of modules.filter(m => isBelow(m.path, path))) {
					await run(['config', '--file', MODULES_FILE, '--remove-section', `submodule.${inside.name}`]); // (it belongs to the sub-repository now)
				}
				if (address && !modules.some(m => m.path === path)) {
					const taken = modules.find(m => m.name === name);
					const section = !name || taken && await this.fileService.exists(URI.joinPath(repository, taken.path, '.git')) ? path : name;
					await set(section, 'path', path);
					await set(section, 'url', address);
				}
			}
			const now = await this.fileService.exists(file) ? (await this.fileService.readFile(file)).value : undefined;
			if (now && !before?.equals(now)) {
				await run(['add', '--force', '--', MODULES_PATHS]);
			}
		} catch (err) {
			await undo();
			throw err;
		}
		return undo;
	}

	/** The submodules in `.gitmodules`. */
	private async readModules(repository: URI): Promise<{ readonly name: string; readonly path: string }[]> {
		const paths = await this.exec(repository, ['config', '--file', MODULES_FILE, '--null', '--get-regexp', '^submodule\\..*\\.path$']);
		return paths.stdout.split('\0').filter(Boolean).map(entry => {
			const at = entry.indexOf('\n');
			return { name: entry.slice('submodule.'.length, at - '.path'.length), path: entry.slice(at + 1) };
		});
	}

	private async readChanges(repository: URI, paths: readonly string[]): Promise<{ readonly files: IGitChange[]; readonly otherRepositories: string[] }> {
		const status = await this.run(repository, ['--no-optional-locks', 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=dirty', '--', ...paths], 'The changes could not be read.');
		const files: IGitChange[] = [];
		const otherRepositories: string[] = [];
		for (const entry of status.stdout.split('\0').filter(Boolean)) {
			const state = entry.slice(0, 2), path = entry.slice(3);
			if (path.endsWith('/')) {
				otherRepositories.push(path.slice(0, -1)); // (single files are listed: a folder here has a .git of its own)
			} else {
				const kind = kindOf(state);
				files.push(' ?'.includes(state[0]) ? { path, kind } : { path, kind, added: kindOf(state[0]), ...(state[1] === ' ' ? {} : { changedAfterAdd: true }) });
			}
		}
		return { files, otherRepositories };
	}

	async getRunLogsQuestion(repository: URI, item: URI, purpose: 'add' | 'commit'): Promise<IGitRunLogsQuestion | undefined> {
		const { files } = await this.changesOf(repository, item);
		const logs = (purpose === 'add' ? notAddedYet(files) : committed(files)).filter(f => isRunLog(f.path) && f.kind !== 'deleted');
		if (logs.length === 0 || await this.config(repository, RUN_LOGS_KEY) === 'include'
			|| (await this.exec(repository, ['check-ignore', '--quiet', '--no-index', '--', logs[0].path])).exitCode === 0) {
			return undefined;
		}
		return { files: await this.withSizes(repository, logs.map(f => f.path)), committed: (await this.committedRunLogs(repository)).length };
	}

	async add(repository: URI, item: URI, runLogs?: GitRunLogsAnswer, token?: CancellationToken): Promise<IGitAdded> {
		await this.checkAnswer(repository, item, 'add', runLogs);
		const own = await this.changesOf(repository, item);
		const { files, otherRepositories, withoutCommit, ignored }: IGitChanges = runLogs === 'leaveOut' ? await this.getChanges(repository, item, runLogs) : own;
		// (the answer Leave Out: `.gitignore` is added in any case)
		const open = runLogs === 'leaveOut' ? files.filter(f => !f.added || f.changedAfterAdd || f.path === IGNORE_FILE).length : notAddedYet(files).length;
		if (open > 0) {
			const paths = this.pathsWithout(repository, item, [...otherRepositories, ...own.subs.map(s => s.path)]);
			// adding a file with a conflict would tell git that the conflict is solved
			if ((await this.run(repository, ['ls-files', '--unmerged', '-z', '--', ...paths], 'The files could not be read.')).stdout) {
				throw failed('A merge is not finished here: files have conflicts. Solve them first. Nothing was added.');
			}
			const undo = runLogs === 'leaveOut' ? await this.writeRunLogsLine(repository) : undefined;
			try {
				if (undo) {
					await this.leaveOutRunLogs(repository, { token });
				}
				await this.addPaths(repository, paths, { token });
				if (own.toRecord.length) {
					await this.recordSubRepositories(repository, own.toRecord, { token });
				}
			} catch (err) {
				if (undo) {
					await undo();
					await this.exec(repository, ['reset', '--quiet', '--', IGNORE_FILE_PATHS, RUN_LOG_PATHS]);
				}
				throw err;
			}
		}
		await this.keepAnswer(repository, runLogs);
		return { files: open, before: files.length - open, otherRepositories, withoutCommit, ...(ignored ? { ignored } : {}) };
	}

	/**
	 * Git can only commit everything that is added, so the commit is made from a copy of the index: outside of `item` it is
	 * as in the last commit. The index itself is only touched afterwards, for the files that were committed: the rest stays
	 * added, and a commit that fails leaves everything as it was.
	 */
	async commit(repository: URI, item: URI, message: string, runLogs?: GitRunLogsAnswer, token?: CancellationToken): Promise<{ readonly id: string; readonly files: number }> {
		if (!message.trim()) {
			throw failed('Write a message for the commit.');
		}
		await this.checkAnswer(repository, item, 'commit', runLogs);
		const { subs, toRecord, withModules } = await this.changesOf(repository, item);
		const { files, otherRepositories, logsTakenOff } = await this.getChanges(repository, item, runLogs);
		if (files.length === 0) {
			throw failed('There is nothing to commit here.');
		}
		for (const unfinished of ['MERGE_HEAD', 'CHERRY_PICK_HEAD']) {
			if ((await this.exec(repository, ['rev-parse', '--verify', '-q', unfinished])).exitCode === 0) {
				throw failed(MERGE_NOT_FINISHED); // (it would become a merge with only a part of the files)
			}
		}
		const index = await this.gitFile(repository, 'index');
		if (!index) {
			throw failed('The commit was not made: the list of files could not be read.');
		}
		if (await this.fileService.exists(index.with({ path: `${index.path}.lock` }))) {
			throw failed('Another Git program is working in this repository. Try again when it is done.');
		}
		const all = !files.some(f => f.added), withIgnoreFile = logsTakenOff !== undefined;
		const paths = this.pathsWithout(repository, item, [...otherRepositories, ...subs.map(s => s.path)]);
		const recorded = all ? toRecord : [];
		const copy = URI.joinPath(dirname(index), `anyagent-index-${generateUuid()}`);
		const options = { token, env: { GIT_INDEX_FILE: copy.fsPath } }, failure = 'The commit was not made.';
		const undo = runLogs === 'leaveOut' ? await this.writeRunLogsLine(repository) : undefined;
		let undoModules: (() => Promise<void>) | undefined;
		try {
			if (await this.fileService.exists(index)) { // (a new repository has none)
				// The copy is newer than the list, and git trusts a list that is newer than the files. So git first writes the list
				// again: a file that was changed in the same moment as its entry is marked in it, and the mark is copied too.
				await this.run(repository, ['update-index', '--force-write-index'], failure, { token, reasons: ADD_REASONS });
				await this.fileService.copy(index, copy);
			}
			if (!isEqual(repository, item)) {
				const taken = [...this.pathsOf(repository, item), ...(withIgnoreFile ? [IGNORE_FILE_PATHS, RUN_LOG_PATHS] : []), ...(withModules ? [MODULES_PATHS] : [])];
				await this.run(repository, ['reset', '--quiet', '--', ':(top)', ...taken.map(p => p.replace('(top,', '(top,exclude,'))], failure, options);
			}
			if (undo) {
				await this.leaveOutRunLogs(repository, options);
			}
			if (all) {
				await this.addPaths(repository, paths, options);
			}
			if (recorded.length) {
				undoModules = await this.recordSubRepositories(repository, recorded, options);
			}
			await this.run(repository, ['commit', '--quiet', '-m', message.trim()], failure, { ...options, reasons: COMMIT_REASONS, timeoutMs: WRITE_TIMEOUT_MS });
		} catch (err) {
			await undo?.();
			await undoModules?.();
			throw err;
		} finally {
			await this.fileService.del(copy).catch(() => { /* not made, or gone already */ });
		}
		// (two steps: what `paths` excludes stays excluded, even when it is named next to it)
		const named = [...(undo ? [IGNORE_FILE_PATHS, RUN_LOG_PATHS] : []), ...recorded.map(s => `:(top,literal)${s.path}`), ...(recorded.length && withModules ? [MODULES_PATHS] : [])];
		for (const changed of [all ? paths : [], named]) {
			if (changed.length > 0) {
				await this.run(repository, ['reset', '--quiet', '--', ...changed], 'The commit was made, but Git could not update its list of added files.', { reasons: ADD_REASONS });
			}
		}
		await this.keepAnswer(repository, runLogs);
		return { id: await this.lastCommit(repository), files: committed(files).length };
	}

	async getName(repository: URI): Promise<string | undefined> {
		return this.config(repository, NAME_KEY);
	}

	async getSetUpFacts(folder: URI, workspace: URI): Promise<IGitSetUpFacts> {
		if (await this.fileService.exists(URI.joinPath(folder, '.git'))) {
			throw failed('This folder has a Git repository already.');
		}
		const hasIgnoreFile = await this.fileService.exists(URI.joinPath(folder, IGNORE_FILE));
		const inWorkspace = await this.findRepository(folder, workspace);
		const around = inWorkspace ? undefined : await readRepository(this.git, folder);
		const root = inWorkspace ?? (around?.kind === 'inside' ? around.root : undefined);
		const path = root && relativePath(root, folder);
		if (!root || !path) {
			return { files: [], ...(hasIgnoreFile ? {} : { ignoreFile: NEW_IGNORE_FILE }) };
		}
		const list = async (...args: string[]) => (await this.run(root, ['ls-files', '-z', ...args, '--', `:(top,literal)${path}`], 'The files could not be read.')).stdout.split('\0').filter(p => isBelow(p, path)).map(p => p.slice(path.length + 1));
		const listed = await list('--cached');
		const nested = (await this.knownSubRepositories(root, folder)).map(p => p.slice(path.length + 1));
		const files: string[] = [];
		// (what the upper repository leaves out, a file with a password for example, never gets into the first commit)
		for (const file of [...listed, ...await list('--others', '--exclude-standard')]) {
			if (!file.endsWith('/') && !nested.some(n => n === file || isBelow(file, n)) && await this.fileService.exists(URI.joinPath(folder, file))) {
				files.push(file);
			}
		}
		const logs = files.filter(isRunLog);
		return {
			upper: { root, name: await this.getName(root), inWorkspace: !!inWorkspace, listed: listed.length },
			files,
			...(logs.length ? { runLogs: { files: await this.withSizes(folder, logs), committed: 0 } } : {}),
			...(hasIgnoreFile ? {} : { ignoreFile: newIgnoreFile(await list('--others', '--ignored', '--exclude-standard', '--directory')) })
		};
	}

	async setUp(folder: URI, workspace: URI, options: IGitSetUpOptions, token?: CancellationToken): Promise<IGitSetUpResult> {
		if (!isRepositoryName(options.name)) {
			throw failed(`This name cannot be used for a repository. Only letters from A to Z, numbers and . _ - are possible, for example: ${repositoryName(options.name)}`);
		}
		const { upper, files, runLogs, ignoreFile } = await this.getSetUpFacts(folder, workspace);
		if (options.firstCommit && runLogs && !options.runLogs) {
			throw failed('There are run logs of AI Agent cards in it. Choose first whether they belong in this repository.');
		}
		const { url } = options, branch = options.branch || await this.config(folder, 'init.defaultBranch') || 'main';
		const problem = gitInputProblem(url ?? '', branch);
		if (problem) {
			throw failed(problem);
		}
		if (url) {
			await this.checkIsEmpty(url, token);
		}
		const ignore = URI.joinPath(folder, IGNORE_FILE), before = ignoreFile === undefined ? (await this.fileService.readFile(ignore)).value : undefined;
		const leaveOut = options.firstCommit && options.runLogs === 'leaveOut' && !!runLogs;
		const path = upper?.inWorkspace ? relativePath(upper.root, folder) : undefined;
		const step = (args: readonly string[], failure: string) => this.run(folder, args, failure, { token, reasons: COMMIT_REASONS, timeoutMs: WRITE_TIMEOUT_MS });
		const undo = async () => {
			// (it was made here: there was none before)
			await this.fileService.del(URI.joinPath(folder, '.git'), { recursive: true, useTrash: false }).catch(() => { /* not made */ });
			await (before ? this.fileService.writeFile(ignore, before) : this.fileService.del(ignore).catch(() => { /* not made */ }));
			if (path && upper) {
				await this.exec(upper.root, ['config', '--local', '--fixed-value', '--unset-all', SUB_REPOSITORY_KEY, path]);
			}
		};
		let committedFiles = 0;
		try {
			await step(['init', '--quiet', `--initial-branch=${branch}`], 'The repository could not be made.');
			await step(['config', '--local', NAME_KEY, options.name], 'The name could not be saved.');
			if (url) {
				await step(['remote', 'add', 'origin', url], 'The address could not be saved.');
			}
			await this.leaveOutTemporaryFiles(folder);
			const text = options.addIgnoreFile && ignoreFile !== undefined ? ignoreFile : before?.toString() ?? '';
			const wanted = leaveOut ? withRunLogsLeftOut(text) : text;
			const writeIgnoreFile = wanted !== (before?.toString() ?? '');
			if (writeIgnoreFile) {
				await this.fileService.writeFile(ignore, VSBuffer.fromString(wanted));
			}
			const first = [...(options.firstCommit ? files.filter(f => f !== IGNORE_FILE && !(leaveOut && isRunLog(f))) : []), ...(writeIgnoreFile || options.firstCommit && before ? [IGNORE_FILE] : [])];
			for (let i = 0; i < first.length; i += 200) {
				await step(['add', '--force', '--', ...first.slice(i, i + 200).map(p => `:(top,literal)${p}`)], 'The files could not be added.');
			}
			if (first.length) {
				await step(['commit', '--quiet', '-m', options.firstCommit ? FIRST_COMMIT : 'Add .gitignore'], 'The first commit was not made.');
				committedFiles = first.length;
			}
			if (options.firstCommit && runLogs) {
				await this.keepAnswer(folder, options.runLogs);
			}
			if (path && upper) {
				await this.run(upper.root, ['config', '--local', '--add', SUB_REPOSITORY_KEY, path], 'The upper repository could not be told about it.', { token });
			}
			return { committed: committedFiles, ...(url && committedFiles ? await this.pushNew(folder, token) : {}) };
		} catch (err) {
			await undo();
			throw err;
		}
	}

	/** A push that does not work is told, not thrown; only a cancel is. */
	private async pushNew(repository: URI, token?: CancellationToken): Promise<IGitIgnoreFileResult> {
		try {
			await this.push(repository, token);
			const { address, remote } = await this.getUnpushed(repository);
			return { pushedTo: address ?? remote };
		} catch (err) {
			if (isCancellationError(err)) {
				throw err;
			}
			return { notPushed: err instanceof GitReportError ? err.report : { kind: 'failed', text: 'The push did not work.', raw: String((err as Error | undefined)?.message ?? err) } };
		}
	}

	private withSizes(folder: URI, paths: readonly string[]): Promise<{ readonly path: string; readonly size: number }[]> {
		return Promise.all(paths.map(async path => ({ path, size: await this.fileService.stat(URI.joinPath(folder, path)).then(s => s.size, () => 0) })));
	}

	async addIgnoreFile(repository: URI, token?: CancellationToken): Promise<IGitIgnoreFileResult> {
		const file = URI.joinPath(repository, IGNORE_FILE);
		if (await this.fileService.exists(file)) {
			return {};
		}
		if (!await this.branchOf(repository)) {
			throw failed('No .gitignore was added: the repository is on no branch (a single commit was checked out).');
		}
		const hasCommit = (await this.exec(repository, ['rev-parse', '--verify', '-q', 'HEAD'])).exitCode === 0;
		const before = hasCommit ? await this.getUnpushed(repository).catch(() => undefined) : undefined;
		const serverIsEmpty = !(await this.exec(repository, ['for-each-ref', '--count=1', 'refs/remotes'])).stdout.trim();
		await this.fileService.writeFile(file, VSBuffer.fromString(NEW_IGNORE_FILE));
		await this.commit(repository, file, 'Add .gitignore', undefined, token);
		if (!(await this.run(repository, ['remote'], 'The remote addresses could not be read.')).stdout.trim()) {
			return {};
		}
		if (hasCommit && (!before || before.count > 0 || before.newBranch && !serverIsEmpty)) {
			return { notPushed: { kind: 'info', text: 'It was not pushed, because the repository has other commits that are not on the server, and they would be pushed with it. Use Push when you want that.' } };
		}
		return this.pushNew(repository, token);
	}

	private async addPaths(repository: URI, paths: readonly string[], options: IRunOptions): Promise<void> {
		// (--all refuses a folder that is ignored, even when files in it belong to the repository)
		const isNew = (await this.run(repository, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...paths], 'The new files could not be read.', { env: options.env })).stdout.length > 0;
		await this.run(repository, ['add', isNew ? '--all' : '--update', '--', ...paths], 'The files could not be added.', { ...options, reasons: ADD_REASONS, timeoutMs: WRITE_TIMEOUT_MS });
	}

	/** `.gitignore` has the line on the disk already: adds that file, and takes the run logs off the list (not off the disk). */
	private async leaveOutRunLogs(repository: URI, options: IRunOptions): Promise<void> {
		await this.run(repository, ['rm', '-r', '--cached', '--quiet', '--force', '--ignore-unmatch', '--', RUN_LOG_PATHS], 'The run logs could not be left out.', { ...options, reasons: ADD_REASONS });
		await this.run(repository, ['add', '--force', '--', IGNORE_FILE_PATHS], 'The .gitignore could not be added.', { ...options, reasons: ADD_REASONS });
	}

	/** Returns what puts the file back as it was. */
	private async writeRunLogsLine(repository: URI): Promise<() => Promise<void>> {
		const file = URI.joinPath(repository, IGNORE_FILE);
		const before = await this.fileService.exists(file) ? (await this.fileService.readFile(file)).value : undefined;
		await this.fileService.writeFile(file, VSBuffer.fromString(withRunLogsLeftOut(before?.toString() ?? '')));
		return async () => { await (before ? this.fileService.writeFile(file, before) : this.fileService.del(file)); };
	}

	/** Leave Out was answered with Add, and `.gitignore` is not committed since: it goes with the next commit, whatever that is for. */
	private async isLeaveOutPending(repository: URI): Promise<boolean> {
		const inIndex = await this.exec(repository, ['show', `:${IGNORE_FILE}`]);
		return inIndex.exitCode === 0 && leavesOutRunLogs(inIndex.stdout) && !leavesOutRunLogs((await this.exec(repository, ['show', `HEAD:${IGNORE_FILE}`])).stdout);
	}

	/** The run logs in the list of the repository that belong to its last commit. */
	private async committedRunLogs(repository: URI): Promise<string[]> {
		const known = await this.exec(repository, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', 'HEAD']);
		return known.exitCode === 0 ? known.stdout.split('\0').filter(isRunLog) : [];
	}

	private async checkAnswer(repository: URI, item: URI, purpose: 'add' | 'commit', runLogs: GitRunLogsAnswer | undefined): Promise<void> {
		if (!runLogs && await this.getRunLogsQuestion(repository, item, purpose)) {
			throw failed('There are run logs of AI Agent cards in it. Choose first whether they belong in this repository.');
		}
	}

	private async keepAnswer(repository: URI, runLogs: GitRunLogsAnswer | undefined): Promise<void> {
		if (runLogs === 'include') {
			await this.run(repository, ['config', '--local', RUN_LOGS_KEY, runLogs], 'The answer about the run logs could not be saved.');
		}
	}

	private async lastCommit(repository: URI): Promise<string> {
		return (await this.run(repository, ['rev-parse', '--short', 'HEAD'], 'The commit could not be read.')).stdout.trim();
	}

	async getUnpushed(repository: URI): Promise<IGitUnpushed> {
		const connected = (await this.run(repository, ['remote'], 'The remote addresses could not be read.')).stdout.trim() ? await this.connection(repository) : undefined;
		const branch = connected?.branch ?? await this.currentBranch(repository), { remote, upstream = false } = connected ?? {};
		const range = upstream ? ['@{upstream}..HEAD'] : remote ? ['HEAD', '--not', `--remotes=${remote}`] : ['HEAD'];
		if ((await this.exec(repository, ['rev-parse', '--verify', '-q', 'HEAD'])).exitCode !== 0) {
			throw failed('There is no commit yet. Commit first, then push.');
		}
		const count = Number((await this.run(repository, ['rev-list', '--count', ...range], 'The commits could not be read.')).stdout.trim());
		const subjects = (await this.run(repository, ['log', '--format=%s', '-n', '50', ...range], 'The commits could not be read.')).stdout.split('\n').filter(Boolean);
		const address = remote && await this.config(repository, `remote.${remote}.url`);
		const status = await this.exec(repository, ['--no-optional-locks', 'status', '--porcelain', '-z', '--ignore-submodules=dirty']);
		return { branch, remote, address: address ? publicGitUrl(address) : undefined, newBranch: !upstream, count, subjects, uncommitted: status.exitCode === 0 ? countGitStatus(status.stdout) : undefined };
	}

	async push(repository: URI, token?: CancellationToken): Promise<void> {
		const { branch, remote, upstream } = await this.connection(repository);
		// simple: only the current branch, only to the branch of the same name
		const args = upstream ? ['-c', 'push.default=simple', 'push'] : ['push', '--set-upstream', remote, `refs/heads/${branch}:refs/heads/${branch}`];
		await this.run(repository, args, 'The push did not work.', { token, reasons: PUSH_REASONS, server: true, timeoutMs: WRITE_TIMEOUT_MS, address: await this.config(repository, `remote.${remote}.url`) });
	}

	async connectAndPush(repository: URI, url: string, token?: CancellationToken): Promise<void> {
		if (!url) {
			throw failed('Fill in the address of the repository.');
		}
		if ((await this.run(repository, ['remote'], 'The remote addresses could not be read.')).stdout.trim()) {
			throw failed('This repository has a remote address already. It was not changed. Close this window and use Push again.');
		}
		await this.checkIsEmpty(url, token);
		try {
			await this.run(repository, ['remote', 'add', 'origin', url], 'The address could not be saved.', { token });
			await this.push(repository, token);
		} catch (err) {
			// The address is kept only when the commits have arrived in spite of it (Cancel at the last moment, a lost connection)
			const now = await checkGitRemote(this.git, url).catch(() => undefined);
			if (!now || now.kind === 'failed' || now.empty) {
				await this.exec(repository, ['remote', 'remove', 'origin']);
			}
			throw err;
		}
	}

	private async checkIsEmpty(url: string, token?: CancellationToken): Promise<void> {
		const check = await checkGitRemote(this.git, url, undefined, token);
		if (check.kind === 'failed') {
			throw new GitReportError(check);
		}
		if (!check.empty) {
			throw failed('The repository at this address has files already. They are not mixed with the files here, and nothing is replaced. Use the address of an empty repository.');
		}
	}

	checkNothingRuns(workspace: URI): void {
		const running = this.runActivityService.getLiveRuns().find(r => isEqualOrParent(URI.parse(String(r.ticketUri)), workspace));
		if (running) {
			throw failed(`${running.ticketId} of this workspace is running. Pull when it is done: a pull may change the files it works with.`);
		}
	}

	async pull(repository: URI, workspace: URI, token?: CancellationToken, log?: IGitLog): Promise<number> {
		this.checkNothingRuns(workspace);
		const { remote, upstream } = await this.connection(repository);
		if (!upstream) {
			throw failed('This branch is not on the server yet, so there is nothing to pull.');
		}
		const head = async () => (await this.exec(repository, ['rev-parse', '--verify', '-q', 'HEAD'])).stdout.trim();
		const before = await head();
		await this.run(repository, ['-c', 'submodule.recurse=false', 'pull', log ? '--progress' : '--quiet', '--ff-only', '--no-autostash', '--no-recurse-submodules'], 'The pull did not work.', { token, log, reasons: PULL_REASONS, server: true, timeoutMs: WRITE_TIMEOUT_MS, address: await this.config(repository, `remote.${remote}.url`) });
		const after = await head();
		if (before === after) {
			return 0;
		}
		return Number((await this.run(repository, ['rev-list', '--count', before ? `${before}..${after}` : after], 'The commits could not be read.')).stdout.trim());
	}

	private pathsOf(repository: URI, item: URI): string[] {
		return isEqual(repository, item) ? [':(top)'] : [`:(top,literal)${relativePath(repository, item)}`];
	}

	/** The item without the folders in it that are repositories of their own. */
	private pathsWithout(repository: URI, item: URI, otherRepositories: readonly string[]): string[] {
		return [...this.pathsOf(repository, item), ...otherRepositories.map(p => `:(top,exclude,literal)${p}`)];
	}

	/** The branch that is used, and where it is pushed to and pulled from. */
	private async connection(repository: URI): Promise<{ readonly branch: string; readonly remote: string; readonly upstream: boolean }> {
		const branch = await this.currentBranch(repository);
		const connected = await this.config(repository, `branch.${branch}.remote`);
		const remotes = (await this.run(repository, ['remote'], 'The remote addresses could not be read.')).stdout.split('\n').filter(Boolean);
		const remote = connected && remotes.includes(connected) ? connected : remotes.includes('origin') ? 'origin' : remotes[0];
		if (!remote) {
			throw failed('This repository has no remote address, so there is no server to push to or pull from. Use Push to fill one in.');
		}
		return { branch, remote, upstream: (await this.exec(repository, ['rev-parse', '--verify', '-q', '@{upstream}'])).exitCode === 0 };
	}

	private async currentBranch(repository: URI): Promise<string> {
		const branch = await this.branchOf(repository);
		if (!branch) {
			throw failed('The repository is on no branch (a single commit was checked out). Switch to a branch first.');
		}
		return branch;
	}

	private async branchOf(repository: URI): Promise<string | undefined> {
		const head = await this.exec(repository, ['symbolic-ref', '--short', '-q', 'HEAD']);
		return head.exitCode === 0 ? head.stdout.trim() : undefined;
	}

	private async config(repository: URI, key: string): Promise<string | undefined> {
		const value = await this.exec(repository, ['config', '--get', key]);
		return value.exitCode === 0 ? value.stdout.trim() : undefined;
	}

	private async leaveOutTemporaryFiles(repository: URI): Promise<void> {
		const file = await this.gitFile(repository, 'info/exclude');
		if (!file) {
			return;
		}
		const text = await this.fileService.exists(file) ? (await this.fileService.readFile(file)).value.toString() : '';
		const missing = OWN_TEMPORARY_FILES.filter(line => !text.split(/\r?\n/).includes(line));
		if (missing.length > 0) {
			await this.fileService.writeFile(file, VSBuffer.fromString(`${text}${text && !text.endsWith('\n') ? '\n' : ''}${text.includes(TEMPORARY_FILES_TITLE) ? '' : `${TEMPORARY_FILES_TITLE}\n`}${missing.join('\n')}\n`));
		}
	}

	/** A file of git's own folder, which is elsewhere for a worktree. */
	private async gitFile(repository: URI, name: string): Promise<URI | undefined> {
		const path = (await this.exec(repository, ['rev-parse', '--git-path', name])).stdout.trim();
		return !path ? undefined : path.startsWith('/') || /^[A-Za-z]:/.test(path) ? URI.file(path) : URI.joinPath(repository, path);
	}

	private exec(repository: URI, args: readonly string[], timeoutMs = READ_TIMEOUT_MS, token?: CancellationToken, env: Record<string, string> = {}, log?: IGitLog): Promise<IGitExecResult> {
		return runGit(this.git, args, timeoutMs, token, repository.fsPath, MAX_LIST_BYTES, env, log);
	}

	private async run(repository: URI, args: readonly string[], failure: string, options: IRunOptions = {}): Promise<IGitExecResult> {
		const result = await this.exec(repository, args, options.timeoutMs, options.token, options.env, options.log);
		if (result.exitCode !== 0 || result.timedOut) {
			throw failed(explainGitFailure(result, failure, options.reasons, options.server ?? false), gitOwnText(result, options.address ?? ''));
		}
		return result;
	}
}
