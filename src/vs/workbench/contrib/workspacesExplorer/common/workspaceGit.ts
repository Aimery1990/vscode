/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

export const IWorkspaceGitService = createDecorator<IWorkspaceGitService>('workspaceGitService');

export type GitChangeKind = 'new' | 'changed' | 'deleted';

export interface IGitChange {
	/** Relative to the repository. */
	readonly path: string;
	readonly kind: GitChangeKind;
	/** Add was used on it (it is staged): the change as it was then. undefined: not added. */
	readonly added?: GitChangeKind;
	/** It was changed again after Add: a commit of the added files does not take this later change. */
	readonly changedAfterAdd?: boolean;
}

export interface IGitAdded {
	/** Files that were added now, and files that had been added before and are the same since. */
	readonly files: number;
	readonly before: number;
	readonly otherRepositories: readonly string[];
	readonly ignored?: boolean;
}

export interface IGitChanges {
	readonly branch?: string;
	readonly files: readonly IGitChange[];
	/** Folders in it that are repositories of their own: they are not committed here. */
	readonly otherRepositories: readonly string[];
	/** Git leaves this file or folder out (`.gitignore`). */
	readonly ignored?: boolean;
}

export interface IGitUnpushed {
	readonly branch: string;
	readonly remote: string;
	/** The address of `remote`, without passwords. */
	readonly address?: string;
	/** The server does not know this branch yet; the push connects both. */
	readonly newBranch: boolean;
	/** How many commits the server does not have, and the first lines of the newest ones. */
	readonly count: number;
	readonly subjects: readonly string[];
	/** Files that are changed and not committed (they are not pushed); undefined: not known. */
	readonly uncommitted?: number;
}

/**
 * CI-324, CI-325: Add, Commit, Push and Pull for a workspace, without any dialog, so that menus and (later) AI tools use the same. Every
 * method that does not work throws a `GitReportError`: one plain sentence and git's own text, without passwords.
 */
export interface IWorkspaceGitService {
	readonly _serviceBrand: undefined;

	/** The repository `item` (a ticket, a folder, a file) belongs to, not outside `workspace`; undefined: none. */
	findRepository(item: URI, workspace: URI): Promise<URI | undefined>;
	/** What is not committed yet; {@link commit} takes the added files, or all of them when none is added. Changes nothing. */
	getChanges(repository: URI, item: URI): Promise<IGitChanges>;
	/** Adds (stages) every change below `item` (or this file), new and deleted files too, and nothing else. */
	add(repository: URI, item: URI, token?: CancellationToken): Promise<IGitAdded>;
	/**
	 * Commits below `item` (or this file) only; other staged files stay staged. When files in it were added: those, as they
	 * were when they were added. When none was: every change, new files too.
	 */
	commit(repository: URI, item: URI, message: string, token?: CancellationToken): Promise<{ readonly id: string; readonly files: number }>;
	/** What {@link push} would push. Does not ask the server. */
	getUnpushed(repository: URI): Promise<IGitUnpushed>;
	/** Pushes all commits of the current branch (git cannot push one folder only). Never forces. */
	push(repository: URI, token?: CancellationToken): Promise<void>;
	/** Takes the new commits of the server; only when nothing has to be merged and no ticket of the workspace runs. The number of commits. */
	pull(repository: URI, workspace: URI, token?: CancellationToken): Promise<number>;
}
