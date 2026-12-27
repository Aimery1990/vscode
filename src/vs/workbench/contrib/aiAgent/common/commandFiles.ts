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
			// (these look through the folder they run in when they are given none)
			if (/^(?:rg|ag|ack|fd|git)$/.test(name) && !args.some(w => !w.v.startsWith('-') && (PATTERN.test(w.v) || cls.paths.some(p => p.path === w.v && p.path !== '.')))) {
				add(patterns, fromRoot('**'));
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
const PACKAGES = /^(?:npm|yarn|pnpm|bun|pipenv|poetry|uv|pdm|cargo|go|bundle|composer|pod)$/;
const CHANGES_LISTS = /^(?:install|i|ci|clean-install|add|remove|rm|uninstall|un|update|up|upgrade|dedupe|audit|lock|sync|link|init|version|get|mod|require|download|tidy|pkg|import)$/;
const LISTS = /(?:^|\/)(?:package\.json|[\w.-]*lock(?:file)?(?:\.\w+)?|npm-shrinkwrap\.json|pnpm-workspace\.yaml|pyproject\.toml|Pipfile|Cargo\.toml|go\.(?:mod|sum)|Gemfile|Podfile|composer\.json|requirements[\w.-]*\.txt)$|(?:^|\/)(?:node_modules|vendor|Pods|\.venv|\.yarn)\//;
/** Their options that take a word (npm --prefix web install, pnpm --filter web add zod), and the parts of a project they name (yarn workspace web add). */
const TAKES_A_WORD = /^(?:--prefix|--workspace|--filter|--filter-prod|--dir|--cwd|--package|--project|--directory|--group|--registry|-[wFCpG])$/;
/** They start a program of the project (pnpm exec prettier, uv run ruff, python -m black). */
const STARTS_WITH = /^(?:exec|dlx|x|run)$/;
/** Programs that write the files anew that lie in the folders they are given (without one: in the folder they run in). */
const CORRECTORS: readonly (readonly [name: RegExp, words: RegExp])[] = [
	[/^prettier$/, /(?:^| )(?:--write|-w)(?: |$)/], [LINTERS, /(?:^| )(?:--fix\S*|--write|--apply\S*|format|-[aA])(?: |$)/], [/^(?:black|isort|autopep8|rustfmt|swiftformat)$/, /^/], [/^(?:gofmt|goimports|gofumpt)$/, /(?:^| )-w(?: |$)/],
	[/^(?:clang-format|autoflake|yapf|swift-format)$/, /(?:^| )(?:-i|--in-place)(?: |$)/], [/^(?:cargo|go|deno|dprint|terraform|dotnet|mix|zig)$/, /^(?:fmt|format|fix)(?: |$)/], [/^cargo$/, /^clippy .*--fix(?: |$)/], [/^dart$/, /^(?:format|fix)(?: |$)/],
	[/^(?:golangci-lint|swiftlint|ktlint|standard|xo)$/, /(?:^| )(?:--fix|-F)(?: |$)/]
];
/** A name with an ending: a file, not a folder and not a branch (1.2 is no ending). */
const HAS_ENDING = /[^/]\.[a-z]\w{0,5}$/i;

const isRooted = (p: string) => /^(?:\/|[A-Za-z]:\/)/.test(p);
const isUnknown = (word: string) => /^(?:~|\$)/.test(word);

/** The words of a part that are no options. `takes`: the options whose next word belongs to them. */
const plainWords = (words: readonly string[], takes?: RegExp) => words.filter((w, i) => !w.startsWith('-') && !takes?.test(words[i - 1] ?? '')).map(slashes);

/** The program that a package manager, npx or python starts, with its words: prettier of `pnpm --filter web exec prettier@3 --write .`. */
function startedBy(name: string, words: readonly string[]): { readonly name: string; readonly words: readonly string[] } {
	const bare = (w: string) => w.replace(/^.*[\\/]/, '').replace(/(?<=.)@[^@]*$/, '').replace(/\.(?:exe|cmd)$/i, '');
	if (/^python[\d.]*$/.test(name)) {
		return words[0] === '-m' && words[1] ? { name: words[1], words: words.slice(2) } : { name, words };
	}
	if (!PACKAGES.test(name) && !/^(?:pipx|uvx|corepack)$/.test(name)) {
		return { name: bare(name), words };
	}
	let at = words.findIndex((w, i) => !w.startsWith('-') && !TAKES_A_WORD.test(words[i - 1] ?? ''));
	const isExec = at >= 0 && STARTS_WITH.test(words[at]);
	at = isExec ? words.findIndex((w, i) => i > at && !w.startsWith('-') && !TAKES_A_WORD.test(words[i - 1])) : at;
	// (pnpm prettier, yarn eslint: also without a word before)
	const program = at < 0 ? '' : bare(words[at]);
	return program && (isExec || name === 'uvx' || name === 'pipx' || /^(?:yarn|pnpm|bun)$/.test(name)) && CORRECTORS.some(([n]) => n.test(program))
		? { name: program, words: words.slice(at + 1).filter((w, i) => i > 0 || w !== '--') } : { name, words };
}

/** What a git command writes: `all` files of the project, or what lies at these words. */
function writtenByGit(args: readonly string[]): { readonly folder?: string; readonly all?: true; readonly at?: readonly string[] } {
	const sub = args.findIndex((w, i) => !w.startsWith('-') && !/^(?:-[Cc]|--git-dir|--work-tree|--namespace|--exec-path)$/.test(args[i - 1] ?? ''));
	const folder = args.slice(0, Math.max(sub, 0)).findLast((_w, i) => args[i - 1] === '-C');
	const words = args.slice(sub + 1), is = (...o: string[]) => o.some(x => words.some(w => w === x || w.startsWith(`${x}=`)));
	const end = words.indexOf('--');
	const plain = plainWords(end < 0 ? words : words.slice(0, end)), paths = end < 0 ? [] : words.slice(end + 1).map(slashes);
	const all = { folder, all: true as const }, none = { folder };
	if (is('--dry-run', '--check', '--stat', '--numstat', '--summary') || (sub >= 0 && !GIT_WRITES.has(args[sub]))) {
		return none;
	}
	switch (args[sub]) {
		// (a new branch where one stands changes no file)
		case 'checkout': case 'switch': {
			const isNew = args[sub] === 'switch' ? is('-c', '-C', '--create', '--force-create', '--orphan') : is('-b', '-B', '--orphan');
			const files = plain.filter(w => HAS_ENDING.test(w));
			return isNew ? plain.length > 1 ? all : none : paths.length ? { folder, at: paths } : files.length && files.length >= plain.length - 1 ? { folder, at: files } : plain.length || is('-', '--detach') ? all : none;
		}
		case 'restore': return is('--staged', '-S') && !is('--worktree', '-W') ? none : { folder, at: [...plainWords(words, /^(?:-s|--source)$/).filter(w => !paths.includes(w)), ...paths] };
		case 'reset': return is('--hard', '--merge', '--keep') ? all : none;
		case 'clean': return is('-n') || words.some(w => /^-\w*n/.test(w)) ? none : plain.length || paths.length ? { folder, at: [...plain, ...paths] } : all;
		case 'rm': return is('--cached') ? none : { folder, at: [...plain, ...paths] };
		case 'mv': return { folder, at: [...plain, ...paths] };
		case 'stash': {
			const files = [...(plain[0] === 'push' ? plainWords(end < 0 ? words : words.slice(0, end), /^(?:-m|--message)$/).slice(1) : []), ...paths];
			return /^(?:list|show|drop|clear|create|store)$/.test(plain[0] ?? '') ? none : files.length ? { folder, at: files } : all;
		}
		case 'apply': return is('--cached') ? none : all;
		default: return sub < 0 ? none : all;
	}
}

/** The folders a program that copies, moves, unpacks or removes writes into. */
function writtenFolders(name: string, args: readonly string[]): readonly string[] {
	const after = (o: RegExp) => args.filter((_w, i) => o.test(args[i - 1] ?? '')).map(slashes);
	const plain = plainWords(args);
	switch (name) {
		case 'rm': case 'rmdir': return plain;
		case 'tar': return /^-?\w*x/.test(args[0] ?? '') || args.some(w => /^(?:-\w*x\w*|--extract|--get)$/.test(w)) ? after(/^(?:-C|--directory)$/).slice(-1).concat('.').slice(0, 1) : [];
		case 'unzip': return args.some(w => /^-\w*[ltvpZ]/.test(w)) ? [] : after(/^-d$/).slice(-1).concat('.').slice(0, 1);
		case 'cp': case 'mv': case 'rsync': case 'ditto': case 'ln': case 'install': {
			const into = after(/^(?:-t|--target-directory)$/)[0], target = into ?? plain.at(-1);
			const from = into === undefined ? plain.slice(0, -1) : plain.filter(w => w !== into);
			if (target === undefined || !from.length) {
				return [];
			}
			// (single files have their names of before there; what a folder brings along nobody sees from the line)
			const there = from.every(w => HAS_ENDING.test(w) && !PATTERN.test(w)) ? from.map(w => `${target}/${posix.basename(w)}`) : [target];
			return name === 'mv' ? [...from, ...there] : there;
		}
		default: return [];
	}
}

/**
 * AI-43: whether a command line works on a file by its kind, though it does not name it: git brings another state of the
 * project, a package manager writes its lists, a program that corrects code goes through a folder. Not what a script does
 * (npm run format, node gen.js): nobody sees that from the line. No list of this kind is ever complete, and a file that is
 * claimed wrongly may be somebody else's work: in doubt it is not known.
 */
export function changesByKind(command: string, from?: string, cls: ICommandClass = classifyCommand(command)): IsNamed {
	const is: IsNamed[] = [];
	const start = from !== undefined && isRooted(slashes(from)) ? slashes(from) : undefined;
	/** The folder the part runs in, from the root; undefined: not known. */
	let folder = start;
	const outside: (string | undefined)[] = [];
	let end = 0;
	for (const s of cls.segments) {
		if (s.words.length) {
			// (what a "cd" in brackets does ends with them)
			for (const c of command.slice(end, s.words[0].s)) {
				if (c === '(') {
					outside.push(folder);
				} else if (c === ')' && outside.length) {
					folder = outside.pop();
				}
			}
			end = s.words[s.words.length - 1].e;
		}
		const part = programOf(s.words);
		const { name, words } = startedBy(part.name, part.args.map(w => w.v));
		const text = words.join(' ');
		/** What a word means, from the root when that is known. */
		const inside = (word: string, at = folder) => posix.normalize(isRooted(word) || at === undefined ? word : posix.join(at, word)).replace(/(?<=.)\/$/, '');
		const below = (list: readonly string[], at = folder) => {
			const all = list.filter(w => !isUnknown(w)).map(w => inside(w.replace(/\/(?:\.\.\.|\*{1,2})$/, ''), at));
			is.push(path => {
				const p = slashes(path);
				return all.some(f => f === '.' || (isRooted(f) ? p === f || p.startsWith(f === '/' ? f : `${f}/`) : `${p}/`.includes(`/${f.replace(/^(?:\.\.\/)+/, '')}/`)));
			});
		};
		if (name === 'cd' || name === 'pushd') {
			const to = plainWords(words)[0];
			const next = to === undefined || s.toPipe ? folder : isUnknown(to) ? undefined : inside(to);
			folder = next !== undefined && isRooted(next) ? next : undefined;
		} else if (SHELL.test(name) && words.some(w => /^-\w*c$/.test(w))) {
			const inner = words[words.findIndex(w => /^-\w*c$/.test(w)) + 1];
			is.push(...(inner ? [changesByKind(inner, folder)] : []));
		} else if (name === 'git') {
			const git = writtenByGit(words);
			const at = git.folder === undefined ? folder : isUnknown(git.folder) ? undefined : inside(git.folder);
			if (git.at) {
				below(git.at, at);
			} else if (git.all) {
				// (a folder below the first one is mostly a part of the same project, one beside it is another project)
				const top = at === undefined || !isRooted(at) ? undefined : start !== undefined && `${at}/`.startsWith(`${start}/`) ? start : at;
				is.push(path => top === undefined || slashes(path).startsWith(top === '/' ? top : `${top}/`));
			}
		} else if (name === 'patch' && !words.some(w => /^(?:-o|--output|-C|--check)\b/.test(w))) {
			below(['.']);
		} else if (CORRECTORS.some(([n, w]) => n.test(name) && w.test(text)) && !words.some(w => ONLY_LOOKS.test(w))) {
			const plain = plainWords(words, /^--(?:config|ignore-path|ext|log-level|line-length|profile|parser|plugin|cache-location|rule|max-warnings|target-version|stdin-filename)$|^-[cl]$/);
			const where = plain.slice(/^(?:fmt|format|fix|check|lint|run|clippy)$/.test(plain[0] ?? '') ? 1 : 0);
			below(where.length ? where : ['.']);
		} else if (PACKAGES.test(name)) {
			const plain = plainWords(words, TAKES_A_WORD);
			const what = name === 'yarn' && plain[0] === 'workspace' ? plain[2] : plain[0];
			// (yarn alone installs)
			// (an audit only looks without "fix", "version" alone only says it)
			const changes = what === undefined ? name === 'yarn' : CHANGES_LISTS.test(what) && (words.length > 1 || !/^(?:audit|version)$/.test(what));
			is.push(...(changes ? [(path: string) => LISTS.test(slashes(path))] : []));
		} else {
			below(writtenFolders(name, words));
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
