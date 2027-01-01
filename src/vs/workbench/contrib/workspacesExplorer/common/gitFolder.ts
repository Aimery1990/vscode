/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { dirname, isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { ILocalGitService } from '../../../../platform/git/common/localGitService.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { checkGitRemote, explainGitFailure, gitInputProblem, gitOwnText, GitReportError, GIT_REMOTE_ENV, IGitLog, publicGitUrl, runGit } from './gitRemote.js';

/** A clone may take long; it is stopped by the dialog's Cancel. */
export const CLONE_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const LOCAL_TIMEOUT_MS = 20_000;
/** The Finder writes this file into a folder it shows; a folder with nothing else counts as empty. */
export const FINDER_FILE = '.DS_Store';

/** The folder name of a new workspace. */
export function workspaceFolderName(name: string): string {
	return name.replace(/[^a-zA-Z0-9_-]/g, '-');
}

/** The folder `git clone` makes for `url`: the name of the repository. */
export function repositoryFolderName(url: string): string {
	const last = url.replace(/[?#].*$/, '').split(/[\\/:]/).filter(Boolean).pop() ?? '';
	const name = last.replace(/\.git$/i, '').replace(/[^\p{L}\p{N}._-]/gu, '-').replace(/^[.-]+/, '');
	return name || 'repository';
}

export type IRepositoryFacts = {
	/** `raw`: git's own text when there is something that it could not read. */
	readonly kind: 'none';
	readonly raw?: string;
} | {
	/** `folder` is a sub-folder; `root` is the folder with the repository. */
	readonly kind: 'inside';
	readonly root: URI;
} | {
	readonly kind: 'root';
	/** undefined: it is on no branch. */
	readonly branch?: string;
	/** The address it is connected to (origin), without passwords. */
	readonly remote?: string;
	/** How many files are changed or new and not committed; undefined: not known. */
	readonly changes?: number;
};

/** What git knows about `folder`. Changes nothing. */
export async function readRepository(git: ILocalGitService, folder: URI, token?: CancellationToken): Promise<IRepositoryFacts> {
	// (no optional locks: a look at a repository must not write its index)
	const run = (...args: string[]) => runGit(git, ['--no-optional-locks', ...args], LOCAL_TIMEOUT_MS, token, folder.fsPath);
	const prefix = await run('rev-parse', '--show-prefix');
	if (prefix.exitCode !== 0) {
		return { kind: 'none', raw: gitOwnText(prefix, '') };
	}
	const below = prefix.stdout.replace(/\r?\n$/, '').split('/').filter(Boolean);
	if (below.length > 0) {
		return { kind: 'inside', root: URI.joinPath(folder, ...below.map(() => '..')) };
	}
	const [head, origin, status] = await Promise.all([run('symbolic-ref', '--short', '-q', 'HEAD'), run('config', '--local', '--get', 'remote.origin.url'), run('status', '--porcelain', '-z')]);
	const remote = origin.exitCode === 0 ? origin.stdout.trim() : '';
	return {
		kind: 'root',
		branch: head.exitCode === 0 ? head.stdout.trim() || undefined : undefined,
		remote: remote ? publicGitUrl(remote) : undefined,
		changes: status.exitCode === 0 ? countGitStatus(status.stdout) : undefined
	};
}

/** The number of entries of `git status --porcelain -z` (a renamed file has its old name as a second part). */
export function countGitStatus(stdout: string): number {
	const parts = stdout.split('\0').filter(Boolean);
	let count = 0;
	for (let i = 0; i < parts.length; i++, count++) {
		if (/^[RC]|^.[RC]/.test(parts[i])) {
			i++;
		}
	}
	return count;
}

/** Nothing is there, or an empty folder: a repository can be downloaded into it. */
export async function isFreeFolder(fileService: IFileService, folder: URI): Promise<boolean> {
	if (!await fileService.exists(folder)) {
		return true;
	}
	const stat = await fileService.resolve(folder);
	return stat.isDirectory && !stat.children?.some(c => c.name !== FINDER_FILE);
}

/** Where a repository is downloaded to: `place` itself when it is empty (or not there), else a folder of its own in it. */
export async function cloneTarget(fileService: IFileService, place: URI, url: string): Promise<URI> {
	return await isFreeFolder(fileService, place) ? place : URI.joinPath(place, repositoryFolderName(url));
}

/** The files a new workspace writes: a repository that has its own ones is never made a workspace (they would be replaced). */
const WORKSPACE_FILES = ['ticket.md', 'README.md', 'instruction.md'];

/** Files of the user in `folder` that a new workspace would replace. */
export async function filesInTheWay(fileService: IFileService, folder: URI): Promise<string[]> {
	const found = await Promise.all(WORKSPACE_FILES.map(name => fileService.exists(URI.joinPath(folder, '.agents', name))));
	return WORKSPACE_FILES.filter((_, i) => found[i]).map(name => `.agents/${name}`);
}

export interface ICloneOptions {
	readonly log?: IGitLog;
	readonly env?: Readonly<Record<string, string>>;
	/** Puts the files there itself (no branch is checked out before). When it fails, the download is undone too. */
	checkOut?(): Promise<void>;
}

/**
 * Downloads the repository at `url` into `folder` (on `branch`), which must not exist or be empty. When it fails it
 * throws a {@link GitReportError} (or a CancellationError), and whatever this call has made is gone again; nothing that
 * was there before is touched.
 */
export async function cloneRepository(fileService: IFileService, git: ILocalGitService, folder: URI, url: string, branch?: string, token?: CancellationToken, options: ICloneOptions = {}): Promise<void> {
	const problem = gitInputProblem(url, branch);
	if (problem) {
		throw new GitReportError({ kind: 'failed', text: problem });
	}
	if (!await isFreeFolder(fileService, folder)) {
		throw new GitReportError({ kind: 'failed', text: `${folder.fsPath} already exists and is not empty. It was not changed. Choose another place for the download.` });
	}
	const path = folder.fsPath;
	const run = async (args: readonly string[], failure: string, cwd?: string, timeoutMs = LOCAL_TIMEOUT_MS) => {
		const result = await runGit(git, args, timeoutMs, token, cwd, undefined, options.env ?? GIT_REMOTE_ENV, options.log);
		if (result.exitCode !== 0 || result.timedOut) {
			throw new GitReportError({ kind: 'failed', text: explainGitFailure(result, failure), raw: gitOwnText(result, url) });
		}
	};

	// Asked first: a wrong address or branch is known before anything is made
	const check = await checkGitRemote(git, url, branch, token, options.log, options.env);
	if (check.kind === 'failed') {
		throw new GitReportError(check);
	}
	const existed = await fileService.exists(folder);
	const missingParents: URI[] = [];
	for (let parent = dirname(folder); !await fileService.exists(parent) && !isEqual(parent, dirname(parent)); parent = dirname(parent)) {
		missingParents.push(parent);
	}
	const finderFile = URI.joinPath(folder, FINDER_FILE);
	let finderContent: VSBuffer | undefined;
	if (existed && await fileService.exists(finderFile)) {
		finderContent = (await fileService.readFile(finderFile)).value;
		await fileService.del(finderFile);
	}
	const undo = async () => {
		if (existed) {
			// it was empty: everything in it now comes from this download
			const { children } = await fileService.resolve(folder).catch(() => ({ children: undefined }));
			for (const child of children ?? []) {
				await removeQuietly(fileService, child.resource);
			}
			if (finderContent) {
				await fileService.writeFile(finderFile, finderContent).catch(() => undefined);
			}
			return;
		}
		await removeQuietly(fileService, folder);
		for (const parent of missingParents) {
			// not recursive: refused when somebody else has put something into it
			await fileService.del(parent, { recursive: false }).catch(() => undefined);
		}
	};
	try {
		await run(['clone', ...(options.log ? ['--progress'] : []), ...(options.checkOut ? ['--no-checkout'] : []), ...(branch && !check.empty ? ['--branch', branch] : []), '--', url, path], 'The repository could not be downloaded.', undefined, CLONE_TIMEOUT_MS);
		if (branch && check.empty) {
			// an empty repository has no branch to check out: the first commit goes to the wanted one
			await run(['symbolic-ref', 'HEAD', `refs/heads/${branch}`], 'The branch could not be set.', path);
		}
		await options.checkOut?.();
	} catch (err) {
		await undo();
		throw err;
	}
}

async function removeQuietly(fileService: IFileService, resource: URI): Promise<void> {
	try {
		if (await fileService.exists(resource)) {
			await fileService.del(resource, { recursive: true, useTrash: false });
		}
	} catch { /* the reason of the failure is more important */ }
}
