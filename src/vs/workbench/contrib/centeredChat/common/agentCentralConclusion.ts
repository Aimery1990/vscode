/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AgentStopReason, IAgentLongRunOptions, IAgentLoopProgress } from '../../aiAgent/common/agentLoop.js';
import { AGENT_WRAP_UP, ITranscriptOptions, IWrapUpOptions, TOOLS_OFF_NOTICE, wrapUpNotice } from '../../aiAgent/common/agentLongRun.js';

/*
 * UI-185 (ANYAG-0902): an Agent Central answer leads with its conclusion.
 *
 * Real case (2026-12-21): "summarize what I did lately" used all 40 steps (31 tool calls, 4.8M tokens: a whole 2M
 * character ticket, then 15 AI Agent card settings one at a time) and the answer was only "I stopped after 40 steps".
 *
 * 1. The system prompt asks for the conclusion first, a one-line reading of a vague question, and the cheapest source
 *    ({@link AGENT_CENTRAL_ANSWER_RULE}).
 * 2. Close to the step limit the model is told to stop reading and answer: the AI Agent card's wrap-up (CI-191)
 *    ({@link centralLongRun}).
 * 3. At the step limit with no answer text, one model call without tools writes the conclusion from what was read
 *    ({@link needsConclusionCall}, {@link CONCLUSION_SYSTEM_PROMPT}, {@link buildConclusionRequest}).
 * 4. The answer (the text after the last tool call) is shown first; the steps before it are folded under one button
 *    ({@link splitAnswerAndSteps}, {@link stepsFoldLabel}).
 */

/** The answer rules of the Agent Central system prompt (kept short: the tool descriptions are already long). */
export const AGENT_CENTRAL_ANSWER_RULE = `HOW TO ANSWER (in the language of the user's message):
1. Your reply starts with: a one-sentence conclusion in plain words a non-technical user understands; then 3 to 5 short points (one per line); then one suggested next step. More details only after that. Never end with only tool output.
2. A vague question: first say in one line how you understood it, then answer that.
3. Read the cheapest source that answers the question first (a ticket's summary, its newest runs or work log, the newest tickets) and stop reading as soon as you can answer. A summary or overview question needs about 5 tool calls: then answer and offer to look deeper. Read an AI Agent card's settings in one call (field_path '/Custom/<card>'), never one setting at a time.`;

/**
 * The wrap-up of Agent Central: the AI Agent card's (told at 85% of the steps, at least 3 left) plus the conclusion
 * first; the last 3 steps go without tools, so the model must write its answer.
 */
export const AGENT_CENTRAL_WRAP_UP: IWrapUpOptions = { ...AGENT_WRAP_UP, extra: 'Start that answer with the conclusion in plain words.', toolsOffAtStepsLeft: 3 };

/** What the conclusion call reads of the steps (more than an AI Agent card's saved progress: it is all it gets). */
export const AGENT_CENTRAL_CONCLUSION_TRANSCRIPT: ITranscriptOptions = { maxChars: 40000, recentResults: 6, recentResultChars: 3000, olderResultChars: 800 };

/** The long-run options of an Agent Central answer: only the wrap-up (no stubs, no notes) and its steps for the conclusion. */
export function centralLongRun(): IAgentLongRunOptions {
	return { wrapUp: AGENT_CENTRAL_WRAP_UP, progressTranscript: AGENT_CENTRAL_CONCLUSION_TRANSCRIPT };
}

/** The row of the answer's steps for a notice of the agent loop about the wrap-up (undefined: another notice). */
export function wrapUpRowLabel(text: string): string | undefined {
	if (text === wrapUpNotice('time')) {
		// CI-212: own server (no step limit): the wrap-up comes near the time limit
		return 'Close to the time limit: asked the AI to stop reading and answer';
	}
	if (isWrapUpNotice(text)) {
		return 'Close to the step limit: asked the AI to stop reading and answer';
	}
	return text === TOOLS_OFF_NOTICE ? 'Last steps: tools turned off, the AI writes its answer' : undefined;
}

/** Whether a notice of the agent loop says the wrap-up message was sent. */
export function isWrapUpNotice(text: string): boolean {
	return text === wrapUpNotice('steps') || text === wrapUpNotice('tokens') || text === wrapUpNotice('time');
}

const TOOL_BLOCK_START = /^> \*\*AI Invoking Tool:\*\* `([^`]+)`/;

/** An answer's text split into the answer (after the last tool call) and the steps before it (tool blocks and the words between them). */
export interface IAnswerParts {
	readonly answer: string;
	readonly steps: string;
	/** The tool blocks in `steps`. */
	readonly toolCalls: number;
}

/**
 * Splits an Agent Central answer (its shown markdown) at the end of its last tool block. Without tool blocks the whole
 * text is the answer.
 */
export function splitAnswerAndSteps(text: string): IAnswerParts {
	const lines = String(text ?? '').split('\n');
	let end = -1;
	let toolCalls = 0;
	let i = 0;
	while (i < lines.length) {
		if (!TOOL_BLOCK_START.test(lines[i])) {
			i++;
			continue;
		}
		// a run of tool blocks: their quoted lines and the blank lines between two blocks (as splitToolBlocks)
		while (i < lines.length && (lines[i].startsWith('>') || (lines[i].trim() === '' && TOOL_BLOCK_START.test(lines.slice(i + 1).find(l => l.trim() !== '') ?? '')))) {
			if (TOOL_BLOCK_START.test(lines[i])) {
				toolCalls++;
			}
			i++;
		}
		end = i;
	}
	if (end < 0) {
		return { answer: String(text ?? ''), steps: '', toolCalls: 0 };
	}
	return { answer: lines.slice(end).join('\n').trim(), steps: lines.slice(0, end).join('\n').trim(), toolCalls };
}

/** The words of the button that shows / hides an answer's steps. */
export function stepsFoldLabel(toolCalls: number): string {
	return `Steps (${toolCalls.toLocaleString('en-US')} tool call${toolCalls === 1 ? '' : 's'})`;
}

/**
 * Whether the answer needs the conclusion call: it stopped at the step limit (CI-212: or at the time limit of a model
 * on the user's own server) and nothing was written after its last tool call (`shown`: the answer's text so far).
 */
export function needsConclusionCall(stopReason: AgentStopReason, shown: string): boolean {
	return (stopReason === 'max_steps' || stopReason === 'timeout') && !splitAnswerAndSteps(shown).answer.trim();
}

/** The system prompt of the conclusion call (one model call, no tools). */
export const CONCLUSION_SYSTEM_PROMPT = `You are Agent Central, the assistant of AnyAgent. Your answer to the user's message used all its steps reading with tools before you wrote it. Write the answer now, from the steps below only; you cannot call tools.
1. Start with a one-sentence conclusion that answers the question, in plain words a non-technical user understands. If the question was vague, first say in one line how you understood it.
2. Then 3 to 5 short points with what you found (one per line).
3. Then what you did not check yet (one short line, or leave it out when nothing is left) and one suggested next step.
Never invent facts the steps do not show. Do not describe the tools or the steps. Answer in the language of the user's message.`;

/** The user message of the conclusion call: the question and what was read. */
export function buildConclusionRequest(question: string, progress: IAgentLoopProgress | undefined): string {
	const cut = (t: string, max: number) => t.length > max ? `${t.slice(0, max)}\n... [cut]` : t;
	return [
		'=== THE USER\'S MESSAGE ===',
		cut(String(question ?? '').trim(), 6000),
		'',
		...(progress?.notes ? ['=== NOTES OF EARLIER STEPS ===', progress.notes.trim(), ''] : []),
		'=== WHAT YOU READ (oldest first) ===',
		progress?.recent?.trim() || '(nothing was read)',
		'',
		'Write the answer now.'
	].join('\n');
}

/** Whether a text is mostly Chinese (a Han character counts as much as 5 Latin letters, about one word): the app's own lines then are in Chinese. */
export function isMostlyChinese(text: string): boolean {
	const han = (String(text ?? '').match(/[\u3400-\u9fff]/g) ?? []).length;
	const latin = (String(text ?? '').match(/[A-Za-z]/g) ?? []).length;
	return han > 0 && han * 5 >= latin;
}

/** The reply of the conclusion call as answer text (without a thinking block); undefined when it is empty. */
export function finalizeConclusion(reply: string | undefined): string | undefined {
	const text = String(reply ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
	return text || undefined;
}
