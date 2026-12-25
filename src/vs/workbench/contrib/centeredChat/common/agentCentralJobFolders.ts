/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isEqualOrParent } from '../../../../base/common/extpath.js';
import { isAbsolute, join } from '../../../../base/common/path.js';
import { isLinux } from '../../../../base/common/platform.js';

/** What says that the work is in a folder, the weakest first: a file that was read, a file that was changed, a file the plan names. */
export const enum FolderSign { Read, Changed, Named }

/**
 * AI-07: the folder the job of an answer works in. Agent Central has the workspace the user looks at and the coding
 * folders of the settings, and a relative path begins in the first of them: "src/price.js" of the plan is often in
 * another one. For what the program itself does for the job (reads the files of a step, runs the commands of its tests)
 * the folder of the work comes first.
 */
export class JobFolders {
	private best: { readonly folder: string; readonly sign: FolderSign } | undefined;
	private told: string | undefined;

	/** `all`: the folders of now, the user can change them while the answer runs. */
	constructor(private readonly all: () => readonly string[]) { }

	/** All folders, the one of the work first. */
	get inOrder(): readonly string[] {
		const all = this.all();
		const first = [this.told, this.best?.folder].find(f => f !== undefined && all.includes(f));
		return first === undefined ? all : [first, ...all.filter(f => f !== first)];
	}

	/** The folder of the work, for somebody who writes a command for it: from now on it stays this one. */
	tell(): string | undefined {
		return this.told ??= this.inOrder[0];
	}

	/** Something was done with this file (whole path). */
	saw(path: unknown, sign: FolderSign): void {
		if (typeof path !== 'string' || !isAbsolute(path) || (this.best && this.best.sign > sign)) {
			return;
		}
		const folder = this.all().filter(f => isEqualOrParent(path, f, !isLinux)).sort((a, b) => b.length - a.length)[0];
		if (folder !== undefined) {
			this.best = { folder, sign };
		}
	}

	/** Where a file can be: its path, or the path in each folder. */
	places(path: string): readonly string[] {
		return isAbsolute(path) || path.startsWith('~') ? [path] : this.inOrder.map(f => join(f, path));
	}
}
