/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ICommandSegment } from './commandKind.js';

/*
 * CI-234 (ANYAG-0987): what a read-only command would really show of the protected items near it, so the AI is
 * asked (or told "Some protected items were left out of this result") only when something would really be there:
 * - ls / tree without -a do not show names that start with "." (.npmrc, .env, .ssh ...), and do not go into such folders;
 * - grep / rg / ag only show files whose text matches their pattern (rg and ag skip hidden files unless --hidden);
 *   --include / -g limit the files they read;
 * - find shows only names that match its -name / -iname tests.
 * The shape of one command is read from its words; when a part cannot be read for sure (a pattern from a file, -v,
 * other find tests ...), the check is left out and every protected item there counts (the safe side).
 * Pure: the caller walks the folders and reads the files.
 */

export interface ICommandShape {
	/** The folders (or files) it reads, as written ('.' when none is given). */
	readonly roots: readonly string[];
	/** It goes into subfolders. */
	readonly deep: boolean;
	/** It shows (and goes into) names that start with ".". */
	readonly hidden: boolean;
	/** It shows folder names itself (ls, tree, find, du), not only files. */
	readonly listsFolders: boolean;
	/** Which file / folder names it shows or reads (undefined: every name). */
	readonly name?: (name: string) => boolean;
	/** The lines it would print of a file (undefined: no text test; it lists names). */
	readonly content?: RegExp;
	/** Its words could not be read for sure: every protected item it reaches counts. */
	readonly unsure?: boolean;
}

function globRegex(glob: string, ignoreCase: boolean): RegExp | undefined {
	let out = '';
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i];
		if (c === '*') {
			out += '.*';
		} else if (c === '?') {
			out += '.';
		} else if (c === '[') {
			const end = glob.indexOf(']', i + 1);
			if (end < 0) {
				out += '\\[';
				continue;
			}
			const body = glob.slice(i + 1, end);
			out += `[${body.startsWith('!') ? `^${body.slice(1)}` : body.replace(/\\/g, '\\\\')}]`;
			i = end;
		} else if (c === '{') {
			const end = glob.indexOf('}', i + 1);
			if (end < 0) {
				out += '\\{';
				continue;
			}
			out += `(?:${glob.slice(i + 1, end).split(',').map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*')).join('|')})`;
			i = end;
		} else if (c === '\\' && i + 1 < glob.length) {
			out += glob[++i].replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
		} else {
			out += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		}
	}
	try {
		return new RegExp(`^${out}$`, ignoreCase ? 'i' : '');
	} catch {
		return undefined;
	}
}

const POSIX_CLASSES: Readonly<Record<string, string>> = {
	alpha: 'A-Za-z', digit: '0-9', alnum: 'A-Za-z0-9', upper: 'A-Z', lower: 'a-z', space: '\\s', blank: ' \\t', xdigit: '0-9A-Fa-f', word: '\\w',
	punct: '!-\\/:-@\\[-`{-~'
};

/**
 * A grep pattern as a JavaScript regular expression: `basic` (grep without -E: `\|`, `\(`, `\+` ... are the
 * operators), extended (-E, egrep, rg), or fixed (-F). undefined when it cannot be read for sure.
 */
export function grepRegex(pattern: string, mode: 'basic' | 'extended' | 'fixed', o: { readonly ignoreCase?: boolean; readonly word?: boolean; readonly line?: boolean }): RegExp | undefined {
	let src = '';
	if (mode === 'fixed') {
		src = pattern.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
	} else {
		if (/\\[1-9]/.test(pattern)) {
			return undefined;
		}
		const p = pattern.replace(/\[:([a-z]+):\]/g, (m, n: string) => POSIX_CLASSES[n] ?? `\u0000${m}`);
		if (p.includes('\u0000')) {
			return undefined;
		}
		for (let i = 0; i < p.length; i++) {
			const c = p[i];
			if (c === '\\' && i + 1 < p.length) {
				const n = p[++i];
				if (n === '<' || n === '>') {
					src += '\\b';
				} else if (mode === 'basic' && '|(){}+?'.includes(n)) {
					src += n;
				} else {
					src += `\\${n}`;
				}
			} else if (c === '[') {
				// a bracket expression is copied as it is (its "\" is a plain character in grep)
				let end = i + 1;
				if (p[end] === '^') {
					end++;
				}
				if (p[end] === ']') {
					end++;
				}
				end = p.indexOf(']', end);
				if (end < 0) {
					return undefined;
				}
				src += `[${p.slice(i + 1, end).replace(/\\/g, '\\\\')}]`;
				i = end;
			} else if (mode === 'basic' && '|(){}+?'.includes(c)) {
				src += `\\${c}`;
			} else if (c === '/') {
				src += '\\/';
			} else {
				src += c;
			}
		}
	}
	if (o.word) {
		src = `(?:^|\\W)(?:${src})(?:\\W|$)`;
	}
	if (o.line) {
		src = `^(?:${src})$`;
	}
	try {
		return new RegExp(src, o.ignoreCase ? 'i' : '');
	} catch {
		return undefined;
	}
}

interface IParsed {
	readonly flags: Set<string>;
	readonly longs: Map<string, string[]>;
	readonly positionals: string[];
	readonly dyn: boolean;
}

/** The words of one command: short flags one by one, long ones with their values, and the rest. */
function parse(seg: ICommandSegment, shortValued: string, longValued: readonly string[]): IParsed {
	const flags = new Set<string>();
	const longs = new Map<string, string[]>();
	const positionals: string[] = [];
	const words = seg.words.slice(1);
	let dyn = false;
	let rest = false;
	const addLong = (k: string, v: string) => longs.set(k, [...(longs.get(k) ?? []), v]);
	for (let i = 0; i < words.length; i++) {
		const w = words[i];
		dyn ||= w.dyn;
		if (rest || w.v === '-' || !w.v.startsWith('-')) {
			positionals.push(w.v);
			continue;
		}
		if (w.v === '--') {
			rest = true;
			continue;
		}
		if (w.v.startsWith('--')) {
			const eq = w.v.indexOf('=');
			if (eq > 0) {
				addLong(w.v.slice(0, eq), w.v.slice(eq + 1));
			} else if (longValued.includes(w.v) && i + 1 < words.length) {
				addLong(w.v, words[++i].v);
			} else {
				addLong(w.v, '');
			}
			continue;
		}
		for (let k = 1; k < w.v.length; k++) {
			const c = w.v[k];
			if (shortValued.includes(c)) {
				const v = k + 1 < w.v.length ? w.v.slice(k + 1) : (i + 1 < words.length ? words[++i].v : '');
				addLong(`-${c}`, v);
				break;
			}
			flags.add(c);
		}
	}
	return { flags, longs, positionals, dyn };
}

function base(p: string): string {
	const parts = p.split('/').filter(Boolean);
	return parts[parts.length - 1] ?? p;
}

/** The names it reads, from include and exclude globs (undefined: every name). */
function namesFrom(includes: readonly string[], excludes: readonly string[], ignoreCase = false): ((name: string) => boolean) | undefined {
	const inc = includes.map(g => globRegex(g, ignoreCase));
	const exc = excludes.map(g => globRegex(g, ignoreCase));
	if (inc.length === 0 && exc.length === 0) {
		return undefined;
	}
	if (inc.some(x => !x) || exc.some(x => !x)) {
		return undefined;
	}
	return name => (inc.length === 0 || inc.some(r => r!.test(name))) && !exc.some(r => r!.test(name));
}

function grepShape(seg: ICommandSegment): ICommandShape | undefined {
	const name = base(seg.name);
	const p = parse(seg, 'efmABCdD', ['--regexp', '--file', '--max-count', '--after-context', '--before-context', '--context', '--include', '--exclude', '--exclude-dir', '--label', '--devices', '--directories', '--binary-files']);
	const deep = p.flags.has('r') || p.flags.has('R') || p.longs.has('--recursive') || p.longs.has('--dereference-recursive');
	const patterns = [...(p.longs.get('-e') ?? []), ...(p.longs.get('--regexp') ?? [])];
	const positionals = [...p.positionals];
	if (patterns.length === 0 && positionals.length) {
		patterns.push(positionals.shift()!);
	}
	if (!deep) {
		// a file it names itself was checked already; folders are not read without -r
		return { roots: [], deep: false, hidden: true, listsFolders: false };
	}
	const roots = positionals.length ? positionals : ['.'];
	const unsure = p.dyn || p.flags.has('v') || p.longs.has('--invert-match') || p.longs.has('-f') || p.longs.has('--file') || patterns.length === 0;
	const mode = name === 'fgrep' || p.flags.has('F') || p.longs.has('--fixed-strings') ? 'fixed' : name === 'egrep' || p.flags.has('E') || p.flags.has('P') || p.longs.has('--extended-regexp') || p.longs.has('--perl-regexp') ? 'extended' : 'basic';
	const o = { ignoreCase: p.flags.has('i') || p.longs.has('--ignore-case'), word: p.flags.has('w') || p.longs.has('--word-regexp'), line: p.flags.has('x') || p.longs.has('--line-regexp') };
	const parts = unsure ? [] : patterns.flatMap(x => x.split('\n')).map(x => grepRegex(x, mode, o));
	const content = !unsure && parts.length && parts.every(x => !!x) ? new RegExp(parts.map(x => x!.source).join('|'), o.ignoreCase ? 'i' : '') : undefined;
	return {
		roots, deep, hidden: true, listsFolders: false, content, unsure: unsure || !content,
		name: namesFrom(p.longs.get('--include') ?? [], p.longs.get('--exclude') ?? [])
	};
}

function rgShape(seg: ICommandSegment): ICommandShape | undefined {
	const name = base(seg.name);
	const p = parse(seg, 'efgtTmABCMdjE', ['--regexp', '--file', '--glob', '--iglob', '--type', '--type-not', '--max-count', '--after-context', '--before-context', '--context', '--max-columns', '--max-depth', '--threads', '--encoding', '--color', '--colors', '--sort', '--sortr', '--type-add', '--ignore', '--file-search-regex', '-G']);
	const patterns = [...(p.longs.get('-e') ?? []), ...(p.longs.get('--regexp') ?? [])];
	const positionals = [...p.positionals];
	const filesOnly = p.longs.has('--files') || p.flags.has('g') && name === 'ag';
	if (!filesOnly && patterns.length === 0 && positionals.length) {
		patterns.push(positionals.shift()!);
	}
	const roots = positionals.length ? positionals : ['.'];
	const u = [...p.flags].filter(f => f === 'u').length;
	const hidden = p.longs.has('--hidden') || p.flags.has('.') || u >= 2 || (name === 'ag' && (u >= 1 || p.longs.has('--all-types')));
	const globs = [...(p.longs.get('-g') ?? []), ...(p.longs.get('--glob') ?? []), ...(p.longs.get('--iglob') ?? [])];
	const types = [...(p.longs.get('-t') ?? []), ...(p.longs.get('--type') ?? [])];
	const unsure = p.dyn || p.flags.has('v') || p.longs.has('--invert-match') || p.longs.has('-f') || p.longs.has('--file') || (!filesOnly && patterns.length === 0) || types.length > 0 || p.longs.has('-T') || p.longs.has('--type-not');
	const smart = p.flags.has('S') || p.longs.has('--smart-case');
	const ignoreCase = p.flags.has('i') || p.longs.has('--ignore-case') || (smart && patterns.every(x => x === x.toLowerCase()));
	const mode = p.flags.has('F') || p.longs.has('--fixed-strings') || (name === 'ag' && p.flags.has('Q')) ? 'fixed' : 'extended';
	const parts = unsure || filesOnly ? [] : patterns.map(x => grepRegex(x, mode, { ignoreCase, word: p.flags.has('w') || p.longs.has('--word-regexp'), line: p.flags.has('x') || p.longs.has('--line-regexp') }));
	const content = parts.length && parts.every(x => !!x) ? new RegExp(parts.map(x => x!.source).join('|'), ignoreCase ? 'i' : '') : undefined;
	const name0 = namesFrom(globs.filter(g => !g.startsWith('!')), globs.filter(g => g.startsWith('!')).map(g => g.slice(1)));
	return { roots, deep: true, hidden, listsFolders: false, ...(content ? { content } : {}), unsure: unsure || (!filesOnly && !content) || (globs.some(g => g.includes('/'))), ...(name0 ? { name: name0 } : {}) };
}

const FIND_PLAIN = new Set(['-o', '-or', '-a', '-and', '(', ')', '-print', '-print0', '-type', '-name', '-iname', '-maxdepth', '-mindepth', '-follow', '-L', '-H', '-P', '-xdev', '-mount']);

function findShape(seg: ICommandSegment): ICommandShape {
	const words = seg.words.slice(1);
	let k = 0;
	while (k < words.length && !/^[-(!]/.test(words[k].v)) {
		k++;
	}
	const roots = words.slice(0, k).map(w => w.v);
	const expr = words.slice(k);
	const names: RegExp[] = [];
	let unsure = words.some(w => w.dyn);
	for (let i = 0; i < expr.length; i++) {
		const v = expr[i].v;
		if (!FIND_PLAIN.has(v)) {
			unsure = true;
			break;
		}
		if (v === '-name' || v === '-iname') {
			const r = globRegex(expr[i + 1]?.v ?? '', v === '-iname');
			if (!r) {
				unsure = true;
				break;
			}
			names.push(r);
			i++;
		} else if (v === '-type' || v === '-maxdepth' || v === '-mindepth') {
			i++;
		}
	}
	return { roots: roots.length ? roots : ['.'], deep: true, hidden: true, listsFolders: true, unsure, ...(names.length && !unsure ? { name: (n: string) => names.some(r => r.test(n)) } : {}) };
}

function lsShape(seg: ICommandSegment): ICommandShape {
	const p = parse(seg, 'wIT', ['--ignore', '--hide', '--width', '--tabsize', '--color', '--format', '--sort', '--time', '--time-style', '--block-size', '--indicator-style', '--quoting-style']);
	if (p.flags.has('d') || p.longs.has('--directory')) {
		return { roots: [], deep: false, hidden: true, listsFolders: true };
	}
	const hidden = p.flags.has('a') || p.flags.has('A') || p.flags.has('f') || p.longs.has('--all') || p.longs.has('--almost-all');
	return { roots: p.positionals.length ? p.positionals : ['.'], deep: p.flags.has('R') || p.longs.has('--recursive'), hidden, listsFolders: true, unsure: p.dyn };
}

function treeShape(seg: ICommandSegment): ICommandShape {
	const p = parse(seg, 'LPIo', ['--filelimit', '--charset', '--timefmt', '--sort']);
	const only = p.longs.get('-P') ?? [];
	const name0 = only.length ? namesFrom(only.flatMap(x => x.split('|')), [], p.longs.has('--ignore-case')) : undefined;
	return { roots: p.positionals.length ? p.positionals : ['.'], deep: true, hidden: p.flags.has('a'), listsFolders: true, unsure: p.dyn || (only.length > 0 && !name0), ...(name0 ? { name: name0 } : {}) };
}

/**
 * The shape of one command that reads folders (ls, tree, du, find, grep -r, rg, ag), or undefined when it is not one
 * of them (git commands are checked by their own list of names).
 */
export function commandShape(seg: ICommandSegment): ICommandShape | undefined {
	const name = base(seg.name);
	switch (name) {
		case 'ls': case 'll': case 'la': case 'dir': return lsShape(seg);
		case 'tree': return treeShape(seg);
		case 'find': return findShape(seg);
		case 'grep': case 'egrep': case 'fgrep': return grepShape(seg);
		case 'rg': case 'ag': return rgShape(seg);
		case 'du': {
			const p = parse(seg, 'dBt', ['--max-depth', '--block-size', '--threshold', '--exclude', '--time-style']);
			return { roots: p.positionals.length ? p.positionals : ['.'], deep: true, hidden: true, listsFolders: true, unsure: p.dyn };
		}
		default: return undefined;
	}
}

/** True when the shape could show this protected item, by its name and its place (`rel`: '/'-separated, from the root). */
export function shapeShowsName(shape: ICommandShape, rel: string, isFolder: boolean): boolean {
	const parts = rel.split('/').filter(Boolean);
	if (!shape.hidden && parts.some(x => x.startsWith('.'))) {
		return false;
	}
	if (!shape.deep && parts.length > 1) {
		return false;
	}
	if (isFolder && !shape.listsFolders) {
		return false;
	}
	return shape.unsure || !shape.name || shape.name(parts[parts.length - 1] ?? '');
}

/** True when the shape would print a line of this text (no text test: true). */
export function shapeShowsText(shape: ICommandShape, text: string): boolean {
	if (shape.unsure || !shape.content) {
		return true;
	}
	const re = shape.content;
	return text.split(/\r?\n/).some(l => re.test(l));
}
