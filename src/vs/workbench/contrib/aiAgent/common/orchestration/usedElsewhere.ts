/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isTestFile } from '../deliveryCheck.js';
import { IFileBeforeAfter } from '../fileProgress.js';
import { oneLine } from './textParts.js';

/*
 * AI-07: what the program itself can see about a change, without a model, when a worker says that its step is done:
 * a function that is called and not imported, and the places that use a function that is different now and that nobody
 * looked at. Both were seen in real runs where every test had passed: the forgotten import stood in a line that no test
 * reached ("two repeating bookings"), and a parser that had become stricter broke the import of another file.
 * It reads text, no syntax tree, so it says only what is nearly sure, and the worker is asked once.
 */

export interface ICodeFile {
	readonly path: string;
	readonly text: string;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const JS = /\.[cm]?[jt]sx?$/i;
const PY = /\.py$/i;
const CODE = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|swift|cs|rb|php|vue|svelte)$/i;
/** Code of the project itself (a test is run, so it says by itself what it lacks). */
export const isOwnCode = (path: string) => CODE.test(path) && !isTestFile(path);

const norm = (path: string) => path.replace(/\\/g, '/').replace(/^\.\//, '');
const folderOf = (path: string) => norm(path).split('/').slice(0, -1).join('/');

/** How other files name this one: "src/dates.js" -> "dates", "shop/index.ts" and "shop/__init__.py" -> "shop". */
function moduleName(path: string): string {
	const parts = norm(path).split('/');
	const stem = parts.pop()!.replace(/\.[^.]+$/, '');
	return /^(?:index|__init__|mod)$/.test(stem) ? parts.pop() ?? stem : stem;
}

const importOf = (names: readonly string[]) => `\\b(?:import|from|require|include|use)\\b.*(?<![\\w$-])(?:${names.map(esc).join('|')})(?![\\w$-])`;

/** The search for the files that use one of these (a regular expression and a glob); undefined: nothing to look for. */
export function usersSearch(paths: readonly string[]): { readonly query: string; readonly glob: string } | undefined {
	const names = [...new Set(paths.filter(isOwnCode).map(moduleName))].filter(n => n).slice(0, 12);
	return names.length ? { query: importOf(names), glob: '**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts,py,go,rs,java,kt,swift,cs,rb,php,vue,svelte}' } : undefined;
}

// ----- which functions are different now -----

const WORDS = '(?:(?:export|default|async|public|private|protected|internal|static|final|override|open|suspend|inline|abstract|readonly|pub(?:\\([^)]*\\))?)\\s+)*';
const FUNCTION = new RegExp(`^\\s*${WORDS}(?:function\\s*\\*?|def|func|fn|fun)\\s+(?:\\([^)]*\\)\\s*)?(?:self\\.)?([\\w$]+)`);
const ARROW = new RegExp(`^\\s*${WORDS}(?:const|let|var)\\s+([\\w$]+)[^=]*=\\s*(?:async\\s*)?(?:function\\b|\\($|\\([^()]*\\)\\s*(?::[^=]+)?=>|[\\w$]+\\s*=>)`);
const METHOD = new RegExp(`^\\s+${WORDS}(?:[\\w<>[\\],.?]+\\s+)?([\\w$]+)\\s*\\((?:[^()'"\`=]|=(?!>))*\\)\\s*(?::[^{]+|throws [^{]+)?\\{\\s*$`);
const NO_NAMES = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'function', 'return', 'else', 'do', 'try', 'new', 'await', 'typeof', 'when', 'match', 'constructor', '__init__']);

function nameIn(line: string): string | undefined {
	const name = (FUNCTION.exec(line) ?? ARROW.exec(line) ?? METHOD.exec(line))?.[1];
	return name && !NO_NAMES.has(name) ? name : undefined;
}

const indentOf = (line: string) => /^\s*/.exec(line)![0].replace(/\t/g, '    ').length;
const isComment = (line: string) => /^\s*(?:\/\/|\/\*|\*|#(?!\[))/.test(line);

/** The text of every function, by its name: up to the next line that is not further in. */
function functionsIn(text: string): Map<string, string> {
	const lines = text.split(/\r?\n/);
	const found = new Map<string, string>();
	lines.forEach((line, i) => {
		const name = nameIn(line);
		if (!name) {
			return;
		}
		const own = [line.trim()];
		for (const next of lines.slice(i + 1)) {
			if (next.trim() && indentOf(next) <= indentOf(line) && !/^\s*[)\]}]/.test(next)) {
				break;
			}
			if (next.trim() && !isComment(next)) {
				own.push(next.trim());
			}
		}
		found.set(name, `${found.get(name) ?? ''}${own.join('\n')}\n`);
	});
	return found;
}

/** The functions that were there before and are different, or gone, now. */
export function changedFunctions(before: string, after: string): string[] {
	const now = functionsIn(after);
	return [...functionsIn(before)].filter(([name, text]) => now.get(name) !== text).map(([name]) => name);
}

// ----- who uses them -----

export interface IUse {
	readonly path: string;
	/** The changed file and its functions that are used here. */
	readonly of: string;
	readonly names: readonly string[];
	/** "12: return date, durations.parse(rest)" */
	readonly lines: readonly string[];
}

/** Things every program has that are called the same. */
const NOT_OURS = /(?:\b(?:JSON|Math|Object|Array|Number|String|Date|Promise|Reflect|console|json|re|os|sys|math|path|fs|time|datetime|shutil|subprocess)\.)$/;

/** Where the code of `file` uses functions of a changed file. */
function usesIn(file: ICodeFile, changed: { readonly path: string; readonly names: readonly string[] }): IUse | undefined {
	const lines = file.text.split(/\r?\n/);
	const imports = new RegExp(importOf([moduleName(changed.path)]));
	if (!changed.names.length || !lines.some(l => imports.test(l))) {
		return undefined;
	}
	const name = new RegExp(`(?<![\\w$])(${changed.names.map(esc).join('|')})(?![\\w$])`, 'g');
	const names = new Set<string>();
	const used = lines.flatMap((line, i) => {
		if (isComment(line) || /^\s*(?:import|from|export)\b|\brequire\(|^\s*\}\s*from\b/.test(line)) {
			return [];
		}
		const found = [...line.matchAll(name)].filter(m => !NOT_OURS.test(line.slice(0, m.index)) && nameIn(line) !== m[1]);
		found.forEach(m => names.add(m[1]));
		return found.length ? [`${i + 1}: ${oneLine(line, 160)}`] : [];
	});
	return used.length ? { path: file.path, of: changed.path, names: [...names], lines: used } : undefined;
}

/** The files, of those given, that use a function that is different now. */
export function usersOfChanges(changes: readonly IFileBeforeAfter[], files: readonly ICodeFile[]): IUse[] {
	const changed = changes.filter(c => isOwnCode(c.path) && c.before !== undefined).map(c => ({ path: c.path, names: changedFunctions(c.before!, c.after ?? '') }));
	return files.flatMap(f => changed.map(c => usesIn(f, c)).filter(u => u !== undefined));
}

// ----- a function that is called and not imported -----

/** The code without its comments and its texts. */
function bare(file: ICodeFile): string {
	return file.text.replace(PY.test(file.path)
		? /'''[\s\S]*?'''|"""[\s\S]*?"""|#[^\n]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g
		: /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g, ' "" ');
}

/** Whether every place that has this name only calls it, so nothing in the file says what it is. */
function onlyCalled(code: string, name: string): boolean {
	const n = esc(name);
	if (new RegExp(`(?<![\\w$.])${n}\\s*\\([^()]*\\)\\s*(?::[^{;()]*)?\\{`).test(code)) {
		return false;
	}
	return [...code.matchAll(new RegExp(`(?<![\\w$.#@])${n}(?![\\w$])`, 'g'))].every(m =>
		/^\s*\(/.test(code.slice(m.index + name.length)) && !/\b(?:function\s*\*?|def|class|async|static|get|set)\s*$/.test(code.slice(Math.max(0, m.index - 40), m.index)));
}

function gives(file: ICodeFile, name: string): boolean {
	const n = esc(name);
	return PY.test(file.path)
		? new RegExp(`^(?:(?:async\\s+)?def|class)\\s+${n}\\b`, 'm').test(file.text)
		: new RegExp(`\\bexport\\s+(?:default\\s+)?(?:async\\s+)?(?:function\\s*\\*?|const|let|var|class|enum)\\s+${n}(?![\\w$])|\\bexport\\s*\\{[^}]*(?<![\\w$])${n}(?![\\w$])[^}]*\\}|\\bmodule\\.exports\\s*=\\s*(?:${n}(?![\\w$])|\\{[^}]*(?<![\\w$])${n}(?![\\w$])[^}]*\\})|\\bexports\\.${n}\\s*=`).test(file.text);
}

/** The files of the project a file imports by their place ("./dates" -> "src/dates.js", "src/dates.ts" ...). */
export function importedFiles(file: ICodeFile): string[] {
	const at = folderOf(file.path);
	const joined = (spec: string) => {
		const parts = at ? at.split('/') : [];
		for (const p of spec.split('/')) {
			if (p === '..') {
				parts.pop();
			} else if (p && p !== '.') {
				parts.push(p);
			}
		}
		return `${norm(file.path).startsWith('/') ? '/' : ''}${parts.filter(p => p).join('/')}`;
	};
	if (PY.test(file.path)) {
		return [...file.text.matchAll(/^\s*from\s+(\.+)([\w.]*)\s+import\s+([\w, ]+)/gm)].flatMap(([, dots, module, names]) => {
			const base = joined(`${'../'.repeat(dots.length - 1)}${module.replace(/\./g, '/')}`);
			return module ? [`${base}.py`] : names.split(',').map(n => `${base ? `${base}/` : ''}${n.trim().split(' ')[0]}.py`);
		});
	}
	const specs = [...file.text.matchAll(/(?:\bfrom\s*|\brequire\(\s*|\bimport\s*\(?\s*)['"](\.{1,2}\/[^'"\n]+)['"]/g)].map(m => joined(m[1]));
	return [...new Set(specs)].flatMap(p => /\.[cm]?[jt]sx?$/.test(p) ? [p, p.replace(/js(x?)$/, 'ts$1')] : ['js', 'ts', 'tsx', 'jsx', 'mjs', 'cjs'].map(e => `${p}.${e}`).concat(`${p}/index.js`, `${p}/index.ts`));
}

/** The functions a file calls that one of `others` gives and that nothing in this file names. */
export function notImported(file: ICodeFile, others: readonly ICodeFile[]): { readonly name: string; readonly from: string }[] {
	const js = JS.test(file.path);
	const code = bare(file);
	if (!(js ? /\brequire\s*\(|\bimport\b|\bexports?\b/ : PY).test(js ? code : file.path) || (!js && /\bimport\s+\*/.test(code))) {
		return [];
	}
	const called = new Set([...code.matchAll(/(?<![\w$.#@])([A-Za-z_$][\w$]*)\s*\(/g)].map(m => m[1]));
	const near = others.filter(o => norm(o.path) !== norm(file.path) && (js ? JS : PY).test(o.path));
	return [...called].flatMap(name => {
		const from = NO_NAMES.has(name) || !onlyCalled(code, name) ? undefined : near.find(o => gives(o, name));
		return from ? [{ name, from: from.path }] : [];
	});
}

// ----- what the worker is told -----

/** Undefined: nothing to say. `asides`: files that a command changed which does not name them (JobFacts.asides). */
export function openPlaces(lacking: readonly { readonly path: string; readonly name: string; readonly from: string }[], uses: readonly IUse[], asides: readonly { readonly path: string; readonly command: string; readonly isGone?: boolean }[] = []): string | undefined {
	const lines = [
		...lacking.map(l => `- ${l.path} calls ${l.name}(), which ${l.from} has, but it does not import it: that line fails as soon as it is reached.`),
		...uses.slice(0, 6).map(u => `- ${u.path} uses ${u.names.map(n => `${n}()`).join(', ')} of ${u.of}, which is different now, and nobody has looked at it yet:\n${u.lines.slice(0, 4).map(l => `    ${l}`).join('\n')}`),
		...(uses.length > 6 ? [`- also: ${uses.slice(6, 20).map(u => u.path).join(', ')}`] : []),
		...asides.slice(0, 12).map(a => `- ${a.path} was there before, and you did not ${a.isGone ? 'delete it: it is gone since this ran' : 'write it: it changed while this ran'}: ${a.command.replace(/\s+/g, ' ').slice(0, 200)}`)
	];
	return lines.length ? `Not taken yet. The program looked at what changed:\n${lines.join('\n')}\n${[
		lacking.length ? 'Import what is missing.' : '',
		uses.length ? 'Read each of these places and run it once with an input it really gets: what worked there must still work, unless the request changes it.' : '',
		asides.length ? 'You know what your commands run. Only when a test or a try-out of yours writes exactly this, it wrote into real data: take that out again, and let the test work on a copy. Else the user or another program saved the file at that time: leave it as it is, and do nothing about it.' : ''
	].filter(x => x).join(' ')}` : undefined;
}
