/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { commandTokens, isLikelySecretPath } from '../codingTools.js';
import { classifyCommand } from '../commandKind.js';
import { THEY_WAITED } from '../commandUseText.js';
import { readRunCommand } from '../sameFailure.js';
import { buildsProgram, isTemporary, isTemporaryFolder } from './builtProgram.js';
import type { ILookCall } from './evidence.js';
import { runsSomething } from './longChecks.js';

/*
 * AI-85: a command seldom stands alone. It reads a file that was there before it, or it starts what an earlier command has
 * built or copied. Both decide what its output says of the work as it is now.
 */

// ----- what it reads -----

const READS = /^(?:cat|head|tail|less|more|nl|tac|e?grep|fgrep|rg|sed|g?awk|jq|cut|sort|uniq|column|strings|diff|comm)$/;
/** Their first word is what they look for. */
const LOOKS_FOR = /^(?:e?grep|fgrep|rg|sed|g?awk|jq)$/;
/** A file with results, named in a few lines of code: readFileSync("out/facts.json"). */
const NAMED_IN_CODE = /["'`]([^"'`\n$]*[\w-]\.(?:jsonl?|ndjson|txt|log|out|csv|tsv|xml|ya?ml|md|html?))["'`]/g;
const MOST_FILES = 8;

const quoted = (t: string) => `'${t.replaceAll(`'`, `'\\''`)}'`;
export interface IReadFile { readonly folders: readonly string[]; readonly path: string }
/** The files a command only reads, as far as its words say it, each with the folders the line went into before. */
export function filesRead(command: string): readonly IReadFile[] {
	const folders: string[] = [];
	const out: IReadFile[] = [];
	const { outputs } = readRunCommand(command);
	const add = (path: string) => {
		if (/[./]/.test(path) && !path.startsWith('-') && !outputs.includes(path) && !out.some(f => f.path === path) && out.length < MOST_FILES) {
			out.push({ folders: [...folders], path });
		}
	};
	for (const { name, words } of classifyCommand(command).segments) {
		const args = words.slice(1).filter(w => !w.dyn).map(w => w.v);
		if (name === 'cd' && args.length === 1) {
			folders.push(args[0]);
		} else if (READS.test(name)) {
			const files = args.filter(a => !a.startsWith('-'));
			files.slice(LOOKS_FOR.test(name) && !args.some(a => /^-(?:e|f|-regexp|-file|-expression)$/.test(a)) ? 1 : 0).forEach(add);
		}
	}
	for (const m of command.matchAll(NAMED_IN_CODE)) {
		add(m[1]);
	}
	return out;
}

const IS_TEXT = /\.(?:md|markdown|rst|adoc|txt)$/i;
/** AI-104: the texts for people a command reads, with the folder it went into: what a command wrote for itself is none. */
export function textsRead(command: string): readonly string[] {
	return filesRead(command).flatMap(({ folders, path }) => {
		if (!IS_TEXT.test(path) || /[*?$`]/.test(path)) {
			return [];
		}
		const from = folders.reduce((at, f) => /^[~/]/.test(f) || !at ? f : `${at}/${f}`, '');
		const whole = /^[~/]/.test(path) || !from ? path : `${from}/${path}`;
		return isTemporary(whole) ? [] : [whole];
	});
}

/** AI-142: more of them, or a larger one, are no results somebody reads line by line. */
const MOST_KEPT = 20;
const MOST_BYTES = 20_000_000;
/**
 * AI-142: copies what a run of the check wrote into the project, before it is put back, and prints the number of each that is
 * there then. `files`: with the place each of them gets in `folder`.
 */
export const copyCommand = (folder: string, files: readonly { readonly path: string; readonly as: string }[]): string => files.slice(0, MOST_KEPT).map(({ path, as }, i) => {
	const to = `${folder}/${as}`;
	return `[ -f ${quoted(path)} ] && [ "$(wc -c < ${quoted(path)})" -le ${MOST_BYTES} ] && mkdir -p ${quoted(to.slice(0, to.lastIndexOf('/')))} && cp -f ${quoted(path)} ${quoted(to)} && echo ${i}`;
}).join('; ');

/** AI-143: what a program says when it breaks, and nothing that only may be a problem. */
const PROGRAM_ERROR = String.raw`(^|[^[:alnum:]_])(ReferenceError|TypeError|SyntaxError|RangeError|NameError|AttributeError)([^[:alnum:]_]|$)|is not (defined|a function)|Uncaught |[Uu]nhandled ?([Pp]romise )?[Rr]ejection|Traceback \(most recent call last\)`;
const MOST_LOG_KB = 20_000;
const MOST_ERRORS = 5;
/**
 * AI-143: looks for errors of a program in the logs a run has written since it has `begun`: beside the files it wrote, and where its
 * command names a temporary place. Undefined: there is no such place. (Seen in a real card: the check called a click right,
 * and the program had said each time in the log beside its results that it broke. Nobody read that log.)
 */
export function logErrorsCommand(command: string, wrote: readonly string[], begun: Date): string | undefined {
	// ("find" compares whole seconds: what was written in the second the run began is newer than the one before)
	const from = new Date(begun.getTime() - 1000);
	const beside = wrote.map(f => f.slice(0, f.lastIndexOf('/'))).filter(f => f.startsWith('/'));
	const named = commandTokens(command).filter(t => t.startsWith('/') && isTemporary(t));
	const places = [...new Set([...beside, ...named].filter(p => !isTemporaryFolder(p) && !isLikelySecretPath(p) && !/[*?$\\]/.test(p)))].slice(0, MOST_FILES);
	const two = (n: number) => String(n).padStart(2, '0');
	const since = `${from.getFullYear()}-${two(from.getMonth() + 1)}-${two(from.getDate())} ${two(from.getHours())}:${two(from.getMinutes())}:${two(from.getSeconds())}`;
	return places.length ? `find ${places.map(quoted).join(' ')} -maxdepth 2 -type f -name '*.log' -size -${MOST_LOG_KB}k -newermt ${quoted(since)} -exec grep -HnE -m 200 ${quoted(PROGRAM_ERROR)} {} + 2>/dev/null | cut -c1-600 | head -400` : undefined;
}

/** AI-143: what that has printed: each error once, with how often it is there. */
export function readLogErrors(output: string): readonly { readonly path: string; readonly line: string; readonly times: number }[] {
	const found = new Map<string, { readonly path: string; readonly line: string; readonly at: Set<string> }>();
	for (const [, path, no, said] of output.matchAll(/^(\/.*?\.log):(\d+):(.*)$/gm)) {
		if (isLikelySecretPath(path)) {
			continue;
		}
		const line = said.trim();
		// (the same error with another time or number is the same error)
		const key = `${path}\n${line.replace(/\d+/g, '#')}`;
		const one = found.get(key) ?? { path, line, at: new Set<string>() };
		one.at.add(no);
		found.set(key, one);
	}
	return [...found.values()].slice(0, MOST_ERRORS).map(({ path, line, at }) => ({ path, line, times: at.size }));
}

/** Whether all of them lie where nothing is put back: what a run has written is still there. */
export const areLeft = (files: readonly IReadFile[]) => files.length > 0 && files.every(({ folders, path }) => isTemporary(path) || !/^[~/]/.test(path) && folders.some(f => isTemporary(`${f}/`)));
/** (Linux first: there the other one prints something else, and says that it went well.) */
const timeOf = (path: string) => `stat -c %Y ${quoted(path)} 2>/dev/null || stat -f %m ${quoted(path)}`;
const inIts = ({ folders }: IReadFile) => folders.map(f => `cd ${quoted(f)} && `).join('');
/** Prints for each when it was written, in seconds; 0: it is not there. */
export const timesCommand = (files: readonly IReadFile[]): string => files.map(f => `(${inIts(f)}${timeOf(f.path)}) 2>/dev/null || echo 0`).join('; ');

/**
 * The runs in which these files were written, in their order; undefined when one of the files is from none of them. `times`:
 * what {@link timesCommand} printed. (AI-112: whoever compares two versions reads what two runs have written.)
 */
export function writtenBy(times: string, files: readonly IReadFile[], calls: readonly ILookCall[]): readonly ILookCall[] | undefined {
	const all = [...times.matchAll(/^(\d+)\s*$/gm)].map(m => Number(m[1]));
	const there = all.filter(t => t > 0);
	const by = there.map(t => calls.findLast(c => c.isCommand && c.runs && !c.from && t >= Math.floor(c.at / 1000) && t <= (c.until ?? c.at + c.ms) / 1000 + 1));
	return all.length !== files.length || !by.length || by.includes(undefined) ? undefined : calls.filter(c => by.includes(c));
}

/** The run of `at` has written all of them anew. */
export function areWrittenSince(times: string, files: readonly IReadFile[], at: number): boolean {
	const all = [...times.matchAll(/^(\d+)\s*$/gm)].map(m => Number(m[1]));
	const there = all.filter(t => t > 0);
	return all.length === files.length && there.length > 0 && there.every(t => t >= Math.floor(at / 1000));
}

// ----- what only reads beside something that runs -----

/** `before`: what has to stand before it (folders, values). `reads`: what it may read, as far as its words say it. */
export interface IReadingPart { readonly before: string; readonly line: string; readonly reads: readonly string[] }
const BLOCK = /^(?:if|for|while|until|case|select|\{)$/;
const BLOCK_END = /^(?:fi|done|esac|\})$/;
const SAYS = /^(?:echo|printf)$/;
/** They print nothing, or wait. */
const PRINTS_NOTHING = /^(?:sleep|wait|kill|set|trap|true|false|:|\[|\[\[|test|exit|return|read|local|shift|unset|umask)$/;
const INLINE_CODE = /^(?:node|python[\d.]*)$/;
const DOCUMENT = /^\s*<<-?\s*(["']?)([\w.-]+)\1[^\n]*\n(?:[\s\S]*?\n)?[ \t]*\2(?=\s|$)/;
const VARIABLE = /\$(?:\{?(\w+)|[?!#@*$-])/g;

/**
 * The parts of a command that only read, each as a line of its own. Run alone they print what stands in the files, whatever
 * ran beside them: "node other.js; grep -n autoplay src" shows nothing of what the work does. In doubt a part is left out.
 */
export function readingParts(command: string): readonly IReadingPart[] {
	const text = command.trim();
	const { segments } = classifyCommand(text);
	const startOf = (i: number) => segments[i].words[0]?.s ?? segments[i].end;
	const known = new Set(['HOME', 'PWD', 'TMPDIR', 'USER']);
	const isKnown = (line: string) => [...line.replace(/'[^']*'/g, '').matchAll(VARIABLE)].every(m => known.has(m[1]));
	const first: string[] = [];
	const out: IReadingPart[] = [];
	let depth = 0;
	for (let i = 0; i < segments.length; i++) {
		const { name, words } = segments[i];
		const start = startOf(i);
		depth += BLOCK.test(name) ? 1 : 0;
		if (depth) {
			depth -= BLOCK_END.test(name) ? 1 : 0;
			continue;
		}
		const sets = words.filter(w => w.v !== 'export');
		if (name === 'cd' || sets.length > 0 && sets.every(w => /^\w+=/.test(w.v))) {
			const line = text.slice(start, segments[i].end);
			const isFixed = isKnown(line) && !/\$\(|`/.test(line);
			if (name === 'cd' && !isFixed) {
				break;
			}
			sets.forEach(w => isFixed ? known.add(w.v.split('=')[0]) : known.delete(w.v.split('=')[0]));
			first.push(...isFixed ? [`${line} && `] : []);
			continue;
		}
		const at = i;
		while (segments[i].toPipe && i + 1 < segments.length) {
			i++;
		}
		let end = segments[i].end;
		end += DOCUMENT.exec(text.slice(end))?.[0].length ?? 0;
		const says = text.slice(start, end);
		const isRead = classifyCommand(says).kind === 'read' ? !SAYS.test(name) || /\$\(|`/.test(says) : INLINE_CODE.test(name) && at === i;
		if (PRINTS_NOTHING.test(name) || segments.slice(at, i + 1).some(s => s.toFile) || !isRead || runsSomething(says) || !isKnown(says)) {
			continue;
		}
		// ("grep -q autoplay player.js && echo ...": what is said because of it)
		while (i + 1 < segments.length && SAYS.test(segments[i + 1].name) && !segments[i + 1].toPipe && !segments[i + 1].toFile && /^\s*(?:&&|\|\|)\s*$/.test(text.slice(segments[i].end, startOf(i + 1))) && isKnown(text.slice(startOf(i + 1), segments[i + 1].end))) {
			end = segments[++i].end;
		}
		const reads = segments.slice(at, i + 1).flatMap(s => !INLINE_CODE.test(s.name) ? s.words.slice(1).filter(w => !w.dyn && /^[\w./~@+]/.test(w.v)).map(w => w.v) : []);
		out.push({ before: first.join(''), line: text.slice(start, end), reads: [...new Set([...reads, ...[...says.matchAll(NAMED_IN_CODE)].map(m => m[1])])] });
	}
	return out;
}

const two = (n: number) => String(n).padStart(2, '0');
/** Runs these parts alone. One that reads a file from after this moment is left out: the command itself has made that. So is one that names none ("ls /tmp/x/*"). */
export function aloneCommand(parts: readonly IReadingPart[], at: number): string {
	const d = new Date(at);
	const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}${two(d.getHours())}${two(d.getMinutes())}.${two(d.getSeconds())}`;
	const isOld = (reads: readonly string[]) => reads.length ? `[ -z "$(find ${reads.map(quoted).join(' ')} \\( -name node_modules -o -name .git \\) -prune -o -type f -newer "$anyagent_at" -print 2>/dev/null | head -1)" ] && ` : 'false && ';
	return [`anyagent_at=$(mktemp) && touch -t ${stamp} "$anyagent_at" || exit 0`, ...parts.map(p => `(${p.before}${isOld(p.reads)}{ ${p.line}\n})`), 'rm -f "$anyagent_at"'].join('\n');
}

// ----- what has to be there for it -----

/** The folder for what is only there for a moment: it says nothing that two commands use it. */
const BARE_FOLDER = /^(?:\/(?:private\/)?(?:var\/)?tmp|\/(?:private\/)?var\/folders(?:\/[^/]+){0,3}|~|\.{0,2}|\/|\$\w+)$/;
const TEMP_FOLDER = /\/(?:private\/)?(?:var\/)?tmp\/[^\s"'`;&|()<>]+|\/var\/folders\/[^\s"'`;&|()<>]+/g;
const plain = (path: string) => path.replace(/^\.\//, '').replace(/^\/private(?=\/(?:tmp|var)\/)/, '').replace(/\/+$/, '');

const DOCUMENTS = /([^\n]*)<<-?\s*(['"]?)([\w.-]+)\2([^\n]*)\n(?:[^]*?\n)?[ \t]*\3(?=\n|$)/g;
const QUOTED = /(>>?\s*|\btee(?:\s+-a)?\s+|\beval\s+|\b(?:ba|z|da)?sh\s+(?:-\w+\s+)*-\w*c\s+)?('[^']*'|"(?:[^"\\]|\\[^])*")/g;
/** "bash <<EOF", "cat > run.sh <<EOF": what stands there is read by a shell. */
const FOR_SHELL = /(?:^|[\s;&|(])(?:ba|z|da)?sh\b|\.(?:ba|z)?sh\b/;
/**
 * What a shell reads: a ">" in a script of another language that is written there, or in the code of "node -e", writes no file.
 * (Seen in a real run: "x > 0" made a file "0", nearly every later command had a 0 in it, and 14 commands of 11 minutes ran
 * again for one of a second.)
 */
const shellOf = (command: string): string => command
	.replace(DOCUMENTS, (all, head: string, _sign, _mark, rest: string) => FOR_SHELL.test(head + rest) ? all : head + rest)
	.replace(QUOTED, (all, reads?: string) => reads ? all : `''`);

/** The files and folders a command makes, as its words say it. */
function pathsMade(command: string): readonly string[] {
	const made = [...readRunCommand(shellOf(command)).outputs];
	for (const { name, words } of classifyCommand(command).segments) {
		const args = words.slice(1).filter(w => !w.dyn).map(w => w.v);
		const files = args.filter(a => !a.startsWith('-'));
		if (/^(?:cp|mv|ln|rsync|ditto|install)$/.test(name) && files.length > 1) {
			made.push(files.at(-1)!);
		} else if (/^(?:mkdir|touch)$/.test(name)) {
			made.push(...files);
		} else if (name === 'git' && /^(?:clone|worktree)$/.test(files[0] ?? '')) {
			made.push(...files.slice(1).filter(f => f.includes('/')));
		}
		args.forEach((a, i) => {
			// ("tail -c 2800" makes no file 2800)
			const to = /^(?:-o|-C)$/.test(a) || /^--out(?:dir|put|file|-dir)?$/i.test(a) ? args[i + 1] : /^--out(?:dir|put|file|-dir)?=(.+)$/i.exec(a)?.[1];
			if (to) {
				made.push(to);
			}
		});
	}
	return [...new Set(made.map(plain))].filter(p => p && !BARE_FOLDER.test(p));
}

const WRITES_BY_SCRIPT = /\b(?:sed|perl)\b[^\n|;&]*\s-\w*i|\bwrite\w*\(|\bopen\([^\n)]*['"][wa]b?\+?['"]|\bjson\.dump\(|\bgit\b[^\n|;&]*\b(?:checkout|restore|apply)\b|\bpatch\b/;
/** AI-115: the words of the command say that it writes this very file. A program that is only started, and changes it by itself, is another thing. */
export function writesTo(command: string, path: string): boolean {
	const name = path.split(/[\\/]/).pop()!;
	return pathsMade(command).some(p => p.split('/').pop() === name) || command.includes(name) && WRITES_BY_SCRIPT.test(command);
}

const pathsIn = (command: string) => [...new Set((command.match(TEMP_FOLDER) ?? []).map(p => plain(p.replace(/[.,:]+$/, ''))))].filter(p => !BARE_FOLDER.test(p));

/** The command speaks of this file or folder, or of the folder it lies in. */
function names(command: string, path: string): boolean {
	const text = command.replaceAll('/private/tmp/', '/tmp/').replaceAll('/private/var/', '/var/');
	const folder = path.slice(0, Math.max(0, path.lastIndexOf('/')));
	const isIn = (p: string, after: RegExp) => text.split(p).some((rest, i, all) => i > 0 && after.test(rest) && !/[\w-]$/.test(all[i - 1]));
	// (a folder that is only a word, "new", is one where something in it is named)
	return isIn(path, /^(?![\w-])/) || !!folder && !BARE_FOLDER.test(folder) && isIn(folder, folder.includes('/') ? /^(?![\w-])/ : /^\//);
}

/** The places for a moment a command speaks of. What was not there before it ran the first time is its own, whoever in it has made it. */
export const temporaryNamed = (command: string): readonly string[] => pathsIn(command).filter(p => /^\/(?:tmp|var\/(?:tmp|folders))\/[^/]/.test(p) && !p.split('/').includes('..'));
/** AI-104: whether a file is one of these places, or lies in one. */
export const isInPlaces = (path: string, places: readonly string[]): boolean => places.some(p => plain(path) === p || plain(path).startsWith(`${p}/`));

/** The folder for a moment it works in: an earlier command has made it and only printed its name ("mktemp -d"). `isWork`: the work lies there. */
export function printedFolder(call: Pick<ILookCall, 'no' | 'what'>, calls: readonly ILookCall[], isWork: (path: string) => boolean): string | undefined {
	const made = pathsMade(call.what);
	return calls.filter(c => c.no < call.no).flatMap(c => pathsIn(c.text).filter(p => names(call.what, p) && !names(c.what, p) && !isWork(p) && !made.some(m => p === m || p.startsWith(`${m}/`)))).at(0);
}

/** It only gets something ready for others: when that does not go well, they show nothing. */
export const getsReady = (command: string): boolean => buildsProgram(command) || !runsSomething(command) && !isLook(command);
function isLook(command: string): boolean {
	const { kind, segments } = classifyCommand(command);
	return !readRunCommand(command).outputs.length && (kind === 'read' || segments.some(s => INLINE_CODE.test(s.name)) && !runsSomething(command));
}

/**
 * The earlier commands of the same one that have to run again before this one shows anything of the work as it is now: they
 * built the program, made what this one names, or work in the same temporary folder. In their order. `all`: whatever made
 * something, when a file is missing and no words say who made it.
 */
export function neededBefore(call: Pick<ILookCall, 'no' | 'what' | 'from' | 'fromToo'>, calls: readonly ILookCall[], all?: boolean): readonly ILookCall[] {
	const needed = new Set<ILookCall>();
	const add = (of: Pick<ILookCall, 'no' | 'what' | 'from' | 'fromToo'>) => {
		for (const c of calls) {
			if (!c.isCommand || c.no >= of.no || needed.has(c) || c.what === call.what || c.failed && c !== of.from && !of.fromToo?.includes(c)) {
				continue;
			}
			const own = pathsIn(c.what);
			if (c === of.from || of.fromToo?.includes(c) || !isLook(c.what) && (all || own.some(p => names(of.what, p))) || !own.length && buildsProgram(c.what) || pathsMade(c.what).some(p => names(of.what, p))) {
				needed.add(c);
				add(c);
			}
		}
	};
	add(call);
	// (the same line twice: once is enough)
	return [...needed].sort((a, b) => a.no - b.no).filter((c, i, list) => list.findIndex(x => x.what === c.what) === i);
}

/** They only print or read: nothing is different after them. */
const ONLY_PRINTS = /^(?:echo|printf|cat|cut|tail|head|grep|ls|wc|sort|uniq|jq|true|sleep)$/;
const SLOW_MS = 10_000;
/** What a command does besides printing, each with the folder it is done in. `isAll`: undefined when its words do not say all of it. */
function doneIn(command: string, isAll: boolean): readonly string[] | undefined {
	let folder = '';
	const all: string[] = [];
	for (const { name, words } of classifyCommand(command).segments) {
		const does = name !== 'cd' && !ONLY_PRINTS.test(name);
		if ((does || name === 'cd') && words.some(w => w.dyn) || name === 'cd' && words.length !== 2) {
			if (isAll) {
				return undefined;
			}
			folder = name === 'cd' ? `${all.length}?` : folder;
		} else if (name === 'cd') {
			folder = words[1].v.startsWith('/') ? words[1].v : `${folder}/${words[1].v}`;
		} else if (does) {
			all.push(JSON.stringify([folder, ...words.map(w => w.v)]));
		}
	}
	return all.length && !(isAll && /<<|`|[<>$]\(/.test(command)) ? all : undefined;
}

/**
 * AI-145: of `needed` (all that runs again before `call`) the slow ones that one after them does all over again: the same program
 * with the same words in the same folder, and nobody reads what the earlier one alone has written. (Seen in a real run: the check
 * had put its own script right seven times and started it each time. After the corrections all of that ran again, 21 minutes for
 * results that nobody looked at.) Whatever shows a case itself runs as ever.
 */
export function doneAgain(needed: readonly ILookCall[], call: Pick<ILookCall, 'what' | 'from' | 'fromToo'>): readonly ILookCall[] {
	return needed.filter((c, i) => {
		const own = c.ms < SLOW_MS || c === call.from || call.fromToo?.includes(c) ? undefined : doneIn(c.what, true);
		const later = own ? [...needed.slice(i + 1), call] : [];
		// (one that writes the file itself does not read the earlier one)
		const isRead = (path: string) => { const l = later.find(l => names(l.what, path)); return !!l && !pathsMade(l.what).includes(path); };
		return later.some(l => own!.every(o => doneIn(l.what, false)?.includes(o))) && !pathsMade(c.what).some(isRead);
	});
}

const NO_FILE = /\bENOENT\b|No such file or directory|cannot find the (?:file|path)|can't open file|Cannot find module|FileNotFoundError|ModuleNotFoundError/i;
/** The names, without their folders. */
const filesNotFound = (output: string) => output.split('\n').filter(l => NO_FILE.test(l)).flatMap(l => l.match(/[^\s'"`:,;()[\]]+/g) ?? []).map(w => w.split('/').pop()!).filter(w => /[\w-]\.\w+$|^[\w-]{5,}\d$/.test(w));
/** A file is not there now that was there when the same command ran the first time, and one of the commands before it speaks of it: then it was theirs, and not one of the work. */
export function missesFile(now: string, first: string, before: readonly ILookCall[]): boolean {
	return !NO_FILE.test(first) && filesNotFound(now).some(n => before.some(c => c.what.includes(n)));
}

/** Not this program was missing, but one that a program of the work asks for: that says something of the work. */
const ASKED_BY_WORK = /\bimported from (?!.*\[(?:eval|stdin))|^Require stack:\n- (?!.*\[(?:eval|stdin))/m;
/**
 * AI-117: a proof that began in the wrong folder: it did not find a file of its command that another command of the look
 * found after a "cd". That says nothing of the work. (Seen in real runs with the code outside the folder of the card:
 * "Cannot find module" counted as what shows the fault, and the AI looked for a fault in the module.) Undefined: not so.
 */
export function inWrongFolder({ what, text }: Pick<ILookCall, 'what' | 'text'>, calls: readonly ILookCall[]): { readonly file: string; readonly folder: string } | undefined {
	const cdOf = (command: string) => classifyCommand(command).paths.find(p => p.role === 'cd' && p.path.startsWith('/'))?.path;
	if (ASKED_BY_WORK.test(text) || classifyCommand(what).paths.some(p => p.role === 'cd')) {
		return undefined;
	}
	for (const file of filesNotFound(text)) {
		// (with its whole path it was looked for in the right place)
		const folder = !what.includes(file) || what.includes(`/${file}`) && !what.includes(`./${file}`) ? undefined
			: calls.filter(c => c.isCommand && c.what.includes(file) && !filesNotFound(c.text).includes(file)).map(c => cdOf(c.what)).find(f => f);
		if (folder) {
			return { file, folder };
		}
	}
	return undefined;
}

// ----- what never ends -----

const RUNS_TESTS = /--test\b|\b(?:pytest|unittest|vitest|jest|mocha|ctest|rspec|phpunit)\b|\b(?:npm|pnpm|yarn|bun|cargo|go|dotnet|mvn|gradle|make)\b[^\n|;&]*\b(?:test|check|verify)\b/;
const CHECK_NAME = /(?:^|[/_.-])(?:check|checks|accept|acceptance|verify|test|tests|spec|specs)(?=[/_.-]|$)/i;
/**
 * AI-133: a test, a check of the project, or a command the request gives runs in it. Such a one is right when it comes to its end,
 * and not by what it had printed before somebody stopped it. What the check has written for itself in a folder for a moment is none.
 */
export function hasToPass(command: string, request: string): boolean {
	return RUNS_TESTS.test(command) || classifyCommand(command).segments.some(s => {
		const words = s.words.map(w => w.v);
		const at = words.findIndex(w => /\w\.(?:[cm]?[jt]sx?|py|sh|rb)$/.test(w));
		const script = words[at];
		return script !== undefined && !/^\/(?:private\/)?(?:var\/)?(?:tmp|folders)\//.test(script) && (CHECK_NAME.test(script.replace(/\.\w+$/, '')) || at > 0 && request.includes(`${words[at - 1]} ${script}`));
	});
}

/**
 * AI-104: a command that was stopped while its programs only waited: why nothing came out, and what ends it. (Seen in real
 * runs: 7 scripts had done all they had to and did not end. Each took its whole time, 16 minutes together, and with "| tail"
 * nobody saw what they had printed.)
 */
export function neverEnded(command: string, output: string): string | undefined {
	if (!output.includes(THEY_WAITED)) {
		return undefined;
	}
	const { segments } = classifyCommand(command);
	const at = segments.map(s => s.toPipe).lastIndexOf(true);
	const last = output.replace(THEY_WAITED, '').trim() ? undefined : segments[at + 1]?.name;
	return `(${at >= 0 && last ? `Nothing it printed is here: "${last}" gives that out only when the program before it has ended. ` : ''}A program can have done everything and still not end, as long as a timer, a server, a window or a connection of it is open. Let a script of yours end itself as its last step, in Node with process.exit(0).)`;
}
