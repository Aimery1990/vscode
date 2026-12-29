/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { roleJsonIn } from './roleJson.js';
import { cutMiddle, oneLine, said, saidObjects, section } from './textParts.js';

/*
 * AI-83: the one who did the work says that it is finished, and his own last results show that a part of it is not. (Seen in
 * three real runs: the check printed "autoplay moves: false" and ended with 0, and the answer said that it plays.) Before
 * anybody tries the work, somebody who reads nothing but these results says which points they show not to be as asked for. The
 * program looks whether the value stands in them. It goes back to work once. What the results do not tell is no matter here.
 *
 * Not asked in the conversation itself: the list would take the place of the final answer there.
 */

export const OWN_RESULTS_PROMPT = `Somebody did a piece of work and says that it is finished. You did not do it. You read only what his own last commands gave, in the order in which they ran, and say which points of the request these results themselves show not to be as it was asked for. Somebody else tries the work after you: what the results do not tell is no matter for you.

- Read the values, not the words around them. That a check ended with 0, or prints "ok" or "done", shows nothing when a value it printed beside that says something else.
- The newest result of a thing counts. What came out before he changed something, on the old files, or in a try that went wrong and was done again, does not.
- Name a point only when a value stands there that is not what the point asks for. A point that nobody tried, or whose result is missing, cut or empty, is left out, and so is a command that was not run or was started in the wrong way. So is what you only suppose, and what you think of the code or of the way to work.

Reply with JSON only: {"not_as_asked":[{"n":<number of the point>,"line":"<the value with its name, copied exactly as it stands there, one line, short>","why":"<what the point asks for instead, one short sentence>"}]}. Nothing found: {"not_as_asked":[]}.`;

/** In characters: all results together, one of them, one command, the request. */
const KEPT = { all: 40_000, one: 8000, command: 600, request: 20_000 };
/** What a program writes down. Reading code or a text is no result. */
const RESULT_FILE = /\.(?:jsonl?|ndjson|csv|tsv|xml|log|txt|out)$/i;
/** They only read, and what they read is how a run went. */
const RESULT_TOOL = /^(?:anyagent_get_workflow_state|anyagent_read_run_log|GET_OUTPUTS)$/;
/** What it starts gives a result, also when that changes files (a check that keeps pictures). Everything else that changes files is an edit. */
const RUNS = /(?:^|_)(?:run|execute)_/i;

interface IOwnPoint { readonly n: number; readonly point: string }
export interface INotAsAsked extends IOwnPoint { readonly line: string; readonly why: string }

/** What the calls of the one who works gave, the newest at the end, as much as somebody reads at once. */
export class OwnResults {
	private kept: { readonly head: string; readonly text: string }[] = [];
	private chars = 0;
	/** A command ran, or something else that gives a result. */
	any = false;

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
	 * Whether the line was printed. The model puts several values into one line, writes them a little differently, and leaves
	 * something out between them: more than half of its pieces have to stand there, each one with all its words and numbers.
	 */
	has(line: string): boolean {
		const all = this.kept.map(k => ` ${wordsOf(k.text).join(' ')} `);
		const pieces = line.split(/\.{3}|\u2026|[,;|\n]/).map(wordsOf);
		// ("false" alone says nothing: a value has a name)
		const said = pieces.some(p => p.length > 1) ? pieces.filter(p => p.length > 1) : [wordsOf(line)].filter(p => p.length > 1);
		return said.filter(p => all.some(k => k.includes(` ${p.join(' ')} `))).length > said.length / 2;
	}
}

/** Its words and numbers: "scrollTop: -5" has two, and is not "scrollTop: 5". */
const wordsOf = (t: string): readonly string[] => t.toLowerCase().match(/(?<![\p{L}\p{N}])-?\d+(?:\.\d+)?|\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{M}\p{N}_])+/gu) ?? [];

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

export function ownResultsRequest(o: { readonly message: string; readonly points: readonly IOwnPoint[]; readonly results: OwnResults; readonly language?: string }): string {
	return [
		section('THE REQUEST', cutMiddle(o.message, KEPT.request)),
		section('ITS POINTS', o.points.map(p => `${p.n}. ${oneLine(p.point, 300)}`).join('\n')),
		section('WHAT HIS LAST COMMANDS GAVE, THE NEWEST AT THE END', o.results.text()),
		o.language ? `Write "why" in ${o.language}: the user reads it.` : ''
	].filter(x => x).join('\n\n');
}

/** Undefined: the reply cannot be read. A value that stands in no result is left out. */
export function readNotAsAsked(reply: string, points: readonly IOwnPoint[], results: OwnResults): readonly INotAsAsked[] | undefined {
	const json = roleJsonIn(reply);
	return json?.not_as_asked === undefined ? undefined : saidObjects(json.not_as_asked, 'line').flatMap(o => {
		const n = Number(/\d+/.exec(said(o.n))?.[0]);
		const point = points.find(p => p.n === n);
		const line = said(o.line);
		return point && results.has(line) ? [{ n, point: point.point, line, why: said(o.why) }] : [];
	}).slice(0, 8);
}

/** What the one who works reads then. `answerTool`: its answer is a call of it. */
export function notAsAskedMessage(open: readonly INotAsAsked[], answerTool?: string): string {
	return `Before somebody else tries the work: your own last results do not show what was asked for.
${open.map(o => `- ${o.n}. ${oneLine(o.point, 200)}\n  What came out: ${oneLine(o.line, 300)}${o.why ? `\n  ${oneLine(o.why, 300)}` : ''}`).join('\n')}
Find out for each what is wrong, the work or the check, repair it, and see it once with the part that shows it. When the value is right as it is, or an old one, leave the work as it is. ${answerTool ? `Then give your whole answer again by calling ${answerTool}. What is still open is not said to be done in it.` : 'Then give your whole final answer again, in words. What is still open stands first in it, as not done, never as done.'}`;
}
