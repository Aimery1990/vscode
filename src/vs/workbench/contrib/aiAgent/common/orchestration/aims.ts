/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAgentLoopTool, IAgentToolCall } from '../agentLoop.js';
import { RUN_COMMAND_TOOL } from '../codingTools.js';
import { oneLine, said } from './textParts.js';

/*
 * AI-53: whoever works knows what a command is for. (An older engine asked for a reason, an expected result and a judgement
 * with every call: a quarter of what the model wrote, and nobody could show what it was good for.) Each part is small, is
 * never asked for again when it is missing, and can be switched off to be measured: then nothing the model reads changes.
 */
export const AIMS = {
	/** A command can say what it is to find out. */
	question: true
};

/** The argument of the command tool. In the log and on the card it is the `why` of the call. */
export const QUESTION_FIELD = 'to_find_out';
const QUESTION = { type: 'string', description: 'Only when you want to find something out: the question this command is to answer, in at most 15 words. Leave it out for everything else.' };
const QUESTION_MAX = 200;

/** What the Executor reads about it in its rules. Empty: nothing is switched on. */
export function aimRules(): string {
	return [
		AIMS.question ? `- To find something out, first know the question, then take the smallest command that answers it: one test and not all of them, one part of a log and not the whole. Write the question into "${QUESTION_FIELD}".` : ''
	].filter(x => x).map(x => `\n${x}`).join('');
}

/** The tools of the host, with the question in front of the other arguments of a command: what is written first is thought first. */
export function aimingTools(tools: readonly IAgentLoopTool[]): readonly IAgentLoopTool[] {
	return !AIMS.question ? tools : tools.map(t => {
		const schema = t.inputSchema as { readonly properties?: object } | undefined;
		return t.name === RUN_COMMAND_TOOL ? { ...t, inputSchema: { type: 'object', ...schema, properties: { [QUESTION_FIELD]: QUESTION, ...schema?.properties } } } : t;
	});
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
