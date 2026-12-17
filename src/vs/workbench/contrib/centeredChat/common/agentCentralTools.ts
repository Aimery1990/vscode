/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IToolData } from '../../chat/common/tools/languageModelToolsService.js';
import { CODING_TOOL_DEFS, isCodingTool } from '../../aiAgent/common/codingTools.js';

/**
 * CI-136: the ONE list of tools Agent Central gives its model (the same for Anthropic, OpenAI and Gemini). Whatever
 * AnyAgent has an AI tool for, Agent Central can call it. `use` is the plain-words line the system prompt shows for
 * each tool, so the model knows when to pick it.
 *
 * Besides this list, every other registered tool whose ID starts with `anyagent_` is given too (so a new AnyAgent tool
 * is picked up without editing this file). A listed tool that is not registered in this build is simply left out.
 */
export const AGENT_CENTRAL_TOOLS: readonly { readonly id: string; readonly use: string }[] = [
	// Workspaces
	{ id: 'anyagent_list_workspaces', use: 'List the workspaces in the user\'s Workspaces pane with name, code, workspace_id and folder path.' },
	{ id: 'anyagent_create_workspace', use: 'Create a new workspace (name, parent folder, optional code and description); it appears in the Workspaces pane right away. Then create its tickets with anyagent_create_ticket.' },
	{ id: 'anyagent_add_existing_workspace', use: 'Add a workspace folder that already exists on disk to the Workspaces pane (its files are not changed); returns the outcome and the reason when refused.' },
	// Tickets
	{ id: 'anyagent_get_ticket_data', use: 'Query current ticket values, metadata, field types, allowed workspace statuses, its parent (parent_ticket_path / parent_ticket_id) and its direct children sub-tickets; parent and children come from the folders (nothing stores them).' },
	{ id: 'anyagent_get_ticket_history', use: 'Read the automatically recorded field change history of a ticket (who changed which field when, old -> new). Use it to learn what the user or a workflow changed since you last worked on the ticket.' },
	{ id: 'anyagent_query_workspace_tree', use: 'Explore and search the hierarchical ticket/job tree of a workspace on-demand, optionally only below one ticket (parent_ticket_id: the ticket whose folder is searched) and with a keyword query.' },
	{ id: 'anyagent_create_ticket', use: 'Create a new ticket (job, task, note, resume, workflow, custom types) inside a parent ticket: parent_ticket is the ID or Ticket Path of the ticket to create under, or \'/\' for the workspace root.' },
	{ id: 'anyagent_update_ticket', use: 'Update standard attributes (/Title, /Status, /Description, /Custom/...), or custom card items. independent_from_parent: true marks a ticket (e.g. a test fixture) as not counting toward its parent\'s completion. run_after_dependencies / run_after_children (true / false) turn on or off "Run this ticket after the tickets above finish" / "Run this ticket after its children finish".' },
	{ id: 'anyagent_delete_ticket', use: 'Mark a ticket and its sub-tickets as Removed (or move them to the OS Trash) after marking their entries in Link To / Linked By / Depends On of the other tickets (in any workspace) \' (Invalid)\' (kept, not removed; an invalid entry is no relation).' },
	{ id: 'anyagent_move_ticket', use: 'Move a ticket (with its child tickets) under another ticket of the same workspace or to the workspace root; a ticket\'s parent is the folder that contains it.' },
	{ id: 'anyagent_manage_links', use: 'Add, remove, or set Link To (both sides kept consistent) or Depends On of existing tickets (supports 1-to-N, N-to-1, N-to-M); a target may be a ticket of another workspace (named by its ID); missing or Removed targets are refused, and so are entries that would make tickets wait for each other (a Depends On loop, or a child depending on a parent that runs after its children) or make two tickets link to each other. Depends On never changes a status; with run_after_dependencies on (the default) the ticket runs by itself once every ticket it depends on has passed (run_after_dependencies: false turns that off).' },
	{ id: 'anyagent_check_ticket_relations', use: 'Read-only check of a workspace: Link To / Linked By / Depends On naming missing or Removed tickets, one-sided links, missing or wrong Ticket Paths, tickets that wait for each other (dependency_cycle), two tickets linking to each other (mutual_link) (entries marked \' (Invalid)\' are not reported).' },
	{ id: 'anyagent_run_ticket', use: 'Run one ticket exactly like its Run button (same last run record, same Check judging, same "After a run" status change). Only when the user asks to run it; returns success, the failed step and reason, each Check, the ignored failures and each step\'s output; a step with status "skipped" (reason "disabled") did NOT run, so never say it ran or executed normally. include_children: true runs its descendant tickets first (deepest first), then the ticket, and returns each one\'s outcome (succeeded / failed / waiting; for a ticket with Check cards also its Check result) and the ticket\'s final Status. only_card: \'<card title>\' runs just that card (e.g. an AI Agent card): no Check judging, no Status change; returns the card\'s output (AI Agent: stopReason, steps, tools used).' },
	{ id: 'anyagent_operate_ticket_table', use: 'Read or change the rows of a Data Table card of a ticket (get the table, set / insert / update / delete rows, run a SQL query on its database). Use it for anything about Data Table rows; anyagent_update_ticket does not edit table rows one by one.' },
	{ id: 'anyagent_manage_attachments', use: 'Put files into a ticket\'s Attachment card, list them, or remove them. Use it for anything about a ticket\'s attached files.' },
	// Templates and credentials
	{ id: 'anyagent_list_custom_modules', use: 'List existing custom modules (ticket templates), the Base Primitives catalog, and reusable classes as a short list (id, name, scope, number of cards, short Type Definition); pass module_id for one template in full (field_id for one card), primitive_type for one base primitive.' },
	{ id: 'anyagent_generate_custom_module', use: 'Create a new Custom Module (ticket template) or change an existing one: Type Definition, Type Prompt, statuses and cards composed from Base Primitives and Reusable Classes. A new template gets an Inputs card and an Output card (added when missing) unless you give no_inputs_reason / no_output_reason.' },
	{ id: 'anyagent_toggle_custom_module_status', use: 'Disable (deactivate) or re-enable an existing custom module so it hides or shows in ticket type options.' },
	{ id: 'anyagent_delete_custom_module', use: 'Permanently delete a custom module\'s template file from one scope (the global template, or one workspace\'s own copy).' },
	{ id: 'anyagent_list_credentials', use: 'List the user\'s credentials (Settings → Credentials) by Title and item name only, with the {{credential:Title/item}} reference to put into secret component settings. You can never read credential values.' },
	// Workflow canvases (CI-144): read what is around a workflow, read its canvas, build or change it
	{ id: 'anyagent_get_workflow_context', use: 'Before you plan or build a workflow: its folder\'s files (names, sizes, short previews; secret files by name only), the tickets around it, its Sub-Workflows with inputs / outputs, the card types a node can hold and the credential NAMES.' },
	{ id: 'anyagent_get_workflow', use: 'Read a workflow (or Sub-Workflow) canvas: nodes with title, shape, description, position, cards and variables; links with conditions; the Start node; whether it is locked; its problems (warnings); and ticket_templates: the templates its Create Tickets cards use, with the Inputs each one misses (fix them with the call in ticket_templates_hint).' },
	{ id: 'anyagent_edit_workflow', use: 'Build or change a workflow canvas with a list of operations, all or nothing: add / update / remove nodes, links, link conditions and cards; on a selection: resize, move, colour, align, distribute, lay out, split, merge, insert between, remove keeping the flow, duplicate, move / copy cards, reconnect / reverse links, add a loop or a branch. New nodes take your own ids so one call can add and link them; nodes without a position are laid out top to bottom. Refused on a locked canvas. Returns warnings (unreachable nodes, dead ends, loops without an exit, ...).' },
	// Workflow runs (they need no running workflow: you start, watch, continue or stop one yourself)
	{ id: 'anyagent_execute_workflow', use: 'Start a run of a flowchart workflow (workflow_uri = its absolute folder path or file:// URI). It returns right away with a runId; it does not wait for the end.' },
	{ id: 'anyagent_get_workflow_state', use: 'See how a workflow run is going: status, current node, recent log lines and variables (by run_id, or the latest run of a workflow_uri).' },
	{ id: 'anyagent_resume_workflow_step', use: 'Continue a workflow run that is paused (step mode), or press a button of an Action Buttons card the run waits at (user_input {"label": "<button>"} plus a reason). Pressing works only when the card\'s "Let the AI press these buttons" is on (the user\'s choice, default off); otherwise it is refused and you ask the user to click.' },
	{ id: 'anyagent_stop_workflow', use: 'Stop a running, paused or daemon workflow run.' },
	// CI-178: earlier runs and full run logs (read only)
	{ id: 'anyagent_read_run_log', use: 'List the runs of a ticket or workflow, or read one run\'s full log (only errors, one node, text; paged).' },
	// The Python built-ins, also callable as tools (they need no running workflow; they take workspace_uri = an absolute folder path, not a workspace code)
	{ id: 'CREATE_TICKETS', use: 'Create one ticket from a template at a folder path (workspace_uri + target_path). Prefer anyagent_create_ticket; use this only when you already have the folder path.' },
	{ id: 'GET_TICKET', use: 'Read ONE ticket (or one of its fields) by ID, name or path, with its folder (entityUri) and outputs.' },
	{ id: 'GET_TICKETS', use: 'Find SEVERAL tickets by type, status, title or folder path (at least one filter), optionally only one field of each.' },
	{ id: 'GET_OUTPUTS', use: 'Read the Output card values {label: value} of one ticket.' },
	{ id: 'GET_PRIMITIVES_CATALOG', use: 'Read the live catalog of every component type and reusable class as a summary; pass type for one entry in full (what it takes and returns).' },
	// CI-161: long-term memory (Agent Central only: no AI Agent card permission has them)
	{ id: 'anyagent_memory_list', use: 'List the long-term memories (scope user, workspace or all) with name, description, type, updated and source.' },
	{ id: 'anyagent_memory_read', use: 'Read one long-term memory in full (scope + name); not found lists close names.' },
	{ id: 'anyagent_memory_write', use: 'Add, update or delete one long-term memory (action, scope, name, description, type, body); "remember ..." adds, "forget ..." deletes; same name updates; passwords, keys and tokens are refused. Also save lasting preferences and corrections you notice yourself (the user can Undo).' },
	// CI-162 (ANYAG-0708): the earlier chats (read only)
	{ id: 'anyagent_search_chat_history', use: 'Search the user\'s earlier Agent Central chats by keywords (when the user refers to an earlier chat); returns chat title, chat id, date and short snippets around the matches.' },
	// CI-188: files and commands (the same tools as the AI Agent card's Files / Commands; given only when the setting allows)
	...CODING_TOOL_DEFS.map(t => ({ id: t.id, use: t.use })),
];

/**
 * CI-161: tools only Agent Central has. Workflow AI Agent / AI Prompt cards never use long-term memory, so no AI Agent
 * card permission includes these. CI-162: nor the search over the user's earlier chats.
 */
export const AGENT_CENTRAL_ONLY_TOOL_IDS: readonly string[] = ['anyagent_memory_list', 'anyagent_memory_read', 'anyagent_memory_write', 'anyagent_search_chat_history'];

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

/** The "AVAILABLE ANYAGENT TOOLS" lines of the Agent Central system prompt, one tool per line. */
export function describeAgentCentralToolsForPrompt(): string {
	// CI-188: the file and command tools are described by their own block, only when the setting gives them
	return AGENT_CENTRAL_TOOLS.filter(t => !isCodingTool(t.id)).map(t => `- ${t.id}: ${t.use}`).join('\n');
}
