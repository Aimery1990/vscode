/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { posix } from '../../../../base/common/path.js';
import { IGitLockLeft } from '../../../../platform/git/common/localGitService.js';
import { classifyCommand } from './commandKind.js';

/*
 * CI-281 (ANYAG-1115): a git command that wants to change the records of a repository (its `.git`), in everyday words:
 * what it does and which repository, never git's internal files.
 */

export interface IGitRecords {
	/** The folder git keeps the records in: "/a/b/.git", "/a/b/.git/modules/lib". */
	readonly folder: string;
	/** "the repository /a/b" */
	readonly repository: string;
}

/** The records a file of a repository belongs to: the innermost folder at or below `.git` with `HEAD` and `objects`. */
export async function gitRecordsOf(file: string, exists: (path: string) => Promise<boolean>): Promise<IGitRecords | undefined> {
	const at = file.toLowerCase().indexOf('/.git/');
	if (at < 1) {
		return undefined;
	}
	const top = file.slice(0, at + '/.git'.length);
	for (let dir = posix.dirname(file); dir.length >= top.length; dir = posix.dirname(dir)) {
		if (await exists(`${dir}/HEAD`) && await exists(`${dir}/objects`)) {
			const part = /^\/modules\/(.+)$/.exec(dir.slice(top.length))?.[1].replace(/\/modules\//g, '/');
			const repo = file.slice(0, at);
			return { folder: dir, repository: part ? `the part "${part}" (a submodule) of the repository ${repo}` : `the repository ${repo}` };
		}
	}
	return undefined;
}

const WORDS: Readonly<Record<string, string>> = {
	commit: 'save code changes', add: 'mark changes for the next save', stage: 'mark changes for the next save', checkout: 'switch to other code or take back changes', switch: 'switch to another branch',
	restore: 'take back changes', reset: 'take back saved or marked changes', merge: 'bring two lines of code together', rebase: 'put saved changes onto newer code', 'cherry-pick': 'copy a saved change to this branch', revert: 'undo a saved change',
	pull: 'get the newest code and bring it in', fetch: 'get the newest code', push: 'send saved changes to the git server', stash: 'put changes aside', tag: 'name a version', branch: 'make or change a branch',
	worktree: 'make or remove a second folder of the code', rm: 'remove files', mv: 'move files', gc: 'tidy up the git records', am: 'bring in changes from a file', submodule: 'change the parts (submodules)'
};
const ONLY_LOOK = new Set(['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'ls-tree', 'blame', 'describe', 'grep', 'cat-file', 'shortlog', 'whatchanged']);

/** The git command of one part of a line ("commit" of "git -C /a commit"). */
function gitCommandOf(words: readonly string[]): string | undefined {
	const at = words.findIndex(w => /(^|\/)git$/.test(w));
	for (let i = at + 1; at >= 0 && i < words.length; i++) {
		if (['-C', '-c', '--git-dir', '--work-tree', '--namespace'].includes(words[i])) {
			i++;
		} else if (!words[i].startsWith('-')) {
			return /^[a-z-]+$/.test(words[i]) ? words[i] : undefined;
		}
	}
	return undefined;
}

/** What the git commands of a line do: "save code changes (git commit)". */
export function gitWords(text: string): string {
	const subs = [...new Set(classifyCommand(text).segments.map(s => gitCommandOf(s.words.map(w => w.v))).filter((s): s is string => !!s))];
	const change = subs.filter(s => !ONLY_LOOK.has(s) && !(['add', 'stage'].includes(s) && subs.includes('commit')));
	const words = change.slice(0, 3).map(s => WORDS[s] ? `${WORDS[s]} (git ${s})` : `change the git records (git ${s})`);
	return words.length ? words.join(' and ') : 'change the git records';
}

/** What the AI (and, in a request, the user) should know of locks a stopped git command left. */
export function lockWords(locks: readonly IGitLockLeft[]): string {
	const gone = locks.filter(l => l.removed).map(l => l.path);
	const left = locks.filter(l => !l.removed).map(l => l.path);
	return [
		gone.length ? `Git was stopped while it held its lock file (${gone.join(', ')}). AnyAgent removed that file, because this command had made it, so the next git command can run.` : '',
		left.length ? `A git lock file is still there: ${left.join(', ')}. AnyAgent did not delete it, because it is not certain that this command made it and that no program uses it. Until it is gone, git commands in that repository can fail. When no other git program runs there, the user can delete this file.` : ''
	].filter(Boolean).join(' ');
}
