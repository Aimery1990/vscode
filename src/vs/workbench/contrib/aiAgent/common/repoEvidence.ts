/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { decodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { ICommitMade, parseGitState } from './runEvidence.js';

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

/** The text of a file in a commit, with the line ends it gets in the folder (undefined: it is not there). */
export async function textInCommit(git: GitRead, commit: string, rel: string): Promise<string | undefined> {
	const r = await git(['cat-file', '--filters', `${commit}:${rel}`]);
	if (r?.exitCode === 0) {
		return r.stdoutTruncated ? `${LARGE_FILE_TEXT}]` : r.stdout;
	}
	// (no answer does not mean that it was not there: a file that counts as new is deleted when the work goes back)
	const there = await entryOf(git, commit, rel);
	return there?.exitCode === 0 && !there.stdout ? undefined : NOT_KNOWN_BEFORE;
}

/** What a commit has at this path, with its mode; nothing in it: nothing is there. */
const entryOf = (git: GitRead, commit: string, rel: string) => git(['--literal-pathspecs', 'ls-tree', '-z', commit, '--', rel]);

/**
 * Of these files of a repository, the ones of which nobody can say what they were before a command, though git listed none of
 * them as changed: a program makes what lies in the folder (nbstripout takes the results out of a notebook before the
 * commit, Git LFS keeps only a pointer there), or it has another encoding there.
 */
export async function otherInFolder(git: GitRead, files: readonly string[]): Promise<ReadonlySet<string>> {
	const other = new Set<string>();
	for (let i = 0; i < files.length; i += 200) {
		const some = files.slice(i, i + 200);
		const attributes = await git(['check-attr', '-z', 'filter', 'working-tree-encoding', 'ident', '--', ...some]);
		if (attributes?.exitCode !== 0 || attributes.stdoutTruncated) {
			some.forEach(f => other.add(f));
			continue;
		}
		const words = attributes.stdout.split('\0');
		for (let w = 0; w + 2 < words.length; w += 3) {
			if (!/^(?:unspecified|unset)$/.test(words[w + 2])) {
				other.add(words[w]);
			}
		}
	}
	return other;
}

/** Runs a line of a shell in the repository; undefined: it could not run. */
export type ShellRead = (script: string) => ReturnType<GitRead>;

const WHOLE = ':whole';

/**
 * AI-36: a file as a commit puts it into the folder, byte by byte: what a program prints arrives here as text, and a picture
 * is none. (Seen in the real program: a test drew a committed picture anew, and it could not go back, because its content
 * before was not known.) Undefined: it is no file there (a link), not all of it could be read, or it is a text of which git
 * may change the line ends: then nobody knows for certain what lay in the folder. (See also otherInFolder.)
 */
export async function bytesInCommit(git: GitRead, shell: ShellRead, commit: string, rel: string): Promise<VSBuffer | undefined> {
	const entry = /^[0-9a-f]{40,64}$/i.test(commit) ? await entryOf(git, commit, rel) : undefined;
	if (entry?.exitCode !== 0 || !entry.stdout.startsWith('100')) {
		return undefined;
	}
	const r = await shell(`{ git cat-file --filters '${`${commit}:${rel}`.replace(/'/g, `'\\''`)}' && printf '${WHOLE}'; } | base64`);
	if (r?.exitCode !== 0 || r.stdoutTruncated) {
		return undefined;
	}
	try {
		const all = decodeBase64(r.stdout.replace(/\s+/g, ''));
		const [bytes, end] = [all.slice(0, Math.max(0, all.byteLength - WHOLE.length)), all.slice(Math.max(0, all.byteLength - WHOLE.length))];
		return end.toString() === WHOLE && !bytes.slice(0, LFS_POINTER.length).equals(VSBuffer.fromString(LFS_POINTER)) && !await mayHaveOtherLineEnds(git, bytes, rel) ? bytes : undefined;
	} catch {
		return undefined;
	}
}

async function mayHaveOtherLineEnds(git: GitRead, bytes: VSBuffer, rel: string): Promise<boolean> {
	if (!bytes.buffer.includes(10)) {
		return false;
	}
	const [, , text = '', , , eol = ''] = (await git(['check-attr', '-z', 'text', 'eol', '--', rel]))?.stdout.split('\0') ?? [];
	if (text === 'unset') {
		return false;
	}
	const isSaid = !/^(?:unspecified|unset|auto)$/.test(text) || !/^(?:unspecified|unset)$/.test(eol);
	// (else git looks at the file itself: one with a zero in it is no text)
	return isSaid || (!bytes.buffer.includes(0) && (text === 'auto' || !/^(?:false|no|off|0)?$/i.test((await git(['config', '--get', 'core.autocrlf']))?.stdout.trim() ?? 'not known')));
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
