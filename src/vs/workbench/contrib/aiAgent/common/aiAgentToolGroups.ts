/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-140 / CI-141: what an AI Agent card may do. CI-143: the six tool groups became fine permissions shown as a grid
 * (rows Tickets and Templates, columns Read / Create / Change / Delete / Run) plus "Add workspaces". The card stores the
 * ticked permission IDs in `agentTools` (a flat string list, e.g. ["tickets.read", "templates.read"]).
 *
 * CI-189: the tools of each permission come from the one tool list (agentToolRegistry.ts), which Agent Central uses
 * too: the card and Central have the same tools; the card is limited by the permissions ticked on its grid. A tool may
 * be in two permissions (anyagent_generate_custom_module: create or change a template, decided by whether it exists;
 * anyagent_write_file: create or change a file; the component catalog: Read templates or Run components). The model is
 * given only the tools of the ticked permissions and every call is checked again before it runs.
 *
 * There is no "Run" for templates: no AnyAgent tool runs a template (a ticket made from a template is run with
 * tickets.run), so the grid leaves that cell empty.
 */

import { AGENT_TOOLS } from './agentToolRegistry.js';

export type AiAgentSubject = 'tickets' | 'templates' | 'workspaces' | 'files' | 'commands' | 'memory' | 'components' | 'ssh' | 'web' | 'mcp' | 'pages';
export type AiAgentAction = 'read' | 'create' | 'change' | 'delete' | 'run' | 'add';
export type AiAgentPermissionId =
	| 'tickets.read' | 'tickets.create' | 'tickets.change' | 'tickets.delete' | 'tickets.run'
	| 'templates.read' | 'templates.create' | 'templates.change' | 'templates.delete'
	| 'workspaces.read' | 'workspaces.add'
	// CI-188: write code (files of the allowed folders, commands)
	| 'files.read' | 'files.create' | 'files.change' | 'files.delete' | 'commands.run'
	// CI-189: the same abilities as Agent Central: memory, components as tools, SSH, web requests
	| 'memory.read' | 'memory.change' | 'components.run' | 'ssh.run' | 'web.request'
	// CI-310: the tools of the MCP servers the user added (mcpTools.ts)
	| 'mcp.use'
	// CI-322: a web page that is open in AnyAgent (webPages.ts)
	| 'web.use';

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

const PERMISSION_DEFS: readonly Omit<IAiAgentPermission, 'tools'>[] = [
	{
		id: 'tickets.read', subject: 'tickets', action: 'read', label: 'Read tickets', changes: false, scoped: false,
		help: 'The agent can look at tickets, their history, the workspace tree, workflow canvases and workflow runs of its own workspace. It changes nothing.'
	},
	{
		id: 'tickets.create', subject: 'tickets', action: 'create', label: 'Create tickets', changes: true, scoped: true,
		help: 'The agent can create new tickets, only inside the change scope.'
	},
	{
		id: 'tickets.change', subject: 'tickets', action: 'change', label: 'Change tickets', changes: true, scoped: true,
		help: 'The agent can change ticket fields, links, attachments, table rows and workflow canvases, and move tickets, only inside the change scope.'
	},
	{
		id: 'tickets.delete', subject: 'tickets', action: 'delete', label: 'Delete tickets', changes: true, scoped: true,
		help: 'The agent can remove tickets, only inside the change scope. It never removes its own ticket or a ticket above it.'
	},
	{
		id: 'tickets.run', subject: 'tickets', action: 'run', label: 'Run tickets and workflows', changes: true, scoped: true,
		help: 'The agent can run tickets and workflows inside the change scope, and continue or stop the workflow runs it started. Runs can have real effects.'
	},
	{
		id: 'templates.read', subject: 'templates', action: 'read', label: 'Read templates', changes: false, scoped: false,
		help: 'The agent can look at templates, component types and credential names (never their values). It changes nothing.'
	},
	{
		id: 'templates.create', subject: 'templates', action: 'create', label: 'Create templates', changes: true, scoped: false,
		help: 'The agent can create new templates in its own workspace.'
	},
	{
		id: 'templates.change', subject: 'templates', action: 'change', label: 'Change templates', changes: true, scoped: false,
		help: 'The agent can change, turn off or turn on templates of its own workspace.'
	},
	{
		id: 'templates.delete', subject: 'templates', action: 'delete', label: 'Delete templates', changes: true, scoped: false,
		help: 'The agent can delete templates of its own workspace.'
	},
	{
		// CI-167: without it the agent stays in its own workspace (aiAgentGuard.ts otherWorkspaceProblem)
		id: 'workspaces.read', subject: 'workspaces', action: 'read', label: 'Use other workspaces', changes: false, scoped: false,
		help: 'The agent can list all workspaces and read tickets and templates of other workspaces. Off: it only sees its own workspace. Changes always stay in its own workspace.'
	},
	{
		id: 'workspaces.add', subject: 'workspaces', action: 'add', label: 'Add workspaces', changes: true, scoped: false,
		help: 'The agent can create a new workspace, or add an existing workspace folder to the Workspaces pane.'
	},
	// CI-188 (ANYAG-0829): files of the allowed folders ("Folders the agent may use") and commands; CI-202: Read files on by default, the rest off
	{
		id: 'files.read', subject: 'files', action: 'read', label: 'Read files', changes: false, scoped: false,
		help: 'The agent can list, read and search the files in the folders it may use and in the workspace of its ticket. Files that likely hold secrets (.env, keys) are never read.'
	},
	{
		id: 'files.create', subject: 'files', action: 'create', label: 'Create files', changes: true, scoped: false,
		help: 'The agent can create new files (and folders) in the folders it may use.'
	},
	{
		id: 'files.change', subject: 'files', action: 'change', label: 'Change files', changes: true, scoped: false,
		help: 'The agent can change files that exist in the folders it may use.'
	},
	{
		id: 'files.delete', subject: 'files', action: 'delete', label: 'Delete files', changes: true, scoped: false,
		help: 'The agent can delete files and empty folders in the folders it may use.'
	},
	{
		id: 'commands.run', subject: 'commands', action: 'run', label: 'Run commands', changes: true, scoped: false,
		help: 'The agent can run command lines (build, tests, git ...) in the folders it may use. Commands run with your own permissions on this computer. Not needed to read files (that is Read files).'
	},
	// CI-189 (ANYAG-0837): what only Agent Central could do before; off by default except Read memory (CI-197)
	{
		id: 'memory.read', subject: 'memory', action: 'read', label: 'Read memory', changes: false, scoped: false,
		help: 'The agent gets the list of your saved memories and this workspace\'s in its instructions, can read any of them in full, and can search your earlier Agent Central chats. Not ticked: no memory at all.'
	},
	{
		id: 'memory.change', subject: 'memory', action: 'change', label: 'Change memory', changes: true, scoped: false,
		help: 'The agent can add, change or delete long-term memories. Passwords, keys and tokens are refused.'
	},
	{
		id: 'components.run', subject: 'components', action: 'run', label: 'Run components', changes: true, scoped: false,
		help: 'The agent can run one component (card) directly, without a ticket: AI Prompt, HTTP GET, Get Tickets ... Shell, Python and Git also need "Run commands"; SSH needs "Remote computers (SSH)"; Browser and HTTP requests that send data need "Web requests".'
	},
	{
		id: 'ssh.run', subject: 'ssh', action: 'run', label: 'Remote computers (SSH)', changes: true, scoped: false,
		help: 'The agent can run SSH components: commands on other computers, with the logins of the credentials you name.'
	},
	{
		id: 'web.request', subject: 'web', action: 'run', label: 'Web requests', changes: true, scoped: false,
		help: 'The agent can run Browser components and HTTP requests that send data (POST, PUT, PATCH, DELETE), which can change things on web servers.'
	},
	// CI-310: its tools are not in the tool list (they come from the servers); only a person ticks it
	{
		id: 'mcp.use', subject: 'mcp', action: 'run', label: 'Use MCP tools', changes: true, scoped: false,
		help: 'The agent can use the tools of the MCP servers you added in Settings. A tool that only reads runs at once; every other tool asks you first.'
	},
	// CI-322: like MCP: its tools are not in the tool list, only a person ticks it
	{
		id: 'web.use', subject: 'pages', action: 'run', label: 'Use web pages', changes: true, scoped: false,
		help: 'The agent can open a web page in a tab of AnyAgent and read, click and type there. It asks you every time before it pays, orders, sends, publishes, deletes or changes an account. Passwords and card numbers are typed only by you.'
	}
];

/** CI-189: every permission with its tools, taken from the one tool list (agentToolRegistry.ts). */
export const AI_AGENT_PERMISSIONS: readonly IAiAgentPermission[] = PERMISSION_DEFS.map(p => ({ ...p, tools: AGENT_TOOLS.filter(t => t.permissions.includes(p.id)).map(t => t.id) }));

export const AI_AGENT_PERMISSION_IDS: readonly AiAgentPermissionId[] = AI_AGENT_PERMISSIONS.map(p => p.id);

/** CI-310, CI-322: only a person ticks these: the AI is not told about them and cannot set them on a card. */
export const PERSON_ONLY_PERMISSIONS: readonly AiAgentPermissionId[] = ['mcp.use', 'web.use'];

/** The permissions the AI is told about and may set on a card. */
export const PERMISSION_IDS_FOR_AI: readonly AiAgentPermissionId[] = AI_AGENT_PERMISSION_IDS.filter(id => !PERSON_ONLY_PERMISSIONS.includes(id));

/**
 * CI-171 (ANYAG-0753): a new AI Agent card may read tickets and templates, create tickets and run tickets and workflows.
 * A card that stores no agentTools gets this default too (the user's decision: it widens what such older cards may do).
 * CI-197 (ANYAG-0860): and read memory (the one memory control of the card; the old "Use workspace memory" switch was on
 * by default). Change memory stays off.
 * CI-202 (ANYAG-0873): and read files (list, read, search in "Folders the agent may use"; secret files never).
 */
export const DEFAULT_AI_AGENT_PERMISSIONS: readonly AiAgentPermissionId[] = ['tickets.read', 'tickets.create', 'tickets.run', 'templates.read', 'files.read', 'memory.read'];

/** The grid of the settings: rows and columns (a cell without a permission stays empty). */
export const AI_AGENT_GRID_ROWS: readonly { readonly subject: AiAgentSubject; readonly label: string }[] = [
	{ subject: 'tickets', label: 'Tickets' },
	{ subject: 'templates', label: 'Templates' },
	// CI-188
	{ subject: 'files', label: 'Files' },
	{ subject: 'commands', label: 'Commands' },
	// CI-189
	{ subject: 'memory', label: 'Memory' },
	{ subject: 'components', label: 'Components' },
	{ subject: 'ssh', label: 'Remote computers (SSH)' },
	{ subject: 'web', label: 'Web requests' },
	// CI-310
	{ subject: 'mcp', label: 'MCP tools' },
	// CI-322
	{ subject: 'pages', label: 'Web pages' }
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
	// CI-192: a tool that needs a second permission too (project notes: Change memory and Read files)
	for (const t of AGENT_TOOLS) {
		if (t.alsoNeeds && ids.has(t.id) && !t.alsoNeeds.every(p => permissions.includes(p))) {
			ids.delete(t.id);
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
