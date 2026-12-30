/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IMcpServerLaunch, IMcpServerTool } from '../../../../platform/anyagentMcpServer/common/anyagentMcpServer.js';
import { slimAgentTool, TOOL_HELP_TOOL, toolHelpTool } from '../../aiAgent/common/toolSlim.js';
import { CAN_ASK_USER, USER_APPROVAL_PARAM } from '../../aiAgent/common/toolApproval.js';
import { USER_WORDS_PARAM } from '../../aiAgent/common/userSaid.js';
import { IAgentLoopTool } from '../../aiAgent/common/agentLoop.js';
import { IToolData } from '../../chat/common/tools/languageModelToolsService.js';

/** The setting: what AI apps outside AnyAgent may do. */
export const MCP_SERVER_ACCESS_SETTING = 'anyagent.otherAiApps.access';
export const MCP_SERVER_ACCESS = ['off', 'read', 'create'] as const;
export type McpServerAccess = typeof MCP_SERVER_ACCESS[number];

export function readAccess(value: unknown): McpServerAccess {
	return MCP_SERVER_ACCESS.find(a => a === value) ?? 'off';
}

/**
 * CI-312, step 1. Every tool is named here with what it needs: a new AnyAgent tool is never given to other AI apps by
 * itself. Not here on purpose: files and commands (AI apps have their own), credentials, memory and earlier chats.
 */
const TOOLS: readonly { readonly id: string; readonly title: string; readonly needs: 'read' | 'create' }[] = [
	{ id: 'anyagent_list_workspaces', title: 'List workspaces', needs: 'read' },
	{ id: 'anyagent_query_workspace_tree', title: 'Find tickets', needs: 'read' },
	{ id: 'anyagent_get_ticket_data', title: 'Read a ticket', needs: 'read' },
	{ id: 'anyagent_get_ticket_history', title: 'Read the change history of a ticket', needs: 'read' },
	{ id: 'anyagent_check_ticket_relations', title: 'Check the links between tickets', needs: 'read' },
	{ id: 'anyagent_list_custom_modules', title: 'List templates', needs: 'read' },
	{ id: 'anyagent_list_components', title: 'List components', needs: 'read' },
	{ id: 'anyagent_get_component_spec', title: 'Read what a component does', needs: 'read' },
	{ id: 'anyagent_get_workflow', title: 'Read a workflow', needs: 'read' },
	{ id: 'anyagent_get_workflow_state', title: 'See how a workflow run is going', needs: 'read' },
	{ id: 'anyagent_read_run_log', title: 'Read earlier runs', needs: 'read' },
	{ id: 'anyagent_create_ticket', title: 'Create a ticket', needs: 'create' },
];

/** Not in this step: files of the computer in a new ticket (the folders the user allows are not asked for here). */
const LEFT_OUT_ARGS: Readonly<Record<string, readonly string[]>> = { anyagent_create_ticket: ['attachments', 'attachment_card'] };
/** What AnyAgent itself adds to a call to say what the user wrote or allowed. Another program can never say so. */
const OUR_OWN_ARGS: readonly string[] = [USER_WORDS_PARAM, USER_APPROVAL_PARAM, CAN_ASK_USER];

export function mayUse(tool: string, access: McpServerAccess): boolean {
	const needs = TOOLS.find(t => t.id === tool)?.needs;
	return needs === 'read' ? access !== 'off' : needs === 'create' && access === 'create';
}

/** The tools for `access`, as the AI's own tool loop has them: a short line each, and the full guide on demand. */
export function toolPool(access: McpServerAccess, getTool: (id: string) => IToolData | undefined): IAgentLoopTool[] {
	return TOOLS.filter(t => mayUse(t.id, access)).flatMap(({ id }) => {
		const tool = getTool(id);
		return tool ? [slimAgentTool({ ...tool, inputSchema: withoutArgs(tool.inputSchema, LEFT_OUT_ARGS[id]) })] : [];
	});
}

export function toMcpTools(pool: readonly IAgentLoopTool[]): IMcpServerTool[] {
	return [...pool, ...(pool.length ? [toolHelpTool([])] : [])].map(t => {
		const own = TOOLS.find(x => x.id === t.name);
		return {
			name: t.name, description: t.description, inputSchema: { type: 'object', ...t.inputSchema },
			annotations: { title: own?.title ?? 'Read the full guide of a tool', readOnlyHint: t.name === TOOL_HELP_TOOL || own?.needs === 'read', destructiveHint: false }
		};
	});
}

function withoutArgs(schema: object | undefined, names: readonly string[] | undefined): object | undefined {
	const properties = (schema as { properties?: Record<string, unknown> } | undefined)?.properties;
	return properties && names ? { ...schema, properties: Object.fromEntries(Object.entries(properties).filter(([k]) => !names.includes(k))) } : schema;
}

/** The arguments as they may reach the tool, or why it is not run. */
export function checkedArgs(tool: string, args: Readonly<Record<string, unknown>>): { readonly args: Record<string, unknown> } | { readonly refused: string } {
	const left = (LEFT_OUT_ARGS[tool] ?? []).filter(k => args[k] !== undefined);
	if (left.length) {
		return { refused: `Not run: ${left.join(' and ')} cannot be used from another AI app. Leave it out; the user can add files in AnyAgent.` };
	}
	return { args: Object.fromEntries(Object.entries(args).filter(([k]) => !OUR_OWN_ARGS.includes(k))) };
}

// ---- What the user copies into an AI app ------------------------------------------------------------------------

const quoted = (text: string, isWindows: boolean) => isWindows ? `"${text}"` : /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll('\'', `'\\''`)}'`;

/** One line for a terminal. */
export function claudeCommand(launch: IMcpServerLaunch, isWindows: boolean): string {
	const env = Object.entries(launch.env).map(([k, v]) => `-e ${k}=${v}`).join(' ');
	return `claude mcp add --scope user anyagent ${env} -- ${[launch.command, ...launch.args].map(a => quoted(a, isWindows)).join(' ')}`;
}

/** The lines for ~/.codex/config.toml, which the Codex plugin and the Codex command share. (JSON strings are valid TOML strings.) */
export function codexToml(launch: IMcpServerLaunch): string {
	return [
		'[mcp_servers.anyagent]',
		`command = ${JSON.stringify(launch.command)}`,
		`args = [${launch.args.map(a => JSON.stringify(a)).join(', ')}]`,
		`env = { ${Object.entries(launch.env).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(', ')} }`,
		''
	].join('\n');
}

/** What most other AI apps take (Gemini, Cline, Kilo Code, Cursor, ...). */
export function mcpJson(launch: IMcpServerLaunch): string {
	return JSON.stringify({ mcpServers: { anyagent: { command: launch.command, args: launch.args, env: launch.env } } }, undefined, 2);
}
