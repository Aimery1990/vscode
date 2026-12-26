/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IPath } from '../../../../base/common/path.js';
import { ICommandClass, ICommandPath } from './commandKind.js';

/*
 * CI-281 (ANYAG-1115): a place outside the folders that is only looked at and does not exist: the user is not asked for
 * it, the AI is told. These are the pure parts; codingToolsService.ts looks at the disk.
 */

/** `path`: what does not exist; `instead`: the same names in an allowed folder, which exist. */
export interface IMissingPlace {
	readonly path: string;
	readonly instead?: string;
}

/**
 * Where a missing path may really be: an allowed folder that ends with the same folder names, plus the rest of the path.
 * The most names in common first. "/r/app/scripts" with the allowed "/r/jobs/app": "/r/jobs/app/scripts".
 */
export function likelyPlaces(p: Pick<IPath, 'sep' | 'join'>, missing: string, allowed: readonly string[]): string[] {
	const names = (t: string) => t.split(/[\\/]+/).filter(Boolean);
	const want = names(missing);
	const found: { readonly path: string; readonly same: number }[] = [];
	for (const folder of allowed) {
		const has = names(folder);
		for (let i = want.length - 1; i >= 0; i--) {
			let same = 0;
			while (same <= i && same < has.length && want[i - same] === has[has.length - 1 - same]) {
				same++;
			}
			if (same) {
				found.push({ path: p.join(folder, ...want.slice(i + 1)), same });
			}
		}
	}
	return [...new Set(found.sort((a, b) => b.same - a.same).map(f => f.path))].filter(f => f !== missing);
}

/** What the AI reads: nothing ran, what does not exist, and where it may be. */
export function missingText(missing: readonly IMissingPlace[]): string {
	const one = missing.length === 1;
	const lines = missing.map(m => `"${m.path}" does not exist.${m.instead ? ` Did you mean "${m.instead}"? You may use that one.` : ''}`);
	return `Not run: ${lines.join(' ')} The user was not asked, because there is nothing to look at. Send the call again with the right path${one ? '' : 's'}, or without ${one ? 'it' : 'them'}.`;
}

/** Whether a command only looks at one of its paths, so that nothing in the line can make it first. */
export function onlyLooksAt(cls: ICommandClass, item: ICommandPath, full: string, written: readonly string[], command: string): boolean {
	if (/[$`]/.test(full) || (cls.kind !== 'read' && item.role === 'archive') || (item.role === 'write' && item.does !== 'look')) {
		return false;
	}
	if (cls.kind === 'read') {
		return true;
	}
	const at = (p: string) => `${p.replace(/[\\/]+$/, '')}/`.replace(/\\/g, '/');
	if (command.includes('||') || written.some(w => at(w).startsWith(at(full)) || at(full).startsWith(at(w)))) {
		return false;
	}
	// a program (or a download) before it could make it; nothing runs before the first cd
	return cls.acts.every(a => !a.blind && ['look', 'change', 'delete', 'rights'].includes(a.effect)) || (item.role === 'cd' && item.base.length === 0 && /^\s*cd\s/.test(command));
}
