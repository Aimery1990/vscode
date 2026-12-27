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
	/** What reads the output may end the program before it is done (`| grep -q ready`): one that never ends by itself is no fault then. */
	readonly early: boolean;
	/** The test without `before`, with this in the place of the program. */
	readonly look: (program: string) => string;
}

/** "cd /p &&", "A=1;", "export A=1 &&", "set -o pipefail;": they change nothing but the shell. */
const BEFORE = /^\s*(?:cd\s+(?:"[^"$`\\]+"|'[^']+'|[\w./~@+-]+)|(?:export\s+)?[A-Za-z_]\w*=(?:"[^"$`\\]*"|'[^']*'|[\w./:@+,-]*)|set\s+-o\s+pipefail)\s*(?:&&|;|\n)/;
/** `out=$(program ...`: its output is kept in a variable. */
const KEPT_IN = /^\s*(?:[A-Za-z_]\w*="?\$\(\s*)?/;
/** Words of the shell, which begin more than one command. */
const OF_THE_SHELL = /^(?:for|while|until|if|case|select|function|time|exec|eval|source|\.|!|\[\[?|[({].*)$/;
/** What may stand between the words of the program and the next command: where its output goes. (No input, no more words, no folder that may not be there.) */
const OUTPUT_TO = /^(?:[^\S\n]*(?:[12]?>|&>)[^\S\n]*(?:&[12]|\/dev\/null|(?:\/private)?\/tmp\/[\w.-]+))*[^\S\n]*(?:$|[;|)\n]|&&)/;
const MERGED = /^\s*(?:2>\s*&1(?!\s*>)|>\s*[\w./-]+\s+2>\s*&1|&>)/;
/** They read a few lines and end, and the program with them. */
const PIPED = '^[^\\n;|)]*\\|(?!\\|)(?:\\s*[ef]?grep\\b[^|;]*\\|(?!\\|))*\\s*';
const FEW_LINES = new RegExp(`${PIPED}(?:head\\b|sed\\b[^|]*[\\d;'"{/ ]q\\b|awk\\b[^|]*\\bexit\\b)`), FIRST_MATCH = new RegExp(`${PIPED}[ef]?grep\\s+(?:-\\S+\\s+)*-(?:\\w*[qm]|-quiet|-silent|-max-count)`);
/** A line added to a log of the test before, or time for a child of the program: the next test would see another state than alone. */
const NOT_BESIDE_OTHERS = />>|\bsleep\b/;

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
	if (/<<|[<>]\(|(?<![&>])&(?![&>\d])/.test(command)) {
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
	if (!first || OF_THE_SHELL.test(first) || classifyCommand(program).kind !== 'change' || onlyLooks(program) || buildsProgram(command) || !OUTPUT_TO.test(behind) || FEW_LINES.test(behind)) {
		return undefined;
	}
	const look = (p: string) => `${command.slice(from, at)}${p}${behind}`;
	const rest = look('true');
	return !NOT_BESIDE_OTHERS.test(rest) && onlyLooks(rest) && classifyCommand(rest).paths.every(p => p.role !== 'write' || isTemporary(p.path))
		? { before: command.slice(0, from), program, merged: MERGED.test(behind), early: FIRST_MATCH.test(behind), look } : undefined;
}

/** The same for all tests that can share a start. */
export function keyOfStart(command: string): string | undefined {
	const start = startOf(command);
	return start && `${start.before.trim()}\n${start.program}${start.merged ? '\n2>&1' : ''}`;
}

/** The program could not be started, or printed more than is kept: nothing to share. */
export const NOT_SHARED = 127;
/** kB: a program that prints without end would fill the disk before its time is over. */
const MOST_KB = 2_000_000;
/** Bytes of each output that the tool gets to see: there it says when a program is missing. */
const SEEN = 3_000;
const PROGRAM = 'anyagent_program';

/** The command that starts the program once. `name`: of the files in the temporary folder that keep what it prints. */
export function startCommand({ before, program, merged }: ISharedStart, name: string): string {
	const [out, err] = keptIn(name);
	const show = `tail -c ${SEEN} ${out}; tail -c ${SEEN} ${err} >&2`;
	return [
		// (what is stopped shows what it has, and leaves nothing)
		`${before} { trap '${show}; rm -f ${out} ${err}' EXIT; ulimit -f ${MOST_KB}`.trim(),
		`${program} > ${out} ${merged ? `2>&1; anyagent_c=$?; : > ${err}` : `2> ${err}; anyagent_c=$?`}`,
		`[ $(($(wc -c < ${out}) / 1000 + $(wc -c < ${err}) / 1000)) -lt ${MOST_KB} ] || anyagent_c=${NOT_SHARED}`,
		`[ $anyagent_c -eq ${NOT_SHARED} ] || { trap - EXIT; ${show}; }; exit $anyagent_c; }`
	].join('\n');
}

/** The command of one test after that, with how the program ended. `isLast`: nobody needs the files any more. */
export function lookCommand({ before, look }: ISharedStart, name: string, exitCode: number, isLast: boolean): string {
	const [out, err] = keptIn(name);
	return `${before} ${PROGRAM}() { cat ${out}; cat ${err} >&2; ${isLast ? `rm -f ${out} ${err}; ` : ''}return ${exitCode}; } && ${look(PROGRAM).trim()}`.trim();
}

/** What the shell said of a program that crashed or was ended: "Segmentation fault: 11", "Killed: 9". */
export const crashIn = (output: string) => /: line \d+: +\d+ ([A-Z][a-z]+(?: [a-z]+)*(?:: \d+)?)/.exec(output)?.[1];

/** What such a command printed, in the words of the test. (When the program crashed the shell says so with the whole line.) */
export const inWordsOf = ({ program }: ISharedStart, output: string, name: string) => output.replaceAll(PROGRAM, program).split('\n').filter(l => !l.includes(name)).join('\n');

const keptIn = (name: string) => ['out', 'err'].map(x => `"\${TMPDIR:-/tmp}/${name}.${x}"`);
