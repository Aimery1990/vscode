/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { classifyCommand } from '../commandKind.js';
import { buildsProgram, isTemporary } from './builtProgram.js';
import { onlyLooks } from './seenByTest.js';

/*
 * AI-51: several tests of a step often start the same program and look at something else each: `node check.mjs dark && jq
 * ... facts.json`, `node check.mjs dark; grep ...`. (Seen in four real runs: 94 minutes went into starting a program again
 * for the next test of the same check, up to 14 of 100 minutes of a run.) So it is started once and what it printed is kept.
 * Then each test runs as a command of its own, with a function in the place of the program that prints the same and ends in
 * the same way (oneStart.ts).
 *
 * Only where that is surely the same: the commands are alike up to the end of the program, word for word, and what comes
 * after it only looks at things. Every other test starts the program itself.
 */

export interface ISharedStart {
	/** What stands before the program and only says where and with what it runs: "cd /p && A=1; ". */
	readonly before: string;
	/** The program with its words, as they are written. */
	readonly program: string;
	/** What it says as errors goes where the rest goes (`2>&1`): which of them came first is part of what a test sees. */
	readonly merged: boolean;
	/** What the test looks at behind the program, by name: only then the command tool sees that the program changed a file that git does not know. */
	readonly files: readonly string[];
	/** The test without `before`, with this in the place of the program. */
	readonly look: (program: string) => string;
}

/** "cd /p &&", "A=1;", "export A=1 &&", "set -o pipefail;": they change nothing but the shell. */
const BEFORE = /^\s*(?:cd\s+(?:"[^"$`\\]+"|'[^']+'|[\w./~@+-]+)|(?:export\s+)?[A-Za-z_]\w*=(?:"[^"$`\\]*"|'[^']*'|[\w./:@+,-]*)|set\s+-o\s+pipefail)\s*(?:&&|;|\n)/;
/** `out=$(program ...`: its output is kept in a variable. */
const KEPT_IN = /^\s*(?:[A-Za-z_]\w*="?\$\(\s*)?/;
/** Words of the shell, which begin more than one command. */
const OF_THE_SHELL = /^(?:for|while|until|if|case|select|function|time|exec|eval|source|\.|!|\[\[?|[({].*)$/;
/** What only changes or asks the shell itself: a test after it would run in another shell, without that. */
const BUILT_IN = /^(?:alias|bg|bind|break|builtin|caller|cd|compgen|complete|compopt|continue|declare|dirs|disown|enable|exit|export|fc|fg|getopts|hash|help|history|jobs|kill|let|local|logout|mapfile|popd|pushd|read|readarray|readonly|return|set|shift|shopt|suspend|times|trap|typeset|ulimit|umask|unalias|unset|wait)$/;
/** Where output may go: both together, or each to one place. (No input, no folder that may not be there, no other order.) */
const FILE = String.raw`(?:/dev/null|(?:/private)?/tmp/[\w.-]+)`, BOTH = String.raw`2>\s*&1|1?>\s*${FILE}\s+2>\s*&1|&>\s*${FILE}`, EACH = String.raw`1?>\s*${FILE}(?:\s+2>\s*${FILE})?|2>\s*${FILE}(?:\s+1?>\s*${FILE})?`;
/** What may stand between the words of a command and the next one. */
const OUTPUT_TO = new RegExp(String.raw`^[^\S\n]*(${BOTH})?(?:${EACH})?[^\S\n]*(?=$|[;|)\n]|&&)`), PIPE = /^\|(?!\|)\s*/;
/** What surely reads the output of the program to its end: `| head -3` and `| grep -q ready` end the program with them. */
const READS_ALL = /^(?:[ef]?grep(?!.*\s-(?:\w*[qmlL]|-))|tail(?!.*\s-(?:\w*[fF]|-))|jq(?!.*(?:\s-(?:\w*n|-)|\binputs?\b|\bhalt))|wc|sort|uniq|cut|tr|cat)(?=\s|$)/s;
/** A line added to a log of the test before, or time for a child of the program: the next test would see another state than alone. */
const NOT_BESIDE_OTHERS = />>|\bsleep\b/;
/** What another shell says otherwise: its number, the time since it began. */
const OF_THIS_SHELL = /\$\{?(?:[$!_]|(?:SECONDS|RANDOM|SRANDOM|PPID|BASHPID|EPOCH\w*)\b)/;
/** A file by its name, as the command tool finds it. (Not a call: JSON.parse(...).) */
const NAMED = /(?<![\w./@+$}~-])[\w./@+-]*[\w@+-]\.\w+(?![\w(])/g;
/** A name the pattern above cannot give whole: with other letters than ASCII, or with a blank. */
const NAMED_OTHERWISE = /[^\x00-\x7f][\w-]*\.\w|\/[\w.-]*[^\x00-\x7f]|['"][^'"/]*\/[^'"/]* [^'"]*\.\w+['"]/;
/** The command tool looks at the first 20 names of a command, and the start has some of its own. */
const MOST_NAMED = 10;

/** Where the command that begins at `from` ends: at the first operator outside of quotes. Undefined: that is not known. */
function endOf(command: string, from: number): number | undefined {
	for (let i = from; i < command.length; i++) {
		const c = command[i];
		if (c === '\\') {
			i++;
		} else if (c === '\'' || c === '"') {
			const end = command.indexOf(c, i + 1);
			if (end < 0 || (c === '"' && /[\\`]|\$\(/.test(command.slice(i, end)))) {
				return undefined;
			}
			i = end;
		} else if (/[;&|<>)\n]/.test(c)) {
			// (the 2 of `2>&1`)
			return c === '<' || c === '>' ? i - (/\s\d$/.exec(command.slice(from, i)) ? 1 : 0) : i;
		} else if (c === '`' || c === '(' || c === '#') {
			return undefined;
		}
	}
	return command.length;
}

/** The start of a test, when others can share it. */
export function startOf(command: string): ISharedStart | undefined {
	// (a text for the program, a program in the background, output as a file: not looked at any further)
	if (/<<|[<>]\(|(?<![&>])&(?![&>\d])/.test(command) || OF_THIS_SHELL.test(command)) {
		return undefined;
	}
	let from = 0;
	for (let m = BEFORE.exec(command); m; m = BEFORE.exec(command.slice(from))) {
		from += m[0].length;
	}
	const at = from + KEPT_IN.exec(command.slice(from))![0].length;
	const end = endOf(command, at);
	const program = end === undefined ? '' : command.slice(at, end).trimEnd();
	const behind = command.slice(at + program.length);
	const first = program.replace(/^(?:[A-Za-z_]\w*=\S*\s+)+/, '').split(/\s/)[0];
	if (!first || OF_THE_SHELL.test(first) || BUILT_IN.test(first) || classifyCommand(program).kind !== 'change' || onlyLooks(program) || buildsProgram(command) || !isReadToItsEnd(behind)) {
		return undefined;
	}
	const look = (p: string) => `${command.slice(from, at)}${p}${behind}`;
	const rest = look('true');
	const files = !NOT_BESIDE_OTHERS.test(rest) && onlyLooks(rest) ? filesIn(rest) : undefined;
	return files && { before: command.slice(0, from), program, merged: !!OUTPUT_TO.exec(behind)?.[1], files, look };
}

/** The files a test looks at, by their names. Undefined: it writes something, or the command tool could not find one of them by the name alone. */
function filesIn(rest: string): string[] | undefined {
	if (NAMED_OTHERWISE.test(rest)) {
		return undefined;
	}
	const names = new Set(rest.match(NAMED));
	for (const { path, role, base } of classifyCommand(rest).paths) {
		if (role === 'cd' || base.length || (role === 'write' && !isTemporary(path))) {
			return undefined;
		}
		if (/^[\w./@+-]+$/.test(path)) {
			// (not what jq looks for: `.ok`)
			if (/^(?:\.\.?\/)*[\w@+-]/.test(path) && !path.startsWith('/dev/')) {
				names.add(path);
			}
		} else if (!/[*?$]/.test(path) && /\/[^/]*$|\.\w+$/.test(path)) {
			return undefined;
		}
	}
	return [...names];
}

/** Whether nothing ends the program before it is done, by what stands behind it. */
function isReadToItsEnd(behind: string): boolean {
	for (let at = 0; ;) {
		const to = OUTPUT_TO.exec(behind.slice(at));
		if (!to) {
			return false;
		}
		at += to[0].length;
		const pipe = PIPE.exec(behind.slice(at));
		if (!pipe) {
			return true;
		}
		const from = at + pipe[0].length;
		const end = endOf(behind, from);
		const reader = end === undefined ? undefined : READS_ALL.exec(behind.slice(from, end))?.[0];
		if (end === undefined || !reader) {
			return false;
		}
		// (one that names a file reads that, at once, and not what the program prints. The words for jq look like a path.)
		if (classifyCommand(behind.slice(from, end)).paths.filter(p => p.path !== '-').length > (reader === 'jq' ? 1 : 0)) {
			return false;
		}
		if (/^(?:tail|sort|wc)$/.test(reader)) {
			// (they write nothing before they have it all: who reads them does not matter any more)
			return true;
		}
		at = end;
	}
}

/** The same for all tests that can share a start. */
export function keyOfStart(command: string): string | undefined {
	const start = startOf(command);
	return start && `${start.before.trim()}\n${start.program}${start.merged ? '\n2>&1' : ''}`;
}

/** The program could not be started, or what it printed cannot be kept as the test would get it: nothing to share. */
export const NOT_SHARED = 127;
/** Characters: a pipe holds no more at a time, and what a program does then is not what it does with a file. (Node loses the rest at `process.exit`.) */
const MOST_PRINTED = 64_000;
/** kB: a program that prints without end would fill the disk before its time is over. */
const MOST_KB = 2_000_000;
/** Bytes of each output that the tool gets to see: there it says when a program is missing. */
const SEEN = 3_000;
const PROGRAM = 'anyagent_program';

/** The command that starts the program once for these tests. `name`: of the files in the temporary folder that keep what it prints. Undefined: they look at too many files. */
export function startCommand(starts: readonly ISharedStart[], name: string): string | undefined {
	const { before, program, merged } = starts[0];
	const files = [...new Set(starts.flatMap(s => s.files))];
	if (files.length > MOST_NAMED) {
		return undefined;
	}
	const [out, err] = keptIn(name);
	const show = `tail -c ${SEEN} ${out}; tail -c ${SEEN} ${err} >&2`;
	return [
		// (what is stopped shows what it has, and leaves nothing)
		`${before} { : > ${out} && : > ${err} || exit ${NOT_SHARED}; trap '${show}; rm -f ${out} ${err}' EXIT; ulimit -f ${MOST_KB}`.trim(),
		`${program} > ${out} ${merged ? `2>&1` : `2> ${err}`}; anyagent_c=$?${files.length ? `; true ${files.join(' ')}` : ''}`,
		`[ $(($(wc -c < ${out}) + $(wc -c < ${err}))) -lt ${MOST_PRINTED} ] || anyagent_c=${NOT_SHARED}`,
		`[ $anyagent_c -eq ${NOT_SHARED} ] || { trap - EXIT; ${show}; }; exit $anyagent_c; }`
	].join('\n');
}

/** The command of one test after that, with how the program ended. `isLast`: nobody needs the files any more. */
export function lookCommand({ before, look }: ISharedStart, name: string, exitCode: number, isLast: boolean): string {
	const [out, err] = keptIn(name);
	return `${before} ${PROGRAM}() { cat ${out}; cat ${err} >&2; ${isLast ? `rm -f ${out} ${err}; ` : ''}return ${exitCode}; } && ${look(PROGRAM).trim()}`.trim();
}

/** When no test looks at what was kept. */
export const forgetCommand = (name: string) => `rm -f ${keptIn(name).join(' ')}`;

/** What the shell said of a program that crashed or was ended: "Segmentation fault: 11", "Killed: 9". */
export const crashIn = (output: string) => /: line \d+: +\d+ ([A-Z][a-z]+(?: [a-z]+)*(?:: \d+)?)/.exec(output)?.[1];

/** What such a command printed, in the words of the test. (When the program crashed the shell says so with the whole line.) */
export const inWordsOf = ({ program }: ISharedStart, output: string, name: string) => output.replaceAll(PROGRAM, program).split('\n').filter(l => !l.includes(name)).join('\n');

// (not in $TMPDIR: the test may have set it)
const keptIn = (name: string) => ['out', 'err'].map(x => `/tmp/${name}.${x}`);
