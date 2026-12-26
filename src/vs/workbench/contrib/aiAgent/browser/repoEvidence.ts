/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { decodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { ICommitMade, parseGitState } from '../common/runEvidence.js';

/*
 * CI-252: two questions codingToolsService.ts asks git after a command, for CI-251's evidence (common/runEvidence.ts):
 * the text a file had before, and the files of a commit the command made. Only reads.
 */

/** Runs git in the repository; undefined: it could not run. */
export type GitRead = (args: readonly string[]) => Promise<{ readonly exitCode: number; readonly stdout: string; readonly stdoutTruncated?: boolean } | undefined>;

/** Stands for a text of a file that is not known: how it starts. */
export const LARGE_FILE_TEXT = '[large file';
export const NOT_KNOWN_BEFORE = '(its content before the command)';
export const TEXT_NOT_KNOWN: readonly string[] = [LARGE_FILE_TEXT, NOT_KNOWN_BEFORE];

/** So begins what Git LFS keeps in a commit instead of a large file. */
export const LFS_POINTER = 'version https://git-lfs';

/** The text of a file in a commit (undefined: it is not there). */
export async function textInCommit(git: GitRead, commit: string, rel: string): Promise<string | undefined> {
	const r = await git(['show', '--no-textconv', `${commit}:${rel}`]);
	return r?.exitCode === 0 ? r.stdoutTruncated ? `${LARGE_FILE_TEXT}]` : r.stdout : undefined;
}

/** Runs a line of a shell in the repository; undefined: it could not run. */
export type ShellRead = (script: string) => ReturnType<GitRead>;

const WHOLE = ':whole';

/**
 * AI-36: a file as a commit puts it into the folder, byte by byte: what a program prints arrives here as text, and a picture
 * is none. (Seen in the real program: a test drew a committed picture anew, and it could not go back, because its content
 * before was not known.) Undefined: it is not there, not all of it could be read, or a program of its own turns it into what
 * lies in the folder (Git LFS keeps only a pointer in the commit): then nobody knows it for certain.
 */
export async function bytesInCommit(git: GitRead, shell: ShellRead, commit: string, rel: string): Promise<VSBuffer | undefined> {
	const filter = /^[0-9a-f]{40,64}$/i.test(commit) ? await git(['check-attr', '-z', 'filter', '--', rel]) : undefined;
	if (filter?.exitCode !== 0 || !/^(?:unspecified|unset)$/.test(filter.stdout.split('\0').at(2) ?? '')) {
		return undefined;
	}
	const r = await shell(`{ git cat-file --filters '${`${commit}:${rel}`.replace(/'/g, `'\\''`)}' && printf '${WHOLE}'; } | base64`);
	if (r?.exitCode !== 0 || r.stdoutTruncated) {
		return undefined;
	}
	try {
		const all = decodeBase64(r.stdout.replace(/\s+/g, ''));
		const [bytes, end] = [all.slice(0, Math.max(0, all.byteLength - WHOLE.length)), all.slice(Math.max(0, all.byteLength - WHOLE.length))];
		return end.toString() === WHOLE && !bytes.slice(0, LFS_POINTER.length).equals(VSBuffer.fromString(LFS_POINTER)) ? bytes : undefined;
	} catch {
		return undefined;
	}
}

/** The files of the commits that were made since `since` (ms): not of older ones a pull or merge only brought here. */
export async function filesOfNewCommits(git: GitRead, commits: readonly ICommitMade[], since: number): Promise<string[]> {
	const out = new Set<string>();
	for (const { id } of commits) {
		const made = await git(['show', '-s', '--format=%ct', id]);
		if (made?.exitCode === 0 && (Number(made.stdout.trim()) + 1) * 1000 >= since) {
			const list = await git(['diff-tree', '--root', '--no-commit-id', '-r', '-z', '--no-renames', '--name-only', id]);
			(list?.exitCode === 0 ? list.stdout.split('\0').filter(Boolean) : []).forEach(f => out.add(f));
		}
	}
	return [...out];
}

/** Whether two texts are the same but for the line ends (git may store other ones than the file has). */
export function sameText(a: string | undefined, b: string | undefined): boolean {
	return a === b || (a !== undefined && b !== undefined && a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n'));
}

/** CI-259: of these files (real paths), the ones git lists as changed and not committed (`git` runs in a folder of the repository). Undefined: no repository. */
export async function notCommittedFiles(git: GitRead, paths: readonly string[], join: (root: string, rel: string) => string): Promise<string[] | undefined> {
	const root = await git(['rev-parse', '--show-toplevel']);
	const r = root?.exitCode === 0 ? await git(['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false', 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--', ...paths]) : undefined;
	const state = r?.exitCode === 0 ? parseGitState(r.stdout) : undefined;
	return state && [...state.files.keys()].map(rel => join(root!.stdout.replace(/\r?\n$/, ''), rel)).filter(p => paths.includes(p));
}
