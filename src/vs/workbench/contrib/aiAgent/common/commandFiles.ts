/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { classifyCommand, ICommandClass, ICommandSegment } from './commandKind.js';

/*
 * AI-07: which files a command line says that it works on. Nobody can see who wrote a file while a command ran: the
 * command, or the user in another editor. A file the command works on by name is taken for its own.
 */

/** The git commands that write files of the project (commit, add, log ... only name them). */
const GIT_WRITES = new Set(['mv', 'rm', 'checkout', 'restore', 'reset', 'switch', 'stash', 'apply', 'am', 'merge', 'rebase', 'pull', 'cherry-pick', 'revert', 'clean']);
/** What stands before the program: settings, loop words, programs that start another one. */
const BEFORE = /^(?:[{}!]|time|then|do|else|elif|if|while|until|nohup|caffeinate|command|builtin|exec)$|^[A-Za-z_]\w*\+?=/;
/** The same, with options of their own (timeout 60, env A=1, xargs -n 1, npx -y). */
const STARTS_ANOTHER = /^(?:sudo|doas|env|nice|timeout|gtimeout|xargs|npx|bunx|pnpx)$/;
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
const WORD_ENDS = /[\s'"`()<>|&;,=:]/;

type Word = ICommandSegment['words'][number];
export type IsNamed = (path: string) => boolean;

const blank = (text: string) => ' '.repeat(text.length);
const slashes = (text: string) => text.replaceAll('\\', '/');

/** The program of a part and its words, without what stands before it. */
function programOf(words: readonly Word[]): { readonly name: string; readonly before: readonly Word[]; readonly args: readonly Word[] } {
	let at = 0;
	for (; at < words.length && !words[at].quoted; at++) {
		if (STARTS_ANOTHER.test(words[at].v)) {
			const takes = /px$/.test(words[at].v) ? /^(?:-p|--package)$/ : /^-[nIPLsugk]$/;
			while (at + 1 < words.length && /^(?:-|\d+[smhd]?$|[A-Za-z_]\w*=)/.test(words[at + 1].v)) {
				// (xargs -n 1, xargs -I {}, npx -p typescript: the value of the option)
				at += takes.test(words[at + 1].v) ? 2 : 1;
			}
		} else if (!BEFORE.test(words[at].v)) {
			break;
		}
	}
	// (npx prettier@3)
	const name = (words[at]?.v ?? '').replace(/^.*[\\/]/, '').replace(/(?<=.)@[\w.^~-]*$/, '').replace(/\.(?:exe|cmd)$/i, '');
	return { name, before: words.slice(0, at + 1), args: words.slice(at + 1) };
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
 * Whether a command line works on a file (its full path): only when it names that very file. What it reaches by a pattern,
 * by a folder or by what a program does by itself (git, a formatter, a package manager) somebody else may have changed
 * meanwhile, so nobody knows the author of that (AI-43). What its parts only read, run or commit does not count either.
 */
export function filesOfCommand(command: string, cls: ICommandClass = classifyCommand(command)): IsNamed {
	let text = command;
	const named: IsNamed[] = [];
	const leave = (words: readonly Word[]) => words.forEach(w => { text = `${text.slice(0, w.s)}${blank(text.slice(w.s, w.e))}${text.slice(w.e)}`; });
	for (const s of cls.segments) {
		const { name, before, args } = programOf(s.words);
		const src = before.length ? command.slice(before[before.length - 1].s, s.words[s.words.length - 1].e) : '';
		if (/^(?:cd|pushd|find|\[\[?)$/.test(name) || onlyLooks(name, args, src)) {
			leave(s.words);
			continue;
		}
		// (what stands before the program, and the program itself)
		leave(before);
		const inner = SHELL.test(name) ? args[args.findIndex(w => /^-\w*c$/.test(w.v)) + 1] : undefined;
		if (inner && inner !== args[0]) {
			leave(args);
			named.push(filesOfCommand(inner.v));
			continue;
		}
		const written = args.filter((w, i) => OUTPUT.test(args[i - 1]?.v ?? '') || cls.paths.some(p => p.path === w.v && p.role === 'write' && p.does !== 'look'));
		const script = RUNS_A_SCRIPT.test(name) && !args.some(w => IS_CODE.test(w.v) || (name === 'php' && w.v === '-r')) ? args.find(w => !w.v.startsWith('-') && !(/^(?:deno|bun)$/.test(name) && w.v === 'run')) : undefined;
		leave(args.filter(w => !written.includes(w) && (w === script || cls.paths.some(p => p.path === w.v))));
	}
	text = slashes(text.replace(LOADS, blank));
	return path => isNamedIn(text, slashes(path)) || named.some(is => is(path));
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
		// (a folder with a blank in its name: the whole path)
		if ((end === text.length || WORD_ENDS.test(text[end])) && (file.endsWith(`/${word}`) || text.endsWith(file, end))) {
			return true;
		}
	}
	return false;
}
