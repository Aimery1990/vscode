/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { AiAgentPermissionId } from './aiAgentToolGroups.js';
import { CODING_TOOL_DEFS, EDIT_FILE_TOOL, WRITE_FILE_TOOL } from './codingTools.js';
import { COMPONENT_TOOL_DEFS } from './componentTools.js';
import { EXPLORE_TOOL_DEF } from './exploreTool.js';
import { PROJECT_MAP_TOOL_DEFS, SAVE_PROJECT_NOTE_TOOL } from './projectMapTools.js';
import type { AgentToolGroup } from './toolSlim.js';

/*
 * CI-189 (ANYAG-0837): the ONE list of AnyAgent AI tools. Agent Central and the AI Agent card are the same agent with
 * the same abilities (Central also has the chat history): every tool is declared here once, with the card permission(s)
 * that give it. Agent Central gets the tools its settings allow (agentCentralTools.ts); a card gets the tools of the
 * permissions ticked on its grid (aiAgentToolGroups.ts computes each permission's tools from this list). `use` is the
 * plain-words line the system prompts show for the tool.
 *
 * Tools in two permissions: anyagent_generate_custom_module (create or change a template), anyagent_write_file (create
 * or change a file) and the component catalog tools (Read templates or Run components).
 */

export interface IAgentToolEntry {
	readonly id: string;
	/** The card permissions that give the tool (any one is enough; the guard and the tools check finer). */
	readonly permissions: readonly AiAgentPermissionId[];
	/** CI-192: permissions the tool needs besides one of `permissions` (all of them), e.g. project notes: Change memory and Read files. */
	readonly alsoNeeds?: readonly AiAgentPermissionId[];
	readonly use: string;
	/**
	 * CI-200: the tool works on the folders of "Folders the agent may use" (files, commands, the project map, the look-up
	 * helper, components): it checks its paths against those folders itself, so the AI Agent card's "own workspace only"
	 * rule (aiAgentGuard.ts) does not apply to it. Every other tool acts on tickets / workflows / templates of a workspace.
	 */
	readonly onAllowedFolders?: true;
	/**
	 * CI-208: the tool writes text (ticket values, card settings, files, memories, notes): any text value of it may be
	 * {"copy": {...}} (copyValue.ts), pasted verbatim by the host before the tool runs, and a long retyped text is checked.
	 */
	readonly writesText?: true;
	/**
	 * CI-218: the tool group (toolSlim.ts): 'core' tools are always sent; the other groups are sent by what the request
	 * is about (Agent Central: the focus and settings; a card: its ticks) or when the model asks for them.
	 */
	readonly group: AgentToolGroup;
	/**
	 * CI-218: the short line the model gets as the tool's description when `use` is longer than two lines (`use` and the
	 * tool's own long description then go into its full guide, given by anyagent_tool_help).
	 */
	readonly short?: string;
}

export const AGENT_TOOLS: readonly IAgentToolEntry[] = [
	// Workspaces
	{ id: 'anyagent_list_workspaces', group: 'core', permissions: ['workspaces.read'], use: 'List the workspaces in the user\'s Workspaces pane with name, code, workspace_id and folder path.' },
	{ id: 'anyagent_create_workspace', group: 'workspaces', permissions: ['workspaces.add'], writesText: true, use: 'Create a new workspace (name, parent folder, optional code and description); it appears in the Workspaces pane right away. Then create its tickets with anyagent_create_ticket.' },
	{ id: 'anyagent_add_existing_workspace', group: 'workspaces', permissions: ['workspaces.add'], use: 'Add a workspace folder that already exists on disk to the Workspaces pane (its files are not changed); returns the outcome and the reason when refused.' },
	// Tickets
	{ id: 'anyagent_get_ticket_data', group: 'core', permissions: ['tickets.read'], use: 'Query current ticket values, metadata, field types, allowed workspace statuses, its parent (parent_ticket_path / parent_ticket_id) and its direct children sub-tickets; parent and children come from the folders (nothing stores them).' },
	{ id: 'anyagent_get_ticket_history', group: 'tickets', permissions: ['tickets.read'], use: 'Read the automatically recorded field change history of a ticket (who changed which field when, old -> new). Use it to learn what the user or a workflow changed since you last worked on the ticket.' },
	{ id: 'anyagent_query_workspace_tree', group: 'core', permissions: ['tickets.read'], use: 'Explore and search the hierarchical ticket/job tree of a workspace on-demand, optionally only below one ticket (parent_ticket_id: the ticket whose folder is searched) and with a keyword query.' },
	{ id: 'anyagent_create_ticket', group: 'tickets', permissions: ['tickets.create'], writesText: true, use: 'Create a ticket of any type (any template, or freestyle with its own cards) as a child of a given ticket (parent_ticket: its ID or Ticket Path) or at the workspace root (\'/\').', short: 'Create a ticket as a child of a ticket (parent_ticket: its ID or Ticket Path) or at the workspace root (\'/\'): any template, \'freestyle\' with its own cards, or \'workflow\' for a flow / process (then build its canvas).' },
	{ id: 'anyagent_update_ticket', group: 'tickets', permissions: ['tickets.change'], writesText: true, use: 'Update standard attributes (/Title, /Status, /Description, /Custom/...), or custom card items. independent_from_parent: true marks a ticket (e.g. a test fixture) as not counting toward its parent\'s completion. run_after_dependencies / run_after_children (true / false) turn on or off "Run this ticket after the tickets above finish" / "Run this ticket after its children finish".', short: 'Change a ticket\'s values (/Title, /Status, /Description, /Custom/<card>), independent_from_parent, run_after_dependencies / run_after_children. Data Table rows: anyagent_operate_ticket_table.' },
	{ id: 'anyagent_delete_ticket', group: 'tickets', permissions: ['tickets.delete'], use: 'Mark a ticket and its sub-tickets as Removed (or move them to the OS Trash) after marking their entries in Link To / Linked By / Depends On of the other tickets (in any workspace) \' (Invalid)\' (kept, not removed; an invalid entry is no relation).', short: 'Mark a ticket and its sub-tickets as Removed (or move them to the OS Trash); relations naming them are marked \' (Invalid)\'.' },
	{ id: 'anyagent_move_ticket', group: 'tickets', permissions: ['tickets.change'], use: 'Move a ticket (with its child tickets) under another ticket of the same workspace or to the workspace root; a ticket\'s parent is the folder that contains it.' },
	{ id: 'anyagent_manage_links', group: 'tickets', permissions: ['tickets.change'], use: 'Add, remove, or set Link To (both sides kept consistent) or Depends On of existing tickets (supports 1-to-N, N-to-1, N-to-M); a target may be a ticket of another workspace (named by its ID); missing or Removed targets are refused, and so are entries that would make tickets wait for each other (a Depends On loop, or a child depending on a parent that runs after its children) or make two tickets link to each other. Depends On never changes a status; with run_after_dependencies on (the default) the ticket runs by itself once every ticket it depends on has passed (run_after_dependencies: false turns that off).', short: 'Add, remove or set Link To / Depends On between tickets (any workspace, by ID). Missing or Removed targets and waiting loops are refused; a ticket runs by itself once all it depends on passed.' },
	{ id: 'anyagent_check_ticket_relations', group: 'tickets', permissions: ['tickets.read'], use: 'Read-only check of a workspace: Link To / Linked By / Depends On naming missing or Removed tickets, one-sided links, missing or wrong Ticket Paths, tickets that wait for each other (dependency_cycle), two tickets linking to each other (mutual_link) (entries marked \' (Invalid)\' are not reported).', short: 'Read-only check of a workspace\'s Link To / Linked By / Depends On: missing or Removed targets, one-sided links, wrong Ticket Paths, loops.' },
	{ id: 'anyagent_run_ticket', group: 'core', permissions: ['tickets.run'], use: 'Run one ticket exactly like its Run button (same last run record, same Check judging, same "After a run" status change). Only when the user asks to run it; returns success, the failed step and reason, each Check, the ignored failures and each step\'s output; a step with status "skipped" (reason "disabled") did NOT run, so never say it ran or executed normally. include_children: true runs its descendant tickets first (deepest first), then the ticket, and returns each one\'s outcome (succeeded / failed / waiting; for a ticket with Check cards also its Check result) and the ticket\'s final Status. only_card: \'<card title>\' runs just that card (e.g. an AI Agent card): no Check judging, no Status change; returns the card\'s output (AI Agent: stopReason, steps, tools used).', short: 'Run one ticket like its Run button, only when the user asks; returns each step\'s output and the Check results. A step "skipped" did NOT run. include_children: children first; only_card: one card.' },
	{ id: 'anyagent_operate_ticket_table', group: 'tickets', permissions: ['tickets.change'], writesText: true, use: 'Read or change the rows of a Data Table card of a ticket (get the table, set / insert / update / delete rows, run a SQL query on its database). Use it for anything about Data Table rows; anyagent_update_ticket does not edit table rows one by one.', short: 'Read or change the rows of a ticket\'s Data Table card (get, insert, update, delete rows; SQL query). Use it for anything about table rows.' },
	// CI-31: one card of a template (Change templates) or a Freestyle ticket (Change tickets), without the whole card list
	{ id: 'anyagent_edit_components', group: 'tickets', permissions: ['tickets.change', 'templates.change'], writesText: true, use: 'Add, change or remove cards of one template (template_id) or one Freestyle ticket (ticket_id) without sending the whole card list. Not for workflow nodes (use anyagent_edit_workflow).', short: 'Add, change or remove cards of one template (template_id) or one Freestyle ticket (ticket_id). Not for flows or processes: those are workflow tickets (anyagent_edit_workflow).' },
	{ id: 'anyagent_manage_attachments', group: 'tickets', permissions: ['tickets.change'], use: 'Put files into a ticket\'s Attachment card, list them, or remove them. Use it for anything about a ticket\'s attached files.' },
	// Templates and credentials
	{ id: 'anyagent_list_custom_modules', group: 'templates', permissions: ['templates.read'], use: 'List existing custom modules (ticket templates), the Base Primitives catalog, and reusable classes as a short list (id, name, scope, number of cards, short Type Definition); pass module_id for one template in full (field_id for one card), primitive_type for one base primitive.', short: 'List the ticket templates, base components and reusable classes as a short list; module_id gives one template in full (field_id one card), primitive_type one component.' },
	{ id: 'anyagent_generate_custom_module', group: 'templates', permissions: ['templates.create', 'templates.change'], writesText: true, use: 'Create a new Custom Module (ticket template) or change an existing one: Type Definition, Type Prompt, statuses and cards composed from Base Primitives and Reusable Classes. A new template gets an Inputs card and an Output card (added when missing) unless you give no_inputs_reason / no_output_reason.', short: 'Create or change a ticket template (Type Definition, Type Prompt, statuses, cards). A new template gets Inputs and Output cards unless you give no_inputs_reason / no_output_reason.' },
	{ id: 'anyagent_toggle_custom_module_status', group: 'templates', permissions: ['templates.change'], use: 'Disable (deactivate) or re-enable an existing custom module so it hides or shows in ticket type options.' },
	{ id: 'anyagent_delete_custom_module', group: 'templates', permissions: ['templates.delete'], use: 'Permanently delete a custom module\'s template file from one scope (the global template, or one workspace\'s own copy).' },
	{ id: 'anyagent_list_credentials', group: 'templates', permissions: ['templates.read'], use: 'List the user\'s credentials (Settings → Credentials) by Title and item name only, with the {{credential:Title/item}} reference to put into secret component settings. You can never read credential values.' },
	// Workflow canvases (CI-144): read what is around a workflow, read its canvas, build or change it
	{ id: 'anyagent_get_workflow_context', group: 'workflow', permissions: ['tickets.read'], use: 'Before you plan or build a workflow: its folder\'s files (names, sizes, short previews; secret files by name only), the tickets around it, its Sub-Workflows with inputs / outputs, the card types a node can hold and the credential NAMES.' },
	{ id: 'anyagent_get_workflow', group: 'workflow', permissions: ['tickets.read'], use: 'Read a workflow (or Sub-Workflow) canvas: nodes with title, shape, description, position, cards and variables; links with conditions; the Start node; whether it is locked; its problems (warnings); and ticket_templates: the templates its Create Tickets cards use, with the Inputs each one misses (fix them with the call in ticket_templates_hint).', short: 'Read a workflow canvas: nodes with cards and variables, links with conditions, the Start node, the lock, its warnings and the templates its Create Tickets cards use.' },
	{ id: 'anyagent_edit_workflow', group: 'workflow', permissions: ['tickets.change'], writesText: true, use: 'Build or change a workflow canvas with a list of operations, all or nothing: add / update / remove nodes, links, link conditions and cards; on a selection: resize, move, colour, align, distribute, lay out, split, merge, insert between, remove keeping the flow, duplicate, move / copy cards, reconnect / reverse links, add a loop or a branch. New nodes take your own ids so one call can add and link them; nodes without a position are laid out top to bottom. On a locked canvas AnyAgent asks the user to unlock it first. Returns warnings (unreachable nodes, dead ends, loops without an exit, ...).', short: 'Build or change the canvas of a workflow ticket (type workflow) with operations, all or nothing: nodes, links, conditions, cards, layout. operations is a JSON array, not a string; split a big flow over several calls of about 10-15 operations. AI Agent cards: high-risk ticks need user_said quoting the user.' },
	// CI-219: the whole flow as code (Agent Central offers it when "Build workflows by" is Code)
	{ id: 'anyagent_workflow_code', group: 'workflow', permissions: ['tickets.change'], writesText: true, use: 'Read a workflow as code, or write the whole workflow (states, cards, transitions) as code in one call.' },
	// Workflow runs (they need no running workflow: you start, watch, continue or stop one yourself)
	{ id: 'anyagent_execute_workflow', group: 'workflow', permissions: ['tickets.run'], use: 'Start a run of a flowchart workflow (workflow_uri = its absolute folder path or file:// URI). It returns right away with a runId; anyagent_get_workflow_state then waits for the end.' },
	{ id: 'anyagent_get_workflow_state', group: 'workflow', permissions: ['tickets.read'], use: 'See how a workflow run is going: status, current node, recent log lines and variables (by run_id, or the latest run of a workflow_uri). It waits by itself until the run ends or needs a person (wait_seconds, 0 = now): do not ask again and again.' },
	{ id: 'anyagent_resume_workflow_step', group: 'workflow', permissions: ['tickets.run'], writesText: true, use: 'Continue a workflow run that is paused (step mode), or press a button of an Action Buttons card the run waits at (user_input {"label": "<button>"} plus a reason). Pressing works only when the card\'s "Let the AI press these buttons" is on (the user\'s choice, default off); otherwise it is refused and you ask the user to click.', short: 'Continue a paused workflow run, or press a button of an Action Buttons card the run waits at (only when the card lets the AI press; otherwise ask the user to click).' },
	{ id: 'anyagent_stop_workflow', group: 'workflow', permissions: ['tickets.run'], use: 'Stop a running, paused or daemon workflow run.' },
	// CI-178: earlier runs and full run logs (read only)
	{ id: 'anyagent_read_run_log', group: 'core', permissions: ['tickets.read'], use: 'List the runs of a ticket or workflow, or read one run\'s full log (only errors, one node, text; paged).' },
	// The Python built-ins, also callable as tools (they need no running workflow; they take workspace_uri = an absolute folder path, not a workspace code)
	{ id: 'CREATE_TICKETS', group: 'tickets', permissions: ['tickets.create'], writesText: true, use: 'Create one ticket from a template at a folder path (workspace_uri = the absolute workspace folder, not a code; + target_path). Prefer anyagent_create_ticket; use this only when you already have the folder path.' },
	{ id: 'GET_TICKET', group: 'core', permissions: ['tickets.read'], use: 'Read ONE ticket (or one of its fields) by ID, name or path, with its folder (entityUri) and outputs.' },
	{ id: 'GET_TICKETS', group: 'core', permissions: ['tickets.read'], use: 'Find SEVERAL tickets by type, status, title or folder path (at least one filter; folders are absolute paths), optionally only one field of each.' },
	{ id: 'GET_OUTPUTS', group: 'core', permissions: ['tickets.read'], use: 'Read the Output card values {label: value} of one ticket.' },
	{ id: 'GET_PRIMITIVES_CATALOG', group: 'templates', permissions: ['templates.read'], use: 'Read the live catalog of every component type and reusable class as a summary; pass type for one entry in full (what it takes and returns).' },
	// CI-161: long-term memory (CI-189: also AI Agent cards, "Memory" row)
	{ id: 'anyagent_memory_list', group: 'core', permissions: ['memory.read'], use: 'List the long-term memories (scope user, workspace or all) with name, description, type, updated and source.' },
	{ id: 'anyagent_memory_read', group: 'core', permissions: ['memory.read'], use: 'Read one long-term memory in full (scope + name); not found lists close names.' },
	{ id: 'anyagent_memory_write', group: 'core', permissions: ['memory.change'], writesText: true, use: 'Add, update or delete one long-term memory (action, scope, name, description, type, body); "remember ..." adds, "forget ..." deletes; same name updates; passwords, keys and tokens are refused. Also save lasting preferences and corrections you notice yourself (the user can Undo).', short: 'Add, update or delete one long-term memory (scope, name, body); same name updates. Also save lasting preferences you notice (the user can Undo). Passwords, keys and tokens are refused.' },
	// CI-162 (ANYAG-0708): the earlier chats (read only)
	{ id: 'anyagent_search_chat_history', group: 'core', permissions: ['memory.read'], use: 'Search the user\'s earlier Agent Central chats by keywords (when the user refers to an earlier chat); returns chat title, chat id, date and short snippets around the matches.' },
	// CI-188: files and commands (the same tools as the AI Agent card's Files / Commands; given only when the setting allows)

	// CI-188: files and commands
	...CODING_TOOL_DEFS.map(t => ({ id: t.id, group: 'files' as const, permissions: t.permissions as readonly AiAgentPermissionId[], use: t.use, onAllowedFolders: true as const, ...(t.id === WRITE_FILE_TOOL || t.id === EDIT_FILE_TOOL ? { writesText: true as const } : {}) })),
	// CI-193: the look-up helper on the Fast model (only given when the model is chosen automatically)
	{ id: EXPLORE_TOOL_DEF.id, group: 'files', permissions: EXPLORE_TOOL_DEF.permissions, use: EXPLORE_TOOL_DEF.use, onAllowedFolders: true },
	// CI-192: the project map (folders, outlines, symbols) and the project notes
	...PROJECT_MAP_TOOL_DEFS.map(t => ({ id: t.id, group: 'files' as const, permissions: t.permissions as readonly AiAgentPermissionId[], ...(t.alsoNeeds ? { alsoNeeds: t.alsoNeeds as readonly AiAgentPermissionId[] } : {}), use: t.use, onAllowedFolders: true as const, ...(t.id === SAVE_PROJECT_NOTE_TOOL ? { writesText: true as const } : {}) })),
	// CI-189: every component as a tool
	...COMPONENT_TOOL_DEFS.map(t => ({ id: t.id, group: 'components' as const, permissions: t.permissions as readonly AiAgentPermissionId[], use: t.use, onAllowedFolders: true as const })),
];

/**
 * CI-189: tools one side has and the other has not, with the reason (the parity test allows only these). Both are empty:
 * the card has every tool Central has (the memory tools under its "Memory" row: Read memory ticked by default since CI-197, Change memory off), and the two tools only
 * a card run has (submit_final_answer, report_goal_not_reached) are not AnyAgent tools but the card's way to end a run.
 */
export const CENTRAL_ONLY_TOOLS: readonly { readonly id: string; readonly reason: string }[] = [];
export const CARD_ONLY_TOOLS: readonly { readonly id: string; readonly reason: string }[] = [];

export const AGENT_TOOL_IDS: readonly string[] = AGENT_TOOLS.map(t => t.id);

export function agentToolEntry(id: string): IAgentToolEntry | undefined {
	return AGENT_TOOLS.find(t => t.id === id);
}

/**
 * CI-200 (ANYAG-0869): whether a tool works on the allowed folders ("Folders the agent may use") and checks its paths
 * against them itself (codingToolsService / projectMapService / the component runner), instead of the workspace rules.
 */
export function worksOnAllowedFolders(id: string): boolean {
	return agentToolEntry(id)?.onAllowedFolders === true;
}

/** CI-192: whether `permissions` give the tool: one of its permissions and all of its `alsoNeeds`. */
export function toolAllowedBy(entry: IAgentToolEntry, permissions: readonly string[]): boolean {
	return entry.permissions.some(p => permissions.includes(p)) && (entry.alsoNeeds ?? []).every(p => permissions.includes(p));
}

/** CI-208: whether the tool writes text, so its text values may be {"copy": {...}} (pasted by the host before it runs). */
export function writesText(id: string): boolean {
	return agentToolEntry(id)?.writesText === true;
}

/** CI-208: the tools that write text. */
export const COPY_TOOL_IDS: readonly string[] = AGENT_TOOLS.filter(t => t.writesText).map(t => t.id);
