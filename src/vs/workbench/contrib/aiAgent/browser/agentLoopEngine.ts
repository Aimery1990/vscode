/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { AgentLoopEvent, AgentStopReason, IAgentLoopCallbacks, IAgentLoopRequest, IAgentLoopResult, IAgentToolCall, IAgentToolOutcome, IAgentUsage, redactSecret } from '../common/agentLoop.js';
import { cutText } from '../common/aiAgentConfig.js';
import { AnthropicAdapter } from './llmProviders/anthropicAdapter.js';
import { GeminiAdapter } from './llmProviders/geminiAdapter.js';
import { ILlmAdapter, ILlmAdapterOptions, ILlmTransport } from './llmProviders/llmHttp.js';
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
	let stopReason: AgentStopReason | undefined;
	let error: string | undefined;
	const total = (): IAgentUsage => ({ input, output, ...(estimated ? { estimated: true } : {}) });
	const stoppedReason = (): AgentStopReason => timedOut ? 'timeout' : 'cancelled';

	try {
		while (!stopReason) {
			if (cts.token.isCancellationRequested) {
				stopReason = stoppedReason();
				break;
			}
			if (steps >= request.maxSteps) {
				stopReason = 'max_steps';
				break;
			}
			steps++;
			const step = steps;
			emit({ kind: 'step_start', step });
			const turn = await adapter.runTurn({
				token: cts.token,
				onText: text => emit({ kind: 'text_delta', step, text }),
				onThinking: text => emit({ kind: 'thinking', step, text }),
				onNotice: text => {
					if (!notices.includes(text)) {
						notices.push(text);
						emit({ kind: 'notice', text });
					}
				}
			});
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
			sentChars += turn.text.length + JSON.stringify(turn.toolCalls).length;
			emit({ kind: 'usage', step, usage: stepUsage, total: total() });
			if (turn.text) {
				finalText = turn.text;
			}
			if (turn.toolCalls.length === 0) {
				const retry = callbacks.onAnswer?.(turn.text);
				if (retry === undefined) {
					stopReason = 'done';
					break;
				}
				// CI-141: the answer was not accepted (e.g. a JSON answer that does not match the schema): tell the model
				adapter.addUserMessage(retry);
				sentChars += retry.length;
				continue;
			}

			const results: { call: IAgentToolCall; outcome: IAgentToolOutcome }[] = [];
			for (const call of turn.toolCalls) {
				if (cts.token.isCancellationRequested) {
					break;
				}
				emit({ kind: 'tool_call', step, call });
				const start = Date.now();
				let outcome: IAgentToolOutcome;
				try {
					outcome = await callbacks.invokeTool(call, cts.token);
				} catch (err) {
					outcome = { text: `Tool execution error: ${err instanceof Error ? err.message : String(err)}`, isError: true };
				}
				if (request.toolResultLimit !== undefined && outcome.text.length > request.toolResultLimit) {
					outcome = { ...outcome, text: cutText(outcome.text, request.toolResultLimit) };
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
	return { finalText, stopReason: stopReason!, steps, toolCalls, usage: total(), notices, ...(error ? { error } : {}) };
}
