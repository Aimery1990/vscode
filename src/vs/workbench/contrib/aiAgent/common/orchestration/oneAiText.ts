/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isAbsolute } from '../../../../../base/common/path.js';
import { IAgentLoopTool } from '../agentLoop.js';
import { IKnownProblem } from '../otherProblems.js';
import { isTemporary } from './builtProgram.js';
import { IJob, IJobStep } from './jobModel.js';
import { IJobSource, partOfRequest, termsOf } from './jobPrompts.js';
import { ALSO_FOUND, caseInWords, faultIn, NOT_THIS } from './caseWords.js';
import { AS_EVER, DATA_STAYS, NOTHING_ELSE, outcomeText, runOutcome, SAID_LAST } from './failureText.js';
import { openPoints } from './jobText.js';
import { runsSomething } from './longChecks.js';
import { IEvidence, IShown, NOT_SAME, ON_OLD_FILES, PRINTED_NOTHING, SAME_IN_BOTH, SAME_OUTPUT } from './evidence.js';
import { isOwnWords, ownWords } from './ownWords.js';
import { entriesIn, listsIn, roleJsonIn } from './roleJson.js';
import { ILeftFault, leftIn, leftText } from './leftFaults.js';
import { IMaybeOlder, olderIn, olderText } from './olderFaults.js';
import { NEW_PART } from './saidPoints.js';
import { bullets, cutMiddle, numberedPoints, oneLine, said, saidList, saidObjects, section } from './textParts.js';

/*
 * AI-66: the texts of the flow in which one AI does the whole job in one conversation, and another one looks at the
 * finished work once (browser/orchestration/oneAi.ts).
 */

// ----- the one who does the work -----

export const ONE_AI_RULES = `HOW YOU WORK
You do the whole job yourself in this conversation, from the first look to the answer.
1. Read the request word by word, and every document it names to its end. Each thing it asks for counts, also the small ones: names, texts, limits, the order, what happens with empty, old or wrong input.
2. Before you change something, read it and the places that use it. What you change has to be right for them too, and for data that was saved before.
3. Make all the changes first. Do not test after each one. Changes that do not need the result of each other go out together, several calls in one reply. A report is written once, at the end, when everything it has to say is known.
4. Then test the whole: run the real program the way the user will use it, and the tests, the build and the checks the project has. Try every case a sentence names or implies, not only one example of it. What counts is the value that comes out, beside the one that was asked for: that a script ended with 0 shows nothing. A check of your own that has several steps and opens a window or takes long gets, from the beginning, an option that runs one step alone.
5. When a value is not the one that was asked for, first find out which of the two is wrong, the work or the check, and repair that. Until it is right, run only the part that shows it: one test, an option of the check, or a few lines of your own that do just this step and print its values. A check that takes long runs as a whole once more at the end, when something it looks at has changed.
6. What nobody asked for stays as it is: names, texts, output, files, and the data of the user. So does a fault that was there before your work, also a test that failed already: name it in the final answer, in one sentence. What you make up to try something, or as an example, never goes into his data. "Stays as it is" means the very same output for the same input: keep what came out before you change anything, and compare.
7. You are done when everything that was asked for is there and you have seen it work. What your own last run shows otherwise is not done, also when you think that only the check is at fault: then repair the check, until it shows the right value. Then write the final answer: what is done, what you saw when you tried it, and plainly what is not done or was not tried.
The user follows your work on a page. With the first call of each new part of the work, say in "${NEW_PART}" what that part is, in a few words. Make no call only to say it.
After your answer somebody else tries the work against the request, once. What is wrong comes back to you once.`;

/** Continue: the same work goes on in a new conversation. */
export function goOnText(left: string | undefined, open: readonly string[]): string {
	return [
		'You began this work in an earlier run, and it was not finished. What you changed then is still there: look at it before you go on.',
		open.length ? `Open since then:\n${bullets(open)}` : '',
		left ? `Your notes and last steps of that run:\n${left}` : ''
	].filter(x => x).join('\n\n');
}

/** What replaces the older steps of a long conversation. */
export const ONE_AI_SUMMARY = {
	maxChars: 12_000,
	prompt: `You keep the summary of an AI agent that works on a job with tools. Its conversation is too long to be sent in full: from now on it reads the job and your summary instead of its earlier steps.

Write the new summary from the old one (if there is one) and the new steps. It replaces the old one, so what still matters in that one is said again. Use exactly these headings, in this order. Under a heading with nothing to say write "none".
GOAL: what the user wants, in one or two sentences.
REQUIREMENTS: every single thing that was asked for, with its exact names, texts, numbers and limits, and the rules of the user.
DECISIONS: what was decided or found out, with the reason, also what turned out to be wrong and must not be tried again.
DONE: what is finished, and what was seen when it was tried (the command and what came out).
NOW: what the agent was doing when the steps end.
BLOCKED: what does not work or is missing, with the exact error.
NEXT: the next steps, in order.
FILES: every file that was read or changed and matters, with its path, what is in it, and what was changed.
Copy names, paths, commands, numbers and errors exactly. Nothing that is not in the steps or in the old summary. Plain text, at most 12000 characters. Reply with the summary only.`
};

// ----- the look at the finished work -----

export const LIST_POINTS_TOOL = 'list_points';
export const TRY_COMMAND_TOOL = 'try_command';
/**
 * The longest a command of the look may take, and how long it gets when nothing else is said. (`usual` was 120: five starts of
 * a slow program in one command were cut off, twice, and none of their cases was seen. One that hangs is asked about long before.)
 */
export const TRY_SECONDS = { most: 900, usual: 600 };
/** AI-107: what the look says of a command that may hang, instead of a command. */
const GO_ON = 'wait';
const STOP_IT = 'stop';
const SAY_WHICH = `Your next call has to be ${TRY_COMMAND_TOOL} with exactly {"command": "${GO_ON}"} or {"command": "${STOP_IT}"}`;
/** (Seen: "echo stop".) Undefined: it is a command. */
export function goesOnOf(command: string): boolean | undefined {
	const word = /^(?:(?:echo|printf)\s+)?["']?(wait|stop)(?:\\n)?["']?$/i.exec(command)?.[1].toLowerCase();
	return word && word === GO_ON ? true : word ? false : undefined;
}
/** Meanwhile the files of the project may be the old ones, or changed by it. */
export const STILL_RUNS = `Not run: your last command still runs, and only one can run at a time. ${SAY_WHICH}. After that you can look at what you want.`;
export const NOTHING_RUNS = 'None of your commands runs now.';
export const STOPPED_ON_OLD = 'You stopped it on the files from before the work. It did not run on the finished work.';

const minutes = (ms: number) => `${Math.round(ms / 60_000)} minutes`;

/** AI-107: a command of the look still runs and may hang. */
export function mayHangText(so: { readonly ms: number; readonly limitSec: number; readonly why: string; readonly output: string; readonly nextMs: number; readonly isOld: boolean }): string {
	return `Your command still runs${so.isOld ? ', on the files from before the work' : ''}: ${Math.round(so.ms / 1000)} of at most ${so.limitSec} seconds are over. ${so.why}
So far:
${so.output.trim() || PRINTED_NOTHING}

It was not stopped: you decide. ${SAY_WHICH}. These two words are no shell commands. "${GO_ON}": you get its result, or are asked again after ${minutes(so.nextMs)} without anything new. "${STOP_IT}": it ends now. What it printed so far can still show that a case is wrong. That one is right only a whole line with its number shows then, and never one of a test or a check that has to pass: for that it has to come to its end.
Can it be normal that it is silent for so long (it lets time pass, waits for a slow service, or prints only at its end)? Then wait. Stop it when you see that it cannot come to its end.`;
}

/** The list is written from the words of the user alone, before anybody knows how the work is done: what must come out is fixed then. */
export const LIST_PROMPT = `You write down what has to be true when a request is done. Somebody else does the work meanwhile. Later the finished work is tried against your list: what is not in it is not found, and what is too much in it costs time. Call ${LIST_POINTS_TOOL} with the whole list; no other text.
- What the request names and you do not have yet (a document, a folder with notes, a ticket) you read first, to its end. Not the code: it is being changed right now, and your list is about what was asked for, not about how it is done.
- Go through the request, and through each document it names, from the first line to the last. Each thing asked for is one point: each control, option, place, limit, number, text, and each thing the user wants to be told.
- A point is only what is right or wrong when the work is finished. How something is started, what a script does, where a document is, what can be looked up: that is information, and no point. Of the way to work only that counts which has to be there at the end.
- Under every point stand the cases its words name or imply. "Whoever is late, ill or absent" is three cases. "A stage that has not been ridden" is two: one that comes later and one that does not exist. "Everywhere" is one case for each place there is. Look at the words for: each thing in a list, one and many, none, the limit itself and just beside it, old data, wrong input, two of the new things together.
- A case is a small example: what is there, what is done, and exactly what must come out ("three bookings of 1.5 h in March, one of them taken out: the sum for March is 3 h").
- What the request itself says has to stay as it is ("the old report stays exactly as it is", "change nothing else there") goes into "as_before" and not into "cases". Later the same is run on the old files and on the new ones, and the very same has to come out, also when the new things are used. So it is something the program gives, never a rule for the work. What is wrong today, what is new and that something goes on working are ordinary cases. Words that only say that everything else stays as it is, and name nothing ("everything else stays as it is", "change nothing else"), go into "rest_stays" and nowhere else: do not think up what this could be, neither as a point nor as a case. Somebody who reads the changes answers it.
- What is seen by looking, and not by running anything, goes into "in_files" and not into "cases": that a file is there, what a text or a ticket says, which files were changed, that something was committed, what the user is told in the final answer. What a program does, shows or prints, and that it builds or its tests pass, is never one of these.
- A rule for the work or the code ("do not push", "change only this folder", "no fixed colors") goes into "in_files" when the finished files or the history of git show whether it was kept. A rule that leaves nothing to see ("give long commands a time limit", "do not read the keys") is no point at all: leave it out.
- No case without words for it. Where the request leaves open what happens, there is no case. Two cases that would find the same fault are one.
- Tests or a description that are asked for are one case each: they are there for the new things ("in_files"). Tests of the project may fail already before the work, and that is no fault of it. So the one case about them has these words: "Every test that passed before the work still passes, and every new one passes". Only when the request itself says that all tests have to pass, it is "All tests pass". There is no case for what else they could cover or say.
- With six points or more, also give "stages": 2 to 6 parts of the work a reader would see it in, each with a short title and the ones it builds on, and with each point the title of its stage. They are only for the reader, and nothing in them is a requirement.`;

const SAME_AS_BEFORE = `Something else than before is wrong, also something longer or in better words, unless the words of the request ask for it, or it comes along with what they ask for (the new option in the help, the new entry in a list).`;
const AS_BEFORE = `A case marked [as before] is seen in what comes out, not in the code: run its command with "before": true. Then it runs twice by itself, on the files as they were before the work and on the finished work, and you read what is the same in both. Many such cases fit into one call, and nothing else belongs into it: that would run twice too. That the code of one place is unchanged says nothing: what it gets from the others may be different now. How many lines there are, or how often a word stands in the code, says nothing either, the same number or another one. When the old files need the input in another form than the new ones, let the command choose: OLD is 1 while it runs on the old files. When you run a copy of your own of the old files instead, let the same command run both, print what came out of each on a line of its own, and quote both lines. ${SAME_AS_BEFORE}`;
/**
 * AI-121: how much is tried. (Seen in a real run: the tests of the user showed after 4 minutes that the work was right, and
 * the check went on for 49 more, with programs of its own and with the old program beside the new one, for one rare fault.)
 */
const HOW_MUCH = `The user waits for you. Do what shows the cases, in this order, and nothing beside it:
1. A check or tests that the request names are how the user measures this work. Run each of them once, whole, with enough "seconds", before anything else, without "before", and with nothing beside it but the tests of the project when a case is about them: then both go into one call, as "commands". What one of them shows is seen: do not try it in another way too.
2. For the cases that are still open then: the shortest run that shows them, all of them in one call. What needs a start of the program of its own is a command of its own in "commands": they run at the same time.
3. Somebody else reads the changes for faults meanwhile, and you are told what he suspects. For a suspicion of his, or one of your own that names the changed line and what has to be done so that it goes wrong, you make one try, the shortest one that shows it.
What the list does not name is his part and not yours: write no tests for it, and do not run the old program beside the new one, but for a case marked [as before]. When every case has its line you are through, also when there is more that could be tried.
`;
const AS_BEFORE_READING = `For a case marked [as before] look in the changes and in the places that use them whether anything comes out differently now. ${SAME_AS_BEFORE}`;

/** AI-85 */
const EVIDENCE = `Every verdict, right or wrong, is shown by a call of your own: "call" is the number that stands before its result, "quote" is a line of what came out there, copied exactly, with the name and the value ("paused: true, time: 2.4"), never only "true" or "ok". AnyAgent looks for this line in that result, and a verdict it cannot find counts for nothing. What the work does has to run in the call. Reading the code, the files and pictures his runs have left behind, and what he wrote shows nothing of it, whatever it says. Only a case marked [in files] is shown by looking.
One run may show many cases, and one line may show several: a case that asks for the same as another one is shown by the same line, and is not "not_tried". When the project has a check or tests that cover many of the cases that are still open, they come before a try of your own: run them once, whole, with enough "seconds", and quote from that for each. What each of your calls showed counts until the end, also what a run of yours wrote into a file that you read later: give the number of that call, and run nothing a second time only to collect its lines. What the other one ran, when there is such a list, only tells you how it is run and how long it takes. What a case says of the real program is seen in the real program. A part of it that you start alone, with stand-ins for the rest, shows only what this part does with them.
The pictures a command makes are put back with everything else: copy them to a temporary folder in the same command, look at them there, and give the number of that look.
`;
const RIGHT = `{"right":[{"case":"1.1","seen":"<what came out, copied, in a few words; when it has to be as before: what came out before and what comes out now>"}],`;
/** AI-95: without the last words of it the model writes its reasons behind the line. Such a line stands nowhere, so the case was not checked, and nobody compared what came out. */
const SHOWN = `"call":3,"quote":"<one line of what came out there, copied exactly, with the name and the value, and no word of your own>"`;

export const LOOK_REPLY = `When you are through, reply with JSON only, no other text. Every case number of your list is in exactly one of the three lists:
{"right":[{"case":"1.1",${SHOWN}}],
"wrong":[{"case":"2.1","what":"<what is missing or wrong, in plain words, and what came out instead>",${SHOWN},"proof":"<a shell command for the project folder that ends with 0 when this is right, and fails now>"}],
"not_tried":[{"case":"3.1","why":"<why it could not be tried>"}]}
A proof is short and tests exactly this case, by what comes out and not by how the code is written. It prints the name and the value it finds, also when that is right. It leaves the project as it is. When something has to be as before, what came out before stands in the command. For something the final answer has to say, the text of that answer is in "$ANSWER". In "quote", "what" and "why" write ' for a quotation mark.
When something else went wrong in one of your calls that no case is about (a test of the project that fails, an error, a wrong value), and it was wrong before the work too, the JSON also has "older":[{"what":"<what goes wrong, and when>",${SHOWN}}]. The user is told of it, and it is not put right now. Look for nothing more of this kind. When you do not know that it was so before, it is in "wrong", with "case":"none".`;

const LOOK_REPLY_READING = `When you are through, reply with JSON only, no other text. Every case number of your list is in exactly one of the three lists:
${RIGHT}
"wrong":[{"case":"2.1","what":"<what is missing or wrong, in plain words>","seen":"<where you looked and what stands there instead>"}],
"not_tried":[{"case":"3.1","why":"<what would have to be run to see it>"}]}
You cannot run anything here, you only read. What the files and their changes show is right or wrong. Everything that only shows when it is run, or that only a command can do (a build, a test, a commit), is in "not_tried", also when it should have been run by the other one.`;

/** Who has read why something is well as it is easily finds so too. */
const ANSWER_ASIDE = `You do not get to read what the other one says about the work. For the points about what the user wants to be told, the final answer is in the variable ANSWER of every command: printf '%s' "$ANSWER".`;
export const lookReply = (commands: boolean) => commands ? LOOK_REPLY : LOOK_REPLY_READING;

/** Its first line. */
export const LOOK_HEAD = 'HOW YOU LOOK AT FINISHED WORK';
/** AI-74: the second look has only what nothing shows to be right after the corrections. */
export const SECOND_LOOK = `The work was looked at once, corrected after that, and the commands of that look ran once more. In the list are only the cases that they do not show to be right now. Find out by tries of your own how each of them is, and only that: nothing else is looked at any more. Use the work as the request says that it is used. A command that calls one part inside the code shows what this part does, and the corrections may have put the work into another part: then it shows nothing. That something was changed does not show that a case is right. What has to be as before the work is right only when a run with "before": true prints the very same on both. Where it says "It was not checked", the first look showed nothing of the case, right or wrong: make one try for it, in the way that was missing then. Put the tries together: many cases in one command, and what needs a start of the program of its own as "commands" of one call, so that they run at the same time. What that one try does not show goes into "not_tried".`;

/** `commands`: the run may run commands. */
export const lookPrompt = (commands: boolean, isAgain = false) => `${LOOK_HEAD}
You did not do this work: somebody else did, and says that it is finished. You find out whether it is what the user asked for. You have a list of points and cases that was written from the request before the work was seen. ${isAgain ? `${SECOND_LOOK} ` : ''}You change nothing in the project. What a command changes in the files of the project is put back right after it: everything that belongs to one try stands in one command. What it writes into a temporary folder outside the project stays there until you are through: a script you wrote there is there for your next commands, and so is what it wrote.
Try every case for real: run the program, call the function, and compare what comes out with what the case says must come out. Many cases fit into one command, but print each result on a line that begins with "case" and its number ("case 2.1: ..."): the value itself as it came out, not only whether it is right. A test of the project proves only what it compares, and a comment or a name in the code proves nothing. What a point says about a text is read in the text.${isAgain ? '' : ` When you see that a case the request has words for is missing, add it with ${LIST_POINTS_TOOL}.`}
${commands && !isAgain ? HOW_MUCH : ''}${commands ? AS_BEFORE : AS_BEFORE_READING}
What the list says must come out was fixed before the work: do not make it weaker because the work does something else. Only when the words of the request really say it differently, the words count.
${commands ? EVIDENCE : ''}Only what you saw counts, for both: wrong is what you saw to be otherwise than asked for. What nobody could try or run, you or the other one, is not wrong, it goes into "not_tried". A case that does not apply here is right; ${commands ? 'quote what shows that' : 'say so in "seen"'}. No wishes of your own, no style, no tests or notes that nobody asked for. A test or a description that was asked for is right when it is there and says nothing wrong, whatever else it could cover or say.
${commands ? `${ANSWER_ASIDE}\n` : ''}${lookReply(commands)}`;

export function lookTools(o: { readonly commands: boolean; /** Of the one who writes the list first. */ readonly stages?: boolean; /** AI-92: he may be asked about sentences of the request. */ readonly told?: boolean; readonly shell?: string; readonly programs?: string }): IAgentLoopTool[] {
	return [{
		name: LIST_POINTS_TOOL,
		description: 'Writes the points of the request and the cases of each into the list. It gives every case its number. Can be called again to add points or cases.',
		inputSchema: {
			type: 'object',
			properties: {
				points: {
					type: 'array',
					items: {
						type: 'object',
						properties: {
							from: { type: 'string', description: 'Where it is said: "request", or the name of the document.' },
							point: { type: 'string', description: 'The words that ask for it, copied exactly, with their number when they have one.' },
							cases: { type: 'array', items: { type: 'string' }, description: 'Every case the point names or implies, but for those in "in_files" and "as_before": what is there, what is done, and exactly what must come out. A rule that leaves nothing to see is no point.' },
							in_files: { type: 'array', items: { type: 'string' }, description: 'The cases that are seen by looking into the finished files, a ticket, the history of git or the final answer, without running anything. That the tests pass or that it builds belongs into "cases".' },
							as_before: { type: 'array', items: { type: 'string' }, description: 'The cases in which, by the words of the request, the program has to give exactly the same as before the work: what is there, what is done, and what stays the same. No rules for the work or the code.' },
							...(o.stages ? { stage: { type: 'string', description: 'The title of its stage, when there are stages.' } } : {})
						},
						required: ['from', 'point']
					}
				},
				...(o.stages ? {
					stages: {
						type: 'array',
						description: 'Only with six points or more: 2 to 6 parts of the work, in the order in which they build on each other.',
						items: { type: 'object', properties: { title: { type: 'string', description: 'A few words.' }, needs: { type: 'array', items: { type: 'string' }, description: 'The titles of the stages it builds on.' } }, required: ['title'] }
					}
				} : {}),
				rest_stays: { type: 'string', description: 'Only when the request has such words: those that say no more than that everything else stays as it is, copied. They get their one case by themselves, and are no point.' },
				...(o.told ? { only_told: { type: 'array', items: { type: 'integer' }, description: 'Only when you were asked about sentences of the request: the numbers of those that become no point.' } } : {})
			},
			required: ['points']
		}
	}, ...(o.commands ? [{
		name: TRY_COMMAND_TOOL,
		description: `Runs a command in the project folder and gives back what it printed and its exit code.${o.shell ? ` The shell: ${o.shell}.` : ''}${o.programs ? ` There are: ${o.programs}.` : ''} What it changes in the files of the project is put back right after it; a command that changes some runs twice for that.`,
		inputSchema: {
			type: 'object',
			properties: {
				command: { type: 'string', description: 'One command.' },
				commands: { type: 'array', items: { type: 'string' }, description: 'Instead of "command": several that do not disturb each other, each with data of its own. They run at the same time, so all of them take as long as the slowest one. You get what each of them printed, and its exit code.' },
				before: { type: 'boolean', description: 'true: it runs twice, first on the files as they were before the work (OLD is 1 then), then on the finished work. You get both outputs, and which cases are the same in both. What was built and git ignores stays as it is now: for a program that has to be built, copy the project to a temporary folder in the same command and build it there.' },
				seconds: { type: 'number', description: `How long it may take (${TRY_SECONDS.usual} when not given, at most ${TRY_SECONDS.most}).` }
			},
			required: []
		}
	}] : [])];
}

const LIMITS = { request: 60_000, known: 120_000, changes: 60_000, answer: 20_000, did: 6_000, project: 12_000, ran: 24_000 };

/** A command of the one who did the work, with what came out. */
export interface IRan { readonly command: string; readonly output: string; readonly ms: number; /** Something was changed after it. */ readonly isOlder?: boolean }

/** What the list is written from. */
export function listRequest(o: { readonly message: string; readonly rules?: string; readonly known: readonly IJobSource[]; readonly list?: string; readonly language?: string }): string {
	return [
		...asked(o),
		section('THE PROJECT (background: it asks for nothing)', cutMiddle(o.known.filter(k => k.kind === 'project').map(k => k.text.trim()).join('\n\n'), LIMITS.project)),
		section('THE LIST OF AN EARLIER RUN (add what is missing)', o.list ?? ''),
		o.language ? `Write "cases", "as_before" and the titles of the stages in ${o.language}: the user reads them.` : ''
	].filter(x => x).join('\n\n');
}

const asked = (o: { readonly message: string; readonly rules?: string; readonly known: readonly IJobSource[] }) => [
	section('THE REQUEST', cutMiddle(o.message, LIMITS.request)),
	section('THE RULES OF THE USER', cutMiddle(o.rules ?? '', LIMITS.request)),
	section('WHAT THE REQUEST NAMES (as it was before the work)', cutMiddle(partOfRequest(o.known).map(k => `--- ${k.name} ---\n${k.text.trim()}`).join('\n\n'), LIMITS.known)),
	section('WHAT THINGS ARE CALLED HERE (it asks for nothing)', termsOf(o.known))
];

export function lookRequest(o: { readonly message: string; readonly rules?: string; readonly known: readonly IJobSource[]; readonly diff: string; readonly did: readonly string[]; /** Only when there are no commands to print it with. */ readonly answer?: string; readonly ran?: readonly IRan[]; /** AI-83 */ readonly shown?: string; /** AI-74: of the second look. */ readonly again?: string; readonly list?: string; readonly language?: string }): string {
	return [
		...asked(o),
		section('WHAT WAS CHANGED IN FILES', cutMiddle(o.diff, LIMITS.changes) || 'Nothing.'),
		section('WHAT ELSE WAS DONE', cutMiddle(bullets(o.did), LIMITS.did)),
		section('THE FINAL ANSWER OF THE ONE WHO DID IT (the user reads it)', cutMiddle(o.answer ?? '', LIMITS.answer)),
		section('WHAT THE OTHER ONE RAN (how it is run, and how long it takes)', cutMiddle((o.ran ?? []).map(r => `$ ${cutMiddle(r.command, 1500)}\n(${Math.round(r.ms / 1000)} s${r.isOlder ? ', before his last changes' : ''})\n${cutMiddle(r.output, r.isOlder ? 1000 : 3000)}`).join('\n\n'), LIMITS.ran)),
		section('WHAT HIS OWN RESULTS SHOWED, OTHERWISE THAN ASKED FOR', o.shown ?? ''),
		o.again ?? '',
		section('THE LIST', o.list ?? ''),
		o.language ? `Write "cases", "as_before", "what" and "why" in ${o.language}: the user reads them.` : ''
	].filter(x => x).join('\n\n');
}

// ----- the list -----

export interface ILookCase {
	readonly id: string;
	readonly text: string;
	/** By the words of the request the very same has to come out as before the work: only a try on the old files shows that. */
	asBefore?: boolean;
	/** AI-85: it is seen by looking (a text, a file, git), nothing has to run for it. */
	inFiles?: boolean;
	/** AI-86: something wrong that no case of the request is about, in the words of whoever found it. */
	readonly fault?: string;
	/** AI-121: only suspected so far, by whoever read the changes: what he says about it. */
	readonly suspect?: string;
}
export interface ILookPoint { readonly n: number; readonly from: string; readonly point: string; readonly cases: ILookCase[]; /** UI-246: the title of its stage, as it was said. */ stage?: string }
/** `points`: the numbers of the points in it; `needs`: the places of other stages in the list. */
export interface ILookStage { readonly title: string; readonly points: readonly number[]; readonly needs: readonly number[] }

/** Letters and digits only, for comparing words that were copied. */
const key = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** The words of the case say `what` already. */
export const saysToo = (text: string, what: string) => !!key(what) && key(text).includes(key(what));
/** "2.3 a second booking ..." */
const OWN_NUMBER = /^\(?\d+\.\d+[.:)]*\s+(?=\S)/;
/** The list shows it so, and some models copy it. */
const MARK = /^((?:\(?\d+\.\d+[.:)]*\s+)?)\[(as before|in files)\]\s*/i;
const numberOf = (t: string) => /^\W*((?:[A-Za-z]{1,4}-?)?\d+(?:\.\d+)*)\b/.exec(t)?.[1];

/** Some models send a list as the text of one. */
function listIn(text: string): unknown {
	try {
		const value: unknown = JSON.parse(text);
		return typeof value === 'object' ? value : undefined;
	} catch {
		return undefined;
	}
}

/** AI-86: a case in the words the user reads. */
export const caseWords = (c: ILookCase) => c.fault ? `${ALSO_FOUND}${c.fault}` : c.text;
/** ... and back again: Continue has only the words. */
function caseFrom(words: string): Pick<ILookCase, 'text' | 'fault'> {
	const fault = faultIn(words);
	return fault ? { text: `${NOT_THIS}${fault}`, fault } : { text: words };
}

/** The words of a text, and each two signs of one that has no spaces between its words. */
export const piecesOf = (t: string) => new Set([...t.toLowerCase().matchAll(/[\p{L}\p{N}_]+/gu)].flatMap(([w]) => /\p{Script=Han}/u.test(w) ? (w.match(/\p{Script=Han}+|[^\p{Script=Han}]+/gu) ?? []).flatMap(p => /\p{Script=Han}/u.test(p) ? Array.from({ length: Math.max(1, p.length - 1) }, (_, i) => p.slice(i, i + 2)) : [p]) : w.length > 2 ? [w] : []));
/** Files, names in the code, and what stands in quotes. */
const NAMES = /[\w-]+\.[a-z]\w*|\w*[a-z][A-Z]\w*|\w+_\w+|["'`\u201c\u300c][^"'`\u201d\u300d]+["'`\u201d\u300d]/g;
const namesIn = (t: string) => [...new Set(t.match(NAMES) ?? [])];
/** How far two texts say the same in the same words, up to 1. Nothing: each is about something the other one does not name. */
export function alike(a: string, b: string): number {
	const [x, y] = [piecesOf(a), piecesOf(b)];
	const least = Math.min(x.size, y.size);
	const isOther = (s: string, t: string) => namesIn(s).some(n => !t.includes(n));
	return least < 4 || isOther(a, b) && isOther(b, a) ? 0 : [...x].filter(p => y.has(p)).length / least;
}
const ALIKE = 0.6;
/** Where a point is from that no one asked for: every work is looked at for it. */
const OWN = 'AnyAgent';
/** From so many points on a list has stages, and at most so many. */
const STAGES = { points: 6, most: 8 };

/** The one case of the words that everything else stays as it is. */
export const ONLY_ASKED = 'Only what the request asks for was changed: the list of the changed files shows it';
/** A point that says little more than these words is about nothing else. */
const REST_OF_POINT = 0.6;

type CaseMark = 'as before' | 'in files' | undefined;
const marked = (cases: unknown, as?: CaseMark) => saidList(cases).map(c => c.trim()).map(c => ({ text: c.replace(MARK, '$1'), mark: MARK.exec(c)?.[2].toLowerCase() as CaseMark ?? as }));
function markIt(c: ILookCase, mark: CaseMark): ILookCase {
	return Object.assign(c, mark === 'as before' ? { asBefore: true } : mark === 'in files' ? { inFiles: true } : {});
}

export class LookList {
	readonly points: ILookPoint[] = [];
	/** As they were said. */
	private readonly saidStages: { readonly title: string; readonly needs: readonly string[] }[] = [];

	/**
	 * What the tool was called with goes in. The text is what the model reads. `isSeen`: by somebody who has seen the work. What
	 * has to run for a case and what is seen by looking was said before that: he cannot make it easier for himself.
	 */
	add(args: Readonly<Record<string, unknown>>, documents: readonly { readonly name: string; readonly text: string }[], isSeen = false): { readonly text: string; readonly isError?: boolean; /** No numbered point of a document is missing. */ readonly complete?: boolean } {
		const before = this.size;
		const points = typeof args.points === 'string' ? listIn(args.points) : args.points;
		if (!points && args.points) {
			return { text: 'Nothing was added: "points" was a text that is no valid JSON. Send it again as a list, not as a text; quotation marks inside a text need a backslash.', isError: true };
		}
		const stages = typeof args.stages === 'string' ? listIn(args.stages) : args.stages;
		this.saidStages.push(...saidObjects(stages, 'title').map(s => ({ title: oneLine(said(s.title), 80), needs: saidList(s.needs) })).filter(s => s.title));
		const given = saidObjects(points, 'point').map(p => ({ from: said(p.from).trim(), point: said(p.point).trim(), stage: oneLine(said(p.stage), 80), cases: [...marked(p.cases), ...marked(p.in_files, 'in files'), ...marked(p.as_before, 'as before')].filter(c => c.text).map(c => isSeen && c.mark === 'in files' ? { ...c, mark: undefined } : c) }));
		// AI-121: seen in 7 of 13 test runs: "everything else stays as it is" became up to 7 cases that somebody made up, and for each the old program ran beside the new one
		const rest = said(args.rest_stays).trim();
		if (key(rest)) {
			const isRest = (p: string) => !!key(p) && (key(rest).includes(key(p)) || key(p).includes(key(rest)) && key(rest).length > key(p).length * REST_OF_POINT);
			given.splice(0, given.length, ...given.filter(p => !isRest(p.point)), { from: '', point: rest, stage: '', cases: [{ text: ONLY_ASKED, mark: 'in files' }] });
		}
		// (numbers of its own would not fit the ones given here, and a verdict would be about another case)
		const all = given.flatMap(p => p.cases.map(c => c.text));
		const own = all.length > 2 && all.filter(c => OWN_NUMBER.test(c)).length > all.length / 2;
		for (const { from, point, stage, cases } of given) {
			// (a case that has its number here already is that case, and not a new one)
			const fresh = cases.filter(c => !this.isListed(c.text));
			cases.filter(c => c.mark && !fresh.includes(c)).forEach(c => markIt(this.caseOf(/\d+\.\d+/.exec(c.text)![0])!.case, c.mark));
			if (!point || (cases.length && !fresh.length)) {
				continue;
			}
			const had = this.points.find(x => key(x.point) === key(point));
			const to: ILookPoint = had ?? { n: this.nextPoint, from: from || 'request', point, cases: [] };
			if (!had) {
				this.points.push(to);
			}
			to.stage ??= stage || undefined;
			const isNumbered = own || fresh.length < cases.length;
			for (const c of cases.length || had ? fresh : [{ text: point, mark: undefined }]) {
				const text = isNumbered ? c.text.replace(OWN_NUMBER, '') : c.text;
				const own = caseFrom(text);
				const same = this.sameWords(own.text);
				if (!same) {
					to.cases.push(markIt({ id: `${to.n}.${to.cases.length + 1}`, ...own }, c.mark));
				} else {
					markIt(same, c.mark);
				}
			}
		}
		const missing = this.missing(documents);
		if (this.size === before && all.some(c => this.isListed(c) || this.sameWords(c))) {
			return { text: `These cases are in your list already. Your list:\n${this.text()}`, ...(missing.length ? {} : { complete: true }) };
		}
		if (this.size === before && !saidList(args.only_told).length) {
			return { text: 'Nothing was added. Give "points", each with its words ("point") and its "cases".', isError: true };
		}
		return { text: `Your list:\n${this.text()}${missing.length ? `\n\nNot in your list yet: ${missing.join('; ')}. Add each of them that this request asks for, then go on.` : ''}`, ...(missing.length ? {} : { complete: true }) };
	}

	/** UI-246: the stages the points were put into. None: the request is small, or they say nothing (one stage for all of it, one for each point). */
	stages(): readonly ILookStage[] {
		const titles = new Map([...this.saidStages.map(s => s.title), ...this.points.map(p => p.stage ?? '')].filter(t => key(t)).map(t => [key(t), t] as const).reverse());
		const order = [...new Set([...this.saidStages.map(s => key(s.title)), ...this.points.map(p => key(p.stage ?? ''))])];
		const used = order.map(k => ({ k, points: this.points.filter(p => key(p.stage ?? '') === k).map(p => p.n) })).filter(s => s.k && s.points.length);
		if (this.points.length < STAGES.points || used.length < 2 || used.length > STAGES.most) {
			return [];
		}
		const needs = used.map(() => new Set<number>());
		const leadsTo = (from: number, to: number): boolean => from === to || [...needs[from]].some(n => leadsTo(n, to));
		used.forEach(({ k }, i) => this.saidStages.filter(s => key(s.title) === k).flatMap(s => s.needs).forEach(t => {
			const on = used.findIndex(s => s.k === key(t));
			// (none that comes back to itself: that would say nothing)
			if (on >= 0 && !leadsTo(on, i)) {
				needs[i].add(on);
			}
		}));
		return used.map(({ k, points }, i) => ({ title: titles.get(k)!, points, needs: [...needs[i]].sort((a, b) => a - b) }));
	}

	private sameWords(text: string): ILookCase | undefined {
		return this.points.flatMap(p => p.cases).find(c => key(c.text) === key(text));
	}

	/** "1.2 the kind is ...", and case 1.2 says so. */
	private isListed(text: string): boolean {
		const had = this.caseOf(/^\(?(\d+\.\d+)/.exec(text)?.[1] ?? '');
		const words = (t: string) => new Set(t.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
		const [a, b] = [words(text.replace(OWN_NUMBER, '')), words(had?.case.text ?? '')];
		return !!had && [...a].filter(w => b.has(w)).length * 2 >= Math.min(a.size, b.size);
	}

	/** The points of the run before, with their numbers. A point can have no case left. */
	goesOn(points: readonly { readonly point: string; readonly cases: readonly { readonly text: string; readonly asBefore?: boolean; readonly inFiles?: boolean }[] }[]): void {
		for (const { point, cases } of points) {
			const n = this.points.length + 1;
			this.points.push({ n, from: [NOTHING_ELSE, AS_EVER, DATA_STAYS].includes(point) ? OWN : 'request', point, cases: cases.map(({ text, ...is }, i) => ({ id: `${n}.${i + 1}`, ...caseFrom(text), ...is })) });
		}
	}

	/** Something is wrong that no case is about: it gets one, and its number is given back. `asked`: the faults he was asked about once more, and says nothing of by their numbers: he may say one of them again in other words. */
	also(what: string, asked: readonly string[] = []): string {
		const fault = what.trim();
		const text = `${NOT_THIS}${fault}`;
		const again = asked.map(id => ({ id, of: this.caseOf(id)?.case })).map(({ id, of }) => ({ id, like: alike(of?.fault ?? (of?.suspect ? `${of.text} ${of.suspect}` : ''), fault) })).filter(a => a.like >= ALIKE).sort((a, b) => b.like - a.like).at(0);
		const had = this.sameWords(text) ?? again;
		if (had) {
			return had.id;
		}
		return this.beside({ text, fault }).id;
	}

	/** A case no point of the request is about. */
	private beside(of: Omit<ILookCase, 'id'>): ILookCase {
		let to = this.points.find(p => p.point === NOTHING_ELSE);
		if (!to) {
			this.points.push(to = { n: this.nextPoint, from: OWN, point: NOTHING_ELSE, cases: [] });
		}
		const { n } = to;
		const added = { ...of, id: `${n}.${to.cases.length + this.gone.filter(id => id.startsWith(`${n}.`)).length + 1}` };
		to.cases.push(added);
		return added;
	}

	private get nextPoint(): number {
		return Math.max(0, ...this.points.map(p => p.n)) + 1;
	}

	/** The cases that were taken out again: nothing else gets their numbers. */
	private readonly gone: string[] = [];

	/** AI-121: what whoever read the changes suspects is a case like any other until somebody has seen how it is: it has a number, so nobody forgets it, and only a line that came out settles it. */
	suspect(s: ISuspect): ILookCase {
		return this.beside({ text: s.must, suspect: s.what });
	}

	/** It does go wrong: from now on it is a fault. */
	isFault(id: string, what: string): void {
		const at = this.caseOf(id);
		if (at?.case.suspect && what.trim()) {
			at.point.cases.splice(at.point.cases.indexOf(at.case), 1, { ...at.case, text: `${NOT_THIS}${what.trim()}`, fault: what.trim() });
		}
	}

	/** Takes out what was suspected and is not wrong: it leaves nothing behind. What is wrong is a fault like any other. */
	withoutSuspects(wrong: ReadonlySet<string>): readonly ILookCase[] {
		const all = this.points.flatMap(p => p.cases).filter(c => c.suspect);
		const out = all.filter(c => !wrong.has(c.id));
		for (const c of all.filter(c => wrong.has(c.id))) {
			const { cases } = this.caseOf(c.id)!.point;
			cases.splice(cases.indexOf(c), 1, { ...c, suspect: undefined });
		}
		for (const { id } of out) {
			const { point } = this.caseOf(id)!;
			point.cases.splice(point.cases.findIndex(c => c.id === id), 1);
			this.gone.push(id);
			if (!point.cases.length) {
				this.points.splice(this.points.indexOf(point), 1);
			}
		}
		return out;
	}

	/** AI-125: what must come out was worked out anew: the case gets a number of its own, and the one before it is none any more. */
	correct(id: string, text: string): string | undefined {
		const had = this.caseOf(id);
		if (!had) {
			return undefined;
		}
		const { n, cases } = had.point;
		const next = `${n}.${1 + Math.max(...cases.map(c => Number(c.id.split('.')[1])))}`;
		cases.splice(cases.indexOf(had.case), 1, { ...had.case, id: next, text });
		return next;
	}

	/** The numbered points of the documents that no line of the list is about. */
	private missing(documents: readonly { readonly name: string; readonly text: string }[]): string[] {
		return documents.flatMap(d => {
			const all = numberedPoints(d.text);
			const isIn = (p: string) => this.points.some(x => {
				const [a, b] = [key(p), key(x.point)];
				return a.includes(b) || b.includes(a) || numberOf(p) === numberOf(x.point) && !!numberOf(p) && a.slice(0, 24) === b.slice(0, 24);
			});
			const open = all.filter(p => !isIn(p));
			return open.length ? [`of ${d.name}: ${open.map(p => numberOf(p) ?? oneLine(p, 60)).join(', ')}`] : [];
		});
	}

	/** What was asked for. */
	get asked(): readonly ILookPoint[] {
		return this.points.filter(p => p.from !== OWN);
	}

	/** AI-74: the same cases under the same numbers, but only these. */
	only(ids: readonly string[]): LookList {
		const list = new LookList();
		list.points.push(...this.points.map(p => ({ ...p, cases: p.cases.filter(c => ids.includes(c.id)) })).filter(p => p.cases.length));
		return list;
	}

	/** Somebody wrote it down. */
	get isWritten(): boolean {
		return this.asked.length > 0;
	}

	get size(): number {
		return this.points.reduce((n, p) => n + p.cases.length, 0);
	}

	caseOf(id: string): { readonly point: ILookPoint; readonly case: ILookCase } | undefined {
		for (const point of this.points) {
			const found = point.cases.find(c => c.id === id);
			if (found) {
				return { point, case: found };
			}
		}
		return undefined;
	}

	ids(): string[] {
		return this.points.flatMap(p => p.cases.map(c => c.id));
	}

	text(): string {
		return this.points.map(p => `${p.n}. (${p.from}) ${oneLine(p.point, 300)}\n${p.cases.map(c => `   ${c.id} ${c.asBefore ? '[as before] ' : c.inFiles ? '[in files] ' : ''}${c.fault ? oneLine(c.text, 400) : c.text}`).join('\n')}`).join('\n');
	}
}

const DATA_FILE = /\.(?:jsonl?|ndjson|csv|tsv|xml|ya?ml|db|sqlite3?|xlsx?)$/i;
const NO_DATA = /(?:^|[/\\])(?:package|tsconfig|composer|manifest)[^/\\]*\.json$|\.config\.\w+$|\block\b/i;
/** Tests, texts, settings and pictures: nobody calls them. */
const NO_CODE = /(?:^|[/\\])(?:tests?|__tests__|specs?|docs?)[/\\]|(?:^|[/\\])test_[^/\\]*$|[._-](?:test|spec)s?\.\w+$|\.(?:md|txt|rst|adoc|log|lock|jsonl?|ya?ml|toml|ini|cfg|png|jpe?g|gif|webp|ico|bmp|tiff?|pdf|woff2?|ttf|otf|mp[34]|wav|ogg|m4a|webm|mov|docx?|pptx?|odt|rtf|tex|srt|vtt)$|(?:^|[/\\])(?:readme|changelog|todo)$/i;

/** It says how something looks, or what belongs to the project, and does nothing itself. */
const ONLY_THERE = /\.(?:css|scss|sass|less|svg)$|(?:^|[/\\])(?:\.[\w-]+(?:ignore|attributes|config|rc)|licen[cs]e|notice|authors)$/i;
interface IFileNow { readonly path: string; readonly after?: string }
const isOnlyThere = ({ path, after }: IFileNow) => ONLY_THERE.test(path) || /\.html?$/i.test(path) && after !== undefined && !/<script\b|\son\w+=/i.test(after);
/** Somebody calls it, or it runs. */
export const isCode = (file: IFileNow) => !(DATA_FILE.test(file.path) && !NO_DATA.test(file.path)) && !NO_CODE.test(file.path) && !isOnlyThere(file);

/** Up to `most` files each for itself, the others together. */
const upTo = (most: number, files: readonly string[]) => files.length > most ? [...files.slice(0, most - 1), files.slice(most - 1).join(', ')] : files;

/**
 * What every work is looked at for, whatever the request says: nothing made up is in the data of the user. AI-121: that
 * everything else is as before is no entry for each changed file any more. Whoever reads the changes looks for that, and only
 * what he suspects is tried. `isRead`: somebody reads them. Without that, what only stands there is looked at.
 */
export function pointsOfChanges(changed: readonly { readonly path: string; readonly before?: string; readonly after?: string }[], isRead: boolean): Record<string, unknown> | undefined {
	// (what lies in a temporary folder outside the project is there to try something; the files of the project have no full path here)
	const files = changed.filter(f => f.before !== undefined && f.after !== undefined && !(isAbsolute(f.path) && isTemporary(f.path)));
	const [data, still] = [(f: IFileNow) => DATA_FILE.test(f.path) && !NO_DATA.test(f.path), (f: IFileNow) => !isRead && !NO_CODE.test(f.path) && isOnlyThere(f)].map(is => files.filter(is).map(f => f.path));
	const points = [
		{ from: OWN, point: AS_EVER, in_files: upTo(6, still).map(f => `${f}: what the request does not speak of stands in it as before`) },
		{ from: OWN, point: DATA_STAYS, in_files: upTo(6, data).map(f => `${f}: everything that was in it before is still in it, and what is new in it the request asks for by its words; nothing was added as an example`) }
	].filter(p => p.in_files.length);
	return points.length ? { points } : undefined;
}

// ----- the verdict -----

export interface IWrong { readonly id: string; readonly what: string; readonly seen: string; readonly proof?: string; /** AI-114: ... and those that show it on the files from before the work. */ readonly before?: IShown; /** AI-85: the call and the line that show it, as he names them. */ readonly shown?: IShown }
export interface IVerdict {
	/** What was seen, by the number of the case. */
	readonly right: ReadonlyMap<string, string>;
	readonly wrong: readonly IWrong[];
	readonly notTried: readonly { readonly id: string; readonly why: string }[];
	/** AI-85: what he names for those that are right. */
	readonly shown?: ReadonlyMap<string, IShown>;
}
/** One reply. */
export interface IVerdictReply extends IVerdict {
	readonly wrong: IWrong[];
	/** What is wrong and has no number of the list. */
	readonly beside: readonly IWrong[];
	/** Every case it names. */
	readonly says: ReadonlySet<string>;
	/** AI-94: the entries that are no JSON, as they stand there. */
	readonly broken: readonly string[];
	/** AI-123: only single entries of the reply could be read; what else stood there is not known. */
	readonly isPartly?: boolean;
}

/** The reply as a verdict on every case; a text: what is wrong with the reply. */
export function readVerdict(reply: string, list: LookList): IVerdictReply | string {
	const keys = ['right', 'wrong', 'not_tried'];
	const whole = roleJsonIn(reply);
	const parts = whole ? undefined : listsIn(reply, keys, 'case');
	const single = whole || parts ? undefined : entriesIn(reply, { right: '', wrong: 'what', not_tried: 'why' }, 'case');
	// (what he calls wrong there is not lost, but nothing shows it yet)
	const json: Record<string, unknown> | undefined = whole ?? single ?? (parts && { ...parts.lists, wrong: [...parts.lists.wrong ?? [], ...parts.broken.filter(b => b.of === 'wrong').map(b => brokenFault(b.text))] });
	if (!json || !keys.some(k => json[k] !== undefined)) {
		return 'That was not the JSON asked for.';
	}
	const id = (v: unknown) => /\d+\.\d+/.exec(said(v))?.[0] ?? '';
	const known = (x: string) => !!list.caseOf(x);
	const shownBy = (o: Record<string, unknown>): { readonly shown?: IShown } => said(o.quote).trim() ? { shown: { call: Number(/\d+/.exec(said(o.call))?.[0] ?? NaN), quote: said(o.quote).trim() } } : {};
	const beforeBy = ({ before }: Record<string, unknown>): { readonly before?: IShown } => {
		const shown = saidObjects(before, 'quote').map(o => shownBy(o).shown).at(0);
		return shown ? { before: shown } : {};
	};
	// (AI-114: what he calls older is looked at like any other fault: the files from before the work show whether it is)
	const older = saidObjects(json.older, 'what').map((o): Record<string, unknown> => ({ ...o, case: '' }));
	const faults = [...saidObjects(json.wrong, 'case'), ...older].map(w => ({ id: id(w.case), what: said(w.what).trim(), seen: said(w.seen).trim() || said(w.quote).trim(), proof: said(w.proof).trim() || undefined, ...shownBy(w), ...beforeBy(w) })).filter(w => w.what || w.seen);
	const wrong = faults.filter(w => known(w.id));
	const isWrong = new Set(wrong.map(w => w.id));
	const notTried = saidObjects(json.not_tried, 'case').map(w => ({ id: id(w.case), why: said(w.why).trim() })).filter(w => known(w.id) && !isWrong.has(w.id));
	const open = new Set([...isWrong, ...notTried.map(w => w.id)]);
	const right = new Map(saidObjects(json.right, 'case').map(r => [id(r.case), said(r.seen) || said(r.quote)] as const).filter(([x]) => known(x) && !open.has(x)));
	const shown = new Map(saidObjects(json.right, 'case').flatMap(o => {
		const by = shownBy(o).shown;
		return by && right.has(id(o.case)) ? [[id(o.case), by] as const] : [];
	}));
	return { right, wrong, notTried, shown, beside: faults.filter(w => !known(w.id)).map(w => ({ ...w, what: w.what || w.seen })), says: new Set([...right.keys(), ...open]), broken: parts?.broken.map(b => b.text) ?? [], ...(single ? { isPartly: true } : {}) };
}

/** AI-94: of an entry that is no JSON only which case it is about and what is wrong there; what came out may be cut anywhere. */
function brokenFault(entry: string): { readonly case: string; readonly what: string } {
	const text = (key: string) => new RegExp(`"${key}"\\s*:\\s*"(.+?)(?="\\s*(?:,\\s*"|[}\\]])|$)`, 's').exec(entry)?.[1];
	return { case: text('case') ?? '', what: oneLine(text('what') ?? entry, 300) };
}

/** A later verdict on some of the cases, put over the one before. */
export function laterVerdict(before: IVerdict | undefined, now: IVerdict): IVerdict {
	const said = new Set([...now.right.keys(), ...now.wrong.map(w => w.id), ...now.notTried.map(w => w.id)]);
	const stays = <T extends { readonly id: string }>(all: readonly T[] = []) => all.filter(w => !said.has(w.id));
	// (what showed that it is right shows nothing for another verdict)
	const shown = [...before?.shown ?? []].filter(([id]) => !said.has(id) || now.right.has(id));
	// (he says it once more without what shows it: he gave that before)
	const wrong = now.wrong.map(w => w.shown || w.proof ? w : { ...before?.wrong.find(b => b.id === w.id && (b.shown || b.proof)), ...w });
	return { right: new Map([...[...before?.right ?? []].filter(([id]) => !said.has(id)), ...now.right]), wrong: [...stays(before?.wrong), ...wrong], notTried: [...stays(before?.notTried), ...now.notTried], shown: new Map([...shown, ...now.shown ?? []]) };
}

/** A case nobody knows to be right after all (`doubt`: why) counts as not tried. */
export function notSeen(v: IVerdict, doubt: ReadonlyMap<string, string>): IVerdict {
	const of = [...doubt].filter(([id]) => v.right.has(id));
	return of.length ? { ...v, right: new Map([...v.right].filter(([id]) => !doubt.has(id))), notTried: [...v.notTried, ...of.map(([id, why]) => ({ id, why }))] } : v;
}

/** AI-132: one line of the run log: what he called it, by which line, and why that does not count. */
export const notCounted = (v: { readonly id: string; readonly is: string; readonly shown?: IShown; readonly why: string }) => `${v.id} ${v.is}${v.shown?.call !== undefined ? `, call ${v.shown.call}` : ''}${v.shown?.quote ? `, "${oneLine(v.shown.quote, 300)}"` : ''}: ${oneLine(v.why, 300)}`;

/** The cases a verdict says nothing of. */
export function withoutVerdict(v: IVerdict, list: LookList): string[] {
	const has = new Set([...v.right.keys(), ...v.wrong.map(w => w.id), ...v.notTried.map(w => w.id)]);
	return list.ids().filter(id => !has.has(id));
}

/** Who tried something easily finds a reason why it is right after all. Somebody who only reads both texts has none. */
export const COMPARE_PROMPT = `Somebody tried a finished work case by case and called all these cases right. For each case you read what must come out, what was printed when he tried it, and what he says he saw. You compare them, word by word. Nothing else: you do not know the work, and you need no reasons.
"other" is every case where something else came out than must come out: something is there that must not be there, something is missing that was said to be missing, or a value, a text or an order is another one. What was printed counts more than what he says: he easily leaves out what does not fit, or finds a reason why it is fine as well. Name it all the same. The words that asked for it count as well as the case.
What has to be as before: you read what was printed before the work and what is printed now. Every difference between the two is one, also when something was only added, and also when a later try with something else shows none. No difference is what the words of the request ask for, what comes along with that (the new option in the help, the new entry in a list), and a time, a path of a temporary folder or a number that is another one in every run.
"nothing_seen" is every case where nothing that came out was seen: he only says how the code is, or it has to be as before and nobody ran it on the files from before the work. A try whose command was wrong itself, so that it printed an error or how to call it, shows nothing, neither right nor other. In a text or a page, what stands in it is what comes out. A file that is not among the changed ones is as before: that is seen.
What was printed can be cut, and what he says is short: what is not in it is no difference. Other words for the same thing are none either. When it was tried several times, the last time counts for all that need not be as before. When all cases are right, which is usual, you are done quickly.
Reply with JSON only: {"other":[{"case":"1.2","why":"<what must come out, and what came out instead, in a few words>"}],"nothing_seen":["1.3"]}. When all are right: {"other":[],"nothing_seen":[]}. In "why" write ' for a quotation mark.`;

/** A line that begins with the number of a case: "case 4.2: {...}", "--- 1.5 ok". */
const CASE_LINE = /^\W{0,8}(?:(?:case|test|check|ok|pass(?:ed)?|fail(?:ed)?|not ok)\b\W{0,4})?(\d+\.\d+)[a-z]?(?![\d.]*\d)/i;
/** As it is asked for. A line of the program itself ("1.5 h Ann") is none. */
const NAMED_LINE = /^\W{0,8}case\W{1,4}(\d+\.\d+)[a-z]?(?![\d.]*\d)/i;

/** What one command of the look printed. */
export interface IOutput {
	readonly text: string;
	/** What the same command printed on the files as they were before the work. */
	readonly old?: string;
	/** What may have been the new one already while it ran on the old files. */
	readonly but?: string;
	/** What it was printed by: words that stand in the command itself show nothing. */
	readonly command?: string;
	/** AI-133: why it did not come to its end. */
	readonly stopped?: string;
	/** The number of that call. */
	readonly no?: number;
}
/** One try of a case, as it was printed. */
export interface IPrinted { readonly now: string; readonly before?: string; readonly but?: string; readonly no?: number; readonly stopped?: string }

/** What was printed for each case, the last two times; and every time it ran on the old files too: a difference that was seen once is not gone because a later try has none. */
export function printedOf(outputs: readonly IOutput[], list: LookList): ReadonlyMap<string, readonly IPrinted[]> {
	const all = new Map<string, IPrinted[]>();
	for (const { text, old, but, command, no, stopped } of outputs) {
		const [now, before] = [linesOf(text, list), old !== undefined ? linesOf(old, list) : undefined];
		const own = command === undefined ? undefined : ownWords(command);
		for (const id of new Set([...now.keys(), ...before?.keys() ?? []])) {
			const said = own?.get(id);
			if (said && isOwnWords(`${now.get(id) ?? ''}\n${before?.get(id) ?? ''}`, said)) {
				continue;
			}
			const tries = [...all.get(id) ?? [], { now: now.get(id) ?? '', ...(before ? { before: before.get(id) ?? '', ...(but ? { but } : {}) } : {}), ...(no !== undefined ? { no } : {}), ...(stopped ? { stopped } : {}) }];
			const last = tries.filter(t => t.before === undefined).slice(-2);
			all.set(id, tries.filter(t => t.before !== undefined || last.includes(t)));
		}
	}
	return all;
}

function linesOf(output: string, list: LookList): ReadonlyMap<string, string> {
	const all = new Map<string, string[]>();
	const lines = output.split('\n');
	const caseIn = (as: RegExp, line: string) => {
		const id = as.exec(line)?.[1];
		return id !== undefined && list.caseOf(id) ? id : undefined;
	};
	const as = lines.some(l => caseIn(NAMED_LINE, l)) ? NAMED_LINE : CASE_LINE;
	let to: string[] | undefined;
	for (const line of lines) {
		// (a number that is in no list is an amount the program printed)
		const id = caseIn(as, line);
		if (id !== undefined) {
			all.set(id, to = all.get(id) ?? []);
		}
		to?.push(line);
	}
	return new Map([...all].map(([id, ls]) => [id, ls.join('\n').trim()] as const).filter(([, text]) => as === NAMED_LINE || /[\p{L}\p{N}]/u.test(text.replace(as, ''))));
}

const PRINTED_CHARS = 700;

/** Of two long texts the part in which they are different: cut anywhere else, both would look the same. */
function whereOther(before: string, now: string): readonly [before: string, now: string] {
	if (Math.max(before.length, now.length) <= PRINTED_CHARS) {
		return [before, now];
	}
	const most = Math.min(before.length, now.length);
	let head = 0;
	while (head < most && before[head] === now[head]) {
		head++;
	}
	let tail = 0;
	while (tail < most - head && before[before.length - 1 - tail] === now[now.length - 1 - tail]) {
		tail++;
	}
	const [from, rest] = [Math.max(0, head - 200), Math.max(0, tail - 200)];
	const part = (t: string) => `${from ? '... ' : ''}${cutMiddle(t.slice(from, t.length - rest), 2 * PRINTED_CHARS)}${rest ? ' ...' : ''}`;
	return [part(before), part(now)];
}

/** "case 1.2 (old): 5": the word between the number and the colon is his own, and says on which files it ran. */
const SIDE = /^(\W{0,8}case\W{1,4}\d+\.\d+[a-z]?)[ \t]*[([]?(?:old|new|before|after|now)[)\]]?(?=[ \t]*:[ \t]*\S)/gim;
export const isSameInBoth = ({ now, before }: IPrinted) => before !== undefined && (before === now || before.replace(SIDE, '$1') === now.replace(SIDE, '$1'));

/** AI-133 */
const notEnded = (why: string) => `That command did not come to its end: ${why}. Only what it had printed until then is true. It does not show that something ends, succeeds or passes.`;

/** `by`: the command that printed it can be read further up. */
function printedText(printed: IPrinted, by: string): string {
	const { now, before, but } = printed;
	const nothing = (t: string) => t || '(nothing)';
	if (before === undefined || (isSameInBoth(printed) && !but)) {
		return `Printed${by}${before === undefined ? '' : ', the very same before the work and now'}: ${nothing(cutMiddle(now, PRINTED_CHARS))}`;
	}
	const [a, b] = whereOther(before, now);
	return `Printed before the work${but ? ` (${but})` : ''}: ${nothing(a)}\n   Printed now: ${nothing(b)}`;
}

/** What makes a copy of files as they were. */
const MAKES_COPY = /\bgit\b[^\n|;&]*\b(?:archive|worktree|show|checkout|clone|stash|restore)\b|\b(?:cp|rsync|ditto)\b/;
/** What somebody has to read of a call to see whether it ran the files from before the work: its command, and the ones before it that may have made a copy of them. */
export interface ICommandRead { readonly what: string; readonly before: readonly string[]; readonly printed: string }
/** The text of a script that stands in a command: how it begins and ends tells enough, and what the command itself runs has to be read whole. */
const SCRIPT_IN = /(<<-?[ \t]*(['"]?)(\w+)\2[^\n]*\n)([^]*?)(?=\n[ \t]*\3(?:\n|$))/g;
const shortScripts = (command: string) => command.replace(SCRIPT_IN, (_all, head: string, _q, _end, body: string) => `${head}${cutMiddle(body, 400)}`);
function commandsText(commands: ReadonlyMap<number, ICommandRead>): string {
	const said = new Set<string>();
	return [...commands].map(([no, { what, before, printed }]) => {
		// (a copy it ran, or the runs whose results it only prints)
		const copies = [...before.filter(c => MAKES_COPY.test(c)), ...before.filter(c => !MAKES_COPY.test(c) && runsSomething(c))].slice(0, 3).filter(c => !said.has(c));
		copies.forEach(c => said.add(c));
		return [...copies.map(c => `Before that: $ ${cutMiddle(shortScripts(c), 600)}`), `${no}. $ ${cutMiddle(shortScripts(what), 2400)}`, `All that command ${no} printed:\n${cutMiddle(printed, PRINTED_CHARS)}`].join('\n');
	}).join('\n\n');
}

/** AI-132: a suspicion is told by what must not happen: where what has to come out belongs, the fault itself may stand. */
const mustText = (c: ILookCase) => c.suspect
	? `   Must not happen: ${oneLine(c.suspect, 900)}\n   The situation he says it happens in: ${c.text}`
	: `   Must come out${c.asBefore ? ', the same as before' : ''}: ${c.text}`;
const MUST_NOT = (ids: readonly string[]) => `Somebody suspected a fault in ${ids.join(', ')}. Such a case is right when what was printed shows that what must not happen did not happen there. It is "other" when it did happen, also when the situation is worded as if that had to be so.`;
const COMPARE_AT_ONCE = 5;
const ONLY_BY_ITSELF = (no: number) => `AnyAgent did not run it on the files as they were before the work. Whether command ${no} ran them itself is asked at the end.`;
/** A case whose command ran without the old files, as far as AnyAgent knows: what it printed, all that was said of it, and which files are other ones now. */
export interface IOwnRun { readonly printed: string; readonly about: string; readonly changed: readonly string[] }
/** Both results have to be copied: "they are the same" shows nothing, and AnyAgent looks whether both were printed. */
const BOTH_LINES = (ids: readonly string[]) => `AnyAgent did not run these cases on the files as they were before the work: ${ids.join(', ')}. A command of his may have done that by itself: it ran a copy of the old files in another folder (taken out of git, or copied before the work), and the finished work too, or it prints what two runs of his own, one on each, have written before. Read that command, those before it, and all it printed, for each of these cases. When it did, copy the line that came out of the old files and the line that came out of the finished work, word by word, compare the two, and give them in your JSON as well: "both":[{"case":"${ids[0]}","before":"<that line>","now":"<that line>"}]. When only one of the two was printed, when it only says that both are the same, or when no old files ran, the case is "nothing_seen". Only a case about files themselves, that they were not changed, needs no run: when none of them is among the changed files, give them as they are written in the case or the command: "unchanged":[{"case":"${ids[0]}","files":["<path>"]}].`;

/** In groups that are asked at the same time: a long list takes minutes, and more is overlooked in it. */
export function compareRequests(right: IVerdict['right'], list: LookList, printed: ReadonlyMap<string, readonly IPrinted[]>, o: { readonly message: string; readonly rules?: string; readonly known: readonly IJobSource[]; readonly changed: readonly string[]; /** A file that was there is another one now. */ readonly hasOld: boolean; /** AI-85: the line that shows it, where nothing was printed under the number of the case. */ readonly shown?: ReadonlyMap<string, IPrinted>; readonly commandOf?: (no: number) => ICommandRead | undefined; readonly language?: string }): { readonly ids: readonly string[]; readonly text: string; /** The cases for which both results have to be copied. */ readonly own: ReadonlyMap<string, IOwnRun> }[] {
	const all = [...right].map(([id, seen]) => {
		const { point, case: c } = list.caseOf(id)!;
		const had = printed.get(id) ?? [];
		const by = o.shown?.get(id);
		// (what has to be as before may be seen in a line that is not printed under its number)
		const all = by && (!had.length || c.asBefore && had.every(t => t.before === undefined && !t.now.includes(by.now))) ? [...had, by] : had;
		const isOnlyNow = o.hasOld && !!c.asBefore && all.every(t => t.before === undefined);
		const own = isOnlyNow && by?.no !== undefined && o.commandOf?.(by.no) ? by.no : undefined;
		const tries = [...all.map(t => `${printedText(t, own !== undefined && t.no === own ? ` by command ${own}` : '')}${t.stopped ? `\n   (${notEnded(t.stopped)})` : ''}`), ...(isOnlyNow ? [own !== undefined ? ONLY_BY_ITSELF(own) : 'Nobody ran it on the files as they were before the work.'] : [])].join('\n   Then again. ');
		return { id, own, text: `${id}\n   Asked for: ${oneLine(point.point, 300)}\n${mustText(c)}${tries ? `\n   ${tries}` : ''}\n   He says he saw: ${seen || '(nothing was said)'}` };
	});
	const groups = Math.ceil(all.length / COMPARE_AT_ONCE);
	return Array.from({ length: groups }, (_, i) => all.slice(Math.floor(all.length * i / groups), Math.floor(all.length * (i + 1) / groups))).map(group => {
		const own = group.filter(c => c.own !== undefined);
		const suspected = group.map(c => c.id).filter(id => list.caseOf(id)!.case.suspect);
		return {
			ids: group.map(c => c.id),
			own: new Map(own.map(c => {
				const { what, printed } = o.commandOf!(c.own!)!;
				return [c.id, { printed, about: `${list.caseOf(c.id)!.case.text}\n${what}\n${printed}`, changed: o.changed }];
			})),
			text: [
				...asked(o),
				section('THE CHANGED FILES', cutMiddle(o.changed.join(', '), LIMITS.did) || 'None.'),
				section('THE COMMANDS', commandsText(new Map(own.map(c => [c.own!, o.commandOf!(c.own!)!])))),
				section('THE CASES', group.map(c => c.text).join('\n')),
				suspected.length ? MUST_NOT(suspected) : '',
				own.length ? BOTH_LINES(own.map(c => c.id)) : '',
				o.language ? `Write "why" in ${o.language}: the user reads it.` : ''
			].filter(x => x).join('\n\n')
		};
	});
}

/** Said right after a command that printed only words of its own for these cases. */
export function ownWordsText({ command, ...output }: IOutput & { readonly command: string }, list: LookList): string {
	const shown = printedOf([{ ...output, command }], list);
	const own = [...printedOf([output], list).keys()].filter(id => !shown.has(id));
	return own.length ? `\n\nFor ${own.join(', ')} this command only printed words that stand in the command itself: nothing ran for ${own.length === 1 ? 'it' : 'them'}, so this counts for no case. Try ${own.length === 1 ? 'it' : 'them'} for real. What cannot be tried goes into "not_tried".` : '';
}

/** What the look reads of a command that ran on the old files and on the finished work. `plain`: without what AnyAgent has to say about it. */
export function bothOutputs(old: { readonly text: string; readonly plain: string }, now: { readonly text: string; readonly plain: string }, list: LookList, command?: string): string {
	const output = { text: now.plain, old: old.plain };
	const printed = [...printedOf([{ ...output, command }], list)];
	const [same, other] = [true, false].map(is => printed.filter(([, [p]]) => isSameInBoth(p) === is).map(([id]) => id).join(', '));
	return [
		old.text === now.text ? `${SAME_OUTPUT}\n${now.text}` : `${ON_OLD_FILES}\n${old.text}\n\nON THE FINISHED WORK:\n${now.text}`,
		same ? `${SAME_IN_BOTH}${same}` : '',
		other ? `${NOT_SAME}${other}` : '',
		printed.length || printedOf([output], list).size ? '' : 'No line begins with "case" and the number of one. For each case this shows, quote the line that shows it.'
	].filter(x => x).join('\n\n');
}

/** A case that was called right. `other`: what came out instead; without it, nothing that came out was seen. */
export interface IDoubt { readonly id: string; readonly other?: string }

/** The cases called right that are not, or that nobody saw. Undefined: the reply cannot be read. */
export function readCompared(reply: string, right: IVerdict['right'], own: ReadonlyMap<string, IOwnRun> = new Map()): { readonly doubts: readonly IDoubt[]; /** Of these he copied both results, and both were printed. */ readonly both: ReadonlyMap<string, string>; /** He calls them right, and gave nothing that shows it. */ readonly bare: readonly string[] } | undefined {
	const json = roleJsonIn(reply);
	if (json?.other === undefined && json?.nothing_seen === undefined) {
		return undefined;
	}
	const id = (v: unknown) => /\d+\.\d+/.exec(said(v))?.[0] ?? '';
	const other = saidObjects(json.other, 'case').map(o => ({ id: id(o.case), other: said(o.why).trim() || 'something else came out' }));
	const doubts: readonly IDoubt[] = [...other, ...saidObjects(json.nothing_seen, 'case').map(x => ({ id: id(x.case) })).filter(x => !other.some(o => o.id === x.id))].filter(d => right.has(d.id));
	const copied = new Map(saidObjects(json.both, 'case').flatMap(o => {
		const [of, before, now] = [id(o.case), said(o.before).trim(), said(o.now).trim()];
		return areBothIn(own.get(of)?.printed ?? '', before, now) ? [[of, `${before}\n${now}`] as const] : [];
	}));
	const unchanged = saidObjects(json.unchanged, 'case').filter(o => areUnchanged(saidList(o.files), own.get(id(o.case)))).map(o => id(o.case));
	const bare = [...own.keys()].filter(b => right.has(b) && !copied.has(b) && !unchanged.includes(b) && !doubts.some(d => d.id === b));
	return { doubts: [...doubts, ...bare.map(b => ({ id: b }))], both: copied, bare };
}

/** Both were printed, each at a place of its own. */
function areBothIn(printed: string, before: string, now: string): boolean {
	const [text, a, b] = [printed, before, now].map(t => t.replace(/\s+/g, ' ').trim());
	if (!a || !b) {
		return false;
	}
	for (let at = text.indexOf(a); at >= 0; at = text.indexOf(a, at + 1)) {
		if (text.slice(0, at).includes(b) || text.slice(at + a.length).includes(b)) {
			return true;
		}
	}
	return false;
}

/** Every file or folder was named before, and none of the changed files is it, or lies in it. */
function areUnchanged(files: readonly string[], run: IOwnRun | undefined): boolean {
	const paths = files.map(f => f.trim().replace(/^(?:\.\/)+/, '').replace(/\/+$/, ''));
	return !!run && paths.length > 0 && paths.every(f => /\w/.test(f) && run.about.includes(f) && !run.changed.some(c => `/${c}/`.includes(`/${f}/`) || `/${f}/`.includes(`/${c}/`)));
}
export const COPY_BOTH = (ids: readonly string[]) => `Of ${ids.join(', ')} you gave no two lines that were printed. Copy both word by word out of what its command printed, or name the case in "nothing_seen". Reply with the whole JSON once more.`;

export const LIST_FIRST = `First write your list with ${LIST_POINTS_TOOL}: every point, and the cases of each. Then try them.`;

// ----- the changes, read for faults -----

/** Trying shows what comes out for the inputs somebody thought of. What the code does for the others, and for everybody else, is seen by reading. */
export const READ_PROMPT = `You read what was changed in a project for a request, and look for faults in it. You did not do the work, and you run nothing. Somebody else tries the finished program at the same time: you look for what trying easily misses.
Go through the changes place by place, and look up in the project what you need: what a called function really does with what it gets here, and who else uses what was changed. Ask of each place:
1. Does it do what the words of the request ask for, for everything that can come here and not only for the examples in it? Look at the last line of a decision: what happens to everything nobody thought of.
2. Whom does it reach beside those it is meant for: other callers, other parts of the program, other moments? Does something change for them that nobody asked for? When it does, go through the old code of that place for them, branch by branch: when it was given nothing, when what it asked failed, when there was more than one. Each situation in which something else comes out for them now is a fault of its own, with an example of its own: who corrects the work puts right only the situations you name.
3. What becomes of data and settings that were saved before this change, and do not have what is new?
A fault is something that comes out wrong for somebody. You can name the situation, and the lines that make it go wrong, and you have followed them to their end. The situation can happen in this project as it is: its own code, whoever uses it, or its saved data lead there, and you say which. A value that nothing here ever gives is no fault. No guesses, no style, no wishes, no missing tests, nothing that was the same before the change. Most works have none.
Reply with JSON only: {"faults":[{"must":"<the situation, and what has to come out in it when all is well, as one short example; what goes wrong never stands here, it belongs in what>","from":"<what leads there in this project: the file and line that gives such a value, what its user does, or the saved file it is in>","what":"<what comes out instead, and why: the file, the line, and what the code does there>"}]}, the worst first, at most 5. When there is none: {"faults":[]}. In a text write ' for a quotation mark.`;

export interface ISuspect { readonly must: string; /** What leads there in this project. */ readonly from: string; readonly what: string }

export function readRequest(o: { readonly message: string; readonly rules?: string; readonly known: readonly IJobSource[]; readonly diff: string; readonly language?: string }): string {
	return [
		...asked(o),
		section('WHAT WAS CHANGED IN FILES', cutMiddle(o.diff, LIMITS.changes)),
		o.language ? `Write "must" and "what" in ${o.language}: the user reads them.` : ''
	].filter(x => x).join('\n\n');
}

/** Undefined: the reply cannot be read. Whoever cannot say what leads there has made it up. */
export function readSuspects(reply: string): readonly ISuspect[] | undefined {
	const json = roleJsonIn(reply);
	return json?.faults !== undefined ? saidObjects(json.faults, 'what').map(f => ({ must: said(f.must).trim(), from: said(f.from).trim(), what: said(f.what).trim() })).filter(f => f.must && f.from && f.what).slice(0, 5) : undefined;
}

/** What the records keep of them (AI-121: nobody could see afterwards whether a fault had been suspected). */
export const suspectsNote = (suspects: readonly ISuspect[]) => suspects.length ? `Suspected by whoever read the changes: ${suspects.map((s, i) => `${i + 1}) ${oneLine(s.must, 300)} He says: ${oneLine(s.what, 600)}`).join(' ')}` : 'Whoever read the changes suspects nothing.';

/**
 * What the look reads of them. Each is a case of its list. (AI-132. Seen in two real runs: he had written the fault itself
 * where what has to come out belongs. The check was told that what comes out as the case says is right, saw the fault, and
 * called it right. So what goes wrong decides, and not how the situation is worded.) (AI-121. Seen in a test run: told in between, it put the suspicion
 * off, and never came back to it. It was the fault.)
 * `isBefore`: it has not replied yet. (Seen in real runs: asked this in between, it answered this alone, and left out every case
 * of its list. The rest was asked once more, and cost a minute and a half.)
 */
export function suspectsText(suspects: readonly (ISuspect & { readonly id: string })[], isBefore = false): string {
	return `Somebody who read the changes, and tried nothing, thinks that this goes wrong. Each is a case of your list from now on:
${suspects.map(s => `- ${s.id} He says this goes wrong: ${s.what}\n  The situation: ${s.must}\n  What leads there: ${s.from}`).join('\n')}
He can be mistaken. Find out for each whether this project really leads there, and what happens then: try it with what the project itself gives, once and in the shortest way that shows it. What counts is whether what he says goes wrong really happens, however he worded the situation (at times he wrote there what goes wrong, and not what has to come out). When it happens, or something else comes out wrong there, it is "wrong", also when that was meant so, unless the words of the request ask for it. When it does not happen, and what is right comes out, it is "right". Both need the line that shows it. When nothing here leads there, it is "not_tried", and "why" says so. When it has the same cause as another case that you call wrong, its "what" can be only: same as, and the number of that case. It still needs its own line, and its own "proof" that tries this place: each place is put right and tried again by itself.${isBefore ? '\nThis does not end the check. Go on with the list. You reply once, when you are through with all of it.' : ''}`;
}
/** He names only other cases: "same as 7.3 and 7.4". */
const ONLY_SAME = /^\W*(?:the )?same (?:fault )?as\b(?:[\W\d]|\b(?:and|cases?)\b)*$/i;
/**
 * AI-130: one cause, and another place where it shows. It stays a fault of its own, in the words of whoever suspected it. (Seen
 * in a test run: three places were seen to be wrong, two of them "same as 12.1". Only the one was told to the one who did the
 * work, only that one was put right, and nobody tried the other two again: the card said that it is done.)
 */
export const placeOf = (c: ILookCase, what: string) => c.suspect && ONLY_SAME.test(what) ? c.fault ?? `${c.suspect} The situation: ${c.text}` : what;
/** AI-121 */
export const NO_NEED_OF_OLD = '(It ran on the finished work only: no case of your list has to be as before.)\n';
/** For the records: what became of a suspicion that is no fault. */
export const suspectOut = (c: ILookCase, why: string) => `Suspected, and not found wrong: ${oneLine(c.text, 300)} (${why})`;
export const NOT_LOOKED_AT = (c: ILookCase) => `Suspected by whoever read the changes, and nobody tried it: ${oneLine(c.text, 300)}`;

/** (Seen in a real run: asked for the lines of 21 cases, it ran a script of 6 minutes from the beginning, and 20 of them had come out before.) */
const ALREADY = 'What your calls have printed already counts, also a line of another case that asks for the same: give that call and that line, and run nothing again for it.';
/** Which of its calls have printed something under the number of these cases. */
function printedIn(ids: readonly string[], printed: ReadonlyMap<string, readonly IPrinted[]> | undefined): string {
	const by = new Map<number, string[]>();
	for (const id of ids) {
		for (const no of new Set(printed?.get(id)?.flatMap(p => p.no ?? []))) {
			by.set(no, [...by.get(no) ?? [], id]);
		}
	}
	return `${ALREADY}${by.size ? ` Lines with their number came out of ${[...by].sort(([a], [b]) => a - b).map(([no, of]) => `call ${no} (${of.join(', ')})`).join(', ')}.` : ''}`;
}

/** AI-114 */
export const olderRequest = (things: readonly IMaybeOlder[], known: readonly IKnownProblem[], o: { readonly message: string; readonly rules?: string; readonly known: readonly IJobSource[]; readonly language?: string; readonly ran?: readonly string[] }) => [...asked(o), olderText(things, known, o.language, o.ran)].filter(x => x).join('\n\n');
export const leftRequest = (things: readonly ILeftFault[], known: readonly IKnownProblem[], o: { readonly message: string; readonly rules?: string; readonly known: readonly IJobSource[]; readonly language?: string }) => [...asked(o), leftText(things, known, o.language)].filter(x => x).join('\n\n');

/** AI-142: what a run of the check wrote goes back, and a copy of it stays. `kept`: where it was, and where the copy is. */
export const copiesText = (kept: readonly { readonly path: string; readonly copy: string }[]) => `What this run wrote is kept here until the check is over. Read it there, and never at its place in the project, where the file from before this run is now:\n${kept.map(k => `${k.path} -> ${k.copy}`).join('\n')}`;
/** AI-143: it only says what is there. Whether it has to do with the work, the look decides. */
export const logErrorsText = (errors: readonly { readonly path: string; readonly line: string; readonly times: number }[]) => `There are errors of a program in the logs this run wrote:\n${errors.map(e => `${e.path}: ${oneLine(e.line, 300)}${e.times > 1 ? ` (${e.times} times)` : ''}`).join('\n')}`;
/** AI-142: it was told to stop because of its limit, and then it is asked for more. (Seen in 4 of 6 real runs: no command ran after that, though there were steps for it.) */
export const mayRunAgain = (steps: number) => `You were told to stop investigating. For these cases that does not hold: you have ${steps} more steps now, so run what is still needed to show them.`;

/** What the look is asked for once more: verdicts that are missing, proofs that prove nothing, and what it calls right although that was not seen, or something else was. */
export function verdictAgain({ missing, noProof, doubts, suspects, bare = [], check, broken = [], printed, older }: { /** AI-114: faults of which he has to show what came out before the work. */ readonly older?: string; readonly missing: readonly string[]; /** AI-112: what came out under the numbers of the cases. */ readonly printed?: ReadonlyMap<string, readonly IPrinted[]>; /** AI-94: entries of his reply that are no JSON. */ readonly broken?: readonly string[]; readonly noProof: readonly IFinding[]; readonly doubts: readonly IDoubt[]; readonly suspects?: string; /** AI-85: verdicts that nothing shows. `fault`: one that has no case in his list. */ readonly bare?: readonly { readonly id: string; readonly why: string; readonly fault?: string }[]; /** The whole check of the work that did not run here. */ readonly check?: IRan }): string {
	const [unseen, other] = [doubts.filter(d => d.other === undefined), doubts.filter(d => d.other !== undefined)];
	return [
		suspects ?? '',
		broken.length ? `These entries of your reply are no JSON (a quotation mark or a bracket is missing, or stands where it must not). Give each of them again, whole:\n${broken.map(b => `- ${oneLine(b, 160)}`).join('\n')}` : '',
		check ? `What the work does was not seen yet in many cases, and its own check did not run here. The one who did the work ran it like this, and it took ${Math.round(check.ms / 1000)} s:\n${cutMiddle(check.command, 1500)}\nRun it now, once, whole, with "seconds": ${Math.min(TRY_SECONDS.most, Math.max(TRY_SECONDS.usual, Math.ceil(check.ms / 500)))}. What it wrote before shows nothing. When you have to read its results from a file, do that in the same command. Then quote from it for every case it shows, right or wrong.` : '',
		bare.length ? `Nothing shows these verdicts:\n${bare.map(b => `- ${b.id}${b.fault ? ` ("${oneLine(b.fault, 120)}")` : ''}: ${b.why}`).join('\n')}\nGive for each the "call" and the "quote" that show it. ${printedIn(bare.map(b => b.id), printed)} When there is no such call yet, make it now, one for as many of them as possible. What cannot be tried goes into "not_tried", with the reason.` : '',
		unseen.length ? `You called these cases right, but nothing that came out shows it: ${unseen.map(d => d.id).join(', ')}. ${printedIn(unseen.map(d => d.id), printed)} For what has to be as before, that is a line that came out of the old files and one that came out of the finished work. Only for a case that no call of yours has shown, run a command that tries this case and no others, and prints its result on a line that begins with "case" and its number, with "before": true for what has to be as before (or let it run a copy of the old files too, and print the line of each). When a case cannot be tried, put it into "not_tried" and say why.` : '',
		other.length ? `You called these cases right, but what came out is not what the case says:\n${other.map(d => `- ${d.id}: ${d.other}`).join('\n')}\nLook at each once more. It is right only when the words of the request ask for what came out, or when it comes along with what they ask for; then say in "seen" which words. Else it is wrong, whatever the reason for it is; then give its proof.` : '',
		missing.length ? `Your reply says nothing about these cases: ${missing.join(', ')}. ${printedIn(missing, printed)} Try the others now, or say why they cannot be tried.` : '',
		noProof.length ? `These proofs do not show that something is wrong:\n${noProof.map(w => `- ${w.id} (${oneLine(w.what || w.seen, 120)}): ${w.noProof}`).join('\n')}\nLook at each once more. When it is wrong, give a command that fails now because of it, or the "call" and the "quote" that show it; when it is right, put it into "right".` : '',
		older ?? '',
		'Then reply with the same JSON for these cases only. For the others your verdict stays.'
	].filter(x => x).join('\n');
}

/**
 * AI-123: a reply that nobody can read is not asked for once more as a whole: a long one gets the same slip again. (Seen in a
 * real run: three replies of 7000 tokens each, none could be read, and 27 minutes of tries counted for nothing.)
 * `reply`: how the JSON looks; `isLast`: nothing is left after these.
 */
export function partAgain({ ids, isLast, broken, printed, reply }: { readonly ids: readonly string[]; readonly isLast: boolean; readonly broken: readonly string[]; readonly printed: ReadonlyMap<string, readonly IPrinted[]>; readonly reply?: string }): string {
	return [
		reply !== undefined ? 'Your reply could not be read as JSON, or only parts of it. What could be read counts. Give the others in small parts.' : '',
		`Give your verdict now for these cases only: ${ids.join(', ')}. ${isLast ? '' : 'You are asked for the others after that. '}${printedIn(ids, printed)} A case that you have not tried yet you try now, or you say why it cannot be tried.`,
		broken.length ? `These entries of your reply were no JSON. Give each of them again, whole:\n${broken.map(b => `- ${oneLine(b, 160)}`).join('\n')}` : '',
		isLast ? 'What you found wrong that no case is about, and have not said in a reply that could be read, belongs in it too.' : '',
		reply ?? '',
		'Reply with this JSON for the cases named here only, with nothing before or after it.'
	].filter(x => x).join('\n');
}

/** AI-123: why a case is not checked whose verdict nobody could read, with what its try printed: the user can look at that. */
export function unreadWhy(id: string, printed: ReadonlyMap<string, readonly IPrinted[]>, ended?: string): string {
	const last = printed.get(id)?.at(-1)?.now.trim();
	return `${ended ? `The check ended before it came to this: ${ended}` : 'What the check said about this could not be read'}${last ? `. Its command printed: ${oneLine(cutMiddle(last, 300))}` : ''}`;
}

export interface IFinding extends IWrong {
	readonly output?: string;
	/** Why its command shows nothing. */
	readonly noProof?: string;
	/** The one who tried it calls it right; somebody who only read what came out does not. */
	readonly isDoubt?: boolean;
	/** AI-85 */
	readonly evidence?: IEvidence;
}

/** What goes back to the one who did the work, once. */
/**
 * AI-104: what happens after it hands in again. (Seen in a real run: one wrong style took 20 minutes to put right. The whole
 * check ran twice more for it, and then AnyAgent ran everything once more itself.)
 */
const RUN_AGAIN_BY_ANYAGENT = 'What was right stays right. When you give your final answer again, AnyAgent itself runs the commands once more that showed the cases of the request, also those that were right, and tells the user what is wrong then: it does not come back to you. So you need to run only what has to do with this list: the command that showed it, and what your correction can reach. The whole check does not have to run again for it.';
const RUN_AGAIN_YOURSELF = 'What was right stays right: run the tests again at the end. Nobody looks again after this, so try each point yourself.';

/** `runsAgain`: the card lets AnyAgent run commands. */
export function findingsMessage(findings: readonly IFinding[], list: LookList, runsAgain: boolean): string {
	const points = new Map<ILookPoint, IFinding[]>();
	for (const f of findings) {
		const at = list.caseOf(f.id)!.point;
		points.set(at, [...points.get(at) ?? [], f]);
	}
	// (AI-114: a fault that is left as it is does not go back)
	const casesOf = (p: ILookPoint, fs: readonly IFinding[]) => p.cases.filter(c => !c.fault || fs.some(f => f.id === c.id));
	const texts = [...points].map(([p, fs]) => [
		`${p.n}. ${oneLine(p.point)}${p.from === 'request' ? '' : ` (${p.from})`}`,
		...fs.flatMap(f => [
			`   Wrong: ${saysToo(list.caseOf(f.id)!.case.text, f.what) ? '' : `${list.caseOf(f.id)!.case.text}. `}${f.what}${f.seen ? `\n   Seen: ${f.seen}` : ''}${f.isDoubt ? '\n   (The one who tried it calls it right all the same: judge by the words of the request.)' : ''}`,
			...(f.proof ? [`   This command shows it, it has to end with 0:\n${f.proof.split('\n').map(l => `      ${l}`).join('\n')}${f.output ? `\n   Now it prints: ${cutMiddle(f.output, 600)}` : ''}`] : f.evidence?.call.isCommand ? [`   It came out of this command${saysToo(f.seen, f.evidence.quote) ? '' : `, with the line "${oneLine(f.evidence.quote, 300)}"`}:\n${cutMiddle(f.evidence.call.what, 800).split('\n').map(l => `      ${l}`).join('\n')}`] : [])
		]),
		...(casesOf(p, fs).length > 1 ? [`   All cases of this point: ${casesOf(p, fs).map(c => c.text).join('; ')}`] : [])
	].join('\n'));
	return `Somebody else tried your work against the request. This is not as it was asked for, each with the number of its point:

${texts.join('\n\n')}

Look at each one yourself first. What is wrong, put right for all cases of the point, not only for the one that is shown. Where the work is right, leave it as it is. Put nothing else right: what was wrong before your work already and is not asked for, also a test that failed then, stays as it is, and your final answer names it in one sentence. ${runsAgain ? RUN_AGAIN_BY_ANYAGENT : RUN_AGAIN_YOURSELF} Then write your final answer anew, about the whole request. The user has read neither your first answer nor this message: tell what is done now as if for the first time, not what was wrong in between. When you left something of this list as it is, say why, so that it can be understood without this message.`;
}

/**
 * AI-115: files that were there before, and that only commands of its own have changed. (Seen in test runs: after the
 * corrections the stations of the user had one more, from a try, and the answer said that this file was untouched.)
 */
export function triesMessage(files: readonly { readonly path: string; readonly command?: string }[], changes: string): string {
	return `Commands of yours have changed ${files.length === 1 ? 'a file that was' : 'files that were'} there before, and you did not edit ${files.length === 1 ? 'it' : 'them'} yourself:
${files.map(f => `- ${f.path}${f.command ? ` (the last one: ${oneLine(f.command, 200)})` : ''}`).join('\n')}

What is different there now:
${changes || '(it cannot be shown as text)'}

What a try has left in the data of the user, or in any file the request does not want changed, goes back to exactly what it was. What belongs to the request stays. Put back now what has to go back, and look at the file once more. Then write your final answer anew, about the whole request, as if for the first time.`;
}

/** After the repair: a weak command tests something the repair could never change, and for some things there is no command. */
export const STILL_WRONG_PROMPT = `Somebody found things that were wrong in a finished work. The one who did the work went over it once more after that. You read the request first. For each thing you read what must be true, what was wrong, and the command that showed it with what it prints now, when there is one. Then follow what was changed since, and the new final answer. Say of each thing which of these it is:
- "wrong": it is still not true, or nothing that was changed deals with it. That the answer only says it is right does not count.
- "corrected": there is no command that shows it, and what was changed deals with it. (Something the answer has to say: the answer says it now.)
- "command": the command still fails, but it cannot tell: it tests something else than the case says, or it would fail whatever is changed (it never looks at the file it is about, it compares with a text nobody asked for).
- "right": only for what is marked as a doubt: it was right all along, for the words of the request ask for what came out, or it comes along with what they ask for. You can name these words.
When you are not sure, it is "wrong".
Reply with JSON only: {"things":[{"n":1,"is":"wrong","why":"<in a few words>"}]}`;

export interface IStillOpen { readonly finding: IFinding; readonly output?: string; /** Nobody saw it in a run. */ readonly isThought?: boolean }

export function stillWrongRequest(open: readonly IStillOpen[], list: LookList, corrected: string, answer: string, request: { readonly message: string; readonly rules?: string; readonly known: readonly IJobSource[] }): string {
	return [
		...asked(request),
		...open.map(({ finding: f, output, isThought }, i) => `${i + 1}.${f.isDoubt ? ' (A doubt: the one who tried it called it right.)' : isThought ? ' (A doubt: the one who tried it thinks so, but he never saw it happen. The one who did the work was not told of it.)' : ''}\n   Must be true: ${list.caseOf(f.id)!.case.text}\n   What was wrong: ${[f.what, f.seen].filter(x => x).join(' ')}\n${f.proof ? `   The command:\n${f.proof}\n   It prints now:\n${cutMiddle(output ?? '', 2000)}` : '   There is no command.'}`),
		section('WHAT WAS CHANGED SINCE', cutMiddle(corrected, LIMITS.changes) || 'No file.'),
		section('THE NEW FINAL ANSWER', cutMiddle(answer, LIMITS.answer))
	].join('\n\n');
}

/** AI-74: a case that nothing shows to be right after the corrections. `was`: what was wrong with it; `command`: what looked at it, and `prints`: what came out of that now; `says`: what that seems to show. `isUnchecked` (AI-132): the first look could not check it, and `says` is why. */
export interface IOpenAgain { readonly id: string; readonly was?: string; readonly command?: string; readonly prints?: string; readonly says?: string; readonly isUnchecked?: boolean }

/** What the second look reads beside the finished work. */
export function againText(open: readonly IOpenAgain[], corrected: string): string {
	const first = new Map<string, string>();
	return [
		section('WHAT WAS CHANGED AFTER THE FIRST LOOK', cutMiddle(corrected, LIMITS.changes) || 'No file.'),
		section('THESE CASES IN THE FIRST LOOK, AND NOW', open.map(({ id, was, command, prints, says, isUnchecked }) => {
			if (isUnchecked) {
				return `${id} It was not checked.${says ? ` Why: ${oneLine(says, 400)}` : ''}`;
			}
			const had = command && first.get(command);
			if (command && !had) {
				first.set(command, id);
			}
			return [`${id} ${was ? `It was wrong: ${oneLine(was, 500)}` : 'It was right.'}`, had ? `Its command is the one of ${had}.` : command && `Its command:\n${cutMiddle(command, 1500)}\nIt prints now:\n${cutMiddle(prints ?? '', 1500)}`, says && `Somebody who only read this says: ${oneLine(says, 400)}`].filter(x => x).join('\n   ');
		}).join('\n'))
	].join('\n\n');
}

/** By the number of the thing. Undefined: the reply cannot be read. */
export function readStillWrong(reply: string): ReadonlyMap<number, { readonly is: string; readonly why: string }> | undefined {
	const json = roleJsonIn(reply);
	return json?.things !== undefined ? new Map(saidObjects(json.things, 'n').map(c => [Number(said(c.n)), { is: said(c.is).trim().toLowerCase(), why: said(c.why).trim() }] as const)) : undefined;
}

/** AI-85: a verdict from before the last change shows nothing. The same commands run again by themselves, and only where another line comes out somebody reads it. */
export const AGAIN_PROMPT = `Cases of a finished work were tried. Then the work was corrected, and the same commands ran once more on it. You read what came out now, and say for each case what that shows. Times, numbers of a process and paths of a temporary folder are others in every run: that is no difference.
Judge by what must be true and by the words of the request, not by what came out the last time. What does not stand in the output is not shown.
For a case about a text, the text itself can stand there as one more output, as it is now: then that one counts. That a line moved, or that a command printed only a part of the text, is no difference.
Reply with JSON only, every case with its number, in exactly one of the three lists: {"right":[{"n":1,"quote":"<the line of the new output that shows it, copied exactly, with the name and the value>"}],"wrong":[{"n":2,"what":"<what comes out instead, in plain words>","quote":"<the line that shows it>"}],"not_shown":[{"n":3,"why":"<why the output does not tell>"}]}. In a text write ' for a quotation mark.`;

export interface ISeenAgain { readonly id: string; readonly now: IEvidence['call']; /** The texts it is about, as they are now. */ readonly texts?: readonly IEvidence['call'][]; /** The line that showed it before the corrections. */ readonly quote: string; /** What was wrong then. */ readonly wrong?: string }

/** (A fault beside the list has no words for what is right. Seen in a real run: it came out as before, and was called right.) */
const mustBe = ({ text, fault, asBefore }: ILookCase) => fault ? `Must be gone, whoever has caused it: ${fault}` : `Must come out${asBefore ? ', the same as before the work' : ''}: ${text}`;
export function againRequest(cases: readonly ISeenAgain[], list: LookList, o: { readonly message: string; readonly rules?: string; readonly known: readonly IJobSource[]; readonly language?: string }): string {
	const outputs = [...new Set(cases.flatMap(c => [c.now, ...c.texts ?? []]))];
	const no = (c: IEvidence['call']) => outputs.indexOf(c) + 1;
	return [
		...asked(o),
		...outputs.map((c, i) => section(`OUTPUT ${i + 1}`, `$ ${cutMiddle(c.what, 1500)}\n${c.old !== undefined ? `ON THE FILES FROM BEFORE THE WORK:\n${cutMiddle(c.old, 6000)}\n\nNOW:\n` : ''}${cutMiddle(c.text, c.isCommand ? 16_000 : 40_000)}`)),
		section('THE CASES', cases.map((c, i) => `${i + 1}. (output ${no(c.now)}${c.texts?.length ? `; the text itself: output ${c.texts.map(no).join(', ')}` : ''})\n   ${mustBe(list.caseOf(c.id)!.case)}\n   Before the corrections: ${c.wrong ? `wrong, ${oneLine(c.wrong, 400)}` : 'right'}, shown by: ${oneLine(c.quote, 400)}`).join('\n')),
		o.language ? `Write "what" and "why" in ${o.language}: the user reads them.` : ''
	].filter(x => x).join('\n\n');
}

/** By the number of the case. Undefined: the reply cannot be read. */
export function readAgain(reply: string): ReadonlyMap<number, { readonly is: 'right' | 'wrong' | 'not_shown'; readonly quote: string; readonly what: string }> | undefined {
	const json = roleJsonIn(reply);
	if (!json || !['right', 'wrong', 'not_shown'].some(k => json[k] !== undefined)) {
		return undefined;
	}
	return new Map((['not_shown', 'right', 'wrong'] as const).flatMap(is => saidObjects(json[is], 'n').map(o => [Number(/\d+/.exec(said(o.n))?.[0]), { is, quote: said(o.quote).trim(), what: said(is === 'not_shown' ? o.why : o.what).trim() }] as const)));
}

/** Quotes that show nothing: it is asked for them once more. */
/** Why a fault is not gone: the program sees it, and asks once. */
export const SAME_LINE = 'before the corrections this very line showed what goes wrong. When it still goes wrong, the case is in "wrong"';
export const quoteAgain = (bare: readonly { readonly n: number; readonly why: string }[]) => `Nothing shows these verdicts:\n${bare.map(b => `- ${b.n}: ${b.why}`).join('\n')}\nReply with the same JSON for these cases only, each with a line of the new output that shows it. When no line shows it, put the case into "not_shown".`;

// ----- the end -----

export const NOBODY_LOOKED = 'Nobody else looked at the finished work';
/** What the AI reads each time a command is refused that changes something. */
export const GO_ON_WITHOUT = 'Run commands is off for this card: a build, a test or a commit does not run here. Do not ask for another one. Write everything that can be written without it, read your changes through once, then give your final answer and say what was not built, tested or committed.';
/** What the user can do about it. */
const TRY_IT = '"Not checked" does not mean wrong. Try what matters to you.';
/** AI-121: what nobody ran again is said, and not called checked. */
export const REST_WAS_READ = 'What your request does not name was not run again. The changes were read for faults.';
export const REST_NOT_READ = 'What your request does not name was not run again, and the changes were not read for faults.';
/** So many cases are named that were not checked. */
const NAMED = 8;

/** The answer the user reads: the text of the AI, and under it what is open and what was not checked. When it failed, that comes first. */
export function oneAiAnswer(text: string, job: IJob, step: IJobStep): string {
	// (a run that ended before the second check: what the first one could not try is not checked)
	const failed = job.end?.state === 'not_done' ? runOutcome(job) : undefined;
	if (failed) {
		// (it may say that all is well)
		return [outcomeText(failed), text.trim() ? `${SAID_LAST}\n${text.trim()}` : ''].filter(x => x).join('\n\n');
	}
	const plain = key(text);
	const isNew = (line: string) => !plain.includes(key(line));
	const open = openPoints(job).filter(isNew);
	const unchecked = (step.attempts.findLast(a => a.check.length > 0)?.check ?? []).flatMap(r => {
		const c = r.got !== 'pass' && r.got !== 'fail' ? step.cases.find(x => x.id === r.id) : undefined;
		const said = c && caseInWords(c.what, r.got, r.why);
		return said ? [oneLine(said.why ? `${said.text}: ${said.why}` : said.text)] : [];
	});
	const [older, left] = [olderIn(job), leftIn(job)].map(all => all.filter(isNew));
	const nobody = step.state === 'unproven' && step.stateWhy ? [step.stateWhy] : [];
	const more = unchecked.length > NAMED + 2 ? [`and ${unchecked.length - NAMED} more: the list of the task names them all`] : [];
	// (the AI may begin with "all is checked": how much of what the user asked for nobody could check stands before that)
	const { head: unseen, stopped } = unchecked.length ? runOutcome(job) ?? {} : {};
	const parts = [
		unseen ? `${unseen} The end of this answer names what.${stopped ? ` ${stopped}` : ''}` : '',
		text.trim(),
		open.length ? `Not finished:\n${bullets(open)}` : '',
		unchecked.length || nobody.length ? `Not checked:\n${bullets([...nobody, ...more.length ? unchecked.slice(0, NAMED) : unchecked, ...more])}\n\n${TRY_IT}` : '',
		left.length ? `New problem found (it came with this work, and what you asked for is right without it):\n${bullets(left)}` : '',
		older.length ? `Also found, not repaired (it was wrong before this work too, and the request does not name it):\n${bullets(older)}` : ''
	].filter(x => x);
	// (nothing is added to the answer of a run where all is well: another card may go on with it. The notes of the run have it always)
	const rest = parts.length > 1 ? job.notes.findLast(n => n.text === REST_WAS_READ || n.text === REST_NOT_READ)?.text : undefined;
	return [...parts, ...(rest ? [rest] : [])].join('\n\n');
}
