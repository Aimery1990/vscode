/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { ICommitMade } from './runEvidence.js';
import { ICompactOlderToolResults } from './toolResultFit.js';
import { IStubOlderToolResults, ITranscriptOptions, IWrapUpOptions, WrapUpLimit } from './agentLongRun.js';
import { IDeliveryVerdict } from './deliveryState.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IToolArgsProblem } from './toolArgs.js';
import { IIntentResume, IIntentTimeline } from './intentPlan.js';
import type { IRestoreKept } from './restorePoints.js';
import { INotRun } from './notRun.js';
import type { IReachPolicy, IReachState } from './modelReach.js';
import type { IRepeats, ReplyPart } from './endlessReply.js';

/*
 * CI-140: the shared "model + tools" loop of AnyAgent (Agent Central and the AI Agent card use the same one).
 * This file only holds the types of a loop run; the loop itself is browser/agentLoopEngine.ts and the provider
 * adapters (Anthropic, Gemini, OpenAI chat / Responses incl. Alibaba Cloud and custom OpenAI-compatible endpoints)
 * are browser/llmProviders/*.
 */

/** CI-167: the AI Agent card's tool for saying that the goal cannot be reached. */
export const GOAL_NOT_REACHED_TOOL = 'report_goal_not_reached';
/** CI-141: the AI Agent card's tool that gives a JSON answer. */
export const SUBMIT_FINAL_ANSWER_TOOL = 'submit_final_answer';

/** Reasoning strength of a run: `default` sends nothing (the model's own default). */
export type AgentEffort = 'default' | 'low' | 'medium' | 'high';

export const AGENT_EFFORTS: readonly AgentEffort[] = ['default', 'low', 'medium', 'high'];

/**
 * UI-196: what a request may ask for: a card's strength, or `off` (Agent Central's Quick level): thinking off where the
 * provider has a switch, its lowest setting where it has no switch, else nothing. Not a card setting.
 */
export type AgentRequestEffort = AgentEffort | 'off';

/** A tool the model may call (name, description and JSON Schema of the arguments). */
export interface IAgentLoopTool {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: object;
	/**
	 * CI-218: the tool group (toolSlim.ts AgentToolGroup). With `toolGroups` on the request, a tool of a group that is
	 * not sent yet stays out of the requests until the model asks for the group (anyagent_tool_help) or calls the tool.
	 */
	readonly group?: string;
	/** CI-310: what a group that is not one of toolSlim.ts holds (the tools of one MCP server). */
	readonly groupWhat?: string;
	/** CI-218: the tool's full guide (its long description and every parameter's full text), given by anyagent_tool_help. */
	readonly guide?: string;
}

/** One tool call the model asked for. */
export interface IAgentToolCall {
	readonly id: string;
	readonly name: string;
	readonly args: Record<string, unknown>;
	/**
	 * CI-175: the arguments the model sent could not be used (not valid JSON, cut off, not an object): the loop does not
	 * run the call; the model is told the real cause (toolArgsErrorForModel) and the raw text stays here for the log.
	 */
	readonly argsProblem?: IToolArgsProblem;
	/** CI-216: the reason the model gave for this call (its step_why), shown in a permission request. */
	readonly why?: string;
}

/** What a tool call gave back (the text the model reads). */
export interface IAgentToolOutcome {
	readonly text: string;
	/** AI-82: what AnyAgent tells the model about this call: it stands behind the result, also behind one that is cut. */
	readonly told?: string;
	readonly isError?: boolean;
	/** AI-35: pictures the model gets after the results of the step (one it looks at itself). */
	readonly images?: readonly IAgentImage[];
	/** Set when the call was not run (not allowed, outside the change scope, recursion ...): the reason. */
	readonly blocked?: string;
	/** CI-246: who or what stopped a call that was not run, for its step (the model reads `text`). */
	readonly notRun?: INotRun;
	/** CI-141: the call gave the final answer (submit_final_answer accepted): the run ends after this step. */
	readonly final?: boolean;
	/**
	 * CI-193: the call ran model calls of its own (anyagent_explore): their tokens per model and their number. The loop
	 * adds them to the run's usage and counts them toward the run's step and token limits.
	 */
	readonly subUsage?: Readonly<Record<string, IAgentUsage>>;
	readonly subSteps?: number;
	/** CI-247: the call gave a file a content it did not have before in this run (FileProgress): the item really moved. */
	readonly realChange?: boolean;
	/** CI-249: the names of what got a new content (files, tickets, templates); a check command (or ticket run) that passed. */
	readonly made?: readonly string[];
	readonly passed?: string;
	/** CI-251: the paths of the files the call changed (also a command). */
	readonly changedFiles?: readonly string[];
	/** AI-07: of the files a command changed, the ones that were there before it. */
	readonly overwritten?: readonly string[];
	/** AI-07: the same, when a command of another task ran at the same time and may have written them. */
	readonly overwrittenBeside?: readonly string[];
	/** AI-49: files and folders that git ignored and that are gone since a command ran: nobody has a copy. */
	readonly gone?: readonly string[];
	/** CI-251: a command that ended with an error (what it changed does not count as the fix of an earlier step). */
	readonly commandFailed?: true;
	/** CI-251: the commits a command made. */
	readonly commits?: readonly ICommitMade[];
	/** CI-259: the call put files back to a restore point: the line for the timeline. */
	readonly wentBack?: string;
	/** CI-264: the call touches a protected location: its arguments and result are in nothing that is saved (undefined: not checked). */
	readonly protected?: boolean;
	/** CI-216: a short note for the step row (not for the model): "Read-only command, allowed automatically". */
	readonly note?: string;
	/** CI-217: protected items were left out of this result: the key of the call (the step row offers "Allow access…"). */
	readonly leftOutKey?: string;
}

/** CI-193: what is left of the run's limits when a tool call starts (undefined: no limit). */
export interface IAgentToolBudget {
	readonly stepsLeft?: number;
	readonly tokensLeft?: number;
}

/** The provider and model of a run. */
export interface IAgentLoopProvider {
	/** gemini | openai | anthropic | aliyun | custom-openai (anything else is called with the OpenAI protocol). */
	readonly providerId: string;
	readonly model: string;
	/** Sent only in request headers, never in URLs, logs or error texts. */
	readonly apiKey: string;
	/** Endpoint of OpenAI-compatible providers (custom-openai, aliyun); `openai` defaults to api.openai.com. */
	readonly baseUrl?: string;
}

/** CI-146: an earlier turn of the conversation (plain text; tool calls of earlier turns are summarized by the caller). */
export interface IAgentHistoryMessage {
	readonly role: 'user' | 'assistant';
	readonly text: string;
}

/** UI-145: an image sent with the current user message (base64 data, no `data:` prefix). */
export interface IAgentImage {
	readonly name: string;
	/** e.g. image/png, image/jpeg */
	readonly mimeType: string;
	readonly base64: string;
	/** AI-35: where the file lies, when a tool opened it. */
	readonly path?: string;
}

/** UI-145: shown when the model refused the images and the message was sent again without them. */
export const IMAGES_NOT_SUPPORTED_NOTICE = 'This model cannot read images, so the message was sent without them. Pick a model that can read images and send again.';

/** UI-145: whether a provider error says the model takes no image input (then the images are left out once). */
export function isImageRejection(status: number | undefined, message: string): boolean {
	if (status !== undefined && status !== 400 && status !== 415 && status !== 422) {
		return false;
	}
	const lower = String(message ?? '').toLowerCase();
	return /image|vision|multimodal|multi-modal|image_url|input_image|inline_data/.test(lower);
}

/** UI-145: the `data:` URL of an image. */
export function imageDataUrl(image: IAgentImage): string {
	return `data:${image.mimeType};base64,${image.base64}`;
}

/** UI-145: characters of the image data in a request (left out when the request size is measured). */
export function imagesChars(images: readonly IAgentImage[] | undefined): number {
	return (images ?? []).reduce((n, i) => n + i.base64.length + i.mimeType.length + 32, 0);
}

export interface IAgentLoopRequest {
	readonly provider: IAgentLoopProvider;
	readonly systemPrompt: string;
	readonly userMessage: string;
	/** UI-145: images sent with `userMessage` (vision models). A model that refuses them gets the message without them once, with IMAGES_NOT_SUPPORTED_NOTICE. */
	readonly userImages?: readonly IAgentImage[];
	/** CI-146: the earlier turns of the conversation, oldest first (sent before `userMessage`). */
	readonly history?: readonly IAgentHistoryMessage[];
	readonly tools: readonly IAgentLoopTool[];
	readonly effort: AgentRequestEffort;
	/** UI-212: how long a model that cannot be reached is tried again (event `reach`). Undefined: the call fails at once. */
	readonly reach?: IReachPolicy;
	/** One step = one model call. */
	readonly maxSteps: number;
	/** Undefined: no time limit. */
	readonly timeLimitMs?: number;
	/** Input + output tokens of the whole run. Undefined: no limit. */
	readonly maxTotalTokens?: number;
	/**
	 * A tool result longer than this is cut (with a note) before the model reads it. Undefined: AGENT_TOOL_RESULT_MAX_CHARS
	 * (CI-148: every result is capped; binary and cached data are always left out).
	 */
	readonly toolResultLimit?: number;
	/**
	 * CI-148: the most characters one model request may have. Before every request the conversation is shortened to fit
	 * (older tool results, then earlier turns, then the newest tool results). Undefined: agentInputCharLimit(provider, model).
	 */
	readonly maxInputChars?: number;
	/** CI-188: shorten older long tool results before every request (long coding runs); the newest stay full. */
	readonly compactOlderToolResults?: ICompactOlderToolResults;
	/**
	 * AI-105: what the model thought in its earlier steps goes back to it with the next request, as the providers want it in a
	 * tool loop. Without it the model plans anew after every call. (Claude, Gemini and the Responses API always get theirs.)
	 */
	readonly keepsThoughts?: boolean;
	/** CI-191: long runs (AI Agent card); see agentLongRun.ts. Undefined: none of it (Agent Central). */
	readonly longRun?: IAgentLongRunOptions;
	/**
	 * CI-193: tools whose calls in one step run at the same time (at most `maxParallel`, default 3), e.g. several
	 * anyagent_explore calls. Their results go back in the order the model asked. Every other tool runs one by one.
	 */
	readonly parallelTools?: readonly string[];
	readonly maxParallel?: number;
	/**
	 * UI-187: the sentence every message the loop itself adds to the conversation ends with (the wrap-up, the tools-off
	 * step, the empty-answer nudge), e.g. "Answer in Chinese (the user's language)." Undefined: nothing added.
	 */
	readonly languageRule?: string;
	/**
	 * UI-188: plan the answer first (one call without tools lists the items asked for and their order), add the step
	 * fields (item, why, verdict, item done) to every tool, re-plan an item that does not progress. Undefined: none of it.
	 */
	readonly intent?: IAgentIntentOptions;
	/**
	 * CI-218: only the tools of these groups (and the tools without a group) are sent at first, plus anyagent_tool_help,
	 * which names the other groups and gives full guides. A group the model asks for (or a tool of it the model calls) is
	 * sent from the next request on, and `onAdded` is told (Agent Central keeps it for the rest of the conversation).
	 * Undefined: every tool of `tools` is sent (as before), without anyagent_tool_help.
	 */
	readonly toolGroups?: IAgentToolGroupOptions;
	/** CI-247: the tools that end the run (a submitted answer, "goal not reached"): held back while items are still set aside. */
	readonly endTools?: readonly string[];
}

/** CI-218: which tool groups a run sends (see IAgentLoopRequest.toolGroups). */
export interface IAgentToolGroupOptions {
	readonly sent: readonly string[];
	onAdded?(groups: readonly string[]): void;
}

/** UI-188: the request the plan is made from (see common/intentPlan.ts). */
export interface IAgentIntentOptions {
	/** The user's request word for word (Agent Central: the newest message; the AI Agent card: its Goal). It anchors every re-plan. */
	readonly request: string;
	/** CI-259: the card's rules (the plan call reads there whether commits are asked for). */
	readonly rules?: string;
	/** A short text of the conversation before it (Agent Central), so a follow-up question is understood. */
	readonly context?: string;
	/**
	 * UI-196 (Agent Central's Standard thinking level): the tools get only the Reason / Expected fields, the gate asks
	 * only those, a one-item plan has no gate, and no [eval] block is asked for.
	 */
	readonly light?: boolean;
	/** CI-247 (Continue): the plan of the earlier round and how far each item got; used when the request is the same. */
	readonly resume?: IIntentResume;
}

/** CI-191: how a long run saves tokens and ends with a result (see agentLongRun.ts). */
export interface IAgentLongRunOptions {
	/** Older tool results become stubs (in batches); used instead of `compactOlderToolResults`. */
	readonly stubs?: IStubOlderToolResults;
	/** When a request is longer than this (characters) after the stubs, the older steps are folded into notes. */
	readonly foldAtChars?: number;
	/** CI-247, AI-98: the context (tokens) the limits of the run are parts of: it folds much later than without it (contextLimits.ts). */
	readonly contextTokens?: number;
	/** Close to a limit, the model is told to finish now. */
	readonly wrapUp?: IWrapUpOptions;
	/** The task without earlier progress (the first message after a fold is this plus the notes). Undefined: userMessage. */
	readonly baseUserMessage?: string;
	/** AI-66: what the notes are to have in them, when not what AGENT_NOTES_SYSTEM_PROMPT says, and how long they may be. */
	readonly notes?: { readonly prompt: string; readonly maxChars: number };
	/** Notes of earlier rounds (Continue): the first fold merges them. */
	readonly priorNotes?: string;
	/** UI-185: how much of the steps `progress.recent` keeps. Undefined: PROGRESS_TRANSCRIPT. */
	readonly progressTranscript?: ITranscriptOptions;
}

/** CI-191: what a run that did not finish leaves to go on from (Continue). */
export interface IAgentLoopProgress {
	/** The running notes (from the folds of this run, or the earlier rounds' notes); undefined: no fold happened. */
	readonly notes?: string;
	/** The steps after the last fold as plain text (older tool results shortened). */
	readonly recent: string;
	/** CI-264: `recent` as it may be saved: without what came from protected locations (undefined: the same as `recent`). */
	readonly recentSaved?: string;
	/** CI-247: the plan with its unfinished and set-aside items (undefined: no plan, or nothing left in it). */
	readonly plan?: IIntentResume;
}

/** `no_progress` (CI-247): every change of approach was used and the work still did not get further. */
export type AgentStopReason = 'no_progress' | 'done' | 'max_steps' | 'timeout' | 'token_budget' | 'cancelled' | 'error';

export interface IAgentUsage {
	readonly input: number;
	readonly output: number;
	/** CI-191: the part of `input` the provider read from its prompt cache (counts less toward the token limit). */
	readonly cached?: number;
	/** True when the provider did not report a count and it was estimated from the text length. */
	readonly estimated?: boolean;
}

export type AgentLoopEvent =
	| { readonly kind: 'step_start'; readonly step: number }
	| { readonly kind: 'text_delta'; readonly step: number; readonly text: string }
	| { readonly kind: 'thinking'; readonly step: number; readonly text: string }
	| { readonly kind: 'tool_call'; readonly step: number; readonly call: IAgentToolCall }
	| { readonly kind: 'tool_result'; readonly step: number; readonly call: IAgentToolCall; readonly outcome: IAgentToolOutcome; readonly durationMs: number }
	| { readonly kind: 'notice'; readonly text: string; /** AI-37: it is about a reply that was ended, for it went round */ readonly repeats?: IRepeats; /** UI-250: the AI was told to go on in another way; why, in a few words */ readonly told?: string }
	/** UI-212: the model cannot be reached; the same call is tried again (IReachPolicy), or it answers again. */
	| { readonly kind: 'reach'; readonly step: number; readonly reach: IReachState }
	/**
	 * AI-37: what came of the reply of this step so far is no part of the run. The connection was lost while it came, and the
	 * same request is sent again; or (`because`, for the user) it was ended, for it went round. `kept`: what it said before
	 * that is the reply now.
	 */
	| { readonly kind: 'reply_dropped'; readonly step: number; readonly because?: string; readonly kept?: string }
	/** CI-254: a call that was not taken (its step fields are missing, items are left): the model gets `text`; no step of the run */
	| { readonly kind: 'sent_back'; readonly step: number; readonly call: IAgentToolCall; readonly text: string }
	/** UI-188: the plan and its timeline changed (a copy of it) */
	| { readonly kind: 'intent'; readonly timeline: IIntentTimeline }
	| { readonly kind: 'usage'; readonly step: number; readonly usage: IAgentUsage; readonly total: IAgentUsage; /** CI-193: the model that used them */ readonly model?: string; /** AI-07: the requests these tokens are of (a helper makes several); else one */ readonly calls?: number; /** CI-193: tokens per model so far */ readonly byModel?: Readonly<Record<string, IAgentUsage>>; /** AI-81: of a call that failed: its step is not answered */ readonly failed?: boolean };

export interface IAgentLoopResult {
	/** Text of the last model turn that had text (the answer when `stopReason` is `done`, else the partial answer). */
	readonly finalText: string;
	readonly stopReason: AgentStopReason;
	/** Model calls made. */
	readonly steps: number;
	readonly toolCalls: number;
	readonly usage: IAgentUsage;
	readonly notices: readonly string[];
	/** `error` only: what went wrong (never contains the API key). */
	readonly error?: string;
	/**
	 * CI-165: true when the run ended because the model twice replied with nothing (no text, no tool call) after it had
	 * used tools (it was told once to go on: EMPTY_ANSWER_NUDGE). `stopReason` is then 'done' with no answer.
	 */
	readonly emptyAnswer?: boolean;
	/** CI-191: the limit the run was close to when the model was told to finish (`longRun.wrapUp`). */
	readonly wrappedUp?: WrapUpLimit;
	/** CI-191: a run that did not end with 'done', or ended after the wrap-up message (with `longRun`): what to go on from. */
	readonly progress?: IAgentLoopProgress;
	/** UI-212: `error` only: the model could not be reached (the same request can be sent again later). */
	readonly unreachable?: boolean;
	/** CI-191: the times the older steps were folded into notes. */
	readonly folds?: number;
	/** CI-193: the tokens per model name (the main model, the Fast model of notes and sub-tasks). */
	readonly usageByModel?: Readonly<Record<string, IAgentUsage>>;
	/** CI-193: model calls made inside tool calls (anyagent_explore); they count toward the step limit. */
	readonly subSteps?: number;
	/** UI-187: the tools were turned off early because the model's calls brought nothing new (`noProgress`). */
	readonly stalled?: boolean;
	/** UI-188: the plan of the answer and how it went (`request.intent`). */
	readonly intent?: IIntentTimeline;
	/** UI-187: with `stalled`: the model still asked for tools when the run ended (its last text is not an answer). */
	readonly endedAskingTools?: boolean;
}

/** CI-165: what the model is told when it replies with nothing after using tools (one time per run). */
export const EMPTY_ANSWER_NUDGE = 'You stopped without giving an answer. Continue the task: call the tools you still need, or give your final answer to the user now.';

/** AI-37: said to a model whose last reply went round and round and was ended. */
export const endlessReplyMessage = (says: string) => `Your last reply was stopped, for it only said the same again and again${says ? `: "${says}"` : ''}. Nothing of it was used. Go on from where you were before it, and come to the point in few words. When a file really needs many lines like that, let a program write them.`;

/** The same for the user. */
export const endlessReplyNotice = (again: boolean, kept?: boolean) => again
	? `The reply of the AI repeated itself without end once more. It was stopped${kept ? ', and what it said before that is its answer.' : ' and counts as no reply.'}`
	: 'The reply of the AI repeated itself without end. It was stopped and asked for once more.';

/** CI-165: the notice of a run that ended with an empty answer twice. */
export const EMPTY_ANSWER_NOTICE = 'The AI stopped without an answer: it replied with nothing twice after using tools.';

/**
 * CI-196: what onAnswer may return: `retry` sends the text back to the model (the run goes on); `subUsage`: tokens of
 * model calls the check made itself (the completion check), counted toward the run like a tool's sub-tasks.
 */
export interface IAgentAnswerReply {
	readonly retry?: string;
	readonly subUsage?: Readonly<Record<string, IAgentUsage>>;
	/**
	 * CI-214: the retry sends the model back to work with tools (the reference check): with a plan (UI-188) the message
	 * also reminds it to fill the step fields (the model tended to drop them after a send-back).
	 */
	readonly backToTools?: boolean;
	/**
	 * UI-190: the completion check found that the answer claims a change that failed (UI-186's false_claim, the sentence
	 * quoted): the failed change step is flagged in the plan's chain.
	 */
	readonly falseClaim?: string;
}

/** AI-07: what the caller says after the tool calls of a turn (`onTurnEnd`). */
export interface IAgentTurnEnd {
	/** A text for the model, read with its next turn. */
	readonly say?: string;
	/** The loop ends now, with `done` (`say` is not used then: nobody would read it). */
	readonly stop?: boolean;
	/** Tokens of model calls the caller made meanwhile, counted toward the run like a tool's sub-tasks. */
	readonly subUsage?: Readonly<Record<string, IAgentUsage>>;
}

/** CI-247: the caller's count of calls that brought nothing new (NoProgressTracker, RepeatedFileReads). */
export interface INoProgressHost {
	/** Checked after every step: the repeated calls when they are a stall, else undefined. */
	repeated(): readonly string[] | undefined;
	/** The approach was changed: count again, and let lost content be read once more. */
	restart(): void;
	/** CI-249: the last calls were repeats: this host's own note or a change of approach handles that stall. */
	repeating?(): boolean;
	/** Called once: `holds` says whether a tool result is still whole in what the model reads. */
	bind?(holds: (resultText: string) => boolean): void;
	/**
	 * Agent Central (the user is there): one change of approach, then the tools are turned off and the model answers.
	 * Undefined (the AI Agent card): the rounds of approachChange.ts.
	 */
	readonly once?: boolean;
	/** AI-89: a stall of a run without a plan is a question, no order: the AI decides. */
	readonly asks?: boolean;
	/** AI-89: it was asked often enough about calls that are almost the same: this stall is the last one. */
	isSpent?(): boolean;
	/** AI-89: asked where a run that is asked would end now: whether the work still gets further, then it goes on. Must not throw. Undefined: it ends. */
	getsFurther?(): Promise<boolean>;
}

/** What the caller of a loop provides. */
export interface IAgentLoopCallbacks {
	/** Runs one tool call. The caller decides whether it may run (allow-list, scope, recursion). Must not throw. */
	invokeTool(call: IAgentToolCall, token: CancellationToken, budget?: IAgentToolBudget): Promise<IAgentToolOutcome>;
	onEvent?(event: AgentLoopEvent): void;
	/**
	 * CI-141: called with a reply that has no tool call (the final answer). Undefined: the run ends ('done'). A text:
	 * the answer is not accepted; the text goes back to the model as a user message and the run goes on (within the
	 * step limit).
	 */
	onAnswer?(text: string, budget: IAgentToolBudget, token: CancellationToken): string | undefined | IAgentAnswerReply | Promise<string | undefined | IAgentAnswerReply>;
	/**
	 * CI-167: the step limit now (checked before every step); undefined: `maxSteps`. Agent Central raises it while it
	 * builds a workflow. `back`: the replies that did nothing (AI-76); a limit of the caller's own goes up by them, one of the user does not.
	 */
	stepLimit?(back: number): number | undefined;
	/** AI-07: the token limit now, when several loops share one (asked wherever the limit is looked at); undefined: `maxTotalTokens`. */
	tokenLimit?(): number | undefined;
	/** CI-247: the caller counts the calls that bring nothing new; the loop then changes the approach. */
	readonly noProgress?: INoProgressHost;
	/**
	 * UI-190: the loop sent the answer just written back to the model itself (a wrong change is not fixed): the caller
	 * lets the next answer take its place (like an answer its own check sent back).
	 */
	onAnswerSentBack?(): void;
	/** CI-252: asked once when the run ended: what the review of the finished work left open (it goes into the plan's timeline). */
	delivery?(): IDeliveryVerdict | undefined;
	/**
	 * CI-217: calls the user ran again (with access to protected locations they opened after the result): each goes to
	 * the model before the next step as a normal tool call with its result. Taken once.
	 */
	takeToolExchanges?(): readonly IAgentToolExchange[];
	/**
	 * CI-339: what the user said while the run works: each text goes to the model before the next step as a message of the
	 * user, and a reply without a tool call is not the end while there are some: `answer` is then that reply. It stays, and
	 * `onAnswer` gets only the last one: who checks it has to put the earlier ones before it. Taken once, and only when the
	 * run can still act on them (tools on, a step left): else they stay with the caller. A caller whose long run folds
	 * (`foldAtChars`) has to put the words into `baseUserMessage` itself: a fold keeps only that.
	 */
	takeUserMessages?(answer?: string): readonly string[];
	/** CI-259: an item was finished: the caller keeps a restore point of the changed files (undefined: nothing changed since the last one). */
	onItemFinished?(item: string): Promise<IRestoreKept | undefined>;
	/** CI-259: the files the run changed that are not committed; asked only when the task asks for commits. */
	notCommitted?(): Promise<readonly string[]>;
	/**
	 * AI-07: the tool calls of a turn ended (also when all of them were refused), their results are in the conversation and
	 * the run goes on: not after a final outcome, a used up token limit or Stop. Before `onStepDone`. When it fails, the
	 * run goes on with a notice.
	 */
	onTurnEnd?(turn: number, token: CancellationToken): Promise<IAgentTurnEnd | undefined>;
	/**
	 * AI-37: a reply is being written: at most once a second, and once more with 0 characters when it is there. Its text need
	 * not be shown anywhere yet (the arguments of a call, what the model thinks).
	 */
	onWriting?(reply: IReplyWriting): void;
	/** CI-248: a step ended (its tool calls ran) and the run goes on. `state` gives, when called, what a run that stops now would leave. */
	onStepDone?(state: () => IAgentLoopState): void;
	/** CI-264: masks a text of the conversation for what is saved (`recentSaved`); undefined: nothing is masked. */
	maskSaved?(text: string): string;
}

/** AI-37: the reply that is written now. */
export interface IReplyWriting {
	readonly step: number;
	/** What of it is written now. */
	readonly part: ReplyPart;
	/** The characters that came so far; 0: the reply is there. */
	readonly chars: number;
	/** When its first piece came. */
	readonly since: number;
}

/** CI-248: a running loop's progress and totals. */
export interface IAgentLoopState {
	readonly progress: IAgentLoopProgress;
	readonly steps: number;
	readonly toolCalls: number;
	readonly usage: IAgentUsage;
}

/** CI-217: a tool call and its result added to the conversation by the host (a call the user ran again). */
export interface IAgentToolExchange {
	readonly name: string;
	readonly args: Record<string, unknown>;
	readonly text: string;
	readonly isError?: boolean;
	/** CI-264: see IAgentToolOutcome. */
	readonly protected?: boolean;
}

/**
 * CI-146: the messages a provider gets: the earlier turns, then the current user message. Empty turns are dropped,
 * two turns of the same role in a row are joined (Anthropic and Gemini want user / assistant to alternate) and the
 * list starts with a user turn and ends with the current user message.
 */
export function conversationTurns(history: readonly IAgentHistoryMessage[] | undefined, userMessage: string): IAgentHistoryMessage[] {
	const turns: { role: 'user' | 'assistant'; text: string }[] = [];
	for (const m of [...(history ?? []), { role: 'user' as const, text: userMessage }]) {
		const text = String(m.text ?? '');
		if (!text.trim() && m.role !== 'user') {
			continue;
		}
		if (!text.trim() && turns.length > 0) {
			continue;
		}
		const last = turns[turns.length - 1];
		if (last && last.role === m.role) {
			last.text = `${last.text}\n\n${text}`;
		} else if (turns.length > 0 || m.role === 'user') {
			turns.push({ role: m.role, text });
		}
	}
	return turns;
}

/** Plain words for a stop reason (card status line, tool results). */
export function describeStopReason(reason: AgentStopReason, error?: string): string {
	switch (reason) {
		case 'done': return 'Done';
		case 'no_progress': return 'Stopped: no more progress';
		case 'max_steps': return 'Stopped at step limit';
		case 'timeout': return 'Time limit reached';
		case 'token_budget': return 'Token limit reached';
		case 'cancelled': return 'Stopped by you';
		case 'error': return `Failed: ${error || 'unknown error'}`;
	}
}

/** Removes an API key (and `key=` URL parameters) from a text before it is shown, logged or stored. */
export function redactSecret(text: string, secret: string | undefined): string {
	let out = String(text ?? '');
	if (secret && secret.length >= 4) {
		out = out.split(secret).join('••••');
	}
	return out.replace(/([?&]key=)[^&\s"']+/gi, '$1••••');
}
