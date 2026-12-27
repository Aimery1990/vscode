/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { ICodingToolContext, RUN_COMMAND_TOOL } from '../../common/codingTools.js';
import { ICheckCommandDeps, SilentLimit } from './checkCommand.js';
import { IJobContents } from './jobHost.js';

/*
 * AI-45: what is in the files right now, as sums of their contents (IJobHost.contents). Whoever changed them, the user in an
 * editor too: git and `cksum` look at the disk. Both only read, and they go through the command tool like the commands of
 * the tests, so the folders of the run hold for them, and the user is never asked. Whatever is not said in full is not known
 * (undefined).
 */

/** Of more files the sums are not asked. */
const MOST_FILES = 400;
const NAMES_ONLY = '--name-only -z --no-ext-diff --ignore-submodules=none';

const literal = (path: string) => `'${path.replace(/'/g, `'\\''`)}'`;
/** A name for the shell; `*` and `?` in it stay what they are there. */
const forShell = (path: string) => path.split(/([*?])/).map((part, i) => i % 2 || !part ? part : literal(part)).join('');
/** Where the files of people lie. */
const ROOTS = ['Users', 'home', 'root', 'Volumes', 'mnt', 'media', 'srv', 'private', 'tmp', 'var'];
const plain = (path: string) => path.replace(/^\/private(?=\/(?:tmp|var)\/)/, '');

/** Undefined: not on Windows (no `cksum` there, other paths). */
export function folderContents(deps: Pick<ICheckCommandDeps, 'run' | 'context'>): IJobContents | undefined {
	if (isWindows) {
		return undefined;
	}
	async function say(command: string, cwd: string | undefined, token: CancellationToken): Promise<{ readonly stdout: string; readonly stderr: string; readonly exitCode: number } | undefined> {
		const base = deps.context();
		const ctx: ICodingToolContext = { ...base, limit: base.limit && new SilentLimit(base.limit), protectedWaitMs: 0, byProgram: true, shell: 'bash', changeOnce: undefined, approvedCommands: undefined, approvedProtected: undefined };
		const r = await deps.run(RUN_COMMAND_TOOL, { command, ...(cwd === undefined ? {} : { cwd }), timeout_sec: 20 }, ctx, token).catch(() => undefined);
		if (!r || r.isError || !r.command || token.isCancellationRequested) {
			return undefined;
		}
		try {
			const { stdout, stderr, output_size: size } = JSON.parse(r.text) as Record<string, unknown>;
			return typeof stdout !== 'string' || /left out/.test(String(size)) ? undefined : { stdout, stderr: typeof stderr === 'string' ? stderr : '', exitCode: r.command.exitCode };
		} catch {
			return undefined;
		}
	}

	async function sums(paths: readonly string[], written: (path: string) => string, cwd: string | undefined, token: CancellationToken): Promise<ReadonlyMap<string, string> | undefined> {
		if (!paths.length) {
			return new Map();
		}
		const r = paths.length <= MOST_FILES ? await say(`cksum -- ${paths.map(written).join(' ')}`, cwd, token) : undefined;
		if (!r) {
			return undefined;
		}
		const out = new Map<string, string>();
		for (const line of r.stdout.split('\n')) {
			const [, sum, name] = /^(\d+ \d+) (.+)$/.exec(line) ?? [];
			if (name) {
				out.set(name, sum);
			}
		}
		for (const line of r.stderr.split('\n')) {
			const [, name, why] = /^cksum: (.+): (No such file or directory|Is a directory)$/.exec(line) ?? [];
			if (name) {
				out.set(name, why.startsWith('Is') ? 'folder' : '');
			}
		}
		// (one it says nothing of, or something else: a name that is hidden here, no right to read it)
		return paths.every(p => out.has(p) || (written === forShell && /[*?]/.test(p))) ? out : undefined;
	}

	return {
		of: async (paths, token) => {
			// (nobody looks outside the folders of the run, and its tools change nothing there without a question)
			const folders = deps.context().allowedFolders.map(f => plain(f).replace(/(?<=.)\/$/, ''));
			const isOurs = (p: string) => folders.some(f => plain(p) === f || plain(p).startsWith(f === '/' ? f : `${f}/`));
			const others = paths.filter(p => !isOurs(p));
			// (a script that puts a path together has "/data/list.json" in it: a piece, not a place on this computer)
			const roots = new Set([...ROOTS, ...folders.map(f => f.split('/')[1])]);
			const got = others.some(p => roots.has(p.split('/')[1]) && /[*?]|\.\w+$/.test(p)) ? undefined : await sums(paths.filter(isOurs), forShell, undefined, token);
			return got && new Map([...got, ...others.map(p => [p, 'folder'] as const)]);
		},
		repository: async (folder, commit, token) => {
			const from = commit ?? 'HEAD';
			const r = await say(`git rev-parse --show-toplevel HEAD ${from} && git diff ${NAMES_ONLY} ${from} -- && echo && echo "=== new" && git ls-files -o -z --exclude-standard --full-name -- :/ && echo && echo "=== end"`, folder, token);
			const [, root, head, base, changed, fresh] = r?.exitCode === 0 ? /^(\/[^\n]+)\n([0-9a-f]{40,64})\n([0-9a-f]{40,64})\n([^]*)\n=== new\n([^]*)\n=== end\n?$/.exec(r.stdout) ?? [] : [];
			if (!root || !base) {
				return undefined;
			}
			const names = [...new Set([...changed.split('\0'), ...fresh.split('\0')].filter(n => n))];
			const files = await sums(names.map(n => `${root}/${n}`), literal, folder, token);
			// (a folder is a repository of its own: what is in it nobody said)
			return files && ![...files.values()].includes('folder') ? { root: plain(root), head, commit: base, files } : undefined;
		}
	};
}
