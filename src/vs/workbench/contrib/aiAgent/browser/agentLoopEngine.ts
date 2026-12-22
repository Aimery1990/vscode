/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { AgentLoopEvent, AgentStopReason, IAgentAnswerReply, EMPTY_ANSWER_NOTICE, EMPTY_ANSWER_NUDGE, IAgentLoopCallbacks, IAgentLoopRequest, IAgentLoopResult, IAgentLoopTool, IAgentToolCall, IAgentToolOutcome, IAgentUsage, redactSecret } from '../common/agentLoop.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { AGENT_NOTES_SYSTEM_PROMPT, AgentLogItem, buildNotesRequest, finalizeNotes, messageWithNotes, NOTES_TRANSCRIPT, PROGRESS_TRANSCRIPT, renderTranscript, tokensTowardLimit, NO_PROGRESS_TOOLS_OFF_MESSAGE, NO_PROGRESS_TOOLS_OFF_NOTICE, TOOLS_OFF_MESSAGE, TOOLS_OFF_NOTICE, toolsOffDue, WrapUpLimit, wrapUpDue, wrapUpMessage, wrapUpNotice } from '../common/agentLongRun.js';
import { coerceArgsToSchema, toolArgsErrorForModel } from '../common/toolArgs.js';
import { failedResult, groupsNotSent, guideAfterFailure, runToolHelp, TOOL_HELP_TOOL, toolHelpTool } from '../common/toolSlim.js';
import { buildPlanRequest, buildReplanRequest, IntentTracker, isChangeTool, IReplanDecision, IReplanDue, LIGHT_STEP_FIELDS, MAX_REPLANS_PER_ITEM, parseIntentPlan, parseReplan, PLAN_SYSTEM_PROMPT, planBlock, REPLAN_SYSTEM_PROMPT, stripStepFields, withStepFields } from '../common/intentPlan.js';
import { AGENT_TOOL_RESULT_MAX_CHARS, agentInputCharLimit, INPUT_TOO_LONG_MESSAGE, isInputTooLongError, prepareToolResultForModel } from '../common/toolResultFit.js';
import { AnthropicAdapter } from './llmProviders/anthropicAdapter.js';
import { GeminiAdapter } from './llmProviders/geminiAdapter.js';
import { ILlmAdapter, ILlmAdapterOptions, ILlmTransport, IModelTurn, LlmHttpError } from './llmProviders/llmHttp.js';
import { OpenAiChatAdapter } from './llmProviders/openaiAdapter.js';

/*
 * CI-140: the one "think -> call tools -> read results -> decide" loop of AnyAgent. Agent Central and the AI Agent card
 * both run it. Step N: call the model; when it asks for tools, run them one by one through `invokeTool` (the caller
 * decides what may run), give the results back and go on; an answer without tool calls ends the run. The step, time
 * and token limits and the cancellation token stop it.
 */

export function createLlmAdapter(options: ILlmAdapterOptions): ILlmAdapter {
	switch (options.provider.providerId) {
		case 'anthropic': return new AnthropicAdapter(options);
		case 'gemini': return new GeminiAdapter(options);
		default: return new OpenAiChatAdapter(options);
	}
}

/** CI-148: the request is too large for the model even after it was shortened (shown as INPUT_TOO_LONG_MESSAGE plus the provider's own error). */
class InputTooLongError extends Error {
	constructor(readonly providerError: string) {
		super(INPUT_TOO_LONG_MESSAGE);
	}
}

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
		return groupOpts ? [...tools, toolHelpTool(groupsNotSent(request.tools, sentGroups))] : tools;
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
		effort: request.effort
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
	const systemProvider = request.systemProvider ?? request.provider;
	// CI-191: long runs (AI Agent card): stubs, notes, wrap-up and the progress of a run that did not finish
	const long = request.longRun;
	const startedAt = Date.now();
	const log: AgentLogItem[] = [];
	let foldedUpTo = 0;
	let notes = long?.priorNotes?.trim() || undefined;
	let folds = 0;
	let foldBlockedUntil = 0;
	let wrappedUp: WrapUpLimit | undefined;
	let wrapUpText: string | undefined;
	// UI-185: the model may only write text now (toolsOffDue)
	let toolsOff = false;
	// UI-187: the tools were turned off because the model's calls brought nothing new (callbacks.wrapUpNow)
	let stalled = false;
	let endedAskingTools = false;
	// UI-187: every message the loop adds ends with the answer language
	const lang = (text: string) => request.languageRule?.trim() ? `${text} ${request.languageRule.trim()}` : text;
	let lastStepTokens = 0;
	let toolCalls = 0;
	let finalText = '';
	// CI-165: an empty answer after tool calls gets one nudge; a second one ends the run with emptyAnswer
	let nudged = false;
	let emptyAnswer = false;
	let stopReason: AgentStopReason | undefined;
	let error: string | undefined;
	const total = (): IAgentUsage => ({ input, output, ...(cached ? { cached } : {}), ...(estimated ? { estimated: true } : {}) });
	/** CI-191: the tokens that count toward the limit (cached input counts less, see tokensTowardLimit). */
	const counted = () => tokensTowardLimit({ input, output, cached });
	// CI-148: the request size limit of this model and the tool result cap
	const maxInputChars = request.maxInputChars ?? agentInputCharLimit(request.provider.providerId, request.provider.model);
	const toolResultLimit = request.toolResultLimit ?? AGENT_TOOL_RESULT_MAX_CHARS;
	const notice = (text: string) => {
		if (!notices.includes(text)) {
			notices.push(text);
			emit({ kind: 'notice', text });
		}
	};
	/** Shortens the conversation to `max` characters (as far as it can); returns its size afterwards. */
	const fit = (max: number): { after: number } => {
		const report = adapter.fitInput(max, long?.stubs ?? request.compactOlderToolResults);
		if (report.toolResultsShortened || report.turnsShortened || report.latestCut) {
			notice('The conversation was shortened to fit the model\'s input limit (older tool results and messages were summarized).');
		}
		return report;
	};
	/** CI-193 / CI-196: tokens of model calls made inside a tool call or an answer check count toward the run. */
	const addSubUsage = (sub: Readonly<Record<string, IAgentUsage>> | undefined, step: number) => {
		for (const [model, usage] of Object.entries(sub ?? {})) {
			input += usage.input;
			output += usage.output;
			cached += usage.cached ?? 0;
			estimated = estimated || !!usage.estimated;
			countFor(model, usage);
			emit({ kind: 'usage', step, usage, total: total(), model, byModel: { ...byModel } });
		}
	};
	const schemaOf = new Map(request.tools.map(t => [t.name, t.inputSchema]));
	const stoppedReason = (): AgentStopReason => timedOut ? 'timeout' : 'cancelled';
	const addUserMessage = (text: string) => {
		adapter.addUserMessage(text);
		log.push({ kind: 'user', text });
	};

	/**
	 * CI-191: folds the steps since the last fold into the running notes (one model call without tools) and goes on
	 * with a new conversation: the task, the notes and the newest steps. Returns false when the call failed (the run
	 * goes on with the shortened steps; the next try is 10 steps later).
	 */
	const foldIntoNotes = async (): Promise<boolean> => {
		const base = (long?.baseUserMessage ?? request.userMessage) + planText;
		const items = log.slice(foldedUpTo);
		try {
			const writer = createLlmAdapter({ transport, provider: systemProvider, systemPrompt: AGENT_NOTES_SYSTEM_PROMPT, userMessage: buildNotesRequest(base, notes, renderTranscript(items, NOTES_TRANSCRIPT)), tools: [], effort: 'default' });
			const turn = await writer.runTurn({ token: cts.token, onText: () => { }, onThinking: () => { }, onNotice: () => { } });
			const usage: IAgentUsage = turn.usage ? { input: turn.usage.input, output: turn.usage.output, ...(turn.usage.cached ? { cached: turn.usage.cached } : {}) } : { input: estimateTokens(AGENT_NOTES_SYSTEM_PROMPT) + estimateTokens(renderTranscript(items, NOTES_TRANSCRIPT)), output: estimateTokens(turn.text), estimated: true };
			input += usage.input;
			output += usage.output;
			cached += usage.cached ?? 0;
			estimated = estimated || !!usage.estimated;
			countFor(systemProvider.model, usage);
			emit({ kind: 'usage', step: steps, usage, total: total(), model: systemProvider.model, byModel: { ...byModel } });
			const text = finalizeNotes(turn.text);
			if (!text) {
				throw new Error('The AI model returned empty notes.');
			}
			notes = text;
			folds++;
			// the newest steps stay word for word (the last two model turns and their results)
			const assistants = log.map((it, i) => it.kind === 'assistant' ? i : -1).filter(i => i >= foldedUpTo);
			const recentFrom = assistants.length >= 2 ? assistants[assistants.length - 2] : foldedUpTo;
			const recent = renderTranscript(log.slice(recentFrom), { maxChars: 12000, recentResults: 4, recentResultChars: 3000, olderResultChars: 600 });
			foldedUpTo = log.length;
			adapter = adapterFor(messageWithNotes(base, notes, recent));
			if (wrapUpText) {
				adapter.addUserMessage(wrapUpText);
			}
			if (toolsOff) {
				adapter.setToolsOff(true);
				adapter.addUserMessage(lang(stalled ? NO_PROGRESS_TOOLS_OFF_MESSAGE : TOOLS_OFF_MESSAGE));
			}
			notice('The earlier steps were summarized into notes for the AI, to keep each request small.');
			return true;
		} catch (err) {
			if (cts.token.isCancellationRequested) {
				throw err;
			}
			foldBlockedUntil = steps + 10;
			notice(`Could not summarize the earlier steps into notes, so the run goes on with the shortened steps.\n\nOriginal error: ${redactSecret(redactSecret(err instanceof Error ? err.message : String(err), request.provider.apiKey), systemProvider.apiKey)}`);
			return false;
		}
	};

	/** UI-188: a call without tools (the plan, a re-plan): its reply text; its tokens count toward the run. */
	const toolFreeCall = async (systemPrompt: string, userMessage: string): Promise<string> => {
		const caller = createLlmAdapter({ transport, provider: request.provider, systemPrompt, userMessage, tools: [], effort: 'default' });
		const turn = await caller.runTurn({ token: cts.token, onText: () => { }, onThinking: () => { }, onNotice: () => { } });
		const usage: IAgentUsage = turn.usage ? { input: turn.usage.input, output: turn.usage.output, ...(turn.usage.cached ? { cached: turn.usage.cached } : {}) } : { input: estimateTokens(systemPrompt) + estimateTokens(userMessage), output: estimateTokens(turn.text), estimated: true };
		addSubUsage({ [request.provider.model]: usage }, steps);
		return turn.text;
	};
	const emitIntent = () => {
		if (tracker) {
			emit({ kind: 'intent', timeline: tracker.snapshot() });
		}
	};
	const errorText = (err: unknown) => redactSecret(err instanceof Error ? err.message : String(err), request.provider.apiKey);
	/**
	 * UI-188: the plan call (no tools): the items asked for, their order; the tools get the step fields. A failed call or a
	 * reply that cannot be read makes the request one item (the run goes on as before).
	 */
	const makePlan = async (): Promise<void> => {
		const intent = request.intent!;
		let reply = '';
		let failed: string | undefined;
		try {
			reply = await toolFreeCall(PLAN_SYSTEM_PROMPT, buildPlanRequest(intent.request, intent.context, request.languageRule));
		} catch (err) {
			if (cts.token.isCancellationRequested) {
				throw err;
			}
			failed = errorText(err);
		}
		const parsed = parseIntentPlan(reply, intent.request);
		tracker = new IntentTracker(parsed.plan, intent.zh, failed ? `The plan call failed, so the request is one item.\n\nOriginal error: ${failed}` : parsed.fallback, !!intent.light);
		planText = planBlock(parsed.plan, !!intent.light);
		// UI-196: the Standard level adds only Reason / Expected (required only with 2+ items)
		stepOnly = intent.light ? { fields: LIGHT_STEP_FIELDS, required: parsed.plan.items.length > 1 } : undefined;
		withFields = true;
		// CI-218: every tool of the run gets its step fields now (a group added later gets them when it is sent)
		request.tools.forEach(forModel);
		modelTools = currentTools();
		emitIntent();
	};
	/** UI-188: an item that does not progress: one re-plan call (or the cap); the message for the model. */
	const replan = async (due: IReplanDue): Promise<string> => {
		const t = tracker!;
		const zh = request.intent!.zh;
		// allow-any-unicode-next-line
		const capReason = zh ? `换了 ${MAX_REPLANS_PER_ITEM} 次做法仍没有进展` : `no progress after ${MAX_REPLANS_PER_ITEM} changes of approach (${due.trigger})`;
		if (t.startReplan(due.item, capReason) === 'cap') {
			emitIntent();
			return t.replanMessage(due.item, 'cap', request.languageRule);
		}
		let decision: IReplanDecision;
		try {
			decision = parseReplan(await toolFreeCall(REPLAN_SYSTEM_PROMPT, buildReplanRequest(request.intent!.request, t.timeline, due.item, due.trigger, request.languageRule)));
		} catch (err) {
			if (cts.token.isCancellationRequested) {
				throw err;
			}
			// allow-any-unicode-next-line
			decision = { answerNow: true, approach: '', why: `${zh ? '重新规划失败' : 'The re-plan call failed'}: ${errorText(err)}` };
		}
		t.applyReplan(due.item, decision);
		emitIntent();
		return t.replanMessage(due.item, decision, request.languageRule);
	};

	/** CI-191: what is left of a limit, in words ("12 steps", "about 1.2M tokens", "40 seconds"). */
	const leftOf = (limit: WrapUpLimit, maxSteps: number): string => {
		switch (limit) {
			case 'steps': return `${Math.max(0, maxSteps - steps - subSteps)} steps`;
			case 'tokens': {
				const left = Math.max(0, (request.maxTotalTokens ?? 0) - counted());
				return `about ${left >= 1000000 ? `${(left / 1000000).toFixed(1)}M` : left >= 1000 ? `${Math.round(left / 1000)}k` : left} tokens`;
			}
			case 'time': return `${Math.max(0, Math.round(((request.timeLimitMs ?? 0) - (Date.now() - startedAt)) / 1000))} seconds`;
		}
	};

	try {
		if (request.intent) {
			await makePlan();
		}
		adapter = adapterFor(request.userMessage + planText);
		while (!stopReason) {
			if (cts.token.isCancellationRequested) {
				stopReason = stoppedReason();
				break;
			}
			const maxSteps = callbacks.stepLimit?.() ?? request.maxSteps;
			if (steps + subSteps >= maxSteps) {
				stopReason = 'max_steps';
				break;
			}
			if (long?.wrapUp && !wrappedUp && steps > 0) {
				// CI-191: close to a limit: the model is told to stop investigating and deliver what it has
				const elapsedMs = Date.now() - startedAt;
				const limit = wrapUpDue({ steps: steps + subSteps, maxSteps, tokens: counted(), maxTokens: request.maxTotalTokens, lastStepTokens, elapsedMs, timeLimitMs: request.timeLimitMs, avgStepMs: elapsedMs / steps }, long.wrapUp);
				if (limit) {
					wrappedUp = limit;
					wrapUpText = lang(wrapUpMessage(limit, leftOf(limit, maxSteps), long.wrapUp.extra));
					addUserMessage(wrapUpText);
					notice(wrapUpNotice(limit));
				}
			}
			if (!toolsOff && steps > 0 && callbacks.wrapUpNow?.()) {
				// UI-187: the calls only repeat what the model already has: tools off, it writes its answer now
				toolsOff = true;
				stalled = true;
				adapter.setToolsOff(true);
				addUserMessage(lang(NO_PROGRESS_TOOLS_OFF_MESSAGE));
				notice(NO_PROGRESS_TOOLS_OFF_NOTICE);
			}
			if (!toolsOff && steps > 0 && toolsOffDue(long?.wrapUp, Number.isFinite(maxSteps) ? maxSteps - steps - subSteps : undefined, wrappedUp)) {
				// UI-185: the last steps go without tools: the model must write its answer with what it has
				toolsOff = true;
				adapter.setToolsOff(true);
				addUserMessage(lang(TOOLS_OFF_MESSAGE));
				notice(TOOLS_OFF_NOTICE);
			}
			steps++;
			const step = steps;
			emit({ kind: 'step_start', step });
			// CI-148: measure the request before it is sent; shorten it when it is over the model's limit (the limit is a
			// conservative estimate: a request still over it after shortening is sent anyway and the provider decides)
			let fitted = fit(maxInputChars);
			if (long?.foldAtChars && fitted.after > long.foldAtChars && steps >= foldBlockedUntil && log.length - foldedUpTo >= 4) {
				// CI-191: still long after the stubs: the older steps become notes
				if (await foldIntoNotes()) {
					fitted = fit(maxInputChars);
				}
			}
			// CI-217: calls the user ran again (after opening access) reach the model as normal tool calls with results
			for (const x of callbacks.takeToolExchanges?.() ?? []) {
				const call: IAgentToolCall = { id: `rerun_${generateUuid().slice(0, 8)}`, name: x.name, args: x.args };
				const outcome: IAgentToolOutcome = { text: x.text, ...(x.isError ? { isError: true } : {}) };
				adapter.addToolExchange(call, outcome);
				log.push({ kind: 'tool', name: call.name, args: call.args, text: outcome.text, ...(outcome.isError ? { isError: true } : {}) });
			}
			const turnContext = {
				token: cts.token,
				onText: (text: string) => emit({ kind: 'text_delta', step, text }),
				onThinking: (text: string) => emit({ kind: 'thinking', step, text }),
				onNotice: notice
			};
			let turn: IModelTurn;
			try {
				turn = await adapter.runTurn(turnContext);
			} catch (err) {
				// CI-148: the provider still says the input is too long: once more with half of it, then a plain message
				if (!(err instanceof LlmHttpError) || !isInputTooLongError(err.message, err.status) || cts.token.isCancellationRequested) {
					throw err;
				}
				if (fit(Math.floor(fitted.after / 2)).after >= fitted.after) {
					// nothing left to shorten: another try would be refused the same way
					throw new InputTooLongError(err.message);
				}
				try {
					turn = await adapter.runTurn(turnContext);
				} catch (again) {
					if (again instanceof LlmHttpError && isInputTooLongError(again.message, again.status)) {
						throw new InputTooLongError(again.message);
					}
					throw again;
				}
			}
			if (cts.token.isCancellationRequested) {
				if (turn.text) {
					finalText = turn.text;
				}
				stopReason = stoppedReason();
				break;
			}
			let stepUsage: IAgentUsage;
			if (turn.usage) {
				stepUsage = { input: turn.usage.input, output: turn.usage.output, ...(turn.usage.cached ? { cached: turn.usage.cached } : {}) };
			} else {
				// CI-191: estimated from the request as it was sent (after the shortening), not from all text ever sent
				estimated = true;
				stepUsage = { input: Math.ceil(fitted.after / 4), output: estimateTokens(turn.text + JSON.stringify(turn.toolCalls)), estimated: true };
			}
			input += stepUsage.input;
			output += stepUsage.output;
			cached += stepUsage.cached ?? 0;
			lastStepTokens = tokensTowardLimit(stepUsage);
			countFor(request.provider.model, stepUsage);
			emit({ kind: 'usage', step, usage: stepUsage, total: total(), model: request.provider.model, byModel: { ...byModel } });
			if (turn.text || turn.toolCalls.length > 0) {
				log.push({ kind: 'assistant', text: turn.text, calls: turn.toolCalls.map(c => ({ name: c.name, args: c.argsProblem ? c.argsProblem.raw : c.args })) });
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
				// UI-190: the answer's [eval] block (the last step's check, the final evaluation) is read and taken out
				const answerText = tracker ? tracker.onAnswer(turn.text) : turn.text;
				if (tracker) {
					finalText = answerText;
					emitIntent();
					// a wrong change not fixed: the model is told once to fix it or to say so in its answer
					const reminder = !toolsOff && (!Number.isFinite(maxSteps) || maxSteps - steps - subSteps >= 1) ? tracker.finalReminder() : undefined;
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
						const stepsLeft = Number.isFinite(maxSteps) ? Math.max(0, maxSteps - steps - subSteps) : undefined;
						const tokensLeft = request.maxTotalTokens !== undefined ? Math.max(0, request.maxTotalTokens - counted()) : undefined;
						const r = await callbacks.onAnswer(answerText, { ...(stepsLeft !== undefined ? { stepsLeft } : {}), ...(tokensLeft !== undefined ? { tokensLeft } : {}) }, cts.token);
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
				if (retry === undefined) {
					// CI-165: a reply with no text and no tool call after the run used tools is not an answer (the model
					// stopped mid-task): it is told once to go on; a second empty reply ends the run, and the caller says so
					if (!turn.text.trim() && toolCalls > 0) {
						if (!nudged) {
							nudged = true;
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
				addUserMessage(tracker && reply.backToTools ? `${retry}\n\n${tracker.fieldsReminder()}` : retry);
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
					const gate = call.argsProblem || toolsOff || unsentGroup || !stepFieldsOf.has(call.name) ? { run: true as const, auto: [] } : tracker.gate(fields?.fields ?? {}, step, call.name, !!laterReason.get(sent));
					if (!gate.run) {
						emitIntent();
						return { call, outcome: { text: gate.message, isError: true } };
					}
					stepIndex = tracker.onCall(call.name, fields?.fields ?? {}, step, call.argsProblem ? {} : call.args, gate.auto);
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
						const tokensLeft = request.maxTotalTokens !== undefined ? Math.max(0, Math.floor((request.maxTotalTokens - counted()) / share)) : undefined;
						outcome = await callbacks.invokeTool(call, cts.token, { ...(stepsLeft !== undefined ? { stepsLeft } : {}), ...(tokensLeft !== undefined ? { tokensLeft } : {}) });
					} catch (err) {
						outcome = { text: `Tool execution error: ${err instanceof Error ? err.message : String(err)}`, isError: true };
					}
				}
				// CI-148: binary / cached data left out, long results cut with a note (a no-op on an already prepared text)
				const prepared = prepareToolResultForModel(outcome.text, toolResultLimit);
				if (prepared.text !== outcome.text) {
					outcome = { ...outcome, text: prepared.text };
				}
				// CI-218: the first failed call of a tool with a full guide gets that guide once (what it needs, when it needs it)
				const guide = groupOpts && !call.argsProblem && !outcome.blocked && failedResult(outcome) && !guidesGiven.has(call.name) ? request.tools.find(t => t.name === call.name)?.guide : undefined;
				if (guide) {
					guidesGiven.add(call.name);
					outcome = { ...outcome, text: `${outcome.text}\n\n${guideAfterFailure(guide)}` };
				}
				// CI-193: the model calls a tool made itself (anyagent_explore) are part of this run's usage and limits
				addSubUsage(outcome.subUsage, step);
				subSteps += outcome.subSteps ?? 0;
				toolCalls++;
				if (tracker && stepIndex !== undefined) {
					tracker.onResult(stepIndex, outcome.blocked ? 'blocked' : outcome.isError ? 'failed' : 'ok', !!outcome.noProgress, outcome.text);
					emitIntent();
				}
				emit({ kind: 'tool_result', step, call, outcome, durationMs: Date.now() - start });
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
				for (const r of done) {
					results.push(r);
					log.push({ kind: 'tool', name: r.call.name, args: r.call.argsProblem ? r.call.argsProblem.raw : r.call.args, text: r.outcome.text, ...(r.outcome.isError ? { isError: true } : {}) });
				}
				i = end;
			}
			// UI-188: an item that does not progress gets a re-plan (or the cap); then one short note (the plan status, a
			// reminder to fill the step fields) as its own message after the results, which stay as the tools gave them
			let planChange: string | undefined;
			let stepNote: string | undefined;
			if (tracker && results.length > 0 && !results.some(r => r.outcome.final) && !cts.token.isCancellationRequested) {
				const due = tracker.replanDue();
				if (due && !toolsOff) {
					planChange = await replan(due);
				}
				stepNote = tracker.stepNote(step, fieldsMissing);
			}
			if (results.length > 0) {
				adapter.addToolResults(results);
			}
			const note = [planChange, stepNote].filter((t): t is string => !!t).join('\n\n');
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
			if (request.maxTotalTokens !== undefined && counted() >= request.maxTotalTokens) {
				stopReason = 'token_budget';
				break;
			}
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
			error = redactSecret(err instanceof Error ? err.message : String(err), request.provider.apiKey);
		}
	} finally {
		if (timer) {
			clearTimeout(timer);
		}
		cts.dispose();
	}
	if (tracker) {
		// UI-188: the item states are final (an item not finished stays open: "not finished")
		tracker.finish(stopReason!, !!finalText.trim());
		emitIntent();
	}
	// CI-191: a run that did not finish (or ended early after the wrap-up message) leaves its notes and its steps since
	// the last fold (Continue goes on from them)
	const progress = long && (stopReason !== 'done' || wrappedUp || stalled) && (log.length > foldedUpTo || notes) ? { ...(notes ? { notes } : {}), recent: renderTranscript(log.slice(foldedUpTo), long.progressTranscript ?? PROGRESS_TRANSCRIPT) } : undefined;
	return { finalText, stopReason: stopReason!, steps, toolCalls, usage: total(), notices, ...(error ? { error } : {}), ...(emptyAnswer ? { emptyAnswer: true } : {}), ...(wrappedUp ? { wrappedUp } : {}), ...(progress ? { progress } : {}), ...(folds ? { folds } : {}), ...(Object.keys(byModel).length ? { usageByModel: byModel } : {}), ...(subSteps ? { subSteps } : {}), ...(stalled ? { stalled: true } : {}), ...(endedAskingTools ? { endedAskingTools: true } : {}), ...(tracker ? { intent: tracker.snapshot() } : {}) };
}
