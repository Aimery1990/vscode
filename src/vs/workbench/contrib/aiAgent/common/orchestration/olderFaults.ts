/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { escapeRegExpCharacters } from '../../../../../base/common/strings.js';
import type { IKnownProblem, IOtherProblem } from '../otherProblems.js';
import { buildsProgram } from './builtProgram.js';
import type { ILookCall } from './evidence.js';
import type { IJob } from './jobModel.js';
import { neededBefore } from './lookCalls.js';
import { roleJsonIn } from './roleJson.js';
import { cutMiddle, oneLine, said, saidObjects } from './textParts.js';

/*
 * AI-114: the corrections put right what the request asks for and what this work broke, nothing else. A fault that was there
 * before the work, and that no words of the request name, is written down for the user (CI-313 makes a ticket of it). What
 * came out of the files from before the work decides: without that it counts as broken by this work, and is put right.
 */

const NOT_REPAIRED = 'Not repaired: it was wrong before this work too, and the request does not name it';
/** Why the case is not counted. The title goes into the final answer. */
export const olderWhy = (title: string) => `${NOT_REPAIRED}. ${title}`;
/** The titles of what was found and left as it was. */
export const olderIn = (job: IJob): string[] => [...new Set(job.tasks.flatMap(t => t.steps).flatMap(s => s.cases).flatMap(c => c.out?.why.startsWith(NOT_REPAIRED) ? [c.out.why.slice(NOT_REPAIRED.length + 2)] : []))];

/** The longest a command may take that AnyAgent runs on the old files by itself: one, one that shows a case of the list, and all of them together. */
export const OLD_RUN_MS = { one: 60_000, listed: 10_000, all: 120_000 };
const MAKES_COPY = /\bgit\b[^\n|;&]*\b(?:archive|worktree|show|checkout|clone|stash|restore)\b|\b(?:cp|rsync|ditto)\b/;
/** Whether the same command on the old files tells what came out before: it runs the files of the project itself, none it has copied, built or written. */
export function tellsOfOld(call: ILookCall, calls: readonly ILookCall[]): boolean {
	return call.isCommand && call.runs && !call.failed && !call.from && !call.fromToo && call.ms <= OLD_RUN_MS.one && ![call, ...neededBefore(call, calls)].some(c => MAKES_COPY.test(c.what) || buildsProgram(c.what));
}

/** What stands before a text that a command prints by itself. */
const PRINTS_IT = /(?:\b(?:echo|printf|print)|\.(?:log|error|write))[\s(]*(?:-[neE]+\s+)*\\?["'`]?$/;
/**
 * AI-134: the line stands in the command, as a text that it prints itself: then it comes out of any files where the command
 * gets that far. (Seen in a real run: "! grep -q <a name> file && printf 'case 15.1: ...'". The old files do not have the
 * name either, so three faults of new code counted as older, and nobody put them right.)
 */
export function printsItself(command: string, line: string): boolean {
	const [all, own] = [flat(command), flat(line)];
	return !!own && all.split(own).slice(0, -1).some((_, i, parts) => PRINTS_IT.test(parts.slice(0, i + 1).join(own)));
}

const CODE_FILE = /\.[cm]?[jt]sx?$/;
/** AI-134: the command uses a file that this work has made, or what was built from it: on the old files it says nothing. `made`: their paths. */
export function usesNewFile(command: string, made: readonly string[]): boolean {
	return made.some(path => {
		const [name, folder] = path.split(/[\\/]/).reverse();
		const isCode = CODE_FILE.test(name);
		const file = `${escapeRegExpCharacters(isCode ? name.replace(CODE_FILE, '') : name)}${isCode ? '\\.[cm]?[jt]sx?' : ''}(?![\\w-])`;
		// (without its folder, or with the same: another folder can have a file of this name that was there before)
		return new RegExp(`(?:^|[^\\w./-])(?:\\./)?${file}${folder ? `|(?:^|[^\\w-])${escapeRegExpCharacters(folder)}/${file}` : ''}`).test(command);
	});
}

/** A fault, and what came out in the same situation on the files from before the work. */
export interface IMaybeOlder {
	readonly id: string;
	readonly what: string;
	/** The line that shows it now. */
	readonly seen: string;
	readonly command: string;
	readonly now: string;
	readonly old: string;
	/** It is a case of the list: what it says. */
	readonly of?: string;
	/** AnyAgent did not run it there: whoever tried the work says that this came out of the old files. */
	readonly isSaid?: boolean;
	/** The work has changed no file: there are no others that it could run on. */
	readonly isSame?: boolean;
}

export const OLDER_PROMPT = `Somebody tried a finished work and found things that are wrong. Only what the request asks for and what this work has broken is put right now. What was wrong before already is written down for later. You read the request first. Then you read of each thing what is wrong, the command that showed it, what it printed on the files from before the work, and what it prints now. Say of each which of these it is:
- "asked": the request itself names it: this fault, this situation, this value. Copy these words. A sentence that is said of everything ("it always works", "the tests run with ...") names none.
- "broken": before the work it was right there, or something else came out there, or the thing did not exist yet, or what was printed before does not tell (an error of the command, nothing, a command that did not use the files of the project).
- "older": the very same fault came out before the work as well, and no words of the request name it. Copy the line that was printed before the work and shows it.
Go in this order, the first that fits counts. When you are not sure, it is "broken": then it is put right, and nothing is lost.
For each that is "older", write also for somebody who was not there: "title" (one short sentence: what goes wrong, and when), and "how" (how to see it: what to do or to run, and what comes out). When it is the same fault as one of the known problems, give its ticket as "same". When a thing is the same fault as one before it in this list, give the number of that one as "like".
Reply with JSON only: {"things":[{"n":1,"is":"asked","words":"<of the request>"},{"n":2,"is":"broken"},{"n":3,"is":"older","line":"<copied exactly>","title":"...","how":"...","same":"<ticket, or leave it out>","like":<number, or leave it out>}]}. In a text write ' for a quotation mark.`;

/** So many commands of the work are named. */
const NAMED_COMMANDS = 40;
/** `ran`: what the work ran and did, when it has changed no file. */
export function olderText(things: readonly IMaybeOlder[], known: readonly IKnownProblem[], language?: string, ran: readonly string[] = []): string {
	return [
		things.some(t => t.isSame) ? `THE WORK HAS CHANGED NO FILE, as far as AnyAgent sees. So these are still the files from before the work, and what comes out now came out before as well, unless something the work ran has changed it (data, a service, files in another place). When that can be, it is "broken". What the work ran and did, beside reading:\n${ran.slice(-NAMED_COMMANDS).map(r => `- ${oneLine(r, 300)}`).join('\n') || '(nothing)'}` : '',
		`THE THINGS\n${things.map((t, i) => `${i + 1}. What is wrong: ${oneLine(t.what, 900)}${t.of ? `\n   It was tried for this case: ${oneLine(t.of, 400)}` : ''}\n   The line that shows it now: ${oneLine(t.seen, 400)}\n   The command:\n${cutMiddle(t.command, 1500)}\n   ${t.isSame ? 'What it prints, on files the work has not changed' : t.isSaid ? 'What came out of the old files, as the one who tried it says (look at the command whether it ran them)' : 'What it printed on the files from before the work'}:\n${cutMiddle(t.old.trim(), 3000) || '(nothing)'}${t.isSame ? '' : `\n   What it prints now:\n${cutMiddle(t.now.trim(), 3000) || '(nothing)'}`}`).join('\n\n')}`,
		known.length ? `KNOWN PROBLEMS\n${known.map(k => `- ${k.ticket}: ${oneLine(k.title, 200)}. ${oneLine(k.what, 300)}`).join('\n')}` : '',
		language ? `Write "title" and "how" in ${language}: the user reads them.` : ''
	].filter(x => x).join('\n\n');
}

const flat = (t: string) => t.replace(/\s+/g, ' ').trim();
/** Whether this line was printed there. */
export const standsIn = (text: string, line: string) => !!flat(line) && flat(text).includes(flat(line));

/** How long something took is another number in every run. */
const timeless = (t: string) => flat(t.replace(/\(?\b\d+(?:\.\d+)?\s?m?s\b\)?/g, ''));
/**
 * A case of the list is wrong: whether the files from before the work printed the very line that shows it. Only then somebody is
 * asked whether this work has anything to do with it. (Seen in real runs: a test failed before the work and after it, and that
 * was counted against "every test that passed before still passes".) `isProof`: the command ends with 0 when the case is right.
 */
export function cameOutBefore(quote: string, old: string, isProof: boolean): boolean {
	if (isProof && /^exit_code: 0\b/.test(old)) {
		return false;
	}
	const [had, lines] = [timeless(old), quote.split('\n').map(timeless).filter(l => /[\p{L}\d]{2}/u.test(l) && !/^exit_code\b/.test(l))];
	return lines.length === 1 ? had.includes(lines[0]) : lines.some(l => old.split('\n').some(o => timeless(o) === l));
}

/** Those that were there before the work, by their numbers. Undefined: the reply cannot be read. */
export function readOlder(reply: string, things: readonly IMaybeOlder[], known: readonly IKnownProblem[]): ReadonlyMap<string, Pick<IOtherProblem, 'title' | 'howToSee' | 'sameAs'> & { /** The id of one before it: it is the same fault. */ readonly like?: string }> | undefined {
	const json = roleJsonIn(reply);
	if (json?.things === undefined) {
		return undefined;
	}
	return new Map(saidObjects(json.things, 'n').flatMap(o => {
		const thing = things[Number(/\d+/.exec(said(o.n))?.[0]) - 1];
		const title = flat(said(o.title));
		// (the line has to stand there, and has to be a result: else it is only his word)
		if (!thing || said(o.is).trim().toLowerCase() !== 'older' || !standsIn(thing.old, said(o.line)) || !thing.isSame && printsItself(thing.command, said(o.line))) {
			return [];
		}
		const like = things[Number(/\d+/.exec(said(o.like))?.[0]) - 1];
		const ticket = known.find(k => k.ticket === said(o.same).trim())?.ticket;
		return [[thing.id, { title: title || oneLine(thing.what, 160), howToSee: said(o.how).trim() || thing.command, ...(ticket ? { sameAs: ticket } : {}), ...(like && like !== thing ? { like: like.id } : {}) }] as const];
	}));
}

/** What the look is asked for, once: AnyAgent cannot run these on the old files by itself. */
export const beforeToo = (faults: readonly { readonly id: string; readonly what: string }[]) => faults.length ? `No case of your list is about these faults:\n${faults.map(f => `- ${f.id} ("${oneLine(f.what, 160)}")`).join('\n')}\nWhat was wrong before the work already, and was not asked for, is not put right now. So show for each what came out in the same situation before the work. Run what showed it on the old files too, once for all of them: with "before": true, or on a copy of the old files. When a call of yours has shown it already, take that one. Then give each of them again in "wrong", with "before":{"call":9,"quote":"<the line that came out of the old files, copied exactly>"} beside the rest. When it cannot run there, leave "before" out.` : '';
