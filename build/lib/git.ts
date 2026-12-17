/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import path from 'path';
import fs from 'fs';

/**
 * Returns the sha1 commit version of a repository or undefined in case of failure.
 */
export function getVersion(repo: string): string | undefined {
	let git = path.join(repo, '.git');
	// AnyAgent (CI-181): in a git worktree (or submodule) `.git` is a file `gitdir: <folder>`; HEAD lives in that folder
	// and the branch refs in its common folder (`commondir`).
	let commonGit = git;
	try {
		if (fs.statSync(git).isFile()) {
			const gitdir = /^gitdir: (.*)$/m.exec(fs.readFileSync(git, 'utf8'))?.[1]?.trim();
			if (gitdir) {
				git = path.resolve(repo, gitdir);
				commonGit = git;
				try {
					commonGit = path.resolve(git, fs.readFileSync(path.join(git, 'commondir'), 'utf8').trim());
				} catch {
					// not a worktree: refs are in the same folder
				}
			}
		}
	} catch {
		return undefined;
	}
	const headPath = path.join(git, 'HEAD');
	let head: string;

	try {
		head = fs.readFileSync(headPath, 'utf8').trim();
	} catch (e) {
		return undefined;
	}

	if (/^[0-9a-f]{40}$/i.test(head)) {
		return head;
	}

	const refMatch = /^ref: (.*)$/.exec(head);

	if (!refMatch) {
		return undefined;
	}

	const ref = refMatch[1];
	const refPath = fs.existsSync(path.join(git, ref)) ? path.join(git, ref) : path.join(commonGit, ref);

	try {
		return fs.readFileSync(refPath, 'utf8').trim();
	} catch (e) {
		// noop
	}

	const packedRefsPath = path.join(commonGit, 'packed-refs');
	let refsRaw: string;

	try {
		refsRaw = fs.readFileSync(packedRefsPath, 'utf8').trim();
	} catch (e) {
		return undefined;
	}

	const refsRegex = /^([0-9a-f]{40})\s+(.+)$/gm;
	let refsMatch: RegExpExecArray | null;
	const refs: { [ref: string]: string } = {};

	while (refsMatch = refsRegex.exec(refsRaw)) {
		refs[refsMatch[2]] = refsMatch[1];
	}

	return refs[ref];
}
