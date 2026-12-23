/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAgentHistoryMessage } from '../../aiAgent/common/agentLoop.js';
import { ICompletionVerdict } from '../../aiAgent/common/completionCheck.js';
import { labelledSummary } from './agentCentralSummaryTurn.js';

/*
 * CI-196 (ANYAG-0856): Agent Central's completion check. It replaced two word-list guards: the CI-172 "claims a change
 * without a tool call" sentence patterns and the CI-173 "only announced the next step" patterns (agentCentralStallGuard,
 * removed). Now the user's message, the answer and the tool calls of this answer are judged BY MEANING by one short model
 * call (the same check as the AI Agent card, aiAgent/common/completionCheck.ts). Not done: the AI goes on (at most twice);
 * then the answer is kept with a line saying what may be missing. A check that fails is skipped.
 * Kept (structural, not meaning): tool records the model typed into its text are removed (agentCentralClaimGuard).
 */

/** Every line the check adds to an answer starts with this (the history leaves these lines out). */
export const CENTRAL_CHECK_LINE_START = '*(AnyAgent check:';

/** Shown in the answer where the AI was sent back to work. */
export function centralCheckGoesOnLine(v: ICompletionVerdict, unsure = false): string {
	if (unsure) {
		return `${CENTRAL_CHECK_LINE_START} AnyAgent could not check one sentence of the answer. The AI is asked about it.)*`;
	}
	if (v.falseClaim) {
		// UI-186: an untrue claim of a change (the correction line under the answer says which)
		return `${CENTRAL_CHECK_LINE_START} the answer says a change was made that did not succeed. The AI is asked to correct it.)*`;
	}
	return `${CENTRAL_CHECK_LINE_START} this may be missing: ${oneLine(v.missing || v.reason)}. The AI goes on.)*`;
}

/** Shown under an answer the check still finds incomplete after the AI was sent back twice. */
export function centralCheckMissingLine(v: ICompletionVerdict): string {
	if (v.falseClaim) {
		return `${CENTRAL_CHECK_LINE_START} the answer still says a change was made that did not succeed.)*`;
	}
	return `${CENTRAL_CHECK_LINE_START} the check thinks this may be missing: ${oneLine(v.missing || v.reason)})*`;
}

/** UI-187: shown under an answer that was rewritten into the user's language. */
export function centralRewriteLine(lang: string): string {
	return `${CENTRAL_CHECK_LINE_START} the answer was not in ${lang}, the user's language, so it was rewritten in ${lang}.)*`;
}

function oneLine(text: string): string {
	const t = (text || 'part of the request').replace(/\s+/g, ' ').trim().replace(/[.)]+$/, '');
	return t.length > 300 ? `${t.slice(0, 297)}...` : t;
}

/** The earlier turns the check sees (the last two, short), so "go on" or "yes" can be understood. */
export function centralCheckContext(history: readonly IAgentHistoryMessage[] | undefined): string {
	// CI-215: the summary of the earlier messages (when the chat has one), so a question about them is judged against it
	const summary = labelledSummary(history);
	const last = (history ?? []).slice(summary ? 2 : 0).slice(-2);
	const head = `This is a chat: the goal is the user's last message. A question needs only an answer.${summary ? `\n${summary}` : ''}`;
	if (!last.length) {
		return head;
	}
	return `${head} Earlier in the chat:\n${last.map(m => `${m.role === 'user' ? 'User' : 'AI'}: ${m.text.length > 1500 ? `${m.text.slice(0, 1500)} ... [cut]` : m.text}`).join('\n')}`;
}

/** Removes the check's lines from an earlier answer (for the history). */
export function withoutCheckLines(text: string): string {
	return text.split('\n').filter(l => !l.trim().startsWith(CENTRAL_CHECK_LINE_START)).join('\n');
}
