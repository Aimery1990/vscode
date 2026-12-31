/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { IKnownProblem, IOtherProblem } from '../otherProblems.js';
import type { IJob } from './jobModel.js';
import { roleJsonIn } from './roleJson.js';
import { cutMiddle, oneLine, said, saidObjects } from './textParts.js';

/*
 * CI-320: the work is done when what was asked for is right. A fault that this work brought, and that is still there after the
 * corrections, is handed over for a ticket. Only when it concerns what was asked for, loses data or makes a main function
 * unusable the work is not done. An AI decides that; without a clear answer the fault counts as asked for, as before.
 */

const LEFT = 'Left as it is: this work brought it, and what was asked for is right without it';
/** Why the case is not counted. The title goes into the final answer. */
export const leftWhy = (title: string) => `${LEFT}. ${title}`;
/** The titles of what is left. */
export const leftIn = (job: IJob): string[] => [...new Set(job.tasks.flatMap(t => t.steps).flatMap(s => s.cases).flatMap(c => c.out?.why.startsWith(LEFT) ? [c.out.why.slice(LEFT.length + 2)] : []))];

export interface ILeftFault {
	readonly id: string;
	readonly what: string;
	/** The line that shows it now. */
	readonly seen: string;
	readonly command: string;
	readonly now: string;
	/** It is a case of the list: what it says. */
	readonly of?: string;
}

export interface ILeftVerdict extends Pick<IOtherProblem, 'title' | 'howToSee' | 'sameAs'> {
	/** Data is lost, or a main function cannot be used: the work is not done. */
	readonly isSerious: boolean;
	/** The id of one before it: it is the same fault. */
	readonly like?: string;
}

export const LEFT_PROMPT = `Somebody did a work, and somebody else tried it. What was wrong went back once to be put right. The things below are still wrong. As far as was seen, none of them was there before the work. The user wants the work to count as done when what was asked for is right; a smaller new fault gets a ticket of its own. You read the request first. Then say of each thing which of these it is:
- "asked": something the request asks for is not right, or not there, because of it. Copy the words of the request that ask for it: they name this function, this situation or this value. A sentence that is said of everything ("what was right stays right", "nothing else changes", "the tests pass", "it always works") names none, also when the thing falls under it.
- "serious": no words name it, and with it the user loses data or gets wrong data stored, or a main function of the program cannot be used any more, or something secret gets out.
- "small": none of the two. The program can be used with it, and it can be put right later.
Go in this order, the first that fits counts. When you are not sure, it is "asked".
For each that is "serious" or "small", write also for somebody who was not there: "why" (one short sentence: what the user can still do, or what he loses), "title" (one short sentence: what goes wrong, and when), and "how" (how to see it: what to do or to run, and what comes out). When it is the same fault as one of the known problems, give its ticket as "same". When a thing is the same fault as one before it in this list, give the number of that one as "like".
Reply with JSON only: {"things":[{"n":1,"is":"asked","words":"<of the request>"},{"n":2,"is":"small","why":"...","title":"...","how":"...","same":"<ticket, or leave it out>","like":<number, or leave it out>}]}. In a text write ' for a quotation mark.`;

export function leftText(things: readonly ILeftFault[], known: readonly IKnownProblem[], language?: string): string {
	return [
		`THE THINGS\n${things.map((t, i) => `${i + 1}. What is wrong: ${oneLine(t.what, 900)}${t.of ? `\n   It was tried for this case: ${oneLine(t.of, 400)}` : ''}\n   The line that shows it now: ${oneLine(t.seen, 400)}\n   The command:\n${cutMiddle(t.command, 1500)}\n   What it prints now:\n${cutMiddle(t.now.trim(), 3000) || '(nothing)'}`).join('\n\n')}`,
		known.length ? `KNOWN PROBLEMS\n${known.map(k => `- ${k.ticket}: ${oneLine(k.title, 200)}. ${oneLine(k.what, 300)}`).join('\n')}` : '',
		language ? `Write "why", "title" and "how" in ${language}: the user reads them.` : ''
	].filter(x => x).join('\n\n');
}

/** Those that nobody asked about, by their ids. Undefined: the reply cannot be read. */
export function readLeft(reply: string, things: readonly ILeftFault[], known: readonly IKnownProblem[]): ReadonlyMap<string, ILeftVerdict> | undefined {
	const json = roleJsonIn(reply);
	if (json?.things === undefined) {
		return undefined;
	}
	const thingOf = (n: unknown) => things[Number(/\d+/.exec(said(n))?.[0]) - 1];
	return new Map(saidObjects(json.things, 'n').flatMap(o => {
		const thing = thingOf(o.n);
		const is = said(o.is).trim().toLowerCase();
		if (!thing || is !== 'small' && is !== 'serious') {
			return [];
		}
		const like = thingOf(o.like);
		const ticket = known.find(k => k.ticket === said(o.same).trim())?.ticket;
		return [[thing.id, { isSerious: is === 'serious', title: oneLine(said(o.title).trim() || thing.what, 160), howToSee: said(o.how).trim() || thing.command, ...(ticket ? { sameAs: ticket } : {}), ...(like && like !== thing ? { like: like.id } : {}) }] as const];
	}));
}
