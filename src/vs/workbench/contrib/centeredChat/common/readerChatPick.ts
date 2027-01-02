/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { stripFinalEval } from '../../aiAgent/common/intentPlan.js';
import { splitAnswerAndSteps } from './agentCentralConclusion.js';
import { ISaidWhileWorking, saidBlock, splitAtSaid } from './agentCentralTalk.js';
import { withoutFocusContext } from './agentFocusContext.js';

/** Reader card 10: one message of the chat of a Reader card, picked for a note. */
export interface IPickedChatMessage {
	readonly role: 'user' | 'assistant';
	/** Its whole Markdown, without what was sent along for the AI and without the tool calls of an answer. */
	readonly text: string;
}

/** What a message says to its reader: an answer without its tool calls, a question without the block added for the AI. */
export function pickedText(role: 'user' | 'assistant', content: string, said: readonly ISaidWhileWorking[] = []): string {
	if (role === 'user') {
		return withoutFocusContext(content).trim();
	}
	return splitAtSaid(stripFinalEval(content), said)
		.map(part => typeof part === 'string' ? splitAnswerAndSteps(part).answer.trim() : saidBlock(part))
		.filter(part => part)
		.join('\n\n');
}

/** "2 selected", "1 message": a number with its word. */
export function countOf(count: number, one: string, more: string): string {
	return `${count} ${count === 1 ? one : more}`;
}
