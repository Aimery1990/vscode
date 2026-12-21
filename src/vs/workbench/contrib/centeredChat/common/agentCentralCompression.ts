/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IAgentHistoryMessage } from '../../aiAgent/common/agentLoop.js';
import { AGENT_CENTRAL_HISTORY_TURN_CHARS, buildAgentCentralHistory, cutMiddle, summarizeToolBlocks } from './agentCentralHistory.js';

/*
 * CI-160 (ANYAG-0701): automatic compression of an Agent Central chat (memory phase P1).
 *
 * What the model gets as the earlier turns of a chat = the chat's summary of earlier messages (when it has one) + the
 * newest turns word for word (buildAgentCentralHistory, with its tool-block shortening and limits).
 *
 * - The summary is saved with the chat (IChatSummary): its text and how many messages of the chat it covers (the first
 *   `coveredCount`). The messages themselves are never deleted and the chat shows all of them.
 * - Before a message is sent: when the turns after the summary are longer than AGENT_CENTRAL_SUMMARY_TRIGGER_CHARS, the
 *   oldest half of them (at most AGENT_CENTRAL_SUMMARY_FOLD_MAX_CHARS) and the old summary are given to the chat's own
 *   model, which writes the new summary. It is incremental: the model never reads the whole chat again.
 * - Below the limit nothing extra is called, so a short chat waits no longer than before.
 * - When the model call fails, the answer gets the old summary (if any) and the newest turns (as before CI-160), and the
 *   chat shows a plain sentence with the original error (IChatSummaryFailure).
 */

/** The turns after the summary are summarized when they are longer than this (characters, as sent). */
export const AGENT_CENTRAL_SUMMARY_TRIGGER_CHARS = 24000;
/** The summary the model is asked to write is at most this long. */
export const AGENT_CENTRAL_SUMMARY_MAX_CHARS = 4000;
/** A longer reply is cut to this (the model was asked for AGENT_CENTRAL_SUMMARY_MAX_CHARS). */
export const AGENT_CENTRAL_SUMMARY_KEEP_CHARS = 6000;
/** One compression reads at most this many characters of new messages (the rest is summarized next time). */
export const AGENT_CENTRAL_SUMMARY_FOLD_MAX_CHARS = 48000;

/** The summary of the first `coveredCount` messages of a chat, saved with the chat. */
export interface IChatSummary {
	readonly text: string;
	/** The summary covers session.messages[0 .. coveredCount - 1]. */
	readonly coveredCount: number;
	/** When it was written (ms). */
	readonly updatedAt: number;
}

/** The last compression of a chat that failed, saved with the chat so the chat shows it. */
export interface IChatSummaryFailure {
	/** Shown before session.messages[beforeIndex] (the answer that was sent without a new summary). */
	readonly beforeIndex: number;
	/** The original error. */
	readonly error: string;
	/** CI-162: when it failed (ms); missing in failures saved before CI-162 (a retry is then allowed). */
	readonly at?: number;
}

/** CI-162: after a failed compression, it is tried again only this long after the failure ... */
export const AGENT_CENTRAL_SUMMARY_RETRY_MS = 10 * 60_000;
/** ... or once the user has sent this many messages since the failed one (the one being sent counts). */
export const AGENT_CENTRAL_SUMMARY_RETRY_SENDS = 5;

/**
 * CI-162: whether a compression may be tried now. Without a failure: yes. After a failure: only when at least
 * {@link AGENT_CENTRAL_SUMMARY_RETRY_MS} have passed or the user sent {@link AGENT_CENTRAL_SUMMARY_RETRY_SENDS} messages
 * since (so a model that keeps failing is not called again on every send). `messages` are the chat's messages before
 * the one being sent.
 */
export function compressionRetryAllowed(failure: IChatSummaryFailure | undefined, messages: readonly { readonly role: string }[], now: number): boolean {
	if (!failure || typeof failure.error !== 'string') {
		return true;
	}
	const at = Number(failure.at);
	if (!isFinite(at) || at <= 0 || now - at >= AGENT_CENTRAL_SUMMARY_RETRY_MS) {
		return true;
	}
	const from = Math.max(0, Math.floor(Number(failure.beforeIndex)) || 0);
	const sends = messages.slice(from).filter(m => m.role === 'user').length + 1;
	return sends >= AGENT_CENTRAL_SUMMARY_RETRY_SENDS;
}

/** The sentence the chat shows when a compression failed (the original error is shown below it). */
export const AGENT_CENTRAL_SUMMARY_FAILED_TEXT = 'Could not summarize the earlier messages for the AI, so this answer only had the most recent messages.';
/** The divider at the point where the messages are summarized. */
export const AGENT_CENTRAL_SUMMARY_DIVIDER_TEXT = 'Earlier messages are summarized for the AI';

interface IChatMessageLike {
	readonly role: 'user' | 'assistant';
	readonly content: string;
}

/** How a chat message is sent to the model (tool blocks shortened, one long turn cut in the middle). */
function turnText(m: IChatMessageLike, turnChars = AGENT_CENTRAL_HISTORY_TURN_CHARS): string {
	const raw = m.role === 'assistant' ? summarizeToolBlocks(m.content) : String(m.content ?? '').trim();
	return cutMiddle(raw, turnChars);
}

/** The number of messages a summary covers, kept within the chat (0 without a usable summary). */
export function coveredCount(summary: IChatSummary | undefined, messageCount: number): number {
	if (!summary || typeof summary.text !== 'string' || !summary.text.trim()) {
		return 0;
	}
	const n = Math.floor(Number(summary.coveredCount));
	return isFinite(n) && n > 0 ? Math.min(n, messageCount) : 0;
}

/**
 * The messages to summarize now: `messages` are the chat's messages before the one being sent. Returns the range
 * [from, to) to add to the summary, or undefined when the turns after the summary are short enough (no model call).
 * `to` is always a user message, so the turns sent word for word start with the user.
 */
export function planCompression(messages: readonly IChatMessageLike[], summary: IChatSummary | undefined, limits: { triggerChars?: number; foldMaxChars?: number } = {}): { from: number; to: number } | undefined {
	const trigger = limits.triggerChars ?? AGENT_CENTRAL_SUMMARY_TRIGGER_CHARS;
	const foldMax = limits.foldMaxChars ?? AGENT_CENTRAL_SUMMARY_FOLD_MAX_CHARS;
	const from = coveredCount(summary, messages.length);
	const sizes = messages.map(m => turnText(m).length);
	const total = sizes.slice(from).reduce((a, b) => a + b, 0);
	if (total <= trigger) {
		return undefined;
	}
	const half = from + Math.floor((messages.length - from) / 2);
	// the places the summary may end: before a user message, after at least one message
	const boundaries: number[] = [];
	for (let i = from + 1; i < messages.length; i++) {
		if (messages[i].role === 'user') {
			boundaries.push(i);
		}
	}
	if (!boundaries.length) {
		return undefined;
	}
	const foldChars = (to: number) => sizes.slice(from, to).reduce((a, b) => a + b, 0);
	const fitting = boundaries.filter(b => b <= half && foldChars(b) <= foldMax);
	const to = fitting.length ? fitting[fitting.length - 1] : boundaries[0];
	return { from, to };
}

/** The instructions of the model call that writes the summary. */
export const AGENT_CENTRAL_SUMMARY_SYSTEM_PROMPT = `You keep the running summary of a chat between a user and Agent Central (the AI assistant of AnyAgent). The chat is too long to send in full, so the assistant reads your summary instead of the earlier messages.

Write the new summary: merge the old summary (if any) with the new messages. It replaces the old summary, so keep everything from the old summary that still matters.
Keep:
1. Earlier requests, as history: each one in the past tense ("The user asked to ...") with its outcome: done (what was made or changed), failed (the error) or not done. Never write them as current goals, open items or a to-do list: the assistant works only on the user's newest message, and a request is done again only when the user asks again.
2. The decisions made.
3. What was done, naming every ticket, template, workflow, workspace and file by its id and name.
4. The user's standing preferences and corrections stated in this chat (how they want things done).
5. Every fact the user gave that may be asked about later (names, numbers, code words, paths), word for word.
Leave out greetings, small talk and the details of tool calls.
Write plain text with short headed sections, at most ${AGENT_CENTRAL_SUMMARY_MAX_CHARS} characters. Reply with the summary only.`;

/** The user message of the model call that writes the summary: the old summary and the messages to add. */
export function buildSummaryRequest(oldSummary: string | undefined, messages: readonly IChatMessageLike[]): string {
	const lines: string[] = [];
	lines.push('=== OLD SUMMARY ===');
	lines.push(oldSummary?.trim() || '(none yet)');
	lines.push('');
	lines.push('=== NEW MESSAGES (oldest first) ===');
	for (const m of messages) {
		const text = turnText(m);
		if (text) {
			lines.push(`${m.role === 'user' ? 'User' : 'Assistant'}: ${text}`);
			lines.push('');
		}
	}
	lines.push('Write the new summary now.');
	return lines.join('\n');
}

/** The model's reply as the summary: without a thinking block, trimmed, at most AGENT_CENTRAL_SUMMARY_KEEP_CHARS. */
export function finalizeSummary(reply: string): string {
	const text = String(reply ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
	return text.length > AGENT_CENTRAL_SUMMARY_KEEP_CHARS ? `${text.slice(0, AGENT_CENTRAL_SUMMARY_KEEP_CHARS)}\n[... summary cut here ...]` : text;
}

/** How the summary is given to the model: a user turn with the summary and a short assistant turn after it. */
export const AGENT_CENTRAL_SUMMARY_TURN_INTRO = '[Summary of the earlier messages of this chat. The messages themselves are no longer sent to you; this summary replaces them. The requests in it are history: never redo them; work only on the user\'s newest message.]';
export const AGENT_CENTRAL_SUMMARY_TURN_ACK = 'Understood. I will use this summary of the earlier messages.';

/**
 * The turns after the summary are limited by characters only (the summary takes over before they grow past the
 * character limit), so no turn between the summary and the newest ones is left out. A failed compression falls back to
 * the limits of buildAgentCentralHistory (at most 16 turns), as before CI-160.
 */
export const AGENT_CENTRAL_SUMMARIZED_LIMITS = { maxTurns: Number.MAX_SAFE_INTEGER } as const;

/** The earlier turns for the model: the summary (if any), then the newest turns after it (see buildAgentCentralHistory). */
export function buildHistoryWithSummary(messages: readonly IChatMessageLike[], summary: IChatSummary | undefined, limits: { maxTurns?: number; maxChars?: number; turnChars?: number } = AGENT_CENTRAL_SUMMARIZED_LIMITS): IAgentHistoryMessage[] {
	const from = coveredCount(summary, messages.length);
	const recent = buildAgentCentralHistory(messages.slice(from), limits);
	if (!from || !summary) {
		return recent;
	}
	return [
		{ role: 'user', text: `${AGENT_CENTRAL_SUMMARY_TURN_INTRO}\n\n${summary.text.trim()}` },
		{ role: 'assistant', text: AGENT_CENTRAL_SUMMARY_TURN_ACK },
		...recent
	];
}

/** Writes a summary with the chat's model: (instructions, request) to the reply text; throws the original error. */
export type ChatSummarizer = (systemPrompt: string, userMessage: string, token: CancellationToken) => Promise<string>;

export interface IPreparedChatHistory {
	readonly history: IAgentHistoryMessage[];
	/** The new summary to save with the chat (undefined: unchanged). */
	readonly summary?: IChatSummary;
	/** The compression failed (the original error); the history has the old summary and the newest turns. */
	readonly error?: string;
	/** CI-162: a compression was due but not tried (the last one failed a short while ago); the failure note stays. */
	readonly skipped?: boolean;
}

/**
 * The earlier turns for the model, compressing first when needed (see planCompression). `messages` are the chat's
 * messages before the one being sent. A cancelled compression is neither saved nor reported as a failure.
 */
export async function prepareAgentCentralHistory(messages: readonly IChatMessageLike[], summary: IChatSummary | undefined, summarize: ChatSummarizer, token: CancellationToken, limits: { triggerChars?: number; foldMaxChars?: number } = {}, backoff?: { readonly failure?: IChatSummaryFailure; readonly now: number }): Promise<IPreparedChatHistory> {
	const plan = planCompression(messages, summary, limits);
	if (!plan) {
		return { history: buildHistoryWithSummary(messages, summary) };
	}
	if (backoff && !compressionRetryAllowed(backoff.failure, messages, backoff.now)) {
		// CI-162: as after a failure: the old summary (if any) and the newest turns within the old limits; no model call
		return { history: buildHistoryWithSummary(messages, summary, {}), skipped: true };
	}
	const old = plan.from > 0 ? summary?.text : undefined;
	try {
		const reply = await summarize(AGENT_CENTRAL_SUMMARY_SYSTEM_PROMPT, buildSummaryRequest(old, messages.slice(plan.from, plan.to)), token);
		if (token.isCancellationRequested) {
			return { history: buildHistoryWithSummary(messages, summary) };
		}
		const text = finalizeSummary(reply);
		if (!text) {
			throw new Error('The AI model returned an empty summary.');
		}
		const next: IChatSummary = { text, coveredCount: plan.to, updatedAt: Date.now() };
		return { history: buildHistoryWithSummary(messages, next), summary: next };
	} catch (err) {
		// as before CI-160: the newest turns within the old limits (after the old summary, if any)
		const history = buildHistoryWithSummary(messages, summary, {});
		if (token.isCancellationRequested) {
			return { history };
		}
		return { history, error: (err instanceof Error ? err.message : String(err)) || 'Unknown error.' };
	}
}
