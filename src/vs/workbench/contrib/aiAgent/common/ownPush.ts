/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { classifyCommand } from './commandKind.js';

/*
 * CI-284: when a git push nobody answers may run by itself: the branch the repository is on, to a remote that was set up
 * before the run, from a repository in a folder the AI may change. This file holds the pure rules (the command line and
 * what git says about the repository); ownPushCheck.ts asks git. A push that does not fit exactly is not allowed.
 */

/** A push line that can be judged. */
export interface IPushLine {
	/** Where git runs, step by step from the folder of the command (cd, git -C). */
	readonly folders: readonly string[];
	readonly remote?: string;
	/** The branch it names (`HEAD`: the one it is on). */
	readonly branch?: string;
}

/** What git says about a repository. */
export interface IRepoFacts {
	/** Its real folder; `.git` is a real folder in it (no worktree, no submodule). */
	readonly root: string;
	/** The branch it is on. */
	readonly branch: string | undefined;
	/** All settings that count here, from every file, in git's order. */
	readonly config: readonly (readonly [key: string, value: string])[];
	/** The text of the program git runs before a push ("" : none). */
	readonly hook: string;
}

const PLAIN = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/;
const PUSH_FLAGS = new Set(['-u', '--set-upstream', '-v', '--verbose', '-q', '--quiet', '--progress', '--no-progress', '--porcelain']);
/** What may stand before the push (a commit could run hooks that change where it goes), and what after it. */
const BEFORE = new Set(['echo', 'pwd', 'ls']);
const AFTER = new Set([...BEFORE, 'head', 'tail', 'cat', 'grep', 'wc']);
const GIT_AFTER = new Set(['status', 'log', 'rev-parse']);

/** (`..` behind a link leads to another place for git than for the shell) */
const isPlainFolder = (f: string) => !!f && !f.split('/').includes('..');

/** The parts of a push line; undefined: it has something that is not certain. */
export function pushLineOf(command: string): IPushLine | undefined {
	const line = command.trim();
	// nothing that is computed when it runs, no other shell syntax than && ; | and 2>&1
	if (!line || line.length > 4000 || /[`$\\{}()<>!*?~#]/.test(line.replace(/\s2>&1(?=\s|$)/g, ' ')) || /[\r\n]/.test(line) || /(?:^|[^&])&(?!&)/.test(line.replace(/\s2>&1(?=\s|$)/g, ' '))) {
		return undefined;
	}
	const c = classifyCommand(line);
	if (c.kind !== 'high' || !c.push || c.risks.length !== 1 || c.redirected || !c.segments.length) {
		return undefined;
	}
	const folders: string[] = [];
	let found: IPushLine | undefined;
	for (const [k, s] of c.segments.entries()) {
		const words = s.words.map(w => w.v);
		// (a part that fails before the push must stop the line: it would push from another folder)
		if (s.toFile || s.words.some(w => w.dyn) || (!found && k > 0 && line.slice(c.segments[k - 1].end, s.words[0].s).trim() !== '&&')) {
			return undefined;
		}
		if (words[0] === 'cd') {
			if (found || words.length !== 2 || words[1].startsWith('-') || !isPlainFolder(words[1])) {
				return undefined;
			}
			folders.push(words[1]);
			continue;
		}
		if (words[0] !== 'git') {
			if (!(found ? AFTER : BEFORE).has(words[0])) {
				return undefined;
			}
			continue;
		}
		let i = 1;
		const at: string[] = [];
		while (words[i] === '-C') {
			at.push(words[i + 1] ?? '');
			i += 2;
		}
		if (found && GIT_AFTER.has(words[i]) && !words.some(w => /^--(?:output|ext-diff)/.test(w))) {
			continue;
		}
		const rest = words.slice(i + 1);
		const named = rest.filter(w => !w.startsWith('-'));
		if (words[i] !== 'push' || found || !at.every(isPlainFolder) || named.length > 2 || !named.every(n => PLAIN.test(n) && !n.includes('..'))
			|| rest.some(w => w.startsWith('-') && !PUSH_FLAGS.has(w))) {
			return undefined;
		}
		found = { folders: [...folders, ...at], ...(named[0] ? { remote: named[0] } : {}), ...(named[1] ? { branch: named[1] } : {}) };
	}
	return found;
}

const isOn = (v: string | undefined) => v !== undefined && /^(?:|true|yes|on|1)$/i.test(v);

/** Settings a run may change without making its push another one (the upstream of the branch is checked on its own). */
const FREE_SETTING = /^(?:branch|user)\./;

/** Whether this push goes only where the repository was set up to push before the run started. */
export function isOwnPush(line: IPushLine, before: IRepoFacts, now: IRepoFacts): boolean {
	const branch = now.branch;
	if (!branch || !PLAIN.test(branch) || before.root !== now.root || before.hook !== now.hook || (line.branch && line.branch !== branch && line.branch !== 'HEAD')) {
		return false;
	}
	const fixed = (f: IRepoFacts) => JSON.stringify(f.config.filter(([k]) => !FREE_SETTING.test(k)));
	if (fixed(before) !== fixed(now)) {
		return false;
	}
	const last = (f: IRepoFacts, key: string) => f.config.filter(([k]) => k === key).at(-1)?.[1];
	const get = (key: string) => last(now, key);
	const remotes = [...new Set(now.config.map(([k]) => /^remote\.(.+)\.url$/.exec(k)?.[1]).filter((n): n is string => !!n))];
	const remote = line.remote ?? get(`branch.${branch}.pushremote`) ?? get('remote.pushdefault') ?? get(`branch.${branch}.remote`) ?? (remotes.length === 1 ? remotes[0] : 'origin');
	const mode = (get('push.default') ?? 'simple').toLowerCase();
	if (!remotes.includes(remote) || !['simple', 'current', 'upstream', 'tracking'].includes(mode)
		|| now.config.some(([k, v]) => k.startsWith('url.') || k === `remote.${remote}.push` || k === `remote.${remote}.vcs` || k === `remote.${remote}.receivepack` || (k === `remote.${remote}.mirror` && isOn(v)))
		|| isOn(get('push.followtags')) || isOn(get('submodule.recurse')) || !['', 'no', 'check', 'false'].includes((get('push.recursesubmodules') ?? '').toLowerCase())) {
		return false;
	}
	if (mode === 'simple' || mode === 'current') {
		return true;
	}
	// it pushes to the upstream: a branch of the same name, or the one it had before the run
	const merges = now.config.filter(([k]) => k === `branch.${branch}.merge`).map(([, v]) => v);
	return merges.length === 1 && (merges[0] === `refs/heads/${branch}` || (merges[0] === last(before, `branch.${branch}.merge`) && last(before, `branch.${branch}.remote`) === get(`branch.${branch}.remote`)));
}

/** The settings of `git config --list -z`. Section names and keys are lower case (as git gives them). */
export function parseGitConfig(z: string): [string, string][] {
	return z.split('\0').filter(Boolean).map(e => {
		const n = e.indexOf('\n');
		return n < 0 ? [e, ''] as [string, string] : [e.slice(0, n), e.slice(n + 1)] as [string, string];
	});
}
