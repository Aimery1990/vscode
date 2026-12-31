/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { dirname, isEqual, isEqualOrParent, relativePath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IGitExecResult, ILocalGitService } from '../../../../platform/git/common/localGitService.js';
import { ITicketRunActivityService } from '../../workflowsManager/common/ticketRunActivity.js';
import { countGitStatus } from './gitFolder.js';
import { explainGitFailure, gitOwnText, GitReportError, publicGitUrl, runGit } from './gitRemote.js';
import { IGitChange, IGitChanges, IGitUnpushed, IWorkspaceGitService } from './workspaceGit.js';

const READ_TIMEOUT_MS = 60_000;
/** Hooks of the repository (checks, tests) run within a commit and a push. */
const WRITE_TIMEOUT_MS = 30 * 60_000;
const MAX_LIST_BYTES = 32 * 1024 * 1024;

/** Files AnyAgent makes for itself and can make again: written into `.git/info/exclude`, never into the user's `.gitignore`. */
const OWN_TEMPORARY_FILES = ['/.anyagent/index/', '**/.agents/cache/', '**/.agents/**/*.tmp', '**/.agents/ai_agent_runs/*.progress.json'];
const EXCLUDE_TITLE = '# AnyAgent: caches and temporary files';

const COMMIT_REASONS: readonly (readonly [RegExp, string])[] = [
	[/tell me who you are|unable to auto-detect email|empty ident name/i, 'Git does not know your name and e-mail yet. Set them once in a terminal: git config --global user.name "Your Name" and git config --global user.email "you@example.com".'],
	[/index\.lock/i, 'Another Git program is working in this repository. Try again when it is done.'],
	[/during a merge|during a cherry-pick|unmerged files|fix conflicts/i, 'A merge is not finished in this repository. Finish it first, then commit.'],
	[/failed to sign|gpg failed/i, 'The commit could not be signed, and your Git settings ask for a signature.'],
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

const failed = (text: string, raw?: string) => new GitReportError({ kind: 'failed', text, raw });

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

	async getChanges(repository: URI, item: URI): Promise<IGitChanges> {
		await this.leaveOutTemporaryFiles(repository);
		const paths = this.pathsOf(repository, item);
		const [branch, status] = [await this.branchOf(repository), await this.run(repository, ['--no-optional-locks', 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--', ...paths], 'The changes could not be read.')];
		const files: IGitChange[] = [];
		const otherRepositories: string[] = [];
		for (const entry of status.stdout.split('\0').filter(Boolean)) {
			const state = entry.slice(0, 2), path = entry.slice(3);
			if (path.endsWith('/')) {
				otherRepositories.push(path.slice(0, -1)); // (single files are listed: a folder here has a .git of its own)
			} else {
				files.push({ path, kind: state === '??' || state.includes('A') ? 'new' : state.includes('D') ? 'deleted' : 'changed' });
			}
		}
		const ignored = files.length === 0 && !isEqual(repository, item) && (await this.exec(repository, ['check-ignore', '-q', '--', relativePath(repository, item) ?? ''])).exitCode === 0;
		return { branch, files, otherRepositories, ...(ignored ? { ignored } : {}) };
	}

	async commit(repository: URI, item: URI, message: string, token?: CancellationToken): Promise<{ readonly id: string; readonly files: number }> {
		if (!message.trim()) {
			throw failed('Write a message for the commit.');
		}
		const { files, otherRepositories } = await this.getChanges(repository, item);
		if (files.length === 0) {
			throw failed('There is nothing to commit here.');
		}
		const paths = [...this.pathsOf(repository, item), ...otherRepositories.map(p => `:(top,exclude,literal)${p}`)];
		const untracked = (await this.run(repository, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...paths], 'The new files could not be read.')).stdout.length > 0;
		// `commit --only` takes the files as they are now and leaves everything else that is staged alone; it needs to know the new ones
		const before = untracked ? await this.run(repository, ['ls-files', '-z', '--', ...paths], 'The files could not be read.') : undefined;
		try {
			if (untracked) {
				await this.run(repository, ['add', '--intent-to-add', '--', ...paths], 'The new files could not be added.', { token });
			}
			await this.run(repository, ['commit', '--quiet', '--only', '-m', message.trim(), '--', ...paths], 'The commit was not made.', { token, reasons: COMMIT_REASONS, timeoutMs: WRITE_TIMEOUT_MS });
		} catch (err) {
			if (before) {
				await this.forgetNewFiles(repository, paths, new Set(before.stdout.split('\0')));
			}
			throw err;
		}
		const id = (await this.run(repository, ['rev-parse', '--short', 'HEAD'], 'The commit could not be read.')).stdout.trim();
		return { id, files: files.length };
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

	/** A commit that failed: the new files are unknown to git again, as before; what the user had staged stays. */
	private async forgetNewFiles(repository: URI, paths: readonly string[], known: ReadonlySet<string>): Promise<void> {
		const now = (await this.exec(repository, ['ls-files', '-z', '--', ...paths])).stdout.split('\0').filter(p => p && !known.has(p));
		for (let i = 0; i < now.length; i += 200) {
			await this.exec(repository, ['rm', '--cached', '--quiet', '--force', '--', ...now.slice(i, i + 200).map(p => `:(top,literal)${p}`)]);
		}
	}

	private async leaveOutTemporaryFiles(repository: URI): Promise<void> {
		const path = (await this.exec(repository, ['rev-parse', '--git-path', 'info/exclude'])).stdout.trim();
		if (!path) {
			return;
		}
		const file = path.startsWith('/') || /^[A-Za-z]:/.test(path) ? URI.file(path) : URI.joinPath(repository, path);
		const text = await this.fileService.exists(file) ? (await this.fileService.readFile(file)).value.toString() : '';
		const missing = OWN_TEMPORARY_FILES.filter(line => !text.split(/\r?\n/).includes(line));
		if (missing.length > 0) {
			await this.fileService.writeFile(file, VSBuffer.fromString(`${text}${text && !text.endsWith('\n') ? '\n' : ''}${text.includes(EXCLUDE_TITLE) ? '' : `${EXCLUDE_TITLE}\n`}${missing.join('\n')}\n`));
		}
	}

	private exec(repository: URI, args: readonly string[], timeoutMs = READ_TIMEOUT_MS, token?: CancellationToken): Promise<IGitExecResult> {
		return runGit(this.git, args, timeoutMs, token, repository.fsPath, MAX_LIST_BYTES, {});
	}

	private async run(repository: URI, args: readonly string[], failure: string, options: { token?: CancellationToken; reasons?: readonly (readonly [RegExp, string])[]; server?: boolean; timeoutMs?: number; address?: string } = {}): Promise<IGitExecResult> {
		const result = await this.exec(repository, args, options.timeoutMs, options.token);
		if (result.exitCode !== 0 || result.timedOut) {
			throw failed(explainGitFailure(result, failure, options.reasons, options.server ?? false), gitOwnText(result, options.address ?? ''));
		}
		return result;
	}
}
