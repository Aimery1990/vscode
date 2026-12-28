/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAgentLoopTool } from '../agentLoop.js';
import { IJob, IJobCase, IJobStep } from './jobModel.js';
import { IJobSource, partOfRequest, termsOf } from './jobPrompts.js';
import { openPoints } from './jobText.js';
import { roleJsonIn } from './roleJson.js';
import { bullets, cutMiddle, numberedPoints, oneLine, said, saidList, saidObjects, section } from './textParts.js';

/*
 * AI-66: the texts of the flow in which one AI does the whole job in one conversation, and another one looks at the
 * finished work once (browser/orchestration/oneAi.ts).
 */

// ----- the one who does the work -----

export const ONE_AI_RULES = `HOW YOU WORK
You do the whole job yourself in this conversation, from the first look to the answer.
1. Read the request word by word, and every document it names to its end. Each thing it asks for counts, also the small ones: names, texts, limits, the order, what happens with empty, old or wrong input.
2. Before you change something, read it and the places that use it.
3. Make all the changes first. Do not test after each one.
4. Then test the whole: run the real program the way the user will use it, and the tests, the build and the checks the project has. Try every case a sentence names or implies, not only one example of it.
5. When a check fails, first find out which of the two is wrong, the work or the check. Repair that, and run again what the repair touches. A command that takes long is run again only when something it looks at has changed.
6. What nobody asked for stays as it is: names, texts, output, files, and the data of the user. What you make up to try something, or as an example, never goes into his data. "Stays as it is" means the very same output for the same input: keep what came out before you change anything, and compare.
7. You are done when everything that was asked for is there and you have seen it work. Then write the final answer: what is done, what you saw when you tried it, and plainly what is not done or was not tried.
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
/** The longest a command of the look may take, and how long it gets when nothing else is said. */
export const TRY_SECONDS = { most: 900, usual: 120 };

/** The list is written from the words of the user alone, before anybody knows how the work is done: what must come out is fixed then. */
export const LIST_PROMPT = `You write down what has to be true when a request is done. Somebody else does the work meanwhile. Later the finished work is tried against your list: what is not in it is not found, and what is too much in it costs time. Call ${LIST_POINTS_TOOL} with the whole list; no other text.
- What the request names and you do not have yet (a document, a folder with notes, a ticket) you read first, to its end. Not the code: it is being changed right now, and your list is about what was asked for, not about how it is done.
- Go through the request, and through each document it names, from the first line to the last. Each thing asked for is one point: each control, option, place, limit, number, text, and each thing the user wants to be told.
- Under every point stand the cases its words name or imply. "Whoever is late, ill or absent" is three cases. "A stage that has not been ridden" is two: one that comes later and one that does not exist. "Everywhere" is one case for each place there is. Look at the words for: each thing in a list, one and many, none, the limit itself and just beside it, old data, wrong input, two of the new things together.
- A case is a small example: what is there, what is done, and exactly what must come out ("three bookings of 1.5 h in March, one of them taken out: the sum for March is 3 h"). As strictly as the words: "stays exactly as it is" is the very same output as before the work, also when the new things are used, not "still works".
- No case without words for it. Where the request leaves open what happens, there is no case. Two cases that would find the same fault are one.
- Tests or a description that are asked for are one case each: they are there for the new things, and all tests pass. What exactly they cover is not your matter.`;

export const LOOK_PROMPT = `HOW YOU LOOK AT FINISHED WORK
You did not do this work: somebody else did, and says that it is finished. You find out whether it is what the user asked for. You have a list of points and cases that was written from the request before the work was seen. You change nothing in the project. What a command changes in the files of the project is put back right after it: everything that belongs to one try stands in one command.
Try every case for real: run the program, call the function, and compare what comes out with what the case says must come out. Many cases fit into one command, but print each result on a line that begins with its case number: the value itself as it came out, not only whether it is right. A test of the project proves only what it compares, and a comment or a name in the code proves nothing. What a point says about a text is read in the text. When you see that a case the request has words for is missing, add it with ${LIST_POINTS_TOOL}.
"As before" is never seen in the code, only in what comes out: run the same command on the same input twice, once with "before": true (then the files are what they were before the work), and compare what the two print. That the code of one place is unchanged says nothing: what it gets from the others may be different now. For a file in the list take inputs the changed lines have to do with, also odd ones: something missing, empty, old.
What the list says must come out was fixed before the work: do not make it weaker because the work does something else. Only when the words of the request really say it differently, the words count.
What the other one ran on these very files with what came out, when there is such a list, counts as seen: do not run it again, and try what it does not show.
Only what you saw counts. No wishes of your own, no style, no tests or notes that nobody asked for.`;

const RIGHT = `{"right":[{"case":"1.1","seen":"<what came out, copied, in a few words; for "as before": what came out before and what comes out now>"}],`;

export const LOOK_REPLY = `When you are through, reply with JSON only, no other text. Every case number of your list is in exactly one of the three lists:
${RIGHT}
"wrong":[{"case":"2.1","what":"<what is missing or wrong, in plain words>","seen":"<what you did and what came out instead>","proof":"<a shell command for the project folder that ends with 0 when this is right, and fails now>"}],
"not_tried":[{"case":"3.1","why":"<why it could not be tried>"}]}
A proof is short and tests exactly this case, by what comes out and not by how the code is written. It leaves the project as it is. When something has to be as before, what came out before stands in the command. For something the final answer has to say, the text of that answer is in "$ANSWER".`;

const LOOK_REPLY_READING = `When you are through, reply with JSON only, no other text. Every case number of your list is in exactly one of the three lists:
${RIGHT}
"wrong":[{"case":"2.1","what":"<what is missing or wrong, in plain words>","seen":"<where you looked and what is there instead>"}],
"not_tried":[{"case":"3.1","why":"<why it could not be seen>"}]}`;

/** `commands`: the run may run commands. */
export const lookPrompt = (commands: boolean) => `${LOOK_PROMPT}\n${commands ? `${ANSWER_ASIDE}\n` : ''}${lookReply(commands)}`;
/** Who has read why something is well as it is easily finds so too. */
const ANSWER_ASIDE = `You do not get to read what the other one says about the work. For the points about what the user wants to be told, the final answer is in the variable ANSWER of every command: printf '%s' "$ANSWER".`;
export const lookReply = (commands: boolean) => commands ? LOOK_REPLY : LOOK_REPLY_READING;

export function lookTools(o: { readonly commands: boolean; readonly shell?: string; readonly programs?: string }): IAgentLoopTool[] {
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
							cases: { type: 'array', items: { type: 'string' }, description: 'Every case the point names or implies: what is there, what is done, and exactly what must come out.' }
						},
						required: ['from', 'point', 'cases']
					}
				}
			},
			required: ['points']
		}
	}, ...(o.commands ? [{
		name: TRY_COMMAND_TOOL,
		description: `Runs a command in the project folder and gives back what it printed and its exit code.${o.shell ? ` The shell: ${o.shell}.` : ''}${o.programs ? ` There are: ${o.programs}.` : ''} What it changes in the files of the project is put back right after it; a command that changes some runs twice for that.`,
		inputSchema: {
			type: 'object',
			properties: {
				command: { type: 'string' },
				before: { type: 'boolean', description: 'true: it runs on the files as they were before the work. After it the finished work is there again. What was built and git ignores stays as it is now: for a program that has to be built, copy the project to a temporary folder in the same command and build it there.' },
				seconds: { type: 'number', description: `How long it may take (${TRY_SECONDS.usual} when not given, at most ${TRY_SECONDS.most}).` }
			},
			required: ['command']
		}
	}] : [])];
}

const LIMITS = { request: 60_000, known: 120_000, changes: 60_000, answer: 20_000, did: 6_000, project: 12_000, ran: 24_000 };

/** A command of the one who did the work, with what came out. */
export interface IRan { readonly command: string; readonly output: string; readonly ms: number }

/** What the list is written from. */
export function listRequest(o: { readonly message: string; readonly rules?: string; readonly known: readonly IJobSource[]; readonly list?: string; readonly language?: string }): string {
	return [
		...asked(o),
		section('THE PROJECT (background: it asks for nothing)', cutMiddle(o.known.filter(k => k.kind === 'project').map(k => k.text.trim()).join('\n\n'), LIMITS.project)),
		section('THE LIST OF AN EARLIER RUN (add what is missing)', o.list ?? ''),
		o.language ? `Write "cases" in ${o.language}: the user reads them.` : ''
	].filter(x => x).join('\n\n');
}

const asked = (o: { readonly message: string; readonly rules?: string; readonly known: readonly IJobSource[] }) => [
	section('THE REQUEST', cutMiddle(o.message, LIMITS.request)),
	section('THE RULES OF THE USER', cutMiddle(o.rules ?? '', LIMITS.request)),
	section('WHAT THE REQUEST NAMES (as it was before the work)', cutMiddle(partOfRequest(o.known).map(k => `--- ${k.name} ---\n${k.text.trim()}`).join('\n\n'), LIMITS.known)),
	section('WHAT THINGS ARE CALLED HERE (it asks for nothing)', termsOf(o.known))
];

export function lookRequest(o: { readonly message: string; readonly rules?: string; readonly known: readonly IJobSource[]; readonly diff: string; readonly did: readonly string[]; /** Only when there are no commands to print it with. */ readonly answer?: string; readonly ran?: readonly IRan[]; readonly list?: string; readonly language?: string }): string {
	return [
		...asked(o),
		section('WHAT WAS CHANGED IN FILES', cutMiddle(o.diff, LIMITS.changes) || 'Nothing.'),
		section('WHAT ELSE WAS DONE', cutMiddle(bullets(o.did), LIMITS.did)),
		section('THE FINAL ANSWER OF THE ONE WHO DID IT (the user reads it)', cutMiddle(o.answer ?? '', LIMITS.answer)),
		section('WHAT THE OTHER ONE RAN ON THESE VERY FILES (it takes long)', cutMiddle((o.ran ?? []).map(r => `$ ${cutMiddle(r.command, 1500)}\n(${Math.round(r.ms / 1000)} s)\n${cutMiddle(r.output, 3000)}`).join('\n\n'), LIMITS.ran)),
		section('THE LIST', o.list ?? ''),
		o.language ? `Write "cases", "what" and "why" in ${o.language}: the user reads them.` : ''
	].filter(x => x).join('\n\n');
}

// ----- the list -----

export interface ILookCase { readonly id: string; readonly text: string }
export interface ILookPoint { readonly n: number; readonly from: string; readonly point: string; readonly cases: ILookCase[] }

/** Letters and digits only, for comparing words that were copied. */
const key = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** "2.3 a second booking ..." */
const OWN_NUMBER = /^\(?\d+\.\d+[.:)]*\s+(?=\S)/;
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

const BESIDE = 'Nothing else is wrong';

export class LookList {
	readonly points: ILookPoint[] = [];
	private readonly besides = new Map<string, string>();

	/** What the tool was called with goes in. The text is what the model reads. */
	add(args: Readonly<Record<string, unknown>>, documents: readonly { readonly name: string; readonly text: string }[]): { readonly text: string; readonly isError?: boolean; /** No numbered point of a document is missing. */ readonly complete?: boolean } {
		const before = this.size;
		const points = typeof args.points === 'string' ? listIn(args.points) : args.points;
		if (!points) {
			return { text: 'Nothing was added: "points" was a text that is no valid JSON. Send it again as a list, not as a text; quotation marks inside a text need a backslash.', isError: true };
		}
		const given = saidObjects(points, 'point').map(p => ({ from: said(p.from).trim(), point: said(p.point).trim(), cases: saidList(p.cases).map(c => c.trim()).filter(c => c) }));
		// (numbers of its own would not fit the ones given here, and a verdict would be about another case)
		const all = given.flatMap(p => p.cases);
		const own = all.length > 2 && all.filter(c => OWN_NUMBER.test(c)).length > all.length / 2;
		for (const { from, point, cases } of given) {
			// (a case that has its number here already is that case, and not a new one)
			const fresh = cases.filter(c => !this.isListed(c));
			if (!point || (cases.length && !fresh.length)) {
				continue;
			}
			const had = this.points.find(x => key(x.point) === key(point));
			const to: ILookPoint = had ?? { n: this.points.length + 1, from: from || 'request', point, cases: [] };
			if (!had) {
				this.points.push(to);
			}
			for (const text of cases.length || had ? own || fresh.length < cases.length ? fresh.map(c => c.replace(OWN_NUMBER, '')) : cases : [point]) {
				if (!this.points.some(x => x.cases.some(c => key(c.text) === key(text)))) {
					to.cases.push({ id: `${to.n}.${to.cases.length + 1}`, text });
				}
			}
		}
		if (this.size === before && all.some(c => this.isListed(c))) {
			return { text: `These cases are in your list already. Your list:\n${this.text()}` };
		}
		if (this.size === before) {
			return { text: 'Nothing was added. Give "points", each with its words ("point") and its "cases".', isError: true };
		}
		const missing = this.missing(documents);
		return { text: `Your list:\n${this.text()}${missing.length ? `\n\nNot in your list yet: ${missing.join('; ')}. Add each of them that this request asks for, then go on.` : ''}`, ...(missing.length ? {} : { complete: true }) };
	}

	/** "1.2 the kind is ...", and case 1.2 says so. */
	private isListed(text: string): boolean {
		const had = this.caseOf(/^\(?(\d+\.\d+)/.exec(text)?.[1] ?? '');
		const words = (t: string) => new Set(t.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
		const [a, b] = [words(text.replace(OWN_NUMBER, '')), words(had?.case.text ?? '')];
		return !!had && [...a].filter(w => b.has(w)).length * 2 >= Math.min(a.size, b.size);
	}

	/** Something is wrong that no case is about: it gets one, and its number is given back. */
	also(what: string): string {
		let to = this.points.find(p => p.point === BESIDE);
		if (!to) {
			this.points.push(to = { n: this.points.length + 1, from: 'AnyAgent', point: BESIDE, cases: [] });
		}
		const had = this.besides.get(key(what));
		const id = had ?? `${to.n}.${to.cases.length + 1}`;
		if (!had) {
			this.besides.set(key(what), id);
			to.cases.push({ id, text: `Beside the cases above${to.cases.length ? ` (${to.cases.length + 1})` : ''}` });
		}
		return id;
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
		return this.points.map(p => `${p.n}. (${p.from}) ${oneLine(p.point, 300)}\n${p.cases.map(c => `   ${c.id} ${c.text}`).join('\n')}`).join('\n');
	}
}

const DATA_FILE = /\.(?:jsonl?|ndjson|csv|tsv|xml|ya?ml|db|sqlite3?|xlsx?)$/i;
const NO_DATA = /(?:^|[/\\])(?:package|tsconfig|composer|manifest)[^/\\]*\.json$|\.config\.\w+$|\block\b/i;
/** Tests, texts and settings: nobody calls them. */
const NO_CODE = /(?:^|[/\\])(?:tests?|__tests__|specs?|docs?)[/\\]|(?:^|[/\\])test_[^/\\]*$|[._-](?:test|spec)s?\.\w+$|\.(?:md|txt|rst|adoc|lock|jsonl?|ya?ml|toml|ini|cfg)$/i;

/** Up to `most` files each for itself, the others together. */
const upTo = (most: number, files: readonly string[]) => files.length > most ? [...files.slice(0, most - 1), files.slice(most - 1).join(', ')] : files;

/**
 * What every work is looked at for, whatever the request says: the files that were there and are different now still do
 * everything else as before, and nothing made up is in the data of the user.
 */
export function pointsOfChanges(changed: readonly { readonly path: string; readonly before?: string; readonly after?: string }[]): Record<string, unknown> | undefined {
	const files = changed.filter(f => f.before !== undefined && f.after !== undefined).map(f => f.path);
	const data = files.filter(f => DATA_FILE.test(f) && !NO_DATA.test(f));
	const code = files.filter(f => !data.includes(f) && !NO_CODE.test(f));
	const points = [
		{ from: 'AnyAgent', point: 'Everything else is as before', cases: upTo(10, code).map(f => `${f}: what the request does not speak of gives the very same as before the work`) },
		{ from: 'AnyAgent', point: 'The data of the user is still his', cases: upTo(6, data).map(f => `${f}: everything that was in it before is still in it, and what is new in it the request asks for by its words; nothing was added as an example`) }
	].filter(p => p.cases.length);
	return points.length ? { points } : undefined;
}

// ----- the verdict -----

export interface IWrong { readonly id: string; readonly what: string; readonly seen: string; readonly proof?: string }
export interface IVerdict {
	/** What was seen, by the number of the case. */
	readonly right: ReadonlyMap<string, string>;
	readonly wrong: readonly IWrong[];
	readonly notTried: readonly { readonly id: string; readonly why: string }[];
}
/** One reply. */
export interface IVerdictReply extends IVerdict {
	readonly wrong: IWrong[];
	/** What is wrong and has no number of the list. */
	readonly beside: readonly IWrong[];
	/** Every case it names. */
	readonly says: ReadonlySet<string>;
}

/** The reply as a verdict on every case; a text: what is wrong with the reply. */
export function readVerdict(reply: string, list: LookList): IVerdictReply | string {
	const json = roleJsonIn(reply);
	if (!json || !['right', 'wrong', 'not_tried'].some(k => json[k] !== undefined)) {
		return 'That was not the JSON asked for.';
	}
	const id = (v: unknown) => /\d+\.\d+/.exec(said(v))?.[0] ?? '';
	const known = (x: string) => !!list.caseOf(x);
	const faults = saidObjects(json.wrong, 'case').map(w => ({ id: id(w.case), what: said(w.what).trim(), seen: said(w.seen).trim(), proof: said(w.proof).trim() || undefined })).filter(w => w.what || w.seen);
	const wrong = faults.filter(w => known(w.id));
	const isWrong = new Set(wrong.map(w => w.id));
	const notTried = saidObjects(json.not_tried, 'case').map(w => ({ id: id(w.case), why: said(w.why).trim() })).filter(w => known(w.id) && !isWrong.has(w.id));
	const open = new Set([...isWrong, ...notTried.map(w => w.id)]);
	const right = new Map(saidObjects(json.right, 'case').map(r => [id(r.case), said(r.seen)] as const).filter(([x]) => known(x) && !open.has(x)));
	return { right, wrong, notTried, beside: faults.filter(w => !known(w.id)).map(w => ({ ...w, what: w.what || w.seen })), says: new Set([...right.keys(), ...open]) };
}

/** A later verdict on some of the cases, put over the one before. */
export function laterVerdict(before: IVerdict | undefined, now: IVerdict): IVerdict {
	const said = new Set([...now.right.keys(), ...now.wrong.map(w => w.id), ...now.notTried.map(w => w.id)]);
	const stays = <T extends { readonly id: string }>(all: readonly T[] = []) => all.filter(w => !said.has(w.id));
	return { right: new Map([...[...before?.right ?? []].filter(([id]) => !said.has(id)), ...now.right]), wrong: [...stays(before?.wrong), ...now.wrong], notTried: [...stays(before?.notTried), ...now.notTried] };
}

/** A case where something else was seen, and nothing new was said about it after that, is not right: nobody knows. */
export function notSeen(v: IVerdict, other: ReadonlyMap<string, string> | undefined): IVerdict {
	const doubt = [...other ?? []].filter(([id]) => v.right.has(id));
	return doubt.length ? { ...v, right: new Map([...v.right].filter(([id]) => !other!.has(id))), notTried: [...v.notTried, ...doubt.map(([id, why]) => ({ id, why: `Something else was seen than has to come out: ${why}` }))] } : v;
}

/** The cases a verdict says nothing of. */
export function withoutVerdict(v: IVerdict, list: LookList): string[] {
	const has = new Set([...v.right.keys(), ...v.wrong.map(w => w.id), ...v.notTried.map(w => w.id)]);
	return list.ids().filter(id => !has.has(id));
}

/** Who tried something easily finds a reason why it is right after all. Somebody who only reads both texts has none. */
export const COMPARE_PROMPT = `Somebody tried a finished work case by case and called all these cases right. For each case you read what must come out, what was printed when he tried it, and what he says he saw. You compare them, word by word. Nothing else: you do not know the work, and you need no reasons.
Name every case where something else was seen than must come out: something is there that must not be there, something is missing that was said to be missing, or a value, a text or an order is another one. What was printed counts more than what he says: he easily leaves out what does not fit, or finds a reason why it is fine as well. Name it all the same. The words that asked for it count as well as the case. And when the case says what must come out, or that it is as before, but he only says how the code is or that it was not changed, name it too.
What was printed can be cut, and what he says is short: what is not in it is no difference. Other words for the same thing are none either. When it was tried several times, the last time counts. When all cases are right, which is usual, you are done quickly.
Reply with JSON only: {"other":[{"case":"1.2","why":"<what must come out, and what was seen instead, in a few words>"}]}. When all are the same: {"other":[]}`;

/** A line that begins with the number of a case: "--- 4.2: {...}", "case 1.5 ok". */
const CASE_LINE = /^\W{0,8}(?:(?:case|test|check|ok|pass(?:ed)?|fail(?:ed)?|not ok)\b\W{0,4})?(\d+\.\d+)[a-z]?(?![\d.]*\d)/i;

/** What the commands printed for each case, as it was printed: the last two times. */
export function printedOf(outputs: readonly string[], list: LookList): ReadonlyMap<string, string> {
	const all = new Map<string, string[]>();
	for (const output of outputs) {
		const now = new Map<string, string[]>();
		let lines: string[] | undefined;
		for (const line of output.split('\n')) {
			const id = CASE_LINE.exec(line)?.[1];
			if (id !== undefined) {
				lines = list.caseOf(id) ? now.get(id) ?? [] : undefined;
				if (lines) {
					now.set(id, lines);
				}
			}
			if (lines && lines.length < 12) {
				lines.push(line);
			}
		}
		now.forEach((ls, id) => all.set(id, [...all.get(id) ?? [], cutMiddle(ls.join('\n').trim(), 700)]));
	}
	return new Map([...all].map(([id, texts]) => [id, texts.slice(-2).join('\n   Then again: ')]));
}

const COMPARE_AT_ONCE = 12;

/** In groups that are asked at the same time: a long list takes minutes, and more is overlooked in it. */
export function compareRequests(v: IVerdict, list: LookList, outputs: readonly string[] = []): string[] {
	const printed = printedOf(outputs, list);
	const all = [...v.right].map(([id, seen]) => {
		const { point, case: c } = list.caseOf(id)!;
		return `${id}\n   Asked for: ${oneLine(point.point, 300)}\n   Must come out: ${c.text}${printed.has(id) ? `\n   Printed: ${printed.get(id)}` : ''}\n   He says he saw: ${seen || '(nothing was said)'}`;
	});
	const groups = Math.ceil(all.length / COMPARE_AT_ONCE);
	return Array.from({ length: groups }, (_, i) => all.slice(Math.floor(all.length * i / groups), Math.floor(all.length * (i + 1) / groups)).join('\n'));
}

/** The cases called right that were seen otherwise. Undefined: the reply cannot be read. */
export function readCompared(reply: string, v: IVerdict): { readonly id: string; readonly why: string }[] | undefined {
	const json = roleJsonIn(reply);
	return json?.other !== undefined ? saidObjects(json.other, 'case').map(o => ({ id: /\d+\.\d+/.exec(said(o.case))?.[0] ?? '', why: said(o.why).trim() })).filter(o => v.right.has(o.id)) : undefined;
}

export const LIST_FIRST = `First write your list with ${LIST_POINTS_TOOL}: every point, and the cases of each. Then try them.`;

/** What the look is asked for once more: verdicts that are missing, proofs that prove nothing, what was seen otherwise. */
export function verdictAgain(missing: readonly string[], noProof: readonly IFinding[], other?: ReadonlyMap<string, string>): string {
	return [
		other?.size ? `You called these cases right, but what you saw is not what the case says:\n${[...other].map(([id, why]) => `- ${id}: ${why}`).join('\n')}\nTry each once more. When something else comes out than the case says, also something more, it is wrong, whatever the reason for it is; then give its proof. It is right only when exactly that comes out, or when the words of the request ask for something else than the case; then say in "seen" which words.` : '',
		missing.length ? `Your reply says nothing about these cases: ${missing.join(', ')}. Try them now, or say why they cannot be tried.` : '',
		noProof.length ? `These proofs do not show that something is wrong:\n${noProof.map(w => `- ${w.id} (${oneLine(w.what || w.seen, 120)}): ${w.noProof}`).join('\n')}\nLook at each once more. When it is wrong, give a command that fails now because of it; when it is right, put it into "right".` : '',
		'Then reply with the same JSON for these cases only. For the others your verdict stays.'
	].filter(x => x).join('\n');
}

export interface IFinding extends IWrong {
	readonly output?: string;
	/** Why its command shows nothing. */
	readonly noProof?: string;
}

/** What goes back to the one who did the work, once. */
export function findingsMessage(findings: readonly IFinding[], list: LookList): string {
	const points = new Map<ILookPoint, IFinding[]>();
	for (const f of findings) {
		const at = list.caseOf(f.id)!.point;
		points.set(at, [...points.get(at) ?? [], f]);
	}
	const texts = [...points].map(([p, fs], i) => [
		`${i + 1}. ${oneLine(p.point)}${p.from === 'request' ? '' : ` (${p.from})`}`,
		...fs.flatMap(f => [
			`   Wrong: ${list.caseOf(f.id)!.case.text}. ${f.what}${f.seen ? `\n   Seen: ${f.seen}` : ''}`,
			...(f.proof ? [`   This command shows it, it has to end with 0:\n${f.proof.split('\n').map(l => `      ${l}`).join('\n')}${f.output ? `\n   Now it prints: ${cutMiddle(f.output, 600)}` : ''}`] : [])
		]),
		...(p.cases.length > 1 ? [`   All cases of this point: ${p.cases.map(c => c.text).join('; ')}`] : [])
	].join('\n'));
	return `Somebody else tried your work against the request. This is not as it was asked for:

${texts.join('\n\n')}

Look at each one yourself first. What is wrong, put right for all cases of the point, not only for the one that is shown. Where the work is right, leave it as it is and say in your answer why. What was right stays right: run the tests again at the end. Nobody looks again after this, so try each point yourself. Then give your final answer to the whole request, not only about these points.`;
}

/** After the repair: a weak command tests something the repair could never change, and for some things there is no command. */
export const STILL_WRONG_PROMPT = `Somebody found things that were wrong in a finished work. The one who did the work went over it once more after that. For each thing you read what must be true, what was wrong, and the command that showed it with what it prints now, when there is one. Then follow what was changed since, and the new final answer. Say of each thing which of these it is:
- "wrong": it is still not true, or nothing that was changed deals with it. That the answer only says it is right does not count.
- "corrected": there is no command that shows it, and what was changed deals with it. (Something the answer has to say: the answer says it now.)
- "command": the command still fails, but it cannot tell: it tests something else than the case says, or it would fail whatever is changed (it never looks at the file it is about, it compares with a text nobody asked for).
When you are not sure, it is "wrong".
Reply with JSON only: {"things":[{"n":1,"is":"wrong","why":"<in a few words>"}]}`;

export interface IStillOpen { readonly finding: IFinding; readonly output?: string }

export function stillWrongRequest(open: readonly IStillOpen[], list: LookList, corrected: string, answer: string): string {
	return [
		...open.map(({ finding: f, output }, i) => `${i + 1}.\n   Must be true: ${list.caseOf(f.id)!.case.text}\n   What was wrong: ${[f.what, f.seen].filter(x => x).join(' ')}\n${f.proof ? `   The command:\n${f.proof}\n   It prints now:\n${cutMiddle(output ?? '', 2000)}` : '   There is no command.'}`),
		section('WHAT WAS CHANGED SINCE', cutMiddle(corrected, LIMITS.changes) || 'No file.'),
		section('THE NEW FINAL ANSWER', cutMiddle(answer, LIMITS.answer))
	].join('\n\n');
}

/** By the number of the thing. Undefined: the reply cannot be read. */
export function readStillWrong(reply: string): ReadonlyMap<number, { readonly is: string; readonly why: string }> | undefined {
	const json = roleJsonIn(reply);
	return json?.things !== undefined ? new Map(saidObjects(json.things, 'n').map(c => [Number(said(c.n)), { is: said(c.is).trim().toLowerCase(), why: said(c.why).trim() }] as const)) : undefined;
}

// ----- the end -----

export const NOBODY_LOOKED = 'Nobody else looked at the finished work';

const caseOfStep = (c: IJobCase) => oneLine(c.what);

/** The answer the user reads: the text of the AI, and under it what is open and what was not checked. */
export function oneAiAnswer(text: string, job: IJob, step: IJobStep): string {
	// (a run that ended before the second check: what the first one could not try is not checked)
	const last = step.attempts.findLast(a => a.check.length > 0);
	const plain = key(text);
	const isNew = (line: string) => !plain.includes(key(line));
	const open = openPoints(job).filter(isNew);
	const unchecked = (last?.check ?? []).filter(r => r.got !== 'pass' && r.got !== 'fail').map(r => {
		const c = step.cases.find(x => x.id === r.id);
		return c ? `${caseOfStep(c)}${r.why ? `: ${oneLine(r.why)}` : ''}` : '';
	}).filter(x => x);
	const nobody = step.state === 'unproven' && step.stateWhy?.startsWith(NOBODY_LOOKED) ? [step.stateWhy] : [];
	return [
		text.trim(),
		open.length ? `Not finished:\n${bullets(open)}` : '',
		unchecked.length || nobody.length ? `Not checked:\n${bullets([...nobody, ...unchecked])}` : ''
	].filter(x => x).join('\n\n');
}
