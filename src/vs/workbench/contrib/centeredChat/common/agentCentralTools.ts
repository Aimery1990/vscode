/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IToolData } from '../../chat/common/tools/languageModelToolsService.js';
import { AGENT_TOOLS, CENTRAL_ONLY_TOOLS } from '../../aiAgent/common/agentToolRegistry.js';

/**
 * CI-136: the tools Agent Central gives its model (the same for Anthropic, OpenAI and Gemini). CI-189: they come from the
 * ONE tool list of AnyAgent (aiAgent/common/agentToolRegistry.ts), which the AI Agent card uses too; Central gets the
 * ones its settings allow (centralAllowedPermissions in codingToolsService.ts). `use` is the plain-words line the
 * system prompt shows for each tool.
 *
 * Besides this list, every other registered tool whose ID starts with `anyagent_` is given too (so a new AnyAgent tool
 * is picked up without editing a list; the parity test asks for it in the registry). A listed tool that is not
 * registered in this build is simply left out.
 */
export const AGENT_CENTRAL_TOOLS: readonly { readonly id: string; readonly use: string }[] = AGENT_TOOLS.map(t => ({ id: t.id, use: t.use }));

/**
 * CI-161: tools only Agent Central had. CI-189: none any more (the card has the memory tools under its "Memory" row);
 * kept empty for the tests and callers (see CENTRAL_ONLY_TOOLS in agentToolRegistry.ts for the documented exceptions).
 */
export const AGENT_CENTRAL_ONLY_TOOL_IDS: readonly string[] = CENTRAL_ONLY_TOOLS.map(t => t.id);

/**
 * CI-140: model calls of one Agent Central answer (the shared agent loop's step limit). CI-144: 8 (was 5): building a
 * workflow reads its context and canvas, edits it, may fix a warning, then answers. CI-146: 20, the AI Agent card's
 * default (AI_AGENT_DEFAULTS.agentMaxSteps): building, running and watching a workflow took more than 8; when the limit
 * is reached the answer says so and "continue" goes on (agentCentralStepLimitMessage).
 */
export const AGENT_CENTRAL_MAX_STEPS = 40; // CI-170: was 20

/** CI-188: the step limit when Agent Central may run commands ("Files and Commands": full): writing code takes many steps. */
export const AGENT_CENTRAL_CODING_MAX_STEPS = 200;

/** The fixed tool IDs, in the order the model sees them. */
export const AGENT_CENTRAL_TOOL_IDS: readonly string[] = AGENT_CENTRAL_TOOLS.map(t => t.id);

/** Registered tools with this ID prefix are given to Agent Central even when they are not listed above. */
export const AGENT_CENTRAL_TOOL_PREFIX = 'anyagent_';

export interface IAgentCentralToolSource {
	getTool(id: string): IToolData | undefined;
	getAllToolsIncludingDisabled(): Iterable<IToolData>;
}

/**
 * The tools Agent Central gives its model right now: the listed tools that are registered (in list order), then every
 * other registered `anyagent_*` tool. A listed tool that is not registered is skipped (never an error).
 */
export function getAgentCentralToolData(source: IAgentCentralToolSource): IToolData[] {
	const result: IToolData[] = [];
	const seen = new Set<string>();
	for (const id of AGENT_CENTRAL_TOOL_IDS) {
		const tool = source.getTool(id);
		if (tool && !seen.has(tool.id)) {
			seen.add(tool.id);
			result.push(tool);
		}
	}
	const extra: IToolData[] = [];
	for (const tool of source.getAllToolsIncludingDisabled()) {
		if (tool.id.startsWith(AGENT_CENTRAL_TOOL_PREFIX) && !seen.has(tool.id)) {
			seen.add(tool.id);
			extra.push(tool);
		}
	}
	extra.sort((a, b) => a.id.localeCompare(b.id));
	return result.concat(extra);
}

/** The tool IDs of {@link getAgentCentralToolData}. */
export function getAgentCentralToolIds(source: IAgentCentralToolSource): string[] {
	return getAgentCentralToolData(source).map(t => t.id);
}

/**
 * The system prompt's line about the tools. CI-218: no list of every tool any more (it repeated the tools' own short
 * descriptions): the tool list itself has them, and anyagent_tool_help gives a tool's full guide and the tool groups
 * that were not sent.
 */
export function describeAgentCentralToolsForPrompt(): string {
	return 'YOUR TOOLS: the tool list of each request (a short line per tool). A tool whose line ends with "Full guide" has a full guide: anyagent_tool_help gives it. Only some tool groups are sent at first; anyagent_tool_help names the others and adds them when you ask. Never pretend to call a tool that is not in your list.';
}
