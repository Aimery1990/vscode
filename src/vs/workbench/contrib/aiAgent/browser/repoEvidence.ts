/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IFileBeforeAfter } from '../common/fileProgress.js';
import { GIT_STATE_ARGS, IGitState, parseGitState } from '../common/runEvidence.js';

/*
 * CI-252: what changed in the repositories of a run between its first change and now, with the real text before and
 * after, for the review of the finished work: a run may make all its changes with commands. Git and the files say it;
 * CI-251 (common/runEvidence.ts, codingToolsService.ts) says which command changed which file. Only reads: nothing is
 * staged, stored or written. What was changed before the run started is the "before", never a change of the run.
 */

/** Files with more changes than this are named, not compared. */
const MAX_FILES = 200;
const MAX_BEFORE_CHARS = 8 * 1024 * 1024;

export interface IRepoEvidenceHost {
	/** Runs git in a folder; undefined: it could not run. */
	git(args: readonly string[], cwd: string): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stdoutTruncated?: boolean } | undefined>;
	/** The text of a file (undefined: it does not exist). */
	read(path: string): Promise<string | undefined>;
	join(root: string, rel: string): string;
	/** A path inside the repository that must not be read (a protected location). */
	isProtected(root: string, rel: string): Promise<boolean>;
}

interface IRepoStart {
	readonly root: string;
	readonly state: IGitState;
	/** The text of the files that differed from the commit already. */
	readonly texts: ReadonlyMap<string, string | undefined>;
}

export interface IRepoSnapshot {
	/** When it was taken (ms). */
	readonly at: number;
	readonly repos: readonly IRepoStart[];
}

export interface IRepoChanges {
	readonly files: readonly IFileBeforeAfter[];
	/** The files of each commit asked for that was made after the snapshot (not of an older one that was only fetched). */
	readonly commits: ReadonlyMap<string, readonly string[]>;
	/** Changed too, but too many to compare. */
	readonly more: number;
}

async function gitState(host: IRepoEvidenceHost, root: string): Promise<IGitState | undefined> {
	const r = await host.git(GIT_STATE_ARGS, root);
	return r?.exitCode === 0 && !r.stdoutTruncated ? parseGitState(r.stdout) : undefined;
}

export async function takeRepoSnapshot(host: IRepoEvidenceHost, roots: readonly string[]): Promise<IRepoSnapshot> {
	const at = Date.now();
	const repos: IRepoStart[] = [];
	let left = MAX_BEFORE_CHARS;
	for (const root of roots) {
		const state = await gitState(host, root);
		if (!state) {
			continue;
		}
		const texts = new Map<string, string | undefined>();
		for (const rel of state.files.keys()) {
			if (texts.size >= MAX_FILES || left <= 0) {
				break;
			}
			if (!await host.isProtected(root, rel)) {
				const text = await host.read(host.join(root, rel));
				texts.set(rel, text);
				left -= text?.length ?? 0;
			}
		}
		repos.push({ root, state, texts });
	}
	return { at, repos };
}

const sameText = (a: string | undefined, b: string | undefined) => a === b || (a !== undefined && b !== undefined && a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n'));
const names = (out: string) => out.split('\0').filter(Boolean);

export async function repoChangesSince(host: IRepoEvidenceHost, start: IRepoSnapshot, commits: readonly string[]): Promise<IRepoChanges> {
	const files: IFileBeforeAfter[] = [];
	const ofCommit = new Map<string, string[]>();
	let more = 0;
	for (const { root, state, texts } of start.repos) {
		const now = await gitState(host, root);
		if (!now) {
			continue;
		}
		const rels = new Set([...now.files.keys(), ...state.files.keys()]);
		if (now.head !== state.head) {
			const r = await host.git(['diff-tree', '-r', '-z', '--no-renames', '--name-only', state.head, now.head], root);
			names(r?.exitCode === 0 ? r.stdout : '').forEach(n => rels.add(n));
			for (const id of commits) {
				const made = await host.git(['show', '-s', '--format=%ct', id], root);
				if (made?.exitCode !== 0 || (Number(made.stdout.trim()) + 1) * 1000 < start.at) {
					continue;
				}
				const list = await host.git(['diff-tree', '--root', '--no-commit-id', '-r', '-z', '--no-renames', '--name-only', id], root);
				if (list?.exitCode === 0) {
					ofCommit.set(id, names(list.stdout).map(rel => host.join(root, rel)));
				}
			}
		}
		for (const rel of rels) {
			// a file that was changed before and whose text was not kept: not known what the run did to it
			if ((state.files.has(rel) && !texts.has(rel)) || await host.isProtected(root, rel)) {
				continue;
			}
			if (files.length >= MAX_FILES) {
				more++;
				continue;
			}
			const path = host.join(root, rel);
			let before = texts.get(rel);
			if (!texts.has(rel)) {
				const old = await host.git(['show', '--no-textconv', `${state.head}:${rel}`], root);
				before = old?.exitCode === 0 ? old.stdoutTruncated ? '[large file]' : old.stdout : undefined;
			}
			const after = await host.read(path);
			if (!sameText(before, after)) {
				files.push({ path, ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) });
			}
		}
	}
	return { files, commits: ofCommit, more };
}
