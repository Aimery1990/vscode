/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IAgentLoopTool, IAgentToolBudget, IAgentToolCall, IAgentToolOutcome } from '../../aiAgent/common/agentLoop.js';
import { canExplore, EXPLORE_TOOL, EXPLORE_TOOL_DEF, ExploreRepeatGuard, exploreToolSubset, IExploreStep } from '../../aiAgent/common/exploreTool.js';
import { IAgentRouting } from '../../aiAgent/browser/agentModelRouting.js';
import { runExplore } from '../../aiAgent/browser/exploreRunner.js';
import { ILlmTransport } from '../../aiAgent/browser/llmProviders/llmHttp.js';
import { IToolResult } from '../../chat/common/tools/languageModelToolsService.js';
import { IRunLogCall } from '../../aiAgent/common/aiAgentRunRecorder.js';
import { IAnswerPlace } from '../common/agentCentralAnswerText.js';
import { PROTECTED_CALL_LINE, PROTECTED_TEXT_LINE } from '../common/agentCentralWebChat.js';
import { plainToolName } from '../common/agentCentralProgress.js';

/*
 * CI-193 (ANYAG-0849): anyagent_explore in an Agent Central answer. The same helper as an AI Agent card's
 * (aiAgent/browser/exploreRunner.ts): the key's Fast model, Agent Central's own read tools and folders (never more than
 * Agent Central itself may do). The answer shows one block per call: the question, the helper's steps with the model
 * that made them, and the result.
 */

export interface ICentralExploreHost {
	readonly transport: ILlmTransport;
	readonly routing: IAgentRouting;
	/** The tools this answer gives its model (anyagent_explore among them when the settings allow reading files). */
	readonly tools: readonly IAgentLoopTool[];
	readonly allowedFolders: readonly string[];
	/** Runs one read tool the way Agent Central runs it for its own model (its settings and folders checked). */
	runRead(toolId: string, args: Record<string, unknown>, token: CancellationToken): Promise<IToolResult>;
	/** CI-264: whether a read of the helper touched something protected. */
	judge?(call: IRunLogCall): Promise<boolean>;
	/** AI-07: whether a text repeats what came from a protected location. */
	repeats?(text: string): boolean;
	/** The place of a call's block in the answer. */
	block(): IAnswerPlace;
	/** A finished step of the helper (the live step rows). */
	onHelperStep?(model: string, what: string, failed: boolean, ms: number): void;
}

export interface ICentralExplore {
	invoke(call: IAgentToolCall, token: CancellationToken, budget?: IAgentToolBudget): Promise<IAgentToolOutcome>;
}

function resultText(result: IToolResult): { text: string; isError: boolean } {
	const toolMsg = typeof result.toolResultMessage === 'string' ? result.toolResultMessage : result.toolResultMessage?.value;
	const error = result.toolResultError ? (typeof result.toolResultError === 'string' ? result.toolResultError : 'The tool failed.') : undefined;
	return { text: result.content?.map(c => c.kind === 'text' ? c.value : '').join('\n') || toolMsg || (error ? `Error: ${error}` : 'Success'), isError: !!error };
}

const quote = (text: string) => text.split('\n').join('\n> ');
const short = (text: string, max: number) => text.length > max ? `${text.slice(0, max)}...` : text;

/** The block of one explore call in the answer (the same shape as the other tool blocks, plus the helper's steps). `repeats`: it has text from a protected location. */
export function exploreChatBlock(args: Record<string, unknown>, model: string, steps: readonly IExploreStep[], outcome: IAgentToolOutcome, repeats = false): string {
	const lines = steps.filter(s => s.kind === 'tool').map((s, i) => `> ${i + 1}. Step ${s.step}: ${plainToolName(s.tool ?? '')} (\`${s.tool}\`) ${short(s.args ?? '', 160)}${s.isError ? ' (failed)' : ''}`);
	let shown = outcome.text;
	try { shown = JSON.stringify(JSON.parse(outcome.text), null, 2); } catch { /* as it is */ }
	const kept = steps.some(s => s.protected) ? PROTECTED_CALL_LINE : repeats ? PROTECTED_TEXT_LINE : '';
	return `\n\n> **AI Invoking Tool:** \`${EXPLORE_TOOL}\`\n>\n> **Parameters:**\n> \`\`\`json\n> ${quote(JSON.stringify(args, null, 2))}\n> \`\`\`\n>\n> **Explore helper (${model}):** ${lines.length ? `${lines.length} look-up${lines.length === 1 ? '' : 's'}` : 'no look-ups'}\n${lines.length ? `${lines.join('\n')}\n` : ''}${kept && `>\n> ${kept}\n`}>\n> **Result:**\n> \`\`\`json\n> ${quote(shown)}\n> \`\`\`\n${outcome.isError ? '> **Tool Failed:** the helper did not find an answer' : '> **Tool Completed Successfully**'}\n\n`;
}

/** Whether this answer can use the helper (routing is on, there is a Fast model, files may be read). */
export function centralExploreAvailable(host: Pick<ICentralExploreHost, 'routing' | 'tools'>): boolean {
	return host.routing.active && canExplore(host.tools.map(t => t.name));
}

/** The helper of one conversation (it does not ask the helper the same question again, and its blocks have an order). */
export function createCentralExplore(host: ICentralExploreHost): ICentralExplore {
	const toolIds = host.tools.map(t => t.name);
	const subset = exploreToolSubset(toolIds);
	const available = centralExploreAvailable(host);
	const helperTools = host.tools.filter(t => subset.includes(t.name));
	const guard = new ExploreRepeatGuard();
	const provider = host.routing.providerFor('agent.explore');
	// the blocks of calls that run at the same time are written one after the other, in the order the calls were made
	let writing: Promise<void> = Promise.resolve();
	return {
		invoke: async (call, token, budget) => {
			const block = host.block();
			const turn = writing;
			let done: () => void = () => { };
			writing = new Promise<void>(resolve => { done = resolve; });
			try {
				if (!available) {
					return { text: JSON.stringify({ success: false, error: `${EXPLORE_TOOL_DEF.id} is not available in this answer. Look it up yourself with your read tools.` }), isError: true };
				}
				const run = await runExplore({
					transport: host.transport,
					provider,
					tools: helperTools,
					allowedFolders: host.allowedFolders,
					guard,
					invoke: async (sub, t) => {
						const r = resultText(await host.runRead(sub.name, sub.args, t));
						const isProtected = await host.judge?.({ tool: sub.name, args: sub.args, result: r.text });
						return { text: r.text, ...(r.isError ? { isError: true } : {}), ...(isProtected ? { protected: true } : {}) };
					},
					onStep: s => {
						if (s.kind === 'tool') {
							host.onHelperStep?.(s.model, plainToolName(s.tool ?? ''), !!s.isError, s.durationMs ?? 0);
						}
					}
				}, call.args, token, budget);
				await turn;
				const repeats = [JSON.stringify(call.args), ...run.steps.map(s => s.args ?? ''), run.outcome.text].some(t => host.repeats?.(t));
				block.write(exploreChatBlock(call.args, provider.model, run.steps, run.outcome, repeats));
				// (what it found out may quote what it read)
				return run.steps.some(s => s.protected) ? { ...run.outcome, protected: true } : run.outcome;
			} finally {
				done();
			}
		}
	};
}
