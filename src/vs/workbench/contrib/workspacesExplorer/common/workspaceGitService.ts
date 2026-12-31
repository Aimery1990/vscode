/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { dirname, isEqual, isEqualOrParent, relativePath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IGitExecResult, ILocalGitService } from '../../../../platform/git/common/localGitService.js';
import { ITicketRunActivityService } from '../../workflowsManager/common/ticketRunActivity.js';
import { countGitStatus } from './gitFolder.js';
import { isRunLog, leavesOutRunLogs, NEW_IGNORE_FILE, OWN_TEMPORARY_FILES, TEMPORARY_FILES_TITLE, withRunLogsLeftOut } from './gitIgnoreFile.js';
import { explainGitFailure, gitOwnText, GitReportError, publicGitUrl, runGit } from './gitRemote.js';
import { GitChangeKind, GitRunLogsAnswer, IGitAdded, IGitChange, IGitChanges, IGitIgnoreFileResult, IGitRunLogsQuestion, IGitUnpushed, IWorkspaceGitService } from './workspaceGit.js';

const READ_TIMEOUT_MS = 60_000;
/** Hooks of the repository (checks, tests) run within a commit and a push. */
const WRITE_TIMEOUT_MS = 30 * 60_000;
const MAX_LIST_BYTES = 32 * 1024 * 1024;

const IGNORE_FILE = '.gitignore';
const IGNORE_FILE_PATHS = `:(top,literal)${IGNORE_FILE}`;
const RUN_LOG_PATHS = ':(top,glob)**/.agents/ai_agent_runs/**';
/** In the `.git/config` of the repository, which is never pushed. */
const RUN_LOGS_KEY = 'anyagent.runLogs';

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
		const own = { branch: await this.branchOf(repository), ...await this.changesOf(repository, item) };
		if (runLogs !== 'leaveOut' && !await this.isLeaveOutPending(repository)) {
			return own;
		}
		// .gitignore goes with it, wherever the item is
		const ignoreFile = (await this.readChanges(repository, [IGNORE_FILE_PATHS])).files[0] ?? { path: IGNORE_FILE, kind: await this.fileService.exists(URI.joinPath(repository, IGNORE_FILE)) ? 'changed' as const : 'new' as const };
		const others = own.files.filter(f => f.path !== IGNORE_FILE && !isRunLog(f.path));
		// (it only counts as added next to other added files: alone it must not keep the rest of the item out of the commit)
		const mine: IGitChange = { path: IGNORE_FILE, kind: ignoreFile.kind, ...(others.some(f => f.added) ? { added: ignoreFile.kind } : {}) };
		const takenOff = runLogs === 'leaveOut' ? (await this.committedRunLogs(repository)).length : (await this.readChanges(repository, [RUN_LOG_PATHS])).files.filter(f => f.added === 'deleted').length;
		return { branch: own.branch, files: [mine, ...others], otherRepositories: own.otherRepositories, logsTakenOff: takenOff };
	}

	/** The changes of the item itself. */
	private async changesOf(repository: URI, item: URI): Promise<{ readonly files: IGitChange[]; readonly otherRepositories: string[]; readonly ignored?: boolean }> {
		await this.leaveOutTemporaryFiles(repository);
		const changes = await this.readChanges(repository, this.pathsOf(repository, item));
		const ignored = changes.files.length === 0 && !isEqual(repository, item) && (await this.exec(repository, ['check-ignore', '-q', '--', relativePath(repository, item) ?? ''])).exitCode === 0;
		return { ...changes, ...(ignored ? { ignored } : {}) };
	}

	private async readChanges(repository: URI, paths: readonly string[]): Promise<{ readonly files: IGitChange[]; readonly otherRepositories: string[] }> {
		const status = await this.run(repository, ['--no-optional-locks', 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--', ...paths], 'The changes could not be read.');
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
		const size = (path: string) => this.fileService.stat(URI.joinPath(repository, path)).then(s => s.size, () => 0);
		return { files: await Promise.all(logs.map(async f => ({ path: f.path, size: await size(f.path) }))), committed: (await this.committedRunLogs(repository)).length };
	}

	async add(repository: URI, item: URI, runLogs?: GitRunLogsAnswer, token?: CancellationToken): Promise<IGitAdded> {
		await this.checkAnswer(repository, item, 'add', runLogs);
		const { files, otherRepositories, ignored }: IGitChanges = runLogs === 'leaveOut' ? await this.getChanges(repository, item, runLogs) : await this.changesOf(repository, item);
		// (the answer Leave Out: `.gitignore` is added in any case)
		const open = runLogs === 'leaveOut' ? files.filter(f => !f.added || f.changedAfterAdd || f.path === IGNORE_FILE).length : notAddedYet(files).length;
		if (open > 0) {
			const paths = this.pathsWithout(repository, item, otherRepositories);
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
			} catch (err) {
				if (undo) {
					await undo();
					await this.exec(repository, ['reset', '--quiet', '--', IGNORE_FILE_PATHS, RUN_LOG_PATHS]);
				}
				throw err;
			}
		}
		await this.keepAnswer(repository, runLogs);
		return { files: open, before: files.length - open, otherRepositories, ...(ignored ? { ignored } : {}) };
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
		const paths = this.pathsWithout(repository, item, otherRepositories);
		const copy = URI.joinPath(dirname(index), `anyagent-index-${generateUuid()}`);
		const options = { token, env: { GIT_INDEX_FILE: copy.fsPath } }, failure = 'The commit was not made.';
		const undo = runLogs === 'leaveOut' ? await this.writeRunLogsLine(repository) : undefined;
		try {
			if (await this.fileService.exists(index)) { // (a new repository has none)
				await this.fileService.copy(index, copy);
			}
			if (!isEqual(repository, item)) {
				const taken = [...this.pathsOf(repository, item), ...(withIgnoreFile ? [IGNORE_FILE_PATHS, RUN_LOG_PATHS] : [])];
				await this.run(repository, ['reset', '--quiet', '--', ':(top)', ...taken.map(p => p.replace('(top,', '(top,exclude,'))], failure, options);
			}
			if (undo) {
				await this.leaveOutRunLogs(repository, options);
			}
			if (all) {
				await this.addPaths(repository, paths, options);
			}
			await this.run(repository, ['commit', '--quiet', '-m', message.trim()], failure, { ...options, reasons: COMMIT_REASONS, timeoutMs: WRITE_TIMEOUT_MS });
		} catch (err) {
			await undo?.();
			throw err;
		} finally {
			await this.fileService.del(copy).catch(() => { /* not made, or gone already */ });
		}
		const changed = [...(all ? paths : []), ...(undo ? [IGNORE_FILE_PATHS, RUN_LOG_PATHS] : [])];
		if (changed.length > 0) {
			await this.run(repository, ['reset', '--quiet', '--', ...changed], 'The commit was made, but Git could not update its list of added files.', { reasons: ADD_REASONS });
		}
		await this.keepAnswer(repository, runLogs);
		return { id: await this.lastCommit(repository), files: committed(files).length };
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
		try {
			await this.push(repository, token);
			const { address, remote } = await this.getUnpushed(repository);
			return { pushedTo: address ?? remote };
		} catch (err) {
			return { notPushed: err instanceof GitReportError ? err.report : { kind: 'failed', text: 'The push did not work.', raw: String((err as Error | undefined)?.message ?? err) } };
		}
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
		const { branch, remote, upstream } = await this.connection(repository);
		const range = upstream ? ['@{upstream}..HEAD'] : ['HEAD', '--not', `--remotes=${remote}`];
		if ((await this.exec(repository, ['rev-parse', '--verify', '-q', 'HEAD'])).exitCode !== 0) {
			throw failed('There is no commit yet. Commit first, then push.');
		}
		const count = Number((await this.run(repository, ['rev-list', '--count', ...range], 'The commits could not be read.')).stdout.trim());
		const subjects = (await this.run(repository, ['log', '--format=%s', '-n', '50', ...range], 'The commits could not be read.')).stdout.split('\n').filter(Boolean);
		const address = await this.config(repository, `remote.${remote}.url`);
		const status = await this.exec(repository, ['--no-optional-locks', 'status', '--porcelain', '-z']);
		return { branch, remote, address: address && publicGitUrl(address), newBranch: !upstream, count, subjects, uncommitted: status.exitCode === 0 ? countGitStatus(status.stdout) : undefined };
	}

	async push(repository: URI, token?: CancellationToken): Promise<void> {
		const { branch, remote, upstream } = await this.connection(repository);
		// simple: only the current branch, only to the branch of the same name
		const args = upstream ? ['-c', 'push.default=simple', 'push'] : ['push', '--set-upstream', remote, `refs/heads/${branch}:refs/heads/${branch}`];
		await this.run(repository, args, 'The push did not work.', { token, reasons: PUSH_REASONS, server: true, timeoutMs: WRITE_TIMEOUT_MS, address: await this.config(repository, `remote.${remote}.url`) });
	}

	async pull(repository: URI, workspace: URI, token?: CancellationToken): Promise<number> {
		const running = this.runActivityService.getLiveRuns().find(r => isEqualOrParent(URI.parse(String(r.ticketUri)), workspace));
		if (running) {
			throw failed(`${running.ticketId} of this workspace is running. Pull when it is done: a pull may change the files it works with.`);
		}
		const { remote, upstream } = await this.connection(repository);
		if (!upstream) {
			throw failed('This branch is not on the server yet, so there is nothing to pull.');
		}
		const head = async () => (await this.exec(repository, ['rev-parse', '--verify', '-q', 'HEAD'])).stdout.trim();
		const before = await head();
		await this.run(repository, ['pull', '--quiet', '--ff-only', '--no-autostash'], 'The pull did not work.', { token, reasons: PULL_REASONS, server: true, timeoutMs: WRITE_TIMEOUT_MS, address: await this.config(repository, `remote.${remote}.url`) });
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
		const branch = await this.branchOf(repository);
		if (!branch) {
			throw failed('The repository is on no branch (a single commit was checked out). Switch to a branch first.');
		}
		const connected = await this.config(repository, `branch.${branch}.remote`);
		const remotes = (await this.run(repository, ['remote'], 'The remote addresses could not be read.')).stdout.split('\n').filter(Boolean);
		const remote = connected && remotes.includes(connected) ? connected : remotes.includes('origin') ? 'origin' : remotes[0];
		if (!remote) {
			throw failed('This repository has no remote address, so there is no server to push to or pull from.');
		}
		return { branch, remote, upstream: (await this.exec(repository, ['rev-parse', '--verify', '-q', '@{upstream}'])).exitCode === 0 };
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

	private exec(repository: URI, args: readonly string[], timeoutMs = READ_TIMEOUT_MS, token?: CancellationToken, env: Record<string, string> = {}): Promise<IGitExecResult> {
		return runGit(this.git, args, timeoutMs, token, repository.fsPath, MAX_LIST_BYTES, env);
	}

	private async run(repository: URI, args: readonly string[], failure: string, options: IRunOptions = {}): Promise<IGitExecResult> {
		const result = await this.exec(repository, args, options.timeoutMs, options.token, options.env);
		if (result.exitCode !== 0 || result.timedOut) {
			throw failed(explainGitFailure(result, failure, options.reasons, options.server ?? false), gitOwnText(result, options.address ?? ''));
		}
		return result;
	}
}
