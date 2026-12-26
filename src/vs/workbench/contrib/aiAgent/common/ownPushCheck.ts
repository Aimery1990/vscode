/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isWindows } from '../../../../base/common/platform.js';
import { IPath, posix } from '../../../../base/common/path.js';
import { isInsideFolder } from './codingTools.js';
import { IRepoFacts, isOwnPush, parseGitConfig, pushLineOf } from './ownPush.js';

/** How the check asks this computer. */
export interface IOwnPushHost {
	/** Runs git in a folder; its output, or undefined when it failed. */
	git(args: readonly string[], cwd: string): Promise<string | undefined>;
	realpath(path: string): Promise<string | undefined>;
	/** The text of a file; "" when there is none, undefined when it cannot be read. */
	text(path: string): Promise<string | undefined>;
	/** The folders in a folder. */
	foldersIn(path: string): Promise<readonly string[]>;
}

/** Folders with many files and no repositories of the user. */
const SKIPPED = new Set(['node_modules', 'dist', 'build', 'out', 'target', 'venv', 'vendor', 'Library']);
const MAX_REPOSITORIES = 30;
const MAX_LOOKED_AT = 400;

/**
 * CI-284: whether a git push nobody answers may run (common/ownPush.ts). It keeps how the repositories of a run were set
 * up when the run started, so a remote the AI added or changed is seen. What git cannot say is not allowed.
 */
export class OwnPushCheck {
	private before: Promise<Map<string, IRepoFacts>> | undefined;

	/** `folders`: the folders the run may change now. */
	constructor(private readonly host: IOwnPushHost, private readonly folders: () => readonly string[] | Promise<readonly string[]>, private readonly path: IPath = posix, private readonly windows = isWindows) { }

	/** Before the first call of the run: notes the settings of its repositories. */
	start(): Promise<unknown> {
		return this.before ??= this.windows ? Promise.resolve(new Map()) : this.look().catch(() => new Map<string, IRepoFacts>());
	}

	private async look(): Promise<Map<string, IRepoFacts>> {
		const found = new Map<string, IRepoFacts>();
		let looked = 0;
		const visit = async (folder: string, depth: number): Promise<void> => {
			if (found.size >= MAX_REPOSITORIES || ++looked > MAX_LOOKED_AT) {
				return;
			}
			const names = await this.host.foldersIn(folder);
			if (names.includes('.git')) {
				const facts = await this.factsOf(folder);
				if (facts) {
					found.set(facts.root, facts);
				}
				return;
			}
			if (depth > 0) {
				for (const n of names.filter(x => !x.startsWith('.') && !SKIPPED.has(x))) {
					await visit(this.path.join(folder, n), depth - 1);
				}
			}
		};
		for (const f of await this.folders()) {
			const real = await this.host.realpath(f);
			if (real) {
				await visit(real, 2);
			}
		}
		return found;
	}

	/** Undefined: no plain repository, or git does not say. */
	private async factsOf(folder: string): Promise<IRepoFacts | undefined> {
		const [top, dir, common, hook] = (await this.host.git(['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir', '--git-path', 'hooks/pre-push'], folder))?.split('\n') ?? [];
		const root = top && await this.host.realpath(top);
		const inside = root && this.path.join(root, '.git');
		// a worktree or a submodule keeps its settings somewhere else
		if (!root || !dir || !common || !hook || await this.host.realpath(dir) !== inside || await this.host.realpath(common) !== inside) {
			return undefined;
		}
		const [branch, config, text] = await Promise.all([
			this.host.git(['symbolic-ref', '--quiet', 'HEAD'], root), this.host.git(['config', '--list', '-z'], root), this.host.text(hook)
		]);
		if (config === undefined || text === undefined) {
			return undefined;
		}
		return { root, branch: /^refs\/heads\/(\S+)\s*$/.exec(branch ?? '')?.[1], config: parseGitConfig(config), hook: text };
	}

	/** Whether this command is such a push. `cwd`: the folder it runs in. */
	async allows(command: string | undefined, cwd: string | undefined): Promise<boolean> {
		const line = command && cwd && !this.windows ? pushLineOf(command) : undefined;
		if (!line) {
			return false;
		}
		try {
			const before = await this.start() as Map<string, IRepoFacts>;
			const at = await this.host.realpath(line.folders.reduce((d, f) => this.path.resolve(d, f), cwd!));
			const now = at && await this.factsOf(at);
			const then = now && before.get(now.root);
			if (!now || !then || !isOwnPush(line, then, now)) {
				return false;
			}
			for (const f of await this.folders()) {
				const real = await this.host.realpath(f);
				if (real && isInsideFolder(this.path, now.root, real)) {
					return true;
				}
			}
			return false;
		} catch {
			return false;
		}
	}
}
