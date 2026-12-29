/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { PROTECTED_NOT_RECORDED } from './protectedRecord.js';
import { IShrinkableText } from './toolResultFit.js';

/*
 * CI-191 (ANYAG-0842): long runs of the agent loop (an AI Agent card that read 30 files and ran 189 commands used
 * 20 million input tokens in 220 steps and ended with nothing written).
 *
 * 1. Cached input: providers reuse the unchanged start of a request (Alibaba Cloud Model Studio implicit / explicit
 *    cache, Anthropic cache_control, OpenAI and Gemini automatic). Cached input tokens are billed at about a tenth to a
 *    fifth of the normal price, so they count as {@link CACHED_INPUT_WEIGHT} toward a run's token limit.
 * 2. Older tool results become a short stub ({@link stubOlderToolResults}), in batches so the start of the request stays
 *    the same for several steps (the provider cache keeps hitting).
 * 3. When the conversation is still too long, its older part is folded into running notes with one model call
 *    ({@link AGENT_NOTES_SYSTEM_PROMPT}); the run goes on from the goal plus the notes.
 * 4. Close to a limit (steps, tokens or time) the model is told to stop investigating and deliver what it has
 *    ({@link wrapUpDue}, {@link wrapUpMessage}).
 *
 * This file has no browser imports, so the engine and the tests can use it.
 */

// ---------------------------------------------------------------------------------------------------------------
// Cached input tokens
// ---------------------------------------------------------------------------------------------------------------

/**
 * How much one cached input token counts toward the token limit. Providers bill a cache hit at 10% (Alibaba Cloud
 * explicit cache, Anthropic) to 20% (Alibaba Cloud implicit cache) of the input price; one fifth covers both, so the
 * limit still protects the user from runaway cost.
 */
export const CACHED_INPUT_WEIGHT = 0.2;

/** Token counts of a run or a step. `cached` is the part of `input` the provider read from its cache. */
export interface ITokenCounts {
	readonly input: number;
	readonly output: number;
	readonly cached?: number;
}

/** The tokens that count toward the token limit: uncached input + cached input x CACHED_INPUT_WEIGHT + output. */
export function tokensTowardLimit(u: ITokenCounts): number {
	const cached = Math.max(0, Math.min(u.input, u.cached ?? 0));
	return Math.max(0, u.input - cached) + Math.ceil(cached * CACHED_INPUT_WEIGHT) + Math.max(0, u.output);
}

// ---------------------------------------------------------------------------------------------------------------
// Older tool results become stubs
// ---------------------------------------------------------------------------------------------------------------

/**
 * Every tool result except the newest `keepRecent` becomes a stub (the tool, its arguments, the first lines and
 * {@link OLDER_OUTPUT_TRIMMED}). It is done only when at least `batch` results are due, so the start of the request
 * stays the same for `batch` steps in a row (a provider's prompt cache keeps hitting it).
 */
export interface IStubOlderToolResults {
	readonly keepRecent: number;
	readonly batch: number;
	/** Lines of the result the stub keeps. */
	readonly headLines: number;
	/** At most this many characters of those lines. */
	readonly headChars: number;
	/**
	 * Only when the request is longer than this (characters as sent). A real run showed that stubbing a small
	 * conversation makes the model read the same files again (more tokens, not fewer): below this size nothing is cut
	 * and the provider cache makes the repeated start cheap.
	 */
	readonly minRequestChars?: number;
}

/**
 * The settings of AI Agent card runs. Stubs are the fallback: the notes (AGENT_FOLD_AT_CHARS) come first, because they
 * keep the findings; stubs only cut a request that is still very long (a notes call failed), keeping the newest 10.
 */
export const AGENT_LONG_RUN_STUBS: IStubOlderToolResults = { keepRecent: 10, batch: 8, headLines: 12, headChars: 1200, minRequestChars: 280000 };

export const OLDER_OUTPUT_TRIMMED = 'older output trimmed; re-run the tool if you need it again';
const STUB_MARK = '[Older tool result';

/** The stub of an older tool result. `label` is the tool and its arguments when known. */
export function olderResultStub(label: string | undefined, text: string, o: Pick<IStubOlderToolResults, 'headLines' | 'headChars'>): string {
	const lines = text.split('\n').slice(0, Math.max(1, o.headLines)).join('\n');
	const head = lines.length > o.headChars ? `${lines.slice(0, o.headChars)}...` : lines;
	return `${STUB_MARK}${label ? ` of ${label}` : ''}, ${text.length} characters. First lines:\n${head}\n... ${OLDER_OUTPUT_TRIMMED}.]`;
}

export function isOlderResultStub(text: string): boolean {
	return text.startsWith(STUB_MARK);
}

/** Turns the older tool results of `parts` (oldest first) into stubs (see IStubOlderToolResults); returns how many. */
export function stubOlderToolResults(parts: readonly IShrinkableText[], o: IStubOlderToolResults): number {
	const results = parts.filter(p => p.kind === 'tool_result');
	const older = results.slice(0, Math.max(0, results.length - Math.max(0, o.keepRecent)));
	const due = older.filter(p => {
		const text = p.get();
		return !isOlderResultStub(text) && text.length > o.headChars + 300;
	});
	if (due.length === 0 || due.length < Math.max(1, o.batch)) {
		return 0;
	}
	for (const p of due) {
		p.set(olderResultStub(p.label, p.get(), o));
	}
	return due.length;
}

/** "anyagent_run_command {"command":"grep -rn foo src"}" (arguments cut to 200 characters; `safe` masks them before the cut, half a text is not recognised). */
export function toolLabel(name: string, args: unknown, safe: (text: string) => string = t => t): string {
	let a = safe(typeof args === 'string' ? args : JSON.stringify(args ?? {}));
	if (a.length > 200) {
		a = `${a.slice(0, 200)}...`;
	}
	return `${name} ${a}`;
}

// ---------------------------------------------------------------------------------------------------------------
// The run's own log (independent of the provider) and running notes
// ---------------------------------------------------------------------------------------------------------------

/** One item of what the model saw and did in a run, in order. */
export type AgentLogItem =
	| { readonly kind: 'assistant'; readonly text: string; readonly calls: readonly { readonly name: string; readonly args: unknown; /** CI-264: it has not ended, so it is not known yet whether it touches a protected location. */ running?: boolean; protected?: boolean }[] }
	| { readonly kind: 'tool'; readonly name: string; readonly args: unknown; readonly text: string; readonly isError?: boolean; /** CI-264: it touches a protected location. */ readonly protected?: boolean }
	| { readonly kind: 'user'; readonly text: string };

export interface ITranscriptOptions {
	/** The transcript is at most this long; the oldest items are left out first. */
	readonly maxChars: number;
	/** The newest this-many tool results keep up to `recentResultChars`; older ones up to `olderResultChars`. */
	readonly recentResults: number;
	readonly recentResultChars: number;
	readonly olderResultChars: number;
	/** CI-247: a cut result says that the call may be run again for the rest. */
	readonly runAgainNote?: boolean;
	/** CI-247: results that are given whole elsewhere in the same message. */
	readonly givenWhole?: ReadonlySet<AgentLogItem>;
	/** CI-264: the transcript is saved: calls that touch a protected location are left out, the texts are masked with this. */
	readonly saved?: (text: string) => string;
}

export const NOTES_TRANSCRIPT: ITranscriptOptions = { maxChars: 100000, recentResults: 6, recentResultChars: 4000, olderResultChars: 2500 };
export const PROGRESS_TRANSCRIPT: ITranscriptOptions = { maxChars: 16000, recentResults: 3, recentResultChars: 2000, olderResultChars: 240 };

function cut(text: string, max: number): string {
	const t = String(text ?? '');
	return t.length > max ? `${t.slice(0, max)}\n... [${t.length - max} more characters]` : t;
}

/** CI-247: a cut result the model may get again. */
function cutRunAgain(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}\n... [cut here: ${text.length - max} more characters are not shown. Run this call again if you need them.]` : text;
}

/** CI-247: the heading of the file reads a fold keeps whole. */
export const KEPT_READS_TITLE = '"FILES YOU READ LAST"';

/** The log as plain text (for the notes call and the saved progress). */
export function renderTranscript(items: readonly AgentLogItem[], o: ITranscriptOptions): string {
	const toolIdx = items.map((it, i) => it.kind === 'tool' ? i : -1).filter(i => i >= 0);
	const recent = new Set(toolIdx.slice(-Math.max(0, o.recentResults)));
	const safe = o.saved ?? (t => t);
	const label = (c: { readonly name: string; readonly args: unknown; readonly running?: boolean; readonly protected?: boolean }) => o.saved && c.running ? `${c.name} (it had not ended when this was saved)` : o.saved && c.protected ? `${c.name} (${PROTECTED_NOT_RECORDED})` : toolLabel(c.name, c.args, safe);
	const blocks = items.map((it, i) => {
		switch (it.kind) {
			case 'assistant': {
				const calls = it.calls.map(c => `  - calls ${label(c)}`).join('\n');
				return `Agent:${it.text.trim() ? ` ${cut(safe(it.text.trim()), 2000)}` : ''}${calls ? `\n${calls}` : ''}`;
			}
			case 'tool':
				if (o.givenWhole?.has(it)) {
					return `Result of ${label(it)}: whole, under ${KEPT_READS_TITLE}`;
				}
				return `Result of ${label(it)}${it.isError ? ' (failed)' : ''}:\n${(o.runAgainNote ? cutRunAgain : cut)(o.saved && it.protected ? PROTECTED_NOT_RECORDED : safe(it.text), recent.has(i) ? o.recentResultChars : o.olderResultChars)}`;
			case 'user':
				return `Message to the agent: ${cut(safe(it.text), 1500)}`;
		}
	});
	let total = blocks.reduce((n, b) => n + b.length + 2, 0);
	let from = 0;
	while (total > o.maxChars && from < blocks.length - 1) {
		total -= blocks[from].length + 2;
		from++;
	}
	const out = blocks.slice(from).join('\n\n');
	return from > 0 ? `[${from} earlier items left out]\n\n${out}` : out;
}

/** The notes are at most this long (the model is asked for this; a longer reply is cut a little later). */
export const AGENT_NOTES_MAX_CHARS = 6000;
const AGENT_NOTES_KEEP_CHARS = 9000;

export const AGENT_NOTES_SYSTEM_PROMPT = `You keep the working notes of an AI agent that works on a task step by step with tools. The agent's conversation is too long to send in full, so from now on the agent reads your notes instead of its earlier steps.

Write the new notes: merge the old notes (if any) with the new steps. They replace the old notes, so keep everything from the old notes that still matters.
Keep:
1. What the goal asks for, and what is already done.
2. The findings so far, with exact file paths, line numbers, names, numbers and short quotes the result will need.
3. The files already read and the commands already run (one short line each), so the agent does not repeat them.
4. The files written or changed.
5. What is left to do next.
Leave out tool output that did not matter.
Write plain text with short headed sections, at most ${AGENT_NOTES_MAX_CHARS} characters. Reply with the notes only.`;

/** The user message of the notes call. */
export function buildNotesRequest(goal: string, oldNotes: string | undefined, transcript: string): string {
	return [
		'=== THE AGENT\'S TASK ===',
		cut(goal.trim(), 6000),
		'',
		'=== OLD NOTES ===',
		oldNotes?.trim() || '(none yet)',
		'',
		'=== NEW STEPS (oldest first) ===',
		transcript,
		'',
		'Write the new notes now.'
	].join('\n');
}

/** The reply of the notes call as notes: without a thinking block, trimmed and cut. */
export function finalizeNotes(reply: string, keep = AGENT_NOTES_KEEP_CHARS): string {
	const text = String(reply ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
	return text.length > keep ? `${text.slice(0, keep)}\n[... notes cut here ...]` : text;
}

/** The first user message after a fold: the task, then the notes (and the newest steps word for word). */
export function messageWithNotes(userMessage: string, notes: string, recentSteps?: string, keptReads?: string): string {
	const parts = [userMessage.trim(), '', '=== YOUR NOTES FROM YOUR EARLIER STEPS ===', '(Your earlier steps are no longer sent to you; these notes replace them. Do not redo work listed here; re-run a tool only if you need its exact output again.)', notes.trim()];
	if (keptReads) {
		parts.push('', `=== ${KEPT_READS_TITLE.replace(/"/g, '')} (whole, as they were when you read them) ===`, keptReads);
	}
	if (recentSteps?.trim()) {
		parts.push('', '=== YOUR MOST RECENT STEPS ===', recentSteps.trim());
	}
	parts.push('', 'Continue the task from here.');
	return parts.join('\n');
}

/**
 * When the request (characters as sent) is longer than this after the stubs, the older part is folded into notes. About
 * 40k tokens: well below every model's input limit. A model whose context size is known folds later (contextLimits.ts).
 */
export const AGENT_FOLD_AT_CHARS = 160000;

// ---------------------------------------------------------------------------------------------------------------
// Wrap-up before a limit
// ---------------------------------------------------------------------------------------------------------------

export type WrapUpLimit = 'steps' | 'tokens' | 'time';

export interface IWrapUpOptions {
	/** Tell the model to finish when this part of a limit is used (0.85). */
	readonly fraction: number;
	/** At least this many steps are left for the result (the step trigger is earlier on small step limits). */
	readonly reserveSteps: number;
	/** UI-185: one more sentence for the wrap-up message (Agent Central: start the answer with the conclusion). */
	readonly extra?: string;
	/**
	 * UI-185: when at most this many steps are left (or the wrap-up came for the time limit), the next requests let the
	 * model only write text: it must answer with what it has ({@link TOOLS_OFF_MESSAGE}). Undefined: tools stay on.
	 */
	readonly toolsOffAtStepsLeft?: number;
}

/** UI-185: what the model is told when its tools are turned off before the limit. */
export const TOOLS_OFF_MESSAGE = 'Your tools are now turned off because the limit is near. Write your final answer now from what you already know.';

/** UI-185: the notice when the tools were turned off for the last steps. */
export const TOOLS_OFF_NOTICE = 'The limit was near, so the AI\'s tools were turned off for its last steps and it writes its answer with what it has.';

/** UI-187: what the model is told when its tools are turned off because its calls brought nothing new. */
export const NO_PROGRESS_TOOLS_OFF_MESSAGE = 'Your last tool calls brought nothing new: they repeated reads you already have. Your tools are now turned off. Write your final answer now from what you already read, with the specifics you found.';

/** UI-187: the notice when the tools were turned off because the calls brought nothing new. */
export const NO_PROGRESS_TOOLS_OFF_NOTICE = 'The AI kept repeating reads that brought nothing new, so its tools were turned off and it writes its answer with what it has.';

/** UI-187: the system prompt of an AI Agent card's conclusion call (no tools) after its calls brought nothing new. */
export const CARD_CONCLUSION_SYSTEM_PROMPT = 'You are an AI agent. Your run was stopped because your last tool calls only repeated what you already had, and you did not write your answer. Write your final answer now from the steps below only; you cannot call tools. Start with a one-sentence conclusion, then what you found (one point per line), then what is still left to do. Never invent facts the steps do not show.';

/** UI-187: the user message of the card's conclusion call: the goal and what was read. */
export function cardConclusionRequest(goal: string, progress: { readonly notes?: string; readonly recent: string } | undefined, languageRule?: string, notDone: readonly string[] = []): string {
	const g = String(goal ?? '').trim();
	return [
		'=== YOUR GOAL ===',
		g.length > 6000 ? `${g.slice(0, 6000)}\n... [cut]` : g,
		'',
		...(progress?.notes ? ['=== NOTES OF EARLIER STEPS ===', progress.notes.trim(), ''] : []),
		'=== WHAT YOU READ (oldest first) ===',
		progress?.recent?.trim() || '(nothing was read)',
		'',
		...(notDone.length ? ['=== NOT FINISHED (say so in the answer, with why) ===', ...notDone.map(x => `- ${x}`), ''] : []),
		languageRule ? `Write your final answer now. ${languageRule}` : 'Write your final answer now.'
	].join('\n');
}

/** UI-185: whether the next request goes without tools (`stepsLeft`: undefined when the step limit is not set). */
export function toolsOffDue(o: IWrapUpOptions | undefined, stepsLeft: number | undefined, wrappedUp: WrapUpLimit | undefined): boolean {
	if (o?.toolsOffAtStepsLeft === undefined) {
		return false;
	}
	return (stepsLeft !== undefined && stepsLeft <= o.toolsOffAtStepsLeft) || wrappedUp === 'time';
}

export const AGENT_WRAP_UP: IWrapUpOptions = { fraction: 0.85, reserveSteps: 3 };

export interface IWrapUpState {
	readonly steps: number;
	readonly maxSteps: number;
	/** Tokens toward the limit so far (tokensTowardLimit). */
	readonly tokens: number;
	readonly maxTokens?: number;
	/** Tokens toward the limit of the last step (a step costs about this much again). */
	readonly lastStepTokens: number;
	readonly elapsedMs: number;
	readonly timeLimitMs?: number;
	/** Average time of a step so far. */
	readonly avgStepMs: number;
}

/**
 * Which limit the run is close to (undefined: none): `fraction` of it is used, or the reserved steps would not fit in
 * what is left at the cost of the last step.
 */
export function wrapUpDue(s: IWrapUpState, o: IWrapUpOptions = AGENT_WRAP_UP): WrapUpLimit | undefined {
	// CI-191: only the limits that are set (a step limit of Infinity, no token or time limit: never)
	if (s.maxSteps > 0 && isFinite(s.maxSteps)) {
		const at = Math.max(1, Math.min(Math.floor(s.maxSteps * o.fraction), s.maxSteps - o.reserveSteps));
		if (s.steps >= at) {
			return 'steps';
		}
	}
	if (s.maxTokens !== undefined && s.maxTokens > 0 && (s.tokens >= s.maxTokens * o.fraction || s.tokens + s.lastStepTokens * o.reserveSteps >= s.maxTokens)) {
		return 'tokens';
	}
	if (s.timeLimitMs !== undefined && s.timeLimitMs > 0 && (s.elapsedMs >= s.timeLimitMs * o.fraction || s.elapsedMs + s.avgStepMs * o.reserveSteps >= s.timeLimitMs)) {
		return 'time';
	}
	return undefined;
}

const LIMIT_WORDS: Readonly<Record<WrapUpLimit, string>> = { steps: 'step', tokens: 'token', time: 'time' };

/** What the model is told when the run is close to a limit. */
export function wrapUpMessage(limit: WrapUpLimit, left: string, extra?: string): string {
	return `You are close to your ${LIMIT_WORDS[limit]} limit (${left} left). Stop investigating now and do not start new searches. Use your next steps only to deliver the result with what you already know: if the goal asks for a file or document, write it now (mark the parts that are not finished); then give your final answer: what you found, what you did, and what is still left to do.${extra?.trim() ? ` ${extra.trim()}` : ''}`;
}

/** The notice the card shows when the wrap-up message was sent. */
export function wrapUpNotice(limit: WrapUpLimit): string {
	return `The run was close to its ${LIMIT_WORDS[limit]} limit, so the AI was asked to stop investigating and give its result so far.`;
}

// ---------------------------------------------------------------------------------------------------------------
// Alibaba Cloud Model Studio explicit cache
// ---------------------------------------------------------------------------------------------------------------

/**
 * The models of Alibaba Cloud Model Studio with explicit cache (`cache_control: {"type": "ephemeral"}` on content
 * blocks; https://www.alibabacloud.com/help/en/model-studio/context-cache, December 2026). Dated versions
 * ("qwen3.8-max-0902", "qwen3.7-max-2026-05-20") count as their model. Other models get the implicit cache (automatic).
 */
const ALIYUN_EXPLICIT_CACHE_MODELS: ReadonlySet<string> = new Set([
	'qwen4-max', 'qwen3.8-max', 'qwen3.7-max', 'qwen4-35b-a3b', 'qwen3.8-2.4t-a95b', 'qwen3.8-27b',
	'qwen3.7-plus', 'qwen3.6-plus', 'qwen3.5-plus', 'qwen-plus', 'qwen3.8-flash', 'qwen3.7-flash', 'qwen3.6-flash',
	'qwen3.5-flash', 'qwen-flash', 'qwen3-coder-flash', 'qwen3-vl-plus', 'qwen-doc-turbo',
	'kimi-k3.1-pro', 'kimi-k3', 'kimi-k2.6', 'kimi-k2.5', 'kimi-k2.7-code', 'glm-5.1'
]);

/** Whether an Alibaba Cloud model takes explicit cache markers. */
export function aliyunExplicitCacheModel(model: string): boolean {
	const m = String(model ?? '').trim().toLowerCase();
	if (m.startsWith('mindlab/macaron-')) {
		return true;
	}
	const base = m.replace(/-(\d{4}-\d{2}-\d{2}|\d{4})$/, '');
	return ALIYUN_EXPLICIT_CACHE_MODELS.has(base);
}

/** The marker of a content block the provider should cache up to (Alibaba Cloud explicit cache and Anthropic). */
export const CACHE_CONTROL = { type: 'ephemeral' } as const;
