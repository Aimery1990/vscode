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

export type CommandKind = 'read' | 'change' | 'high';

/** What a path of the command is used for. */
export type CommandPathRole = 'cd' | 'read' | 'list' | 'write';

export interface ICommandPath {
	/** As written (quotes removed). '.' for "the folder it runs in" (a listing command without a path). */
	readonly path: string;
	/** The cd targets before it in the line, in order (each relative to the one before; the first to the working folder). */
	readonly base: readonly string[];
	/** cd: a folder the line moves to; read: a file it reads; list: a folder it lists or walks; write: a file it writes. */
	readonly role: CommandPathRole;
}

export interface ICommandClass {
	readonly kind: CommandKind;
	/** high only because of git push (the one high-risk command that can be always allowed in a project). */
	readonly push: boolean;
	/** Why it is this kind, in plain words ("Read-only command", "sends commits to another computer (git push)"). */
	readonly reason: string;
	readonly paths: readonly ICommandPath[];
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

	const pushWord = () => {
		if (!inWord) {
			return;
		}
		const w: IWord = { t: 'word', v: word, dyn, quoted };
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
	reason: string;
}

const READ: IVerdict = { kind: 'read', reason: READ_ONLY_REASON };
const change = (reason: string): IVerdict => ({ kind: 'change', reason });
const high = (reason: string): IVerdict => ({ kind: 'high', reason });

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
			verdict = worse(verdict, high('deletes the files it finds (find -delete)'));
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
		// two high-risk parts: "push only" stays only when both are pushes
		return { kind: 'high', push: !!a.push && !!b.push, reason: a.reason };
	}
	return a;
}

/** sed changes files with -i, or writes with its w / W commands, or runs commands with e. */
function sedWrites(flags: readonly string[], scripts: readonly string[]): boolean {
	if (flags.some(f => f === '-i' || f === '-I' || f.startsWith('--in-place') || (/^-[A-Za-z]+$/.test(f) && /[iI]/.test(f.slice(1))))) {
		return true;
	}
	return scripts.some(s => /(?:^|[;{}\n/]|\d)\s*[wWe](?:\s|$)/.test(s) || /\/[gpIiMm0-9]*[wWe]\s/.test(s));
}

const GIT_READ = new Set(['log', 'status', 'diff', 'show', 'rev-parse', 'blame', 'ls-files', 'ls-tree', 'cat-file', 'describe', 'shortlog', 'whatchanged',
	'show-ref', 'for-each-ref', 'merge-base', 'name-rev', 'count-objects', 'grep', 'rev-list', 'show-branch', 'annotate', 'cherry', 'version', 'help',
	'var', 'check-ignore', 'check-attr', 'diff-tree', 'diff-files', 'diff-index', 'verify-commit', 'verify-tag', 'fsck', 'ls-remote']);

/** Global git options that take the next word as their value. */
const GIT_GLOBAL_VALUE = new Set(['-C', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env']);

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
	switch (sub) {
		case 'push':
			return { kind: 'high', push: true, reason: 'sends commits to another computer (git push)' };
		case 'reset':
			return hasFlag(flags, '--hard') ? high('throws away uncommitted changes (git reset --hard)') : change('moves the branch or unstages files (git reset)');
		case 'clean':
			return (hasFlag(flags, '-n', '--dry-run') || hasShort(flags, 'n')) && !hasShort(flags, 'f') && !hasFlag(flags, '--force') ? READ : high('deletes files git does not track (git clean)');
		case 'filter-branch': case 'filter-repo':
			return high(`rewrites the whole history (git ${sub})`);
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
				if (flags.some(f => f === '--output' || f.startsWith('--output=') || f === '--ext-diff' || f === '--textconv' && sub === 'cat-file')) {
					return change(`writes or runs something (git ${sub} ${flags.find(f => f.startsWith('--output') || f === '--ext-diff') ?? ''})`.trim());
				}
				if ((sub === 'grep' && hasFlag(flags, '-O', '--open-files-in-pager')) || (sub === 'fsck' && hasFlag(flags, '--lost-found')) || (sub === 'help' && hasFlag(flags, '-w', '--web'))) {
					return change(`runs another program or writes files (git ${sub} ${flags.find(f => /^(?:-O|--open-files-in-pager|--lost-found|-w|--web)/.test(f))})`);
				}
				if (sub === 'grep' || sub === 'ls-files') {
					const after = rest.findIndex(r => r.v === '--');
					if (after >= 0) {
						rest.slice(after + 1).forEach(r => paths(r.v, 'list'));
					} else if (sub === 'ls-files') {
						pos.forEach(p => paths(p, 'list'));
					}
					if (after < 0 && (sub !== 'ls-files' || pos.length === 0)) {
						paths('.', 'list');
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
		return sends ? high('sends data to a web server (curl)') : change('downloads from the web (curl)');
	}
	const sends = words.some(w => /^--(?:post-data|post-file|body-data|body-file)(?:=|$)/.test(w) || /^--method=(?:post|put|delete|patch)$/i.test(w));
	return sends ? high('sends data to a web server (wget)') : change('downloads from the web (wget)');
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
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
			return high(`runs as administrator (${name})`);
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
			return v.kind === 'read' ? change('runs a command for every input line (xargs)') : v;
		}
		case 'rm': case 'del': case 'rd': case 'erase':
			pos.forEach(p => paths(p, 'write'));
			if (hasShort(flags, 'r') || hasShort(flags, 'R') || hasFlag(flags, '--recursive') || (windows && flags.some(f => /^\/s$/i.test(f)))) {
				return high(`deletes folders with everything in them (${name} -r)`);
			}
			if (pos.some(isWidePath)) {
				return high(`deletes very many files (${name} ${pos.find(isWidePath)})`);
			}
			return change(`deletes files (${name})`);
		case 'chmod': case 'chown': case 'chgrp': case 'icacls': case 'takeown':
			pos.slice(name === 'chmod' || name === 'chown' || name === 'chgrp' ? 1 : 0).forEach(p => paths(p, 'write'));
			if (hasShort(flags, 'R') || hasFlag(flags, '--recursive') || pos.slice(1).some(isWidePath)) {
				return high(`changes the owner or permissions of many files (${name})`);
			}
			return change(`changes the owner or permissions of files (${name})`);
		case 'dd': case 'mkfs': case 'fdisk': case 'diskutil': case 'format': case 'shutdown': case 'reboot': case 'halt': case 'poweroff': case 'launchctl': case 'systemctl': case 'crontab':
			if (name === 'diskutil' && ['list', 'info'].includes(pos[0] ?? '')) {
				return READ;
			}
			return high(`changes the computer itself (${name})`);
		case 'ssh': case 'scp': case 'sftp': case 'ftp': case 'telnet': case 'mosh':
			return high(`works on another computer (${name})`);
		case 'curl': case 'wget':
			return webRule(name, args);
		case 'git':
			return gitRule(args, paths);
		case 'find':
			return findRule(args, recWords, paths);
		case 'sed': {
			const scripts: string[] = [];
			args.forEach((a, k) => { if ((a.v === '-e' || a.v === '--expression') && args[k + 1]) { scripts.push(args[k + 1].v); } });
			const explicit = scripts.length > 0 || hasFlag(flags, '-f', '--file');
			if (!explicit && positionals.length) {
				scripts.push(positionals[0].v);
			}
			(explicit ? positionals : positionals.slice(1)).forEach(p => paths(p.v, 'read'));
			return sedWrites(flags, scripts) ? change('changes files in place or writes files (sed -i / w)') : READ;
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
				return high(`publishes or deletes on a server (${name} ${pos.find(p => PUBLISH.has(p) || p === 'upload' || p === 'push' || p === 'delete')})`);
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
					return { kind: inner.kind === 'read' ? 'read' : inner.kind, push: inner.push, reason: inner.reason };
				}
				return change(`runs a shell script (${name})`);
			}
			if (FILE_OPS.has(name)) {
				pos.forEach(p => paths(p, 'write'));
				if (name === 'rsync' && (pos.some(p => /^[^/]*[^/\\]:/.test(p) && !/^[A-Za-z]:[\\/]/.test(p)) || hasFlag(flags, '--delete'))) {
					return high('copies to another computer or deletes files (rsync)');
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
	const role: CommandPathRole = LISTS.has(name) || ((name === 'grep' || name === 'egrep' || name === 'fgrep') && (hasShort(flags, 'r') || hasShort(flags, 'R') || hasFlag(flags, '--recursive', '--dereference-recursive') || flags.some(f => /^(?:-d|--directories)=?recurse$/.test(f)))) ? 'list' : 'read';
	let files = positionals;
	if (PATTERN_FIRST.has(name)) {
		const explicit = flags.some(f => /^(?:-e|-f|--regexp|--file|--from-file)(?:=|$)/.test(f)) || (name === 'rg' && hasFlag(flags, '--files'));
		files = explicit ? positionals : positionals.slice(1);
	}
	if (files.length === 0 && (LISTS_CWD.has(name) || role === 'list')) {
		paths('.', 'list');
	}
	files.forEach(p => paths(p.v, role));
	return READ;
}

interface ICommandClassInternal {
	kind: CommandKind;
	push: boolean;
	reason: string;
	paths: ICommandPath[];
}

const MAX_DEPTH = 6;

function classifyInternal(command: string, windows: boolean, depth: number): ICommandClassInternal {
	if (depth > MAX_DEPTH) {
		return { kind: 'change', push: false, reason: 'the command is nested too deeply to be read with certainty', paths: [] };
	}
	let lexed: ILexed;
	try {
		lexed = lex(command, windows);
	} catch (err) {
		return { kind: 'change', push: false, reason: `the command could not be read with certainty (${err instanceof LexError ? err.message : 'unknown syntax'})`, paths: [] };
	}
	const out: ICommandClassInternal = { kind: 'read', push: false, reason: READ_ONLY_REASON, paths: [] };
	let verdict: IVerdict = READ;
	const add = (v: IVerdict) => { verdict = worse(verdict, v); };
	// substitutions: their commands run too
	for (const sub of lexed.subs) {
		const inner = classifyInternal(sub.text, windows, depth + 1);
		if (sub.writes) {
			add(inner.kind === 'read' ? change('sends output into another command (>(...))') : { kind: inner.kind, push: inner.push, reason: inner.reason });
		} else if (inner.kind !== 'read') {
			add({ kind: inner.kind, push: inner.push, reason: inner.reason });
		}
		out.paths.push(...inner.paths);
	}
	let cdChain: string[] = [];
	let words: IWord[] = [];
	let sawCommand = false;
	const rec = (t: string): ICommandClassInternal => {
		const r = classifyInternal(t, windows, depth + 1);
		r.paths.forEach(p => out.paths.push({ ...p, base: [...cdChain, ...p.base] }));
		return r;
	};
	const recWords = (ws: IWord[]): IVerdict => simpleRule(ws, rec, recWords, (p, role) => out.paths.push({ path: p, base: [...cdChain], role }), windows);
	const flush = (op: string | undefined) => {
		if (words.length) {
			sawCommand = true;
			const cdIndex = out.paths.length;
			const v = recWords(words);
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
				if (!isNull) {
					add(change(`writes its output to a file (${tok.op} ${target.v})`));
					out.paths.push({ path: target.v, base: [...cdChain], role: 'write' });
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
		return { kind: 'change', push: false, reason: 'no command was given', paths: [] };
	}
	if (verdict.kind === 'read' && out.paths.some(p => (windows ? /%[^%]+%/ : /[$`]/).test(p.path))) {
		// a path that is only known when the shell runs ($HOME, $(pwd) ...): cannot be checked against the folders
		add(change('uses a path that is only known when the shell runs'));
	}
	out.kind = verdict.kind;
	out.push = verdict.kind === 'high' && !!verdict.push;
	out.reason = verdict.reason;
	return out;
}

/** The kind of a command line (see the top of this file). `windows`: cmd.exe syntax (no backslash escapes). */
export function classifyCommand(command: string, windows = false): ICommandClass {
	const text = String(command ?? '').trim();
	if (!text) {
		return { kind: 'change', push: false, reason: 'no command was given', paths: [] };
	}
	const r = classifyInternal(text, windows, 0);
	return { kind: r.kind, push: r.push, reason: r.reason, paths: r.paths.filter(p => p.path !== '') };
}

/** "Read-only command" / "Change" / "High risk", for the user. */
export function commandKindLabel(kind: CommandKind): string {
	return kind === 'read' ? 'Read-only' : kind === 'change' ? 'Change' : 'High risk';
}
