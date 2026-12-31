/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ICommandClass, ICommandPath, innerCommand } from './commandKind.js';

/*
 * AI-122: what the variables of a command line stand for, as far as the line itself tells it. A path like "$OUT/." says
 * nothing until OUT has a value: assigned in the line, the list of a loop, given by the environment, or none at all.
 * What only the shell knows (the output of a program, a file name pattern, what a sourced file sets) stays unknown.
 */

/** What a text of the line can become. `unset`: its variables that have no value (or an empty one), taken as "". */
export interface IShellTexts {
	readonly texts: readonly string[];
	readonly unset: readonly string[];
}

/** Values the shell sets itself, or that belong to a function or a script. */
const BY_SHELL = /^(?:_|\d+|BASH\w*|ZSH\w*|COLUMNS|COMP\w*|DIRSTACK|EPOCH\w*|EUID|FUNCNAME|GID|GROUPS|HISTCMD|HISTFILE|HOST|HOSTNAME|HOSTTYPE|IFS|LINENO|LINES|LOGNAME|MACHTYPE|OPTARG|OPTIND|OSTYPE|PATH|PIPESTATUS|PPID|PS\d|RANDOM|REPLY|SECONDS|SHELL|SHLVL|TERM|UID|USER|USERNAME|argv|fpath|path|pipestatus|status)$/;
/** The commands that set variables by name in a way that is not followed here. */
const SETS = '(?:read|mapfile|readarray|getopts|select|declare|typeset|local|export|readonly|integer|let|unset|vared|printf\\s+-v)';
const LOADS = /(?:^|[;&|({\n]|\b(?:then|do|else)\s)\s*(?:source|\.|eval)\s|\bset\s+-\w*a/;
const FOLDER = /(?:^|[\s;&|({])(?:cd|pushd|popd)(?=\s|$|[;&|)])/g;
const VARIABLE = /\$(?:\{([^{}]*)\}|([A-Za-z_]\w*)|\(\s*(pwd)\s*\)|)|`(?:\s*(pwd)\s*`)?/g;
const MAX_TEXTS = 40;

type Word = ICommandClass['segments'][number]['words'][number];

export class ShellValues {

	private readonly assigned = new Map<string, { readonly value: string; readonly dyn: boolean }[]>();
	private readonly open = new Set<string>();
	private readonly folders: number;

	/** `given`: the value a variable has when the line begins (OLDPWD and PWD: the folder it begins in). */
	constructor(private readonly line: string, segments: ICommandClass['segments'], private readonly given: (name: string) => string | undefined) {
		this.folders = [...line.matchAll(FOLDER)].length;
		segments.forEach(s => this.note([...s.words]));
	}

	private note(words: Word[]): void {
		const at = words.findIndex(w => w.quoted || !/^(?:[{}!]|then|do|else)$/.test(w.v));
		const from = at < 0 ? [] : words.slice(at);
		if (from[0]?.v === 'for' && from[2]?.v === 'in') {
			from.slice(3).forEach(w => this.add(from[1].v, w.v, w));
			return;
		}
		const declares = /^(?:export|readonly|local|declare|typeset)$/.test(from[0]?.v ?? '');
		if (!declares && !from.every(w => /^[A-Za-z_]\w*\+?=/.test(w.v))) {
			return; // (X=1 command: only that command gets it)
		}
		for (const w of from) {
			const m = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(w.v);
			if (m) {
				this.add(m[1], m[2], w);
			}
		}
	}

	private add(name: string, value: string, w: Word): void {
		if (w.dyn && !w.quoted && /[*?[]/.test(value) || !w.dyn && /[$`]/.test(value)) {
			this.open.add(name);
		}
		this.assigned.set(name, [...(this.assigned.get(name) ?? []), { value, dyn: w.dyn }]);
	}

	/** undefined: only the shell knows; []: it has no value. */
	private values(name: string, within: readonly string[]): readonly string[] | undefined {
		if (this.open.has(name) || within.includes(name)) {
			return undefined;
		}
		const known = this.assigned.get(name) ?? [];
		const loops = [...this.line.matchAll(new RegExp(`\\bfor\\s+${name}\\b`, 'g'))].length;
		const named = [...this.line.matchAll(new RegExp(`(?<![\\w$-])${name}\\+?=`, 'g'))].length;
		// (each place that sets it must be one that was read: one loop, or assignments only)
		if (loops ? loops > 1 || named || !known.length : named !== known.length) {
			return undefined;
		}
		if (!known.length && new RegExp(`\\b${SETS}\\b[^;|&\\n]*\\b${name}\\b`).test(this.line)) {
			return undefined;
		}
		if (known.length) {
			const all = known.map(k => k.dyn ? this.expand(k.value, [...within, name]) : { texts: [k.value], unset: [] });
			const texts = all.flatMap(x => x?.texts ?? []);
			return all.some(x => !x) ? undefined : [...new Set(texts.filter(t => t))];
		}
		if (name === 'OLDPWD' && this.folders > 1 || name === 'PWD' && this.folders || BY_SHELL.test(name)) {
			return undefined;
		}
		const value = this.given(name);
		return value ? [value] : LOADS.test(this.line) ? undefined : [];
	}

	/** What a text can become; undefined: only the shell knows. A text without a variable is itself. */
	expand(text: string, within: readonly string[] = []): IShellTexts | undefined {
		let texts = [''];
		const unset = new Set<string>();
		let last = 0;
		for (const m of text.matchAll(VARIABLE)) {
			const [, braces, plain, pwd1, pwd2] = m;
			const [, name, op, other] = /^([A-Za-z_]\w*)(?:(:?-)([\s\S]*))?$/.exec(braces ?? plain ?? (pwd1 || pwd2 ? 'PWD' : '')) ?? [];
			// (after a cd the folder it is in then: the caller resolves "." from there)
			let values = !name ? undefined : name === 'PWD' && this.folders && m.index === 0 && !within.length ? ['.'] : this.values(name, within);
			if (values && !values.length) {
				if (op) {
					const instead = this.expand(other, within);
					instead?.unset.forEach(n => unset.add(n));
					values = instead?.texts;
				} else {
					unset.add(name);
					values = [''];
				}
			}
			if (!values) {
				return undefined;
			}
			const before = text.slice(last, m.index);
			const next = values;
			texts = texts.flatMap(t => next.map(v => t + before + v));
			if (texts.length > MAX_TEXTS) {
				return undefined;
			}
			last = m.index + m[0].length;
		}
		return { texts: texts.map(t => t + text.slice(last)), unset: [...unset] };
	}
}

/**
 * The paths of a line with the values their variables have in it: several when a variable has several, the same path when only
 * the shell knows. `fromValue`: it was put together here. `whole`: a folder that is copied or packed with all that is in it
 * (not the place a copy goes to).
 */
export interface IPathWithValue extends ICommandPath {
	readonly fromValue?: true;
	readonly whole?: true;
}

export function pathsWithValues(cls: ICommandClass, values: ShellValues): IPathWithValue[] {
	const words = cls.segments.flatMap(s => s.words);
	// (in single quotes a "$" is a "$")
	const literal = (t: string) => words.some(w => w.v === t && !w.dyn) && !words.some(w => w.v === t && w.dyn);
	const textsOf = (t: string) => !/[$`]/.test(t) || literal(t) ? [t] : values.expand(t)?.texts;
	return cls.paths.flatMap((p, i): IPathWithValue[] => {
		const [before, after] = [cls.paths[i - 1], cls.paths[i + 1]];
		const goesTo = p.role === 'archive' && before?.role === 'archive' && after?.role !== 'archive' && cls.paths.some(x => x.role === 'write' && x.path === p.path);
		const path: IPathWithValue = p.role === 'archive' && !goesTo ? { ...p, whole: true } : p;
		let bases: string[][] = [[]];
		for (const b of p.base) {
			const texts = textsOf(b);
			if (!texts) {
				return [path];
			}
			bases = bases.flatMap(x => texts.map(t => [...x, t || '~'])).slice(0, MAX_TEXTS);
		}
		const texts = textsOf(p.path);
		if (!texts || texts.length === 1 && texts[0] === p.path && bases.length === 1 && bases[0].every((b, k) => b === p.base[k])) {
			return [path];
		}
		// (a cd to nothing goes home; any other path that is nothing is none)
		const ends = p.role === 'cd' ? texts.map(t => t || '~') : texts.filter(t => t);
		return bases.flatMap(base => ends.map((t): IPathWithValue => ({ ...path, path: t, base, fromValue: true }))).slice(0, MAX_TEXTS);
	});
}

/** The programs that take, move or remove a whole folder; PACKS: "/" can also be the folder they start in (tar -C /). */
const WHOLE = /^(?:cp|mv|rm|rsync|tar|zip|ditto|rmdir|trash|scp|gcp|gmv|grm)$/;
const PACKS = /^(?:tar|zip)$/;
const STARTS_IN_ROOT = /\s(?:-C|--directory)[\s=]*["']?\/["']?(?:\s|$)/;
/** The whole disk; on macOS also the volume with everything of the user. */
const DISKS = new Set(['/', '/System/Volumes/Data']);
/** What a pattern begins with: only one that means everything in the folder ("/*", not "/*.log"). */
const NOT_ALL = /^[^*?[\]{}]*[*?[\]{}]/;
const isAll = (path: string) => !NOT_ALL.test(path) || /(?:^|\/)[*.{},]+\/?$/.test(path) && !/[*?[\]{}].*\/./.test(path);

/** Where paths are: `home` and the folder the command begins in are absolute. */
export interface IPlaces {
	readonly home: string;
	readonly cwd: string;
	/** The absolute path of `path` as a command in `dir` means it; of a pattern the folder before it. */
	at(dir: string, path: string): string;
	/** `inner` is `outer` or lies in it. */
	isIn(inner: string, outer: string): boolean;
}

export interface IEmptiedPath {
	/** As it stands in the line. */
	readonly word: string;
	/** Its variables without a value; []: the line itself names the whole disk. */
	readonly unset: readonly string[];
	readonly becomes: string;
}

/**
 * A path of a copy, a move or a delete that is the whole disk, or that is a folder with everything of the user in it only
 * because a variable of it has no value: a copy of "$OUT/." without an OUT copies "/".
 */
export function emptiedPath(line: string, cls: ICommandClass, values: ShellValues, places: IPlaces): IEmptiedPath | undefined {
	const isDynamic = (t: string) => /[$`]/.test(t);
	const found = (word: string, base: readonly string[], anywhere: boolean): IEmptiedPath | undefined => {
		let dirs = [places.cwd];
		const unset = new Set<string>();
		const parts = [...base, word];
		for (const [i, part] of parts.entries()) {
			const x = isDynamic(part) ? values.expand(part) : { texts: [part], unset: [] };
			if (!x || anywhere && x.texts.some(t => !/^[/~]/.test(t))) {
				return undefined;
			}
			x.unset.forEach(n => unset.add(n));
			// (a cd to nothing goes home)
			if (i === base.length && !x.texts.some(isAll)) {
				return undefined;
			}
			dirs = dirs.flatMap(d => x.texts.map(t => places.at(d, t || (i < base.length ? '~' : '.')))).slice(0, MAX_TEXTS);
		}
		const becomes = dirs.map(d => d.replace(/(?<=.)\/+$/, '')).find(d => unset.size ? places.isIn(places.home, d) : DISKS.has(d));
		return becomes ? { word: unset.size && !isDynamic(word) ? parts.find(isDynamic)! : word, unset: [...unset], becomes } : undefined;
	};
	for (const p of cls.paths) {
		const hit = p.role === 'archive' || p.does ? found(p.path, p.base, false) : undefined;
		if (hit && (hit.unset.length || !STARTS_IN_ROOT.test(line))) {
			return hit;
		}
	}
	for (const segment of cls.segments) {
		// (in a loop, or behind sudo or X=1, the paths of a command are not read, and where it runs is not known)
		const { rest } = innerCommand([...segment.words]);
		const program = rest[0]?.v.replace(/^.*\//, '') ?? '';
		for (const w of WHOLE.test(program) ? rest.slice(1) : []) {
			const hit = w.dyn || !isDynamic(w.v) ? found(w.v, [], true) : undefined;
			if (hit && (hit.unset.length || !PACKS.test(program))) {
				return hit;
			}
		}
	}
	return undefined;
}

/** For the AI: why the command was not started, and what to do. */
export function emptiedPathText(hit: IEmptiedPath, home: string): string {
	if (!hit.unset.length) {
		return `Not run: "${hit.word}" is the whole disk ("${hit.becomes}"), and it is never copied, moved or deleted. Name the folder that is meant.`;
	}
	const one = hit.unset.length === 1;
	const place = hit.becomes === home ? `the user's home folder ("${home}")` : /^[\\/]$/.test(hit.becomes) ? 'the whole disk ("/")' : `"${hit.becomes}", which holds the user's home folder`;
	return `Not run: ${hit.unset.map(n => `$${n}`).join(' and ')} ${one ? 'has' : 'have'} no value in this command, so "${hit.word}" is ${place}. Give ${one ? 'it' : 'them'} a value in the same command, or write the folder itself.`;
}

/**
 * bash has no OLDPWD at the start (and does not take it from the environment); zsh begins with the folder it is in. The same
 * here, only for a line that uses it. In front of the first line, so its line numbers stay.
 */
export function withOldPwd(script: string): string {
	return /\bOLDPWD\b/.test(script) ? `OLDPWD=$PWD; ${script}` : script;
}
