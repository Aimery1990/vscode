/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isCopyError, resolveCopyArgs, textSection } from './copyValue.js';

/*
 * ANYAG-0882: {"from_file": "<path>", "from_heading": "## Goal", "to_heading": "## Rules"} values. Since CI-208 this is
 * an alias of {"copy": {"file": ...}} (copyValue.ts has the one implementation); kept for older callers and tests.
 */

export { textSection };

export interface IFromFileRef {
	readonly from_file: string;
	readonly from_heading?: string;
	readonly to_heading?: string;
}

export function isFromFileError<T>(r: T | { readonly error: string }): r is { readonly error: string } {
	return isCopyError(r);
}

/** The arguments with every copy (and from_file) value replaced by its text; only file sources can be read here. */
export async function resolveFromFileArgs(args: Record<string, unknown>, read: (path: string) => Promise<{ text: string } | { error: string }>): Promise<{ args: Record<string, unknown>; files: string[] } | { error: string }> {
	const files: string[] = [];
	const r = await resolveCopyArgs(args, async s => {
		if (s.kind !== 'file') {
			return { error: 'only a file can be copied here' };
		}
		files.push(s.path);
		return read(s.path);
	});
	return isCopyError(r) ? r : { args: r.args, files };
}
