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
	/** Its top folder: "/a/b". */
	readonly top: string;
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
			return { folder: dir, repository: part ? `the part "${part}" (a submodule) of the repository ${repo}` : `the repository ${repo}`, top: repo };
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

/** The git command of one part of a line ("commit" of "git -C /a commit") and what follows it. */
function gitCommandOf(words: readonly string[]): { readonly sub: string; readonly rest: readonly string[] } | undefined {
	const at = words.findIndex(w => /(^|\/)git$/.test(w));
	for (let i = at + 1; at >= 0 && i < words.length; i++) {
		if (['-C', '-c', '--git-dir', '--work-tree', '--namespace'].includes(words[i])) {
			i++;
		} else if (!words[i].startsWith('-')) {
			return /^[a-z-]+$/.test(words[i]) ? { sub: words[i], rest: words.slice(i + 1) } : undefined;
		}
	}
	return undefined;
}

const gitCommandsOf = (text: string) => classifyCommand(text).segments.flatMap(s => gitCommandOf(s.words.map(w => w.v)) ?? []);

/** The files a line adds to what is saved, for people: "Adds these files: a.md, b.md, c.md and 2 more."; '' when it names none. */
export function gitFilesWords(text: string): string {
	const files = new Set<string>();
	let all = false;
	for (const { sub, rest } of gitCommandsOf(text)) {
		if (sub === 'commit') {
			all ||= rest.some(w => w === '--all' || /^-[a-z]*a[a-z]*$/.test(w) && !/^-[a-z]*[mFCc][a-z]*a/.test(w));
		} else if (sub === 'add' || sub === 'stage') {
			const names = rest.filter((w, i) => !w.startsWith('-') || rest.slice(0, i).includes('--'));
			all ||= names.includes('.') || rest.some(w => ['-A', '--all', '-u', '--update'].includes(w));
			names.forEach(n => files.add(n));
		}
	}
	if (all) {
		return 'Adds all changed files.';
	}
	const named = [...files];
	const more = named.length - 3;
	return named.length ? `Adds ${named.length === 1 ? 'this file' : 'these files'}: ${named.slice(0, 3).join(', ')}${more > 0 ? ` and ${more} more` : ''}.` : '';
}

/** What the git commands of a line do: "save code changes (git commit)". */
export function gitWords(text: string): string {
	const subs = [...new Set(gitCommandsOf(text).map(c => c.sub))];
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
