/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { INameRefAnswer, IPathRefAnswer, IPathRefQuery, IReferenceAnswer, IReferenceQuery, RefState } from '../../../../platform/projectMap/common/projectReferences.js';

/*
 * CI-201 (ANYAG-0871): the reference check. An AI's plan is CHECKED, not taken as true: when an AI Agent says it is done,
 * the file paths and code names it wrote (in its final answer and in the documents it wrote in this run, e.g. a design
 * document) are looked up in the project map of its folders, with no model call. A path or name that clearly does not
 * exist is sent back to the agent (where it appears, the closest real match), at most REFERENCE_RECHECKS times; after
 * that the run finishes with a visible note of what is still not verified.
 * Conservative: only text that is clearly code (a path with a code file extension, a `backticked` code name) is checked;
 * what the text marks as new (under a "New files" heading or its Chinese word, or "new" on the same line) is not, nor what the
 * run itself created, nor names from the goal, nor tool names. A path that does not point into the folders is "not
 * checked", never "not found". The look-up itself: platform/projectMap/common/projectReferences.ts.
 */

/** The trace label of the check's step (a sub-step with no model). */
export const REFERENCE_CHECK = 'reference_check';

/** The "model" pill of the step: the check is done by AnyAgent itself. */
export const REFERENCE_CHECK_BY = 'no model';

/** How many times a run is sent back to fix its references; then it finishes with a note. */
export const REFERENCE_RECHECKS = 2;

/** One text that is checked: the final answer, or a document the run wrote. */
export interface IRefSource {
	/** How the source is named in messages ("the final answer", "docs/design.md"). */
	readonly name: string;
	readonly text: string;
}

export interface IExtractedRef {
	readonly kind: 'path' | 'name';
	/** As written (a path with its line, or the backticked text). */
	readonly text: string;
	/** path: without the line. */
	readonly path?: string;
	/** path: the line (the last line of a range) it names. */
	readonly line?: number;
	/** name: the parts that are looked up (each that looks like code: "IQuickNotesService", "getTicketTypes"). */
	readonly parts?: readonly string[];
	readonly source: string;
	/** The line of the source it is on (1-based). */
	readonly sourceLine: number;
}

/** File extensions of code (and package / config JSON): only paths with one of these are checked. */
const CODE_EXT = 'ts|tsx|mts|cts|js|jsx|mjs|cjs|py|go|rs|java|kt|kts|swift|c|h|cc|cpp|hpp|cs|rb|php|css|scss|less|html|vue|svelte|sh|json|sql|scala|dart|lua';
// allow-any-unicode-next-line
const PATH_RE = new RegExp(`(?<![\\w@.~/:\\\\-])(\\/?(?:[\\w@~-][\\w@.~-]*\\/)*[\\w@~-][\\w@.~-]*\\.(?:${CODE_EXT}))(?![\\w/\\\\-])(?::(\\d+)(?:\\s*[-–]\\s*(\\d+))?|\\x60?\\s*[(（]\\s*:\\s*(\\d+)(?:\\s*[-–]\\s*(\\d+))?)?`, 'g');
const URL_RE = /\b[a-z][\w+.-]*:\/\/[^\s)`'"<>]+/gi;
// allow-any-unicode-next-line
const NEW_WORDS = /新建|新增|新文件|新加|待创建|要创建|将创建|\bnew\b|\bto (?:be )?created?\b|\bwill (?:add|create)\b|\bcreate\b/i;
// allow-any-unicode-next-line
const CHANGE_WORDS = /修改|改动|已有|现有|既有|\bmodif|\bchange|\bexisting\b|\bupdate|\bedit\b/i;
const DECLARED = /\b(?:interface|class|function|def|type|enum|struct|trait|const|let|var|fn)\s+([A-Za-z_$][\w$]*)/g;
const GLOBALS = new Set(['window', 'document', 'console', 'process', 'this', 'self', 'globalThis', 'JSON', 'Math', 'Object', 'Array', 'Promise', 'String', 'Number', 'Date']);

/**
 * CI-214 (ANYAG-0920): folder and config names every project has; in backticks they are not the AI's own code names
 * (`node_modules`, `__pycache__`, a package.json key), so they are never checked.
 */
const WELL_KNOWN_NAMES = new Set(['node_modules', 'bower_components', 'jspm_packages', '__pycache__', '__init__', '__main__', '__tests__', '__mocks__', 'site_packages', 'dist_packages', 'compilerOptions', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'bundledDependencies', 'packageManager']);
/** CI-214: a backticked file name with one of these extensions is a file (`design_reader_component.md`), not a code name. */
const FILE_EXT_NAME = /\.(?:md|markdown|mdx|txt|rst|adoc|yml|yaml|toml|ini|cfg|conf|lock|log|csv|tsv|xml|env|properties|png|jpe?g|gif|svg|webp|ico|pdf|zip|gz|tgz|map|bak|tmp|db|sqlite)$/i;

/**
 * CI-214 (ANYAG-0920): what this run's tool results showed (ticket values, settings, folder listings, file contents):
 * a name or path that appeared there is real, so it is never sent back. Only results that did not fail count (the
 * error of a read of a made-up file names that file).
 */
export class SeenInToolResults {
	private readonly words = new Set<string>();
	private readonly paths = new Set<string>();
	private readonly own = new Map<string, INameRefAnswer>();

	/**
	 * After every tool call of the run (`failed`: an error result, not taken). What the call's own arguments asked for
	 * is not taken from its result: a search for a made-up name echoes the name ("no symbol named x"), which proves nothing
	 * (that name is still looked up in the project map).
	 */
	add(text: string, failed = false, args?: unknown): void {
		if (failed || !text) {
			return;
		}
		const asked = args === undefined ? undefined : SeenInToolResults.tokens(typeof args === 'string' ? args : JSON.stringify(args) ?? '');
		const got = SeenInToolResults.tokens(text);
		got.words.forEach(w => { if (!asked?.words.has(w)) { this.words.add(w); } });
		got.paths.forEach(p => { if (!asked?.paths.has(p)) { this.paths.add(p); } });
	}

	/**
	 * AI-39: after a call that changed `files`: the names in what it wrote (`args`: the text of a file, a command) are
	 * there, also where no map is made (the computer's folder for temporary files). A document can name what is not there.
	 */
	wrote(args: unknown, files: readonly string[] = []): void {
		if (files.length && !files.some(isCheckedDocument)) {
			SeenInToolResults.tokens(JSON.stringify(args) ?? '').words.forEach(name => { if (looksLikeCode(name)) { this.own.set(name, { name, state: 'found', where: files[0] }); } });
		}
	}

	/** The names in the code this run wrote, as an answer beside those of the maps. */
	get written(): IReferenceAnswer {
		return { folder: '', paths: [], names: [...this.own.values()] };
	}

	private static tokens(text: string): { words: Set<string>; paths: Set<string> } {
		// the results are often JSON: its escapes (\n, \", \\) are separators, not parts of a word
		const t = text.replace(/\\\\/g, '/').replace(/\\(?:u[0-9a-fA-F]{4}|[nrtbf"'])/g, ' ').replace(/\\/g, '/');
		const words = new Set<string>();
		const paths = new Set<string>();
		for (const m of t.matchAll(/[A-Za-z_$][\w$]*/g)) {
			words.add(m[0]);
		}
		for (const m of t.matchAll(/[\w@~.-]*[\w@~-]\/[\w@~./-]*[\w@~-]|[\w@~-][\w@~-]*\.[A-Za-z][\w]*/g)) {
			paths.add(m[0].replace(/^\.\//, '').replace(/^\/+/, ''));
		}
		return { words, paths };
	}

	/** True for a code name (one part, e.g. "agentFolders") that a tool result contained. */
	hasName(name: string): boolean {
		return this.words.has(name);
	}

	/** True for a path a tool result contained: the same path, or one ending with it (or it ending with that path). */
	hasPath(path: string): boolean {
		const p = path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
		if (this.paths.has(p)) {
			return true;
		}
		for (const q of this.paths) {
			if (q.endsWith(`/${p}`) || (q.includes('/') && p.endsWith(`/${q}`))) {
				return true;
			}
		}
		return false;
	}
}

/** True for a word that is clearly code: camelCase, PascalCase with two words, IName, snake_case or CONST_CASE. */
export function looksLikeCode(part: string, isCall = false): boolean {
	if (part.length < 3 || GLOBALS.has(part)) {
		return false;
	}
	return /[a-z0-9][A-Z]/.test(part) || /^I[A-Z][a-z]/.test(part) || (/[A-Za-z]_[A-Za-z0-9]/.test(part) && /[A-Za-z]{2}/.test(part)) || (isCall && /^[A-Za-z_$][\w$]{5,}$/.test(part));
}

function isLabel(line: string): boolean {
	if (/^#{1,6}\s/.test(line)) {
		return true;
	}
	// allow-any-unicode-next-line
	// a line of its own that introduces a list ("New files:", "修改：", "**新建（...）：**"), not indented, not a list item
	const t = line.replace(/\*\*/g, '').trimEnd();
	// allow-any-unicode-next-line
	return !/^\s/.test(line) && !/^(?:[-*+]|\d+[.)])\s/.test(t) && t.length > 0 && t.length < 160 && /[:：]$/.test(t);
}

function marksNew(line: string): boolean {
	return NEW_WORDS.test(line) && !CHANGE_WORDS.test(line);
}

function basename(p: string): string {
	return p.slice(p.replace(/\\/g, '/').lastIndexOf('/') + 1);
}

/** Paths and names the texts mark as planned (new files, new code), and code they declare in code blocks. */
interface IPlanned {
	readonly paths: Set<string>;
	readonly names: Set<string>;
}

function plannedPath(planned: IPlanned, p: string): boolean {
	const clean = p.replace(/\\/g, '/').replace(/^\.\//, '');
	if (planned.paths.has(clean) || planned.paths.has(basename(clean))) {
		return true;
	}
	for (const q of planned.paths) {
		if (q.includes('/') && (q.endsWith(`/${clean}`) || clean.endsWith(`/${q}`))) {
			return true;
		}
	}
	return false;
}

function backtickRanges(line: string): [number, number][] {
	const out: [number, number][] = [];
	const re = /`([^`\n]+)`/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(line))) {
		out.push([m.index + 1, m.index + 1 + m[1].length]);
	}
	return out;
}

interface ILineScan {
	readonly paths: { text: string; path: string; line?: number }[];
	readonly names: { text: string; parts: string[] }[];
}

function scanLine(raw: string): ILineScan {
	const line = raw.replace(URL_RE, m => ' '.repeat(m.length));
	const ticks = backtickRanges(line);
	const inTicks = (i: number) => ticks.some(([a, b]) => i >= a && i < b);
	const paths: ILineScan['paths'] = [];
	PATH_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = PATH_RE.exec(line))) {
		const p = m[1];
		const before = line[m.index - 1] ?? '';
		if (/[<>{}*$%]/.test(before) || /(?:^|\/)node_modules\//.test(p) || p.split('/').some(s => s.startsWith('.') && s !== '.' && s !== '..')) {
			continue;
		}
		if (!p.includes('/')) {
			// a bare file name: in backticks, or clearly a code file name ("entityDetailEditor.ts", not "Node.js")
			const stem = p.replace(/\.[^.]+$/, '');
			if (!inTicks(m.index) && !/^[a-z_][\w-]*?(?:[A-Z_-]|\.[a-z])/.test(stem)) {
				continue;
			}
		}
		const n = Number(m[3] ?? m[2] ?? m[5] ?? m[4]);
		const shown = m[2] ? `:${m[2]}${m[3] ? `-${m[3]}` : ''}` : m[4] ? `:${m[4]}${m[5] ? `-${m[5]}` : ''}` : '';
		paths.push({ text: `${p}${shown}`, path: p, ...(Number.isFinite(n) && n > 0 ? { line: n } : {}) });
	}
	const names: ILineScan['names'] = [];
	for (const [a, b] of ticks) {
		const span = line.slice(a, b).trim();
		PATH_RE.lastIndex = 0;
		if (PATH_RE.test(span) || span.includes('/')) {
			continue;
		}
		const nm = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)(\(.*\))?;?$/.exec(span);
		if (!nm || (!nm[2] && FILE_EXT_NAME.test(span))) {
			// CI-214: a file name of a document or data file is not a code name
			continue;
		}
		const chain = nm[1].split('.');
		const parts = chain.filter((p, i) => !WELL_KNOWN_NAMES.has(p) && looksLikeCode(p, !!nm[2] && i === chain.length - 1));
		if (parts.length > 0) {
			names.push({ text: span, parts });
		}
	}
	return { paths, names };
}

/**
 * The references of the texts, in the order they appear. `ignore`: names never checked (tool names, names from the
 * goal); `created`: files the run created (their paths are planned).
 */
export function extractReferences(sources: readonly IRefSource[], ignore: { readonly names?: Iterable<string>; readonly created?: Iterable<string>; readonly seen?: SeenInToolResults } = {}): IExtractedRef[] {
	const planned: IPlanned = { paths: new Set(), names: new Set() };
	for (const c of ignore.created ?? []) {
		planned.paths.add(basename(c));
	}
	const ignored = new Set(ignore.names ?? []);
	// pass 1: what is marked as new, and what code blocks declare
	const perSource = sources.map(s => {
		const lines = s.text.split(/\r?\n/);
		const skip = new Array<boolean>(lines.length).fill(false);
		let fence = false;
		let newBlock = false;
		lines.forEach((line, i) => {
			if (/^\s*(```|~~~)/.test(line)) {
				fence = !fence;
				skip[i] = true;
				return;
			}
			if (fence) {
				skip[i] = true;
				let d: RegExpExecArray | null;
				DECLARED.lastIndex = 0;
				while ((d = DECLARED.exec(line))) {
					planned.names.add(d[1]);
				}
				return;
			}
			if (isLabel(line)) {
				newBlock = marksNew(line);
			}
			// the shape of a value the text describes (`{ filePath, page, audioClips: [...] }`): its keys are the plan's own
			for (const [a, b] of backtickRanges(line)) {
				const span = line.slice(a, b).trim();
				if (/^\{[\s\S]*\}$/.test(span)) {
					for (const k of span.matchAll(/[{,]\s*([A-Za-z_$][\w$]*)\s*(?=[:,}?])/g)) {
						planned.names.add(k[1]);
					}
				}
			}
			if (newBlock || marksNew(line)) {
				skip[i] = true;
				const found = scanLine(line);
				found.paths.forEach(p => planned.paths.add(p.path.replace(/^\.\//, '')));
				found.names.forEach(n => n.parts.forEach(p => planned.names.add(p)));
			}
		});
		return { source: s, lines, skip };
	});
	// pass 2: the references that are checked
	const out: IExtractedRef[] = [];
	for (const { source, lines, skip } of perSource) {
		lines.forEach((line, i) => {
			if (skip[i]) {
				return;
			}
			const found = scanLine(line);
			for (const p of found.paths) {
				if (!plannedPath(planned, p.path) && !ignore.seen?.hasPath(p.path)) {
					out.push({ kind: 'path', text: p.text, path: p.path, ...(p.line ? { line: p.line } : {}), source: source.name, sourceLine: i + 1 });
				}
			}
			for (const n of found.names) {
				const parts = n.parts.filter(p => !planned.names.has(p) && !ignored.has(p) && !ignore.seen?.hasName(p));
				if (parts.length > 0) {
					out.push({ kind: 'name', text: n.text, parts, source: source.name, sourceLine: i + 1 });
				}
			}
		});
	}
	return out;
}

/** The code-looking words of a text (the goal and rules: names the user wrote are not the agent's to prove). */
export function codeWordsOf(text: string): Set<string> {
	const out = new Set<string>();
	for (const m of text.matchAll(/[A-Za-z_$][\w$]*/g)) {
		if (looksLikeCode(m[0])) {
			out.add(m[0]);
		}
	}
	return out;
}

/** The look-ups of the references (each path + line once, each name part once). */
export function referenceQuery(refs: readonly IExtractedRef[]): IReferenceQuery {
	const paths = new Map<string, IPathRefQuery>();
	const names = new Set<string>();
	for (const r of refs) {
		if (r.kind === 'path' && r.path) {
			paths.set(`${r.path}\n${r.line ?? ''}`, { path: r.path, ...(r.line ? { line: r.line } : {}) });
		} else {
			r.parts?.forEach(p => names.add(p));
		}
	}
	return { paths: [...paths.values()], names: [...names] };
}

/** The answer of several folders as one: found in any folder wins, then missing (with the first suggestion), then not checked. */
export function mergeReferenceAnswers(answers: readonly { readonly paths: readonly IPathRefAnswer[]; readonly names: readonly INameRefAnswer[] }[]): { paths: Map<string, IPathRefAnswer>; names: Map<string, INameRefAnswer> } {
	const rank: Record<RefState, number> = { found: 2, missing: 1, unchecked: 0 };
	const paths = new Map<string, IPathRefAnswer>();
	const names = new Map<string, INameRefAnswer>();
	const better = <T extends { state: RefState; suggestion?: string; lineOk?: boolean }>(a: T | undefined, b: T): T => {
		if (!a) {
			return b;
		}
		if (rank[b.state] !== rank[a.state]) {
			return rank[b.state] > rank[a.state] ? b : a;
		}
		if (a.state === 'found' && a.lineOk === false && b.lineOk !== false) {
			return b;
		}
		return !a.suggestion && b.suggestion ? b : a;
	};
	for (const ans of answers) {
		for (const p of ans.paths) {
			const key = `${p.path}\n${p.line ?? ''}`;
			paths.set(key, better(paths.get(key), p));
		}
		for (const n of ans.names) {
			names.set(n.name, better(names.get(n.name), n));
		}
	}
	return { paths, names };
}

export interface IRefFinding {
	readonly ref: IExtractedRef;
	/** Every place the same reference appears ("docs/design.md line 12"). */
	readonly places: readonly string[];
	readonly state: RefState;
	/** missing: why, in a few words ("no such file", "the file has only 300 lines"). */
	readonly problem?: string;
	readonly suggestion?: string;
	/** found: what it resolved to. */
	readonly match?: string;
}

export interface IReferenceCheckResult {
	readonly findings: readonly IRefFinding[];
	/** Found + not found (what could be checked). */
	readonly checked: number;
	readonly missing: readonly IRefFinding[];
	readonly unchecked: number;
	readonly sources: readonly string[];
}

function placeOf(r: IExtractedRef): string {
	return `${r.source} line ${r.sourceLine}`;
}

/** What each reference came to (one finding per distinct reference, with every place it appears). */
export function judgeReferences(refs: readonly IExtractedRef[], merged: ReturnType<typeof mergeReferenceAnswers>, sources: readonly string[]): IReferenceCheckResult {
	const byKey = new Map<string, { ref: IExtractedRef; places: string[] }>();
	for (const r of refs) {
		const key = r.kind === 'path' ? `p\n${r.path}\n${r.line ?? ''}` : `n\n${r.parts!.join('.')}`;
		const e = byKey.get(key);
		if (e) {
			if (!e.places.includes(placeOf(r))) {
				e.places.push(placeOf(r));
			}
		} else {
			byKey.set(key, { ref: r, places: [placeOf(r)] });
		}
	}
	const findings: IRefFinding[] = [];
	for (const { ref, places } of byKey.values()) {
		if (ref.kind === 'path') {
			const a = merged.paths.get(`${ref.path}\n${ref.line ?? ''}`);
			if (!a || a.state === 'unchecked') {
				findings.push({ ref, places, state: 'unchecked' });
			} else if (a.state === 'missing') {
				findings.push({ ref, places, state: 'missing', problem: 'no such file', ...(a.suggestion ? { suggestion: a.suggestion } : {}) });
			} else if (ref.line !== undefined && a.lineOk === false) {
				findings.push({ ref, places, state: 'missing', problem: `line ${ref.line} is past the end: ${a.match ?? ref.path} has ${a.lines ?? 0} lines` });
			} else {
				findings.push({ ref, places, state: 'found', ...(a.match ? { match: a.match } : {}) });
			}
			continue;
		}
		const answers = ref.parts!.map(p => ({ p, a: merged.names.get(p) }));
		const missing = answers.filter(x => x.a?.state === 'missing');
		if (missing.length > 0) {
			const sug = missing.map(x => x.a!.suggestion).filter(Boolean);
			findings.push({ ref, places, state: 'missing', problem: `no code named ${missing.map(x => x.p).join(' or ')} in the folders`, ...(sug.length ? { suggestion: sug.join('; ') } : {}) });
		} else if (answers.every(x => x.a?.state === 'found')) {
			findings.push({ ref, places, state: 'found', match: answers.map(x => x.a!.where).filter(Boolean).join(', ') });
		} else {
			findings.push({ ref, places, state: 'unchecked' });
		}
	}
	const missing = findings.filter(f => f.state === 'missing');
	return { findings, checked: findings.filter(f => f.state !== 'unchecked').length, missing, unchecked: findings.filter(f => f.state === 'unchecked').length, sources };
}

function findingLine(f: IRefFinding, i: number): string {
	return `${i + 1}. ${f.places.join(', ')}: \`${f.ref.text}\` - ${f.problem}.${f.suggestion ? ` Did you mean ${f.suggestion}?` : ''}`;
}

/** The message that sends the agent back to check its references. */
export function referenceCheckMessage(result: IReferenceCheckResult): string {
	return [
		'A check of the project map found code references in your work that do not exist in the folders you may use:',
		...result.missing.map(findingLine),
		'Check each one with your tools (anyagent_find_symbol, anyagent_project_map, anyagent_read_file), then correct your document and your answer: use the real file or name, or remove it. A file or name you plan to create is fine: list it under a "New files" heading or write "new" next to it. Then give your whole final answer again: it replaces the earlier one, so do not write about this check or add a second corrected summary.'
	].join('\n');
}

/** The first line of the step ("37 checked, 2 not found (sent back)"). */
export function referenceStepSummary(result: IReferenceCheckResult, sentBack: boolean): string {
	const head = !result.checked ? 'nothing could be checked' : `${result.checked} checked, ${result.missing.length ? `${result.missing.length} not found ${sentBack ? '(sent back)' : '(not fixed, see the note)'}` : 'all found'}`;
	return result.unchecked ? `${head}; ${result.unchecked} not checked` : head;
}

/** The whole text of the step: the summary, then each reference by what it came to. */
export function referenceStepText(result: IReferenceCheckResult, sentBack: boolean): string {
	const lines = [referenceStepSummary(result, sentBack)];
	if (result.missing.length) {
		lines.push('', 'Not found:', ...result.missing.map(findingLine));
	}
	const found = result.findings.filter(f => f.state === 'found');
	if (found.length) {
		lines.push('', 'Found:', ...found.map((f, i) => `${i + 1}. \`${f.ref.text}\`${f.match ? ` - ${f.match}` : ''}`));
	}
	const unchecked = result.findings.filter(f => f.state === 'unchecked');
	if (unchecked.length) {
		lines.push('', 'Not checked (not in the folders the agent may use, or the map of a folder was not ready):', ...unchecked.map((f, i) => `${i + 1}. \`${f.ref.text}\` (${f.places.join(', ')})`));
	}
	return lines.join('\n');
}

/** What was checked (the step's "Checked" part). */
export function referenceStepArgs(result: IReferenceCheckResult, folders: readonly string[]): string {
	return [`Texts: ${result.sources.join(', ')}`, `Folders: ${folders.join(', ')}`, 'Looked up in the project map and the files (no model call).'].join('\n');
}

/** The note of a run that finished with references still not found. */
export function referenceUnverifiedNotice(result: IReferenceCheckResult): string {
	return ['Not verified: after 2 rounds these code references were still not found in the folders the agent may use:', ...result.missing.map(findingLine)].join('\n');
}

/** True for a document the run wrote whose text is checked (Markdown or plain text). */
export function isCheckedDocument(path: string): boolean {
	return /\.(?:md|markdown|txt)$/i.test(path);
}
