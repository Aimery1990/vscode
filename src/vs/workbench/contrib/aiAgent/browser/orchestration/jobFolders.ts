/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { isEqualOrParent } from '../../../../../base/common/extpath.js';
import { isAbsolute, join } from '../../../../../base/common/path.js';
import { isLinux } from '../../../../../base/common/platform.js';
import { IAgentToolCall, IAgentToolOutcome } from '../../common/agentLoop.js';
import { ICodingToolContext, LOOK_AT_IMAGE_TOOL, READ_FILE_TOOL } from '../../common/codingTools.js';
import { IJobHost } from './jobHost.js';

/** What says that the work is in a folder, the weakest first: a file that was read, a file that was changed, a file the plan names. */
export const enum FolderSign { Read, Changed, Named }

/**
 * AI-07: the folder the work of a job is in. A run has the folder of its workspace and other folders the user gave it, and
 * a relative path begins in the first of them: "src/price.js" of a plan is often in another one. For what the program itself
 * does for the job (reads the files of a step, runs the commands of its tests) the folder of the work comes first.
 */
export class JobFolders {
	private best: { readonly folder: string; readonly sign: FolderSign } | undefined;

	/** `all`: the folders of now, the user can change them while the job runs. */
	constructor(private readonly all: () => readonly string[]) { }

	/** All folders, the one of the work first. */
	get inOrder(): readonly string[] {
		const all = this.all();
		const first = this.best?.folder;
		return first === undefined || !all.includes(first) ? all : [first, ...all.filter(f => f !== first)];
	}

	/** Something was done with this file (whole path). */
	saw(path: unknown, sign: FolderSign): void {
		if (typeof path !== 'string' || (this.best && this.best.sign > sign)) {
			return;
		}
		const folder = this.folderOf(path);
		if (folder !== undefined) {
			this.best = { folder, sign };
		}
	}

	/** The folder of these files: the one with most of them. None is anywhere: the one of the work. */
	of(paths: readonly string[]): string | undefined {
		const folders = paths.map(p => this.folderOf(p)).filter((f): f is string => f !== undefined);
		const count = (f: string) => folders.filter(x => x === f).length;
		return folders.reduce<string | undefined>((best, f) => best !== undefined && count(best) >= count(f) ? best : f, undefined) ?? this.inOrder[0];
	}

	/** Where a file can be: its path, or the path in each folder. */
	places(path: string): readonly string[] {
		return isAbsolute(path) || path.startsWith('~') ? [path] : this.inOrder.map(f => join(f, path));
	}

	private folderOf(path: string): string | undefined {
		return isAbsolute(path) ? this.all().filter(f => isEqualOrParent(path, f, !isLinux)).sort((a, b) => b.length - a.length)[0] : undefined;
	}
}

export interface IFolderWork extends Pick<IJobHost, 'readFile' | 'testsOf'>, Required<Pick<IJobHost, 'usersOf'>> {
	/** A role names a file or a folder as the plan does: `run` gets the call with the place where it is. */
	read(call: IAgentToolCall, token: CancellationToken, run: (call: IAgentToolCall) => Promise<IAgentToolOutcome>): Promise<IAgentToolOutcome>;
}

/** What the program reads for a job, wherever its work is. `knowledge`: jobKnowledge() with this context. */
export function workInFolders(folders: JobFolders, context: () => ICodingToolContext, knowledge: (context: () => ICodingToolContext) => Pick<IFolderWork, 'readFile' | 'testsOf' | 'usersOf'>): IFolderWork {
	const first = (folder: string | undefined) => (): ICodingToolContext => {
		const ctx = context();
		return folder === undefined ? ctx : { ...ctx, allowedFolders: [folder, ...ctx.allowedFolders.filter(f => f !== folder)] };
	};
	const whole = knowledge(context);
	const find = async (path: string, token: CancellationToken): Promise<{ readonly path: string; readonly text: string } | undefined> => {
		for (const place of folders.places(path)) {
			const text = await whole.readFile(place, token);
			if (text !== undefined) {
				folders.saw(place, FolderSign.Named);
				return { path: place, text };
			}
		}
		return undefined;
	};
	return {
		readFile: async (path, token) => (await find(path, token))?.text,
		testsOf: async (paths, token) => {
			const found = await Promise.all(paths.map(p => find(p, token)));
			const folder = folders.of([...found.map(f => f?.path), ...paths].filter(p => p !== undefined));
			// (a file that is not there yet will be in this folder)
			const tests = await knowledge(first(folder)).testsOf(paths.map((p, i) => found[i]?.path ?? (folder === undefined || isAbsolute(p) || p.startsWith('~') ? p : join(folder, p))), token);
			return { ...tests, ...(folder !== undefined ? { folder } : {}) };
		},
		usersOf: async (paths, token) => {
			const found = (await Promise.all(paths.map(p => find(p, token)))).flatMap(f => f ? [f.path] : []);
			return knowledge(first(folders.of(found))).usersOf(found, token);
		},
		read: async (call, token, run) => {
			const { path, folder } = call.args;
			if (call.name === LOOK_AT_IMAGE_TOOL && typeof path === 'string') {
				// AI-35: the first place with a picture (none has one: what the folder of the work says)
				let none: IAgentToolOutcome | undefined;
				for (const place of folders.places(path)) {
					const r = await run({ ...call, args: { ...call.args, path: place } });
					if (!r.isError) {
						return r;
					}
					none ??= r;
				}
				return none ?? run(call);
			}
			const found = call.name === READ_FILE_TOOL && typeof path === 'string' ? await find(path, token) : undefined;
			const place = typeof folder === 'string' ? folders.places(folder)[0] : undefined;
			return run(found || place ? { ...call, args: { ...call.args, ...(found ? { path: found.path } : {}), ...(place ? { folder: place } : {}) } } : call);
		}
	};
}
