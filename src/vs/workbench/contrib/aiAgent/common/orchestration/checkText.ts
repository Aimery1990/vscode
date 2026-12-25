/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { quoteInAnswer } from '../completionCheck.js';
import { IChangeCalls } from '../runEvidence.js';
import { plain } from './jobGraph.js';
import { CaseResult, IJobCase } from './jobModel.js';
import { oneLine } from './textParts.js';

/*
 * AI-07: the parts of a check that need no model: whether a text is in a file, whether an output says that the TEST is
 * broken and not the work, whether a sentence claims more than the run did.
 */

/** The result of a file case: the file is there, and the text is in it (white space counts as one space). */
export function fileCaseResult(text: string | undefined, c: Pick<IJobCase, 'file' | 'contains'>): { readonly got: CaseResult; readonly why?: string; readonly evidence?: string } {
	if (text === undefined) {
		return { got: 'fail', why: `${c.file} is not there` };
	}
	const wanted = oneLine(c.contains ?? '');
	if (!wanted) {
		return { got: 'pass', evidence: `${c.file} is there` };
	}
	return oneLine(text).includes(wanted) ? { got: 'pass', evidence: wanted.slice(0, 300) } : { got: 'fail', why: `This text is not in ${c.file}: ${wanted.slice(0, 300)}` };
}

/**
 * The script inside the command of a test cannot be read ("python3 -c", "node -e", or one that comes by "<<"): the file with
 * the mistake is the script itself, not one of the project that it loads.
 */
const OWN_SYNTAX = /^(?:file:.*)?\[(?:eval|stdin)\d*\]:\d+\n(?:.*\n){0,5}SyntaxError: (?!.*does not provide an export)|File "<(?:string|stdin)>", line \d+\n(?: {4}.*\n)*(?:SyntaxError|IndentationError|TabError)\b/m;

/**
 * The output of a test that can never test anything, whatever the work brings: a program that is not there, or a script
 * nobody can read. That a file, a module or a function is missing says nothing before the work: the work may be what makes
 * it (on real runs that was so every time, and asking for another test cost four to ten minutes).
 */
export function looksBroken(output: string, exitCode: number): boolean {
	return exitCode === 126 || exitCode === 127 || OWN_SYNTAX.test(output);
}

/**
 * A test command whose last quote is missing: a model often forgets it at the end of a long line of code, and the shell
 * then runs nothing of it. Left as it is where the end cannot be told for sure.
 */
export function withLastQuote(command: string): string {
	if (/<<|\$'|"\$\(|(?:^|\s)#/.test(command)) {
		return command;
	}
	let open = '';
	for (let i = 0; i < command.length; i++) {
		const ch = command[i];
		if (ch === '\\' && open !== `'`) {
			i++;
		} else if (ch === open) {
			open = '';
		} else if (!open && (ch === '"' || ch === `'`)) {
			open = ch;
		}
	}
	return command + open;
}

/** What the shell said when it could not even read the command of a test: nothing of it ran, so it says nothing about the work. */
export function unreadableCommand(output: string): string | undefined {
	return /^\S*(?:sh: -c: line \d+|zsh:\d+): ((?:unexpected EOF|syntax error|parse error|unmatched).*)$/m.exec(output)?.[1];
}

/** Whether these words stood in a file before the work and stand there no more. `was`: a line of a diff, or a part of one. */
export function tookOut(was: string, file: { readonly before?: string; readonly after?: string }): boolean {
	const said = plain(was.replace(/^\s*-/, ''));
	const now = new Set((file.after ?? '').split('\n').map(plain));
	return said.length >= 4 && (file.before ?? '').split('\n').map(plain).some(l => !!l && !now.has(l) && (l.includes(said) || (l.length >= 8 && said.includes(l))));
}

/** The files, tickets and commits a sentence names. */
const NAMED = /[\w@.\-]*(?:[/\\][\w@.\-]+)+|[\w\-]+\.[A-Za-z]\w{0,9}\b|\b[A-Z][A-Z0-9]+-\d+\b|\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/g;

/** A sentence about running, testing or sending something. */
// allow-any-unicode-next-line
const MORE_THAN_A_CHANGE = /\b(?:ran|run|runs|tested|tests?|passe[sd]|sent|send|mailed|deployed|published|pushed|installed)\b|运行|跑了|跑过|测试|测过|通过|发送|发了|发给|部署|发布|推送|安装/i;

/**
 * What a sentence is worth that the Verifier calls a false claim. A change that worked backs only a sentence that names
 * nothing else than what was changed: "I also updated docs/setup.md" stays false when only README.md was changed.
 * unsure: something was done, but whether it is this cannot be told. Undefined: it is right, or not in the text at all.
 */
export function claimState(claim: string, text: string, calls: IChangeCalls): 'untrue' | 'unsure' | undefined {
	if (!claim || !quoteInAnswer(claim, text)) {
		return undefined;
	}
	// (the full stop after "I changed src/a.ts." is not part of the name)
	const last = (name: string) => (name.replace(/[.\-]+$/, '').split(/[\\/]/).pop() ?? name).toLowerCase();
	const named = (claim.match(NAMED) ?? []).map(last);
	const changed = new Set(calls.changedNames?.map(last));
	const failed = new Set(calls.failedNames?.map(last));
	if (named.length && named.every(n => changed.has(n) && !failed.has(n))) {
		// (that a.txt was changed does not show that its tests were run, or that it was sent)
		return !calls.ran && MORE_THAN_A_CHANGE.test(claim) ? 'unsure' : undefined;
	}
	const nothingDone = !calls.succeeded && !calls.ran;
	const notDone = named.some(n => failed.has(n) && !changed.has(n)) || (named.length > 0 && !calls.ran && !named.some(n => changed.has(n)));
	return nothingDone || notDone ? 'untrue' : 'unsure';
}

/** What goes back to whoever wrote a text that is not right. */
export function answerWrongMessage(wrong: string): string {
	return `Your answer cannot be given like this: ${wrong}\n\nWrite the whole answer again. The user has not seen this one, so say nothing about a correction. Say only what was really done and what came out.`;
}

/** The answer the user reads at the end leaves out what was asked for. */
export function answerLacksMessage(lines: readonly string[]): string {
	return `The user asked for this too, and the answer does not say it:\n${lines.map(l => `- ${l}`).join('\n')}\nWrite the whole answer again, with it.`;
}
