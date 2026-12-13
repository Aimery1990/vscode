/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAgentHistoryMessage } from '../../aiAgent/common/agentLoop.js';

/*
 * CI-146 (ANYAG-0632): what Agent Central sends its model from the earlier turns of the chat, so a follow-up like
 * "Now fill it in with real components." or "continue" is understood.
 *
 * - The user and assistant texts of the current conversation are sent, oldest first.
 * - Each tool call of an earlier answer is shown in the chat as a quoted block ("> **AI Invoking Tool:** ..." with its
 *   parameters and result). Those blocks are replaced by one line naming the tools ("[I used these tools: ...]"): the
 *   model can read the current state again with its tools, and the results would cost many tokens.
 * - At most AGENT_CENTRAL_HISTORY_MAX_TURNS turns and AGENT_CENTRAL_HISTORY_MAX_CHARS characters (the newest are kept);
 *   one long turn is cut in the middle.
 */

/** The earlier turns Agent Central sends at most. */
export const AGENT_CENTRAL_HISTORY_MAX_TURNS = 16;
/** The characters of earlier turns Agent Central sends at most (about 8k tokens). */
export const AGENT_CENTRAL_HISTORY_MAX_CHARS = 32000;
/** One earlier turn is cut to this many characters. */
export const AGENT_CENTRAL_HISTORY_TURN_CHARS = 6000;

const TOOL_BLOCK_START = /^> \*\*AI Invoking Tool:\*\* `([^`]+)`/;

/** An assistant text of the chat without its tool blocks; each run of tool blocks becomes one line naming the tools. */
export function summarizeToolBlocks(text: string): string {
	const lines = String(text ?? '').split('\n');
	const out: string[] = [];
	let i = 0;
	while (i < lines.length) {
		if (!TOOL_BLOCK_START.test(lines[i])) {
			out.push(lines[i]);
			i++;
			continue;
		}
		// a run of tool blocks: their quoted lines and the blank lines between two blocks
		const tools: { name: string; failed: boolean }[] = [];
		while (i < lines.length && (lines[i].startsWith('>') || (lines[i].trim() === '' && TOOL_BLOCK_START.test(lines.slice(i + 1).find(l => l.trim() !== '') ?? '')))) {
			const m = TOOL_BLOCK_START.exec(lines[i]);
			if (m) {
				tools.push({ name: m[1], failed: false });
			} else if (/^> \*\*(Tool Failed|Tool Error|Not run):?\*\*/.test(lines[i]) && tools.length) {
				tools[tools.length - 1].failed = true;
			}
			i++;
		}
		// the same tool many times in a row (e.g. watching a run) is named once with a count
		const names: { label: string; count: number }[] = [];
		for (const t of tools) {
			const label = t.failed ? `${t.name} (failed)` : t.name;
			const last = names[names.length - 1];
			if (last && last.label === label) {
				last.count++;
			} else {
				names.push({ label, count: 1 });
			}
		}
		out.push(`[I used these tools: ${names.map(n => n.count > 1 ? `${n.label} x${n.count}` : n.label).join(', ')}]`);
	}
	return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function cutMiddle(text: string, max: number): string {
	if (text.length <= max) {
		return text;
	}
	const head = Math.floor(max * 0.6);
	const tail = max - head;
	return `${text.slice(0, head)}\n[... ${text.length - max} characters left out ...]\n${text.slice(text.length - tail)}`;
}

/**
 * The earlier turns of a chat for the model: `messages` are the chat's records BEFORE the current user message,
 * oldest first. Returns the newest turns within the limits, oldest first.
 */
export function buildAgentCentralHistory(messages: readonly { readonly role: 'user' | 'assistant'; readonly content: string }[], limits: { maxTurns?: number; maxChars?: number; turnChars?: number } = {}): IAgentHistoryMessage[] {
	const maxTurns = limits.maxTurns ?? AGENT_CENTRAL_HISTORY_MAX_TURNS;
	const maxChars = limits.maxChars ?? AGENT_CENTRAL_HISTORY_MAX_CHARS;
	const turnChars = limits.turnChars ?? AGENT_CENTRAL_HISTORY_TURN_CHARS;
	const picked: IAgentHistoryMessage[] = [];
	let chars = 0;
	for (let i = messages.length - 1; i >= 0 && picked.length < maxTurns; i--) {
		const m = messages[i];
		const raw = m.role === 'assistant' ? summarizeToolBlocks(m.content) : String(m.content ?? '').trim();
		if (!raw) {
			continue;
		}
		const text = cutMiddle(raw, turnChars);
		if (chars + text.length > maxChars) {
			break;
		}
		chars += text.length;
		picked.unshift({ role: m.role, text });
	}
	// the history starts with a user turn (an answer without its question is dropped)
	while (picked.length && picked[0].role !== 'user') {
		picked.shift();
	}
	return picked;
}

/**
 * CI-146: the line Agent Central adds to its answer when it stopped at its step limit (AGENT_CENTRAL_MAX_STEPS model
 * calls) before the model gave a final answer. "continue" goes on: the next message carries this conversation.
 */
export function agentCentralStepLimitMessage(steps: number): string {
	return `**I stopped after ${steps} steps** (the most I take for one message) before I finished. Say "continue" and I will go on from here.`;
}

/** The markdown renderer drops everything after 100,000 characters; an answer is shown in full only below this. */
export const CHAT_ANSWER_DISPLAY_MAX = 90000;

/**
 * CI-146: an answer with many tool calls can be longer than the markdown renderer shows (100,000 characters), and its
 * last lines (the conclusion, the step limit line) were cut off. Such an answer is shown with its beginning and its end;
 * whole tool blocks in the middle are left out with a note. The stored answer is not changed.
 */
export function fitChatAnswerForDisplay(text: string, max = CHAT_ANSWER_DISPLAY_MAX): string {
	if (text.length <= max) {
		return text;
	}
	const marker = '\n\n> **AI Invoking Tool:**';
	const starts: number[] = [];
	for (let i = text.indexOf(marker); i >= 0; i = text.indexOf(marker, i + 1)) {
		starts.push(i);
	}
	const headMax = Math.floor(max * 0.3);
	const tailMax = Math.floor(max * 0.6);
	const headEnd = [...starts].reverse().find(i => i <= headMax) ?? Math.min(headMax, text.length);
	const tailStart = starts.find(i => i >= text.length - tailMax && i >= headEnd) ?? Math.max(headEnd, text.length - tailMax);
	const note = '\n\n*(Some tool calls in the middle of this answer are not shown: the answer is too long to show in full.)*';
	return `${text.slice(0, headEnd)}${note}${text.slice(tailStart)}`;
}
