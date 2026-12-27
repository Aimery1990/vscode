/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { match } from '../../../../base/common/glob.js';
import { posix } from '../../../../base/common/path.js';
import { classifyCommand, ICommandClass, ICommandSegment } from './commandKind.js';

/*
 * AI-07: which files a command line says that it works on. Nobody can see who wrote a file while a command ran: the
 * command, or the user in another editor. A file the command works on by name is taken for its own.
 */

/** The git commands that write files of the project (commit, add, log ... only name them). */
const GIT_WRITES = new Set(['mv', 'rm', 'checkout', 'restore', 'reset', 'switch', 'stash', 'apply', 'am', 'merge', 'rebase', 'pull', 'cherry-pick', 'revert', 'clean']);
/** What stands before the program: settings, loop words, programs that start another one. */
const BEFORE = /^(?:[{}!]|time|then|do|else|elif|if|while|until|nohup|caffeinate|command|builtin|exec|npx|bunx|pnpx)$|^[A-Za-z_]\w*\+?=/;
/** The same, with options of their own (timeout 60, env A=1, xargs -n 1). */
const STARTS_ANOTHER = /^(?:sudo|doas|env|nice|timeout|gtimeout|xargs)$/;
/** Programs that run or check the files they are given. */
const RUNNERS = /^(?:jest|vitest|mocha|ava|pytest|unittest|playwright|cypress|phpunit|rspec|tsc|py_compile|mypy|pyright|flake8|pylint)$/;
/** ... with these words after them. */
const RUNS_WITH: readonly (readonly [name: RegExp, words: RegExp])[] = [
	[/^go$/, /^(?:run|test|vet|build)\b/], [/^deno$/, /^(?:test|check|lint)\b/], [/^cargo$/, /^(?:run|test|check|build|clippy)\b/],
	[/^(?:npm|yarn|pnpm|bun)$/, /^(?:(?:run|run-script|exec|dlx|x) )?(?:test|t|jest|vitest|mocha|ava|playwright|tsc)(?: |$)/], [/^python[\d.]*$/, /^-m (?:pytest|unittest|py_compile|mypy|pylint|flake8)\b/], [/^node$/, /^-c\b/]
];
/** ... as long as they do not correct them. */
const LINTERS = /^(?:eslint|stylelint|oxlint|biome|ruff|rubocop)$/;
const CORRECTS = /^(?:--fix.*|--write|--apply.*|format|-[aA])$/;
const ONLY_LOOKS = /^--(?:test|check|dry-run|noEmit|diff)(?:=|$)/;
/** Their first word that is no option is the script they run (not with -e, -c, -m ...). */
const RUNS_A_SCRIPT = /^(?:node|bun|deno|tsx|ts-node|python[\d.]*|bash|sh|zsh|ruby|perl|php)$/;
const IS_CODE = /^(?:-\w*[ecmp]|--eval|--print)$/;
const SHELL = /^(?:bash|sh|zsh|dash|ksh)$/;
/** The word after it is a file the program writes. */
const OUTPUT = /^(?:-o|--out|--output|--outfile)$/;
/** What code only loads: require('./a.js'), from './a.js'. */
const LOADS = /\b(?:require|import)\s*\(\s*\\?(['"`])[^'"`]*?\\?\1\s*\)|\bfrom\s+\\?(['"`])[^'"`]*?\\?\2/g;
const PATTERN = /[*?]|\{[^{}]*,[^{}]*\}/;
const WORD_ENDS = /[\s'"`()<>|&;,=:]/;

type Word = ICommandSegment['words'][number];
/** `isNew`: the file was not there before the command. */
export type IsNamed = (path: string, isNew?: boolean) => boolean;

const blank = (text: string) => ' '.repeat(text.length);
const slashes = (text: string) => text.replaceAll('\\', '/');

/** The program of a part and its words, without what stands before it. */
function programOf(words: readonly Word[]): { readonly name: string; readonly before: readonly Word[]; readonly args: readonly Word[]; readonly fed: boolean } {
	let at = 0;
	let fed = false;
	for (; at < words.length && !words[at].quoted; at++) {
		if (STARTS_ANOTHER.test(words[at].v)) {
			fed ||= words[at].v === 'xargs';
			while (at + 1 < words.length && /^(?:-|\d+[smhd]?$|[A-Za-z_]\w*=)/.test(words[at + 1].v)) {
				// (xargs -n 1, xargs -I {}: the value of the option)
				at += /^-[nIPLsugk]$/.test(words[at + 1].v) ? 2 : 1;
			}
		} else if (!BEFORE.test(words[at].v)) {
			break;
		}
	}
	const name = (words[at]?.v ?? '').replace(/^.*[\\/]/, '').replace(/\.(?:exe|cmd)$/i, '');
	return { name, before: words.slice(0, at + 1), args: words.slice(at + 1), fed };
}

/** commit of `git -C src commit -m x`. */
const gitCommand = (args: readonly Word[]) => args.find((w, i) => !w.v.startsWith('-') && !/^-[Cc]$/.test(args[i - 1]?.v ?? ''))?.v;

/** Whether a program surely writes none of the files its words name. */
function onlyLooks(name: string, args: readonly Word[], text: string): boolean {
	if (name === 'git') {
		return !GIT_WRITES.has(gitCommand(args) ?? '');
	}
	const plain = args.filter(w => !w.quoted).map(w => w.v);
	return RUNNERS.test(name) || RUNS_WITH.some(([is, words]) => is.test(name) && words.test(plain.join(' '))) || (LINTERS.test(name) && !plain.some(w => CORRECTS.test(w)))
		|| plain.some(w => ONLY_LOOKS.test(w)) || classifyCommand(text).kind === 'read';
}

/**
 * Whether a command line works on a file (its full path) by its name, or by a pattern (src/*.ts). `from`: the folder the
 * line starts in. What its parts only read, run or commit does not count.
 */
export function filesOfCommand(command: string, cls: ICommandClass = classifyCommand(command), from?: string): IsNamed {
	let text = command;
	const named: IsNamed[] = [];
	const patterns: string[] = [];
	const intoNew: string[] = [];
	/** The folder a part runs in; undefined: not known. */
	let folder = from === undefined ? undefined : slashes(from);
	/** The cd's of the line, when the first folder is not known. */
	let below = '';
	const leave = (words: readonly Word[]) => words.forEach(w => { text = `${text.slice(0, w.s)}${blank(text.slice(w.s, w.e))}${text.slice(w.e)}`; });
	/** A pattern as it is from the root; undefined: nobody can say which files it means (it begins with a variable, or it is everything there is). */
	const fromRoot = (word: string): string | undefined => {
		const p = slashes(word);
		if (/^(?:~|\$)/.test(p)) {
			return undefined;
		}
		if (/^(?:\/|[A-Za-z]:\/)/.test(p)) {
			return posix.normalize(p);
		}
		if (folder !== undefined) {
			return posix.join(folder, p);
		}
		const rest = posix.join(below, p).replace(/^(?:\.\.\/)+/, '');
		return /^[*?/]+$/.test(rest) ? undefined : `**/${rest}`;
	};
	const add = (list: string[], ...words: (string | undefined)[]) => list.push(...words.filter((w): w is string => w !== undefined));

	cls.segments.forEach((s, i) => {
		const { name, before, args } = programOf(s.words);
		const src = s.words.length ? command.slice(s.words[0].s, s.words[s.words.length - 1].e) : '';
		if (name === 'cd' || name === 'pushd') {
			const to = args.find(w => !w.v.startsWith('-'))?.v;
			if (to !== undefined && !s.toPipe) {
				const dir = slashes(to);
				const isRoot = /^(?:\/|[A-Za-z]:\/)/.test(dir);
				const known = !/^(?:~|\$)/.test(dir);
				below = isRoot || !known ? '' : posix.join(below, dir);
				folder = isRoot ? dir : known && folder !== undefined ? posix.join(folder, dir) : undefined;
			}
			leave(s.words);
			return;
		}
		// (what stands before the program, and the program itself)
		leave(before);
		const inner = SHELL.test(name) ? args[args.findIndex(w => /^-\w*c$/.test(w.v)) + 1] : undefined;
		if (inner && inner !== args[0]) {
			leave(args);
			named.push(filesOfCommand(inner.v, undefined, folder));
			return;
		}
		const next = cls.segments[i + 1] && programOf(cls.segments[i + 1].words);
		const nextText = next ? [next.name, ...next.args.map(w => w.v)].join(' ') : '';
		/** Its output is the list of files for the next part, which changes them (grep -l x src | xargs sed -i ...). */
		const feeds = s.toPipe && !!next?.fed && !onlyLooks(next.name, next.args, nextText);
		if (name === 'find') {
			const starts = args.slice(0, args.findIndex(w => /^[-(!]/.test(w.v)) + 1 || undefined).filter(w => !/^[-(!]/.test(w.v));
			const exec = args.findIndex(w => /^-(?:exec|ok)(?:dir)?$/.test(w.v));
			const run = exec < 0 ? [] : args.slice(exec + 1).filter(w => !/^(?:\{\}|;|\+)$/.test(w.v));
			if (feeds || args.some(w => w.v === '-delete') || (run.length && !onlyLooks(programOf(run).name, programOf(run).args, run.map(w => w.v).join(' ')))) {
				const names = args.filter((w, j) => /^-i?name$/.test(args[j - 1]?.v ?? '')).map(w => w.v);
				for (const dir of starts.length ? starts.map(w => w.v) : ['.']) {
					add(patterns, ...(names.length ? names : ['*']).map(n => fromRoot(`${dir}/**/${n}`)));
				}
			}
			leave(s.words);
			return;
		}
		if (feeds) {
			// (a folder it looks through, and a pattern of git, mean the files at every depth)
			for (const w of args.filter(x => !x.v.startsWith('-'))) {
				const isPath = cls.paths.some(p => p.path === w.v);
				add(patterns, PATTERN.test(w.v) ? fromRoot(w.v.includes('/') ? w.v : `**/${w.v}`) : isPath ? fromRoot(`${w.v}/**`) : undefined);
			}
			return;
		}
		if (onlyLooks(name, args, src)) {
			leave(s.words);
			return;
		}
		const written = args.filter((w, j) => OUTPUT.test(args[j - 1]?.v ?? '') || cls.paths.some(p => p.path === w.v && p.role === 'write' && p.does !== 'look'));
		const script = RUNS_A_SCRIPT.test(name) && !args.some(w => IS_CODE.test(w.v) || (name === 'php' && w.v === '-r')) ? args.find(w => !w.v.startsWith('-') && !(/^(?:deno|bun)$/.test(name) && w.v === 'run')) : undefined;
		const read = args.filter(w => !written.includes(w) && (w === script || cls.paths.some(p => p.path === w.v)));
		add(patterns, ...args.filter(w => !read.includes(w) && PATTERN.test(w.v) && !(w.quoted && /\s/.test(w.v))).map(w => fromRoot(w.v)));
		const moves = /^(?:cp|mv|rsync|ln|install)$/.test(name) || (name === 'git' && gitCommand(args) === 'mv');
		if (moves) {
			// (into a folder: the files have their names of before there)
			const files = args.filter(w => !w.v.startsWith('-') && !(name === 'git' && w.v === 'mv'));
			const target = files.pop()?.v;
			if (target !== undefined && files.length) {
				add(patterns, ...files.filter(w => PATTERN.test(w.v)).map(w => fromRoot(`${target}/${posix.basename(slashes(w.v))}`)));
				add(intoNew, fromRoot(`${target}/**`));
			}
		}
		leave(read);
	});
	text = slashes(text.replace(LOADS, blank));
	return (path, isNew) => {
		const file = slashes(path);
		return isNamedIn(text, file) || patterns.some(p => match(p, file)) || (!!isNew && intoNew.some(p => match(p, file))) || named.some(is => is(path, isNew));
	};
}

/** Package managers, the words with which they change their lists, and what they keep. */
const PACKAGES = /^(?:npm|yarn|pnpm|bun|pip[\d.]*|pipenv|poetry|uv|cargo|go|bundle|gem|composer|pod)$/;
const CHANGES_LISTS = /^(?:install|i|ci|add|remove|rm|uninstall|un|update|up|upgrade|dedupe|audit|lock|sync|link|init|version|get|mod|require|exec|dlx|download|tidy)$/;
const LISTS = /(?:^|\/)(?:package\.json|[\w.-]*lock(?:file)?(?:\.\w+)?|npm-shrinkwrap\.json|pnpm-workspace\.yaml|pyproject\.toml|Pipfile|Cargo\.toml|go\.(?:mod|sum)|Gemfile|Podfile|composer\.json|requirements[\w.-]*\.txt)$|(?:^|\/)(?:node_modules|vendor|Pods|\.venv|\.yarn)\//;
/** Programs that write the files anew that lie in the folders they are given (without one: in the folder they run in). */
const CORRECTORS: readonly (readonly [name: RegExp, words: RegExp])[] = [
	[/^prettier$/, /(?:^| )(?:--write|-w)(?: |$)/], [LINTERS, /(?:^| )(?:--fix\S*|--write|--apply\S*|format|-[aA])(?: |$)/], [/^(?:black|isort|autopep8|rustfmt|swiftformat|ktlint)$/, /^/], [/^gofmt$/, /(?:^| )-w(?: |$)/],
	[/^(?:clang-format|autoflake)$/, /(?:^| )(?:-i|--in-place)(?: |$)/], [/^(?:cargo|go|deno|dprint|terraform|dotnet|mix|zig)$/, /^(?:fmt|format)(?: |$)/], [/^dart$/, /^(?:format|fix)(?: |$)/]
];
/** They write, move or remove whole folders. */
const ON_FOLDERS = /^(?:rm|rmdir|mv|cp|rsync|ditto|unzip|tar|ln|install|chmod|chown|touch)$/;

/**
 * AI-43: whether a command line works on a file by its kind, though it does not name it: git brings another state of the
 * project, a package manager writes its lists, a program that corrects code goes through a folder. Not what a script does
 * (npm run format, node gen.js): nobody sees that from the line.
 */
export function changesByKind(command: string, from?: string, cls: ICommandClass = classifyCommand(command)): IsNamed {
	const is: IsNamed[] = [];
	const isRoot = (p: string) => /^(?:\/|[A-Za-z]:\/)/.test(p);
	/** The folder the part runs in, from the root; undefined: not known. */
	let folder = from !== undefined && isRoot(slashes(from)) ? slashes(from) : undefined;
	for (const s of cls.segments) {
		const { name, args } = programOf(s.words);
		const plain = args.filter(w => !w.v.startsWith('-')).map(w => slashes(w.v));
		const text = args.map(w => w.v).join(' ');
		/** What a word means, from the root when that is known. */
		const inside = (word: string) => posix.normalize(isRoot(word) || folder === undefined ? word : posix.join(folder, word)).replace(/(?<=.)\/$/, '');
		const below = (words: readonly string[]) => {
			const all = words.filter(w => !/^(?:~|\$)/.test(w)).map(inside);
			is.push(path => all.some(f => f === '.' || (isRoot(f) ? slashes(path).startsWith(f === '/' ? f : `${f}/`) : slashes(path).includes(`/${f.replace(/^(?:\.\.\/)+/, '')}/`))));
		};
		if (name === 'cd' || name === 'pushd') {
			const to = plain[0] === undefined || s.toPipe ? folder : /^(?:~|\$)/.test(plain[0]) ? undefined : inside(plain[0]);
			folder = to !== undefined && isRoot(to) ? to : undefined;
		} else if (SHELL.test(name) && args.some(w => /^-\w*c$/.test(w.v))) {
			const inner = args[args.findIndex(w => /^-\w*c$/.test(w.v)) + 1];
			is.push(...(inner ? [changesByKind(inner.v, folder)] : []));
		} else if (name === 'git') {
			is.push(...(GIT_WRITES.has(gitCommand(args) ?? '') && !args.some(w => ONLY_LOOKS.test(w.v)) && !/\bstash (?:list|show)\b/.test(text) ? [() => true] : []));
		} else if (CORRECTORS.some(([n, words]) => n.test(name) && words.test(text)) && !args.some(w => ONLY_LOOKS.test(w.v))) {
			const where = plain.slice(/^(?:fmt|format|fix|check|lint)$/.test(plain[0] ?? '') ? 1 : 0);
			below(where.length ? where : ['.']);
		} else if (PACKAGES.test(name)) {
			// (yarn alone installs)
			is.push(...((plain[0] === undefined ? name === 'yarn' : CHANGES_LISTS.test(plain[0])) ? [(path: string) => LISTS.test(slashes(path))] : []));
		} else if (ON_FOLDERS.test(name)) {
			below(plain);
		}
	}
	return (path, isNew) => is.some(f => f(path, isNew));
}

/** Whether a text names a file (its full path), from whatever folder. */
function isNamedIn(text: string, file: string): boolean {
	const name = file.slice(file.lastIndexOf('/') + 1);
	for (let i = name ? text.indexOf(name) : -1; i >= 0; i = text.indexOf(name, i + 1)) {
		const end = i + name.length;
		let from = i;
		while (from > 0 && !WORD_ENDS.test(text[from - 1])) {
			from--;
		}
		// (what stands before the first folder says only where the command runs)
		const word = text.slice(from, end).replace(/^(?:(?:\.{0,2}|~|\$\w+)\/)+/, '');
		if ((end === text.length || WORD_ENDS.test(text[end])) && file.endsWith(`/${word}`)) {
			return true;
		}
	}
	return false;
}
