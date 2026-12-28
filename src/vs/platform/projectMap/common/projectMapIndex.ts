/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { FOLDER_INDEX_DIR, IIgnoreLayer, isBinaryName, isGeneratedName, isIgnored, NEVER_MAPPED_FOLDERS, parseIgnoreFile } from './projectIgnore.js';
import { countLines, formatOutline, hasOutlineRules, languageOf, looksGenerated, outlineOf, OutlineSymbol } from './projectOutline.js';

/*
 * CI-192 (ANYAG-0848): the project map of one folder: every file with its size, line count, language and outline, the
 * project's guide files and its build / test commands. Built with no model call by walking the folder (the rules of
 * .gitignore are followed; dependencies, build output and binary files are left out; CI-234: files that likely hold
 * secrets and the user's protected locations are not in the map at all, so the index file holds nothing protected). A later build reads only the files whose size or change time is new.
 * From the map come: the short "project overview" every AI run starts with, the folder tree and the symbol search of
 * the map tools. Everything here is pure (the file access is given), so the same input gives the same bytes.
 */

/** Raised when the stored form changes (an older cache is then rebuilt). */
/** CI-234: 4 = protected entries (secret files, the user's protected locations) are no longer in the map at all. */
export const PROJECT_MAP_VERSION = 4;

export const PROJECT_MAP_LIMITS = {
	/** Files in one map; more are left out and the map says so. */
	maxFiles: 150000,
	/** A larger file is listed with its size only (never read). */
	maxReadBytes: 2 * 1024 * 1024,
	/** A larger file gets its line count but no outline. */
	maxOutlineBytes: 1024 * 1024,
	/** Characters kept of each guide file (README, CLAUDE.md ...). */
	guideChars: 12000,
	/** A build stops after this long; what it has by then is the map (marked as not complete). */
	maxBuildMs: 120000,
	/** Files read at the same time. */
	concurrency: 48,
	/** Lines of one page of anyagent_project_map. */
	pageLines: 350,
	pageChars: 14000,
	/** Results of anyagent_find_symbol. */
	symbolHits: 30
} as const;

/** One file: path (relative, "/" separators), size, change time, lines, language, flag, outline. */
export interface IMapFile {
	readonly p: string;
	readonly s: number;
	readonly m: number;
	readonly l?: number;
	readonly g?: string;
	/** s: likely holds secrets (never read); b: binary; L: too large to read; g: generated (no outline). */
	readonly f?: 's' | 'b' | 'L' | 'g';
	readonly y?: readonly OutlineSymbol[];
}

export interface IMapGuide {
	readonly path: string;
	readonly lines: number;
	/** The start of the file (PROJECT_MAP_LIMITS.guideChars). */
	readonly text: string;
}

export interface IMapCommand {
	readonly run: string;
	/** What it runs (a package.json script), or where it comes from. */
	readonly what: string;
}

export interface IProjectIndex {
	readonly version: number;
	readonly folder: string;
	readonly builtAt: number;
	readonly buildMs: number;
	/** The commit of a git repository when the map was built. */
	readonly head?: string;
	readonly files: readonly IMapFile[];
	/** Folders left out (ignored, dependencies, build output), relative paths ending in "/". */
	readonly skipped: readonly string[];
	readonly truncated?: boolean;
	readonly guides: readonly IMapGuide[];
	readonly commands: readonly IMapCommand[];
	/** What the project is, from its README or its package file. */
	readonly intro: string;
}

export interface IProjectMapStats {
	readonly folder: string;
	readonly files: number;
	/** Files with at least one symbol in their outline. */
	readonly outlined: number;
	readonly symbols: number;
	readonly lines: number;
	readonly builtAt: number;
	readonly buildMs: number;
	/** Files taken from the previous map (not read again) and files read in the last build. */
	readonly reused: number;
	readonly read: number;
	readonly head?: string;
	readonly truncated: boolean;
	/** CI-199: the map file (`<workspace>/.agents/cache/code_map_<name>.json`; undefined: only in memory). */
	readonly mapFile?: string;
}

/** The file access the indexer needs (node: fs; tests: memory). Paths are absolute, joined with `sep`. */
export interface IIndexFs {
	readonly sep: string;
	readdir(dir: string): Promise<{ readonly name: string; readonly kind: 'file' | 'dir' | 'other' }[]>;
	stat(path: string): Promise<{ readonly size: number; readonly mtime: number } | undefined>;
	read(path: string): Promise<Uint8Array | undefined>;
}

export interface IBuildOptions {
	readonly previous?: IProjectIndex;
	/** True for a path (relative, "/" separators) that likely holds secrets: CI-234: left out of the map (not listed, not read). */
	isSecret(rel: string): boolean;
	/** CI-234: true for a path (relative, "/" separators) in a protected location the user added: left out of the map. */
	isLeftOut?(rel: string): boolean;
	readonly now: number;
	readonly head?: string;
}

function decode(bytes: Uint8Array): string {
	return new TextDecoder('utf-8').decode(bytes);
}

function hasNul(bytes: Uint8Array): boolean {
	const n = Math.min(bytes.length, 8000);
	for (let i = 0; i < n; i++) {
		if (bytes[i] === 0) {
			return true;
		}
	}
	return false;
}

function baseName(rel: string): string {
	return rel.slice(rel.lastIndexOf('/') + 1);
}

/** Builds the map of `folder` (reusing `previous` for files whose size and change time are the same). */
export async function buildProjectIndex(fs: IIndexFs, folder: string, o: IBuildOptions): Promise<{ index: IProjectIndex; reused: number; read: number }> {
	const started = Date.now();
	const root = folder.replace(/[/\\]+$/, '') || folder;
	const abs = (rel: string) => rel ? `${root}${fs.sep}${rel.split('/').join(fs.sep)}` : root;
	const previous = o.previous && o.previous.version === PROJECT_MAP_VERSION ? new Map(o.previous.files.map(f => [f.p, f])) : new Map<string, IMapFile>();
	const files: IMapFile[] = [];
	const skipped: string[] = [];
	let truncated = false;
	let reused = 0;
	let read = 0;
	// at most `concurrency` file system calls at a time
	let active = 0;
	const waiting: (() => void)[] = [];
	const limit = async <T>(fn: () => Promise<T>): Promise<T> => {
		if (active >= PROJECT_MAP_LIMITS.concurrency) {
			await new Promise<void>(resolve => waiting.push(resolve));
		}
		active++;
		try {
			return await fn();
		} finally {
			active--;
			waiting.shift()?.();
		}
	};
	const indexFile = async (rel: string): Promise<void> => {
		const name = baseName(rel);
		const st = await fs.stat(abs(rel));
		if (!st || files.length >= PROJECT_MAP_LIMITS.maxFiles || Date.now() - started > PROJECT_MAP_LIMITS.maxBuildMs) {
			truncated = truncated || !!st;
			return;
		}
		const base = { p: rel, s: st.size, m: Math.floor(st.mtime) };
		if (o.isSecret(rel) || o.isLeftOut?.(rel)) {
			// CI-234: protected: not in the map (the index file names nothing protected)
			return;
		}
		if (isBinaryName(name)) {
			files.push({ ...base, f: 'b' });
			return;
		}
		const lang = languageOf(rel);
		if (st.size > PROJECT_MAP_LIMITS.maxReadBytes) {
			files.push({ ...base, ...(lang ? { g: lang } : {}), f: 'L' });
			return;
		}
		const old = previous.get(rel);
		if (old && old.s === base.s && old.m === base.m && old.f !== 's') {
			reused++;
			files.push(old);
			return;
		}
		const bytes = await fs.read(abs(rel));
		read++;
		if (!bytes) {
			files.push(base);
			return;
		}
		if (hasNul(bytes)) {
			files.push({ ...base, f: 'b' });
			return;
		}
		const text = decode(bytes);
		const lines = countLines(text);
		if (isGeneratedName(name) || looksGenerated(text, lines)) {
			files.push({ ...base, l: lines, ...(lang ? { g: lang } : {}), f: 'g' });
			return;
		}
		// AI-39: a copy: the names are parts of the text, and each would keep the whole text of its file in memory (a folder
		// of 150,000 files took 2.2 GB instead of 0.6)
		const outline: OutlineSymbol[] = hasOutlineRules(rel) && st.size <= PROJECT_MAP_LIMITS.maxOutlineBytes ? JSON.parse(JSON.stringify(outlineOf(rel, text))) : [];
		files.push({ ...base, l: lines, ...(lang ? { g: lang } : {}), ...(outline.length ? { y: outline } : {}) });
	};
	const walk = async (rel: string, layers: readonly IIgnoreLayer[]): Promise<void> => {
		let entries: { readonly name: string; readonly kind: 'file' | 'dir' | 'other' }[];
		if (truncated) {
			return;
		}
		try {
			entries = await limit(() => fs.readdir(abs(rel)));
		} catch {
			return;
		}
		if (entries.some(e => e.kind === 'file' && e.name === '.gitignore')) {
			try {
				const bytes = await limit(() => fs.read(abs(rel ? `${rel}/.gitignore` : '.gitignore')));
				if (bytes) {
					layers = [...layers, { base: rel, rules: parseIgnoreFile(decode(bytes)) }];
				}
			} catch { /* no rules from it */ }
		}
		const jobs: Promise<void>[] = [];
		for (const e of entries) {
			const child = rel ? `${rel}/${e.name}` : e.name;
			if (e.kind === 'dir' && e.name === FOLDER_INDEX_DIR) {
				// UI-181: the folder's own index (`<folder>/.anyagent`) is never indexed (nor listed as left out)
				continue;
			}
			if (o.isLeftOut?.(child) || (e.kind === 'dir' && o.isSecret(`${child}/x`))) {
				// CI-234: a protected location (or a folder that likely holds secrets: .ssh, .aws ...): not in the map
				continue;
			}
			if (e.kind === 'dir') {
				// CI-198 / CI-199: a workspace's .agents/cache (the code maps) and .agents/projects (CI-198) are never mapped again
				if (NEVER_MAPPED_FOLDERS.has(e.name) || isIgnored(layers, child, true) || ((e.name === 'projects' || e.name === 'cache') && (rel === '.agents' || rel.endsWith('/.agents')))) {
					skipped.push(`${child}/`);
				} else {
					jobs.push(walk(child, layers));
				}
			} else if (e.kind === 'file' && e.name !== '.git' && !isIgnored(layers, child, false)) {
				jobs.push(limit(() => indexFile(child)).catch(() => undefined));
			}
		}
		await Promise.all(jobs);
	};
	await walk('', []);
	files.sort((a, b) => a.p < b.p ? -1 : a.p > b.p ? 1 : 0);
	skipped.sort();
	// guides and commands: small files of the project folder, read again on every build
	const byPath = new Map(files.map(f => [f.p, f]));
	const readText = async (rel: string): Promise<string | undefined> => {
		const f = byPath.get(rel);
		if (!f || f.f === 's' || f.f === 'b' || f.f === 'L') {
			return undefined;
		}
		try {
			const bytes = await fs.read(abs(rel));
			return bytes ? decode(bytes) : undefined;
		} catch {
			return undefined;
		}
	};
	const guides: IMapGuide[] = [];
	for (const path of guidePaths(files)) {
		const text = await readText(path);
		if (text !== undefined) {
			guides.push({ path, lines: countLines(text), text: text.length > PROJECT_MAP_LIMITS.guideChars ? text.slice(0, PROJECT_MAP_LIMITS.guideChars) : text });
		}
	}
	const texts = new Map<string, string>();
	for (const path of COMMAND_FILES) {
		const text = byPath.has(path) ? await readText(path) : undefined;
		if (text !== undefined) {
			texts.set(path, text);
		}
	}
	const rootNames = files.filter(f => !f.p.includes('/')).map(f => f.p);
	const commands = projectCommands(texts, rootNames);
	const readme = guides.find(g => /^readme(?:\.|$)/i.test(g.path));
	const intro = introOf(readme?.text, texts);
	const index: IProjectIndex = {
		version: PROJECT_MAP_VERSION, folder: root, builtAt: o.now, buildMs: Date.now() - started, ...(o.head ? { head: o.head } : {}),
		files, skipped: skipped.slice(0, 400), ...(truncated ? { truncated } : {}), guides, commands, intro
	};
	return { index, reused, read };
}

/**
 * CI-250 (ANYAG-1019): a stored map without the entries `isOut` names (a location that became protected after the map
 * was made): files, folders left out and guide texts; what the project is and its commands when they came from such a
 * file (the next build reads them again). Undefined: the map names nothing of it.
 */
export function withoutEntries(index: IProjectIndex, isOut: (rel: string) => boolean): IProjectIndex | undefined {
	const files = index.files.filter(f => !isOut(f.p));
	const skipped = (index.skipped ?? []).filter(s => !isOut(s.replace(/\/+$/, '')) && !isOut(`${s.replace(/\/+$/, '')}/x`));
	const guides = (index.guides ?? []).filter(g => !isOut(g.path));
	const fewerGuides = guides.length !== (index.guides ?? []).length;
	if (files.length === index.files.length && skipped.length === (index.skipped ?? []).length && !fewerGuides) {
		return undefined;
	}
	const source = fewerGuides || COMMAND_FILES.some(c => isOut(c));
	return { ...index, files, skipped, guides, ...(source ? { intro: '', commands: [] } : {}) };
}

/** True when the files of two maps are the same (then nothing needs to be written again). */
export function sameFiles(a: IProjectIndex, b: IProjectIndex): boolean {
	if (a.files.length !== b.files.length) {
		return false;
	}
	for (let i = 0; i < a.files.length; i++) {
		const x = a.files[i];
		const y = b.files[i];
		if (x !== y && (x.p !== y.p || x.s !== y.s || x.m !== y.m)) {
			return false;
		}
	}
	return true;
}

export function statsOf(index: IProjectIndex, reused = 0, read = 0, mapFile?: string): IProjectMapStats {
	let outlined = 0;
	let symbols = 0;
	let lines = 0;
	for (const f of index.files) {
		lines += f.l ?? 0;
		if (f.y?.length) {
			outlined++;
			symbols += f.y.length;
		}
	}
	return { folder: index.folder, files: index.files.length, outlined, symbols, lines, builtAt: index.builtAt, buildMs: index.buildMs, reused, read, ...(index.head ? { head: index.head } : {}), truncated: !!index.truncated, ...(mapFile ? { mapFile } : {}) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Guides, commands, what the project is
// ---------------------------------------------------------------------------------------------------------------------

/** The guide files whose start is kept in the map, most important first. */
export function guidePaths(files: readonly IMapFile[]): string[] {
	const names = new Set(files.map(f => f.p));
	const out: string[] = [];
	const add = (p: string | undefined) => { if (p && names.has(p) && !out.includes(p)) { out.push(p); } };
	const rootFile = (re: RegExp) => files.filter(f => !f.p.includes('/') && re.test(f.p)).map(f => f.p).sort((a, b) => a.length - b.length || (a < b ? -1 : 1))[0];
	add('CLAUDE.md');
	add('AGENTS.md');
	add('.github/copilot-instructions.md');
	add(rootFile(/^readme(?:\.(?:md|markdown|rst|txt))?$/i));
	add(rootFile(/^contributing(?:\.(?:md|markdown|rst|txt))?$/i));
	add(files.find(f => /^docs?\/(?:readme|index)\.md$/i.test(f.p))?.p);
	return out;
}

export const COMMAND_FILES: readonly string[] = ['package.json', 'Makefile', 'makefile', 'GNUmakefile', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'justfile', 'Justfile'];

const SCRIPT_ORDER: readonly string[] = ['build', 'compile', 'test', 'lint', 'typecheck', 'check', 'start', 'dev', 'watch', 'format', 'clean'];

function scriptRank(name: string): number {
	const i = SCRIPT_ORDER.findIndex(k => name === k);
	if (i >= 0) {
		return i;
	}
	const j = SCRIPT_ORDER.findIndex(k => name.startsWith(k) || name.includes(k));
	return j >= 0 ? 20 + j : 100;
}

function oneLine(text: string, max: number): string {
	const t = text.replace(/\s+/g, ' ').trim();
	return t.length > max ? `${t.slice(0, max - 3)}...` : t;
}

/** The build / test / lint commands a project declares (package.json scripts, Makefile targets ...) or implies. */
export function projectCommands(texts: ReadonlyMap<string, string>, rootNames: readonly string[]): IMapCommand[] {
	const out: IMapCommand[] = [];
	const has = (name: string) => rootNames.includes(name);
	const pkg = texts.get('package.json');
	if (pkg) {
		try {
			const scripts = (JSON.parse(pkg) as { scripts?: Record<string, unknown> }).scripts ?? {};
			const runner = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : 'npm';
			const names = Object.keys(scripts).filter(k => typeof scripts[k] === 'string').sort((a, b) => scriptRank(a) - scriptRank(b) || (a < b ? -1 : a > b ? 1 : 0));
			for (const name of names) {
				out.push({ run: `${runner} run ${name}`, what: oneLine(String(scripts[name]), 100) });
			}
		} catch { /* not JSON */ }
	}
	const make = texts.get('Makefile') ?? texts.get('makefile') ?? texts.get('GNUmakefile');
	if (make) {
		const seen = new Set<string>();
		for (const line of make.split(/\r?\n/)) {
			const m = /^([A-Za-z0-9][A-Za-z0-9_.-]*)\s*:(?!=)/.exec(line);
			if (m && !seen.has(m[1]) && !m[1].includes('%')) {
				seen.add(m[1]);
				out.push({ run: `make ${m[1]}`, what: 'Makefile target' });
			}
		}
	}
	const just = texts.get('justfile') ?? texts.get('Justfile');
	if (just) {
		for (const line of just.split(/\r?\n/)) {
			const m = /^([a-z][\w-]*)(?:\s+[^:=]*)?:(?!=)/.exec(line);
			if (m) {
				out.push({ run: `just ${m[1]}`, what: 'justfile recipe' });
			}
		}
	}
	const py = texts.get('pyproject.toml');
	if (py) {
		if (/^\[tool\.poetry\]/m.test(py)) {
			out.push({ run: 'poetry install', what: 'pyproject.toml uses Poetry' });
		}
		if (/^\[tool\.pytest/m.test(py) || has('pytest.ini') || has('conftest.py')) {
			out.push({ run: 'python -m pytest', what: 'pytest is set up in the project' });
		}
		if (/^\[tool\.ruff/m.test(py)) {
			out.push({ run: 'ruff check .', what: 'pyproject.toml sets up ruff' });
		}
		if (/^\[tool\.mypy/m.test(py)) {
			out.push({ run: 'mypy .', what: 'pyproject.toml sets up mypy' });
		}
	} else if (has('pytest.ini') || has('tox.ini') || has('setup.py')) {
		out.push(has('tox.ini') ? { run: 'tox', what: 'tox.ini' } : { run: 'python -m pytest', what: 'the usual test command of a Python project' });
	}
	if (texts.has('Cargo.toml')) {
		out.push({ run: 'cargo build', what: 'Cargo.toml (Rust)' }, { run: 'cargo test', what: 'Cargo.toml (Rust)' });
	}
	if (texts.has('go.mod')) {
		out.push({ run: 'go build ./...', what: 'go.mod (Go)' }, { run: 'go test ./...', what: 'go.mod (Go)' });
	}
	if (has('pom.xml')) {
		out.push({ run: 'mvn package', what: 'pom.xml (Maven)' }, { run: 'mvn test', what: 'pom.xml (Maven)' });
	}
	if (has('build.gradle') || has('build.gradle.kts')) {
		out.push({ run: `${has('gradlew') ? './gradlew' : 'gradle'} build`, what: 'Gradle build file' }, { run: `${has('gradlew') ? './gradlew' : 'gradle'} test`, what: 'Gradle build file' });
	}
	if (rootNames.some(n => /\.(?:sln|csproj)$/.test(n))) {
		out.push({ run: 'dotnet build', what: '.NET project file' }, { run: 'dotnet test', what: '.NET project file' });
	}
	if (has('CMakeLists.txt')) {
		out.push({ run: 'cmake -S . -B build && cmake --build build', what: 'CMakeLists.txt' });
	}
	return out;
}

/** What the project is, in a few sentences: the first prose of the README, or the description of its package file. */
export function introOf(readme: string | undefined, texts: ReadonlyMap<string, string>): string {
	if (readme) {
		const parts: string[] = [];
		let fence = false;
		let size = 0;
		for (const raw of readme.split(/\r?\n/)) {
			const line = raw.trim();
			if (/^(?:```|~~~)/.test(line)) {
				fence = !fence;
				continue;
			}
			if (fence || /^(?:<|!\[|\[!\[|\||[-=*_]{3,}$)/.test(line)) {
				continue;
			}
			if (!line) {
				if (size > 250) {
					break;
				}
				continue;
			}
			if (/^#{2,}\s/.test(line) && size > 0) {
				break;
			}
			const clean = line.replace(/^#+\s*/, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, '').replace(/[*_`]{1,3}/g, '').trim();
			if (clean) {
				parts.push(clean);
				size += clean.length + 1;
			}
			if (size > 700) {
				break;
			}
		}
		const text = oneLine(parts.join(' '), 700);
		if (text.length > 20) {
			return text;
		}
	}
	const pkg = texts.get('package.json');
	if (pkg) {
		try {
			const j = JSON.parse(pkg) as { name?: unknown; description?: unknown };
			const d = typeof j.description === 'string' ? j.description : '';
			if (d || typeof j.name === 'string') {
				return oneLine(`${typeof j.name === 'string' ? j.name : ''}${d ? `: ${d}` : ''}`, 400);
			}
		} catch { /* not JSON */ }
	}
	for (const file of ['pyproject.toml', 'Cargo.toml']) {
		const m = /^description\s*=\s*"([^"]+)"/m.exec(texts.get(file) ?? '');
		if (m) {
			return oneLine(m[1], 400);
		}
	}
	return '';
}

// ---------------------------------------------------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------------------------------------------------

interface IDirNode {
	readonly path: string;
	/** Files in the folder and below. */
	count: number;
	lines: number;
	readonly langs: Map<string, number>;
	readonly dirs: Map<string, IDirNode>;
	readonly files: IMapFile[];
}

function newDir(path: string): IDirNode {
	return { path, count: 0, lines: 0, langs: new Map(), dirs: new Map(), files: [] };
}

function dirTree(index: IProjectIndex): IDirNode {
	const root = newDir('');
	for (const f of index.files) {
		const segs = f.p.split('/');
		let node = root;
		const bump = (n: IDirNode) => {
			n.count++;
			n.lines += f.l ?? 0;
			if (f.g) {
				n.langs.set(f.g, (n.langs.get(f.g) ?? 0) + 1);
			}
		};
		bump(root);
		for (let i = 0; i < segs.length - 1; i++) {
			const path = segs.slice(0, i + 1).join('/');
			let next = node.dirs.get(segs[i]);
			if (!next) {
				next = newDir(path);
				node.dirs.set(segs[i], next);
			}
			node = next;
			bump(node);
		}
		node.files.push(f);
	}
	return root;
}

function num(n: number): string {
	return n.toLocaleString('en-US');
}

function filesWord(n: number): string {
	return `${num(n)} ${n === 1 ? 'file' : 'files'}`;
}

const DATA_LANGS = new Set(['JSON', 'YAML', 'TOML', 'XML', 'Text', 'Markdown']);

function mainLangs(langs: ReadonlyMap<string, number>, max: number, withCounts: boolean): string {
	const all = [...langs.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
	// code first: data formats only when there is no code
	const code = all.filter(e => !DATA_LANGS.has(e[0]));
	return (code.length ? code : all).slice(0, max).map(e => withCounts ? `${e[0]} ${num(e[1])}` : e[0]).join(', ');
}

/** A folder with a single sub-folder and no files of its own is shown as one line ("src/vs/"). */
function collapse(node: IDirNode): IDirNode {
	while (node.files.length === 0 && node.dirs.size === 1) {
		node = [...node.dirs.values()][0];
	}
	return node;
}

function layoutLines(root: IDirNode, maxLines: number): string[] {
	interface IRow { readonly node: IDirNode; readonly level: number; children?: IRow[]; more?: number }
	const rowsOf = (parent: IDirNode, level: number, cap: number): { rows: IRow[]; more: number } => {
		const kids = [...parent.dirs.values()].map(collapse);
		const kept = kids.length > cap ? [...kids].sort((a, b) => b.count - a.count || (a.path < b.path ? -1 : 1)).slice(0, cap) : kids;
		kept.sort((a, b) => a.path < b.path ? -1 : 1);
		return { rows: kept.map(node => ({ node, level })), more: kids.length - kept.length };
	};
	const top = rowsOf(root, 0, 40);
	const all: IRow[] = [...top.rows];
	let lines = top.rows.length + (top.more ? 1 : 0);
	// open the largest folder that is still closed until the lines are used up
	for (; ;) {
		let best: IRow | undefined;
		for (const r of all) {
			if (!r.children && r.node.dirs.size > 0 && r.node.count >= 30 && r.level < 4 && (!best || r.node.count > best.node.count || r.node.count === best.node.count && r.node.path < best.node.path)) {
				best = r;
			}
		}
		if (!best) {
			break;
		}
		const sub = rowsOf(best.node, best.level + 1, 12);
		if (lines + sub.rows.length + (sub.more ? 1 : 0) > maxLines) {
			best.children = [];
			continue;
		}
		best.children = sub.rows;
		best.more = sub.more;
		all.push(...sub.rows);
		lines += sub.rows.length + (sub.more ? 1 : 0);
	}
	const out: string[] = [];
	const print = (rows: readonly IRow[], more: number, level: number) => {
		for (const r of rows) {
			const langs = mainLangs(r.node.langs, 3, false);
			out.push(`${'  '.repeat(r.level)}- ${r.node.path}/: ${filesWord(r.node.count)}${langs ? ` (${langs})` : ''}`);
			if (r.children?.length) {
				print(r.children, r.more ?? 0, r.level + 1);
			}
		}
		if (more > 0) {
			out.push(`${'  '.repeat(level)}- (${num(more)} more folders)`);
		}
	};
	print(top.rows, top.more, 0);
	return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// The project overview (the start of every AI run)
// ---------------------------------------------------------------------------------------------------------------------

function cutAtLine(text: string, max: number): { text: string; cut: boolean } {
	if (text.length <= max) {
		return { text: text.replace(/\s+$/, ''), cut: false };
	}
	const head = text.slice(0, max);
	const nl = head.lastIndexOf('\n');
	return { text: (nl > max * 0.5 ? head.slice(0, nl) : head).replace(/\s+$/, ''), cut: true };
}

/**
 * The overview of one folder for a system prompt, at most `budgetChars` characters: what the project is, its size and
 * languages, its guide files (the AI guides CLAUDE.md / AGENTS.md / copilot-instructions.md with their text as far as
 * the budget goes), its commands and its folders. No times and no counters of the build: the same files give the same
 * bytes, so a provider's prompt cache keeps hitting.
 */
export function buildOverview(index: IProjectIndex, budgetChars: number): string {
	const budget = Math.max(600, budgetChars);
	const root = dirTree(index);
	const stats = statsOf(index);
	const out: string[] = [];
	out.push(`PROJECT OVERVIEW: ${index.folder}`);
	const langs = mainLangs(root.langs, 6, true);
	out.push(`Size: ${num(stats.files)} files, ${num(stats.lines)} lines${langs ? `. Languages by files: ${langs}` : ''}. ${num(stats.outlined)} files have an outline (${num(stats.symbols)} symbols).${index.truncated ? ' The folder has more files than the map holds.' : ''}`);
	if (index.intro) {
		out.push(`About: ${index.intro}`);
	}
	const guideNames = index.guides.map(g => `${g.path} (${num(g.lines)} lines)`);
	const docs = [...root.dirs.entries()].filter(([name]) => /^docs?$/i.test(name)).map(([, d]) => d);
	for (const d of docs) {
		const names = index.files.filter(f => f.p.startsWith(`${d.path}/`) && /\.(?:md|rst|txt|adoc)$/i.test(f.p)).map(f => f.p.slice(d.path.length + 1));
		guideNames.push(`${d.path}/ (${filesWord(d.count)}${names.length ? `: ${oneLine(names.slice(0, 12).join(', '), 300)}${names.length > 12 ? ', ...' : ''}` : ''})`);
	}
	const nested = index.files.filter(f => f.p.includes('/') && /(?:^|\/)(?:CLAUDE|AGENTS)\.md$/.test(f.p)).map(f => f.p);
	if (nested.length) {
		guideNames.push(`also: ${oneLine(nested.slice(0, 5).join(', '), 400)}${nested.length > 5 ? `, ... (${nested.length} in all)` : ''}`);
	}
	if (guideNames.length) {
		out.push(`Guide files (read the ones your task touches): ${guideNames.join('; ')}`);
	}
	if (index.commands.length) {
		const max = Math.max(4, Math.min(14, Math.floor(budget * 0.12 / 70)));
		const shown = index.commands.slice(0, max);
		out.push(`Commands the project declares:\n${shown.map(c => `- ${c.run}  (${c.what})`).join('\n')}${index.commands.length > shown.length ? `\n- (${index.commands.length - shown.length} more: see ${index.commands[0].run.startsWith('make') ? 'Makefile' : 'package.json'})` : ''}`);
	}
	const rootFiles = root.files.map(f => f.p);
	if (rootFiles.length) {
		out.push(`Files in the project folder: ${oneLine(rootFiles.slice(0, 30).join(', '), 600)}${rootFiles.length > 30 ? `, ... (${rootFiles.length} in all)` : ''}`);
	}
	const layout = layoutLines(root, Math.max(6, Math.min(70, Math.floor(budget * 0.3 / 55))));
	if (layout.length) {
		out.push(`Folders (files inside, main languages):\n${layout.join('\n')}`);
	}
	if (index.skipped.length) {
		const topSkipped = index.skipped.filter(s => !s.slice(0, -1).includes('/'));
		const shown = (topSkipped.length ? topSkipped : index.skipped).slice(0, 12);
		out.push(`Not in the map (ignored, dependencies or build output): ${shown.join(', ')}${index.skipped.length > shown.length ? `, and ${index.skipped.length - shown.length} more folders` : ''}`);
	}
	let text = out.join('\n');
	// the AI guides with their text, as far as the budget goes
	const withText = index.guides.filter(g => /(?:^|\/)(?:CLAUDE\.md|AGENTS\.md|copilot-instructions\.md)$/.test(g.path) && g.text.trim());
	let left = budget - text.length;
	for (let i = 0; i < withText.length; i++) {
		const share = Math.floor(left / (withText.length - i)) - 120;
		if (share < 300) {
			break;
		}
		const g = withText[i];
		const c = cutAtLine(g.text, share);
		const block = `\n--- ${g.path} ---\n${c.text}${c.cut || g.text.length >= PROJECT_MAP_LIMITS.guideChars ? `\n(cut here: read ${g.path} for the rest)` : ''}`;
		text += block;
		left -= block.length;
	}
	return text.length > budget ? `${cutAtLine(text, budget - 40).text}\n(overview cut to fit)` : text;
}

// ---------------------------------------------------------------------------------------------------------------------
// The tree of anyagent_project_map
// ---------------------------------------------------------------------------------------------------------------------

function sizeWords(bytes: number): string {
	return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} bytes`;
}

/** One line for a file: "path (TypeScript, 240 lines)". */
export function fileLine(f: IMapFile, shown = f.p): string {
	if (f.f === 's') {
		return `${shown} [likely holds secrets: not readable]`;
	}
	if (f.f === 'b') {
		return `${shown} (binary, ${sizeWords(f.s)})`;
	}
	if (f.f === 'L') {
		return `${shown} (${f.g ? `${f.g}, ` : ''}${sizeWords(f.s)}: too large for the map)`;
	}
	const parts = [f.g, f.l !== undefined ? `${num(f.l)} lines` : sizeWords(f.s), f.f === 'g' ? 'generated' : ''].filter(Boolean);
	return `${shown} (${parts.join(', ')})`;
}

export interface ISubtreeRequest {
	/** A folder or file of the project (relative, "/" separators); '' = the project folder. */
	readonly path: string;
	/** Folder levels shown below `path` (1 = its own files and folders). */
	readonly depth: number;
	/** Undefined: outlines are shown when the part has at most 60 files. */
	readonly withSymbols?: boolean;
	/** 1-based. */
	readonly page: number;
}

export interface ISubtreeResult {
	readonly found: boolean;
	readonly text: string;
	readonly files: number;
	readonly withSymbols: boolean;
	readonly page: number;
	readonly pages: number;
	/** Close paths when `path` is not in the map. */
	readonly suggestions?: readonly string[];
}

/** The part of the map under a folder (or one file) as text lines, in pages. */
export function subtreeText(index: IProjectIndex, r: ISubtreeRequest): ISubtreeResult {
	const path = r.path.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+|\/+$/g, '').replace(/^\.$/, '');
	const file = index.files.find(f => f.p === path);
	if (file) {
		const lines = [fileLine(file), ...formatOutline(file.y ?? [], '  ')];
		return { found: true, text: lines.join('\n'), files: 1, withSymbols: true, page: 1, pages: 1 };
	}
	let node: IDirNode | undefined = dirTree(index);
	for (const seg of path ? path.split('/') : []) {
		node = node?.dirs.get(seg);
	}
	if (!node) {
		const last = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
		const seen = new Set<string>();
		for (const f of index.files) {
			const segs = f.p.split('/');
			for (let i = 0; i < segs.length && seen.size < 8; i++) {
				if (segs[i].toLowerCase().includes(last)) {
					seen.add(segs.slice(0, i + 1).join('/') + (i < segs.length - 1 ? '/' : ''));
				}
			}
			if (seen.size >= 8) {
				break;
			}
		}
		return { found: false, text: '', files: 0, withSymbols: false, page: 1, pages: 1, suggestions: [...seen] };
	}
	const depth = Math.max(1, Math.min(12, Math.floor(r.depth) || 2));
	const withSymbols = r.withSymbols ?? node.count <= 60;
	const lines: string[] = [];
	const walk = (n: IDirNode, level: number) => {
		const pad = '  '.repeat(level - 1);
		for (const d of [...n.dirs.values()].sort((a, b) => a.path < b.path ? -1 : 1)) {
			const langs = mainLangs(d.langs, 3, false);
			lines.push(`${pad}${d.path}/ (${filesWord(d.count)}${langs ? `: ${langs}` : ''})`);
			if (level < depth) {
				walk(d, level + 1);
			}
		}
		for (const f of n.files) {
			lines.push(`${pad}${fileLine(f)}`);
			if (withSymbols && f.y?.length) {
				lines.push(...formatOutline(f.y, `${pad}  `));
			}
		}
	};
	walk(node, 1);
	// pages by lines and characters
	const pages: string[][] = [[]];
	let chars = 0;
	for (const line of lines) {
		let cur = pages[pages.length - 1];
		if (cur.length >= PROJECT_MAP_LIMITS.pageLines || chars + line.length + 1 > PROJECT_MAP_LIMITS.pageChars && cur.length > 0) {
			cur = [];
			pages.push(cur);
			chars = 0;
		}
		cur.push(line);
		chars += line.length + 1;
	}
	const page = Math.max(1, Math.min(pages.length, Math.floor(r.page) || 1));
	return { found: true, text: pages[page - 1].join('\n'), files: node.count, withSymbols, page, pages: pages.length };
}

// ---------------------------------------------------------------------------------------------------------------------
// Symbol search
// ---------------------------------------------------------------------------------------------------------------------

export interface ISymbolHit {
	readonly path: string;
	readonly name: string;
	readonly kind: string;
	readonly line: number;
	readonly end: number;
	readonly parent?: string;
	/** 0: the exact name; 1: the same name in other upper / lower case; 2: starts with it; 3: contains it. */
	readonly match: number;
}

const KIND_RANK: Readonly<Record<string, number>> = { class: 0, interface: 0, struct: 0, trait: 0, enum: 0, type: 0, function: 0, namespace: 1, impl: 1, method: 2, const: 2, macro: 2, heading: 4 };

function isTestPath(p: string): boolean {
	return /(?:^|\/)(?:tests?|__tests__|spec|fixtures?|mocks?)\//i.test(p) || /(?:\.|_)(?:test|spec)\.\w+$/i.test(p) || /_test\.\w+$/.test(p);
}

/** Where a symbol is defined: `name` may be "Class.method"; `kind` limits the kind (class, function, method ...). */
export function findSymbols(index: IProjectIndex, name: string, kind?: string): { hits: ISymbolHit[]; total: number } {
	const parts = name.trim().split(/\.|::|#/).filter(Boolean);
	const wanted = parts.length ? parts[parts.length - 1] : '';
	const owner = parts.length > 1 ? parts[parts.length - 2].toLowerCase() : undefined;
	const lower = wanted.toLowerCase();
	const k = kind?.trim().toLowerCase();
	const hits: ISymbolHit[] = [];
	if (!lower) {
		return { hits, total: 0 };
	}
	for (const f of index.files) {
		for (const s of f.y ?? []) {
			const n = s[0];
			const nl = n.toLowerCase();
			const match = n === wanted ? 0 : nl === lower ? 1 : nl.startsWith(lower) ? 2 : nl.includes(lower) ? 3 : -1;
			if (match < 0 || (k && s[1] !== k && !(k === 'function' && s[1] === 'method')) || (owner && (s[5] ?? '').toLowerCase() !== owner)) {
				continue;
			}
			if (s[1] === 'heading' && k !== 'heading' && match > 1) {
				continue;
			}
			hits.push({ path: f.p, name: n, kind: s[1], line: s[2], end: s[3], ...(s[5] ? { parent: s[5] } : {}), match });
		}
	}
	hits.sort((a, b) => a.match - b.match
		|| (KIND_RANK[a.kind] ?? 3) - (KIND_RANK[b.kind] ?? 3)
		|| Number(isTestPath(a.path)) - Number(isTestPath(b.path))
		|| a.name.length - b.name.length
		|| a.path.length - b.path.length
		|| (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
	return { hits: hits.slice(0, PROJECT_MAP_LIMITS.symbolHits), total: hits.length };
}

/** A symbol of a file's outline by name ("name" or "Class.name"): every match, the exact ones first. */
export function symbolsNamed(outline: readonly OutlineSymbol[], name: string): OutlineSymbol[] {
	const t = name.trim();
	const dot = Math.max(t.lastIndexOf('.'), t.lastIndexOf('#'));
	const owner = dot > 0 ? t.slice(0, dot) : undefined;
	const wanted = dot > 0 ? t.slice(dot + 1) : t;
	const exact = outline.filter(s => s[0] === wanted && (!owner || s[5] === owner));
	return exact.length ? exact : outline.filter(s => s[0].toLowerCase() === wanted.toLowerCase() && (!owner || (s[5] ?? '').toLowerCase() === owner.toLowerCase()));
}

// ---------------------------------------------------------------------------------------------------------------------
// The readable summary ("Open map")
// ---------------------------------------------------------------------------------------------------------------------

/** The map as a Markdown file a person can read: the overview, every folder, and the outlines up to `maxChars`. */
export function summaryMarkdown(index: IProjectIndex, stats: IProjectMapStats, maxChars = 1500000): string {
	const out: string[] = [];
	out.push(`# Project map: ${index.folder}`, '');
	out.push('AnyAgent builds this map from the files of the folder (no AI is used) and gives it to the AI: a short overview at the start of every run, and the tools anyagent_project_map, anyagent_find_symbol and anyagent_file_outline. This file is written again on every build, so changes made here are lost.', '');
	out.push(`- Files: ${num(stats.files)} (${num(stats.outlined)} with an outline, ${num(stats.symbols)} symbols, ${num(stats.lines)} lines)`);
	out.push(`- Built: ${new Date(index.builtAt).toISOString()} in ${num(index.buildMs)} ms (${num(stats.read)} files read, ${num(stats.reused)} taken from the previous map)`);
	if (index.head) {
		out.push(`- Git commit: ${index.head}`);
	}
	out.push('', '## What the AI is given at the start of a run', '', '```text', buildOverview(index, 24000), '```', '');
	const root = dirTree(index);
	out.push('## Folders', '');
	const dirs = (n: IDirNode) => {
		for (const d of [...n.dirs.values()].sort((a, b) => a.path < b.path ? -1 : 1)) {
			out.push(`- ${d.path}/: ${filesWord(d.count)}, ${num(d.lines)} lines${d.langs.size ? ` (${mainLangs(d.langs, 3, true)})` : ''}`);
			dirs(d);
		}
	};
	dirs(root);
	if (index.skipped.length) {
		out.push('', '## Not in the map', '', ...index.skipped.map(s => `- ${s}`));
	}
	out.push('', '## Files and outlines', '', '```text');
	let chars = out.join('\n').length;
	let shown = 0;
	for (const f of index.files) {
		const lines = [fileLine(f), ...formatOutline(f.y ?? [], '  ')];
		const size = lines.reduce((a, l) => a + l.length + 1, 0);
		if (chars + size > maxChars) {
			break;
		}
		out.push(...lines);
		chars += size;
		shown++;
	}
	out.push('```');
	if (shown < index.files.length) {
		out.push('', `The list stops here: ${num(index.files.length - shown)} more files are in the map (index.json in this folder has all of them).`);
	}
	return `${out.join('\n')}\n`;
}
