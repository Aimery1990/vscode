/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAgentLoopTool, IAgentToolCall } from '../agentLoop.js';
import { RUN_COMMAND_TOOL } from '../codingTools.js';
import type { IKnown } from './jobModel.js';
import { bullets, oneLine, said, saidList } from './textParts.js';

/*
 * AI-53: whoever works knows what a command is for, and what is known by now. (An older engine asked for a reason, an expected result and a judgement
 * with every call: a quarter of what the model wrote, and nobody could show what it was good for.) Each part is small, is
 * never asked for again when it is missing, and can be switched off to be measured: then nothing the model reads changes.
 */
export const AIMS = {
	/** A command can say what it is to find out. */
	question: true,
	/** One short list of what is known, ruled out and still open (NOTE_TOOL). */
	findings: true,
	/**
	 * After so many model turns in a row that changed no file and nothing in the list, the worker is told once to stop and
	 * think. 0: never. (Of four long runs 46 such stretches were read: at 20 turns 12 of 28 went round in circles or half of
	 * it, the others looked for something and found it. Earlier it is wrong more often, later there is little left to save.)
	 */
	quietTurns: 20
};

/** The argument of the command tool. In the log and on the card it is the `why` of the call. */
export const QUESTION_FIELD = 'to_find_out';
const QUESTION = { type: 'string', description: 'Only when you want to find something out: the question this command is to answer, in at most 15 words. Leave it out for everything else.' };
const QUESTION_MAX = 200;

/** The list as it is now: whoever goes on with the task reads it, and so do the tasks that wait for this one. */
export const NOTE_TOOL = 'note_findings';
/** A list nobody can take in at a glance helps nobody. */
const MOST_LINES = 10;
const LINE_MAX = 300;
type Findings = Pick<IKnown, 'found' | 'ruledOut' | 'open'>;

/** What the Executor reads about it in its rules. Empty: nothing is switched on. */
export function aimRules(): string {
	return [
		AIMS.question ? `- To find something out, first know the question, then take the smallest command that answers it: one test and not all of them, one part of a log and not the whole. Write the question into "${QUESTION_FIELD}".` : '',
		AIMS.findings ? `- When you look for a cause, or for something the next moves rest on, keep one short list with ${NOTE_TOOL}: found out, ruled out, still open. Change it only when you know something new, in the same reply as your next call. Not for what you did or will do; simple work needs no list.` : ''
	].filter(x => x).map(x => `\n${x}`).join('');
}

/** The tools of the host, with the question in front of the other arguments of a command: what is written first is thought first. */
export function aimingTools(tools: readonly IAgentLoopTool[]): readonly IAgentLoopTool[] {
	return !AIMS.question ? tools : tools.map(t => {
		const schema = t.inputSchema as { readonly properties?: object } | undefined;
		return t.name === RUN_COMMAND_TOOL ? { ...t, inputSchema: { type: 'object', ...schema, properties: { [QUESTION_FIELD]: QUESTION, ...schema?.properties } } } : t;
	});
}

/** The tool for the list. */
export function noteTools(): IAgentLoopTool[] {
	const lines = (description: string) => ({ type: 'array', items: { type: 'string' }, description });
	return !AIMS.findings ? [] : [{
		name: NOTE_TOOL, description: `Keeps what you know in sight, also when older steps are shortened, and for whoever goes on with this work. Give the whole list as it is now, each line short, at most ${MOST_LINES} lines each.`,
		inputSchema: {
			type: 'object', properties: {
				found_out: lines('What is so, each with what shows it.'),
				ruled_out: lines('What is surely not so or not the cause, each with what shows it.'),
				open: lines('The questions that are still open.')
			}, required: ['found_out', 'ruled_out', 'open']
		}
	}];
}

/** What the call says; undefined: it is the same as `before`. (The newest lines count when there are too many.) */
export function newFindings(args: Record<string, unknown>, before: Findings | undefined): Findings | undefined {
	const list = (v: unknown) => saidList(v).map(l => oneLine(l, LINE_MAX)).slice(-MOST_LINES);
	const now: Findings = { found: list(args.found_out), ruledOut: list(args.ruled_out), open: list(args.open) };
	return findingsText(now) === findingsText(before) ? undefined : now;
}

/** Empty: nothing is known. */
export function findingsText(f: Findings | undefined): string {
	const part = (title: string, lines: readonly string[] | undefined) => lines?.length ? `${title}:\n${bullets(lines)}` : '';
	return [part('Found out', f?.found), part('Ruled out', f?.ruledOut), part('Still open', f?.open)].filter(x => x).join('\n');
}

/** Many turns and nothing new: said once, until something moves again. (It is no question for a report: whoever reads on for a good reason goes on.) */
export function quietMessage(turns: number): string {
	return `Your last ${turns} replies changed no file${AIMS.findings ? ' and nothing in your list' : ''}. Stop and think: what do you know now, what is ruled out, and which one question is still open? ${AIMS.findings ? `Bring the list up to date with ${NOTE_TOOL}. ` : ''}Then do the work with what you know, or take another way to the answer: the smallest command that decides that question. Write no report about this.`;
}

/** The call as the tool knows it, and its question as the reason for it. */
export function withAim(call: IAgentToolCall): IAgentToolCall {
	if (call.name !== RUN_COMMAND_TOOL || call.args?.[QUESTION_FIELD] === undefined) {
		return call;
	}
	const { [QUESTION_FIELD]: asked, ...args } = call.args;
	const why = oneLine(said(asked), QUESTION_MAX);
	return { ...call, args, ...(why ? { why } : {}) };
}
