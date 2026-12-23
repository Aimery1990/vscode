/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ICommandClass, ICommandSegment } from './commandKind.js';

/*
 * CI-217 (ANYAG-0931): everyday read-only commands run without a request and still never put protected contents or
 * names in front of the AI. Before the command runs, the parts that walk folders get excludes, so protected entries
 * never enter their output (and never enter a pipe):
 * - git diff / show / log / grep / whatchanged (revisions only, no `--` of their own): `-- ':/' ':(top,exclude,icase)p'`;
 *   the same with their own `-- <paths>`: the excludes after those paths (CI-230);
 * - grep -r: `--exclude=<name> --exclude-dir=<name>` right after `grep` (GNU and BSD grep);
 * - rg / ag: `--iglob '!<name>'` right after the name;
 * - find: `\( -ipath '*\/p' -o -iname n \) -prune -o \( <expression> \)` (with -print when it had no action);
 * - tree: `-I 'a|b'`.
 * ls cannot exclude (BSD ls has no --ignore): its output is filtered; piped, it is "not covered" and the caller asks
 * when the folder holds a protected entry. The model never sees the added parts (its command is shown as written).
 * Pure: the caller gives the protected entries near the folder (never kept) and the built-in names.
 */

export interface IExcludeSpec {
	/** Protected entries inside the folder the command runs in, relative to it ('/'-separated). */
	readonly cwdRels: readonly string[];
	/** The same, relative to the top of the git repository (for git pathspecs). */
	readonly repoRels: readonly string[];
	/** File names protected wherever they are (".env", ".env.*", "*.pem" ...), not allowed in this project. */
	readonly fileNames: readonly string[];
	/** Folder names protected wherever they are (".ssh", ".aws" ...). */
	readonly folderNames: readonly string[];
}

export interface IInjection {
	/** The line to run (with the excludes added). */
	readonly script: string;
	/** Commands whose output goes on (pipe, file, $(...)) but that could not be given excludes. */
	readonly uncovered: readonly ICommandSegment[];
}

const q = (t: string) => `'${t}'`;
const SAFE = /^[^'\n\r\0]+$/;
const ACTIONS = new Set(['-print', '-print0', '-printf', '-fprint', '-fprint0', '-fprintf', '-exec', '-execdir', '-ok', '-okdir', '-delete', '-ls', '-fls', '-quit', '-prune']);
const SEARCHERS = new Set(['grep', 'egrep', 'fgrep']);

function base(p: string): string {
	const parts = p.split('/').filter(Boolean);
	return parts[parts.length - 1] ?? p;
}

/** The excludes of one command, as text to insert, and where (undefined: this command cannot take them). */
function excludesFor(seg: ICommandSegment, spec: IExcludeSpec): { at: number; text: string; tail?: { at: number; text: string } } | undefined {
	const name = base(seg.name);
	const names = [...new Set([...spec.cwdRels.map(base), ...spec.folderNames])];
	const files = [...new Set([...spec.cwdRels.map(base), ...spec.fileNames])];
	const all = [...spec.cwdRels, ...spec.repoRels, ...names, ...files, ...spec.fileNames];
	if (all.some(x => !SAFE.test(x))) {
		return undefined;
	}
	const head = seg.words[0];
	if (name === 'git' && seg.gitContent && ['diff', 'show', 'log', 'whatchanged', 'grep'].includes(seg.gitSub ?? '')) {
		const parts = [...spec.repoRels.map(r => `:(top,exclude,icase)${r}`), ...spec.fileNames.map(n => `:(top,exclude,glob,icase)**/${n}`), ...spec.folderNames.map(n => `:(top,exclude,glob,icase)**/${n}/**`)];
		if (seg.gitDashDash) {
			// CI-230: its own `-- <paths>`: the excludes go after them (git takes paths and excludes together)
			return { at: seg.end, text: parts.length ? ` ${parts.map(q).join(' ')}` : '' };
		}
		if (seg.gitDashDash || !seg.gitRevsOnly) {
			return undefined;
		}
		return parts.length ? { at: seg.end, text: ` -- ${seg.gitSub === 'grep' ? '.' : q(':/')} ${parts.map(q).join(' ')}` } : { at: seg.end, text: '' };
	}
	if (SEARCHERS.has(name)) {
		const parts = [...files.map(n => `--exclude=${q(n)}`), ...names.map(n => `--exclude-dir=${q(n)}`)];
		return { at: head.e, text: parts.length ? ` ${parts.join(' ')}` : '' };
	}
	if (name === 'rg' || name === 'ag') {
		const flag = name === 'rg' ? '--iglob' : '--ignore';
		const parts = [...new Set([...files, ...names])].map(n => `${flag} ${q(name === 'rg' ? `!${n}` : n)}`);
		return { at: head.e, text: parts.length ? ` ${parts.join(' ')}` : '' };
	}
	if (name === 'tree') {
		const pattern = [...new Set([...files, ...names])].join('|');
		return { at: head.e, text: pattern ? ` -I ${q(pattern)}` : '' };
	}
	if (name === 'find') {
		const rest = seg.words.slice(1);
		let k = 0;
		while (k < rest.length && !/^[-(!]/.test(rest[k].v)) {
			k++;
		}
		const tests = [...spec.cwdRels.map(r => `-ipath ${q(`*/${r}`)}`), ...[...new Set([...files, ...names])].map(n => `-iname ${q(n)}`)];
		if (tests.length === 0) {
			return { at: head.e, text: '' };
		}
		const starts = rest.slice(0, k);
		const at = starts.length ? starts[starts.length - 1].e : head.e;
		const expr = rest.slice(k);
		const prune = ` \\( ${tests.join(' -o ')} \\) -prune -o`;
		if (expr.length === 0) {
			return { at, text: `${prune} -print` };
		}
		const hasAction = expr.some(w => ACTIONS.has(w.v));
		return { at, text: `${prune} \\(`, tail: { at: seg.end, text: ` \\)${hasAction ? '' : ' -print'}` } };
	}
	return undefined;
}

/** The commands that walk folders or print contents (they get excludes, or must not feed a pipe without them). */
export function isContentSource(seg: ICommandSegment): boolean {
	const name = base(seg.name);
	return !!seg.gitContent || !!seg.search || SEARCHERS.has(name) || ['rg', 'ag', 'ack', 'find', 'tree', 'ls', 'du', 'fd'].includes(name);
}

/**
 * The line with excludes added to every command that walks folders (see the top of this file), and the commands whose
 * output goes on but could not be given excludes. Nothing protected near the folder: the line as it is.
 */
export function injectExcludes(command: string, cls: Pick<ICommandClass, 'segments'>, spec: IExcludeSpec): IInjection {
	const inserts: { at: number; text: string }[] = [];
	const uncovered: ICommandSegment[] = [];
	const nothing = spec.cwdRels.length === 0 && spec.repoRels.length === 0 && spec.fileNames.length === 0 && spec.folderNames.length === 0;
	for (const seg of cls.segments) {
		if (!isContentSource(seg)) {
			continue;
		}
		const ex = nothing ? { at: 0, text: '' } : excludesFor(seg, spec);
		if (!ex) {
			if (seg.toPipe || seg.toFile) {
				uncovered.push(seg);
			}
			continue;
		}
		if (ex.text) {
			inserts.push({ at: ex.at, text: ex.text });
		}
		if (ex.tail?.text) {
			inserts.push(ex.tail);
		}
	}
	let script = command;
	for (const ins of inserts.sort((a, b) => b.at - a.at)) {
		script = `${script.slice(0, ins.at)}${ins.text}${script.slice(ins.at)}`;
	}
	return { script, uncovered };
}
