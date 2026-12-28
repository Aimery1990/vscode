/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IProjectIndex } from './projectMapIndex.js';

/*
 * CI-201 (ANYAG-0871): the reference check of an AI's plan, the part that looks things up in one project map (no model
 * call). The AI wrote file paths and code names (a design document names `customModules/browser/componentPalette.ts`);
 * this says for each one whether it exists in the folder: a path by its end (any file whose path ends with it), a name
 * as a symbol of the map or (the node side) as a whole word in a file's text. Conservative: a path is only "missing"
 * when its folder exists in the project or a file of that name exists elsewhere (otherwise it may belong to another
 * project and is "not checked"). The extraction from the text and the messages are in aiAgent/common/referenceCheck.ts.
 */

export interface IPathRefQuery {
	/** As written, "/" separators, relative (absolute paths are made relative to the folder by the caller). */
	readonly path: string;
	/** A line (or the last line of a range) the text names; checked against the file's line count. */
	readonly line?: number;
}

export interface IReferenceQuery {
	readonly paths: readonly IPathRefQuery[];
	readonly names: readonly string[];
	/** AI-39: asked at the start of a run, where nobody waits long for it. */
	readonly before?: boolean;
	/** AI-39: the files whoever asks has changed: a name in one of them is there, whatever the maps know (no map is made of the computer's folder for temporary files). */
	readonly changed?: readonly string[];
}

export type RefState = 'found' | 'missing' | 'unchecked';

export interface IPathRefAnswer {
	readonly path: string;
	/** The line of the query (echoed). */
	readonly line?: number;
	readonly state: RefState;
	/** found: the file (relative to the folder) it resolved to. */
	readonly match?: string;
	/** found, with a line: false when the line is past the end of every matching file. */
	readonly lineOk?: boolean;
	/** The line count of the matching file (the longest of several). */
	readonly lines?: number;
	/** missing: the closest real thing ("customModules/common/componentPalette.ts", or "a.ts, which has componentPalette"). */
	readonly suggestion?: string;
}

export interface INameRefAnswer {
	readonly name: string;
	readonly state: RefState;
	/** found: where ("path:line"). */
	readonly where?: string;
	readonly suggestion?: string;
}

export interface IReferenceAnswer {
	readonly folder: string;
	readonly paths: readonly IPathRefAnswer[];
	readonly names: readonly INameRefAnswer[];
	/**
	 * AI-39: how much of the folder the answer knows, when that is not all of it: 'none' (its first map is still being
	 * built), 'part' (its map is older than it should be, or does not hold every file). Nothing is "missing" there.
	 */
	readonly knows?: 'none' | 'part';
}

/** The most references of one check (more are not looked up). */
export const REFERENCE_LIMITS = { refs: 200, searchMs: 4000, searchFiles: 60000, distance: 2 } as const;

function baseName(p: string): string {
	return p.slice(p.lastIndexOf('/') + 1);
}

function dirName(p: string): string {
	const i = p.lastIndexOf('/');
	return i < 0 ? '' : p.slice(0, i);
}

/** Files of the map whose path is `ref` or ends with "/ref". */
export function filesEndingWith(index: IProjectIndex, ref: string): { readonly p: string; readonly l?: number }[] {
	const tail = `/${ref}`;
	return index.files.filter(f => f.p === ref || f.p.endsWith(tail));
}

/** True when a folder of the map is `dir` or ends with "/dir". */
export function folderExists(index: IProjectIndex, dir: string): boolean {
	if (!dir) {
		return true;
	}
	const inner = `/${dir}/`;
	const start = `${dir}/`;
	return index.files.some(f => f.p.startsWith(start) || f.p.includes(inner));
}

/** Levenshtein distance, stopping early above `max` (returns max + 1). */
export function editDistance(a: string, b: string, max: number): number {
	if (Math.abs(a.length - b.length) > max) {
		return max + 1;
	}
	let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const cur = [i];
		let best = i;
		for (let j = 1; j <= b.length; j++) {
			const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
			cur.push(v);
			best = Math.min(best, v);
		}
		if (best > max) {
			return max + 1;
		}
		prev = cur;
	}
	return prev[b.length];
}

/** How many path segments two paths share from their ends (the closer file of several with the same name). */
function sharedTail(a: string, b: string): number {
	const x = a.split('/').reverse();
	const y = b.split('/').reverse();
	let n = 0;
	while (n < x.length && n < y.length && x[n] === y[n]) {
		n++;
	}
	// the folders the two paths share anywhere count a little (customModules/browser vs customModules/common)
	const shared = x.slice(1).filter(s => y.includes(s)).length;
	return n * 10 + shared;
}

/** The closest real file of a missing path: the same file name elsewhere, else a file name off by a letter or two. */
export function closestFile(index: IProjectIndex, ref: string): string | undefined {
	const name = baseName(ref);
	const same = index.files.filter(f => baseName(f.p) === name);
	if (same.length > 0) {
		return same.sort((a, b) => sharedTail(b.p, ref) - sharedTail(a.p, ref) || a.p.length - b.p.length)[0].p;
	}
	if (name.length < 6) {
		return undefined;
	}
	let best: { p: string; d: number } | undefined;
	const lower = name.toLowerCase();
	for (const f of index.files) {
		const n = baseName(f.p).toLowerCase();
		const d = editDistance(lower, n, REFERENCE_LIMITS.distance);
		if (d <= REFERENCE_LIMITS.distance && (!best || d < best.d || (d === best.d && sharedTail(f.p, ref) > sharedTail(best.p, ref)))) {
			best = { p: f.p, d };
		}
	}
	return best?.p;
}

/** Every symbol name of the map, with the first place it is defined. */
export function symbolPlaces(index: IProjectIndex): Map<string, string> {
	const out = new Map<string, string>();
	for (const f of index.files) {
		for (const s of f.y ?? []) {
			if (s[1] !== 'heading' && !out.has(s[0])) {
				out.set(s[0], `${f.p}:${s[2]}`);
			}
		}
	}
	return out;
}

/** The camelCase / snake_case words of a name, lower case, 3 letters or more ("pickStatus" -> pick, status). */
function nameWords(name: string): string[] {
	return name.replace(/^I(?=[A-Z])/, '').split(/(?<=[a-z0-9])(?=[A-Z])|_+/).map(w => w.toLowerCase()).filter(w => w.length >= 3);
}

/**
 * The closest symbol names of a missing name: other upper / lower case or off by a letter or two; else (at most two)
 * names that have all its words in the same order ("pickStatus" -> "pickTicketStatusForNote").
 */
export function closestSymbol(symbols: ReadonlyMap<string, string>, name: string): string | undefined {
	const lower = name.toLowerCase();
	let best: { n: string; d: number } | undefined;
	const max = Math.min(REFERENCE_LIMITS.distance, Math.max(1, Math.floor(name.length / 5)));
	for (const n of symbols.keys()) {
		const nl = n.toLowerCase();
		const d = nl === lower ? 0 : editDistance(lower, nl, max);
		if (d <= max && (!best || d < best.d)) {
			best = { n, d };
			if (d === 0) {
				break;
			}
		}
	}
	if (best) {
		return `${best.n} (${symbols.get(best.n)})`;
	}
	const words = nameWords(name);
	if (words.length < 2) {
		return undefined;
	}
	const hits: string[] = [];
	for (const n of symbols.keys()) {
		const nl = n.toLowerCase();
		let at = 0;
		if (words.every(w => { const i = nl.indexOf(w, at); at = i + w.length; return i >= 0; })) {
			hits.push(n);
		}
	}
	hits.sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
	return hits.length ? hits.slice(0, 2).map(n => `${n} (${symbols.get(n)})`).join(' or ') : undefined;
}

/**
 * The map's answer for the paths, and the names as far as the outlines go: names that are no symbol come back as
 * `unchecked` with no `where`, for the text search of the caller (node side), which turns them into found / missing.
 */
export function resolveReferences(index: IProjectIndex, query: IReferenceQuery, symbols = symbolPlaces(index)): IReferenceAnswer {
	const paths: IPathRefAnswer[] = [];
	for (const q of query.paths.slice(0, REFERENCE_LIMITS.refs)) {
		const ref = q.path.replace(/^\.\//, '').replace(/^\/+/, '');
		const hits = filesEndingWith(index, ref);
		if (hits.length > 0) {
			const lines = Math.max(...hits.map(h => h.l ?? 0));
			const lineOk = q.line === undefined || hits.some(h => h.l === undefined || q.line! <= h.l);
			paths.push({ path: q.path, ...(q.line !== undefined ? { line: q.line } : {}), state: 'found', match: hits.sort((a, b) => a.p.length - b.p.length)[0].p, lines, ...(q.line !== undefined ? { lineOk } : {}) });
			continue;
		}
		const suggestion = closestFile(index, ref);
		const dir = dirName(ref);
		// conservative: only "missing" when the path clearly points into this project. CI-214: a relative path that starts
		// at a top folder of the project (src/vs/foo/doesNotExist.ts, with src/ in the project) points into it too
		const top = ref.includes('/') && !/^[/~\\]|^[A-Za-z]:/.test(q.path) ? `${ref.slice(0, ref.indexOf('/'))}/` : undefined;
		const inProject = (dir !== '' && folderExists(index, dir)) || (suggestion !== undefined && baseName(suggestion) === baseName(ref)) || (top !== undefined && index.files.some(f => f.p.startsWith(top)));
		paths.push({ path: q.path, ...(q.line !== undefined ? { line: q.line } : {}), state: inProject ? 'missing' : 'unchecked', ...(suggestion ? { suggestion } : {}) });
	}
	const names: INameRefAnswer[] = [];
	for (const name of query.names.slice(0, REFERENCE_LIMITS.refs)) {
		const where = symbols.get(name);
		names.push(where ? { name, state: 'found', where } : { name, state: 'unchecked' });
	}
	return { folder: index.folder, paths, names };
}

/** Escapes a name for a regular expression. */
export function escapeRe(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The first line of `text` that has `word` as a whole word (1-based), or 0. */
export function wordLine(text: string, word: string): number {
	if (!text.includes(word)) {
		return 0;
	}
	const re = new RegExp(`(?<![\\w$])${escapeRe(word)}(?![\\w$])`);
	const lines = text.split('\n');
	for (let i = 0; i < lines.length; i++) {
		if (lines[i].includes(word) && re.test(lines[i])) {
			return i + 1;
		}
	}
	return 0;
}
