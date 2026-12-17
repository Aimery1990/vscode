/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-140 / CI-141: what an AI Agent card may do. CI-143: the six tool groups became fine permissions shown as a grid
 * (rows Tickets and Templates, columns Read / Create / Change / Delete / Run) plus "Add workspaces". The card stores the
 * ticked permission IDs in `agentTools` (a flat string list, e.g. ["tickets.read", "templates.read"]).
 *
 * Every Agent Central tool (centeredChat/common/agentCentralTools.ts) is in at least one permission (the tests check
 * it), except the CI-161 long-term memory tools (AGENT_CENTRAL_ONLY_TOOL_IDS): workflow cards never use memory. Only anyagent_generate_custom_module is in two (templates.create and templates.change): which one a call needs
 * depends on whether the template exists (aiAgentGuard.ts). The model is given only the tools of the ticked
 * permissions and every call is checked again before it runs. A registered tool in no permission is never given to a
 * card (Agent Central still gets it).
 *
 * There is no "Run" for templates: no AnyAgent tool runs a template (a ticket made from a template is run with
 * tickets.run), so the grid leaves that cell empty.
 */

import { DELETE_FILE_TOOL, EDIT_FILE_TOOL, LIST_FILES_TOOL, READ_FILE_TOOL, RUN_COMMAND_TOOL, SEARCH_FILES_TOOL, WRITE_FILE_TOOL } from './codingTools.js';

export type AiAgentSubject = 'tickets' | 'templates' | 'workspaces' | 'files' | 'commands';
export type AiAgentAction = 'read' | 'create' | 'change' | 'delete' | 'run' | 'add';
export type AiAgentPermissionId =
	| 'tickets.read' | 'tickets.create' | 'tickets.change' | 'tickets.delete' | 'tickets.run'
	| 'templates.read' | 'templates.create' | 'templates.change' | 'templates.delete'
	| 'workspaces.read' | 'workspaces.add'
	// CI-188: write code (files of the allowed folders, commands)
	| 'files.read' | 'files.create' | 'files.change' | 'files.delete' | 'commands.run';

export interface IAiAgentPermission {
	readonly id: AiAgentPermissionId;
	readonly subject: AiAgentSubject;
	readonly action: AiAgentAction;
	/** Plain words, e.g. "Change tickets". */
	readonly label: string;
	/** One plain sentence (the tooltip of its checkbox). */
	readonly help: string;
	readonly tools: readonly string[];
	/** The permission changes tickets, templates or workspaces (the grid marks its column). */
	readonly changes: boolean;
	/** The change scope (this ticket / and its children / whole workspace) limits its tools. */
	readonly scoped: boolean;
}

export const TEMPLATE_WRITE_TOOL = 'anyagent_generate_custom_module';

export const AI_AGENT_PERMISSIONS: readonly IAiAgentPermission[] = [
	{
		id: 'tickets.read', subject: 'tickets', action: 'read', label: 'Read tickets', changes: false, scoped: false,
		help: 'The agent can look at tickets, their history, the workspace tree, workflow canvases and workflow runs of its own workspace. It changes nothing.',
		tools: ['anyagent_get_ticket_data', 'anyagent_get_ticket_history', 'anyagent_query_workspace_tree', 'anyagent_check_ticket_relations', 'GET_TICKET', 'GET_TICKETS', 'GET_OUTPUTS', 'anyagent_get_workflow_state', 'anyagent_get_workflow', 'anyagent_get_workflow_context', 'anyagent_read_run_log']
	},
	{
		id: 'tickets.create', subject: 'tickets', action: 'create', label: 'Create tickets', changes: true, scoped: true,
		help: 'The agent can create new tickets, only inside the change scope.',
		tools: ['anyagent_create_ticket', 'CREATE_TICKETS']
	},
	{
		id: 'tickets.change', subject: 'tickets', action: 'change', label: 'Change tickets', changes: true, scoped: true,
		help: 'The agent can change ticket fields, links, attachments, table rows and workflow canvases, and move tickets, only inside the change scope.',
		tools: ['anyagent_update_ticket', 'anyagent_manage_links', 'anyagent_manage_attachments', 'anyagent_operate_ticket_table', 'anyagent_move_ticket', 'anyagent_edit_workflow']
	},
	{
		id: 'tickets.delete', subject: 'tickets', action: 'delete', label: 'Delete tickets', changes: true, scoped: true,
		help: 'The agent can remove tickets, only inside the change scope. It never removes its own ticket or a ticket above it.',
		tools: ['anyagent_delete_ticket']
	},
	{
		id: 'tickets.run', subject: 'tickets', action: 'run', label: 'Run tickets and workflows', changes: true, scoped: true,
		help: 'The agent can run tickets and workflows inside the change scope, and continue or stop the workflow runs it started. Runs can have real effects.',
		tools: ['anyagent_run_ticket', 'anyagent_execute_workflow', 'anyagent_resume_workflow_step', 'anyagent_stop_workflow']
	},
	{
		id: 'templates.read', subject: 'templates', action: 'read', label: 'Read templates', changes: false, scoped: false,
		help: 'The agent can look at templates, component types and credential names (never their values). It changes nothing.',
		tools: ['anyagent_list_custom_modules', 'GET_PRIMITIVES_CATALOG', 'anyagent_list_credentials']
	},
	{
		id: 'templates.create', subject: 'templates', action: 'create', label: 'Create templates', changes: true, scoped: false,
		help: 'The agent can create new templates in its own workspace.',
		tools: [TEMPLATE_WRITE_TOOL]
	},
	{
		id: 'templates.change', subject: 'templates', action: 'change', label: 'Change templates', changes: true, scoped: false,
		help: 'The agent can change, turn off or turn on templates of its own workspace.',
		tools: [TEMPLATE_WRITE_TOOL, 'anyagent_toggle_custom_module_status']
	},
	{
		id: 'templates.delete', subject: 'templates', action: 'delete', label: 'Delete templates', changes: true, scoped: false,
		help: 'The agent can delete templates of its own workspace.',
		tools: ['anyagent_delete_custom_module']
	},
	{
		// CI-167: without it the agent stays in its own workspace (aiAgentGuard.ts otherWorkspaceProblem)
		id: 'workspaces.read', subject: 'workspaces', action: 'read', label: 'Use other workspaces', changes: false, scoped: false,
		help: 'The agent can list all workspaces and read tickets and templates of other workspaces. Off: it only sees its own workspace. Changes always stay in its own workspace.',
		tools: ['anyagent_list_workspaces']
	},
	{
		id: 'workspaces.add', subject: 'workspaces', action: 'add', label: 'Add workspaces', changes: true, scoped: false,
		help: 'The agent can create a new workspace, or add an existing workspace folder to the Workspaces pane.',
		tools: ['anyagent_create_workspace', 'anyagent_add_existing_workspace']
	},
	// CI-188 (ANYAG-0829): files of the allowed folders ("Folders the agent may use") and commands; all off by default
	{
		id: 'files.read', subject: 'files', action: 'read', label: 'Read files', changes: false, scoped: false,
		help: 'The agent can list, read and search the files in the folders it may use. Files that likely hold secrets (.env, keys) are never read.',
		tools: [LIST_FILES_TOOL, READ_FILE_TOOL, SEARCH_FILES_TOOL]
	},
	{
		id: 'files.create', subject: 'files', action: 'create', label: 'Create files', changes: true, scoped: false,
		help: 'The agent can create new files (and folders) in the folders it may use.',
		tools: [WRITE_FILE_TOOL]
	},
	{
		id: 'files.change', subject: 'files', action: 'change', label: 'Change files', changes: true, scoped: false,
		help: 'The agent can change files that exist in the folders it may use.',
		tools: [WRITE_FILE_TOOL, EDIT_FILE_TOOL]
	},
	{
		id: 'files.delete', subject: 'files', action: 'delete', label: 'Delete files', changes: true, scoped: false,
		help: 'The agent can delete files and empty folders in the folders it may use.',
		tools: [DELETE_FILE_TOOL]
	},
	{
		id: 'commands.run', subject: 'commands', action: 'run', label: 'Run commands', changes: true, scoped: false,
		help: 'The agent can run command lines (build, tests, git ...) in the folders it may use. Commands run with your own permissions on this computer.',
		tools: [RUN_COMMAND_TOOL]
	}
];

export const AI_AGENT_PERMISSION_IDS: readonly AiAgentPermissionId[] = AI_AGENT_PERMISSIONS.map(p => p.id);

/**
 * CI-171 (ANYAG-0753): a new AI Agent card may read tickets and templates, create tickets and run tickets and workflows.
 * A card that stores no agentTools gets this default too (the user's decision: it widens what such older cards may do).
 */
export const DEFAULT_AI_AGENT_PERMISSIONS: readonly AiAgentPermissionId[] = ['tickets.read', 'tickets.create', 'tickets.run', 'templates.read'];

/** The grid of the settings: rows and columns (a cell without a permission stays empty). */
export const AI_AGENT_GRID_ROWS: readonly { readonly subject: AiAgentSubject; readonly label: string }[] = [
	{ subject: 'tickets', label: 'Tickets' },
	{ subject: 'templates', label: 'Templates' },
	// CI-188
	{ subject: 'files', label: 'Files' },
	{ subject: 'commands', label: 'Commands' }
];

/** CI-188: the permissions that let the agent write code (files, commands): they raise the limits (aiAgentLimitsFor). */
export const CODING_PERMISSIONS: readonly AiAgentPermissionId[] = ['files.read', 'files.create', 'files.change', 'files.delete', 'commands.run'];

export function hasCodingPermission(permissions: readonly string[]): boolean {
	return CODING_PERMISSIONS.some(p => permissions.includes(p));
}
export const AI_AGENT_GRID_COLUMNS: readonly { readonly action: AiAgentAction; readonly label: string; readonly changes: boolean }[] = [
	{ action: 'read', label: 'Read', changes: false },
	{ action: 'create', label: 'Create', changes: true },
	{ action: 'change', label: 'Change', changes: true },
	{ action: 'delete', label: 'Delete', changes: true },
	{ action: 'run', label: 'Run', changes: true }
];

export function permissionAt(subject: AiAgentSubject, action: AiAgentAction): IAiAgentPermission | undefined {
	return AI_AGENT_PERMISSIONS.find(p => p.subject === subject && p.action === action);
}

export function permissionById(id: string): IAiAgentPermission | undefined {
	return AI_AGENT_PERMISSIONS.find(p => p.id === id);
}

/** The permissions a tool belongs to (empty: no AI Agent card can use it). */
export function permissionsOfTool(toolId: string): IAiAgentPermission[] {
	return AI_AGENT_PERMISSIONS.filter(p => p.tools.includes(toolId));
}

/** The permission IDs of `value` that exist, in grid order (others are dropped; aiAgentConfigProblems reports them). */
export function normalizePermissions(value: unknown): AiAgentPermissionId[] {
	const list = Array.isArray(value) ? value : (typeof value === 'string' && value.trim() ? value.split(',') : []);
	const wanted = new Set(list.map(raw => String(raw ?? '').trim().toLowerCase()));
	return AI_AGENT_PERMISSION_IDS.filter(id => wanted.has(id));
}

/** The tool IDs a card with these permissions may be given (a call may still be refused by aiAgentGuard.ts). */
export function allowedToolIds(permissions: readonly AiAgentPermissionId[]): Set<string> {
	const ids = new Set<string>();
	for (const p of AI_AGENT_PERMISSIONS) {
		if (permissions.includes(p.id)) {
			p.tools.forEach(t => ids.add(t));
		}
	}
	return ids;
}

/** Whether any ticked permission changes things (a workflow node with it is never retried automatically). */
export function permissionsChangeThings(permissions: readonly AiAgentPermissionId[]): boolean {
	return AI_AGENT_PERMISSIONS.some(p => p.changes && permissions.includes(p.id));
}

/** Whether a tool changes templates (it acts on the agent's own workspace only). */
export function isTemplateChangeTool(toolId: string): boolean {
	return permissionsOfTool(toolId).some(p => p.subject === 'templates' && p.changes);
}

/** One line for the collapsed tool choice, e.g. "Tickets: read, create · Templates: read · Add workspaces". */
export function summarizePermissions(permissions: readonly AiAgentPermissionId[]): string {
	const parts: string[] = [];
	for (const row of AI_AGENT_GRID_ROWS) {
		const actions = AI_AGENT_GRID_COLUMNS.filter(c => { const p = permissionAt(row.subject, c.action); return !!p && permissions.includes(p.id); }).map(c => c.label.toLowerCase());
		if (actions.length > 0) {
			parts.push(`${row.label}: ${actions.join(', ')}`);
		}
	}
	if (permissions.includes('workspaces.read')) {
		parts.push('Use other workspaces');
	}
	if (permissions.includes('workspaces.add')) {
		parts.push('Add workspaces');
	}
	return parts.length > 0 ? parts.join(' · ') : 'No tools: the agent answers from the goal and the cards only';
}

/** The text the model gets (and the step shows) for a call to a tool that is not allowed on this card. */
export function notAllowedToolText(toolId: string): string {
	const perms = permissionsOfTool(toolId);
	if (perms.length === 0) {
		return `Not run: ${toolId} is not allowed for this AI Agent (no AI Agent card can use it).`;
	}
	return `Not run: ${toolId} is not allowed for this AI Agent (${perms.map(p => `"${p.label}"`).join(' or ')} is not ticked on the card).`;
}
