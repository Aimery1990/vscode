/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAgentHistoryMessage } from '../../aiAgent/common/agentLoop.js';

/** How the summary is given to the model: a user turn with the summary and a short assistant turn after it. */
export const AGENT_CENTRAL_SUMMARY_TURN_INTRO = '[Summary of the earlier messages of this chat. The messages themselves are no longer sent to you; this summary replaces them. The requests in it are history: never redo them; work only on the user\'s newest message. When that message asks about earlier messages, cover them from this summary.]';

export const AGENT_CENTRAL_SUMMARY_TURN_ACK = 'Understood. I will use this summary of the earlier messages.';

/**
 * CI-215 (ANYAG-0926): the summary of the earlier messages in a history (its first turn), without the intro; undefined
 * without one. The plan call and the completion check get it too, so "the chat above" covers what it summarizes.
 */
export function summaryOfHistory(history: readonly IAgentHistoryMessage[] | undefined): string | undefined {
	const first = history?.[0];
	if (first?.role !== 'user' || !String(first.text ?? '').startsWith(AGENT_CENTRAL_SUMMARY_TURN_INTRO)) {
		return undefined;
	}
	return String(first.text).slice(AGENT_CENTRAL_SUMMARY_TURN_INTRO.length).trim() || undefined;
}

/** CI-215: the summary as a labelled block of at most `max` characters (for the plan call and the completion check). */
export function labelledSummary(history: readonly IAgentHistoryMessage[] | undefined, max = 1500): string | undefined {
	const s = summaryOfHistory(history);
	return s ? `Summary of the earlier messages of this chat: ${s.length > max ? `${s.slice(0, max)} ... [cut]` : s}` : undefined;
}
