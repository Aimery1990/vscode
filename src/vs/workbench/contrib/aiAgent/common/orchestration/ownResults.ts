/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { mostlyIn } from './evidence.js';
import { roleJsonIn } from './roleJson.js';
import { cutMiddle, oneLine, said, saidObjects, section } from './textParts.js';

/*
 * AI-83: the one who did the work says that it is finished, and his own last results show that a part of it is not. (Seen in
 * three real runs: the check printed "autoplay moves: false" and ended with 0, and the answer said that it plays.) Before
 * anybody tries the work, somebody who reads nothing but these results says which points they show not to be as asked for. The
 * program looks whether the value stands in them. It goes back to work once. What the results do not tell is no matter here.
 *
 * What he puts aside in his answer with a reason is asked for by itself. (Seen: "paused held: false is only how the check
 * measures it", and "runs 1, 2 and 4 came too late". Among the other values that say yes nobody names those.)
 *
 * The one who tries the work is told of it too: these points he looks at first (what counts as seen: evidence.ts).
 *
 * Not asked in the conversation itself: the list would take the place of the final answer there.
 */

export const OWN_RESULTS_PROMPT = `Somebody did a piece of work and says that it is finished. You did not do it. You read only what his own last commands gave, in the order in which they ran, and say which points of the request these results themselves show not to be as it was asked for. Somebody else tries the work after you: what the results do not tell is no matter for you.

- Read the values, not the words around them. That a check ended with 0, or prints "ok" or "done", shows nothing when a value it printed beside that says something else.
- The newest result of a thing counts. What came out before he changed something, on the old files, or in a try that went wrong and was done again, does not.
- Name a point only when a value stands there that is not what the point asks for. A point that nobody tried, or whose result is missing, cut or empty, is left out, and so is a command that was not run or was started in the wrong way. So is what you only suppose, and what you think of the code or of the way to work.

His final answer comes last. It shows nothing by itself. What he puts aside in it with a reason goes into "put_aside": a value, a run or a check of his that came out otherwise than a point asks for, and he explains why that does not count (the check measures it wrongly, the moment, the machine, the code is the same as where it worked). Whether he is right does not matter there. What he did not try at all, was not allowed to do, or what no point asks for is not put aside, and neither is what failed in the same way before his work.

Reply with JSON only: {"put_aside":[{"n":<number of the point>,"line":"<his words for it, copied exactly from the answer, one line, short>","why":"<what the point asks for, and what came out, one short sentence>"}],"not_as_asked":[{"n":<number of the point>,"line":"<the value with its name, copied exactly as it stands there, one line, short>","why":"<what the point asks for instead, one short sentence>"}]}. Nothing found: {"put_aside":[],"not_as_asked":[]}.`;

/** In characters: all results together, one of them, one command (what its numbers mean often stands only there), the request, the answer. */
const KEPT = { all: 40_000, one: 8000, command: 2500, request: 20_000, answer: 20_000 };
/** What a program writes down. Reading code or a text is no result. */
const RESULT_FILE = /\.(?:jsonl?|ndjson|csv|tsv|xml|log|txt|out)$/i;
/** They only read, and what they read is how a run went. */
const RESULT_TOOL = /^(?:anyagent_get_workflow_state|anyagent_read_run_log|GET_OUTPUTS)$/;
/** What it starts gives a result, also when that changes files (a check that keeps pictures). Everything else that changes files is an edit. */
const RUNS = /(?:^|_)(?:run|execute)_/i;

interface IOwnPoint { readonly n: number; readonly point: string }
export interface INotAsAsked extends IOwnPoint { readonly line: string; readonly why: string; /** His words for a value he puts aside with a reason. */ readonly isAside?: boolean }

/** What the calls of the one who works gave, the newest at the end, as much as somebody reads at once. */
export class OwnResults {
	private kept: { readonly head: string; readonly text: string }[] = [];
	private chars = 0;
	/** A command ran, or something else that gives a result. */
	any = false;
	/** How often something ran or was changed. */
	count = 0;

	/** `reads`: the tool only reads the project. */
	add({ name, args }: { readonly name: string; readonly args: Record<string, unknown> }, result: string, changed: readonly string[], reads: boolean): void {
		const path = said(args.path);
		if (reads && !RESULT_FILE.test(path) && !RESULT_TOOL.test(name)) {
			return;
		}
		const isEdit = changed.length > 0 && !RUNS.test(name);
		this.any ||= !isEdit && (!reads || RESULT_TOOL.test(name));
		const files = changed.length ? `changed ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ` and ${changed.length - 5} more` : ''}` : '';
		if (isEdit) {
			return this.keep(`[${files}]`, '');
		}
		const { text, command, state } = outputOf(result);
		// (a look at one in the background: its result says which it is)
		const run = said(args.command) || command;
		const what = run ? `command: ${cutMiddle(run, KEPT.command)}` : [name.replace(/^anyagent_/, ''), path || said(args.background_id)].filter(t => t).join(' ');
		this.keep([`[${what}]`, ...[...state, files].filter(s => s).map(s => `(${s})`)].join(' '), cutMiddle(text, KEPT.one));
	}

	private keep(head: string, text: string): void {
		this.count++;
		this.kept.push({ head, text });
		this.chars += head.length + text.length;
		while (this.chars > KEPT.all && this.kept.length > 1) {
			const { head, text } = this.kept.shift()!;
			this.chars -= head.length + text.length;
		}
	}

	text(): string {
		return this.kept.map(k => [k.head, k.text].filter(t => t).join('\n')).join('\n\n');
	}

	/**
	 * Whether the line was printed, or most of it. `answer`: it may stand in that too.
	 */
	has(line: string, answer = ''): boolean {
		return mostlyIn(line, [...this.kept.map(k => k.text), answer]);
	}
}

/** What a command printed; everything else as it is. `state`: how it ended, and whether it ran on older files. */
function outputOf(result: string): { readonly text: string; readonly command?: string; readonly state: readonly string[] } {
	if (result.startsWith('{')) {
		try {
			const { stdout, stderr, exit_code: code, command, status, changed_meanwhile: older } = JSON.parse(result);
			if (stdout !== undefined || stderr !== undefined) {
				const how = said(status);
				const text = [stdout, stderr].map(said).filter(t => t).join('\n');
				return { text: text || '(nothing was printed)', command: said(command), state: [typeof code === 'number' ? `ended with ${code}` : '', /^(?:running|stopped)/.test(how) ? how : '', said(older)] };
			}
		} catch { /* no JSON: a text that begins like it */ }
	}
	return { text: result, state: [] };
}

export function ownResultsRequest(o: { readonly message: string; readonly points: readonly IOwnPoint[]; readonly results: OwnResults; readonly answer: string; readonly language?: string }): string {
	return [
		section('THE REQUEST', cutMiddle(o.message, KEPT.request)),
		section('ITS POINTS', o.points.map(p => `${p.n}. ${oneLine(p.point, 300)}`).join('\n')),
		section('WHAT HIS LAST COMMANDS GAVE, THE NEWEST AT THE END', o.results.text()),
		section('HIS FINAL ANSWER', cutMiddle(o.answer, KEPT.answer)),
		o.language ? `Write "why" in ${o.language}: the user reads it.` : ''
	].filter(x => x).join('\n\n');
}

/** Undefined: the reply cannot be read. A value that stands in no result, and not in the answer, is left out. */
export function readNotAsAsked(reply: string, points: readonly IOwnPoint[], results: OwnResults, answer: string): readonly INotAsAsked[] | undefined {
	const json = roleJsonIn(reply);
	if (json?.not_as_asked === undefined && json?.put_aside === undefined) {
		return undefined;
	}
	const read = (all: unknown, isAside: boolean) => saidObjects(all, 'line').flatMap((o): INotAsAsked[] => {
		const n = Number(/\d+/.exec(said(o.n))?.[0]);
		const point = points.find(p => p.n === n);
		const line = said(o.line);
		return point && results.has(line, answer) ? [{ n, point: point.point, line, why: said(o.why), ...(isAside ? { isAside } : {}) }] : [];
	});
	return [...read(json.not_as_asked, false), ...read(json.put_aside, true)].slice(0, 8);
}

/** Its first word when nothing has to be done: its answer stays as it is. Some models write it for each point, or in a sentence. */
const STAYS = /^[\W_]*(?:(?:all|points?|nr|no|r)?\W{0,3}\d{1,2}\b(?:\W{0,3}(?:and\W{1,3})?\d{1,2}\b)*\W{0,5}|(?:my|the|this)(?:\W+(?:whole|final|earlier))?\W+answer\W+)?STAYS\b/i;
/** A whole answer can begin with such a word too. */
const STAYS_CHARS = 1500;
/** Why its answer stays, in its words. Undefined: this is a new answer. */
export function staysWhy(reply: string): string | undefined {
	const text = reply.trim();
	const alone = /^[\W_]*STAYS[\W_]*$/m.exec(text);
	// (a sentence may stand before it)
	if (alone && (!text.slice(0, alone.index).trim() || text.length <= STAYS_CHARS)) {
		return [text.slice(0, alone.index), text.slice(alone.index + alone[0].length)].map(t => t.trim()).filter(t => t).join('\n');
	}
	return STAYS.test(text) && text.length <= STAYS_CHARS ? text.replace(/^[\W_]*STAYS\b[\W_]*/i, '') : undefined;
}

/** What the one who works reads then. `answerTool`: its answer is a call of it. */
export function notAsAskedMessage(open: readonly INotAsAsked[], answerTool?: string): string {
	const points = [...new Map(open.map(o => [o.n, o])).values()];
	const linesOf = (n: number) => open.filter(o => o.n === n).map(o => `  ${o.isAside ? 'You put aside with a reason' : 'What came out'}: ${oneLine(o.line, 300)}${o.why ? `\n  ${oneLine(o.why, 300)}` : ''}`);
	return `Before somebody else tries the work: your own last results do not show what was asked for.
${points.map(o => [`- ${o.n}. ${oneLine(o.point, 200)}`, ...linesOf(o.n)].join('\n')).join('\n')}
Is one of them an old value, right by the words of the request, a fault from before your work that the request does not ask to put right (a test that failed then already), or something that cannot be tried here at all? Then change nothing and run nothing for it. ${answerTool ? `When that is so for all of them, call ${answerTool} once more with the same answer.` : 'When that is so for all of them, reply only with the word STAYS alone on the first line, and under it one sentence for each: your answer stays as it is.'}
For the others find out what is wrong, the work or the check, repair it, and see it once with the part that shows it. A reason shows nothing: when it is the check that measures wrongly, put the check right and see the value come out. ${answerTool ? `Then give your whole answer again by calling ${answerTool}. What is still open is not said to be done in it.` : 'Then give your whole final answer again, in words. What is still open stands first in it, as not done, never as done.'}`;
}

/** What the one who tries the work reads of them, before he begins. `isOpen`: nothing ran and nothing was changed after they came out. `why`: what he says of them. */
export const shownBefore = (found: readonly INotAsAsked[], isOpen: boolean, why?: string) => `${found.map(o => `- Point ${o.n}: ${oneLine(o.line, 300)}${o.why ? ` (${oneLine(o.why, 300)})` : ''}`).join('\n')}
${why ? `Asked about it, he says: ${oneLine(why, 800)}\n` : ''}${isOpen ? 'Nothing was changed after that' : 'He worked on after that'}: see first whether it comes out right now. No reason puts such a value right, neither one of his nor one of yours.`;
