/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-217 (ANYAG-0931): the output of a command, without what comes from protected locations, before any model reads
 * it. Commands that do not name a protected path can still print its contents or its name (git diff / show / log -p /
 * --stat, git grep, grep -r, rg). Removed without a trace (no marker that would tell a path):
 * 1. whole `diff --git a/<p> b/<p>` sections (also `diff --cc`) of a protected file, up to the next diff or commit;
 * 2. lines that start with a protected path ("path:line:text", "path-12-text", "path" alone) or that name one as a
 *    file of a change list (`--stat`, `--name-only`, `--name-status`, `--numstat`, `--raw`, `ls-tree`).
 * Pure: the caller says which paths are protected.
 */

/**
 * Whether a path as printed is protected. `from`: where a relative path starts (the folder the command ran in, or the
 * top of the git repository). `suffix`: the path was shortened at its start ("…/b/c.txt" in --stat).
 */
export type ProtectedPathTest = (path: string, from: 'cwd' | 'repo', suffix?: boolean) => boolean;

function unquote(p: string): string {
	const t = p.trim();
	return t.length > 1 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1) : t;
}

/** The paths a `--stat` name may stand for ("a/{x => y}/b" is both "a/x/b" and "a/y/b"; "old => new" both). */
function statPaths(name: string): string[] {
	const brace = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(name);
	if (brace) {
		return [`${brace[1]}${brace[2]}${brace[4]}`, `${brace[1]}${brace[3]}${brace[4]}`].map(p => p.replace(/\/\//g, '/'));
	}
	const arrow = /^(.*) => (.*)$/.exec(name);
	return arrow ? [arrow[1], arrow[2]] : [name];
}

/** True when a line of output names a protected path (see the top of this file). */
export function lineNamesProtected(line: string, isProtected: ProtectedPathTest): boolean {
	const either = (p: string) => { const t = unquote(p).replace(/^\.\//, ''); return !!t && (isProtected(t, 'cwd') || isProtected(t, 'repo')); };
	const repo = (p: string) => { const t = unquote(p); return !!t && isProtected(t, 'repo'); };
	// --stat: " path | 12 ++--" (a long path is shortened at its start with "...")
	const stat = /^\s*(.+?)\s+\|\s+(?:\d+\s*[+-]*|Bin\b.*)$/.exec(line);
	if (stat) {
		for (const p of statPaths(stat[1].trim())) {
			if (p.startsWith('...')) {
				if (isProtected(p.replace(/^\.\.\.\/?/, ''), 'repo', true)) {
					return true;
				}
			} else if (repo(p)) {
				return true;
			}
		}
	}
	// --raw / --name-status / --numstat / ls-tree
	const raw = /^(?::\d{6} \d{6} [0-9a-f]+\.{0,3} [0-9a-f]+\.{0,3} )?[ACDMRTUXB]\d*\t([^\t]+)(?:\t(.+))?$/.exec(line);
	if (raw && (repo(raw[1]) || (raw[2] !== undefined && repo(raw[2])))) {
		return true;
	}
	const num = /^(?:\d+|-)\t(?:\d+|-)\t(.+)$/.exec(line);
	if (num && statPaths(num[1]).some(repo)) {
		return true;
	}
	const tree = /^\d{6} \w+ [0-9a-f]+(?:\s+(?:\d+|-))?\t(.+)$/.exec(line);
	if (tree && either(tree[1])) {
		return true;
	}
	// "path:line:text", "path:text", "rev:path:line:text" (grep, rg, git grep), "path-12-text" (context lines)
	const parts = line.split(':');
	for (let k = 1; k < Math.min(parts.length, 5); k++) {
		if (either(parts.slice(0, k).join(':')) || (k + 1 < parts.length && either(parts.slice(1, k + 1).join(':')))) {
			return true;
		}
	}
	// messages of grep / rg about a file ("Binary file x matches", "grep: x: Permission denied")
	const message = /^Binary file (.+) matches$/.exec(line) ?? /^(?:grep|rg|ag|find|ls|cat|du|tree): (?:'|")?(.+?)(?:'|")?: /.exec(line);
	if (message && either(message[1])) {
		return true;
	}
	const context = /^(.+?)-\d+-/.exec(line);
	if (context && either(context[1])) {
		return true;
	}
	// git status: "	modified:   path", "	new file:   a -> b", untracked "	path", short "XY path"
	const status = /^\t(?:(?:modified|new file|deleted|renamed|copied|typechange|both modified|both added|both deleted|added by us|added by them|deleted by us|deleted by them):\s+)?(.+?)(?: -> (.+))?$/.exec(line)
		?? /^[ MADRCUT?!]{2} (.+?)(?: -> (.+))?$/.exec(line);
	if (status && (either(status[1]) || (status[2] !== undefined && either(status[2])))) {
		return true;
	}
	// a path alone (--name-only, -l, find)
	const alone = line.trim();
	return !!alone && alone.length < 1024 && either(alone);
}

/**
 * The output without the parts that come from protected locations, and how many lines were left out. `listing`: the
 * command lists folders (ls, ls -l, ls -R, tree, du): a line whose last word is a protected name is left out too, and
 * a whole `ls -R` block of a protected folder.
 */
export function filterProtectedOutput(text: string, isProtected: ProtectedPathTest, options?: { readonly listing?: boolean }): { readonly text: string; readonly dropped: number } {
	if (!text) {
		return { text, dropped: 0 };
	}
	const out: string[] = [];
	let dropping = false;
	let dropped = 0;
	let dir = '';
	let dropBlock = false;
	for (const line of text.split('\n')) {
		if (options?.listing) {
			const header = /^(\S.*):$/.exec(line);
			if (header) {
				dir = header[1].replace(/^\.\/?/, '').replace(/\/+$/, '');
				dropBlock = !!dir && (isProtected(dir, 'cwd') || dir.split('/').some((_, i, a) => isProtected(a.slice(0, i + 1).join('/'), 'cwd')));
			} else if (line.trim() === '') {
				dropBlock = false;
			}
			if (dropBlock) {
				dropped++;
				continue;
			}
			const words = line.trim().replace(/\s+->\s+.*$/, '').split(/\s+/);
			const last = words[words.length - 1]?.replace(/^[\u251c\u2514\u2502\u2500\s]+/, '').replace(/[*/=@|]$/, '');
			if (last && !header && last !== '.' && last !== '..' && isProtected(dir ? `${dir}/${last}` : last, 'cwd')) {
				dropped++;
				continue;
			}
		}
		const git = /^diff --git (?:"?a\/)(.*?)"? (?:"?b\/)(.*?)"?$/.exec(line);
		const combined = git ? undefined : /^diff --(?:cc|combined) (.+)$/.exec(line);
		if (git || combined) {
			dropping = git ? isProtected(unquote(git[1]), 'repo') || isProtected(unquote(git[2]), 'repo') : isProtected(unquote(combined![1]), 'repo');
		} else if (/^(?:commit [0-9a-f]{7,64}\b|From [0-9a-f]{40} |stash@\{\d+\})/.test(line)) {
			dropping = false;
		}
		if (dropping || lineNamesProtected(line, isProtected)) {
			dropped++;
			continue;
		}
		out.push(line);
	}
	return dropped ? { text: out.join('\n'), dropped } : { text, dropped: 0 };
}
