/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ICommandClass, classifyCommand } from './commandKind.js';
import { isSameFile, recordChanges } from './fileProgress.js';
import { changeTarget } from './intentPlan.js';

/*
 * CI-251 (ANYAG-1025): what a run really changed, for the check of its answer. A run that edited files with scripts and
 * made commits was told that its commits "were not done": commands counted for nothing, and an edit that failed first and
 * was done by a command later still counted as failed. The evidence is what git and the files show around a command,
 * never the words of the command.
 */

/** A commit a command made. */
export interface ICommitMade {
	/** The short hash. */
	readonly id: string;
	readonly title: string;
}

/** A git repository at one moment: its commit and the files that differ from it (path inside the repository: new or not). */
export interface IGitState {
	readonly head: string;
	/** `was`: not an ordinary file in the commit. */
	readonly files: ReadonlyMap<string, { readonly isNew: boolean; readonly was?: 'link' | 'program' }>;
}

export const GIT_STATE_ARGS: readonly string[] = ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'];
/** The newest entries of git's own log of what moved HEAD. */
export const GIT_HEAD_LOG_ARGS: readonly string[] = ['log', '-g', '-n', '30', '--format=%H%x09%h%x09%gs%x09%s', 'HEAD'];

/** Reads the output of {@link GIT_STATE_ARGS}. */
export function parseGitState(out: string): IGitState | undefined {
	const files = new Map<string, { isNew: boolean; was?: 'link' | 'program' }>();
	let head: string | undefined;
	const parts = out.split('\0');
	for (let i = 0; i < parts.length; i++) {
		const p = parts[i];
		if (p.startsWith('# branch.oid ')) {
			head = p.slice('# branch.oid '.length);
		} else if (p.startsWith('? ')) {
			// (AI-36: of a repository of its own git names the folder, "lib/": without the end nobody finds it in a record by its path)
			files.set(p.slice(2).replace(/\/$/, ''), { isNew: true });
		} else if (/^[12u] /.test(p)) {
			// the path is the last field and may have spaces
			const fields = p[0] === '1' ? 8 : p[0] === '2' ? 9 : 10;
			const words = p.split(' ');
			// (the mode in the commit; an entry with a conflict has others there)
			const was = p[0] === 'u' ? undefined : words[3] === '120000' ? 'link' : words[3] === '100755' ? 'program' : undefined;
			files.set(words.slice(fields).join(' '), { isNew: p[2] === 'A', ...(was ? { was } : {}) });
			const old = p[0] === '2' ? parts[++i] : undefined;
			if (old && !p.slice(2, 4).includes('C') && !files.has(old)) {
				files.set(old, { isNew: false, ...(was ? { was } : {}) });
			}
		}
	}
	return head === undefined ? undefined : { head, files };
}

/** The commits made since HEAD was `before` (oldest first), from {@link GIT_HEAD_LOG_ARGS}: moving to another branch or commit makes none. */
export function newCommits(log: string, before: string): ICommitMade[] {
	const out: ICommitMade[] = [];
	for (const line of log.split('\n')) {
		const [full, id, how, ...title] = line.split('\t');
		if (!id || full === before) {
			break;
		}
		if (/^(?:commit|merge|cherry-pick|revert|am|pull|rebase)\b/.test(how) && !/^rebase.*\((?:start|finish|abort)\)/.test(how)) {
			out.unshift({ id, title: title.join('\t') });
		}
	}
	return out;
}

/** "changed a.ts, b.ts and 2 more; commit 1a2b3c4 "Fix it"" (empty: nothing). */
export function effectText(files: readonly string[], commits: readonly ICommitMade[], gone: readonly string[] = []): string {
	const some = (list: readonly string[]) => `${list.slice(0, 6).join(', ')}${list.length > 6 ? ` and ${list.length - 6} more` : ''}`;
	return [
		...(files.length ? [`changed ${some(files)}`] : []),
		...(gone.length ? [`deleted ${some(gone)} (git ignores that, there is no copy)`] : []),
		...(commits.length ? [some(commits.map(commitName))] : [])
	].join('; ');
}

export function commitName(c: ICommitMade): string {
	return `commit ${c.id} "${c.title.length > 80 ? `${c.title.slice(0, 77)}...` : c.title}"`;
}

/** What the changes and failures of a run say about a sentence of its answer. */
export interface IChangeCalls {
	/** Calls that changed something. */
	readonly succeeded: number;
	/** Calls that failed or were not run, and were not done again since. */
	readonly failed: number;
	/** Commands that worked, but nothing says what they changed (a script that sends something). */
	readonly ran?: number;
	readonly changedNames?: readonly string[];
	readonly failedNames?: readonly string[];
}

export interface IRecordedCall {
	readonly tool: string;
	readonly args: Readonly<Record<string, unknown>>;
	readonly text: string;
	/** It failed or was not run. */
	readonly failed?: boolean;
	/** Its tool only reads. */
	readonly readOnly?: boolean;
	/** The files it changed (paths) and the commits it made. */
	readonly files?: readonly string[];
	readonly commits?: readonly ICommitMade[];
}

interface IOpenFailure {
	/** Any of them succeeding later settles it. */
	readonly keys: readonly string[];
	readonly file?: string;
	readonly name?: string;
	readonly text: string;
}

/** The parts of a command line that do more than read, as "git commit", "npm run". */
function commandKeys(command: string, cls: ICommandClass, windows: boolean): string[] {
	return [...new Set(cls.segments
		.filter(s => s.words.length > 0 && classifyCommand(command.slice(s.words[0].s, s.end), windows).kind !== 'read')
		.map(s => `command:${[s.name, s.words.slice(1).find(w => !w.v.startsWith('-'))?.v ?? ''].join(' ').trim()}`))];
}

const lastPart = (name: string) => name.split(/[\\/]/).pop() ?? name;

/** The evidence of one run (or one Agent Central answer). */
export class RunEvidence {
	private changes = 0;
	private unknown = 0;
	private readonly names = new Set<string>();
	private open: IOpenFailure[] = [];

	constructor(private readonly windows = false) { }

	record(c: IRecordedCall): void {
		const command = typeof c.args.command === 'string' && /run_command$/.test(c.tool) ? c.args.command : undefined;
		const cls = command !== undefined ? classifyCommand(command, this.windows) : undefined;
		if (c.readOnly || cls?.kind === 'read') {
			return;
		}
		const files = c.files ?? [];
		const commits = c.commits ?? [];
		const target = changeTarget(c.tool, c.args);
		const file = target?.startsWith('file:') ? target.slice('file:'.length) : undefined;
		const name = file ? lastPart(file) : target?.slice(target.indexOf(':') + 1);
		const keys = cls ? commandKeys(command!, cls, this.windows) : [target ?? c.tool];
		const exit = cls ? /^\s*"exit_code":\s*(-?\d+)/m.exec(c.text)?.[1] : undefined;
		const effect = files.length + commits.length > 0;
		if (c.failed || (exit !== undefined && exit !== '0' && !effect)) {
			this.open.push({ keys, ...(file ? { file } : {}), ...(name ? { name } : {}), text: `${c.tool}: ${c.failed ? c.text.replace(/\s+/g, ' ').trim().slice(0, 200) || 'failed' : `exit code ${exit}: ${command!.slice(0, 120)}`}` });
			return;
		}
		const own = cls ? [] : recordChanges(c.tool, c.args, c.text).map(f => f.path.replace(/^((?:ticket|template) )?(\S+).*$/, '$2'));
		if (effect || own.length || (!cls && !/"nothing_changed":\s*true/.test(c.text))) {
			this.changes++;
			for (const n of [...files.map(lastPart), ...commits.map(x => x.id), ...own, ...(!cls && name ? [name] : [])]) {
				this.names.add(n);
			}
		} else {
			this.unknown++;
		}
		if (exit !== undefined && exit !== '0') {
			return; // it changed something and ended with an error: that settles no earlier failure
		}
		const changed = [...files, ...(file ? [file] : [])];
		this.open = this.open.filter(f => !f.keys.some(k => keys.includes(k)) && !(f.file && changed.some(p => isSameFile(p, f.file!))));
	}

	calls(): IChangeCalls {
		return { succeeded: this.changes, failed: this.open.length, ran: this.unknown, changedNames: [...this.names], failedNames: this.open.flatMap(f => f.name ? [f.name] : []) };
	}

	/** The failures that were not done again, one line each. */
	failures(): string[] {
		return this.open.map(f => f.text);
	}
}
