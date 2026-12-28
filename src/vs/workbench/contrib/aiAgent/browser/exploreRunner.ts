/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { describeStopReason, IAgentLoopProvider, IAgentLoopTool, IAgentToolBudget, IAgentToolCall, IAgentToolOutcome, IAgentUsage, redactSecret } from '../common/agentLoop.js';
import { AGENT_WRAP_UP } from '../common/agentLongRun.js';
import { AGENT_CODING_COMPACTION } from '../common/codingTools.js';
import { EXPLORE_TOOL, ExploreRepeatGuard, exploreResultText, exploreSystemPrompt, exploreUserMessage, IExploreStep, parseExploreArgs, readExploreReply } from '../common/exploreTool.js';
import { runAgentLoop } from './agentLoopEngine.js';
import { CHAT_REACH } from '../common/modelReach.js';
import { errorAsReason } from '../common/writtenCalls.js';
import { ILlmTransport } from './llmProviders/llmHttp.js';

/*
 * CI-193 (ANYAG-0849): runs one anyagent_explore call: a separate short agent loop on the FAST model with the caller's
 * read-only tools, in its own conversation. The AI Agent card and Agent Central both call this. What the caller gets:
 * the tool result for the main model (a short answer, or why it failed), the helper's steps (for the step list) and its
 * tokens per model (the main loop adds them to the run's usage and limits). The caller's cancellation token stops it.
 */

export interface IExploreHost {
	readonly transport: ILlmTransport;
	/** The Fast model (same key and endpoint as the caller's model). */
	readonly provider: IAgentLoopProvider;
	/** The helper's tools: exploreToolSubset of the caller's tools, with their descriptions and schemas. */
	readonly tools: readonly IAgentLoopTool[];
	readonly allowedFolders: readonly string[];
	/** Runs one read-only tool call with the CALLER's own checks (permissions, folders). */
	invoke(call: IAgentToolCall, token: CancellationToken): Promise<IAgentToolOutcome>;
	readonly guard: ExploreRepeatGuard;
	/** Called for every step of the helper while it runs. */
	onStep?(step: IExploreStep): void;
}

export interface IExploreRun {
	readonly outcome: IAgentToolOutcome;
	readonly steps: readonly IExploreStep[];
}

export async function runExplore(host: IExploreHost, rawArgs: Record<string, unknown>, token: CancellationToken, budget?: IAgentToolBudget): Promise<IExploreRun> {
	const model = host.provider.model;
	const fail = (error: string, steps: readonly IExploreStep[] = [], usage?: IAgentUsage, made = 0): IExploreRun => ({
		outcome: { text: exploreResultText({ error, model, steps: made, toolCalls: 0 }), isError: true, ...(usage && made ? { subUsage: { [model]: usage }, subSteps: made } : {}) },
		steps
	});
	const args = parseExploreArgs(rawArgs);
	if (typeof args === 'string') {
		return fail(args);
	}
	const repeated = host.guard.check(args.question);
	if (repeated) {
		return { outcome: { text: repeated, isError: true }, steps: [] };
	}
	if (host.tools.length === 0) {
		return fail('The helper has no read tool here (reading files needs "Read files").');
	}
	const maxSteps = Math.min(args.maxSteps, budget?.stepsLeft ?? args.maxSteps);
	if (maxSteps < 1) {
		return fail('No steps are left in this run for a helper.');
	}
	const allowed = new Set(host.tools.map(t => t.name));
	const steps: IExploreStep[] = [];
	const push = (s: IExploreStep) => {
		steps.push(s);
		try { host.onStep?.(s); } catch { /* a listener problem never breaks the run */ }
	};
	let said = '';
	const result = await runAgentLoop(host.transport, {
		provider: host.provider,
		systemPrompt: exploreSystemPrompt(host.allowedFolders, [...allowed]),
		userMessage: exploreUserMessage(args),
		tools: host.tools,
		reach: CHAT_REACH,
		effort: 'default',
		maxSteps,
		...(budget?.tokensLeft !== undefined ? { maxTotalTokens: Math.max(1, budget.tokensLeft) } : {}),
		compactOlderToolResults: AGENT_CODING_COMPACTION,
		// close to its step limit the helper is told to answer with what it has
		longRun: { wrapUp: AGENT_WRAP_UP }
	}, {
		invokeTool: async (call, t) => {
			if (!allowed.has(call.name) || call.name === EXPLORE_TOOL) {
				// never more than the read-only subset of the caller's tools
				return { text: JSON.stringify({ success: false, error: `Not run: the helper can only use ${[...allowed].join(', ')}.` }), isError: true, blocked: 'not a read-only tool of the helper' };
			}
			return host.invoke(call, t);
		},
		onEvent: e => {
			if (e.kind === 'text_delta') {
				said += e.text;
			} else if (e.kind === 'step_start') {
				said = '';
			} else if (e.kind === 'reply_dropped') {
				said = e.kept ?? '';
			} else if (e.kind === 'tool_result') {
				if (said.trim()) {
					push({ step: e.step, kind: 'text', text: said.trim(), model });
					said = '';
				}
				push({ step: e.step, kind: 'tool', tool: e.call.name, args: JSON.stringify(e.call.argsProblem ? e.call.argsProblem.raw : e.call.args), text: e.outcome.blocked ?? e.outcome.text, ...(e.outcome.isError ? { isError: true } : {}), ...(e.outcome.protected ? { protected: true } : {}), durationMs: e.durationMs, model });
			}
		}
	}, token);
	const usage = result.usage;
	const sub = result.steps > 0 ? { subUsage: { [model]: usage }, subSteps: result.steps } : {};
	if (result.stopReason === 'cancelled' || result.stopReason === 'timeout') {
		// Stop (or the run's time limit): nothing is recorded as failed, the main loop ends by itself
		return { outcome: { text: exploreResultText({ error: 'Stopped before the helper finished.', model, steps: result.steps, toolCalls: result.toolCalls }), isError: true, ...sub }, steps };
	}
	if (result.stopReason === 'error') {
		host.guard.record(args.question, false);
		const error = `The helper failed.\n\nOriginal error: ${redactSecret(errorAsReason(result.error) || 'unknown error', host.provider.apiKey)}`;
		push({ step: Math.max(1, result.steps), kind: 'notice', text: error, model });
		return { outcome: { text: exploreResultText({ error, model, steps: result.steps, toolCalls: result.toolCalls }), isError: true, ...sub }, steps };
	}
	const reply = readExploreReply(result.finalText);
	// an answer cut short by a limit is never "sure"
	const confident = reply.confident && result.stopReason === 'done';
	if (!reply.answer) {
		host.guard.record(args.question, false);
		const error = `The helper gave no answer (${describeStopReason(result.stopReason).toLowerCase()}).`;
		push({ step: Math.max(1, result.steps), kind: 'notice', text: error, model });
		return { outcome: { text: exploreResultText({ error, model, steps: result.steps, toolCalls: result.toolCalls }), isError: true, ...sub }, steps };
	}
	host.guard.record(args.question, confident);
	push({ step: Math.max(1, result.steps), kind: 'text', text: result.finalText.trim(), model });
	return { outcome: { text: exploreResultText({ answer: reply.answer, confident, model, steps: result.steps, toolCalls: result.toolCalls }), ...sub }, steps };
}
