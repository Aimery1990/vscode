/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { AgentLoopEvent, AgentStopReason, EMPTY_ANSWER_NOTICE, EMPTY_ANSWER_NUDGE, IAgentLoopCallbacks, IAgentLoopRequest, IAgentLoopResult, IAgentToolCall, IAgentToolOutcome, IAgentUsage, redactSecret } from '../common/agentLoop.js';
import { coerceArgsToSchema, toolArgsErrorForModel } from '../common/toolArgs.js';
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
	const adapter = createLlmAdapter({
		transport,
		provider: request.provider,
		systemPrompt: request.systemPrompt,
		userMessage: request.userMessage,
		userImages: request.userImages,
		history: request.history,
		tools: request.tools,
		effort: request.effort
	});

	let input = 0;
	let output = 0;
	let estimated = false;
	// the text sent so far (for estimates when the provider reports no usage)
	let sentChars = request.systemPrompt.length + request.userMessage.length + (request.history ?? []).reduce((n, m) => n + m.text.length, 0) + JSON.stringify(request.tools).length;
	let steps = 0;
	let toolCalls = 0;
	let finalText = '';
	// CI-165: an empty answer after tool calls gets one nudge; a second one ends the run with emptyAnswer
	let nudged = false;
	let emptyAnswer = false;
	let stopReason: AgentStopReason | undefined;
	let error: string | undefined;
	const total = (): IAgentUsage => ({ input, output, ...(estimated ? { estimated: true } : {}) });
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
		const report = adapter.fitInput(max, request.compactOlderToolResults);
		if (report.toolResultsShortened || report.turnsShortened || report.latestCut) {
			notice('The conversation was shortened to fit the model\'s input limit (older tool results and messages were summarized).');
		}
		return report;
	};
	const schemaOf = new Map(request.tools.map(t => [t.name, t.inputSchema]));
	const stoppedReason = (): AgentStopReason => timedOut ? 'timeout' : 'cancelled';

	try {
		while (!stopReason) {
			if (cts.token.isCancellationRequested) {
				stopReason = stoppedReason();
				break;
			}
			if (steps >= (callbacks.stepLimit?.() ?? request.maxSteps)) {
				stopReason = 'max_steps';
				break;
			}
			steps++;
			const step = steps;
			emit({ kind: 'step_start', step });
			// CI-148: measure the request before it is sent; shorten it when it is over the model's limit (the limit is a
			// conservative estimate: a request still over it after shortening is sent anyway and the provider decides)
			const fitted = fit(maxInputChars);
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
				stepUsage = { input: turn.usage.input, output: turn.usage.output };
			} else {
				estimated = true;
				stepUsage = { input: Math.ceil(sentChars / 4), output: estimateTokens(turn.text + JSON.stringify(turn.toolCalls)), estimated: true };
			}
			input += stepUsage.input;
			output += stepUsage.output;
			// CI-175: a call whose arguments could not be used is replayed as {} (its raw text is not sent again)
			sentChars += turn.text.length + JSON.stringify(turn.toolCalls.map(c => ({ id: c.id, name: c.name, args: c.args }))).length;
			emit({ kind: 'usage', step, usage: stepUsage, total: total() });
			if (turn.text) {
				finalText = turn.text;
			}
			if (turn.toolCalls.length === 0) {
				const retry = callbacks.onAnswer?.(turn.text);
				if (retry === undefined) {
					// CI-165: a reply with no text and no tool call after the run used tools is not an answer (the model
					// stopped mid-task): it is told once to go on; a second empty reply ends the run, and the caller says so
					if (!turn.text.trim() && toolCalls > 0) {
						if (!nudged) {
							nudged = true;
							adapter.addUserMessage(EMPTY_ANSWER_NUDGE);
							sentChars += EMPTY_ANSWER_NUDGE.length;
							continue;
						}
						emptyAnswer = true;
						notice(EMPTY_ANSWER_NOTICE);
					}
					stopReason = 'done';
					break;
				}
				// CI-141: the answer was not accepted (e.g. a JSON answer that does not match the schema): tell the model
				adapter.addUserMessage(retry);
				sentChars += retry.length;
				continue;
			}

			const results: { call: IAgentToolCall; outcome: IAgentToolOutcome }[] = [];
			for (const sent of turn.toolCalls) {
				if (cts.token.isCancellationRequested) {
					break;
				}
				// CI-175: a list / object parameter sent as a JSON string is taken as the list / object (the tool's schema says which)
				const coerced = sent.argsProblem ? undefined : coerceArgsToSchema(sent.args, schemaOf.get(sent.name));
				const call: IAgentToolCall = coerced && coerced.args !== sent.args ? { ...sent, args: coerced.args } : sent;
				emit({ kind: 'tool_call', step, call });
				const start = Date.now();
				let outcome: IAgentToolOutcome;
				if (call.argsProblem) {
					// CI-175: arguments that are not valid JSON never run (as {} they gave misleading errors): the real cause
					outcome = { text: toolArgsErrorForModel(call.name, call.argsProblem), isError: true };
				} else {
					try {
						outcome = await callbacks.invokeTool(call, cts.token);
					} catch (err) {
						outcome = { text: `Tool execution error: ${err instanceof Error ? err.message : String(err)}`, isError: true };
					}
				}
				// CI-148: binary / cached data left out, long results cut with a note (a no-op on an already prepared text)
				const prepared = prepareToolResultForModel(outcome.text, toolResultLimit);
				if (prepared.text !== outcome.text) {
					outcome = { ...outcome, text: prepared.text };
				}
				toolCalls++;
				results.push({ call, outcome });
				sentChars += outcome.text.length;
				emit({ kind: 'tool_result', step, call, outcome, durationMs: Date.now() - start });
			}
			if (results.length > 0) {
				adapter.addToolResults(results);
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
			if (request.maxTotalTokens !== undefined && input + output >= request.maxTotalTokens) {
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
	return { finalText, stopReason: stopReason!, steps, toolCalls, usage: total(), notices, ...(error ? { error } : {}), ...(emptyAnswer ? { emptyAnswer: true } : {}) };
}
