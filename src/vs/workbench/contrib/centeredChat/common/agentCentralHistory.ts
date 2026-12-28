/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAgentHistoryMessage } from '../../aiAgent/common/agentLoop.js';
import { withBlockClosed } from '../../aiAgent/common/codeBlock.js';
import { FAKE_CLAIM_NUDGE_SHOWN, FAKE_CLAIM_WARNING } from './agentCentralClaimGuard.js';
import { withoutCheckLines } from './agentCentralCompletionCheck.js';

/*
 * CI-146 (ANYAG-0632): what Agent Central sends its model from the earlier turns of the chat, so a follow-up like
 * "Now fill it in with real components." or "continue" is understood.
 *
 * - The user and assistant texts of the current conversation are sent, oldest first.
 * - Each tool call of an earlier answer is shown in the chat as a quoted block ("> **AI Invoking Tool:** ..." with its
 *   parameters and result). Those blocks are left out of the assistant turn: the model can read the current state again
 *   with its tools, and the results would cost many tokens.
 * - CI-172 (ANYAG-0763): which tools that answer called is said by the app in a note at the start of the NEXT user turn
 *   (toolUseNote), never in the assistant's own words. Before CI-172 a line "[I used these tools: ...]" was put into the
 *   assistant turn; the model learned it and typed it into new answers instead of calling tools. Real tool-call /
 *   tool-result messages for earlier turns were not used: the chat stores only the shown text (no call ids, results cut
 *   for display), and every provider adapter would need its own message format for them.
 * - The guard's lines in an earlier answer (agentCentralClaimGuard) are left out of it too; the note then says that the
 *   answer called no tool.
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

/** CI-172: the tools of one earlier answer (a run of the same tool counted once with its number). */
export interface IToolUse {
	readonly name: string;
	readonly count: number;
	readonly failed: boolean;
}

/**
 * CI-172: an assistant text of the chat split into its own words (tool blocks removed) and the tools it called. The
 * tool record is NOT put back into the assistant's words: the model copied such a line ("[I used these tools: ...]")
 * into new answers instead of calling tools.
 */
export function splitToolBlocks(text: string): { text: string; tools: IToolUse[] } {
	const lines = String(text ?? '').split('\n');
	const out: string[] = [];
	const tools: { name: string; count: number; failed: boolean }[] = [];
	let i = 0;
	while (i < lines.length) {
		if (!TOOL_BLOCK_START.test(lines[i])) {
			out.push(lines[i]);
			i++;
			continue;
		}
		// a run of tool blocks: their quoted lines and the blank lines between two blocks
		const run: { name: string; failed: boolean }[] = [];
		while (i < lines.length && (lines[i].startsWith('>') || (lines[i].trim() === '' && TOOL_BLOCK_START.test(lines.slice(i + 1).find(l => l.trim() !== '') ?? '')))) {
			const m = TOOL_BLOCK_START.exec(lines[i]);
			if (m) {
				run.push({ name: m[1], failed: false });
			} else if (/^> \*\*(Tool Failed|Tool Error|Not run):?\*\*/.test(lines[i]) && run.length) {
				run[run.length - 1].failed = true;
			}
			i++;
		}
		// the same tool many times in a row (e.g. watching a run) is named once with a count
		for (const t of run) {
			const last = tools[tools.length - 1];
			if (last && last.name === t.name && last.failed === t.failed) {
				last.count++;
			} else {
				tools.push({ name: t.name, count: 1, failed: t.failed });
			}
		}
		out.push('');
	}
	return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trim(), tools };
}

/** CI-172: the tools of an answer in plain words: "anyagent_get_workflow (1 time), anyagent_edit_workflow (2 times, failed)". */
export function describeToolUses(tools: readonly IToolUse[]): string {
	return tools.map(t => `${t.name} (${t.count} ${t.count === 1 ? 'time' : 'times'}${t.failed ? ', failed' : ''})`).join(', ');
}

/**
 * CI-172: the app's record of the tools an earlier answer called, sent at the start of the NEXT user turn (never in the
 * assistant's words, so it is no pattern for the model's own answers).
 */
export function toolUseNote(tools: readonly IToolUse[]): string {
	return `(AnyAgent note, written by the app: in the answer above, the assistant really called these tools: ${describeToolUses(tools)}. Their results are not repeated here; read the current state with tools when you need it. Only real tool calls change anything.)`;
}

/** CI-172: the assistant turn of an earlier answer that had only tool calls (its tools are in the note after it). */
export const AGENT_CENTRAL_TOOLS_ONLY_TURN = '(This answer had no text besides its tool calls.)';

/** CI-172: the app's note for an earlier answer that claimed changes but called no tool (see agentCentralClaimGuard). */
export const NO_TOOL_CLAIM_NOTE = '(AnyAgent note, written by the app: in the answer above, the assistant called no tool, so nothing was changed, although its text said so.)';

/**
 * An assistant text without its tool blocks, with a short third-person record of the tools in their place (for the
 * summary request of CI-160 and the chat search of CI-162, which are not sent to the answering model as its own turn).
 */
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
		const start = i;
		while (i < lines.length && (lines[i].startsWith('>') || (lines[i].trim() === '' && TOOL_BLOCK_START.test(lines.slice(i + 1).find(l => l.trim() !== '') ?? '')))) {
			i++;
		}
		const { tools } = splitToolBlocks(lines.slice(start, i).join('\n'));
		out.push(`(AnyAgent record: tools called here: ${describeToolUses(tools)})`);
	}
	return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** One long turn cut in the middle to `max` characters (with a note). */
export function cutMiddle(text: string, max: number): string {
	if (text.length <= max) {
		return text;
	}
	const head = Math.floor(max * 0.6);
	const tail = max - head;
	return `${text.slice(0, head)}\n[... ${text.length - max} characters left out ...]\n${text.slice(text.length - tail)}`;
}

/** UI-123: the note an answer ends with when the user pressed Stop (shown in the bubble and saved with the answer). */
export const AGENT_CENTRAL_STOPPED_NOTE = '*(Generation stopped by user)*';

/**
 * UI-123: the assistant turn sent to the model for a user message that has no answer in the chat (stopped before the
 * answer was saved, or a chat saved before UI-123 with an empty answer), so the user and assistant turns alternate.
 */
export const AGENT_CENTRAL_NO_ANSWER_TURN = '(No answer: the reply to this message was stopped before it was finished.)';

/** UI-123: an answer stopped by the user: the text received so far (if any), then the stop note. */
export function withStoppedNote(text: string): string {
	const kept = String(text ?? '').replace(/\s+$/, '');
	if (kept.endsWith(AGENT_CENTRAL_STOPPED_NOTE)) {
		return kept;
	}
	return kept ? `${withBlockClosed(kept)}\n\n${AGENT_CENTRAL_STOPPED_NOTE}` : AGENT_CENTRAL_STOPPED_NOTE;
}

/**
 * The earlier turns of a chat for the model: `messages` are the chat's records BEFORE the current user message,
 * oldest first. Returns the newest turns within the limits, oldest first.
 *
 * UI-123: a user message without an answer after it (two user messages in a row, or a user message last) gets the
 * assistant turn AGENT_CENTRAL_NO_ANSWER_TURN, so it stays its own turn: providers join two user turns in a row into
 * one message (see conversationTurns), which merged a stopped message with the next one.
 */
export function buildAgentCentralHistory(messages: readonly { readonly role: 'user' | 'assistant'; readonly content: string }[], limits: { maxTurns?: number; maxChars?: number; turnChars?: number } = {}): IAgentHistoryMessage[] {
	const maxTurns = limits.maxTurns ?? AGENT_CENTRAL_HISTORY_MAX_TURNS;
	const maxChars = limits.maxChars ?? AGENT_CENTRAL_HISTORY_MAX_CHARS;
	const turnChars = limits.turnChars ?? AGENT_CENTRAL_HISTORY_TURN_CHARS;
	const turns: { role: 'user' | 'assistant'; text: string; note?: string }[] = [];
	for (const m of messages) {
		let raw: string;
		let note: string | undefined;
		if (m.role === 'assistant') {
			// CI-172: the tool record goes into a note of the app on the next user turn, not into the assistant's words
			const split = splitToolBlocks(m.content);
			const guarded = split.text.includes(FAKE_CLAIM_WARNING);
			raw = withoutCheckLines(split.text).split('\n').filter(l => !l.includes(FAKE_CLAIM_WARNING) && !l.includes(FAKE_CLAIM_NUDGE_SHOWN)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
			const notes = [split.tools.length ? toolUseNote(split.tools) : '', guarded ? NO_TOOL_CLAIM_NOTE : ''].filter(Boolean);
			note = notes.length ? notes.join('\n') : undefined;
			if (!raw && note) {
				raw = AGENT_CENTRAL_TOOLS_ONLY_TURN;
			}
		} else {
			raw = String(m.content ?? '').trim();
		}
		if (!raw) {
			continue;
		}
		if (m.role === 'user' && turns.length && turns[turns.length - 1].role === 'user') {
			turns.push({ role: 'assistant', text: AGENT_CENTRAL_NO_ANSWER_TURN });
		}
		turns.push({ role: m.role, text: raw, note });
	}
	if (turns.length && turns[turns.length - 1].role === 'user') {
		turns.push({ role: 'assistant', text: AGENT_CENTRAL_NO_ANSWER_TURN });
	}
	// CI-172: each note starts the user turn after its answer (after the last answer: a user turn of its own, which the
	// providers join with the message being sent, see conversationTurns)
	for (let i = 0; i < turns.length; i++) {
		const note = turns[i].note;
		if (!note) {
			continue;
		}
		if (i + 1 < turns.length) {
			turns[i + 1].text = `${note}\n\n${turns[i + 1].text}`;
		} else {
			turns.push({ role: 'user', text: note });
		}
	}
	const picked: IAgentHistoryMessage[] = [];
	let chars = 0;
	for (let i = turns.length - 1; i >= 0 && picked.length < maxTurns; i--) {
		const text = cutMiddle(turns[i].text, turnChars);
		if (chars + text.length > maxChars) {
			break;
		}
		chars += text.length;
		picked.unshift({ role: turns[i].role, text });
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
 * UI-185: `answered`: the conclusion call wrote the answer above this line; `chinese`: the user wrote in Chinese.
 */
export function agentCentralStepLimitMessage(steps: number, building = false, answered = false, chinese = false): string {
	if (chinese) {
		// UI-185: the user wrote in Chinese: the app's own line is in Chinese too (the Chinese word for "continue" goes on too)
		if (building) {
			// allow-any-unicode-next-line
			return `**我在 ${steps} 步后停下了**（一条消息最多这么多步），工作流还没建完，已建好的部分已保存。回复"继续"，我会从这里接着完成。`;
		}
		return answered
			// allow-any-unicode-next-line
			? `**我在 ${steps} 步后停下了**（一条消息最多这么多步），上面的回答来自目前读到的内容。回复"继续"，我会从这里接着查。`
			// allow-any-unicode-next-line
			: `**我在 ${steps} 步后停下了**（一条消息最多这么多步），还没有做完。回复"继续"，我会从这里接着做。`;
	}
	if (answered && !building) {
		// UI-185: the answer above was written from what was read before the limit
		return `**I stopped after ${steps} steps** (the most I take for one message), so the answer above is from what I read so far. Say "continue" and I will go on from here.`;
	}
	if (building) {
		// CI-167: stopped half-way through building: what is built is saved; "continue" finishes it
		return `**I stopped after ${steps} steps** (the most I take for one message) before the workflow was finished. What I built so far is saved. Say "continue" and I will finish it from here.`;
	}
	return `**I stopped after ${steps} steps** (the most I take for one message) before I finished. Say "continue" and I will go on from here.`;
}

/**
 * CI-165: the line Agent Central adds when the model twice replied with nothing (no text, no tool call) after it had
 * used tools: the answer never ends silently. "continue" goes on (the next message carries this conversation).
 */
export function agentCentralEmptyAnswerMessage(): string {
	return '**The AI stopped without an answer.** Say "continue" and it will go on from here.';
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
