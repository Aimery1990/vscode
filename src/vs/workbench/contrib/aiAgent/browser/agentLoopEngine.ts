/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { AgentLoopEvent, AgentStopReason, IAgentAnswerReply, EMPTY_ANSWER_NOTICE, EMPTY_ANSWER_NUDGE, endlessReplyMessage, endlessReplyNotice, GOAL_NOT_REACHED_TOOL, IAgentLoopCallbacks, IAgentLoopProgress, IAgentLoopRequest, IAgentLoopResult, IAgentLoopTool, IAgentToolCall, IAgentToolOutcome, IAgentTurnEnd, IAgentUsage, redactSecret } from '../common/agentLoop.js';
import { ReplyPart } from '../common/endlessReply.js';
import { timeout } from '../../../../base/common/async.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { applyDelivery } from '../common/deliveryState.js';
import { AGENT_FOLD_AT_CHARS, AGENT_NOTES_SYSTEM_PROMPT, AgentLogItem, buildNotesRequest, finalizeNotes, messageWithNotes, PROGRESS_TRANSCRIPT, renderTranscript, tokensTowardLimit, NO_PROGRESS_TOOLS_OFF_MESSAGE, NO_PROGRESS_TOOLS_OFF_NOTICE, TOOLS_OFF_MESSAGE, TOOLS_OFF_NOTICE, toolsOffDue, WrapUpLimit, wrapUpDue, wrapUpMessage, wrapUpNotice } from '../common/agentLongRun.js';
import { coerceArgsToSchema, toolArgsErrorForModel } from '../common/toolArgs.js';
import { failedResult, groupsNotSent, runToolHelp, TOOL_HELP_TOOL, toolHelpTool, withGuideAfterFailure } from '../common/toolSlim.js';
import { cutMiddle } from '../common/orchestration/textParts.js';
import { WRITTEN_CALL_LAST, WRITTEN_CALL_NOTICE, WRITTEN_CALLS_ASKED, writtenCallIn, writtenCallInThoughts, writtenCallMessage, writtenCallsError } from '../common/writtenCalls.js';
import { hash } from '../../../../base/common/hash.js';
import { charsPerToken, CHARS_PER_TOKEN_UNKNOWN, contextChars, FOLD_AT_CONTEXT, foldAtMost, keptReadsBudget, keptReadsText, notesTranscriptFor, readsToKeep, REQUEST_MAX_CONTEXT, stubsFor } from '../common/contextLimits.js';
import { askedNotice, ASIDE_ITEMS_LEFT, changedApproachNotice, changeWithoutPlanMessage, GENERIC_APPROACH, MAX_CHANGES_WITHOUT_PLAN, MAX_RETRIES_AFTER_END, NOTHING_NEW, NOTHING_LEFT_TO_TRY_NOTICE, nothingLeftToTryMessage, repeatedCallsText, STOPPED_REPEATING, whatDoTheyBringMessage } from '../common/approachChange.js';
import { buildPlanRequest, buildReplanRequest, IIntentResume, IntentTracker, isChangeTool, IReplanDecision, IReplanDue, jsonObjectIn, LIGHT_STEP_FIELDS, MAX_STALLS_PER_ITEM, parseIntentPlan, parseReplan, PIECES_PLAN_SYSTEM_PROMPT, PIECES_REPLAN_SYSTEM_PROMPT, PLAN_SYSTEM_PROMPT, planBlock, REPLAN_SYSTEM_PROMPT, resumedPlanBlock, stripStepFields, unfinishedItems, withStepFields } from '../common/intentPlan.js';
import { commitReminder } from '../common/restorePoints.js';
import { buildStepCheckRequest, parseStepCheckReply, STEP_CHECK_SYSTEM_PROMPT } from '../common/stepCheck.js';
import { AGENT_TOOL_RESULT_MAX_CHARS, agentInputCharLimit, INPUT_TOO_LONG_MESSAGE, isInputTooLongError, prepareToolResultForModel } from '../common/toolResultFit.js';
import { isModelUnreachable, IReachState, ModelUnreachableError, nextReachWait, SilentModelError, unreachableSentence, unreachableWhat } from '../common/modelReach.js';
import { createLlmAdapter } from './llmProviders/createLlmAdapter.js';
import { ILlmAdapter, ILlmTransport, IModelTurn, ITurnContext, LlmHttpError, paidFor, RefusedError } from './llmProviders/llmHttp.js';

/*
 * CI-140: the one "think -> call tools -> read results -> decide" loop of AnyAgent. Agent Central and the AI Agent card
 * both run it. Step N: call the model; when it asks for tools, run them one by one through `invokeTool` (the caller
 * decides what may run), give the results back and go on; an answer without tool calls ends the run. The step, time
 * and token limits and the cancellation token stop it.
 */

export { createLlmAdapter };

/** CI-148: the request is too large for the model even after it was shortened (shown as INPUT_TOO_LONG_MESSAGE plus the provider's own error). */
class InputTooLongError extends Error {
	constructor(readonly providerError: string) {
		super(INPUT_TOO_LONG_MESSAGE);
	}
}

/** AI-76: so much of a reply without an answer is shown with the error. */
const WRITTEN_SHOWN = 4000;
/** AI-37: a wait that took so much longer than it was set to: the computer slept. */
const ASLEEP_MS = 30_000;
/** AI-105: with less room than this part of the request the next fold would come right after. */
const THOUGHTS_WORTH_IT = 0.15;
/** AI-109: a conversation without notes that reached its size is this part of it afterwards, so that the next steps read it from the cache again. */
const ROOM_AFTER = 0.75;

/** Rough token count of a text (when a provider reports none). */
function estimateTokens(text: string): number {
	return Math.ceil((text || '').length / 4);
}

/** Runs one agent loop. Never throws: errors end the run with `stopReason: 'error'`. */
export async function runAgentLoop(transport: ILlmTransport, request: IAgentLoopRequest, callbacks: IAgentLoopCallbacks, token: CancellationToken): Promise<IAgentLoopResult> {
	const cts = new CancellationTokenSource(token);
	let timedOut = false;
	const timer = request.timeLimitMs !== undefined && request.timeLimitMs > 0
		? setTimeout(() => { timedOut = true; cts.cancel(); }, request.timeLimitMs)
		: undefined;
	const notices: string[] = [];
	const emit = (event: AgentLoopEvent) => {
		try { callbacks.onEvent?.(event); } catch { /* a listener problem never breaks the run */ }
	};
	// UI-188: the plan of the answer (request.intent): the tools then carry the step fields (stepFieldsOf: the fields
	// each tool's schema got), the task carries the plan block
	let tracker: IntentTracker | undefined;
	let planText = '';
	const stepFieldsOf = new Map<string, string[]>();
	// CI-218: the tool groups sent (request.toolGroups): the tools of the other groups wait until the model asks for them
	const groupOpts = request.toolGroups;
	const sentGroups = new Set<string>(groupOpts?.sent ?? []);
	const isSent = (t: IAgentLoopTool) => !groupOpts || !t.group || sentGroups.has(t.group);
	let withFields = false;
	let stepOnly: { readonly fields: readonly string[]; readonly required: boolean } | undefined;
	const forModel = (t: IAgentLoopTool): IAgentLoopTool => {
		if (!withFields) {
			return t;
		}
		const r = withStepFields(t.inputSchema, stepOnly);
		stepFieldsOf.set(t.name, r.added);
		return { ...t, inputSchema: r.schema };
	};
	/** The tools the model gets now: the sent groups (with the step fields once there is a plan) and anyagent_tool_help. */
	const currentTools = (): IAgentLoopTool[] => {
		const tools = request.tools.filter(isSent).map(forModel);
		return groupOpts ? [...tools, toolHelpTool(groupsNotSent(request.tools, sentGroups), request.tools)] : tools;
	};
	let modelTools: readonly IAgentLoopTool[] = currentTools();
	/** CI-218: the tools whose full guide the model got in this run (asked for, or after a failed call). */
	const guidesGiven = new Set<string>();
	/** CI-218: adds groups (asked for, or a tool of it was called); the next request has their tools. */
	const addGroups = (groups: readonly string[]) => {
		const fresh = groups.filter(g => !sentGroups.has(g));
		if (!fresh.length) {
			return;
		}
		fresh.forEach(g => sentGroups.add(g));
		modelTools = currentTools();
		adapter?.setTools(modelTools);
		try { groupOpts?.onAdded?.(fresh); } catch { /* a listener problem never breaks the run */ }
	};
	const adapterFor = (userMessage: string) => createLlmAdapter({
		transport,
		provider: request.provider,
		systemPrompt: request.systemPrompt,
		userMessage,
		userImages: request.userImages,
		history: request.history,
		tools: modelTools,
		effort: request.effort,
		keepsThoughts: request.keepsThoughts
	});
	// CI-191: replaced by a new conversation (the task plus notes) when the older steps are folded into notes. UI-188:
	// made after the plan call (the task then carries the plan)
	let adapter: ILlmAdapter = undefined!;

	let input = 0;
	let output = 0;
	let cached = 0;
	let estimated = false;
	let steps = 0;
	// CI-193: tokens per model; model calls made inside tool calls (they count toward the step limit)
	const byModel: Record<string, IAgentUsage> = {};
	let subSteps = 0;
	const countFor = (model: string, usage: IAgentUsage) => {
		const had = byModel[model];
		const c = (had?.cached ?? 0) + (usage.cached ?? 0);
		byModel[model] = { input: (had?.input ?? 0) + usage.input, output: (had?.output ?? 0) + usage.output, ...(c ? { cached: c } : {}), ...(had?.estimated || usage.estimated ? { estimated: true } : {}) };
	};
	// CI-191: long runs (AI Agent card): stubs, notes, wrap-up and the progress of a run that did not finish
	const long = request.longRun;
	const startedAt = Date.now();
	const log: AgentLogItem[] = [];
	let foldedUpTo = 0;
	let notes = long?.priorNotes?.trim() || undefined;
	let folds = 0;
	let foldBlockedUntil = 0;
	let refusedNotes = 0;
	let wrappedUp: WrapUpLimit | undefined;
	let wrapUpText: string | undefined;
	// UI-185: the model may only write text now (toolsOffDue)
	let toolsOff = false;
	// UI-187: the tools were turned off because the model's calls brought nothing new (callbacks.noProgress)
	let stalled = false;
	let toolsOffText = TOOLS_OFF_MESSAGE;
	// CI-247: the AI Agent card's rounds of changes of approach (approachChange.ts); Agent Central changes it once
	const rounds = !!callbacks.noProgress && !callbacks.noProgress.once;
	/** Changes of approach made for a stall; the tools go off before the next step; no change of approach is left. */
	let changesMade = 0;
	/** The stalls of a run without a plan (never given back). */
	let stalls = 0;
	let stallEnd = false;
	let nothingLeft = false;
	let retriesAfterEnd = 0;
	/** A call that ends the run came while items are still set aside: the run goes back to them. */
	let endHeldBack = false;
	let endedAskingTools = false;
	// UI-187: every message the loop adds ends with the answer language
	const lang = (text: string) => request.languageRule?.trim() ? `${text} ${request.languageRule.trim()}` : text;
	let lastStepTokens = 0;
	let toolCalls = 0;
	let finalText = '';
	// CI-165: an empty answer after tool calls gets one nudge; a second one ends the run with emptyAnswer
	let nudged = false;
	let emptyAnswer = false;
	/** AI-37: the reply before this one went round and round and was ended. */
	let wentRound = false;
	/** AI-37: after such a reply it was told once more to go on (each time replies go round again anew). */
	let toldToGoOn = false;
	/** AI-76: the replies in a row whose tool call came as text. Such a reply does nothing, so a run that has only a few steps gets the first ones back. */
	let writtenCalls = 0;
	let stepsBack = 0;
	const stepLimit = () => callbacks.stepLimit?.(stepsBack) ?? request.maxSteps + stepsBack;
	let stopReason: AgentStopReason | undefined;
	let unreachable = false;
	let error: string | undefined;
	const total = (): IAgentUsage => ({ input, output, ...(cached ? { cached } : {}), ...(estimated ? { estimated: true } : {}) });
	/** CI-191: the tokens that count toward the limit (cached input counts less, see tokensTowardLimit). */
	const counted = () => tokensTowardLimit({ input, output, cached });
	/** AI-07: loops that share a token limit ask for it anew every time: the others use it up meanwhile. */
	const maxTokens = (): number | undefined => callbacks.tokenLimit?.() ?? request.maxTotalTokens;
	/** What is left of the token limit now (undefined: no limit). */
	const tokensLeft = (): number | undefined => {
		const max = maxTokens();
		return max !== undefined ? Math.max(0, max - counted()) : undefined;
	};
	// CI-148: the request size limit of this model and the tool result cap
	// CI-247: they follow the context size of a model on the user's own server, when it is known
	const contextTokens = long?.contextTokens;
	let perToken = CHARS_PER_TOKEN_UNKNOWN;
	const usualInputChars = request.maxInputChars ?? agentInputCharLimit(request.provider.providerId, request.provider.model);
	const maxInputChars = () => contextChars(usualInputChars, contextTokens, REQUEST_MAX_CONTEXT, perToken);
	/** AI-109: a conversation that makes no notes stays within the size where the others fold: the card shows one number for all of them. */
	const withinChars = () => contextTokens && !long?.foldAtChars ? Math.min(maxInputChars(), contextChars(AGENT_FOLD_AT_CHARS, contextTokens, FOLD_AT_CONTEXT, perToken)) : undefined;
	/** AI-98: the shortest request the provider refused as too long. */
	let refusedChars = Number.POSITIVE_INFINITY;
	const foldAtChars = () => Math.min(contextChars(long?.foldAtChars ?? 0, contextTokens, FOLD_AT_CONTEXT, perToken), foldAtMost(refusedChars));
	const toolResultLimit = request.toolResultLimit ?? AGENT_TOOL_RESULT_MAX_CHARS;
	/** CI-247: the results of the step that is running: the model gets them whole with the next request. */
	const stepResults: string[] = [];
	callbacks.noProgress?.bind?.(text => {
		const sent = prepareToolResultForModel(text, toolResultLimit).text;
		return stepResults.some(r => r.includes(sent)) || adapter.holds(sent);
	});
	const notice = (text: string, told?: string) => {
		if (!notices.includes(text)) {
			notices.push(text);
			emit({ kind: 'notice', text, ...(told ? { told } : {}) });
		}
	};
	/** Shortens the conversation to `max` characters (as far as it can); returns its size afterwards. */
	const fit = (max: number, within?: number): { after: number } => {
		const older = request.compactOlderToolResults;
		const report = adapter.fitInput(max, long?.stubs ? stubsFor(long.stubs, contextTokens, perToken)
			: within ? { keepRecent: Infinity, maxChars: Infinity, ...older, within: { over: within, downTo: Math.floor(within * ROOM_AFTER) } } : older);
		if (within && report.before <= max && report.toolResultsShortened) {
			notice('The conversation reached its context size: its oldest tool results were shortened.');
		} else if (report.toolResultsShortened || report.turnsShortened || report.latestCut) {
			notice('The conversation was shortened to fit the model\'s input limit (older tool results and messages were summarized).');
		}
		return report;
	};
	/** CI-193 / CI-196: tokens of model calls made inside a tool call or an answer check count toward the run. */
	const addSubUsage = (sub: Readonly<Record<string, IAgentUsage>> | undefined, step: number, requests = 1, failed = false) => {
		for (const [i, [model, usage]] of Object.entries(sub ?? {}).entries()) {
			input += usage.input;
			output += usage.output;
			cached += usage.cached ?? 0;
			estimated = estimated || !!usage.estimated;
			countFor(model, usage);
			// (which model made how many is not known: every one has at least one)
			const calls = i ? 1 : Math.max(1, requests - Object.keys(sub!).length + 1);
			emit({ kind: 'usage', step, usage, total: total(), model, byModel: { ...byModel }, ...(calls > 1 ? { calls } : {}), ...(failed ? { failed } : {}) });
		}
	};
	/** AI-81: what the provider counts for a call that failed (Claude refused in the middle of its reply). */
	const countFailed = (err: unknown, model: string) => {
		const usage = paidFor(err);
		if (usage) {
			addSubUsage({ [model]: usage }, steps, 1, true);
		}
	};
	/** CI-249: whether the run has a tool that can change something (else a reminder to write is useless). */
	const canChange = request.tools.some(t => isChangeTool(t.name) || /run_command$/.test(t.name));
	const schemaOf = new Map(request.tools.map(t => [t.name, t.inputSchema]));
	const stoppedReason = (): AgentStopReason => timedOut ? 'timeout' : 'cancelled';
	/** What was said about the limits of this run: a later run that reads what was done has limits of its own. */
	const onlyThisRun = new Set<AgentLogItem>();
	const addUserMessage = (text: string, aboutThisRun?: boolean) => {
		adapter.addUserMessage(text);
		const item: AgentLogItem = { kind: 'user', text };
		log.push(item);
		if (aboutThisRun) {
			onlyThisRun.add(item);
		}
	};

	/** CI-339: what the user said meanwhile, when this run can still act on it (`stepsLeft`, with the one it goes into). */
	const takeUserMessages = (stepsLeft: number, answer?: string): boolean => {
		const isLate = toolsOff || stallEnd || wrappedUp || stepsLeft < 1 || tokensLeft() === 0 || toolsOffDue(long?.wrapUp, Number.isFinite(stepsLeft) ? stepsLeft : undefined, wrappedUp);
		const said = isLate ? [] : callbacks.takeUserMessages?.(answer) ?? [];
		said.forEach(text => addUserMessage(text));
		if (said.length) {
			// (a new direction: what was done before it is no sign that the run goes round)
			stalls = changesMade = 0;
			callbacks.noProgress?.restart();
		}
		return said.length > 0;
	};

	const saveAs = request.intent ? hash(request.intent.request) : 0;
	/** CI-191: the notes and the steps since the last fold (what Continue goes on from). */
	const progressNow = (plan: IIntentResume | undefined): IAgentLoopProgress => {
		const items = log.slice(foldedUpTo).filter(it => !onlyThisRun.has(it));
		const o = long?.progressTranscript ?? PROGRESS_TRANSCRIPT;
		return { ...(notes ? { notes } : {}), recent: renderTranscript(items, o), ...(callbacks.maskSaved ? { recentSaved: renderTranscript(items, { ...o, saved: callbacks.maskSaved }) } : {}), ...(plan ? { plan } : {}) };
	};

	/**
	 * CI-191: folds the steps since the last fold into the running notes (one model call without tools) and goes on
	 * with a new conversation: the task, the notes and the newest steps. Returns false when the call failed (the run
	 * goes on with the shortened steps; the next try is 10 steps later).
	 */
	const foldIntoNotes = async (): Promise<boolean> => {
		const base = (long?.baseUserMessage ?? request.userMessage) + planText + (tracker ? tracker.splitPlanBlock() + tracker.goalsBlock() : '');
		const items = log.slice(foldedUpTo);
		const transcript = renderTranscript(items, notesTranscriptFor(foldAtChars()));
		const notesPrompt = long?.notes?.prompt ?? AGENT_NOTES_SYSTEM_PROMPT;
		try {
			const writer = createLlmAdapter({ transport, provider: request.provider, systemPrompt: notesPrompt, userMessage: buildNotesRequest(base, notes, transcript), tools: [], effort: 'default' });
			const turn = await writer.runTurn({ token: cts.token, onText: () => { }, onThinking: () => { }, onNotice: () => { } });
			const usage: IAgentUsage = turn.usage ? { input: turn.usage.input, output: turn.usage.output, ...(turn.usage.cached ? { cached: turn.usage.cached } : {}) } : { input: estimateTokens(notesPrompt) + estimateTokens(transcript), output: estimateTokens(turn.text), estimated: true };
			input += usage.input;
			output += usage.output;
			cached += usage.cached ?? 0;
			estimated = estimated || !!usage.estimated;
			countFor(request.provider.model, usage);
			emit({ kind: 'usage', step: steps, usage, total: total(), model: request.provider.model, byModel: { ...byModel } });
			const text = finalizeNotes(turn.text, long?.notes && long.notes.maxChars * 1.5);
			if (!text) {
				throw new Error('The AI model returned empty notes.');
			}
			if (writtenCallIn(text)) {
				throw new Error('The AI model wrote a tool call as text instead of the notes.');
			}
			notes = text;
			folds++;
			// the newest steps stay word for word (the last two model turns and their results)
			const assistants = log.map((it, i) => it.kind === 'assistant' ? i : -1).filter(i => i >= foldedUpTo);
			const recentFrom = assistants.length >= 2 ? assistants[assistants.length - 2] : foldedUpTo;
			// CI-247: the files read last stay whole; any other cut result says that it can be asked for again
			const fixedChars = request.systemPrompt.length + JSON.stringify(modelTools).length + base.length + notes.length;
			const kept = readsToKeep(log, keptReadsBudget(foldAtChars(), fixedChars));
			const recent = renderTranscript(log.slice(recentFrom), { maxChars: 12000, recentResults: 4, recentResultChars: 3000, olderResultChars: 600, runAgainNote: true, givenWhole: new Set(kept) });
			foldedUpTo = log.length;
			adapter = adapterFor(messageWithNotes(base, notes, recent, keptReadsText(kept)));
			if (wrapUpText) {
				adapter.addUserMessage(wrapUpText);
			}
			if (toolsOff) {
				adapter.setToolsOff(true);
				adapter.addUserMessage(lang(toolsOffText));
			}
			notice('The earlier steps were summarized into notes for the AI, to keep each request small.');
			return true;
		} catch (err) {
			if (cts.token.isCancellationRequested) {
				throw err;
			}
			countFailed(err, request.provider.model);
			// (what is refused is usually refused again, but later the steps are other ones: it is asked less and less often)
			foldBlockedUntil = steps + (err instanceof RefusedError ? 10 * 2 ** refusedNotes++ : 10);
			notice(`Could not summarize the earlier steps into notes, so the run goes on with the shortened steps.\n\nOriginal error: ${redactSecret(err instanceof Error ? err.message : String(err), request.provider.apiKey)}`);
			return false;
		}
	};

	/**
	 * UI-212: one model call; a model that cannot be reached is tried again (request.reach). Only this call is made again:
	 * its tools have not run yet, and what came of a reply that broke off is dropped (AI-37). Without a policy the error is
	 * thrown as it is.
	 */
	const callModel = async (to: ILlmAdapter, ctx: Omit<ITurnContext, 'token'> & { onDropped?(): void }): Promise<IModelTurn> => {
		let failed = 0;
		let since = 0;
		let what = '';
		let original = '';
		/** The line was lost in the middle of its thoughts: those of the next try begin after an empty line. */
		let lost = false;
		const report = (state: IReachState['state'], nextAt?: number) => emit({ kind: 'reach', step: steps, reach: { state, what, error: original, failed, since, ...(nextAt ? { nextAt } : {}) } });
		for (; ;) {
			let began = false;
			let thought = false;
			let away = failed > 0;
			/** It answers again: said with the first piece of the reply, for it may be written for minutes. */
			const isThere = () => {
				if (away) {
					away = false;
					report('reached');
				}
			};
			try {
				const turn = await to.runTurn({
					token: cts.token,
					onText: t => { began = true; isThere(); ctx.onText(t); },
					// (thoughts are no part of the answer yet: when they used up its room, the same step is asked for once more)
					onThinking: t => { isThere(); ctx.onThinking(lost ? `\n\n${t}` : t); lost = false; thought = true; },
					onNotice: t => ctx.onNotice(t),
					onWriting: (part, chars) => { began ||= part !== 'thinking'; isThere(); ctx.onWriting?.(part, chars); }
				});
				isThere();
				return turn;
			} catch (err) {
				countFailed(err, request.provider.model);
				const silent = err instanceof SilentModelError;
				const status = err instanceof LlmHttpError ? err.status : silent ? 0 : undefined;
				if (!request.reach || cts.token.isCancellationRequested || !silent && !isModelUnreachable(err instanceof Error ? err.message : String(err), status)) {
					if (!cts.token.isCancellationRequested) {
						isThere();
					}
					throw err;
				}
				since ||= Date.now();
				failed++;
				lost ||= thought;
				what = unreachableWhat(request.provider, status);
				original = errorText(err);
				const wait = nextReachWait(request.reach, failed, Date.now() - since);
				if (wait === undefined) {
					report('gave_up');
					throw new ModelUnreachableError(unreachableSentence(what, status), original);
				}
				if (began) {
					ctx.onDropped?.();
				}
				const next = Date.now() + wait;
				report('waiting', next);
				await timeout(wait, cts.token);
				// (the computer slept meanwhile: that is no time in which it was tried)
				const asleep = Date.now() - next;
				since += asleep > ASLEEP_MS ? asleep : 0;
				report('trying', Date.now());
			}
		}
	};

	/** AI-37: tells the caller how far the reply of this step is, at most once a second. */
	const writing = (step: number) => {
		let since = 0;
		let told = 0;
		let last: ReplyPart = 'text';
		const tell = (chars: number) => {
			try { callbacks.onWriting?.({ step, part: last, chars, since }); } catch { /* a listener problem never breaks the run */ }
		};
		return {
			came: (part: ReplyPart, chars: number) => {
				const now = Date.now();
				since ||= now;
				last = part;
				if (now - told >= 1000) {
					told = now;
					tell(chars);
				}
			},
			done: () => {
				if (since) {
					tell(0);
				}
			}
		};
	};

	/** UI-188: a call without tools (the plan, a re-plan): its reply text; its tokens count toward the run. */
	const toolFreeCall = async (systemPrompt: string, userMessage: string): Promise<string> => {
		const caller = createLlmAdapter({ transport, provider: request.provider, systemPrompt, userMessage, tools: [], effort: 'default' });
		const turn = await callModel(caller, { onText: () => { }, onThinking: () => { }, onNotice: () => { } });
		const usage: IAgentUsage = turn.usage ? { input: turn.usage.input, output: turn.usage.output, ...(turn.usage.cached ? { cached: turn.usage.cached } : {}) } : { input: estimateTokens(systemPrompt) + estimateTokens(userMessage), output: estimateTokens(turn.text), estimated: true };
		addSubUsage({ [request.provider.model]: usage }, steps);
		return turn.text;
	};
	const emitIntent = () => {
		if (tracker) {
			// CI-248: the timeline itself, not a copy for every step (whoever keeps it copies it at the end)
			emit({ kind: 'intent', timeline: tracker.timeline });
		}
	};
	const errorText = (err: unknown) => redactSecret(err instanceof Error ? err.message : String(err), request.provider.apiKey);
	/**
	 * UI-188: the plan call (no tools): the items asked for, their order; the tools get the step fields. A failed call or a
	 * reply that cannot be read makes the request one item (the run goes on as before).
	 */
	const makePlan = async (): Promise<void> => {
		const intent = request.intent!;
		// CI-247: Continue goes on with the plan of the earlier round (its set-aside items and rounds); no plan call
		const saved = rounds && intent.resume && (intent.resume.forRequest === undefined || intent.resume.forRequest === hash(intent.request)) ? intent.resume : undefined;
		let reply = '';
		let failed: string | undefined;
		try {
			reply = saved ? '' : await toolFreeCall(rounds ? PIECES_PLAN_SYSTEM_PROMPT : PLAN_SYSTEM_PROMPT, buildPlanRequest(intent.request, intent.context, request.languageRule, intent.rules));
		} catch (err) {
			if (cts.token.isCancellationRequested || err instanceof ModelUnreachableError) {
				throw err;
			}
			failed = errorText(err);
		}
		const parsed: ReturnType<typeof parseIntentPlan> = saved ? { plan: saved, fallback: 'The plan of the earlier round goes on.' } : parseIntentPlan(reply, intent.request, rounds);
		tracker = new IntentTracker(parsed.plan, failed ? `The plan call failed, so the request is one item.\n\nOriginal error: ${failed}` : parsed.fallback, !!intent.light, rounds);
		planText = planBlock(parsed.plan, !!intent.light, rounds);
		if (saved) {
			tracker.restore(saved);
			planText += resumedPlanBlock(saved);
		}
		// UI-196: the Standard level adds only Reason / Expected (required only with 2+ items)
		stepOnly = intent.light ? { fields: LIGHT_STEP_FIELDS, required: parsed.plan.items.length > 1 } : undefined;
		withFields = true;
		// CI-218: every tool of the run gets its step fields now (a group added later gets them when it is sent)
		request.tools.forEach(forModel);
		modelTools = currentTools();
		emitIntent();
	};
	/** CI-259: what the model is told after the step: the points kept; an item was finished and the task asks for commits. */
	const restoreNotes: string[] = [];
	let commitDue = false;
	let commitAtEnd = false;
	/** CI-259: a restore point for the items finished just now (before the next call changes anything). */
	const keepPoints = async (): Promise<void> => {
		const fresh = rounds ? tracker?.takeFinished() ?? [] : [];
		if (!fresh.length) {
			return;
		}
		commitDue = true;
		const names = fresh.slice(0, 2).map(it => `item ${it.n} (${it.title.length > 60 ? `${it.title.slice(0, 57)}...` : it.title})`).join(' and ') + (fresh.length > 2 ? ` and ${fresh.length - 2} more` : '');
		const kept = await callbacks.onItemFinished?.(names).catch(() => undefined);
		if (kept) {
			tracker!.noteRestore('kept', kept.line, fresh[fresh.length - 1].n);
			restoreNotes.push(kept.note);
			emitIntent();
		}
	};
	/** CI-259: the reminder to commit, when the task asks for commits and files are not committed. `end`: before the run ends (once). */
	const commitNote = async (end = false): Promise<string | undefined> => {
		if (!tracker?.commits || !callbacks.notCommitted || toolsOff || (end ? commitAtEnd : !commitDue)) {
			return undefined;
		}
		commitDue = false;
		const names = await callbacks.notCommitted().catch(() => []);
		if (!names.length) {
			return undefined;
		}
		commitAtEnd ||= end;
		return commitReminder(names);
	};
	/** UI-188: one re-plan call for an item; the message for the model. `back` (CI-247): the item's second round, with everything already tried. */
	const callReplan = async (due: IReplanDue, repeated: readonly string[] | undefined, back?: 'return' | 'only'): Promise<string> => {
		const t = tracker!;
		let decision: IReplanDecision;
		try {
			decision = parseReplan(await toolFreeCall(rounds ? PIECES_REPLAN_SYSTEM_PROMPT : REPLAN_SYSTEM_PROMPT, buildReplanRequest(request.intent!.request, t.timeline, due.item, due.trigger, request.languageRule, rounds ? { ...(repeated ? { repeated } : {}), ...(back ? { allTried: t.tried(due.item) } : {}) } : undefined)));
		} catch (err) {
			if (cts.token.isCancellationRequested || err instanceof ModelUnreachableError) {
				throw err;
			}
			decision = { answerNow: !rounds, approach: '', why: `The re-plan call failed: ${errorText(err)}` };
		}
		if (rounds && decision.answerNow && !back && (t.needsChange(due.item) || (due.goal && t.timeline.items.find(it => it.n === due.item)?.output !== 'answer'))) {
			// CI-249: a change item with nothing changed cannot be answered: it goes on (CI-255: nor one that is stuck)
			decision = { ...decision, answerNow: false, approach: GENERIC_APPROACH };
		} else if (rounds && (back || !decision.answerNow) && !decision.pieces && (decision.answerNow || !decision.approach)) {
			// CI-247: the card goes on: a second round is never "answer now", and a failed call still changes the approach
			decision = { ...decision, answerNow: false, approach: decision.approach || GENERIC_APPROACH };
		}
		t.applyReplan(due.item, decision, back);
		emitIntent();
		return t.replanMessage(due.item, decision, request.languageRule, back, repeatedCallsText(repeated) + t.approachesNote(due.item), due.goal ? due.trigger : undefined);
	};
	/** CI-256: the commands and runs the model checked itself are compared with what they expected (a short call, only when due). */
	/** CI-255: the same call says which approaches were tried and whether the goal got nearer; returns a goal that needs another strategy. */
	const compareSteps = async (): Promise<IReplanDue | undefined> => {
		const due = rounds && !toolsOff && !wrappedUp ? tracker?.checkDue() : undefined;
		if (!due) {
			return undefined;
		}
		let reply: string | undefined;
		try {
			reply = await toolFreeCall(STEP_CHECK_SYSTEM_PROMPT, buildStepCheckRequest(due));
		} catch (err) {
			if (cts.token.isCancellationRequested || err instanceof ModelUnreachableError) {
				throw err;
			}
			notice(`Could not compare the last steps with what they expected.\n\nOriginal error: ${errorText(err)}`);
		}
		const stuck = tracker!.applyCheck(due, reply === undefined ? undefined : parseStepCheckReply(jsonObjectIn(reply)));
		emitIntent();
		return stuck;
	};
	/** CI-255: a goal that gets no nearer: another strategy, or it waits until the other items are finished. */
	const changeStrategy = async (due: IReplanDue): Promise<string> => {
		const t = tracker!;
		const next = t.startGoalChange(due);
		callbacks.noProgress?.restart();
		if (next === 'call' || next === 'fresh') {
			return callReplan(due, undefined, next === 'fresh' ? 'only' : undefined);
		}
		emitIntent();
		const message = t.replanMessage(due.item, next, request.languageRule, undefined, '', due.trigger);
		if (t.allFinished) {
			stallEnd = true;
			return message;
		}
		const back = await backToAside();
		return back ? `${message}\n\n${back}` : message;
	};
	/** CI-247: back to a set-aside item when no other is left (`now`: the run would end). Undefined: none. */
	const backToAside = async (now = false): Promise<string | undefined> => {
		const n = tracker?.takeReturn(now);
		if (n === undefined) {
			return undefined;
		}
		callbacks.noProgress?.restart();
		return callReplan({ item: n, trigger: 'it was set aside, and now it is its turn again' }, undefined, 'return');
	};
	/** UI-188: an item that does not progress: a re-plan call, or the cap / set aside (CI-247); the message for the model. */
	const replan = async (due: IReplanDue, repeated: readonly string[] | undefined): Promise<string> => {
		const t = tracker!;
		const next = t.startReplan(due.item, t.capReason(due.item, due.trigger, !!repeated), !!repeated);
		if (next === 'call' || next === 'fresh') {
			return callReplan(due, repeated, next === 'fresh' ? 'only' : undefined);
		}
		emitIntent();
		const message = t.replanMessage(due.item, next, request.languageRule);
		if (rounds && t.allFinished) {
			stallEnd = true;
			return message;
		}
		const back = rounds ? await backToAside() : undefined;
		return back ? `${message}\n\n${back}` : message;
	};
	/**
	 * CI-247: after a step (or an answer that was sent back): a stall, or an item that does not progress, changes the
	 * approach and the run goes on; when every change is used up the tools go off (`stallEnd`) and the model answers.
	 * Returns the message for the model.
	 */
	const nextApproach = async (): Promise<string | undefined> => {
		if (toolsOff || stallEnd) {
			return undefined;
		}
		if (endHeldBack) {
			endHeldBack = false;
			return backToAside(true);
		}
		const repeated = callbacks.noProgress?.repeated();
		const due = tracker?.replanDue(!!repeated);
		if (!repeated && !due) {
			return rounds ? backToAside() : undefined;
		}
		if (repeated) {
			// close to a limit the user set (the model was told to finish), or Agent Central's second stall: it answers now
			if (wrappedUp || (!rounds && changesMade > 0)) {
				stallEnd = true;
				return undefined;
			}
			stalls++;
			const isLast = !tracker && rounds && (changesMade >= MAX_CHANGES_WITHOUT_PLAN || stalls >= MAX_STALLS_PER_ITEM || !!callbacks.noProgress?.isSpent?.());
			if (isLast && !await callbacks.noProgress?.getsFurther?.()) {
				stallEnd = nothingLeft = true;
				return undefined;
			}
			changesMade++;
		}
		let message: string | undefined;
		if (due) {
			message = await replan(due, repeated);
		} else if (tracker) {
			// every item is finished, yet the calls go on repeating: back to a set-aside item, else the answer
			message = rounds ? await backToAside() : undefined;
			stallEnd = !message;
		} else {
			const { asks } = callbacks.noProgress ?? {};
			message = lang((asks ? whatDoTheyBringMessage : changeWithoutPlanMessage)(repeated!));
			notice((asks ? askedNotice : changedApproachNotice)(stalls), NOTHING_NEW);
		}
		callbacks.noProgress?.restart();
		return message;
	};

	/** CI-191: what is left of a limit, in words ("12 steps", "about 1.2M tokens", "40 seconds"). */
	const leftOf = (limit: WrapUpLimit, maxSteps: number): string => {
		switch (limit) {
			case 'steps': return `${Math.max(0, maxSteps - steps - subSteps)} steps`;
			case 'tokens': {
				const left = tokensLeft() ?? 0;
				return `about ${left >= 1000000 ? `${(left / 1000000).toFixed(1)}M` : left >= 1000 ? `${Math.round(left / 1000)}k` : left} tokens`;
			}
			case 'time': return `${Math.max(0, Math.round(((request.timeLimitMs ?? 0) - (Date.now() - startedAt)) / 1000))} seconds`;
		}
	};

	try {
		if (request.intent) {
			await makePlan();
		}
		// CI-255: Continue: what was tried in the earlier rounds
		adapter = adapterFor(request.userMessage + planText + (tracker?.goalsBlock() ?? ''));
		const first = rounds ? await backToAside() : undefined;
		if (first) {
			// CI-247: Continue with only set-aside items left
			addUserMessage(first);
		}
		while (!stopReason) {
			if (cts.token.isCancellationRequested) {
				stopReason = stoppedReason();
				break;
			}
			const maxSteps = stepLimit();
			if (steps + subSteps >= maxSteps) {
				stopReason = 'max_steps';
				break;
			}
			if (long?.wrapUp && !wrappedUp && steps > 0) {
				// CI-191: close to a limit: the model is told to stop investigating and deliver what it has
				const elapsedMs = Date.now() - startedAt;
				const limit = wrapUpDue({ steps: steps + subSteps, maxSteps, tokens: counted(), maxTokens: maxTokens(), lastStepTokens, elapsedMs, timeLimitMs: request.timeLimitMs, avgStepMs: elapsedMs / steps }, long.wrapUp);
				if (limit) {
					wrappedUp = limit;
					wrapUpText = lang(wrapUpMessage(limit, leftOf(limit, maxSteps), long.wrapUp.extra));
					addUserMessage(wrapUpText, true);
					notice(wrapUpNotice(limit));
				}
			}
			if (!toolsOff && stallEnd) {
				// UI-187: the calls only repeat what the model already has: tools off, it writes its answer now. CI-247: the
				// card only after every change of approach, and then the answer says what was not done
				toolsOff = true;
				stalled = true;
				nothingLeft ||= rounds && !!tracker?.notDone().length;
				toolsOffText = nothingLeft ? nothingLeftToTryMessage(tracker?.notDone() ?? [], callbacks.noProgress?.asks) : NO_PROGRESS_TOOLS_OFF_MESSAGE;
				adapter.setToolsOff(true);
				addUserMessage(lang(toolsOffText), true);
				notice(!nothingLeft ? NO_PROGRESS_TOOLS_OFF_NOTICE : callbacks.noProgress?.asks ? STOPPED_REPEATING : NOTHING_LEFT_TO_TRY_NOTICE);
			}
			if (!toolsOff && steps > 0 && toolsOffDue(long?.wrapUp, Number.isFinite(maxSteps) ? maxSteps - steps - subSteps : undefined, wrappedUp)) {
				// UI-185: the last steps go without tools: the model must write its answer with what it has
				toolsOff = true;
				adapter.setToolsOff(true);
				addUserMessage(lang(TOOLS_OFF_MESSAGE), true);
				notice(TOOLS_OFF_NOTICE);
			}
			steps++;
			const step = steps;
			emit({ kind: 'step_start', step });
			// CI-148: measure the request before it is sent; shorten it when it is over the model's limit (the limit is a
			// conservative estimate: a request still over it after shortening is sent anyway and the provider decides)
			let fitted = fit(maxInputChars(), withinChars());
			const isFoldDue = () => !!long?.foldAtChars && fitted.after > foldAtChars() && steps >= foldBlockedUntil && log.length - foldedUpTo >= 4;
			// AI-105: what it thought long ago goes before its steps do, when that gives room for a while
			if (isFoldDue() && (adapter.forgetThoughts?.() ?? 0) > fitted.after * THOUGHTS_WORTH_IT) {
				fitted = fit(maxInputChars());
			}
			if (isFoldDue()) {
				// CI-191: still long after the stubs: the older steps become notes
				if (await foldIntoNotes()) {
					fitted = fit(maxInputChars());
				}
			}
			// CI-217: calls the user ran again (after opening access) reach the model as normal tool calls with results
			for (const x of callbacks.takeToolExchanges?.() ?? []) {
				const call: IAgentToolCall = { id: `rerun_${generateUuid().slice(0, 8)}`, name: x.name, args: x.args };
				const outcome: IAgentToolOutcome = { text: x.text, ...(x.isError ? { isError: true } : {}) };
				adapter.addToolExchange(call, outcome);
				log.push({ kind: 'tool', name: call.name, args: call.args, text: outcome.text, ...(outcome.isError ? { isError: true } : {}), ...(x.protected ? { protected: true } : {}) });
			}
			takeUserMessages(maxSteps - steps + 1 - subSteps);
			const reply = writing(step);
			let thoughts = '';
			const turnContext = {
				onText: (text: string) => emit({ kind: 'text_delta', step, text }),
				onThinking: (text: string) => { thoughts += text; emit({ kind: 'thinking', step, text }); },
				onNotice: notice,
				onWriting: reply.came,
				onDropped: () => emit({ kind: 'reply_dropped', step })
			};
			let turn: IModelTurn;
			try {
				turn = await callModel(adapter, turnContext);
			} catch (err) {
				// CI-148: the provider still says the input is too long: once more with half of it, then a plain message
				if (!(err instanceof LlmHttpError) || !isInputTooLongError(err.message, err.status) || cts.token.isCancellationRequested) {
					throw err;
				}
				refusedChars = Math.min(refusedChars, fitted.after);
				if (fit(Math.floor(fitted.after / 2)).after >= fitted.after) {
					// nothing left to shorten: another try would be refused the same way
					throw new InputTooLongError(err.message);
				}
				try {
					turn = await callModel(adapter, turnContext);
				} catch (again) {
					if (again instanceof LlmHttpError && isInputTooLongError(again.message, again.status)) {
						throw new InputTooLongError(again.message);
					}
					throw again;
				}
			} finally {
				reply.done();
			}
			if (cts.token.isCancellationRequested) {
				if (turn.text && !writtenCallIn(turn.text)) {
					finalText = turn.text;
				}
				stopReason = stoppedReason();
				break;
			}
			let stepUsage: IAgentUsage;
			if (turn.usage) {
				stepUsage = { input: turn.usage.input, output: turn.usage.output, ...(turn.usage.cached ? { cached: turn.usage.cached } : {}) };
				perToken = charsPerToken(fitted.after, turn.usage.input);
			} else {
				// CI-191: estimated from the request as it was sent (after the shortening), not from all text ever sent
				estimated = true;
				stepUsage = { input: Math.ceil(fitted.after / 4), output: turn.endless?.tokens ?? estimateTokens(turn.text + JSON.stringify(turn.toolCalls)), estimated: true };
			}
			input += stepUsage.input;
			output += stepUsage.output;
			cached += stepUsage.cached ?? 0;
			lastStepTokens = tokensTowardLimit(stepUsage);
			countFor(request.provider.model, stepUsage);
			emit({ kind: 'usage', step, usage: stepUsage, total: total(), model: request.provider.model, byModel: { ...byModel } });
			if (turn.endless) {
				// AI-37: it is asked for once more, with a word about it; the second time in a row it says no more than what came before it
				const { part, chars, says, before } = turn.endless;
				// (a run that used tools is told once more to go on; when nothing more follows, what it said has to do)
				const kept = wentRound && (toolCalls === 0 || toolsOff || toldToGoOn) ? before?.trim() : undefined;
				const text = endlessReplyNotice(wentRound, !!kept);
				emit({ kind: 'reply_dropped', step, because: text, ...(kept ? { kept } : {}) });
				notices.push(...notices.includes(text) ? [] : [text]);
				emit({ kind: 'notice', text, repeats: { part, chars, says } });
				if (!wentRound) {
					wentRound = true;
					addUserMessage(lang(endlessReplyMessage(says)));
					continue;
				}
				turn = kept ? { ...turn, text: kept } : turn;
			} else {
				wentRound = toldToGoOn = false;
			}
			// (AI-97: a reply that says nothing has its call in its thoughts sometimes)
			const isThought = !turn.text.trim() && !turn.endless;
			const written = turn.toolCalls.length ? undefined : isThought ? writtenCallInThoughts(thoughts) : writtenCallIn(turn.text, modelTools.map(t => t.name));
			if (written) {
				// AI-76: that is no answer, whatever stands around it, and nothing read out of it is run: it is asked for the call again
				stepsBack = Math.min(stepsBack + 1, WRITTEN_CALLS_ASKED);
				const isLast = ++writtenCalls > WRITTEN_CALLS_ASKED;
				const limit = tokensLeft() === 0 ? 'token_budget' : steps + subSteps >= stepLimit() ? 'max_steps' : undefined;
				emit({ kind: 'reply_dropped', step, because: isLast || limit ? WRITTEN_CALL_LAST : WRITTEN_CALL_NOTICE });
				if (!isLast && !limit) {
					notices.push(...notices.includes(WRITTEN_CALL_NOTICE) ? [] : [WRITTEN_CALL_NOTICE]);
					emit({ kind: 'notice', text: WRITTEN_CALL_NOTICE });
					addUserMessage(lang(writtenCallMessage(written, !toolsOff && modelTools.length > 0, isThought)));
					continue;
				}
				if (!isLast) {
					stopReason = limit;
				} else if (stalled) {
					// (its tools are off because its calls only repeated, and it still asks for them: see below)
					stopReason = 'done';
					endedAskingTools = true;
				} else {
					stopReason = 'error';
					error = redactSecret(writtenCallsError(cutMiddle(isThought ? thoughts : turn.text, WRITTEN_SHOWN)), request.provider.apiKey);
				}
				break;
			}
			writtenCalls = 0;
			const asked: { name: string; args: unknown; running?: boolean; protected?: boolean }[] = turn.toolCalls.map(c => ({ name: c.name, args: c.argsProblem ? c.argsProblem.raw : c.args, running: true }));
			if (turn.text || turn.toolCalls.length > 0) {
				log.push({ kind: 'assistant', text: turn.text, calls: asked });
			}
			if (turn.text) {
				finalText = turn.text;
			}
			if (stalled && turn.toolCalls.length > 0) {
				// UI-187: its tools are off because its calls only repeated, yet it asks for tools again: they are not run and
				// the run ends (the caller writes the answer from what was read: Agent Central's conclusion call)
				stopReason = 'done';
				endedAskingTools = true;
				break;
			}
			if (turn.toolCalls.length === 0) {
				if (takeUserMessages(maxSteps - steps - subSteps, turn.text)) {
					// CI-339: the user said something while this answer was written. He has read it, so it stays, and his words come after it
					continue;
				}
				// UI-190: the answer's [eval] block (the last step's check, the final evaluation) is read and taken out
				const answerText = tracker ? tracker.onAnswer(turn.text) : turn.text;
				if (tracker) {
					finalText = answerText;
					if (rounds && !toolsOff && !wrappedUp && answerText.trim() && tracker.asideLeftAfterAnswer()) {
						// CI-247: items are still set aside: the run goes back to them before it ends
						const back = await backToAside(true);
						if (back) {
							try { callbacks.onAnswerSentBack?.(); } catch { /* a listener problem never breaks the run */ }
							addUserMessage(`${ASIDE_ITEMS_LEFT} Your answer so far stays in this conversation; when you are done, give the final answer for the whole task.\n\n${back}`);
							continue;
						}
					}
					emitIntent();
					// a wrong change not fixed: the model is told once to fix it or to say so in its answer
					const stepLeft = !toolsOff && (!Number.isFinite(maxSteps) || maxSteps - steps - subSteps >= 1);
					const reminder = stepLeft ? [tracker.finalReminder(), answerText.trim() ? await commitNote(true) : undefined].filter(t => !!t).join('\n\n') : undefined;
					if (reminder) {
						try { callbacks.onAnswerSentBack?.(); } catch { /* a listener problem never breaks the run */ }
						addUserMessage(lang(reminder));
						continue;
					}
				}
				// CI-196: the answer check may make a model call of its own (the completion check): it is awaited and its
				// tokens count toward the run; a failing check never ends the run
				let reply: IAgentAnswerReply = {};
				if (callbacks.onAnswer) {
					try {
						// CI-247: nothing is left to try: the checks may note what is missing, not send it back to work
						const stepsLeft = nothingLeft ? 0 : Number.isFinite(maxSteps) ? Math.max(0, maxSteps - steps - subSteps) : undefined;
						const tokens = tokensLeft();
						const r = await callbacks.onAnswer(answerText, { ...(stepsLeft !== undefined ? { stepsLeft } : {}), ...(tokens !== undefined ? { tokensLeft: tokens } : {}) }, cts.token);
						reply = typeof r === 'string' ? { retry: r } : (r ?? {});
					} catch {
						reply = {};
					}
				}
				if (tracker && reply.falseClaim && tracker.onFalseClaim(reply.falseClaim)) {
					// UI-190 (UI-186): the answer claims a change that failed: that step is flagged in the chain
					emitIntent();
				}
				addSubUsage(reply.subUsage, step);
				if (cts.token.isCancellationRequested) {
					stopReason = stoppedReason();
					break;
				}
				const retry = reply.retry;
				if (retry === undefined || (stalled && retriesAfterEnd++ >= MAX_RETRIES_AFTER_END)) {
					// CI-165: a reply with no text and no tool call after the run used tools is not an answer (the model
					// stopped mid-task): it is told once to go on; a second empty reply ends the run, and the caller says so
					if (!turn.text.trim() && toolCalls > 0) {
						if (!nudged || wentRound && !toldToGoOn) {
							nudged = true;
							toldToGoOn = wentRound;
							addUserMessage(lang(EMPTY_ANSWER_NUDGE));
							continue;
						}
						emptyAnswer = true;
						notice(EMPTY_ANSWER_NOTICE);
					}
					stopReason = 'done';
					break;
				}
				// CI-141: the answer was not accepted (e.g. a JSON answer that does not match the schema): tell the model.
				// CI-214: sent back to work with tools and a plan: the message also says to keep filling the step fields
				// CI-247: answers sent back again and again are a stall like any other
				const change = await nextApproach();
				toldToGoOn = wentRound;
				addUserMessage([tracker && reply.backToTools ? `${retry}\n\n${tracker.fieldsReminder()}` : retry, change].filter(t => !!t).join('\n\n'));
				continue;
			}

			const results: { call: IAgentToolCall; outcome: IAgentToolOutcome }[] = [];
			// UI-188: a call of this step came without the step fields (the model gets a short reminder, rate-limited)
			let fieldsMissing = false;
			/** Runs one tool call (never throws) and reports it; `share`: how many calls run at the same time. */
			const runCall = async (sent: IAgentToolCall, share: number): Promise<{ call: IAgentToolCall; outcome: IAgentToolOutcome }> => {
				// CI-175: a list / object parameter sent as a JSON string is taken as the list / object (the tool's schema says which)
				const coerced = sent.argsProblem ? undefined : coerceArgsToSchema(sent.args, schemaOf.get(sent.name));
				let call: IAgentToolCall = coerced && coerced.args !== sent.args ? { ...sent, args: coerced.args } : sent;
				if (groupOpts && call.name === TOOL_HELP_TOOL) {
					// CI-218: the full guides / more tool groups (no step of the plan; the next request has the groups)
					emit({ kind: 'tool_call', step, call });
					const help = call.argsProblem ? { text: toolArgsErrorForModel(call.name, call.argsProblem), isError: true, add: [] } : runToolHelp(call.args, request.tools, sentGroups);
					for (const n of Array.isArray(call.args.names) ? call.args.names : []) {
						guidesGiven.add(String(n));
					}
					addGroups(help.add);
					const outcome: IAgentToolOutcome = { text: help.text, ...(help.isError ? { isError: true } : {}) };
					toolCalls++;
					emit({ kind: 'tool_result', step, call, outcome, durationMs: 0 });
					return { call, outcome };
				}
				// CI-218: a tool of a group not sent yet (the model knew its name): it runs, and its group is sent from now on
				const unsentGroup = groupOpts ? request.tools.find(t => t.name === call.name && !isSent(t))?.group : undefined;
				if (unsentGroup) {
					addGroups([unsentGroup]);
				}
				// UI-188: the step fields (item, why, verdict, item done) are taken out before the tool runs; a call without
				// them runs as before (its step has no reason)
				let stepIndex: number | undefined;
				if (tracker) {
					const fields = call.argsProblem ? undefined : stripStepFields(call.args, stepFieldsOf.get(call.name) ?? []);
					if (fields?.had) {
						call = { ...call, args: fields.args, ...(fields.fields.why ? { why: fields.fields.why } : {}) };
					}
					// UI-190: the gate: a call without its parts is not run (a short tool error; at most MAX_GATE_REJECTIONS
					// turns in a row, then it runs with the parts filled in code). No events: it is no step of the run.
					// a tool that is not in the list (not allowed / unknown) has no step fields, and with the tools off (UI-185) the
					// model saw no fields: neither is gated (they are handled as before)
					const gate = call.argsProblem || toolsOff || unsentGroup || !stepFieldsOf.has(call.name) ? { run: true as const, auto: [] } : tracker.gate(fields?.fields ?? {}, step, call.name, !!laterReason.get(sent), call.args);
					if (!gate.run) {
						emitIntent();
						emit({ kind: 'sent_back', step, call, text: gate.message });
						return { call, outcome: { text: gate.message, isError: true } };
					}
					if (rounds && !toolsOff && !wrappedUp && !call.argsProblem && request.endTools?.includes(call.name) && tracker.asideLeft(fields?.fields.done)) {
						// CI-247: not run (no step either): the run goes back to the items set aside first
						endHeldBack = true;
						emit({ kind: 'sent_back', step, call, text: ASIDE_ITEMS_LEFT });
						return { call, outcome: { text: ASIDE_ITEMS_LEFT, isError: true } };
					}
					if (rounds && !toolsOff && !wrappedUp && !call.argsProblem && call.name !== GOAL_NOT_REACHED_TOOL && request.endTools?.includes(call.name)) {
						// CI-249: an answer submitted while a change item has no change is held back once
						const left = tracker.endReminder(fields?.fields.done) ?? await commitNote(true);
						if (left) {
							emitIntent();
							emit({ kind: 'sent_back', step, call, text: left });
							return { call, outcome: { text: left, isError: true } };
						}
					}
					stepIndex = tracker.onCall(call.name, fields?.fields ?? {}, step, call.argsProblem ? {} : call.args, gate.auto);
					await keepPoints();
					if (!call.argsProblem && gate.auto.length) {
						fieldsMissing = true;
					}
					emitIntent();
				}
				emit({ kind: 'tool_call', step, call });
				const start = Date.now();
				let outcome: IAgentToolOutcome;
				if (call.argsProblem) {
					// CI-175: arguments that are not valid JSON never run (as {} they gave misleading errors): the real cause
					outcome = { text: toolArgsErrorForModel(call.name, call.argsProblem), isError: true };
				} else {
					try {
						// CI-193: what is left of the limits (a sub-task stays inside them)
						const stepsLeft = Number.isFinite(maxSteps) ? Math.max(0, Math.floor((maxSteps - steps - subSteps) / share)) : undefined;
						const tokens = tokensLeft();
						outcome = await callbacks.invokeTool(call, cts.token, { ...(stepsLeft !== undefined ? { stepsLeft } : {}), ...(tokens !== undefined ? { tokensLeft: Math.floor(tokens / share) } : {}) });
					} catch (err) {
						outcome = { text: `Tool execution error: ${err instanceof Error ? err.message : String(err)}`, isError: true };
					}
				}
				// CI-148: binary / cached data left out, long results cut with a note (a no-op on an already prepared text)
				const prepared = prepareToolResultForModel(outcome.text, toolResultLimit);
				if (prepared.text !== outcome.text || outcome.told) {
					outcome = { ...outcome, text: outcome.told ? `${prepared.text}\n\n${outcome.told}` : prepared.text, told: undefined };
				}
				// CI-218: the first failed call of a tool with a full guide gets that guide once (what it needs, when it needs it)
				const guide = groupOpts && !call.argsProblem && !outcome.blocked && !outcome.notRun && failedResult(outcome) && !guidesGiven.has(call.name) ? request.tools.find(t => t.name === call.name)?.guide : undefined;
				if (guide) {
					guidesGiven.add(call.name);
					outcome = { ...outcome, text: withGuideAfterFailure(outcome.text, guide) };
				}
				// CI-193: the model calls a tool made itself (anyagent_explore) are part of this run's usage and limits
				addSubUsage(outcome.subUsage, step, outcome.subSteps);
				subSteps += outcome.subSteps ?? 0;
				toolCalls++;
				if (outcome.realChange && rounds) {
					// CI-247: the work really moves: the changes of approach start again
					changesMade = 0;
				}
				stepResults.push(outcome.text);
				if (tracker && stepIndex !== undefined) {
					// CI-249: what the call produced, as the host decided it (never from the model's words)
					tracker.onResult(stepIndex, outcome.blocked ? 'blocked' : outcome.isError ? 'failed' : 'ok', outcome.text, { ...(outcome.realChange ? { changed: outcome.made?.length ? outcome.made : [call.name] } : {}), ...(outcome.passed ? { passed: outcome.passed } : {}), ...(outcome.changedFiles?.length && !outcome.commandFailed ? { files: outcome.changedFiles } : {}), ...(outcome.protected ? { protected: true } : {}) });
					if (outcome.wentBack) {
						tracker.noteRestore('wentBack', outcome.wentBack);
					}
					emitIntent();
				}
				// (AI-35: whoever hears of a step or keeps it gets no pictures: they are only for the model)
				const { images: _images, ...told } = outcome;
				emit({ kind: 'tool_result', step, call, outcome: told, durationMs: Date.now() - start });
				return { call, outcome };
			};
			// UI-190: "same as below" is allowed when a later call of this turn gives the full reason
			const laterReason = new Map<IAgentToolCall, boolean>();
			if (tracker) {
				const parsed = turn.toolCalls.map(c => c.argsProblem ? undefined : stripStepFields(c.args, stepFieldsOf.get(c.name) ?? []).fields);
				turn.toolCalls.forEach((c, i) => laterReason.set(c, parsed.slice(i + 1).some((f, j) => !!f?.why && !isChangeTool(turn.toolCalls[i + 1 + j].name))));
			}
			const parallel = new Set(request.parallelTools ?? []);
			const maxParallel = Math.max(1, request.maxParallel ?? 3);
			for (let i = 0; i < turn.toolCalls.length;) {
				if (cts.token.isCancellationRequested) {
					break;
				}
				// CI-193: calls of a parallel tool that follow each other run together (bounded); the rest one by one
				let end = i + 1;
				if (parallel.has(turn.toolCalls[i].name) && !turn.toolCalls[i].argsProblem) {
					while (end < turn.toolCalls.length && end - i < maxParallel && parallel.has(turn.toolCalls[end].name) && !turn.toolCalls[end].argsProblem) {
						end++;
					}
				}
				const batch = turn.toolCalls.slice(i, end);
				const done = batch.length === 1 ? [await runCall(batch[0], 1)] : await Promise.all(batch.map(c => runCall(c, batch.length)));
				for (const [k, r] of done.entries()) {
					results.push(r);
					asked[i + k].running = false;
					asked[i + k].protected = r.outcome.protected;
					log.push({ kind: 'tool', name: r.call.name, args: r.call.argsProblem ? r.call.argsProblem.raw : r.call.args, text: r.outcome.text, ...(r.outcome.isError ? { isError: true } : {}), ...(r.outcome.protected ? { protected: true } : {}) });
				}
				i = end;
			}
			// UI-188: an item that does not progress gets a re-plan (or the cap); then one short note (the plan status, a
			// reminder to fill the step fields) as its own message after the results, which stay as the tools gave them
			let planChange: string | undefined;
			let stepNote: string | undefined;
			let planMoved = !!tracker?.settleDone();
			await keepPoints();
			if (results.length > 0 && !results.some(r => r.outcome.final) && !cts.token.isCancellationRequested) {
				const stuck = await compareSteps();
				planChange = stuck ? await changeStrategy(stuck) : await nextApproach();
				if (!planChange && canChange && !toolsOff && !stallEnd && !wrappedUp && !callbacks.noProgress?.repeating?.()) {
					// CI-249: a change item that only reads: one short reminder (never with another message about the same stall)
					planChange = tracker?.writeReminder();
					planMoved ||= !!planChange;
				}
				if (planMoved) {
					// a finished item or a reminder shows at once
					emitIntent();
				}
				stepNote = tracker?.stepNote(step, fieldsMissing);
			}
			if (results.length > 0) {
				adapter.addToolResults(results);
				stepResults.length = 0;
			}
			const note = [planChange, stepNote, ...restoreNotes.splice(0), await commitNote()].filter((t): t is string => !!t).join('\n\n');
			if (note) {
				addUserMessage(note);
			}
			if (results.some(r => r.outcome.final)) {
				// CI-141: the final answer was given with a tool (submit_final_answer)
				stopReason = 'done';
				break;
			}
			if (cts.token.isCancellationRequested) {
				stopReason = stoppedReason();
				break;
			}
			if (tokensLeft() === 0) {
				stopReason = 'token_budget';
				break;
			}
			if (callbacks.onTurnEnd) {
				let end: IAgentTurnEnd | undefined;
				try {
					end = await callbacks.onTurnEnd(step, cts.token);
				} catch (err) {
					if (!cts.token.isCancellationRequested) {
						notice(`The check after a step failed, so the work goes on without it.\n\nOriginal error: ${errorText(err)}`);
					}
				}
				addSubUsage(end?.subUsage, step);
				if (cts.token.isCancellationRequested) {
					stopReason = stoppedReason();
					break;
				}
				if (end?.stop) {
					stopReason = 'done';
					break;
				}
				if (end?.say) {
					addUserMessage(end.say);
				}
				if (tokensLeft() === 0) {
					// its own model calls, or loops that share the limit, used up the rest meanwhile
					stopReason = 'token_budget';
					break;
				}
			}
			callbacks.onStepDone?.(() => ({ progress: progressNow(rounds ? tracker?.resumeState(saveAs) : undefined), steps, toolCalls, usage: total() }));
		}
	} catch (err) {
		if (cts.token.isCancellationRequested) {
			stopReason = stoppedReason();
		} else if (err instanceof InputTooLongError) {
			stopReason = 'error';
			// the plain sentence first, then the provider's own error as it came (key redacted)
			const original = redactSecret(err.providerError, request.provider.apiKey).trim();
			error = original ? `${INPUT_TOO_LONG_MESSAGE}\n\nOriginal error: ${original}` : INPUT_TOO_LONG_MESSAGE;
		} else {
			stopReason = 'error';
			unreachable = err instanceof ModelUnreachableError;
			error = redactSecret(err instanceof Error ? err.message : String(err), request.provider.apiKey);
		}
	} finally {
		if (timer) {
			clearTimeout(timer);
		}
		cts.dispose();
	}
	// CI-247: an item that had every change of approach is not done: the run does not end as complete
	if (stopReason === 'done' && (nothingLeft || (rounds && !!tracker?.notDone().length))) {
		stopReason = 'no_progress';
	}
	let plan: IIntentResume | undefined = rounds ? tracker?.resumeState(saveAs) : undefined;
	let unfinished = false;
	if (tracker) {
		// UI-188: the item states are final (an item not finished stays open: "not finished")
		tracker.finish(stopReason === 'no_progress' ? 'done' : stopReason!, !!finalText.trim());
		if (rounds) {
			// CI-252: what the review of the finished work left open does not count as done
			applyDelivery(tracker.timeline, callbacks.delivery?.());
		}
		await keepPoints();
		if (rounds && stopReason === 'done' && !wrappedUp && !stalled) {
			// CI-247: it ended by itself, but an item is not finished: Continue goes on with that item
			plan = tracker.resumeState(saveAs, unfinishedItems(tracker.timeline));
			unfinished = !!plan;
		}
		emitIntent();
	}
	// CI-191: a run that did not finish (or ended early after the wrap-up message) leaves its notes and its steps since
	// the last fold (Continue goes on from them)
	const progress = long && (stopReason !== 'done' || wrappedUp || stalled || unfinished) && (log.length > foldedUpTo || notes) ? progressNow(plan) : undefined;
	return { finalText, stopReason: stopReason!, steps, toolCalls, usage: total(), notices, ...(error ? { error } : {}), ...(unreachable ? { unreachable: true } : {}), ...(emptyAnswer ? { emptyAnswer: true } : {}), ...(wrappedUp ? { wrappedUp } : {}), ...(progress ? { progress } : {}), ...(folds ? { folds } : {}), ...(Object.keys(byModel).length ? { usageByModel: byModel } : {}), ...(subSteps ? { subSteps } : {}), ...(stalled ? { stalled: true } : {}), ...(endedAskingTools ? { endedAskingTools: true } : {}), ...(tracker ? { intent: tracker.snapshot() } : {}) };
}
