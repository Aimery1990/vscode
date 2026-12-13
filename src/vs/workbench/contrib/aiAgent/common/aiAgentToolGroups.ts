/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-140: the tool groups of the AI Agent card. Every Agent Central tool (centeredChat/common/agentCentralTools.ts)
 * is in exactly one group (aiAgentToolGroups.test.ts checks it). A card may use only the tools of the groups ticked on
 * it: the model is given only those tools and every call is checked again before it runs. A registered tool that is in
 * no group is never given to a card (Agent Central still gets it).
 *
 * CI-141: all six groups are available (unticked by default except `read`). Ticked = the agent acts without asking;
 * unticked = the tools are not given to the model and refused if called. `scoped` groups act only inside the card's change
 * scope; templates and workspaces are not tickets, so the change scope does not limit them (see aiAgentGuard.ts).
 */

export type AiAgentToolGroupId = 'read' | 'edit_tickets' | 'delete_tickets' | 'edit_templates' | 'run' | 'workspaces';

export interface IAiAgentToolGroup {
	readonly id: AiAgentToolGroupId;
	/** The checkbox text on the card. */
	readonly label: string;
	/** One plain sentence under the checkbox. */
	readonly help: string;
	readonly tools: readonly string[];
	/** The group's tools change tickets, templates or workspaces (the card marks it "changes things"). */
	readonly changes: boolean;
	/** False: not offered yet (the settings check refuses it). CI-141: every group is available. */
	readonly available: boolean;
	/** CI-141: the change scope (this ticket / and its children / whole workspace) limits the group's tools. */
	readonly scoped: boolean;
}

export const AI_AGENT_TOOL_GROUPS: readonly IAiAgentToolGroup[] = [
	{
		id: 'read', label: 'Read tickets and templates', changes: false, available: true, scoped: false,
		help: 'Look at tickets, their history, the workspace tree, templates and component types. Changes nothing.',
		tools: ['anyagent_list_workspaces', 'anyagent_get_ticket_data', 'anyagent_get_ticket_history', 'anyagent_query_workspace_tree', 'anyagent_check_ticket_relations', 'anyagent_list_custom_modules', 'anyagent_list_credentials', 'GET_TICKET', 'GET_TICKETS', 'GET_OUTPUTS', 'GET_PRIMITIVES_CATALOG', 'anyagent_get_workflow_state']
	},
	{
		id: 'edit_tickets', label: 'Create and change tickets', changes: true, available: true, scoped: true,
		help: 'Create tickets, change their fields, links, attachments and table rows, move tickets. Only inside the change scope below.',
		tools: ['anyagent_create_ticket', 'anyagent_update_ticket', 'anyagent_manage_links', 'anyagent_manage_attachments', 'anyagent_operate_ticket_table', 'anyagent_move_ticket', 'CREATE_TICKETS']
	},
	{
		id: 'delete_tickets', label: 'Delete tickets', changes: true, available: true, scoped: true,
		help: 'Remove tickets (they get the Removed status, or go to the Trash). Only inside the change scope below; never its own ticket or a ticket above it.',
		tools: ['anyagent_delete_ticket']
	},
	{
		id: 'edit_templates', label: 'Change templates', changes: true, available: true, scoped: false,
		help: 'Create, change, turn off or delete templates of its own workspace. Not limited by the change scope: templates are not tickets.',
		tools: ['anyagent_generate_custom_module', 'anyagent_toggle_custom_module_status', 'anyagent_delete_custom_module']
	},
	{
		id: 'run', label: 'Run tickets and workflows', changes: true, available: true, scoped: true,
		help: 'Run tickets and workflows inside the change scope, and continue or stop the workflow runs it started. Runs may have real effects. Never its own ticket or a ticket that is running it; at most 2 AI Agents inside each other.',
		tools: ['anyagent_run_ticket', 'anyagent_execute_workflow', 'anyagent_resume_workflow_step', 'anyagent_stop_workflow']
	},
	{
		id: 'workspaces', label: 'Add workspaces', changes: true, available: true, scoped: false,
		help: 'Create a new workspace or add an existing workspace folder to the Workspaces pane. Not limited by the change scope.',
		tools: ['anyagent_create_workspace', 'anyagent_add_existing_workspace']
	}
];

export const DEFAULT_AI_AGENT_TOOL_GROUPS: readonly AiAgentToolGroupId[] = ['read'];

/** The group a tool belongs to, or undefined. */
export function toolGroupOf(toolId: string): IAiAgentToolGroup | undefined {
	return AI_AGENT_TOOL_GROUPS.find(g => g.tools.includes(toolId));
}

/** The group IDs of `value` that exist (others are dropped). */
export function normalizeToolGroups(value: unknown): AiAgentToolGroupId[] {
	const list = Array.isArray(value) ? value : (typeof value === 'string' && value.trim() ? value.split(',') : []);
	const out: AiAgentToolGroupId[] = [];
	for (const raw of list) {
		const id = String(raw ?? '').trim().toLowerCase();
		const group = AI_AGENT_TOOL_GROUPS.find(g => g.id === id);
		if (group && !out.includes(group.id)) {
			out.push(group.id);
		}
	}
	return out;
}

/** The tool IDs a card with these groups may call (only available groups count). */
export function allowedToolIds(groups: readonly AiAgentToolGroupId[]): Set<string> {
	const ids = new Set<string>();
	for (const g of AI_AGENT_TOOL_GROUPS) {
		if (g.available && groups.includes(g.id)) {
			g.tools.forEach(t => ids.add(t));
		}
	}
	return ids;
}

/** Whether any ticked group changes things (a workflow node with it is never retried automatically). */
export function toolGroupsChangeThings(groups: readonly AiAgentToolGroupId[]): boolean {
	return AI_AGENT_TOOL_GROUPS.some(g => g.changes && groups.includes(g.id));
}

/** The text the model gets (and the step shows) for a call to a tool that is not allowed on this card. */
export function notAllowedToolText(toolId: string): string {
	const group = toolGroupOf(toolId);
	if (!group) {
		return `Not run: ${toolId} is not allowed for this AI Agent (it is in no tool group an AI Agent card can use).`;
	}
	if (!group.available) {
		return `Not run: ${toolId} is not allowed for this AI Agent ("${group.label}" is not available for AI Agent cards yet).`;
	}
	return `Not run: ${toolId} is not allowed for this AI Agent (the tool group "${group.label}" is not ticked on the card).`;
}
