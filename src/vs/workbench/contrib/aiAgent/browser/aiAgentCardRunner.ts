/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IAgentCredentialService } from '../../agentsManager/common/agentsManager.js';
import { AGENT_CENTRAL_TOOLS } from '../../centeredChat/common/agentCentralTools.js';
import { IToolData, IToolInvocation, IToolResult } from '../../chat/common/tools/languageModelToolsService.js';
import { maskJsonTextForAi, maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import { AgentStopReason, describeStopReason, IAgentLoopTool, IAgentToolCall, IAgentToolOutcome, redactSecret } from '../common/agentLoop.js';
import { AI_AGENT_TOOL_RESULT_LIMIT, AI_AGENT_TRACE_RESULT_LIMIT, AiAgentScope, cutText, IAiAgentRunRecord, IAiAgentTraceEntry, IResolvedAiAgentConfig, parseJsonAnswer } from '../common/aiAgentConfig.js';
import { aiAgentStartProblem, checkAiAgentToolCall } from '../common/aiAgentGuard.js';
import { AI_AGENT_TOOL_GROUPS, allowedToolIds, toolGroupsChangeThings } from '../common/aiAgentToolGroups.js';
import { runAgentLoop } from './agentLoopEngine.js';
import { aiAgentLiveRuns } from './aiAgentLiveRuns.js';
import { resolveAgentModel } from './aiAgentModel.js';
import { ILlmTransport } from './llmProviders/llmHttp.js';

/*
 * CI-140: one run of an AI Agent card (ticket run, the card's Run, a workflow node). Builds the card's own system
 * prompt, gives the model only the tools of the ticked groups, checks every call again (aiAgentGuard.ts), masks
 * secrets in tool results, records the steps and returns the run record that is stored on the ticket.
 */

/** The tools service calls the runner needs. */
export interface IAiAgentToolHost {
	getTool(id: string): IToolData | undefined;
	invokeTool(invocation: IToolInvocation, countTokens: (text: string, token: CancellationToken) => Promise<number>, token: CancellationToken): Promise<IToolResult>;
}

export interface IAiAgentCardDeps {
	readonly credentials: IAgentCredentialService;
	readonly tools: IAiAgentToolHost;
	readonly transport: ILlmTransport;
	/** The folder (file system path) of a ticket named by ID or Ticket Path, or undefined. */
	resolveTicketFolder(ref: string): Promise<string | undefined>;
}

export interface IAiAgentCardRunInput {
	readonly config: IResolvedAiAgentConfig;
	readonly cardLabel: string;
	/** aiAgentLiveRuns key of this card. */
	readonly cardKey: string;
	/** Ticket run: the ticket; a workflow node has none. */
	readonly ticket?: { readonly id: string; readonly title?: string; readonly path?: string; readonly folder: string };
	readonly workspace?: { readonly folder?: string; readonly code?: string };
	/** Goal and rules with {variables} filled in. */
	readonly goal: string;
	readonly instructions: string;
	/** The values of the cards the agent is shown (secrets already masked). */
	readonly contextCards: readonly { readonly label: string; readonly value: string }[];
	readonly chainTicketIds: readonly string[];
	/** Keys of the AI Agent cards running this one (outermost first). */
	readonly agentFramesOnChain: readonly string[];
	readonly token: CancellationToken;
	/** A short progress line for the ticket run (step messages). */
	onProgress?(message: string): void;
}

const SCOPE_WORDS: Readonly<Record<AiAgentScope, string>> = {
	ticket: 'this ticket only',
	children: 'this ticket and its child tickets',
	workspace: 'any ticket of this workspace'
};

/** The card's system prompt (not the Agent Central one). */
export function buildAiAgentSystemPrompt(input: Pick<IAiAgentCardRunInput, 'config' | 'cardLabel' | 'ticket' | 'workspace' | 'instructions'>, toolIds: readonly string[]): string {
	const c = input.config;
	const uses = new Map(AGENT_CENTRAL_TOOLS.map(t => [t.id, t.use]));
	const lines: string[] = [];
	lines.push('You are an AI Agent card in AnyAgent. You work on your own, step by step: call tools to look things up or make changes, read their results, then decide the next step. When the goal is reached, reply WITHOUT calling a tool: that reply is your final answer and becomes the card\'s result.');
	if (input.ticket) {
		lines.push(`Your ticket: ${input.ticket.id}${input.ticket.title ? ` "${input.ticket.title}"` : ''}${input.ticket.path ? ` (Ticket Path ${input.ticket.path})` : ''}${input.workspace?.code ? `, workspace ${input.workspace.code} (workspace_id ${input.workspace.code}-0000)` : ''}. Your card is "${input.cardLabel}".`);
	} else {
		lines.push(`You run in a workflow node (no ticket). Your card is "${input.cardLabel}".`);
	}
	lines.push(`Limits: at most ${c.agentMaxSteps} steps (one step = one reply of yours), ${c.agentTimeLimitSec} seconds and ${c.agentMaxTokens} tokens in total. Finish well before them.`);
	lines.push(toolIds.length > 0 ? `Tools you may use (no others):\n${toolIds.map(id => `- ${id}: ${uses.get(id) ?? ''}`).join('\n')}` : 'You have no tools: answer from the goal and the card values you were given.');
	if (toolGroupsChangeThings(c.agentTools.filter(g => AI_AGENT_TOOL_GROUPS.find(x => x.id === g)?.available))) {
		lines.push(`You may change: ${SCOPE_WORDS[c.agentScope]}. A change anywhere else is refused.`);
	} else {
		lines.push('You may only read: you cannot change anything.');
	}
	lines.push(`You cannot run this ticket, change your own card ("${input.cardLabel}") or read credential values.`);
	if (c.agentAnswerFormat === 'json') {
		lines.push(`Final answer format: ONLY a JSON value, no other text.${c.agentAnswerSchema.trim() ? ` It must follow this JSON Schema:\n${c.agentAnswerSchema.trim()}` : ''}`);
	} else {
		lines.push('Final answer format: plain text (Markdown allowed). Keep it to what the goal asks for.');
	}
	if (input.instructions.trim()) {
		lines.push(`=== RULES FROM THE USER ===\n${input.instructions.trim()}`);
	}
	return lines.join('\n\n');
}

/** The first user message: the goal plus the card values the agent is shown. */
export function buildAiAgentUserMessage(goal: string, contextCards: readonly { label: string; value: string }[]): string {
	const parts = [`Goal:\n${goal.trim()}`];
	if (contextCards.length > 0) {
		parts.push(`Card values of this ticket you were given:\n${contextCards.map(c => `### ${c.label}\n${c.value}`).join('\n\n')}`);
	}
	return parts.join('\n\n');
}

function maskToolText(text: string): string {
	return maskSecretsInTextForWeb(String(maskJsonTextForAi(text)));
}

function toolResultText(result: IToolResult): { text: string; isError: boolean } {
	const toolMsg = typeof result.toolResultMessage === 'string' ? result.toolResultMessage : result.toolResultMessage?.value;
	const error = result.toolResultError ? (typeof result.toolResultError === 'string' ? result.toolResultError : 'The tool failed.') : undefined;
	const text = result.content?.map(c => c.kind === 'text' ? c.value : '').join('\n') || toolMsg || (error ? `Error: ${error}` : 'Success');
	return { text, isError: !!error };
}

function emptyRecord(stopReason: AgentStopReason, error: string, startedAt: number, model?: string, provider?: string): IAiAgentRunRecord {
	return { output: '', trace: [], usage: { input: 0, output: 0, total: 0 }, stopReason, notices: [], lastExecuted: new Date().toISOString(), steps: 0, toolCalls: 0, durationMs: Date.now() - startedAt, model, provider, error };
}

/**
 * Runs the card. Never throws: a problem is a record with `stopReason` other than `done` and an `error` (the caller
 * fails the card with it).
 */
export async function runAiAgentCard(deps: IAiAgentCardDeps, input: IAiAgentCardRunInput): Promise<IAiAgentRunRecord> {
	const startedAt = Date.now();
	const startProblem = aiAgentStartProblem(input.cardKey, aiAgentLiveRuns.running(), input.agentFramesOnChain);
	if (startProblem) {
		return emptyRecord('error', startProblem, startedAt);
	}
	const c = input.config;
	if (!input.goal.trim()) {
		return emptyRecord('error', 'The AI Agent has no goal. Write what it should do in "Goal".', startedAt);
	}
	const cts = new CancellationTokenSource(input.token);
	const live = aiAgentLiveRuns.start(input.cardKey, c.agentMaxSteps, cts);
	let record: IAiAgentRunRecord | undefined;
	try {
		let model;
		try {
			model = await resolveAgentModel(deps.credentials, { credentialId: c.targetCredentialId, providerId: c.targetProvider, modelId: c.targetModel });
		} catch (err) {
			record = emptyRecord('error', err instanceof Error ? err.message : String(err), startedAt, c.targetModel, c.targetProvider);
			return record;
		}
		const allowed = allowedToolIds(c.agentTools);
		const toolData = AI_AGENT_TOOL_GROUPS.flatMap(g => g.tools).filter(id => allowed.has(id)).map(id => deps.tools.getTool(id)).filter((t): t is IToolData => !!t);
		const tools: IAgentLoopTool[] = toolData.map(t => ({ name: t.id, description: t.modelDescription || t.userDescription || t.displayName, inputSchema: t.inputSchema || { type: 'object', properties: {} } }));
		const systemPrompt = buildAiAgentSystemPrompt(input, tools.map(t => t.name));
		const userMessage = buildAiAgentUserMessage(input.goal, input.contextCards);
		const guardCtx = {
			groups: c.agentTools,
			scope: c.agentScope,
			cardLabel: input.cardLabel,
			ticketId: input.ticket?.id,
			ticketFolder: input.ticket?.folder,
			workspaceFolder: input.workspace?.folder,
			workspaceCode: input.workspace?.code,
			chainTicketIds: input.chainTicketIds,
			resolveTicketFolder: (ref: string) => deps.resolveTicketFolder(ref)
		};
		const trace: IAiAgentTraceEntry[] = live.trace;
		const thinking = new Map<number, string>();
		const changed = () => aiAgentLiveRuns.changed(input.cardKey);
		const invokeTool = async (call: IAgentToolCall, token: CancellationToken): Promise<IAgentToolOutcome> => {
			const refused = await checkAiAgentToolCall(guardCtx, call.name, call.args);
			if (refused) {
				return { text: refused, blocked: refused, isError: true };
			}
			try {
				const result = await deps.tools.invokeTool({ callId: call.id || generateUuid(), toolId: call.name, parameters: call.args, context: undefined }, async t => Math.ceil(t.length / 4), token);
				const { text, isError } = toolResultText(result);
				return { text: maskToolText(text), isError };
			} catch (err) {
				return { text: `Tool execution error: ${maskToolText(err instanceof Error ? err.message : String(err))}`, isError: true };
			}
		};
		const result = await runAgentLoop(deps.transport, {
			provider: model.provider,
			systemPrompt,
			userMessage,
			tools,
			effort: c.agentEffort,
			maxSteps: c.agentMaxSteps,
			timeLimitMs: c.agentTimeLimitSec * 1000,
			maxTotalTokens: c.agentMaxTokens,
			toolResultLimit: AI_AGENT_TOOL_RESULT_LIMIT
		}, {
			invokeTool,
			onEvent: e => {
				switch (e.kind) {
					case 'step_start':
						live.step = e.step;
						live.text = '';
						input.onProgress?.(`Step ${e.step} of ${c.agentMaxSteps}`);
						break;
					case 'text_delta':
						live.text += e.text;
						break;
					case 'thinking':
						thinking.set(e.step, (thinking.get(e.step) ?? '') + e.text);
						return;
					case 'tool_call': {
						const thought = thinking.get(e.step);
						if (thought && thought.trim()) {
							trace.push({ step: e.step, kind: 'thinking', text: cutText(thought.trim(), 500) });
							thinking.delete(e.step);
						}
						if (live.text.trim()) {
							trace.push({ step: e.step, kind: 'text', text: cutText(live.text.trim(), AI_AGENT_TRACE_RESULT_LIMIT) });
							live.text = '';
						}
						input.onProgress?.(`Step ${e.step} of ${c.agentMaxSteps} · ${e.call.name}`);
						break;
					}
					case 'tool_result':
						live.toolCalls++;
						trace.push({
							step: e.step,
							kind: e.outcome.blocked ? 'blocked' : 'tool',
							tool: e.call.name,
							args: cutText(maskToolText(JSON.stringify(e.call.args)), 1000),
							text: cutText(e.outcome.blocked ?? e.outcome.text, AI_AGENT_TRACE_RESULT_LIMIT),
							...(e.outcome.isError && !e.outcome.blocked ? { isError: true } : {}),
							durationMs: e.durationMs
						});
						break;
					case 'notice':
						live.notices.push(e.text);
						trace.push({ step: live.step, kind: 'notice', text: e.text });
						break;
					case 'usage':
						live.tokens = e.total.input + e.total.output;
						break;
				}
				changed();
			}
		}, cts.token);

		let output: unknown = result.finalText;
		let stopReason = result.stopReason;
		let error = result.error ? redactSecret(result.error, model.provider.apiKey) : undefined;
		if (stopReason === 'done' && c.agentAnswerFormat === 'json') {
			const parsed = parseJsonAnswer(result.finalText);
			if (parsed.error) {
				stopReason = 'error';
				error = parsed.error;
			} else {
				output = parsed.value;
			}
		}
		if (stopReason !== 'done' && !error) {
			error = describeStopReason(stopReason);
		}
		record = {
			output,
			trace: [...trace],
			usage: { input: result.usage.input, output: result.usage.output, total: result.usage.input + result.usage.output, ...(result.usage.estimated ? { estimated: true } : {}) },
			stopReason,
			notices: result.notices,
			lastExecuted: new Date().toISOString(),
			steps: result.steps,
			toolCalls: result.toolCalls,
			durationMs: Date.now() - startedAt,
			model: model.provider.model,
			provider: model.provider.providerId,
			...(error ? { error } : {})
		};
		return record;
	} finally {
		aiAgentLiveRuns.finish(input.cardKey, record ?? emptyRecord('error', 'The run ended unexpectedly.', startedAt));
		cts.dispose();
	}
}

/** One line for logs / run details: "3 steps, 4 tool calls (anyagent_get_ticket_data ×2, ...), Done, 12.3k tokens". */
export function summarizeAiAgentRun(record: IAiAgentRunRecord): string {
	const counts = new Map<string, number>();
	for (const t of record.trace) {
		if (t.tool) {
			counts.set(t.tool, (counts.get(t.tool) ?? 0) + 1);
		}
	}
	const tools = [...counts.entries()].map(([id, n]) => n > 1 ? `${id} x${n}` : id).join(', ');
	return `${record.steps} step${record.steps === 1 ? '' : 's'}, ${record.toolCalls} tool call${record.toolCalls === 1 ? '' : 's'}${tools ? ` (${tools})` : ''}, ${describeStopReason(record.stopReason, record.error)}, ${record.usage.total} tokens`;
}
