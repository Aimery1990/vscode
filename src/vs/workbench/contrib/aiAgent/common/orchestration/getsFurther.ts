/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { hash } from '../../../../../base/common/hash.js';
import { roleJsonIn } from './roleJson.js';
import { oneLine, said, section } from './textParts.js';

/*
 * AI-89 (the user's decision): the program notices and asks, the AI decides. But a real endless loop has to end. A fixed number
 * of repeats cannot tell it from slow work. So where the run would end, another look of the same model reads the last calls
 * with what came out of them, and says whether the work still gets further. Only a clear "no" ends the run: without an
 * answer, with one that cannot be read, and in doubt it goes on, and it is asked again at the next stall.
 */

export const GETS_FURTHER_PROMPT = `An AI works on a task for a user, with tools. A program noticed that some of its calls look alike. You read the task and its last calls with what came out of them, and say whether it still gets further. How good, how quick or how clever it is does not matter to you.

Look at all the calls you see, not only at the last ones: a few of the same in the middle of work are no circle.

It gets further when some of these calls showed or changed something for the task that was not there before: another result, another failure than before, a file with another content, another place that was looked at, the next one of many items, a cause that is out now. A search for something else that finds nothing is a result, too. Slow work, long detours and many failures are getting further too, as long as something differs in what it knows or in what it changed.

It goes in circles when nearly all of these calls do the same thing again and again, what comes out says the same as before, and it changed nothing in between that could make it come out otherwise. Looking at one unchanged thing again and again, each time at another part of it, is that too, when it neither says nor uses what it found there.

Reply with JSON only:
{"new": "what these calls showed or changed that was not there before, in one sentence; empty when there is nothing", "further": true or false}
When you are not sure: true.`;

/** So many calls and words of the AI are kept, and so many of them at the end stand there at more length. */
const KEPT = 60;
const AT_LENGTH = 25;
/** In characters: the task, and of each call (at length, and else) the call, its result, and what the AI said. */
const TASK = 2500;
const LONG = { call: 350, result: 500, said: 500 };
const SHORT = { call: 160, result: 160, said: 200 };
/** Calls that differ only in numbers are one kind; so many kinds are named, each from so many calls on. */
const KINDS = 3;
const MANY = 3;

/** Half of a character that a cut left alone: some servers refuse such a text. */
const HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** The beginning and the end, on one line: how a result ends says as much as how it begins. */
function ends(text: string, max: number): string {
	const t = oneLine(text);
	return t.length <= max ? t : `${t.slice(0, Math.ceil(max * 0.6))} ... ${t.slice(-Math.floor(max * 0.4))}`;
}

interface ICallDone { readonly no: number; readonly call: string; readonly result: string; readonly changed: readonly string[] }
interface IWords { readonly said: string }

/** The last calls of the one who works, the newest at the end. */
export class LastCalls {
	private kept: (ICallDone | IWords)[] = [];
	/** The last call that changed a file, how many came since then, and of which kind. */
	private changedAt: number | undefined;
	private since = 0;
	private readonly kinds = new Map<string, { readonly shown: string; times: number }>();
	/** What was changed before the user pressed Continue is not known here. */
	isContinued = false;

	add(no: number, tool: string, args: unknown, result: string, changed: readonly string[], words?: string): void {
		const call = `${tool.replace(/^anyagent_/, '')} ${typeof args === 'string' ? args : JSON.stringify(args ?? {})}`;
		if (words?.trim()) {
			this.kept.push({ said: ends(words, LONG.said) });
		}
		this.kept.push({ no, call: ends(call, LONG.call), result: ends(result, LONG.result), changed: changed.map(f => f.split(/[/\\]/).pop()!) });
		this.kept = this.kept.slice(-KEPT);
		if (changed.length) {
			[this.changedAt, this.since] = [no, 0];
			this.kinds.clear();
			return;
		}
		this.since++;
		// (compared as a whole: two long commands can differ in the middle alone)
		const kind = call.replace(/\d+/g, 'N');
		const key = `${kind.length} ${hash(kind)}`;
		const had = this.kinds.get(key) ?? { shown: ends(kind, LONG.call), times: 0 };
		had.times++;
		this.kinds.set(key, had);
	}

	/** What the program knows for certain: a model that reads the calls one by one counts badly. */
	private counted(): string {
		const many = [...this.kinds.values()].filter(k => k.times >= MANY).sort((a, b) => b.times - a.times).slice(0, KINDS);
		return [
			`${this.changedAt === undefined ? this.isContinued ? 'No file was changed since the user pressed Continue' : 'No file was changed so far' : `The last change of a file: call ${this.changedAt}`}. Calls since then: ${this.since}.`,
			...(many.length ? ['Almost the same ones among them (N: another number each time):', ...many.map(k => `- ${k.times} times: ${k.shown}`)] : [])
		].join('\n');
	}

	request(task: string): string {
		const lines = this.kept.map((x, i) => {
			const max = i >= this.kept.length - AT_LENGTH ? LONG : SHORT;
			return !isCall(x) ? `(the AI says: ${ends(x.said, max.said)})`
				: `${x.no}. ${ends(x.call, max.call)}\n   -> ${ends(x.result, max.result)}${x.changed.length ? `\n   changed: ${x.changed.join(', ')}` : ''}`;
		});
		return [section('THE TASK', ends(task, TASK)), section('WHAT THE PROGRAM COUNTED', this.counted()), section('ITS LAST CALLS, THE NEWEST AT THE END', lines.join('\n'))].join('\n\n').replace(HALF, '');
	}
}

const isCall = (x: ICallDone | IWords): x is ICallDone => (x as ICallDone).no !== undefined;

/** Undefined: the reply cannot be read. */
export function readGetsFurther(reply: string): { readonly further: boolean; readonly brought: string } | undefined {
	const json = roleJsonIn(reply);
	const further = typeof json?.further === 'boolean' ? json.further : /^(?:true|false)$/i.test(said(json?.further)) ? said(json!.further).toLowerCase() === 'true' : undefined;
	return further === undefined ? undefined : { further, brought: said(json!.new) };
}
