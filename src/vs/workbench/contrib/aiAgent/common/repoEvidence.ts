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
/** Stands for the text of what is there and cannot be read as a file: a folder, or a link that leads to one. */
export const NO_FILE_TEXT = '[no file that can be read]';
export const TEXT_NOT_KNOWN: readonly string[] = [LARGE_FILE_TEXT, NOT_KNOWN_BEFORE, NO_FILE_TEXT];

/** So begins what Git LFS keeps in a commit instead of a large file. */
export const LFS_POINTER = 'version https://git-lfs';

/** What a commit has at a path. `unknown`: git gave no answer. */
export type InCommit = 'file' | 'program' | 'link' | 'folder' | 'repository' | 'unknown';
const MODES: Readonly<Record<string, InCommit>> = { '100644': 'file', '100664': 'file', '100755': 'program', '120000': 'link', '040000': 'folder', '160000': 'repository' };

/** So many files are asked for with one question. */
const SOME = 200;
const inParts = <T>(list: readonly T[]) => Array.from({ length: Math.ceil(list.length / SOME) }, (_, i) => list.slice(i * SOME, (i + 1) * SOME));

/**
 * What a commit has at these paths; one that is not among them has nothing there. (What git says of a file after a command
 * does not tell whether it was there before: after a merge with a conflict, `git reset` or `git rm --cached` it calls a
 * file "added" or "untracked" that lay in the folder all the time. And a file that counts as new is deleted when the work
 * goes back.)
 */
export async function entriesInCommit(git: GitRead, commit: string, files: readonly string[]): Promise<ReadonlyMap<string, InCommit>> {
	const out = new Map<string, InCommit>();
	for (const some of inParts(files)) {
		const r = await git(['--literal-pathspecs', 'ls-tree', '-z', commit, '--', ...some]);
		if (r?.exitCode !== 0 || r.stdoutTruncated) {
			some.forEach(f => out.set(f, 'unknown'));
			continue;
		}
		for (const entry of r.stdout.split('\0').filter(Boolean)) {
			out.set(entry.slice(entry.indexOf('\t') + 1), MODES[entry.slice(0, 6)] ?? 'unknown');
		}
	}
	return out;
}

/** What git does with a file between a commit and the folder. */
export interface IFormsInFolder {
	/**
	 * Nobody can say what lay in the folder, though git listed them as not changed: a program makes it (nbstripout takes the
	 * results out of a notebook before the commit, Git LFS keeps only a pointer there), or it has another encoding there.
	 */
	readonly other: ReadonlySet<string>;
	/** Its line ends in the folder can be others than in the commit: git changes those of every such file, or only of what it takes for a text. */
	readonly lines: ReadonlyMap<string, 'all' | 'texts'>;
}

export async function formsInFolder(git: GitRead, files: readonly string[]): Promise<IFormsInFolder> {
	const other = new Set<string>();
	const lines = new Map<string, 'all' | 'texts'>();
	const isSet = (value: string) => !/^(?:unspecified|unset)$/.test(value);
	const plain: string[] = [];
	for (const some of inParts(files)) {
		const r = await git(['check-attr', '-z', 'filter', 'working-tree-encoding', 'ident', 'text', 'eol', 'crlf', '--', ...some]);
		const words = r?.exitCode === 0 && !r.stdoutTruncated ? r.stdout.split('\0') : [];
		const said = new Map<string, Record<string, string>>();
		for (let w = 0; w + 2 < words.length; w += 3) {
			said.set(words[w], { ...said.get(words[w]), [words[w + 1]]: words[w + 2] });
		}
		for (const f of some) {
			const { filter, ident, text, eol, crlf, 'working-tree-encoding': encoding } = said.get(f) ?? {};
			// ("crlf" is the older name of "text": git asks for it when that says nothing)
			const isText = text === 'unspecified' ? crlf : text;
			if (!isText || [filter, ident, encoding].some(v => isSet(v ?? ''))) {
				other.add(f);
			} else if (isText === 'unset') {
				continue;
			} else if (isText !== 'unspecified' || isSet(eol ?? '')) {
				lines.set(f, isText === 'auto' ? 'texts' : 'all');
			} else {
				plain.push(f);
			}
		}
	}
	const auto = plain.length ? await git(['config', '--type=bool', '--get', 'core.autocrlf']) : undefined;
	// (not set: git answers with the exit code 1. "input" is no yes or no: another code)
	if (plain.length && auto?.exitCode !== 1 && !(auto?.exitCode === 0 && auto.stdout.trim() === 'false')) {
		plain.forEach(f => lines.set(f, 'texts'));
	}
	return { other, lines };
}

/**
 * Which of these files git would not list if nobody had added them: such a file can have been there before a command,
 * though git said nothing of it. (Seen in a replay: "git add -f" brought the user's own settings into the list, they counted
 * as made by the command, and going back deleted them.) Without a clear answer: all.
 */
export async function ignoredByRules(git: GitRead, files: readonly string[]): Promise<ReadonlySet<string>> {
	const out = new Set<string>();
	for (const some of inParts(files)) {
		// ("./": a name may begin with ":")
		const r = await git(['-c', 'core.quotePath=false', 'check-ignore', '--no-index', '--', ...some.map(f => `./${f}`)]);
		const said = r?.exitCode === 0 && !r.stdoutTruncated ? new Set(r.stdout.split('\n')) : r?.exitCode === 1 ? new Set<string>() : undefined;
		// (a name git prints in quotes is not looked for)
		some.filter(f => !said || said.has(`./${f}`) || (said.size > 0 && /["\\\x00-\x1f]/.test(f))).forEach(f => out.add(f));
	}
	return out;
}

/** What is known of a file as it lay in the folder before a command. */
export interface IAsInFolder {
	/** So many bytes git found there when it looked at it last. Undefined or 0: nobody knows. */
	readonly size?: number;
	/** IFormsInFolder.lines */
	readonly lines?: 'all' | 'texts';
}

/** How many bytes these files had in the folder when git looked at them last. (Of one git lists as not changed that is still so.) */
export async function sizesInIndex(git: GitRead, files: readonly string[]): Promise<ReadonlyMap<string, number>> {
	const out = new Map<string, number>();
	for (const some of inParts(files)) {
		const r = await git(['--literal-pathspecs', 'ls-files', '-z', '--debug', '--', ...some]);
		for (const [, name, size] of r?.exitCode === 0 && !r.stdoutTruncated ? r.stdout.matchAll(/([^\0]+)\0(?:  [^\n\0]*\n)*?  size: (\d+)[^\n\0]*\n/g) : []) {
			out.set(name, Number(size));
		}
	}
	return out;
}

/**
 * The text of a file in a commit as it lay in the folder; undefined: it is not there. Git lists a file as not changed although
 * its settings are others than when it put the file there. So what the commit has only counts when it has as many bytes as the
 * file had; its line ends are tried in both ways. (Without a size, what git does with such a file today has to be enough.)
 */
export async function textInCommit(git: GitRead, commit: string, rel: string, { size, lines }: IAsInFolder = {}): Promise<string | undefined> {
	const r = await git(['cat-file', 'blob', `${commit}:${rel}`]);
	if (r?.exitCode !== 0) {
		// (no answer does not mean that it was not there)
		return (await entriesInCommit(git, commit, [rel])).size ? NOT_KNOWN_BEFORE : undefined;
	}
	const text = r.stdout;
	if (r.stdoutTruncated) {
		return `${LARGE_FILE_TEXT}]`;
	}
	if (text.includes('\uFFFD')) {
		// (this is not all it has, and nobody writes it back: see bytesInCommit)
		return text;
	}
	if (size) {
		const lf = text.replace(/\r\n/g, '\n');
		return [text, lf, lf.replace(/\n/g, '\r\n')].find(t => VSBuffer.fromString(t).byteLength === size) ?? NOT_KNOWN_BEFORE;
	}
	return !lines || !text.includes('\n') || (lines === 'texts' && text.includes('\0')) ? text : NOT_KNOWN_BEFORE;
}

/** Runs a line of a shell in the repository; undefined: it could not run. */
export type ShellRead = (script: string) => ReturnType<GitRead>;

const WHOLE = ':whole';

/**
 * AI-36: a file as a commit puts it into the folder, byte by byte: what a program prints arrives here as text, and a picture
 * is none. (Seen in the real program: a test drew a committed picture anew, and it could not go back, because its content
 * before was not known.) Undefined: it is no file there (a link), not all of it could be read, or it had another size or
 * perhaps other line ends in the folder: then nobody knows for certain what lay there. (See also formsInFolder.)
 */
export async function bytesInCommit(git: GitRead, shell: ShellRead, commit: string, rel: string, { size, lines }: IAsInFolder = {}): Promise<VSBuffer | undefined> {
	const entry = /^[0-9a-f]{40,64}$/i.test(commit) ? (await entriesInCommit(git, commit, [rel])).get(rel) : undefined;
	if (entry !== 'file' && entry !== 'program') {
		return undefined;
	}
	const r = await shell(`{ git cat-file blob '${`${commit}:${rel}`.replace(/'/g, `'\\''`)}' && printf '${WHOLE}'; } | base64`);
	if (r?.exitCode !== 0 || r.stdoutTruncated) {
		return undefined;
	}
	try {
		const all = decodeBase64(r.stdout.replace(/\s+/g, ''));
		const [bytes, end] = [all.slice(0, Math.max(0, all.byteLength - WHOLE.length)), all.slice(Math.max(0, all.byteLength - WHOLE.length))];
		return end.toString() === WHOLE && !bytes.slice(0, LFS_POINTER.length).equals(VSBuffer.fromString(LFS_POINTER))
			// (one with a zero in it is no text for git, unless a rule says that it is one)
			&& (size ? bytes.byteLength === size : !lines || !bytes.buffer.includes(10) || (lines === 'texts' && bytes.buffer.includes(0))) ? bytes : undefined;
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

/** CI-259: of these files (real paths), the ones git lists as changed and not committed (`git` runs in a folder of the repository). Undefined: no repository. */
export async function notCommittedFiles(git: GitRead, paths: readonly string[], join: (root: string, rel: string) => string): Promise<string[] | undefined> {
	const root = await git(['rev-parse', '--show-toplevel']);
	const r = root?.exitCode === 0 ? await git(['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false', 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--', ...paths]) : undefined;
	const state = r?.exitCode === 0 ? parseGitState(r.stdout) : undefined;
	return state && [...state.files.keys()].map(rel => join(root!.stdout.replace(/\r?\n$/, ''), rel)).filter(p => paths.includes(p));
}
