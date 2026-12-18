/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-192 (ANYAG-0848): the outline of one source file, with no model call and no compiler: the top-level symbols
 * (classes, interfaces, functions, exported constants ...) and the methods of classes, each with its first and last
 * line. A light scanner per language family: comments and string contents are blanked first, then one regular
 * expression pass over the lines while braces (or indentation, for Python) say where a symbol ends and what it is in.
 * It is meant to be right for normally formatted code and never to throw; a file it cannot read well simply gets fewer
 * symbols. Languages without rules here get no outline (the project map still lists them with size and line count).
 */

export type OutlineKind = 'class' | 'interface' | 'type' | 'enum' | 'struct' | 'trait' | 'impl' | 'namespace' | 'function' | 'method' | 'const' | 'macro' | 'heading';

/** One symbol: [name, kind, first line, last line, depth (0 = top level, 1 = inside a class ...), the class / type it is in]. */
export type OutlineSymbol = readonly [name: string, kind: OutlineKind, line: number, end: number, depth: number, parent?: string];

/** At most this many symbols are kept per file. */
export const OUTLINE_MAX_SYMBOLS = 400;

interface ILanguage {
	readonly name: string;
	readonly family?: 'ts' | 'python' | 'go' | 'java' | 'rust' | 'c' | 'generic' | 'markdown';
}

const LANGUAGES: Readonly<Record<string, ILanguage>> = (() => {
	const out: Record<string, ILanguage> = {};
	const add = (name: string, family: ILanguage['family'], exts: string) => exts.split(' ').forEach(e => { out[e] = { name, family }; });
	add('TypeScript', 'ts', 'ts tsx mts cts');
	add('JavaScript', 'ts', 'js jsx mjs cjs');
	add('Python', 'python', 'py pyi');
	add('Go', 'go', 'go');
	add('Java', 'java', 'java');
	add('C#', 'java', 'cs');
	add('Rust', 'rust', 'rs');
	add('C', 'c', 'c h');
	add('C++', 'c', 'cc cpp cxx hpp hh hxx ino');
	add('Objective-C', undefined, 'm mm');
	add('Kotlin', 'generic', 'kt kts');
	add('Swift', 'generic', 'swift');
	add('PHP', 'generic', 'php');
	add('Scala', 'generic', 'scala');
	add('Markdown', 'markdown', 'md markdown mdx');
	add('Ruby', undefined, 'rb');
	add('Dart', undefined, 'dart');
	add('Lua', undefined, 'lua');
	add('Shell', undefined, 'sh bash zsh fish');
	add('PowerShell', undefined, 'ps1');
	add('SQL', undefined, 'sql');
	add('HTML', undefined, 'html htm');
	add('CSS', undefined, 'css scss sass less');
	add('Vue', undefined, 'vue');
	add('Svelte', undefined, 'svelte');
	add('JSON', undefined, 'json jsonc json5');
	add('YAML', undefined, 'yml yaml');
	add('TOML', undefined, 'toml');
	add('XML', undefined, 'xml xsd xsl plist');
	add('Text', undefined, 'txt rst adoc');
	add('Protobuf', undefined, 'proto');
	add('GraphQL', undefined, 'graphql gql');
	add('R', undefined, 'r');
	add('Elixir', undefined, 'ex exs');
	add('Haskell', undefined, 'hs');
	add('Zig', undefined, 'zig');
	return out;
})();

function extensionOf(path: string): string {
	const base = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
	const dot = base.lastIndexOf('.');
	return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

/** The language of a file by its extension ("TypeScript", "Python" ...), or undefined when it is not known. */
export function languageOf(path: string): string | undefined {
	const base = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
	if (/^(?:Makefile|GNUmakefile|makefile)$/.test(base)) {
		return 'Makefile';
	}
	if (/^Dockerfile(?:\..*)?$/.test(base)) {
		return 'Dockerfile';
	}
	return LANGUAGES[extensionOf(path)]?.name;
}

/** True when files of this path get an outline. */
export function hasOutlineRules(path: string): boolean {
	return !!LANGUAGES[extensionOf(path)]?.family;
}

/** The languages that get outlines (for the documentation and the tool texts). */
export const OUTLINE_LANGUAGES: readonly string[] = [...new Set(Object.values(LANGUAGES).filter(l => l.family).map(l => l.name))];

// ---------------------------------------------------------------------------------------------------------------------
// Blanking comments and strings (brace languages)
// ---------------------------------------------------------------------------------------------------------------------

interface IMaskOptions {
	/** `...` strings over several lines (JS / TS templates, Go raw strings). */
	readonly backtick: boolean;
	/** JS regular expression literals. */
	readonly regex: boolean;
	/** A single quote may start a lifetime ('a) instead of a character (Rust). */
	readonly lifetimes: boolean;
	/** # line comments (PHP). */
	readonly hash?: boolean;
}

/**
 * The text with the content of comments and strings replaced by spaces (line breaks kept, so positions and line numbers
 * stay). A string that does not end on its line ends there (only `...` strings and block comments span lines).
 */
export function blankCommentsAndStrings(text: string, o: IMaskOptions): string {
	const out: string[] = [];
	const n = text.length;
	let i = 0;
	let last = 0;
	/** The last character of code that is not a space (to tell a regex from a division). */
	let prev = '';
	const blank = (from: number, to: number) => {
		out.push(text.slice(last, from));
		let s = '';
		for (let k = from; k < to; k++) {
			s += text.charCodeAt(k) === 10 ? '\n' : ' ';
		}
		out.push(s);
		last = to;
	};
	while (i < n) {
		const c = text.charCodeAt(i);
		if (c === 47 /* / */) {
			const d = text.charCodeAt(i + 1);
			if (d === 47) {
				let e = text.indexOf('\n', i);
				e = e < 0 ? n : e;
				blank(i, e);
				i = e;
				continue;
			}
			if (d === 42) {
				let e = text.indexOf('*/', i + 2);
				e = e < 0 ? n : e + 2;
				blank(i, e);
				i = e;
				continue;
			}
			if (o.regex && (prev === '' || '(,=:[!&|?{};+-*%~^'.includes(prev) || /(?:^|[^\w$.])(?:return|typeof|case|in|of|delete|void|throw|new|else|do)$/.test(text.slice(Math.max(0, i - 12), i).trimEnd()))) {
				// a regular expression literal: to the next / of the same line that is not escaped and not in [...]
				let k = i + 1;
				let inClass = false;
				let ok = false;
				for (; k < n; k++) {
					const ch = text.charCodeAt(k);
					if (ch === 10) {
						break;
					}
					if (ch === 92) {
						k++;
					} else if (ch === 91) {
						inClass = true;
					} else if (ch === 93) {
						inClass = false;
					} else if (ch === 47 && !inClass) {
						ok = true;
						break;
					}
				}
				if (ok) {
					blank(i + 1, k);
					i = k + 1;
					prev = '/';
					continue;
				}
			}
			prev = '/';
			i++;
			continue;
		}
		if (o.hash && c === 35) {
			let e = text.indexOf('\n', i);
			e = e < 0 ? n : e;
			blank(i, e);
			i = e;
			continue;
		}
		if (c === 34 /* " */ || c === 39 /* ' */) {
			if (c === 39 && o.lifetimes && !/^'(?:\\.[^'\n]{0,8}|[^\\'\n])'/.test(text.slice(i, i + 12))) {
				i++;
				continue;
			}
			let k = i + 1;
			for (; k < n; k++) {
				const ch = text.charCodeAt(k);
				if (ch === 92) {
					k++;
				} else if (ch === c || ch === 10) {
					break;
				}
			}
			blank(i + 1, Math.min(k, n));
			i = k < n && text.charCodeAt(k) === c ? k + 1 : k;
			prev = '"';
			continue;
		}
		if (o.backtick && c === 96) {
			let k = i + 1;
			for (; k < n; k++) {
				const ch = text.charCodeAt(k);
				if (ch === 92) {
					k++;
				} else if (ch === 96) {
					break;
				}
			}
			blank(i + 1, Math.min(k, n));
			i = Math.min(k + 1, n);
			prev = '"';
			continue;
		}
		if (c !== 32 && c !== 9 && c !== 10 && c !== 13) {
			prev = text[i];
		}
		i++;
	}
	out.push(text.slice(last));
	return out.join('');
}

// ---------------------------------------------------------------------------------------------------------------------
// Brace languages
// ---------------------------------------------------------------------------------------------------------------------

/** What a line is in: the top level, a namespace / module, the body of a class-like symbol, or code (a function body). */
type Where = 'top' | 'namespace' | 'class' | 'other';

interface IFound {
	readonly name: string;
	readonly kind: OutlineKind;
	/** The symbol holds members (methods are looked for in its body). */
	readonly container?: 'class' | 'namespace';
	/** The class / type a method belongs to when it is not the enclosing symbol (Go receivers, C++ Foo::bar). */
	readonly parent?: string;
	/** A block that is entered without becoming a symbol (extern "C" { ... }). */
	readonly transparent?: boolean;
}

type Matcher = (line: string, where: Where, inName: string | undefined, ctx: { readonly header: boolean; readonly inKind?: OutlineKind }) => IFound | undefined;

const CONTROL = new Set(['if', 'else', 'for', 'while', 'switch', 'catch', 'return', 'function', 'new', 'await', 'typeof', 'do', 'try', 'throw', 'delete', 'super', 'this', 'yield', 'case', 'sizeof', 'using', 'lock', 'foreach', 'synchronized', 'static_assert', 'goto', 'defined', 'alignof', 'decltype', 'when', 'with', 'in', 'of', 'assert']);

const TS_MODS = '(?:(?:public|private|protected|static|readonly|abstract|override|async|declare|get|set|accessor)\\s+)*';
const TS_METHOD = new RegExp(`^${TS_MODS}(?:\\*\\s*)?(#?[A-Za-z_$][\\w$]*)\\??\\s*(?:<[^(]*>)?\\s*\\(`);
const TS_ARROW_MEMBER = new RegExp(`^${TS_MODS}(#?[A-Za-z_$][\\w$]*)\\s*(?::[^=]+)?=\\s*(?:async\\s*)?(?:\\([^)]*\\)|[A-Za-z_$][\\w$]*)\\s*(?::[^=]+)?=>`);

const matchTs: Matcher = (line, where) => {
	if (where === 'class') {
		if (line.startsWith('@')) {
			return undefined;
		}
		const m = TS_METHOD.exec(line) ?? TS_ARROW_MEMBER.exec(line);
		return m && !CONTROL.has(m[1]) ? { name: m[1], kind: 'method' } : undefined;
	}
	if (where === 'other') {
		return undefined;
	}
	let m = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(line);
	if (m) {
		return { name: m[1], kind: 'class', container: 'class' };
	}
	m = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/.exec(line);
	if (m) {
		return { name: m[1], kind: 'interface', container: 'class' };
	}
	m = /^(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<.*>)?\s*=/.exec(line);
	if (m) {
		return { name: m[1], kind: 'type' };
	}
	m = /^(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/.exec(line);
	if (m) {
		return { name: m[1], kind: 'enum' };
	}
	m = /^(?:export\s+)?(?:declare\s+)?(?:namespace|module)\s+([A-Za-z_$][\w$.]*)/.exec(line);
	if (m) {
		return { name: m[1], kind: 'namespace', container: 'namespace' };
	}
	m = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/.exec(line);
	if (m) {
		return { name: m[1], kind: 'function' };
	}
	m = /^(export\s+)?(?:declare\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?(=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>|<[^>]*>\s*\())?/.exec(line);
	// functions always; constants when exported or written in CAPITALS (a table other code reads)
	if (m && (m[3] || m[1] || /^[A-Z][A-Z0-9_]+$/.test(m[2]))) {
		return { name: m[2], kind: m[3] ? 'function' : 'const' };
	}
	return undefined;
};

const matchGo: Matcher = (line, where) => {
	if (where !== 'top') {
		return undefined;
	}
	let m = /^func\s+\(\s*(?:\w+\s+)?\*?([\w.]+)(?:\[[^\]]*\])?\s*\)\s*(\w+)\s*[(\[]/.exec(line);
	if (m) {
		return { name: m[2], kind: 'method', parent: m[1] };
	}
	m = /^func\s+(\w+)\s*[(\[]/.exec(line);
	if (m) {
		return { name: m[1], kind: 'function' };
	}
	m = /^type\s+(\w+)(?:\[[^\]]*\])?\s+(struct|interface)\b/.exec(line);
	if (m) {
		return { name: m[1], kind: m[2] === 'struct' ? 'struct' : 'interface' };
	}
	m = /^type\s+(\w+)\s+\S/.exec(line);
	if (m) {
		return { name: m[1], kind: 'type' };
	}
	m = /^(?:const|var)\s+(\w+)\b/.exec(line);
	if (m) {
		return { name: m[1], kind: 'const' };
	}
	return undefined;
};

const RUST_VIS = '(?:pub(?:\\([^)]*\\))?\\s+)?';
const RUST_FN = new RegExp(`^${RUST_VIS}(?:(?:default|const|async|unsafe|extern(?:\\s+"[^"]*")?)\\s+)*fn\\s+(\\w+)`);
const RUST_TYPE = new RegExp(`^${RUST_VIS}(?:unsafe\\s+)?(struct|enum|trait|union|mod|type)\\s+(\\w+)`);
const RUST_CONST = new RegExp(`^${RUST_VIS}(?:const|static)\\s+(?:mut\\s+)?(\\w+)\\s*:`);

function lastTypeName(text: string): string {
	const t = text.replace(/<.*$/, '').trim();
	return t.slice(Math.max(t.lastIndexOf(':'), t.lastIndexOf(' ')) + 1) || text.trim();
}

const matchRust: Matcher = (line, where) => {
	if (where === 'other') {
		return undefined;
	}
	let m = RUST_FN.exec(line);
	if (m) {
		return { name: m[1], kind: where === 'class' ? 'method' : 'function' };
	}
	if (where === 'class') {
		return undefined;
	}
	m = RUST_TYPE.exec(line);
	if (m) {
		const kind: OutlineKind = m[1] === 'mod' ? 'namespace' : m[1] === 'union' ? 'struct' : m[1] as OutlineKind;
		return { name: m[2], kind, container: m[1] === 'mod' ? 'namespace' : m[1] === 'trait' ? 'class' : undefined };
	}
	m = /^(?:unsafe\s+)?impl\b(?:\s*<[^>]*>)?\s*(.+?)\s*(?:\{.*|where\b.*)?$/.exec(line);
	if (m && m[1]) {
		const forAt = m[1].lastIndexOf(' for ');
		const type = lastTypeName(forAt >= 0 ? m[1].slice(forAt + 5) : m[1]);
		return { name: forAt >= 0 ? `${lastTypeName(m[1].slice(0, forAt))} for ${type}` : type, kind: 'impl', container: 'class', parent: type };
	}
	m = RUST_CONST.exec(line);
	if (m) {
		return { name: m[1], kind: 'const' };
	}
	m = /^macro_rules!\s*(\w+)/.exec(line);
	if (m) {
		return { name: m[1], kind: 'macro' };
	}
	return undefined;
};

const JAVA_MODS = '((?:(?:public|private|protected|internal|static|final|abstract|virtual|override|async|synchronized|sealed|native|partial|extern|unsafe|default|readonly|strictfp|non-sealed|file|required)\\s+)*)';
const JAVA_TYPE = new RegExp(`^${JAVA_MODS}(?:ref\\s+|data\\s+|open\\s+)?(@interface|class|interface|enum|record|struct)\\s+([A-Za-z_][\\w]*)`);
const JAVA_METHOD = new RegExp(`^${JAVA_MODS}(?:<[^>]+>\\s+)?([\\w.$?]+(?:<[^()]*>)?(?:\\[[\\s,]*\\])*\\??\\s+)?(~?[A-Za-z_][\\w]*)\\s*(?:<[^()]*>)?\\s*\\(`);

const matchJava: Matcher = (line, where, inName) => {
	if (where === 'other' || line.startsWith('@') && !line.startsWith('@interface') || line.startsWith('[')) {
		return undefined;
	}
	let m = JAVA_TYPE.exec(line);
	if (m) {
		const kind: OutlineKind = m[2] === 'interface' || m[2] === '@interface' ? 'interface' : m[2] === 'enum' ? 'enum' : m[2] === 'struct' ? 'struct' : 'class';
		return { name: m[3], kind, container: 'class' };
	}
	m = /^namespace\s+([\w.]+)/.exec(line);
	if (m) {
		return { name: m[1], kind: 'namespace', container: 'namespace' };
	}
	if (where === 'class') {
		m = JAVA_METHOD.exec(line);
		// without a return type it is a constructor (named like its class); "RED(1)," in an enum is not a method
		if (m && !CONTROL.has(m[3]) && (m[2] || m[3].replace(/^~/, '') === inName) && !line.slice(0, m[0].length).includes('=') && !/^(?:return|throw|new|else|case)\b/.test(line)) {
			return { name: m[3], kind: 'method' };
		}
	}
	return undefined;
};

const C_KEYWORD_START = /^(?:if|else|for|while|switch|return|sizeof|do|case|using|static_assert|delete|new|throw|goto|typedef|friend|public|private|protected|default|break|continue)\b/;

const matchC: Matcher = (line, where, inName, ctx) => {
	if (line.startsWith('#')) {
		const d = /^#\s*define\s+([A-Za-z_]\w*)(\(|\s+\S)/.exec(line);
		return d ? { name: d[1], kind: 'macro' } : undefined;
	}
	if (where === 'other') {
		return undefined;
	}
	if (/^extern\s+"[^"]*"\s*\{/.test(line)) {
		return { name: '', kind: 'namespace', container: 'namespace', transparent: true };
	}
	let m = /^(?:inline\s+)?namespace(?:\s+([\w:]+))?\s*\{?\s*$/.exec(line);
	if (m) {
		return m[1] ? { name: m[1], kind: 'namespace', container: 'namespace' } : { name: '', kind: 'namespace', container: 'namespace', transparent: true };
	}
	m = /^(?:template\s*<.*>\s*)?(?:typedef\s+)?(class|struct|union|enum)\s+(?:class\s+|struct\s+)?(?:[A-Z][A-Z0-9_]*\s+)?([A-Za-z_]\w*)\s*(?:final\s*)?(?::[^;{]*)?(?:\{.*)?$/.exec(line);
	if (m && !/;\s*$/.test(line)) {
		return { name: m[2], kind: m[1] === 'enum' ? 'enum' : m[1] === 'class' ? 'class' : 'struct', container: m[1] === 'enum' ? undefined : 'class' };
	}
	m = /^typedef\b.*?\b([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*;\s*$/.exec(line) ?? /^using\s+([A-Za-z_]\w*)\s*=/.exec(line);
	if (m) {
		return { name: m[1], kind: 'type' };
	}
	const paren = line.indexOf('(');
	if (paren <= 0 || C_KEYWORD_START.test(line)) {
		return undefined;
	}
	const head = line.slice(0, paren).trimEnd();
	if (!/^[\w:*&<>,~\s\[\]]+$/.test(head)) {
		return undefined;
	}
	const nm = /(?:^|[\s*&])((?:[A-Za-z_]\w*(?:<[^<>]*>)?::)*~?[A-Za-z_]\w*)$/.exec(head);
	if (!nm) {
		return undefined;
	}
	const full = nm[1];
	const sep = full.lastIndexOf('::');
	const name = sep >= 0 ? full.slice(sep + 2) : full;
	const owner = sep >= 0 ? lastTypeName(full.slice(0, sep)) : undefined;
	if (CONTROL.has(name) || /^[A-Z][A-Z0-9_]*$/.test(name) && !owner && where !== 'class') {
		return undefined;
	}
	const hasType = head.length > full.length;
	const ctorLike = where === 'class' && !!inName && (name === inName || name === `~${inName}`) || !!owner && (name === owner || name === `~${owner}`);
	if (!hasType && !ctorLike) {
		return undefined;
	}
	const declarationOnly = /;\s*$/.test(line);
	if (where === 'class') {
		return { name, kind: 'method' };
	}
	if (declarationOnly && !ctx.header) {
		return undefined;
	}
	return owner ? { name, kind: 'method', parent: owner } : { name, kind: 'function' };
};

const matchGeneric: Matcher = (line, where) => {
	if (where === 'other') {
		return undefined;
	}
	let m = /^(?:[\w@]+\s+)*?(class|interface|struct|enum|trait|object|protocol|extension)\s+([A-Za-z_][\w]*)/.exec(line);
	if (m && !/^(?:fun|func|function|def|val|var|let|return)\b/.test(line)) {
		const kind: OutlineKind = m[1] === 'interface' || m[1] === 'protocol' ? 'interface' : m[1] === 'struct' ? 'struct' : m[1] === 'enum' ? 'enum' : m[1] === 'trait' ? 'trait' : 'class';
		return { name: m[2], kind, container: 'class' };
	}
	m = /^(?:[\w@]+\s+)*?(?:fun|func|function|def)\s+(?:<[^>]+>\s+)?(?:[\w.]+\.)?([A-Za-z_][\w]*)\s*[(<]/.exec(line);
	if (m) {
		return { name: m[1], kind: where === 'class' ? 'method' : 'function' };
	}
	return undefined;
};

function braceOutline(text: string, matcher: Matcher, mask: IMaskOptions, header: boolean, preprocessor: boolean, lineEnds = false): OutlineSymbol[] {
	const lines = blankCommentsAndStrings(text, mask).split('\n');
	const symbols: (string | number | undefined)[][] = [];
	/** Symbols (and transparent blocks) that are not closed yet, outermost first. */
	const open: { readonly index: number; readonly startDepth: number; opened: boolean; readonly container?: 'class' | 'namespace'; readonly name: string; readonly kind: OutlineKind }[] = [];
	let depth = 0;
	let paren = 0;
	let continued = false;
	/** The last line before the current one that holds code. */
	let lastCode = 0;
	const close = (upTo: number, lineNo: number) => {
		while (open.length > upTo) {
			const o = open.pop()!;
			if (o.index >= 0) {
				symbols[o.index][3] = lineNo;
			}
		}
	};
	for (let li = 0; li < lines.length; li++) {
		const raw = lines[li];
		const lineNo = li + 1;
		const trimmed = raw.trim();
		if (preprocessor) {
			const wasContinued: boolean = continued;
			continued = (wasContinued || trimmed.startsWith('#')) && trimmed.endsWith('\\');
			if (wasContinued) {
				continue;
			}
		}
		if (trimmed && paren === 0 && symbols.length < OUTLINE_MAX_SYMBOLS) {
			// what the line is directly in: the innermost symbol whose body is open
			let top: typeof open[number] | undefined;
			for (let j = open.length - 1; j >= 0 && !top; j--) {
				top = open[j].opened ? open[j] : undefined;
			}
			const where: Where = depth === 0 ? 'top' : top && top.startDepth === depth - 1 && top.container ? top.container : 'other';
			const found = where === 'other' && !preprocessor ? undefined : matcher(trimmed, where, top?.name, { header, inKind: top?.kind });
			if (found) {
				// a declaration closes what is still waiting for its body at this depth (an overload, a prototype)
				while (open.length && !open[open.length - 1].opened && open[open.length - 1].startDepth >= depth) {
					const o = open.pop()!;
					if (o.index >= 0) {
						symbols[o.index][3] = Math.max(Number(symbols[o.index][2]), lastCode);
					}
				}
				let index = -1;
				if (!found.transparent) {
					const parent = found.parent ?? (where === 'class' && top?.name ? top.name : undefined);
					const symDepth = open.filter(o => o.index >= 0 && o.opened).length;
					index = symbols.length;
					symbols.push([found.name, found.kind, lineNo, lineNo, symDepth, parent]);
				}
				if (!(found.kind === 'macro')) {
					open.push({ index, startDepth: depth, opened: false, container: found.container, name: found.kind === 'impl' ? (found.parent ?? found.name) : found.name, kind: found.kind });
				}
			}
		}
		// braces, brackets and statement ends of this line
		for (let k = 0; k < raw.length; k++) {
			const ch = raw.charCodeAt(k);
			if (ch === 123 /* { */ && paren > 0) {
				// a brace inside parentheses (an object or a callback given to a call) is not a body
				paren++;
			} else if (ch === 125 && paren > 0 && k > 0) {
				paren--;
			} else if (ch === 123 /* { */) {
				for (let j = open.length - 1; j >= 0 && !open[j].opened; j--) {
					if (open[j].startDepth === depth) {
						open[j].opened = true;
					}
				}
				depth++;
			} else if (ch === 125 /* } */) {
				depth = Math.max(0, depth - 1);
				// namespaces whose content is not indented: a closing brace in the first column may be inside them
				let inNamespaces = 0;
				while (inNamespaces < open.length && open[inNamespaces].opened && open[inNamespaces].container === 'namespace' && open[inNamespaces].startDepth === inNamespaces) {
					inNamespaces++;
				}
				if (k === 0 && depth > inNamespaces) {
					// a closing brace in the first column ends everything but those namespaces (it repairs a brace count that went wrong)
					depth = inNamespaces;
					paren = 0;
					close(inNamespaces, lineNo);
				} else {
					if (k === 0) {
						paren = 0;
					}
					let j = open.length;
					while (j > 0 && open[j - 1].startDepth >= depth) {
						j--;
					}
					close(j, lineNo);
				}
			} else if (ch === 40 || ch === 91) {
				paren++;
			} else if (ch === 41 || ch === 93) {
				paren = Math.max(0, paren - 1);
			} else if (ch === 59 /* ; */ && paren === 0) {
				const o = open[open.length - 1];
				if (o && !o.opened && o.startDepth === depth) {
					close(open.length - 1, lineNo);
				}
			}
		}
		if (trimmed) {
			lastCode = lineNo;
			// a language without statement ends (Go): a declaration that opened no body ends with its line
			if (lineEnds && paren === 0 && open.length && !open[open.length - 1].opened) {
				close(open.length - 1, lineNo);
			}
		}
	}
	close(0, lastCode || lines.length);
	return symbols.map(s => (s[5] === undefined ? s.slice(0, 5) : s) as unknown as OutlineSymbol);
}

// ---------------------------------------------------------------------------------------------------------------------
// Python (indentation)
// ---------------------------------------------------------------------------------------------------------------------

function pythonOutline(text: string): OutlineSymbol[] {
	const lines = text.split('\n');
	const symbols: (string | number | undefined)[][] = [];
	const open: { readonly index: number; readonly indent: number; readonly kind: 'class' | 'def' }[] = [];
	let triple: string | undefined;
	let brackets = 0;
	let lastCode = 0;
	const closeTo = (indent: number) => {
		while (open.length && open[open.length - 1].indent >= indent) {
			const o = open.pop()!;
			if (o.index >= 0) {
				symbols[o.index][3] = Math.max(Number(symbols[o.index][2]), lastCode);
			}
		}
	};
	for (let li = 0; li < lines.length; li++) {
		const raw = lines[li].replace(/\r$/, '');
		const lineNo = li + 1;
		if (triple) {
			if (raw.includes(triple)) {
				triple = undefined;
			}
			lastCode = lineNo;
			continue;
		}
		const trimmed = raw.trim();
		if (!trimmed || trimmed.startsWith('#')) {
			continue;
		}
		const indent = raw.length - raw.trimStart().length;
		const continuation = brackets > 0 || /^[)\]}]/.test(trimmed);
		if (!continuation) {
			closeTo(indent);
			const m = /^(?:async\s+)?(def|class)\s+([A-Za-z_]\w*)/.exec(trimmed);
			if (m) {
				const parent = open.length ? open[open.length - 1] : undefined;
				let index = -1;
				if (symbols.length < OUTLINE_MAX_SYMBOLS && (!parent || parent.kind === 'class' && parent.index >= 0)) {
					index = symbols.length;
					const row: (string | number | undefined)[] = [m[2], m[1] === 'class' ? 'class' : parent ? 'method' : 'function', lineNo, lineNo, parent ? Number(symbols[parent.index][4]) + 1 : 0];
					if (parent) {
						row.push(String(symbols[parent.index][0]));
					}
					symbols.push(row);
				}
				open.push({ index, indent, kind: m[1] === 'class' ? 'class' : 'def' });
			} else if (indent === 0 && symbols.length < OUTLINE_MAX_SYMBOLS) {
				const c = /^([A-Z][A-Z0-9_]*)\s*(?::[^=]+)?=(?!=)/.exec(trimmed);
				if (c) {
					symbols.push([c[1], 'const', lineNo, lineNo, 0]);
				}
			}
		}
		// strings and comments out, then count the brackets and look for a """ string that stays open
		const tq = /("""|''')/.exec(trimmed);
		let code = trimmed;
		if (tq) {
			const rest = trimmed.slice(tq.index + 3);
			if (!rest.includes(tq[1])) {
				triple = tq[1];
			}
			code = trimmed.slice(0, tq.index);
		}
		code = code.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""').replace(/#.*$/, '');
		for (let k = 0; k < code.length; k++) {
			const ch = code.charCodeAt(k);
			if (ch === 40 || ch === 91 || ch === 123) {
				brackets++;
			} else if (ch === 41 || ch === 93 || ch === 125) {
				brackets = Math.max(0, brackets - 1);
			}
		}
		lastCode = lineNo;
	}
	closeTo(0);
	return symbols as unknown as OutlineSymbol[];
}

// ---------------------------------------------------------------------------------------------------------------------
// Markdown headings
// ---------------------------------------------------------------------------------------------------------------------

function markdownOutline(text: string): OutlineSymbol[] {
	const lines = text.split('\n');
	const rows: (string | number)[][] = [];
	let fence: string | undefined;
	for (let li = 0; li < lines.length && rows.length < OUTLINE_MAX_SYMBOLS; li++) {
		const line = lines[li];
		const f = /^\s{0,3}(```+|~~~+)/.exec(line);
		if (f) {
			fence = fence ? (f[1][0] === fence[0] && f[1].length >= fence.length ? undefined : fence) : f[1];
			continue;
		}
		if (fence) {
			continue;
		}
		const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
		if (m) {
			rows.push([m[2].length > 120 ? `${m[2].slice(0, 117)}...` : m[2], 'heading', li + 1, lines.length, m[1].length - 1]);
		}
	}
	// a heading ends where the next heading of its level (or above) starts
	let total = lines.length;
	if (total > 1 && lines[total - 1] === '') {
		total--;
	}
	for (let i = 0; i < rows.length; i++) {
		let end = total;
		for (let j = i + 1; j < rows.length; j++) {
			if (Number(rows[j][4]) <= Number(rows[i][4])) {
				end = Number(rows[j][2]) - 1;
				break;
			}
		}
		rows[i][3] = Math.max(Number(rows[i][2]), end);
	}
	return rows as unknown as OutlineSymbol[];
}

/** The outline of a file (empty for a language without rules, and for text that looks generated). */
export function outlineOf(path: string, text: string): OutlineSymbol[] {
	const ext = extensionOf(path);
	const lang = LANGUAGES[ext];
	if (!lang?.family || !text) {
		return [];
	}
	try {
		switch (lang.family) {
			case 'ts': return braceOutline(text, matchTs, { backtick: true, regex: true, lifetimes: false }, false, false);
			case 'go': return braceOutline(text, matchGo, { backtick: true, regex: false, lifetimes: false }, false, false, true);
			case 'rust': return braceOutline(text, matchRust, { backtick: false, regex: false, lifetimes: true }, false, false);
			case 'java': return braceOutline(text, matchJava, { backtick: false, regex: false, lifetimes: false }, false, false);
			case 'c': return braceOutline(text, matchC, { backtick: false, regex: false, lifetimes: false }, /^h/.test(ext), true);
			case 'generic': return braceOutline(text, matchGeneric, { backtick: false, regex: false, lifetimes: false, hash: ext === 'php' }, false, false);
			case 'python': return pythonOutline(text);
			case 'markdown': return markdownOutline(text);
			default: return [];
		}
	} catch {
		return [];
	}
}

/** The number of lines of a text (a last line without a line break counts). */
export function countLines(text: string): number {
	if (!text) {
		return 0;
	}
	let n = 0;
	for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) {
		n++;
	}
	return text.charCodeAt(text.length - 1) === 10 ? n : n + 1;
}

/** True when a text looks generated or minified (very long lines): it gets no outline. */
export function looksGenerated(text: string, lines: number): boolean {
	return text.length > 20000 && text.length / Math.max(1, lines) > 400;
}

/** The outline as indented lines: "kind name  first-last". */
export function formatOutline(symbols: readonly OutlineSymbol[], indent = ''): string[] {
	return symbols.map(s => `${indent}${'  '.repeat(Math.min(6, s[4]))}${s[1]} ${s[0]}  ${s[2] === s[3] ? s[2] : `${s[2]}-${s[3]}`}`);
}
