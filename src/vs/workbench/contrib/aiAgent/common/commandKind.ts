/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-216 (ANYAG-0927): what kind a shell command line is, decided in code (never by the model):
 * 1. read:   it only looks at things (cd, ls, cat, grep, find without -exec / -delete, git log / status / diff ...).
 *            A compound line (&&, ||, ;, |) is read only when every part is. Writing output to a file (>, >>, tee),
 *            command substitution with a command that is not read only, sudo and leading VAR=value are not read only.
 * 2. change: it changes files or runs project code (git add / commit / checkout, npm install, builds, tests ...).
 *            Every command that is not known to be read only, and every line that cannot be read with certainty.
 * 3. high:   rm -r, sudo, git push, git reset --hard, git clean, chmod / chown on many files, curl / wget that send
 *            data, publishing, other computers (ssh, scp).
 * The classifier also returns the paths the command names (cd targets, files it reads or lists, redirect targets), so
 * the caller can check them against the project folders and the protected locations.
 * Pure: no file system, no settings.
 */

import { actsOfCommand, ICommandAct } from './commandActs.js';

export type CommandKind = 'read' | 'change' | 'high';

/**
 * What a path of the command is used for. CI-217: search: a folder searched with file names in the output (grep -r,
 * rg: the output can be filtered); archive: a folder or file copied or packed whole (tar, zip, cp -r ...: its output
 * cannot be filtered); repo: a path of a git object (`HEAD:path`), from the top of the repository.
 */
export type CommandPathRole = 'cd' | 'read' | 'list' | 'write' | 'search' | 'archive' | 'repo';

/**
 * CI-217: the high-risk kinds. Each can be always allowed in a project on its own (one grant never opens the others).
 */
export type RiskKind = 'delete' | 'push' | 'reset' | 'clean' | 'send' | 'sudo' | 'permissions' | 'remote' | 'publish' | 'system' | 'history' | 'outside' | 'programs';

/** What the user reads for a high-risk kind ("Always allow <words> in this project"). */
export const RISK_KIND_WORDS: Readonly<Record<RiskKind, string>> = {
	delete: 'deleting folders and many files (rm -r)',
	push: 'git push',
	reset: 'git reset --hard',
	clean: 'deleting untracked files (git clean)',
	send: 'sending data out (curl / wget)',
	sudo: 'running as administrator (sudo)',
	permissions: 'changing permissions of many files (chmod / chown)',
	remote: 'working on other computers (ssh, scp, rsync)',
	publish: 'publishing (npm publish, docker push)',
	system: 'changing the computer itself (dd, shutdown)',
	history: 'rewriting git history (git filter-branch)',
	outside: 'changes outside this project',
	programs: 'closing programs the AI did not start'
};

export const RISK_KINDS: readonly RiskKind[] = Object.keys(RISK_KIND_WORDS) as RiskKind[];

export interface ICommandPath {
	/** As written (quotes removed). '.' for "the folder it runs in" (a listing command without a path). */
	readonly path: string;
	/** The cd targets before it in the line, in order (each relative to the one before; the first to the working folder). */
	readonly base: readonly string[];
	/** cd: a folder the line moves to; read: a file it reads; list: a folder it lists or walks; write: a file it writes. */
	readonly role: CommandPathRole;
	/** CI-267: the output of the command goes there (>, >>, tee). */
	readonly redirect?: true;
	/** UI-210: what happens to it, when the role does not say it: `rm x` deletes it; the first file of `cp a b` is only read. */
	readonly does?: 'look' | 'delete';
}

export interface ICommandClass {
	readonly kind: CommandKind;
	/** high only because of git push. */
	readonly push: boolean;
	/** CI-217: the high-risk kinds of the line (each needs its own grant). */
	readonly risks: readonly RiskKind[];
	/** CI-217: a part prints file contents or file names of a git repository (diff, show, log -p / --stat, grep ...). */
	readonly gitContent: boolean;
	/** CI-217: a part searches folders and prints matching lines with their file names (grep -r, rg). */
	readonly search: boolean;
	/** CI-217: the output of a part that prints contents goes into a pipe (it cannot be filtered at the end). */
	readonly piped: boolean;
	/** CI-217: the line writes output to a file (>, >>, tee). */
	readonly redirected: boolean;
	/** CI-217: a part copies or packs contents whose output cannot be filtered (git archive, git bundle ...): why. */
	readonly unfilterable?: string;
	/** CI-217: the line is one plain git command that prints contents, where pathspec excludes can be added at the end. */
	readonly gitPathspec?: 'top' | 'cwd';
	/** CI-217: the simple commands of the line (not those inside $(...)), with where their words are in the line. */
	readonly segments: readonly ICommandSegment[];
	/** CI-217: a $(...) / `...` / <(...) of the line prints contents (git, a search): its output cannot be filtered. */
	readonly subContent: boolean;	/** Why it is this kind, in plain words ("Read-only command", "sends commits to another computer (git push)"). */
	readonly reason: string;
	readonly paths: readonly ICommandPath[];
	/** UI-210: what the parts of the line do (also those inside $(...), sudo, find -exec). */
	readonly acts: readonly ICommandAct[];
}

/** CI-217: one simple command of a line. */
export interface ICommandSegment {
	/** The command name as written. */
	readonly name: string;
	readonly words: readonly { readonly v: string; readonly s: number; readonly e: number; readonly quoted: boolean; readonly dyn: boolean }[];
	/** Where its last word (or redirection target) ends in the line. */
	readonly end: number;
	/** Its output goes into a pipe. */
	readonly toPipe: boolean;
	/** It writes its output to a file. */
	readonly toFile: boolean;
	readonly gitSub?: string;
	readonly gitContent?: boolean;
	readonly gitRevsOnly?: boolean;
	readonly gitDashDash?: boolean;
	readonly search?: boolean;
}

const RANK: Record<CommandKind, number> = { read: 0, change: 1, high: 2 };

/** The words of a read-only command (the step note). */
export const READ_ONLY_REASON = 'Read-only command';

// ---------------------------------------------------------------------------------------------------------------------
// Lexer
// ---------------------------------------------------------------------------------------------------------------------

interface IWord {
	readonly t: 'word';
	/** The text with quotes removed. */
	readonly v: string;
	/** Unquoted $ / ` / glob parts: the value is not known before the shell runs. */
	readonly dyn: boolean;
	/** The word was quoted somewhere (an assignment in quotes is still an assignment; '{' in quotes is not a brace). */
	readonly quoted: boolean;
	/** CI-217: where the word starts and ends in the line (for adding excludes to it). */
	readonly s: number;
	readonly e: number;
}

interface IOp {
	readonly t: 'op';
	readonly v: string;
}

/** A redirection: `>` file, `2>>` file, `<` file, `>&2` ... (`target` undefined: to a file descriptor). */
interface IRedirect {
	readonly t: 'redir';
	readonly op: string;
	readonly target?: IWord;
	readonly fd?: boolean;
}

type Token = IWord | IOp | IRedirect;

interface ILexed {
	readonly tokens: Token[];
	/** The texts of $( ... ), ` ... ` and <( ... ) / >( ... ) (classified on their own). */
	readonly subs: { readonly text: string; readonly writes: boolean }[];
}

class LexError extends Error { }

/** Splits a command line into words, operators and redirections, like a POSIX shell (bash / zsh) would. */
function lex(src: string, windows: boolean): ILexed {
	const tokens: Token[] = [];
	const subs: { text: string; writes: boolean }[] = [];
	let i = 0;
	let word = '';
	let inWord = false;
	let dyn = false;
	let quoted = false;
	const heredocs: { delim: string; strip: boolean }[] = [];
	let pendingRedir: string | undefined;
	let wordStart = 0;

	const pushWord = () => {
		if (!inWord) {
			return;
		}
		const w: IWord = { t: 'word', v: word, dyn, quoted, s: wordStart, e: i };
		if (pendingRedir !== undefined) {
			const op = pendingRedir;
			pendingRedir = undefined;
			if (op === '<<' || op === '<<-') {
				heredocs.push({ delim: word, strip: op === '<<-' });
				tokens.push({ t: 'redir', op, fd: true });
			} else if (op === '<<<') {
				tokens.push({ t: 'redir', op, fd: true });
			} else if (/&$/.test(op) && /^(?:\d+|-)$/.test(word)) {
				tokens.push({ t: 'redir', op, fd: true });
			} else {
				tokens.push({ t: 'redir', op: op.replace(/&$/, ''), target: w });
			}
		} else {
			tokens.push(w);
		}
		word = '';
		inWord = false;
		dyn = false;
		quoted = false;
	};
	const pushOp = (v: string) => {
		pushWord();
		if (pendingRedir !== undefined) {
			throw new LexError(`a redirection "${pendingRedir}" without a target`);
		}
		tokens.push({ t: 'op', v });
	};
	/** The text up to the `)` that closes a `(` at `start` (quotes and nesting respected); i is left after it. */
	const balanced = (start: number): string => {
		let depth = 1;
		let j = start;
		while (j < src.length) {
			const c = src[j];
			if (c === '\\' && !windows) {
				j += 2;
				continue;
			}
			if (c === '\'') {
				const end = src.indexOf('\'', j + 1);
				if (end < 0) {
					throw new LexError('an unclosed quote');
				}
				j = end + 1;
				continue;
			}
			if (c === '"') {
				j++;
				while (j < src.length && src[j] !== '"') {
					j += src[j] === '\\' ? 2 : 1;
				}
				if (j >= src.length) {
					throw new LexError('an unclosed quote');
				}
				j++;
				continue;
			}
			if (c === '(') {
				depth++;
			} else if (c === ')') {
				depth--;
				if (depth === 0) {
					const text = src.slice(start, j);
					i = j + 1;
					return text;
				}
			}
			j++;
		}
		throw new LexError('an unclosed "("');
	};
	const backtick = (start: number): string => {
		let j = start;
		while (j < src.length && src[j] !== '`') {
			j += src[j] === '\\' ? 2 : 1;
		}
		if (j >= src.length) {
			throw new LexError('an unclosed "`"');
		}
		i = j + 1;
		return src.slice(start, j).replace(/\\`/g, '`');
	};
	/** $..., at src[i] === '$': appends to the word and records substitutions. */
	const dollar = () => {
		const next = src[i + 1];
		if (next === '(' && src[i + 2] === '(') {
			// $(( arithmetic )): no command unless it holds a substitution (classified as one to be safe)
			const inner = balanced(i + 2);
			if (/[`$]/.test(inner)) {
				subs.push({ text: inner, writes: false });
			}
			word += `$((${inner}))`;
		} else if (next === '(') {
			const inner = balanced(i + 2);
			subs.push({ text: inner, writes: false });
			word += `$(${inner})`;
		} else if (next === '{') {
			const end = src.indexOf('}', i + 2);
			if (end < 0) {
				throw new LexError('an unclosed "${"');
			}
			const inner = src.slice(i + 2, end);
			if (/[`$(]/.test(inner)) {
				subs.push({ text: inner.replace(/^[^:]*:[-=+?]?/, ''), writes: false });
			}
			word += src.slice(i, end + 1);
			i = end + 1;
		} else {
			word += '$';
			i++;
		}
		dyn = true;
		inWord = true;
	};

	while (i < src.length) {
		if (!inWord) {
			wordStart = i;
		}
		const c = src[i];
		// heredoc bodies start after the newline that ends their command
		if (c === '\n') {
			pushWord();
			if (pendingRedir !== undefined) {
				throw new LexError(`a redirection "${pendingRedir}" without a target`);
			}
			tokens.push({ t: 'op', v: ';' });
			i++;
			while (heredocs.length) {
				const h = heredocs.shift()!;
				const delim = h.delim;
				let found = false;
				while (i < src.length) {
					const end = src.indexOf('\n', i);
					const line = src.slice(i, end < 0 ? src.length : end);
					i = end < 0 ? src.length : end + 1;
					if ((h.strip ? line.replace(/^\t+/, '') : line) === delim) {
						found = true;
						break;
					}
				}
				if (!found) {
					throw new LexError('a heredoc without its end line');
				}
			}
			continue;
		}
		if (c === ' ' || c === '\t' || c === '\r') {
			pushWord();
			i++;
			continue;
		}
		if (c === '#' && !inWord) {
			const end = src.indexOf('\n', i);
			i = end < 0 ? src.length : end;
			continue;
		}
		if (c === '\\' && !windows) {
			if (src[i + 1] === '\n') {
				i += 2;
				continue;
			}
			if (i + 1 >= src.length) {
				throw new LexError('a line that ends with "\\"');
			}
			word += src[i + 1];
			inWord = true;
			quoted = true;
			i += 2;
			continue;
		}
		if (c === '\'') {
			const end = src.indexOf('\'', i + 1);
			if (end < 0) {
				throw new LexError('an unclosed quote');
			}
			word += src.slice(i + 1, end);
			inWord = true;
			quoted = true;
			i = end + 1;
			continue;
		}
		if (c === '"') {
			i++;
			inWord = true;
			quoted = true;
			let closed = false;
			while (i < src.length) {
				const d = src[i];
				if (d === '"') {
					closed = true;
					i++;
					break;
				}
				if (d === '\\' && !windows && i + 1 < src.length && '"\\$`\n'.includes(src[i + 1])) {
					word += src[i + 1] === '\n' ? '' : src[i + 1];
					i += 2;
					continue;
				}
				if (d === '$' && !windows) {
					dollar();
					continue;
				}
				if (d === '`' && !windows) {
					const inner = backtick(i + 1);
					subs.push({ text: inner, writes: false });
					word += `\`${inner}\``;
					dyn = true;
					continue;
				}
				word += d;
				i++;
			}
			if (!closed) {
				throw new LexError('an unclosed quote');
			}
			continue;
		}
		if (c === '$' && !windows) {
			dollar();
			continue;
		}
		if (c === '%' && windows && /^%[A-Za-z_][A-Za-z0-9_]*%/.test(src.slice(i))) {
			const end = src.indexOf('%', i + 1);
			word += src.slice(i, end + 1);
			dyn = true;
			inWord = true;
			i = end + 1;
			continue;
		}
		if (c === '`' && !windows) {
			const inner = backtick(i + 1);
			subs.push({ text: inner, writes: false });
			word += `\`${inner}\``;
			dyn = true;
			inWord = true;
			continue;
		}
		if ((c === '<' || c === '>') && src[i + 1] === '(' && !windows) {
			// process substitution: <( cmd ) reads its output, >( cmd ) gets data written into it
			const inner = balanced(i + 2);
			subs.push({ text: inner, writes: c === '>' });
			word += `${c}(${inner})`;
			dyn = true;
			inWord = true;
			continue;
		}
		if (c === '<' || c === '>') {
			// [n]> [n]>> >| &> &>> [n]< << <<- <<< [n]>& [n]<&
			let op = '';
			if (inWord && /^\d+$/.test(word) && !quoted) {
				op = word;
				word = '';
				inWord = false;
			} else {
				pushWord();
			}
			if (pendingRedir !== undefined) {
				throw new LexError(`a redirection "${pendingRedir}" without a target`);
			}
			const rest = src.slice(i);
			const m = /^(?:<<<|<<-|<<|>>|>\||<>|>&|<&|>|<)/.exec(rest)!;
			op += m[0];
			i += m[0].length;
			pendingRedir = op;
			continue;
		}
		if (c === '&' && src[i + 1] === '>') {
			pushWord();
			const append = src[i + 2] === '>';
			i += append ? 3 : 2;
			pendingRedir = append ? '&>>' : '&>';
			continue;
		}
		if (c === '&' || c === '|' || c === ';') {
			const two = src.slice(i, i + 2);
			if (two === '&&' || two === '||' || two === ';;' || two === '|&') {
				pushOp(two);
				i += 2;
				continue;
			}
			pushOp(c);
			i++;
			continue;
		}
		if ((c === '(' || c === ')') && !windows) {
			pushOp(c);
			i++;
			continue;
		}
		if ((c === '*' || c === '?' || c === '[') && !windows) {
			dyn = true;
		}
		word += c;
		inWord = true;
		i++;
	}
	pushWord();
	if (pendingRedir !== undefined) {
		throw new LexError(`a redirection "${pendingRedir}" without a target`);
	}
	if (heredocs.length) {
		// a heredoc whose body never came (one line): nothing to read, nothing run
		heredocs.length = 0;
	}
	return { tokens, subs };
}

// ---------------------------------------------------------------------------------------------------------------------
// Per-command rules
// ---------------------------------------------------------------------------------------------------------------------

interface IVerdict {
	kind: CommandKind;
	push?: boolean;
	risks?: RiskKind[];
	reason: string;
}

const READ: IVerdict = { kind: 'read', reason: READ_ONLY_REASON };
const change = (reason: string): IVerdict => ({ kind: 'change', reason });
const high = (reason: string, risk: RiskKind): IVerdict => ({ kind: 'high', reason, risks: [risk], ...(risk === 'push' ? { push: true } : {}) });

/** Commands that only show things, whatever their (checked) options. */
const READ_COMMANDS = new Set([
	'cd', 'pushd', 'popd', 'dirs', 'ls', 'll', 'la', 'dir', 'cat', 'tac', 'head', 'tail', 'less', 'more', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack',
	'wc', 'pwd', 'file', 'stat', 'du', 'df', 'which', 'whereis', 'type', 'where', 'echo', 'printf', 'tree', 'cut', 'tr', 'nl', 'diff', 'cmp', 'comm',
	'basename', 'dirname', 'realpath', 'readlink', 'date', 'whoami', 'id', 'uname', 'hostname', 'true', 'false', 'test', '[', 'sha1sum', 'sha224sum',
	'sha256sum', 'sha384sum', 'sha512sum', 'shasum', 'md5', 'md5sum', 'cksum', 'b2sum', 'od', 'hexdump', 'xxd', 'strings', 'column', 'fold', 'fmt',
	'expand', 'unexpand', 'rev', 'paste', 'join', 'look', 'seq', 'jq', 'sleep', 'sort', 'uniq', 'find', 'sed', 'ps', 'uptime', 'groups', 'tty',
	'arch', 'sw_vers', 'nproc', 'getconf', 'whatis', 'locale', 'cal', 'findstr', 'fd', 'mdls', 'lsof', 'git'
]);

/** Commands whose arguments name files they read (the first positional of these is a pattern / script / filter instead). */
const PATTERN_FIRST = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'sed', 'jq', 'findstr', 'look']);
/** Commands whose positionals are no paths at all. */
const NO_PATHS = new Set(['echo', 'printf', 'which', 'whereis', 'type', 'where', 'date', 'whoami', 'id', 'uname', 'hostname', 'true', 'false', 'test', '[',
	'basename', 'dirname', 'seq', 'sleep', 'ps', 'uptime', 'groups', 'tty', 'arch', 'sw_vers', 'nproc', 'getconf', 'whatis', 'locale', 'cal', 'popd', 'dirs', 'lsof', 'tr', 'pwd']);
/** Listing / walking commands (a folder argument: everything in it is looked at). */
const LISTS = new Set(['ls', 'll', 'la', 'dir', 'tree', 'du', 'find', 'rg', 'ag', 'ack', 'fd']);
/** Listing commands that list the folder they run in when given no path. */
const LISTS_CWD = new Set(['ls', 'll', 'la', 'dir', 'tree', 'du', 'find', 'rg', 'ag', 'ack', 'fd']);

/** Options that take the next word as their value (so it is not a path), per command. */
const VALUE_OPTIONS: Readonly<Record<string, readonly string[]>> = {
	head: ['-n', '-c', '--lines', '--bytes'],
	tail: ['-n', '-c', '--lines', '--bytes', '-s', '--sleep-interval', '--pid'],
	grep: ['-e', '-f', '-m', '-A', '-B', '-C', '-d', '-D', '--regexp', '--file', '--max-count', '--include', '--exclude', '--exclude-dir', '--context', '--after-context', '--before-context', '--color', '--colour', '--label'],
	rg: ['-e', '-f', '-g', '-t', '-T', '-m', '-A', '-B', '-C', '-M', '-j', '-r', '-E', '--regexp', '--file', '--glob', '--iglob', '--type', '--type-not', '--max-count', '--context', '--after-context', '--before-context', '--max-columns', '--threads', '--replace', '--encoding', '--max-depth', '--sort', '--sortr', '--type-add', '--color', '--colors', '--max-filesize'],
	ag: ['-G', '-A', '-B', '-C', '-m', '--depth', '--ignore', '--file-search-regex'],
	cut: ['-d', '-f', '-c', '-b', '--delimiter', '--fields', '--characters', '--bytes', '--output-delimiter'],
	sort: ['-k', '-t', '-S', '-T', '--key', '--field-separator', '--buffer-size', '--temporary-directory', '--parallel'],
	du: ['-d', '-B', '--max-depth', '--block-size', '--exclude', '-t', '--threshold'],
	tree: ['-L', '-P', '-I', '--filelimit', '--charset'],
	ls: ['-I', '-T', '-w', '--ignore', '--hide', '--tabsize', '--width', '--format', '--sort', '--time', '--time-style', '--block-size', '--color', '--quoting-style', '--indicator-style'],
	jq: ['--arg', '--argjson', '--slurpfile', '--rawfile', '--indent', '--args', '--jsonargs', '-f', '--from-file', '-L'],
	sed: ['-e', '-f', '-l', '--expression', '--file', '--line-length'],
	diff: ['-C', '-U', '-x', '-X', '-I', '-L', '--label', '--exclude', '--exclude-from', '--ignore-matching-lines', '--context', '--unified', '--width', '-W', '-F', '--show-function-line', '--horizon-lines', '--line-format'],
	stat: ['-f', '-c', '-t', '--format', '--printf'],
	xxd: ['-l', '-s', '-c', '-g', '-o', '-n', '-C'],
	od: ['-A', '-t', '-N', '-j', '-w', '--address-radix', '--format', '--read-bytes', '--skip-bytes', '--width'],
	hexdump: ['-e', '-f', '-n', '-s'],
	nl: ['-b', '-d', '-f', '-h', '-i', '-l', '-n', '-s', '-v', '-w'],
	column: ['-c', '-s', '-o', '-t'],
	fold: ['-w', '--width'],
	strings: ['-n', '-t', '-e', '--bytes', '--radix', '--encoding'],
	file: ['-m', '-f', '-F', '-e', '-P', '--magic-file', '--files-from', '--separator', '--exclude', '--parameter'],
	find: [],
	fd: ['-e', '-t', '-E', '-d', '-x', '-X', '-j', '-S', '-c', '--extension', '--type', '--exclude', '--max-depth', '--min-depth', '--exact-depth', '--exec', '--exec-batch', '--size', '--changed-within', '--changed-before', '--owner', '--color', '--threads'],
	paste: ['-d', '--delimiters'],
	join: ['-1', '-2', '-j', '-o', '-t', '-a', '-e', '-v'],
	shasum: ['-a', '--algorithm'],
	findstr: ['/c', '/g', '/f', '/d', '/a'],
	cd: [],
	pushd: []
};

/** The option words of an argument list and the positionals (values of value options left out). */
function splitArgs(cmd: string, args: readonly IWord[]): { flags: string[]; positionals: IWord[] } {
	const valueOpts = new Set(VALUE_OPTIONS[cmd] ?? []);
	const flags: string[] = [];
	const positionals: IWord[] = [];
	let endOfOptions = false;
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (!endOfOptions && a.v === '--') {
			endOfOptions = true;
			continue;
		}
		if (!endOfOptions && /^-./.test(a.v) && !(cmd === 'cd' && a.v === '-')) {
			flags.push(a.v);
			const name = a.v.includes('=') ? a.v.slice(0, a.v.indexOf('=')) : a.v;
			// (-n5 / -A3: a short value option glued to its value takes nothing more)
			if (!a.v.includes('=') && valueOpts.has(name) && i + 1 < args.length) {
				flags.push(args[i + 1].v);
				i++;
			}
			continue;
		}
		positionals.push(a);
	}
	return { flags, positionals };
}

/** A short option letter is among the flags (`-rf` has r). */
function hasShort(flags: readonly string[], letter: string): boolean {
	return flags.some(f => /^-[A-Za-z]+$/.test(f) && !f.startsWith('--') && f.slice(1).includes(letter));
}

function hasFlag(flags: readonly string[], ...names: string[]): boolean {
	return flags.some(f => names.includes(f) || names.some(n => n.startsWith('--') && f.startsWith(`${n}=`)));
}

/** A path that means "very many files": /, ~, *, /*, ~/*, ., .., or a folder right under the root. */
function isWidePath(p: string): boolean {
	const t = p.replace(/\/+$/, '') || '/';
	if (['/', '~', '*', '/*', '~/*', '.', '..', '$HOME', '${HOME}', '.*'].includes(t) || /^~\/?\*?$/.test(t)) {
		return true;
	}
	return /^\/[^/]+\/?\*?$/.test(t);
}

/** The ACTIONS of `find` that run or delete (everything after the start folders). */
function findRule(args: readonly IWord[], rec: (words: IWord[]) => IVerdict, paths: (p: string, role: CommandPathRole) => void): IVerdict {
	const starts: string[] = [];
	let i = 0;
	while (i < args.length && !/^[-(!]/.test(args[i].v) && args[i].v !== '(') {
		starts.push(args[i].v);
		i++;
	}
	if (starts.length === 0) {
		paths('.', 'list');
	}
	starts.forEach(s => paths(s, 'list'));
	let verdict: IVerdict = READ;
	for (; i < args.length; i++) {
		const a = args[i].v;
		if (a === '-delete') {
			verdict = worse(verdict, high('deletes the files it finds (find -delete)', 'delete'));
		} else if (a === '-exec' || a === '-execdir' || a === '-ok' || a === '-okdir') {
			const inner: IWord[] = [];
			i++;
			while (i < args.length && args[i].v !== ';' && args[i].v !== '+') {
				if (args[i].v !== '{}') {
					inner.push(args[i]);
				}
				i++;
			}
			const v = rec(inner);
			verdict = worse(verdict, v.kind === 'read' ? change(`runs a command on every file it finds (find ${a})`) : v);
		} else if (/^-fprint|^-fls$/.test(a)) {
			verdict = worse(verdict, change(`writes a file (find ${a})`));
		}
	}
	return verdict;
}

function worse(a: IVerdict, b: IVerdict): IVerdict {
	if (RANK[b.kind] > RANK[a.kind]) {
		return b;
	}
	if (RANK[b.kind] === RANK[a.kind] && a.kind === 'high') {
		// two high-risk parts: both kinds are needed; "push only" stays only when both are pushes
		return { kind: 'high', push: !!a.push && !!b.push, risks: [...new Set([...(a.risks ?? []), ...(b.risks ?? [])])], reason: a.reason };
	}
	return a;
}

/**
 * CI-253: true unless every command of a sed script only edits or prints the text it reads: w / W (also `w/path` and the
 * w flag of s///) write a file, e runs a command, r / R read a file that is not among the arguments. A script this does
 * not understand counts as well.
 */
function sedScriptWrites(s: string): boolean {
	let i = 0;
	/** past the next unescaped delimiter; in a pattern one inside [...] is a plain character */
	const skipTo = (delim: string, pattern: boolean): boolean => {
		while (i < s.length) {
			const c = s[i++];
			if (c === delim) {
				return true;
			}
			if (c === '\\') {
				i++;
			} else if (pattern && c === '[') {
				const set = /^\^?\]?(?:\[[:.=][\s\S]*?[:.=]\]|[^\]])*\]/.exec(s.slice(i));
				if (!set) {
					return false;
				}
				i += set[0].length;
			}
		}
		return false;
	};
	while (i < s.length) {
		const c = s[i];
		if (/[\s;{}!,~+$\d]/.test(c)) {
			// between commands, and the parts of an address
			i++;
		} else if (c === '/' || c === '\\') {
			i += c === '/' ? 1 : 2;
			if (!skipTo(c === '/' ? '/' : s[i - 1], true)) {
				return true;
			}
			while (i < s.length && /[IM]/.test(s[i])) {
				i++;
			}
		} else if (c === 's' || c === 'y') {
			const delim = s[i + 1];
			i += 2;
			if (!delim || !skipTo(delim, c === 's') || !skipTo(delim, false)) {
				return true;
			}
			if (c === 's') {
				while (i < s.length && /[gpIiMm\d]/.test(s[i])) {
					i++;
				}
				if (/[we]/.test(s[i] ?? '')) {
					return true;
				}
			}
		} else if (/[pPdDgGhHxnNlqQzF=]/.test(c)) {
			i++;
		} else if (c === '#' || /[btT:]/.test(c)) {
			while (i < s.length && s[i] !== '\n' && (c === '#' || !/[;}]/.test(s[i]))) {
				i++;
			}
		} else if (/[aic]/.test(c)) {
			// the text goes to the end of the line (a line that ends with \ goes on)
			while (i < s.length && s[i] !== '\n') {
				i += s[i] === '\\' ? 2 : 1;
			}
		} else {
			return true;
		}
	}
	return false;
}

/** sed changes files with -i, or writes with its w / W commands, or runs commands with e. */
function sedWrites(flags: readonly string[], scripts: readonly string[]): boolean {
	// (also with the ending of the copy it keeps: -i.bak)
	if (flags.some(f => /^(?:--in-place|-[nErsuz]*[iI])/.test(f))) {
		return true;
	}
	return scripts.some(sedScriptWrites);
}

const GIT_READ = new Set(['log', 'status', 'diff', 'show', 'rev-parse', 'blame', 'ls-files', 'ls-tree', 'cat-file', 'describe', 'shortlog', 'whatchanged',
	'show-ref', 'for-each-ref', 'merge-base', 'name-rev', 'count-objects', 'grep', 'rev-list', 'show-branch', 'annotate', 'cherry', 'version', 'help',
	'var', 'check-ignore', 'check-attr', 'diff-tree', 'diff-files', 'diff-index', 'verify-commit', 'verify-tag', 'fsck', 'ls-remote']);

/** Global git options that take the next word as their value. */
const GIT_GLOBAL_VALUE = new Set(['-C', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env']);

/** CI-217: what one simple command of the line does with contents (set while it is classified). */
interface ISegmentFacts {
	gitContent?: boolean;
	gitSub?: string;
	gitDashDash?: boolean;
	/** CI-217: xargs with a read-only command (read only when the line before it lists checked paths) */
	xargsRead?: boolean;
	/** the positionals are revisions only (HEAD, a hash, a range): a pathspec at the end keeps their meaning */
	gitRevsOnly?: boolean;
	search?: boolean;
	unfilterable?: string;
}
let segFacts: ISegmentFacts = {};

/** CI-217: git commands that print file contents or file names (their output is filtered; pathspec excludes can be added). */
const GIT_CONTENT = new Set(['diff', 'show', 'whatchanged', 'grep', 'blame', 'annotate', 'diff-tree', 'diff-files', 'diff-index', 'ls-tree', 'range-diff']);
/** CI-217: git commands that pack or copy contents somewhere the output filter cannot reach. */
const GIT_UNFILTERABLE = new Set(['archive', 'bundle', 'format-patch', 'checkout-index', 'fast-export', 'cat-file', 'worktree', 'clone', 'stash']);
/** CI-217: flags that make git log print contents or file names. */
const GIT_LOG_CONTENT = /^(?:-p|-u|--patch.*|--stat.*|--numstat|--name-only|--name-status|--raw|--summary|--cc|-c|-m|--full-diff|-L.*|--patch-with-.*|--compact-summary)$/;

function gitRule(args: readonly IWord[], paths: (p: string, role: CommandPathRole) => void): IVerdict {
	let i = 0;
	for (; i < args.length && args[i].v.startsWith('-'); i++) {
		const a = args[i].v;
		if (a === '-c' || a.startsWith('--exec-path') || a === '--config-env' || a.startsWith('--config-env=')) {
			return change(`sets git settings for the command (git ${a})`);
		}
		if (a === '--version' || a === '--help') {
			return READ;
		}
		if (GIT_GLOBAL_VALUE.has(a)) {
			if (a === '-C' || a === '--git-dir' || a === '--work-tree') {
				paths(args[i + 1]?.v ?? '', 'cd');
			}
			i++;
			continue;
		}
		const eq = /^(--git-dir|--work-tree)=(.*)$/.exec(a);
		if (eq) {
			paths(eq[2], 'cd');
		}
	}
	const sub = args[i]?.v;
	const rest = args.slice(i + 1);
	if (!sub) {
		return READ;
	}
	if (args[i].dyn) {
		return change('runs a git command whose name is computed');
	}
	const { flags, positionals } = splitArgs(`git-${sub}`, rest);
	const pos = positionals.map(p => p.v);
	// CI-217: contents and file names in the output; objects named as <rev>:<path> are read like files
	if (GIT_CONTENT.has(sub) || (sub === 'log' && flags.some(f => GIT_LOG_CONTENT.test(f))) || (sub === 'stash' && pos[0] === 'show')) {
		segFacts.gitContent = true;
		segFacts.gitSub = sub;
		segFacts.gitDashDash = rest.some(r => r.v === '--');
		const rev = /^(?:HEAD|@|[0-9a-f]{7,40})(?:[~^]\d*)*(?:\.\.\.?(?:HEAD|@|[0-9a-f]{7,40})?(?:[~^]\d*)*)?$/;
		segFacts.gitRevsOnly = (sub === 'grep' ? pos.slice(1) : pos).every(p => rev.test(p)) && !positionals.some(p => p.dyn);
	}
	if (GIT_UNFILTERABLE.has(sub) && !(sub === 'stash' && pos[0] !== 'export') && !(sub === 'worktree' && pos[0] !== 'add') && !(sub === 'cat-file' && !flags.some(f => /^(?:-p|--batch.*|--textconv|--filters)$/.test(f)) && !['blob', 'tree', 'commit'].includes(pos[0] ?? ''))) {
		segFacts.unfilterable = `git ${sub}`;
	}
	for (const p of pos) {
		const obj = /^[^:\s/~][^:\s]*:(?!\/\/)(.+)$/.exec(p) ?? /^:(?:[0-3]:)?([^:].*)$/.exec(p);
		if (obj && !/^[a-z]+:\/\//i.test(p)) {
			paths(obj[1], 'repo');
		}
	}
	switch (sub) {
		case 'push':
			return high('sends commits to another computer (git push)', 'push');
		case 'reset':
			return hasFlag(flags, '--hard') ? high('throws away uncommitted changes (git reset --hard)', 'reset') : change('moves the branch or unstages files (git reset)');
		case 'clean':
			return (hasFlag(flags, '-n', '--dry-run') || hasShort(flags, 'n')) && !hasShort(flags, 'f') && !hasFlag(flags, '--force') ? READ : high('deletes files git does not track (git clean)', 'clean');
		case 'filter-branch': case 'filter-repo':
			return high(`rewrites the whole history (git ${sub})`, 'history');
		case 'branch': {
			const bad = ['-d', '-D', '--delete', '-m', '-M', '--move', '-c', '-C', '--copy', '-f', '--force', '-u', '--set-upstream-to', '--unset-upstream', '--edit-description', '--track', '--no-track', '-t'];
			if (flags.some(f => bad.includes(f) || bad.some(b => b.startsWith('--') && f.startsWith(`${b}=`)))) {
				return change('changes branches (git branch)');
			}
			const valued = ['--contains', '--no-contains', '--merged', '--no-merged', '--points-at', '--sort', '--format'];
			const listing = hasFlag(flags, '--list', '-l', '-a', '--all', '-r', '--remotes', '--show-current', '-v', '-vv', '--verbose');
			let free = pos.length;
			for (const v of valued) {
				const at = rest.findIndex(r => r.v === v);
				if (at >= 0 && at + 1 < rest.length && pos.includes(rest[at + 1].v)) {
					free--;
				}
			}
			return free === 0 || hasFlag(flags, '--list', '-l') ? READ : change(listing ? 'changes branches (git branch)' : 'creates a branch (git branch <name>)');
		}
		case 'tag':
			return (pos.length === 0 && !hasFlag(flags, '-d', '--delete', '-a', '-s', '-m', '-f', '-F', '-u', '--annotate', '--sign', '--force')) || (hasFlag(flags, '-l', '--list') && !hasFlag(flags, '-d', '--delete', '-a', '-s', '-m', '-f')) ? READ : change('creates or deletes a tag (git tag)');
		case 'remote':
			return pos.length === 0 || ['get-url', 'show'].includes(pos[0]) ? READ : change('changes the remotes (git remote)');
		case 'stash':
			return ['list', 'show'].includes(pos[0] ?? '') ? READ : change('stores or restores uncommitted changes (git stash)');
		case 'config': {
			if (hasFlag(flags, '--get', '--get-all', '--get-regexp', '--get-urlmatch', '--list', '-l', '--get-color', '--get-colorbool')) {
				return hasFlag(flags, '--unset', '--unset-all', '--add', '--replace-all', '--edit', '-e', '--rename-section', '--remove-section') ? change('changes git settings (git config)') : READ;
			}
			return pos.length === 1 && !hasFlag(flags, '--unset', '--unset-all', '--add', '--replace-all', '--edit', '-e', '--rename-section', '--remove-section') ? READ : change('changes git settings (git config)');
		}
		case 'reflog':
			return pos.length === 0 || pos[0] === 'show' ? READ : change('changes the reflog (git reflog)');
		case 'worktree':
			return pos[0] === 'list' ? READ : change('changes worktrees (git worktree)');
		case 'notes':
			return pos.length === 0 || ['list', 'show'].includes(pos[0]) ? READ : change('changes notes (git notes)');
		case 'submodule':
			return ['status', 'summary'].includes(pos[0] ?? '') ? READ : change('changes submodules (git submodule)');
		default:
			if (GIT_READ.has(sub)) {
				if (sub === 'diff') {
					// CI-253: git diff also compares two files that are in no repository
					pos.filter(p => /^(?:[/~\\]|\.\.|[A-Za-z]:[\\/])/.test(p)).forEach(p => paths(p, 'read'));
					if (hasFlag(flags, '--no-index')) {
						return change('compares any two files (git diff --no-index)');
					}
				}
				if (flags.some(f => f === '--output' || f.startsWith('--output=') || f === '--ext-diff' || f === '--textconv' && sub === 'cat-file')) {
					return change(`writes or runs something (git ${sub} ${flags.find(f => f.startsWith('--output') || f === '--ext-diff') ?? ''})`.trim());
				}
				if ((sub === 'grep' && (hasFlag(flags, '--open-files-in-pager') || flags.some(f => /^-[A-Za-z]*O/.test(f)))) || (sub === 'fsck' && hasFlag(flags, '--lost-found')) || (sub === 'help' && hasFlag(flags, '-w', '--web'))) {
					return change(`runs another program or writes files (git ${sub} ${flags.find(f => /^(?:-[A-Za-z]*O|--open-files-in-pager|--lost-found|-w|--web)/.test(f))})`);
				}
				if (sub === 'grep' || sub === 'ls-files') {
					// CI-217: git grep prints "path:line" (filtered); without names (-h) it cannot be filtered
					const role: CommandPathRole = sub === 'grep' && !hasShort(flags, 'h') && !hasFlag(flags, '--no-filename', '-z', '--null', '--heading') ? 'search' : 'list';
					if (role === 'search') {
						segFacts.search = true;
					}
					const after = rest.findIndex(r => r.v === '--');
					if (after >= 0) {
						rest.slice(after + 1).forEach(r => paths(r.v, role));
					} else if (sub === 'ls-files') {
						pos.forEach(p => paths(p, role));
					}
					if (after < 0 && (sub !== 'ls-files' || pos.length === 0)) {
						paths('.', role);
					}
				}
				return READ;
			}
			return change(`changes the repository or runs project code (git ${sub})`);
	}
}

/** curl / wget: sending data is high risk; a plain download is a change (it can write files, it reaches the network). */
function webRule(cmd: string, args: readonly IWord[]): IVerdict {
	const words = args.map(a => a.v);
	if (cmd === 'curl') {
		const sends = words.some((w, i) => /^(?:-d|--data(?:-raw|-binary|-ascii|-urlencode)?|-F|--form(?:-string)?|-T|--upload-file|--json)(?:=|$)/.test(w) || /^-[A-Za-z]*[dFT]/.test(w) && !w.startsWith('--')
			|| ((w === '-X' || w === '--request') && /^(?:post|put|delete|patch)$/i.test(words[i + 1] ?? '')) || /^-X(?:post|put|delete|patch)$/i.test(w) || /^--request=(?:post|put|delete|patch)$/i.test(w));
		return sends ? high('sends data to a web server (curl)', 'send') : change('downloads from the web (curl)');
	}
	const sends = words.some(w => /^--(?:post-data|post-file|body-data|body-file)(?:=|$)/.test(w) || /^--method=(?:post|put|delete|patch)$/i.test(w));
	return sends ? high('sends data to a web server (wget)', 'send') : change('downloads from the web (wget)');
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
/** CI-217: programs that pack, encode or copy files whole (their output is not filtered). */
const ARCHIVERS = new Set(['tar', 'zip', '7z', '7za', 'jar', 'cpio', 'pax', 'gzip', 'bzip2', 'xz', 'zstd', 'base64', 'uuencode', 'ditto', 'hdiutil', 'mksquashfs']);
const FILE_OPS = new Set(['cp', 'mv', 'rm', 'rmdir', 'mkdir', 'touch', 'ln', 'chmod', 'chown', 'chgrp', 'tee', 'install', 'truncate', 'unlink', 'shred', 'rsync']);
const PUBLISH = new Set(['publish', 'release']);

/** Classifies one simple command (words after the redirections were taken out). */
function simpleRule(words: IWord[], rec: (text: string) => ICommandClassInternal, recWords: (words: IWord[]) => IVerdict, paths: (p: string, role: CommandPathRole) => void, windows: boolean): IVerdict {
	// reserved words that only group (`{ ...; }`, `! cmd`, `time cmd`)
	while (words.length && !words[0].quoted && ['{', '}', '!', 'time', 'then', 'do', 'else', 'elif', 'fi', 'done'].includes(words[0].v)) {
		if (['then', 'do', 'else', 'elif', 'fi', 'done'].includes(words[0].v)) {
			return change('a shell script with control structures (if / for / while)');
		}
		words = words.slice(1);
	}
	if (words.length === 0) {
		return READ;
	}
	if (['if', 'for', 'while', 'until', 'case', 'select', 'function', 'coproc'].includes(words[0].v) && !words[0].quoted) {
		return change('a shell script with control structures (if / for / while)');
	}
	if (/^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(words[0].v)) {
		return change('sets environment variables for the command');
	}
	const first = words[0];
	if (first.dyn) {
		return change('runs a command whose name is computed');
	}
	let name = first.v;
	if (name.includes('/') || (windows && name.includes('\\'))) {
		const m = /^\/(?:usr\/)?(?:local\/)?s?bin\/([^/]+)$/.exec(name);
		if (!m) {
			return change(`runs the program ${name}`);
		}
		name = m[1];
	}
	if (windows) {
		name = name.toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, '');
	}
	const args = words.slice(1);
	const { flags, positionals } = splitArgs(name, args);
	const pos = positionals.map(p => p.v);
	switch (name) {
		case 'sudo': case 'doas': case 'su': case 'pkexec': case 'runas':
			return high(`runs as administrator (${name})`, 'sudo');
		case 'env': case 'export': case 'set': case 'unset': case 'alias': case 'printenv':
			return change(`changes or shows environment variables (${name})`);
		case 'eval': case 'exec': case 'source': case '.': case 'command': case 'builtin': case 'nohup': case 'nice': case 'timeout': case 'watch': case 'caffeinate':
			return change(`runs another command (${name})`);
		case 'xargs': {
			let k = 0;
			const valued = new Set(['-I', '-n', '-P', '-L', '-s', '-d', '-E', '-a', '--max-args', '--max-procs', '--delimiter', '--arg-file', '--replace']);
			while (k < args.length && args[k].v.startsWith('-')) {
				k += valued.has(args[k].v) ? 2 : 1;
			}
			const v = recWords(args.slice(k).filter(a => a.v !== '{}'));
			if (v.kind === 'read' && !args.slice(0, k).some(a => a.v === '-a' || a.v.startsWith('--arg-file'))) {
				// CI-217: read-only when the names come from a listing of this line whose folders were checked (find, fd,
				// git ls-files, grep -l / rg -l): decided with the line (classifyInternal)
				segFacts.xargsRead = true;
				return READ;
			}
			return v.kind === 'read' ? change('runs a command for every input line (xargs)') : v;
		}
		case 'rm': case 'del': case 'rd': case 'erase':
			pos.forEach(p => paths(p, 'write'));
			if (hasShort(flags, 'r') || hasShort(flags, 'R') || hasFlag(flags, '--recursive') || (windows && flags.some(f => /^\/s$/i.test(f)))) {
				return high(`deletes folders with everything in them (${name} -r)`, 'delete');
			}
			if (pos.some(isWidePath)) {
				return high(`deletes very many files (${name} ${pos.find(isWidePath)})`, 'delete');
			}
			return change(`deletes files (${name})`);
		case 'chmod': case 'chown': case 'chgrp': case 'icacls': case 'takeown':
			pos.slice(name === 'chmod' || name === 'chown' || name === 'chgrp' ? 1 : 0).forEach(p => paths(p, 'write'));
			if (hasShort(flags, 'R') || hasFlag(flags, '--recursive') || pos.slice(1).some(isWidePath)) {
				return high(`changes the owner or permissions of many files (${name})`, 'permissions');
			}
			return change(`changes the owner or permissions of files (${name})`);
		case 'dd': case 'mkfs': case 'fdisk': case 'diskutil': case 'format': case 'shutdown': case 'reboot': case 'halt': case 'poweroff': case 'launchctl': case 'systemctl': case 'crontab':
			if (name === 'diskutil' && ['list', 'info'].includes(pos[0] ?? '')) {
				return READ;
			}
			return high(`changes the computer itself (${name})`, 'system');
		case 'ssh': case 'scp': case 'sftp': case 'ftp': case 'telnet': case 'mosh':
			return high(`works on another computer (${name})`, 'remote');
		case 'curl': case 'wget':
			return webRule(name, args);
		case 'git':
			return gitRule(args, paths);
		case 'find':
			return findRule(args, recWords, paths);
		case 'sed': {
			const scripts: string[] = [];
			args.forEach((a, k) => { if ((a.v === '-e' || a.v === '--expression') && args[k + 1]) { scripts.push(args[k + 1].v); } });
			// CI-253: `-es/a/b/` and `--expression=...`; the commands of a script file are not known here
			flags.forEach(f => { const m = /^(?:--expression=|-[nErsuz]*e)([\s\S]+)$/.exec(f); if (m) { scripts.push(m[1]); } });
			// CI-267: `sed -i "" script file` (macOS): the empty word is the ending of the backup, not the script
			if (positionals[0]?.v === '' && flags.some(f => /^-[A-Za-z]*[iI]$/.test(f))) {
				positionals.shift();
			}
			if (hasFlag(flags, '-f', '--file') || flags.some(f => /^-[nErsuz]*f/.test(f))) {
				positionals.forEach(p => paths(p.v, 'read'));
				return change('runs a sed script file (sed -f)');
			}
			const explicit = scripts.length > 0;
			if (!explicit && positionals.length) {
				scripts.push(positionals[0].v);
			}
			const writes = sedWrites(flags, scripts);
			(explicit ? positionals : positionals.slice(1)).forEach(p => paths(p.v, writes ? 'write' : 'read'));
			return writes ? change('changes files in place or writes files (sed -i / w)') : READ;
		}
		case 'sort':
			positionals.forEach(p => paths(p.v, 'read'));
			if (hasFlag(flags, '--compress-program')) {
				return change('runs another program (sort --compress-program)');
			}
			return hasFlag(flags, '-o', '--output') || flags.some(f => /^-o./.test(f)) ? change('writes its result to a file (sort -o)') : READ;
		case 'uniq':
			if (positionals.length > 1) {
				paths(positionals[1].v, 'write');
				return change('writes its result to a file (uniq in out)');
			}
			positionals.forEach(p => paths(p.v, 'read'));
			return READ;
		case 'xxd':
			if (positionals.length > 1 || hasShort(flags, 'r')) {
				return change('writes a file (xxd)');
			}
			positionals.forEach(p => paths(p.v, 'read'));
			return READ;
		case 'tree':
			if (hasFlag(flags, '-o')) {
				return change('writes its result to a file (tree -o)');
			}
			break;
		case 'rg':
			if (hasFlag(flags, '--pre', '--pre-glob')) {
				return change('runs a program on every file it searches (rg --pre)');
			}
			break;
		case 'fd':
			if (hasFlag(flags, '-x', '-X', '--exec', '--exec-batch')) {
				return change('runs a command on every file it finds (fd --exec)');
			}
			break;
		case 'file':
			if (hasShort(flags, 'C') || hasFlag(flags, '--compile')) {
				return change('writes a file (file -C)');
			}
			break;
		case 'date':
			return hasFlag(flags, '-s', '--set') ? change('sets the clock (date -s)') : READ;
		case 'hostname':
			return pos.length ? change('sets the computer name (hostname)') : READ;
		case 'tee':
			pos.forEach(p => paths(p, 'write'));
			return change('writes its input to files (tee)');
		case 'npm': case 'pnpm': case 'yarn': case 'bun': case 'cargo': case 'gem': case 'twine': case 'docker': case 'podman': case 'gh': case 'poetry': case 'dotnet': case 'mvn': case 'gradle':
			if (pos.some(p => PUBLISH.has(p)) || (name === 'twine' && pos[0] === 'upload') || ((name === 'docker' || name === 'podman' || name === 'gem') && pos[0] === 'push') || (name === 'gh' && pos.includes('delete'))) {
				return high(`publishes or deletes on a server (${name} ${pos.find(p => PUBLISH.has(p) || p === 'upload' || p === 'push' || p === 'delete')})`, 'publish');
			}
			if (pos.length === 0 && flags.length === 1 && /^(?:--version|-v|-V)$/.test(flags[0])) {
				return READ;
			}
			return change(`installs packages, builds or runs project code (${name}${pos[0] ? ` ${pos[0]}` : ''})`);
		default:
			if (SHELLS.has(name)) {
				const c = args.findIndex(a => a.v === '-c' || /^-[a-z]*c$/.test(a.v));
				if (c >= 0 && args[c + 1]) {
					const inner = rec(args[c + 1].v);
					return { kind: inner.kind === 'read' ? 'read' : inner.kind, push: inner.push, risks: inner.risks, reason: inner.reason };
				}
				return change(`runs a shell script (${name})`);
			}
			if (ARCHIVERS.has(name) || ((name === 'cp' || name === 'ditto') && (hasShort(flags, 'r') || hasShort(flags, 'R') || hasShort(flags, 'a') || hasFlag(flags, '--recursive', '--archive') || name === 'ditto')) || (name === 'rsync')) {
				// CI-217: copies or packs whole folders: what it reads cannot be filtered out of its result
				segFacts.unfilterable = name;
				(pos.length ? pos : ['.']).forEach(p => paths(p, 'archive'));
			}
			if (FILE_OPS.has(name)) {
				pos.forEach(p => paths(p, 'write'));
				if (name === 'rsync' && (pos.some(p => /^[^/]*[^/\\]:/.test(p) && !/^[A-Za-z]:[\\/]/.test(p)) || hasFlag(flags, '--delete'))) {
					return high('copies to another computer or deletes files (rsync)', hasFlag(flags, '--delete') && !pos.some(p => /^[^/]*[^/\\]:/.test(p) && !/^[A-Za-z]:[\\/]/.test(p)) ? 'delete' : 'remote');
				}
				return change(`changes files (${name})`);
			}
			if (!READ_COMMANDS.has(name)) {
				if (positionals.length === 0 && flags.length === 1 && /^(?:--version|-V)$/.test(flags[0])) {
					return READ;
				}
				return change(`"${name}" is not a known read-only command`);
			}
	}
	// a read command: its paths
	if (windows && name === 'type') {
		positionals.forEach(p => paths(p.v, 'read'));
		return READ;
	}
	if (NO_PATHS.has(name)) {
		return READ;
	}
	if (name === 'cd' || name === 'pushd') {
		if (pos[0] === '-') {
			return change('goes back to the previous folder (cd -), which is not known here');
		}
		paths(pos[0] ?? '~', 'cd');
		return READ;
	}
	const recursiveGrep = (name === 'grep' || name === 'egrep' || name === 'fgrep') && (hasShort(flags, 'r') || hasShort(flags, 'R') || hasFlag(flags, '--recursive', '--dereference-recursive') || flags.some(f => /^(?:-d|--directories)=?recurse$/.test(f)));
	// CI-217: a search that prints each match with its file name can be filtered; without names (or as JSON) it cannot
	const searcher = recursiveGrep || name === 'rg' || name === 'ag' || name === 'ack';
	const namesHidden = name === 'rg'
		? hasShort(flags, 'I') || hasFlag(flags, '--no-filename', '--heading', '--json', '--null', '-0', '--vimgrep') || hasShort(flags, '0')
		: hasShort(flags, 'h') || hasFlag(flags, '--no-filename', '--null', '-Z', '--heading', '--group') || hasShort(flags, 'Z');
	const role: CommandPathRole = searcher && !namesHidden && !(name === 'rg' && hasFlag(flags, '--files')) ? 'search' : LISTS.has(name) || recursiveGrep ? 'list' : 'read';
	if (role === 'search') {
		segFacts.search = true;
	}
	let files = positionals;
	if (PATTERN_FIRST.has(name)) {
		const explicit = flags.some(f => /^(?:-e|-f|--regexp|--file|--from-file)(?:=|$)/.test(f)) || (name === 'rg' && hasFlag(flags, '--files'));
		files = explicit ? positionals : positionals.slice(1);
	}
	if (files.length === 0 && (LISTS_CWD.has(name) || role === 'list' || role === 'search')) {
		paths('.', role === 'search' ? 'search' : 'list');
	}
	files.forEach(p => paths(p.v, role));
	return READ;
}

/** UI-210: the command behind `sudo`, `time`, `X=1`, `do`, `if` ... ([]: there is none, e.g. `done`, `for x in a b`). */
export function innerCommand<T extends { readonly v: string; readonly quoted: boolean }>(words: T[]): { readonly rest: T[]; readonly admin: boolean } {
	let rest = words;
	let admin = false;
	for (; ;) {
		const w = rest[0];
		if (!w || w.quoted) {
			return { rest, admin };
		}
		if (/^(?:[{}!]|time|then|do|else|elif|fi|done|esac|if|while|until|nohup|caffeinate|command|builtin|exec)$/.test(w.v) || /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(w.v)) {
			rest = rest.slice(1);
		} else if (/^(?:for|case|select|function)$/.test(w.v)) {
			rest = [];
		} else if (/^(?:sudo|doas|env|nice|timeout)$/.test(w.v)) {
			admin ||= w.v === 'sudo' || w.v === 'doas';
			let i = 1;
			while (i < rest.length && (rest[i].v.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[i].v) || (w.v === 'timeout' && /^\d/.test(rest[i].v)))) {
				i += /^-[ugnskh]$/.test(rest[i].v) && w.v !== 'env' ? 2 : 1;
			}
			rest = rest.slice(i);
		} else {
			return { rest, admin };
		}
	}
}

interface ICommandClassInternal {
	kind: CommandKind;
	push: boolean;
	risks: RiskKind[];
	reason: string;
	paths: ICommandPath[];
	acts: ICommandAct[];
	gitContent: boolean;
	search: boolean;
	piped: boolean;
	redirected: boolean;
	unfilterable?: string;
	gitPathspec?: 'top' | 'cwd';
	segments: ICommandSegment[];
	subContent: boolean;
}

function blank(kind: CommandKind, reason: string): ICommandClassInternal {
	return { kind, push: false, risks: [], reason, paths: [], acts: [], gitContent: false, search: false, piped: false, redirected: false, segments: [], subContent: false };
}

const MAX_DEPTH = 6;

function classifyInternal(command: string, windows: boolean, depth: number): ICommandClassInternal {
	if (depth > MAX_DEPTH) {
		return blank('change', 'the command is nested too deeply to be read with certainty');
	}
	let lexed: ILexed;
	try {
		lexed = lex(command, windows);
	} catch (err) {
		return blank('change', `the command could not be read with certainty (${err instanceof LexError ? err.message : 'unknown syntax'})`);
	}
	const out: ICommandClassInternal = blank('read', READ_ONLY_REASON);
	const merge = (inner: ICommandClassInternal) => {
		out.gitContent ||= inner.gitContent;
		out.search ||= inner.search;
		out.piped ||= inner.piped;
		out.redirected ||= inner.redirected;
		out.unfilterable ??= inner.unfilterable;
		out.acts.push(...inner.acts);
	};
	let verdict: IVerdict = READ;
	const add = (v: IVerdict) => { verdict = worse(verdict, v); };
	// substitutions: their commands run too
	for (const sub of lexed.subs) {
		const inner = classifyInternal(sub.text, windows, depth + 1);
		if (sub.writes) {
			add(inner.kind === 'read' ? change('sends output into another command (>(...))') : { kind: inner.kind, push: inner.push, risks: inner.risks, reason: inner.reason });
		} else if (inner.kind !== 'read') {
			add({ kind: inner.kind, push: inner.push, risks: inner.risks, reason: inner.reason });
		}
		out.paths.push(...inner.paths);
		merge(inner);
		// a substitution's output becomes part of another command: it cannot be filtered
		out.piped ||= inner.gitContent || inner.search;
		out.subContent ||= inner.gitContent || inner.search || inner.segments.some(x => ['ls', 'find', 'tree', 'du', 'cat', 'head', 'tail'].includes(x.name));
	}
	let cdChain: string[] = [];
	let words: IWord[] = [];
	let sawCommand = false;
	const rec = (t: string): ICommandClassInternal => {
		const saved = segFacts;
		const r = classifyInternal(t, windows, depth + 1);
		segFacts = saved;
		r.paths.forEach(p => out.paths.push({ ...p, base: [...cdChain, ...p.base] }));
		merge({ ...r, acts: r.acts.map(a => a.here ? { ...a, here: [...cdChain, ...a.here] } : a) });
		segFacts.gitContent ||= r.gitContent;
		segFacts.search ||= r.search;
		return r;
	};
	const recWords = (ws: IWord[]): IVerdict => {
		const from = out.paths.length;
		const v = simpleRule(ws, rec, recWords, (p, role) => out.paths.push({ path: p, base: [...cdChain], role }), windows);
		noteActs(ws, v, from);
		return v;
	};
	/** UI-210: what a simple command does, and to which of its paths. `blind`: its paths were not read (behind sudo, X=1 ...). */
	const noteActs = (ws: IWord[], v: IVerdict, from: number, blind = false): void => {
		while (ws.length && !ws[0].quoted && /^(?:[{}!]|time)$/.test(ws[0].v)) {
			ws = ws.slice(1);
		}
		const { rest, admin } = innerCommand(ws);
		if (admin) {
			out.acts.push({ effect: 'admin' });
		}
		if (rest.length === 0) {
			return;
		}
		if (rest.length < ws.length || admin) {
			const kept = segFacts;
			segFacts = {};
			const inner = (text: string): ICommandClassInternal => {
				const c = classifyInternal(text, windows, depth + 1);
				out.acts.push(...c.acts.map(a => ({ ...a, blind: true as const })));
				return c;
			};
			const innerWords = (w: IWord[]): IVerdict => {
				const iv = simpleRule(w, inner, innerWords, () => { }, windows);
				noteActs(w, iv, out.paths.length, true);
				return iv;
			};
			innerWords(rest);
			segFacts = kept;
			return;
		}
		const program = /^(?:\/(?:usr\/)?(?:local\/)?s?bin\/)?([^/]+)$/.exec(ws[0].v)?.[1] ?? ws[0].v;
		const name = windows ? program.toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, '') : program;
		if (SHELLS.has(name) && ws.slice(1).some(w => w.v === '-c' || /^-[a-z]*c$/.test(w.v))) {
			return;
		}
		const acts = ws[0].dyn ? [{ effect: 'run' as const, program: 'a command whose name is computed', here: [...cdChain] }] : actsOfCommand(name, ws.slice(1).map(w => w.v), v.kind, [...cdChain]);
		out.acts.push(...acts.map(a => blind ? { ...a, blind: true as const } : a));
		if (blind) {
			return;
		}
		const deletes = v.kind !== 'read' && (acts.some(a => a.effect === 'delete') || (name === 'find' && /^delete/.test(v.reason)));
		const last = out.paths.length - 1;
		for (let i = from; i < out.paths.length; i++) {
			const p = out.paths[i];
			if (deletes && !p.does && p.role !== 'cd') {
				out.paths[i] = { ...p, does: 'delete' };
			} else if (name === 'cp' && p.role === 'write' && i < last) {
				out.paths[i] = { ...p, does: 'look' };
			}
		}
	};
	/** CI-217: the simple commands of the line: what each did with contents, and the operator after it */
	const segments: { facts: ISegmentFacts; op: string | undefined; name: string; words: IWord[]; end: number; toFile: boolean }[] = [];
	let segEnd = 0;
	let segToFile = false;
	const flush = (op: string | undefined) => {
		if (words.length) {
			sawCommand = true;
			const cdIndex = out.paths.length;
			const outer = segFacts;
			segFacts = {};
			const v = recWords(words);
			segments.push({ facts: segFacts, op, name: words[0].v, words: [...words], end: Math.max(segEnd, words[words.length - 1].e), toFile: segToFile });
			segEnd = 0;
			segToFile = false;
			segFacts = outer;
			add(v);
			// a cd in an && / ; chain moves the folder of the next parts (in a pipe or a subshell it does not last; kept anyway: safe side)
			const cd = out.paths.slice(cdIndex).find(p => p.role === 'cd');
			if (cd && (words[0].v === 'cd' || words[0].v === 'pushd') && op !== '|' && op !== '|&') {
				cdChain = [...cdChain, cd.path];
			}
		}
		words = [];
	};
	for (const tok of lexed.tokens) {
		if (tok.t === 'word') {
			words.push(tok);
			continue;
		}
		if (tok.t === 'redir') {
			if (tok.fd) {
				continue;
			}
			const target = tok.target!;
			const isNull = /^(?:\/dev\/null|nul|\/dev\/stdout|\/dev\/stderr)$/i.test(target.v);
			if (/[>]/.test(tok.op) || tok.op === '<>') {
				segEnd = Math.max(segEnd, target.e);
				if (!isNull) {
					segToFile = true;
					out.redirected = true;
					add(change(`writes its output to a file (${tok.op} ${target.v})`));
					out.paths.push({ path: target.v, base: [...cdChain], role: 'write', redirect: true });
					out.acts.push({ effect: 'change' });
				}
			} else if (!isNull) {
				out.paths.push({ path: target.v, base: [...cdChain], role: 'read' });
			}
			continue;
		}
		// operators
		if (tok.v === '&') {
			flush(tok.v);
			add(change('runs a command in the background (&)'));
			continue;
		}
		flush(tok.v);
	}
	flush(undefined);
	if (!sawCommand && lexed.subs.length === 0) {
		return blank('change', 'no command was given');
	}
	if (verdict.kind === 'read' && out.paths.some(p => (windows ? /%[^%]+%/ : /[$`]/).test(p.path))) {
		// a path that is only known when the shell runs ($HOME, $(pwd) ...): cannot be checked against the folders
		add(change('uses a path that is only known when the shell runs'));
	}
	// CI-217: xargs reading names that do not come from a checked listing of this line: a change (asked)
	for (const [i, seg] of segments.entries()) {
		if (seg.facts.xargsRead) {
			const prev = i > 0 ? segments[i - 1] : undefined;
			const lister = prev && (prev.op === '|' || prev.op === '|&') && (['find', 'fd'].includes(prev.name) || (prev.name === 'git' && prev.words[1]?.v === 'ls-files') || (['grep', 'egrep', 'fgrep', 'rg'].includes(prev.name) && prev.words.some(w => /^-[A-Za-z]*l/.test(w.v) || w.v === '--files-with-matches' || w.v === '--files')));
			if (!lister) {
				add(change('runs a command for every input line (xargs)'));
			}
		}
	}
	out.kind = verdict.kind;
	out.push = verdict.kind === 'high' && !!verdict.push;
	out.risks = verdict.kind === 'high' ? [...(verdict.risks ?? [])] : [];
	out.reason = verdict.reason;
	// CI-217: contents in the output, and where that output goes
	for (const [i, seg] of segments.entries()) {
		out.gitContent ||= !!seg.facts.gitContent;
		out.search ||= !!seg.facts.search;
		out.unfilterable ??= seg.facts.unfilterable;
		if ((seg.facts.gitContent || seg.facts.search) && (seg.op === '|' || seg.op === '|&')) {
			out.piped = true;
		}
		if (seg.name === 'tee' && i > 0) {
			out.redirected = true;
		}
	}
	out.segments = segments.map(x => ({
		name: x.name, words: x.words.map(w => ({ v: w.v, s: w.s, e: w.e, quoted: w.quoted, dyn: w.dyn })), end: x.end, toPipe: x.op === '|' || x.op === '|&', toFile: x.toFile,
		...(x.facts.gitSub ? { gitSub: x.facts.gitSub } : {}), ...(x.facts.gitContent ? { gitContent: true } : {}), ...(x.facts.gitRevsOnly ? { gitRevsOnly: true } : {}),
		...(x.facts.gitDashDash ? { gitDashDash: true } : {}), ...(x.facts.search ? { search: true } : {})
	}));
	// one plain git command that prints contents (after cd's): pathspec excludes can be added at its end
	const last = segments[segments.length - 1];
	const plain = segments.slice(0, -1).every(x => x.name === 'cd' && (x.op === '&&' || x.op === ';'));
	if (depth === 0 && last?.facts.gitContent && plain && !out.piped && !out.redirected && lexed.subs.length === 0 && ['diff', 'show', 'log', 'whatchanged', 'grep'].includes(last.facts.gitSub ?? '') && !last.facts.gitDashDash && last.facts.gitRevsOnly) {
		out.gitPathspec = last.facts.gitSub === 'grep' ? 'cwd' : 'top';
	}
	return out;
}

/** The kind of a command line (see the top of this file). `windows`: cmd.exe syntax (no backslash escapes). */
export function classifyCommand(command: string, windows = false): ICommandClass {
	const text = String(command ?? '').trim();
	if (!text) {
		return { ...blank('change', 'no command was given') };
	}
	segFacts = {};
	const r = classifyInternal(text, windows, 0);
	return { ...r, paths: r.paths.filter(p => p.path !== '') };
}

/** "Read-only command" / "Change" / "High risk", for the user. */
export function commandKindLabel(kind: CommandKind): string {
	return kind === 'read' ? 'Read-only' : kind === 'change' ? 'Change' : 'High risk';
}
