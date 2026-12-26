/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../../base/common/buffer.js';
import { isAbsolute, join, normalize } from '../../../../../base/common/path.js';
import { IAgentToolCall } from '../../common/agentLoop.js';
import { LOOK_AT_IMAGE_TOOL, READ_FILE_TOOL } from '../../common/codingTools.js';
import { ILeftFile } from './loneTest.js';

/** More than this is not kept for the reading: what was written first goes first. */
const MOST_BYTES = 30 * 1024 * 1024;

/**
 * AI-36: what the tests of a check wrote in files of results. The files themselves went back at once, so the project is as
 * the work left it, for the user, for the other tasks and for the next test. Only whoever checks the work gets what the
 * tests wrote, when a read tool is asked for such a file.
 */
export class TestFiles {
	private files: { readonly path: string; readonly bytes: VSBuffer; readonly commands: Set<string> }[] = [];

	/** `folders`: where a relative path can begin. */
	constructor(private readonly folders: () => readonly string[]) { }

	/** Each file with the commands that wrote it. Several tests can write the same one (a start in the dark, one in the light): then each has a name of its own. */
	get all(): readonly ITestFile[] {
		const same = (path: string) => this.files.filter(f => f.path === path);
		return this.files.map(f => ({ path: f.path, name: same(f.path).length > 1 ? `${f.path} (${same(f.path).indexOf(f) + 1})` : f.path, commands: [...f.commands] }));
	}

	add(command: string | undefined, left: readonly ILeftFile[] = []): void {
		for (const { path, bytes } of left) {
			// (a command that ran again: only what it wrote last)
			this.files = this.files.filter(f => f.path !== path || f.bytes.equals(bytes) || !f.commands.delete(command ?? '') || f.commands.size);
			const same = this.files.find(f => f.path === path && f.bytes.equals(bytes));
			if (same) {
				same.commands.add(command ?? '');
			} else {
				this.files.push({ path, bytes, commands: new Set([command ?? '']) });
			}
		}
		let size = this.files.reduce((n, f) => n + f.bytes.byteLength, 0);
		while (size > MOST_BYTES) {
			size -= this.files.shift()!.bytes.byteLength;
		}
	}

	/** A call of a read tool for one of them: with the whole path, and what the test wrote. `which`: several tests wrote it, and the call has to say which one it means. */
	of(call: IAgentToolCall): { readonly call: IAgentToolCall; readonly given: VSBuffer; readonly which?: undefined } | { readonly which: string; readonly call?: undefined; readonly given?: undefined } | undefined {
		const { path } = call.args;
		if (typeof path !== 'string' || (call.name !== READ_FILE_TOOL && call.name !== LOOK_AT_IMAGE_TOOL)) {
			return undefined;
		}
		const places = (isAbsolute(path) ? [path] : this.folders().map(f => join(f, path))).map(normalize);
		const { all } = this;
		for (const place of places) {
			const at = all.findIndex(f => normalize(f.name) === place);
			if (at >= 0) {
				return { call: { ...call, args: { ...call.args, path: all[at].path } }, given: this.files[at].bytes };
			}
			const several = all.filter(f => normalize(f.path) === place);
			if (several.length) {
				return { which: `Several tests wrote this file. Give the name of the one you mean, with its number: ${several.map(f => `${f.name} (${f.commands.join('; ')})`).join(', ')}` };
			}
		}
		return undefined;
	}
}

export interface ITestFile {
	/** The name a read tool takes for it: its path, with a number when several tests wrote it. */
	readonly name: string;
	readonly path: string;
	readonly commands: readonly string[];
}
