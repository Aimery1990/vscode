/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { canvasCards, cardThinkingStates } from '../../../aiAgent/common/cardThinking.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { CountTokensCallback, IPreparedToolInvocation, IToolData, IToolImpl, IToolInvocation, IToolInvocationPreparationContext, IToolResult, ToolDataSource, ToolProgress } from '../../../chat/common/tools/languageModelToolsService.js';
import { isSubWorkflowTicketType } from '../../../customModules/common/subWorkflowType.js';
import { findTicketTypeTemplate, ITicketTypeTemplate } from '../../../customModules/common/ticketTypeChoice.js';
import { TicketWorklogStorage } from '../../../workspacesExplorer/browser/ticketWorklogStorage.js';
import { readCanvasLock } from '../../common/workflowCanvasLock.js';
import { IWorkflowIOContract } from '../../common/workflowExecutionModel.js';
import { isWorkflowTicketType } from '../../common/workflowTicketRun.js';
import { applySubWorkflowMetadataToTicketMd, buildSubWorkflowTicketMetadata, getSubWorkflowDefinitionUri, normalizeSubWorkflowDefinition, serializeSubWorkflowDefinition } from '../../common/subWorkflowTicket.js';
import { workflowModelCards } from '../../common/workflowModelCards.js';
import { parseJsonValueText } from '../../../aiAgent/common/toolArgs.js';
import { aiWorkflowCardTypes, applyWorkflowEdits, operationsTextError, checkWorkflowGraph, describeWorkflowForAi, emptyWorkflowCanvas, IAiWorkflowWarning, IWorkflowEditResult, IWorkflowPermissionGrant, WHAT_I_ADDED_HEADING, WORKFLOW_BUILD_GUIDE, WORKFLOW_EDIT_OPS } from '../../common/workflowAiCanvas.js';
import { SubWorkflowCallGraphRoot } from '../../common/subWorkflowCallGraph.js';
import { buildWorkflowContextForAi, IWorkflowContextCredentialNames } from '../../common/workflowAiContext.js';
import { guardCanvasWrite, reportBlockedCanvasWrite, setCanvasLockFile } from '../workflowCanvasLockGuard.js';
import { canAskUser, takeToolApproval, toolApprovalNeededResult } from '../../../aiAgent/common/toolApproval.js';
import { provenUserSaid, userWordsOf } from '../../../aiAgent/common/userSaid.js';
import { addedCardTypesOfWorkflowOps, ensureComponentsInstalled, installedComponentsSentence } from '../../../market/common/marketInstalled.js';
import { WORKFLOW_ICON } from '../../common/workflowIcon.js';
import { serializeFlowchart } from '../../common/workflowTransientFields.js';
import { ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { setTemplateSource, templateSourceOf } from '../../../customModules/common/templateVersions.js';
import { AI_MAY_CHANGE_TEMPLATES_PARAM, collectCreateTicketsUses, describeWorkflowTicketTemplates, ticketTemplatesHint, findWorkflowUndefinedVariables, ICreateTicketsUse, IWorkflowTicketTemplate, noTemplatePermissionReason, planTemplateInputs, runVariablesBefore, templateFillInfo, templateUpdateSentence, UNDEFINED_WORKFLOW_VARIABLES_SUGGESTION } from '../../common/workflowTemplateInputs.js';

/*
 * CI-144 (ANYAG-0628): the AI reads, builds and changes a workflow's canvas:
 * - anyagent_get_workflow_context: what is around the workflow (its files, the tickets next to it, Sub-Workflows, card
 *   types, credential names) before it plans a flow;
 * - anyagent_get_workflow: the canvas (nodes, links, cards, variables, the lock and the problems of the graph);
 * - anyagent_edit_workflow: a list of operations, all or nothing, refused on a locked canvas, written the way the
 *   canvas writes its file (an open canvas reloads it).
 */

export const GetWorkflowToolId = 'anyagent_get_workflow';
export const EditWorkflowToolId = 'anyagent_edit_workflow';
export const GetWorkflowContextToolId = 'anyagent_get_workflow_context';

/** Who the tools write as (work log, lock warnings). */
const SOURCE = 'AI tool anyagent_edit_workflow';

/** Finds a workspace and a ticket folder the way the other anyagent_* tools do (TicketDataEngine). */
export interface IWorkflowTicketResolver {
	findWorkspaceUri(workspaceId?: string, ticketId?: string): Promise<URI | undefined>;
	resolveTicketPaths(workspaceUri: URI, ticketIdOrPath: string): Promise<{ readonly folderUri: URI; readonly ticketId: string; readonly ticketType: string } | undefined>;
}

export interface IWorkflowCanvasToolDeps {
	readonly resolver: IWorkflowTicketResolver;
	readonly fileService: IFileService;
	readonly notificationService?: INotificationService;
	/** The inputs / outputs of a Sub-Workflow from its nodes (the run engine's `resolveWorkflowIOContract`). */
	readonly resolveIOContract?: (data: { nodes: unknown[]; links: unknown[] }) => Pick<IWorkflowIOContract, 'inputs' | 'outputs'>;
	readonly listCredentialNames?: () => Promise<readonly IWorkflowContextCredentialNames[]>;
	/** CI-146: the run engine's Sub-Workflow call-cycle check (`checkSubWorkflowCallCycle`): a cycle stops every run. */
	readonly checkCallCycle?: (root: SubWorkflowCallGraphRoot, contextUri: string, workspaceUri: URI) => Promise<string | undefined>;
	/** CI-154: the templates of a workspace (global + its own): a card's Ticket Type is stored as the template id. */
	readonly listTicketTypes?: (workspaceUri: URI) => Promise<readonly ITicketTypeTemplate[]>;
	/** CI-164: the templates Create Tickets reads, to give them the Inputs their cards use (see IWorkflowTemplateStore). */
	readonly templates?: IWorkflowTemplateStore;
}

/** CI-164: the templates of a workspace as Create Tickets reads them (a workspace copy wins), and saving them. */
export interface IWorkflowTemplateStore {
	/** Every template of the workspace (ICustomModulesService.getCustomModules). */
	list(workspaceUri: URI): Promise<ICustomModule[]>;
	/** Saves the full list (ICustomModulesService.saveCustomModules, an explicit save: the old version goes to the Version History). */
	save(templates: ICustomModule[], workspaceUri: URI): Promise<void>;
	/** The template's file and its Version History folder (ICustomModulesService.getTemplateSaveLocation). */
	location(template: ICustomModule, workspaceUri: URI): Promise<{ readonly file: URI; readonly historyDir: URI }>;
}

interface ITemplateUpdated {
	readonly template: string;
	readonly name: string;
	readonly inputs_added: { readonly name: string; readonly used_by: readonly string[] }[];
	readonly created_inputs_card: boolean;
	/** The kept copy of the template before the change (a file of its Version History). */
	readonly backup?: string;
	readonly created_by: string[];
	readonly filled_from_workflow_variables: string[];
	readonly given_by_create_tickets_params: string[];
	readonly new_tickets_need_values: string[];
	readonly message: string;
}

interface ITemplateNotUpdated {
	readonly template: string;
	readonly reason: string;
}

function stamp(d: Date): string {
	const p = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * CI-146: the warnings of a canvas (checkWorkflowGraph) plus the run engine's Sub-Workflow call-cycle check, which needs
 * the other Sub-Workflows (files) and so is not part of the pure check.
 */
async function canvasWarnings(deps: IWorkflowCanvasToolDeps, target: IWorkflowTarget, data: unknown): Promise<IAiWorkflowWarning[]> {
	const warnings = checkWorkflowGraph(data);
	if (deps.checkCallCycle) {
		try {
			const nodes = (data as { nodes?: unknown })?.nodes;
			const root: SubWorkflowCallGraphRoot = target.kind === 'sub_workflow'
				? { kind: 'sub_workflow', key: target.ticketId }
				: { kind: 'workflow', key: target.folder.toString(), label: target.ticketId, nodes: Array.isArray(nodes) ? nodes : [] };
			const cycle = await deps.checkCallCycle(root, target.folder.toString(), target.workspaceUri);
			if (cycle) {
				warnings.push({ problem: 'sub_workflow_cycle', message: `A run will NOT start: ${cycle} Remove the Call Sub-Workflow card that closes the loop.` });
			}
		} catch {
			// the check is best effort; a run checks again
		}
	}
	return warnings;
}

const WORKSPACE_ID_DESCRIPTION = 'The workspace: its code (e.g. \'FNDJ1\'), root ticket ID, name or absolute folder path. Optional: left out, it is found from the ticket ID\'s prefix, else the current workspace is used.';
const TICKET_ID_DESCRIPTION = 'The workflow ticket (type workflow) or Sub-Workflow ticket (type sub_workflow): its ID (e.g. \'DEMO-0005\') or Ticket Path (e.g. \'DEMO-0001/DEMO-0005\').';

function toolResult(data: unknown, message?: string): IToolResult {
	return { content: [{ kind: 'text', value: JSON.stringify(data, undefined, 2) }], toolResultMessage: message };
}

/** CI-203: a result object that is an error (success false) as it is (e.g. needs_user_approval). */
function toolResultError(data: Record<string, unknown>): IToolResult {
	const error = typeof data.error === 'string' ? data.error : 'Not run.';
	return { content: [{ kind: 'text', value: JSON.stringify(data, undefined, 2) }], toolResultError: error, toolResultMessage: `Error: ${error}` };
}

function toolError(errorMessage: string, data?: Record<string, unknown>): IToolResult {
	return {
		content: [{ kind: 'text', value: JSON.stringify({ error: errorMessage, ...(data ?? {}) }, undefined, 2) }],
		toolResultError: errorMessage,
		toolResultMessage: `Error: ${errorMessage}`
	};
}

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

export interface IWorkflowTarget {
	readonly workspaceUri: URI;
	readonly folder: URI;
	readonly ticketId: string;
	readonly ticketType: string;
	readonly kind: 'workflow' | 'sub_workflow';
	readonly fileUri: URI;
}

/** The workflow ticket a call names, or the error text. */
export async function resolveWorkflowTarget(resolver: IWorkflowTicketResolver, params: Record<string, unknown> | undefined): Promise<IWorkflowTarget | string> {
	const ticketRef = typeof params?.ticket_id === 'string' ? params.ticket_id.trim() : '';
	if (!ticketRef) {
		return '\'ticket_id\' is required: the workflow ticket\'s ID or Ticket Path.';
	}
	const workspaceId = typeof params?.workspace_id === 'string' && params.workspace_id.trim() ? params.workspace_id.trim() : undefined;
	const workspaceUri = await resolver.findWorkspaceUri(workspaceId, ticketRef);
	if (!workspaceUri) {
		return `Workspace '${workspaceId ?? ''}' was not found.`;
	}
	const paths = await resolver.resolveTicketPaths(workspaceUri, ticketRef);
	if (!paths) {
		return `Ticket '${ticketRef}' was not found in workspace '${workspaceId ?? workspaceUri.fsPath}'.`;
	}
	const sub = isSubWorkflowTicketType(paths.ticketType);
	if (!sub && !isWorkflowTicketType(paths.ticketType)) {
		return `${paths.ticketId} is a ${paths.ticketType || 'plain'} ticket, not a workflow: only tickets of type workflow or sub_workflow have a canvas. Create one with anyagent_create_ticket (ticket_type 'workflow').`;
	}
	return {
		workspaceUri,
		folder: paths.folderUri,
		ticketId: paths.ticketId,
		ticketType: paths.ticketType,
		kind: sub ? 'sub_workflow' : 'workflow',
		fileUri: sub ? getSubWorkflowDefinitionUri(paths.folderUri) : URI.joinPath(paths.folderUri, '.agents', 'workflow_flowchart.json')
	};
}

export async function readCanvas(fileService: IFileService, fileUri: URI): Promise<{ exists: boolean; raw: unknown; unreadable?: boolean }> {
	if (!await fileService.exists(fileUri)) {
		return { exists: false, raw: undefined };
	}
	const text = (await fileService.readFile(fileUri)).value.toString();
	try {
		return { exists: true, raw: JSON.parse(text) };
	} catch {
		return { exists: true, raw: undefined, unreadable: true };
	}
}

// -------------------------------------------------------------
// anyagent_get_workflow
// -------------------------------------------------------------
export class GetWorkflowTool implements IToolImpl {

	constructor(private readonly deps: IWorkflowCanvasToolDeps) { }

	getToolData(): IToolData {
		return {
			id: GetWorkflowToolId,
			toolReferenceName: 'getWorkflow',
			displayName: localize('workflow.tool.getWorkflow.displayName', "Read Workflow Canvas"),
			userDescription: localize('workflow.tool.getWorkflow.userDescription', "Read the nodes, links and cards of a workflow canvas (read-only)"),
			modelDescription: 'Read the canvas of a workflow ticket (or Sub-Workflow ticket) from its file; nothing needs to be open on screen and nothing is changed. Returns: kind (workflow / sub_workflow), locked (true: the canvas is locked and cannot be changed until a person unlocks it), start_node (the id of the Start node or null), settings (workflow tickets: run_folders: true when each run puts its results in its own folder run-NNN_date_time under the workflow ticket; change it with anyagent_edit_workflow set_workflow_settings), nodes (id, title, shape: start / end / step / decision / rect / circle, description: the plain words of what the step should do, position {x, y}, size, cards: the components of the node in run order, each {id, title, type, variable: its Variable Name, settings: its key settings (secrets masked), disabled, ignore_error}, other_steps: older Python lines or variable steps that are not cards, variables: the node variables {name, initial_value, expression}, imported_tickets, waits_for_person: true when the node has an Action Buttons card, where every run stops until a person clicks a button), links (id, from, to, condition) and warnings (unreachable nodes, dead ends, loops without an exit, missing Start, links to missing nodes, steps described as needing a person (approve, review, confirm ...) that have no Action Buttons card so runs do not stop there, cards missing a required setting, two cards with the same variable, AI Agent cards whose goal needs a permission they lack (agent_missing_permission, with fix)). Read it before you change a canvas with anyagent_edit_workflow, and to explain what a workflow does. When the workflow creates tickets, ticket_templates lists each Create Tickets card (or Python CREATE_TICKETS call): {node, node_id, card, ticket_type, template (the template id), template_name, storage (global, or workspace: the workspace\'s own copy, which Create Tickets uses; fix such a copy with storage_scope "workspace"), missing_inputs (the {variables} the template\'s runnable cards use that no Input or card of the template defines, so its tickets cannot run on their own), missing_inputs_used_by, needs_a_card ({x.y} reads of a value nothing defines), set_only_inside_code (names another card sets only inside its Python / Shell code: not Inputs; that card must publish them), status: complete / missing_inputs / template_not_found}; ticket_templates_hint gives the exact call that adds the missing Inputs. These are the ONLY templates this workflow uses: to fix the templates of the tickets it creates, use these ids, do not search other templates.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: WORKFLOW_ICON,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_id: { type: 'string', description: WORKSPACE_ID_DESCRIPTION },
					ticket_id: { type: 'string', description: TICKET_ID_DESCRIPTION }
				},
				required: ['ticket_id']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const tid = String(context.parameters?.ticket_id ?? '');
		return {
			invocationMessage: localize('workflow.tool.getWorkflow.invoking', "Reading workflow {0}...", tid),
			pastTenseMessage: localize('workflow.tool.getWorkflow.done', "Read workflow {0}", tid)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const target = await resolveWorkflowTarget(this.deps.resolver, invocation.parameters);
			if (typeof target === 'string') {
				return toolError(target);
			}
			const file = await readCanvas(this.deps.fileService, target.fileUri);
			if (file.unreadable) {
				return toolError(`The canvas file of ${target.ticketId} (${target.fileUri.path.split('/').slice(-2).join('/')}) is not valid JSON; open the workflow on the canvas to repair it.`);
			}
			const described = describeWorkflowForAi(file.raw ?? { nodes: [], links: [] }, target.kind);
			described.warnings = await canvasWarnings(this.deps, target, file.raw ?? { nodes: [], links: [] });
			// CI-165: the templates of the tickets this workflow creates, with the Inputs they miss (CI-159 rule)
			const ticketTemplates = await this._ticketTemplates(target, file.raw, invocation.parameters?.workspace_id);
			const thinking = cardThinkingStates(canvasCards(file.raw));
			const missing = ticketTemplates.report.filter(t => t.status !== 'complete').length;
			return toolResult({
				ticket_id: target.ticketId,
				...(file.exists ? {} : { note: 'This workflow has no canvas file yet: it is empty. anyagent_edit_workflow creates it (with a Start node when you add none).' }),
				...described,
				...(thinking.length ? { thinking_strength: thinking } : {}),
				...(ticketTemplates.report.length ? { ticket_templates: ticketTemplates.report } : {}),
				...(ticketTemplates.hint ? { ticket_templates_hint: ticketTemplates.hint } : {}),
				...(ticketTemplates.error ? { ticket_templates_error: ticketTemplates.error } : {})
			}, `Workflow ${target.ticketId}: ${described.node_count} node(s), ${described.link_count} link(s)${described.locked ? ' (locked)' : ''}${ticketTemplates.report.length ? `, creates tickets from ${new Set(ticketTemplates.report.map(t => t.template ?? t.ticket_type)).size} template(s)${missing ? ` (${missing} need Inputs or a fix)` : ''}` : ''}`);
		} catch (err) {
			return toolError(errorText(err));
		}
	}

	/** CI-165: ticket_templates of anyagent_get_workflow (never throws: a read problem is reported as ticket_templates_error). */
	private async _ticketTemplates(target: IWorkflowTarget, data: unknown, workspaceIdParam: unknown): Promise<{ report: IWorkflowTicketTemplate[]; hint?: string; error?: string }> {
		if (!this.deps.templates || !collectCreateTicketsUses(data).length) {
			return { report: [] };
		}
		try {
			// the copy each template was read from: a workspace's own copy wins (what Create Tickets uses)
			const templates = (await this.deps.templates.list(target.workspaceUri)).map(m => ({ id: m.id, name: m.name, storageScope: m.storageScope, fields: m.fields, copy: templateSourceOf(m)?.kind }));
			const report = describeWorkflowTicketTemplates(data, templates);
			const given = typeof workspaceIdParam === 'string' && workspaceIdParam.trim() ? workspaceIdParam.trim() : undefined;
			const code = given ?? target.ticketId.match(/^([A-Za-z0-9]+)-\d+$/)?.[1];
			return { report, hint: ticketTemplatesHint(report, code) };
		} catch (err) {
			return { report: [], error: `The templates of the tickets this workflow creates could not be read. Original error: ${errorText(err)}` };
		}
	}
}

// -------------------------------------------------------------
// anyagent_edit_workflow
// -------------------------------------------------------------

const EDIT_DESCRIPTION = [
	'Build or change the canvas of a workflow ticket (or Sub-Workflow ticket) with a list of operations, applied ALL OR NOTHING: every operation is checked first; if one is wrong, nothing is changed and the error names the operation. The canvas is written the way the canvas itself saves it; a canvas open on screen shows the change right away.',
	'Read the canvas first (anyagent_get_workflow) and, for a new flow, the context (anyagent_get_workflow_context).',
	'A LOCKED canvas (locked: true): just make the call. AnyAgent asks the user in a permission request ("Unlock canvas"); on their OK the canvas is unlocked and this same call goes on, else the result says they did not allow it.',
	`Operations (field "op"): ${WORKFLOW_EDIT_OPS.join(', ')}.`,
	'Node text: a node shows two lines of text, its title (first line) and its description (the smaller second line under the title). They are the same two boxes as "Title" and "Second line" in the node panel\'s Node text section. To change what a node says, use update_node title and / or description; description "" removes the second line (e.g. a circle End node "End" with the line "Flow ends": update_node {node, description: ""} leaves only "End").',
	'- add_node {id?, title, shape?, description?, position?, variables?, cards?}: shape start / end / step / decision (default step; a title "Start" or "End" without shape makes a circle). id: your own id for the new node (letters, digits, _, -), so later operations of the SAME call can link it (e.g. add_node id "fetch", then add_link from "start" to "fetch"). description: the plain words of what this step should do; it is shown under the title on the canvas and people can edit it. position {x, y}: leave it out and the node is placed under the node that links to it (top to bottom, never on another node). variables: node variables [{name, initial_value, expression}], e.g. a loop counter {name: "attempt", initial_value: "0", expression: "+= 1"} (updated each time the node runs). cards: like add_card without node.',
	'- update_node {node, title?, shape?, description? ("" clears it), position?, move_by? {dx, dy}, variables? (replaces them), width?, height? (canvas pixels, 40 to 1600), scale? (multiplies the size: 1.2 = a bit bigger, 1.5 = half again as big, 0.8 = smaller), color? (fill, hex like "#10b981"), text_color? (hex), text_style? {bold?, italic?, underline?, strikethrough?, align? left / center / right, vertical_align? top / center / bottom}}. remove_node {node, keep_flow?}: also removes its links; keep_flow true links every node before it to every node after it ("remove this step but keep the flow connected").',
	'WORKING ON A SELECTION (several nodes, a link, cards):',
	'- split_node {node, title, id?, description?, first_title?, first_description?, move_cards? (card ids / titles) or move_cards_from? (index), condition?}: one step becomes two in a row; the new node gets the given cards and the node\'s outgoing links. Into three or more: split_node {node, parts: [{title?, description?} (the node itself), {title, id?, description?, cards?}, ...]}.',
	'- merge_nodes {nodes: [ids], title?, description?}: one node (the first in flow order) with all their cards in flow order; links into / out of the group are re-attached to it, links inside and duplicates are removed.',
	'- insert_node {link} or {from, to}, title, id?, shape?, description?, cards?: a new step on that link (from -> new -> to; the link keeps its condition).',
	'- duplicate_nodes {nodes, offset? {x, y}}: copies with their cards (new ids and new card variables) beside the originals; links between them are copied too.',
	'- align_nodes {nodes, align: left / center / right / top / middle / bottom}. distribute_nodes {nodes (3+), direction: vertical / horizontal, gap?}: even spacing. layout_nodes {nodes, direction?, gap?}: lays out only these nodes in flow order (others stay).',
	'- move_card {node, card, to_node?, index?}: to another node, or to another place in the same node (reorder). copy_card {node, card, to_node, index?}: a copy with a new variable.',
	'- update_link {link} or {from, to}, new_from?, new_to?, reverse?, condition? ("" removes it), style? (arrow-single / arrow-double / arrow-none / dashed), color?: reconnect, reverse or relabel a link.',
	'- add_loop {start, end, variable? (default attempt), max? (default 3), until?, exit_to?}: repeats start..end: a counter on start, a link end -> start while not until and counter < max, the way out of end runs when until or counter >= max (exit_to: where the flow goes then, else end\'s links without a condition).',
	'- add_branch {from, title, condition, id?, shape?, description?, else_condition?, rejoin?}: a new step reached from "from" when condition holds (e.g. "fail"); else_condition goes on from\'s other links without a condition; rejoin: the node the branch goes on to.',
	'- Not available: moving a selection into a new Sub-Workflow (tell the user to use the canvas\'s "Extract to Sub-Workflow" button).',
	'- add_link {from, to, condition?, id?}. remove_link {link} or {from, to}. set_link_condition {link} or {from, to}, condition ("" removes it).',
	'- add_card {node, type, title, variable?, settings?, ignore_error?, disabled?, index?}. update_card {node, card (id or title), title?, variable?, settings?, ignore_error?, disabled?}. remove_card {node, card}. type: one of ' + aiWorkflowCardTypes().join(', ') + ' (one-line help and settings of each: anyagent_get_workflow_context card_types). variable: the card\'s Variable Name (a Python name; default from the title, e.g. title "Fetch Jobs" -> fetch_jobs); later nodes use it as {fetch_jobs}, in Python as fetch_jobs or TICKET_CONTEXT["Fetch Jobs"]. settings: the card\'s settings, e.g. python {"pythonCode": "OUTPUT = len(jobs)"}, shell {"shellScript": "ls"}, http_request {"httpUrl": "https://...", "httpMethod": "GET"}, prompt {"defaultContent": "Summarize {fetch_jobs}"}, sub_workflow {"subWorkflowId": "DEMO-0007", "subWorkflowInputs": {"query": "{query}"}}; schedule {"scheduleTimes": ["09:00"], "scheduleRepeat": "daily"}; Inputs (type parameters) {"parameters": [{"name": "city", "default_value": "Boston"}]}; Output (type output) {"outputSpecs": [{"name": "summary", "value": "{summary_text}"}]}; Action Buttons (type button_group, a person decides) {"buttons": [{"label": "Approve"}, {"label": "Reject"}], "waitingPrompt": "..."}. Secrets only as {{credential:Title/item}} or a {variable}. AI Prompt / AI Agent cards: leave targetProvider / targetModel out (the user\'s own model is used); on an AI Agent card they are kept only when user_said quotes the user naming that model. ignore_error true: a reported error of the card does not fail the node.',
	'- set_workflow_settings {run_folders: true | false}: "Put each run\'s results in its own folder" (workflow tickets only; a Sub-Workflow uses the folder of the workflow run that calls it). On: every run gets a new folder under the workflow ticket (run-003_2026-12-14_0157); tickets the run creates go there (Ticket Path "." = the run folder, "sub/dir" a folder inside it), Python and Shell cards start inside it, and run-log.txt is written there. Off: everything goes to the workflow folder as before. New workflows start with it on; anyagent_get_workflow shows it as settings.run_folders.',
	'Node ids are given by anyagent_get_workflow; a node may also be named by its title when the title is unique.',
	'EXAMPLE, one call that builds a runnable two-step flow (cards take "title" and "settings"; Start holds no cards, so the Inputs card goes into the first step): {"operations": [{"op": "add_node", "id": "req", "title": "Requirements", "cards": [{"type": "parameters", "title": "Inputs", "settings": {"parameters": [{"name": "project", "default_value": "My Site"}]}}, {"type": "prompt", "title": "Write Spec", "variable": "spec_text", "settings": {"defaultContent": "Write the requirement spec of {project}"}}, {"type": "create_tickets", "title": "Create Spec Ticket", "settings": {"wfTicketType": "<template id>", "wfTicketTitle": "Spec of {project}", "wfTicketParams": {"content": "{spec_text}"}}}]}, {"op": "add_node", "id": "end", "title": "End", "shape": "end"}, {"op": "add_link", "from": "start", "to": "req"}, {"op": "add_link", "from": "req", "to": "end"}]}.',
	'BUILDING: give every step the cards that do its work (one add_node can carry all its cards; one call can add many nodes and links); a skeleton without cards only when the user asks for just the outline. The full building rules (tickets first, AI Agent permissions with user_said, limits with limits_reason) are in build_guide of anyagent_get_workflow_context.',
	'DOCUMENTS FROM A TEMPLATE (prefer this to an AI Agent card): in the step, an AI Prompt card writes the text, then a Create Tickets card (wfTicketType = the template id, wfTicketParams = the template\'s Inputs) makes the ticket, as in the EXAMPLE below. A template you created for a step is used only through such a Create Tickets card.',
	'Link conditions: no condition on all outgoing links of a node = they all run at the same time; "fail" / "no" / "reject" / "false" = only when the node before failed or was rejected (the error branch; a node that fails and has a "fail" link goes on along it instead of failing the run, its other links do not run); "yes" / "ok" / "always" / "success" / "true" / "pass" / "continue" always pass; other text is a Python expression over the variables, e.g. "attempt < 3". A loop is a link back to an earlier node: give it an exit (a conditioned link out, e.g. "attempt >= 3") and a conditioned link back (e.g. "attempt < 3").',
	'A run waits for a person ONLY at an Action Buttons card (type button_group, e.g. settings {"buttons": [{"label": "Approve"}, {"label": "Reject"}], "waitingPrompt": "Approve the release?"}, then links @review == \'Approve\' / @review == \'Reject\'); a node title or description never makes it wait. "Let the AI press these buttons" (allowAiPress) is the user\'s choice and cannot be set by the AI.',
	'After the save, the templates its Create Tickets cards (or Python CREATE_TICKETS calls) use are checked: {variables} their runnable cards use but do not define are added to their Inputs (the old version is kept in Version History; without the "Change templates" permission an AI Agent card changes none). {variables} the workflow uses but nothing sets are listed in undefined_variables (not an error).',
	'Returns: done, created (new node / link / card ids and variables), moved_down_to_avoid_overlap, the nodes and links after the change, and warnings (no Start, unreachable nodes, dead ends, loops without an exit, steps that need a person but have no Action Buttons card, missing required settings, duplicate variables, agent_missing_permission with the fix, and problems that stop every run: multiple_outputs, unclear_input, sub_workflow_cycle). Fix the warnings that are mistakes with another call; a warning that says "A run will NOT start" is always a mistake. Also, when they apply: templates_updated / templates_not_updated / tell_the_user (tell the user what was added to which template), permissions_granted / permissions_not_granted / stop_and_ask_the_user / limits_set / limits_adjusted / permissions_tell_the_user (say them in the answer; ask the user about the ones not granted), undefined_variables.',
	'Any component type may be used in a card, also one the user deleted in the Market (not installed): a card added with it installs it automatically and the result says installed: ["browser"]; tell the user it was installed.'
].join('\n');

/**
 * CI-169: the plain sentences the AI passes on to the user about the permissions anyagent_edit_workflow ticked on AI
 * Agent cards (under "What I added that you didn't mention") and the high-risk ones a person must tick.
 */
export function permissionsTellTheUser(granted: readonly IWorkflowPermissionGrant[], notGranted: readonly IWorkflowPermissionGrant[], limitsSet: readonly { readonly card: string; readonly values: Record<string, number>; readonly because: string }[] = [], limitsAdjusted: readonly { readonly card: string; readonly field: string; readonly asked: number; readonly now: number }[] = []): string {
	const parts: string[] = [];
	if (limitsSet.length > 0) {
		parts.push(`Say which limits you set and why: ${limitsSet.map(l => `card '${l.card}': ${Object.entries(l.values).map(([k, v]) => `${k} ${v}`).join(', ')} (${l.because})`).join('; ')}.`);
	}
	if (limitsAdjusted.length > 0) {
		// CI-191: 0 = no limit (steps and tokens have none unless the user asks)
		parts.push(`Kept the defaults instead of the limits you asked for: ${limitsAdjusted.map(a => `card '${a.card}' ${a.field} ${a.now === 0 ? 'no limit' : a.now} (not ${a.asked === 0 ? 'no limit' : a.asked})`).join('; ')}.`);
	}
	if (granted.length > 0) {
		parts.push(`List these under "${WHAT_I_ADDED_HEADING}": ${granted.map(g => `on card '${g.card}' I ticked "${g.label}" because ${g.because}${g.agentScope === 'workspace' ? ' (and set "Tickets the agent may change" to "Whole workspace", since a workflow step has no ticket of its own)' : ''}`).join('; ')}.`);
	}
	if (notGranted.length > 0) {
		parts.push(`Not ticked (high-risk, the user decides): ${notGranted.map(g => `card '${g.card}' needs "${g.label}"${g.because ? ` (${g.because})` : ''}`).join('; ')}. Explain to the user why each card needs it and ask them to press the button "Tick the missing permissions" in the yellow box on that card, or to say in the chat that it is allowed (then call update_card again with "user_said" quoting their words).${notGranted.some(g => g.askUserNow) ? ' For "Use other workspaces" / "Add workspaces": stop and ask now (stop_and_ask_the_user).' : ''}`);
	}
	return parts.join(' ');
}

export class EditWorkflowTool implements IToolImpl {

	constructor(private readonly deps: IWorkflowCanvasToolDeps) { }

	getToolData(): IToolData {
		return {
			id: EditWorkflowToolId,
			toolReferenceName: 'editWorkflow',
			displayName: localize('workflow.tool.editWorkflow.displayName', "Edit Workflow Canvas"),
			userDescription: localize('workflow.tool.editWorkflow.userDescription', "Add, change or remove nodes, links and cards of a workflow canvas"),
			modelDescription: EDIT_DESCRIPTION,
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.editSession,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_id: { type: 'string', description: WORKSPACE_ID_DESCRIPTION },
					ticket_id: { type: 'string', description: TICKET_ID_DESCRIPTION },
					operations: {
						type: 'array',
						description: 'The operations, applied in order, all or nothing (see the tool description).',
						items: {
							type: 'object',
							properties: {
								op: { type: 'string', enum: [...WORKFLOW_EDIT_OPS] },
								id: { type: 'string', description: 'add_node / add_link: your own id for the new node or link.' },
								node: { type: 'string', description: 'The node id (or its unique title).' },
								title: { type: 'string' },
								shape: { type: 'string', enum: ['start', 'end', 'step', 'decision', 'rect', 'circle', 'round-rect', 'diamond'] },
								description: { type: 'string', description: 'What the step should do, in plain words (shown on the canvas under the title).' },
								position: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } } },
								variables: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, initial_value: { type: 'string' }, expression: { type: 'string' } } } },
								cards: { type: 'array', items: { type: 'object' }, description: 'add_node: cards to put into the new node ({type, title, variable, settings, ignore_error, disabled, user_said, limits_reason}).' },
								from: { type: 'string' },
								to: { type: 'string' },
								link: { type: 'string', description: 'A link id.' },
								condition: { type: 'string' },
								card: { type: 'string', description: 'A card id or title within the node.' },
								type: { type: 'string', enum: aiWorkflowCardTypes() },
								variable: { type: 'string' },
								settings: { type: 'object' },
								ignore_error: { type: 'boolean' },
								disabled: { type: 'boolean' },
								index: { type: 'number', description: 'add_card: the place in the node (0 = first); default last.' },
								limits_reason: { type: 'string', description: 'add_card / update_card / a card in add_node: why you set the limits in settings (agentMaxSteps, agentTimeLimitSec, agentMaxTokens, shellTimeoutSec, httpTimeoutMs, pythonTimeoutSec): your estimate of the work, e.g. "8 tickets x 4 tool calls = about 32 steps". Recorded on the card and shown to people. On AI Agent cards set agentTimeLimitSec to fit the task and leave agentMaxSteps / agentMaxTokens out (no limit); a step or token number, a time below 1200 or a time of 0 (no limit) need user_said quoting the user.' },
								user_said: { type: 'string', description: 'add_card / update_card / a card in add_node (AI Agent cards only): the user\'s own words in this chat that allow the high-risk permissions you tick (delete, run, other workspaces, add workspaces), quoted. Recorded on the card as the reason. Without it, high-risk permissions you tick are not kept.' },
								width: { type: 'number', description: 'update_node: the node\'s width in canvas pixels (40 to 1600).' },
								height: { type: 'number', description: 'update_node: the node\'s height in canvas pixels (40 to 1600).' },
								scale: { type: 'number', description: 'update_node: multiplies the node\'s current size (1.5 = half again as big; 0.25 to 4).' },
								color: { type: 'string', description: 'update_node: the fill colour; update_link: the line colour (hex like "#10b981").' },
								text_color: { type: 'string', description: 'update_node: the text colour, hex like "#ffffff".' },
								first_title: { type: 'string', description: 'split_node: a new title for the first of the two nodes.' },
								first_description: { type: 'string', description: 'split_node: a new description for the first of the two nodes.' },
								move_cards: { type: 'array', items: { type: 'string' }, description: 'split_node: the card ids / titles that move to the new node.' },
								move_cards_from: { type: 'number', description: 'split_node: the index of the first card that moves to the new node (it and all after it).' },
								parts: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, id: { type: 'string' }, description: { type: 'string' }, cards: { type: 'array', items: { type: 'string' } } } }, description: 'split_node into 3+: the parts, the first is the node itself.' },
								nodes: { type: 'array', items: { type: 'string' }, description: 'merge_nodes / duplicate_nodes / align_nodes / distribute_nodes / layout_nodes: the node ids.' },
								keep_flow: { type: 'boolean', description: 'remove_node: link the nodes before it to the nodes after it.' },
								move_by: { type: 'object', properties: { dx: { type: 'number' }, dy: { type: 'number' } }, description: 'update_node: move by this many canvas pixels.' },
								text_style: { type: 'object', properties: { bold: { type: 'boolean' }, italic: { type: 'boolean' }, underline: { type: 'boolean' }, strikethrough: { type: 'boolean' }, align: { type: 'string', enum: ['left', 'center', 'right'] }, vertical_align: { type: 'string', enum: ['top', 'center', 'bottom'] } } },
								align: { type: 'string', enum: ['left', 'center', 'right', 'top', 'middle', 'bottom'] },
								direction: { type: 'string', enum: ['vertical', 'horizontal'] },
								gap: { type: 'number', description: 'distribute_nodes / layout_nodes: canvas pixels between nodes.' },
								offset: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, description: 'duplicate_nodes: where the copies go, relative to the originals.' },
								to_node: { type: 'string', description: 'move_card / copy_card: the node the card goes to.' },
								new_from: { type: 'string', description: 'update_link: the link now leaves from this node.' },
								new_to: { type: 'string', description: 'update_link: the link now goes to this node.' },
								reverse: { type: 'boolean', description: 'update_link: turn the link around.' },
								style: { type: 'string', enum: ['arrow-single', 'arrow-double', 'arrow-none', 'dashed'] },
								start: { type: 'string', description: 'add_loop: the first node of the loop.' },
								end: { type: 'string', description: 'add_loop: the last node of the loop.' },
								max: { type: 'number', description: 'add_loop: at most this many runs (default 3).' },
								until: { type: 'string', description: 'add_loop: a Python condition that ends the loop early, e.g. "ok == True".' },
								exit_to: { type: 'string', description: 'add_loop: where the flow goes when the loop ends.' },
								else_condition: { type: 'string', description: 'add_branch: the condition of the other way(s).' },
								rejoin: { type: 'string', description: 'add_branch: the node the new branch goes on to.' },
								run_folders: { type: 'boolean', description: 'set_workflow_settings: "Put each run\'s results in its own folder" on (true) or off (false).' }
							},
							required: ['op']
						}
					},
					worklog_record: { type: 'object', description: 'Optional: {user_request, update_summary, update_details, update_conclusion} for the ticket\'s work log. Each change is written to the work log anyway.' }
				},
				required: ['ticket_id', 'operations']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const tid = String(context.parameters?.ticket_id ?? '');
		const n = Array.isArray(context.parameters?.operations) ? context.parameters.operations.length : 0;
		return {
			invocationMessage: localize('workflow.tool.editWorkflow.invoking', "Changing workflow {0} ({1} operation(s))...", tid, n),
			pastTenseMessage: localize('workflow.tool.editWorkflow.done', "Changed workflow {0}", tid)
		};
	}

	/**
	 * CI-219: a subclass builds the operations from the canvas it read (anyagent_workflow_code): the canvas they apply to
	 * and the operations, or an error (nothing is changed).
	 */
	protected planEdits(canvasPart: unknown, params: Record<string, unknown> | undefined): { readonly ok: true; readonly base: unknown; readonly operations: unknown } | { readonly ok: false; readonly error: string } {
		return { ok: true, base: canvasPart, operations: params?.operations };
	}

	/** CI-219: what a subclass puts back after the operations were applied (before permissions are looked at). */
	protected finishEdits(result: IWorkflowEditResult): IWorkflowEditResult {
		return result;
	}

	/** CI-219: the error of operations that could not be applied, in the words of the caller. */
	protected editErrorText(error: string): string {
		return error;
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			let params = invocation.parameters as Record<string, unknown> | undefined;
			if (typeof params?.operations === 'string') {
				// CI-196 (ANYAG-0856): operations sent as JSON text (also double-escaped) are read as the list; text that is not
				// valid JSON is refused with where it breaks and one short example
				const read = parseJsonValueText(params.operations);
				if (!read.ok) {
					return toolError(operationsTextError(read));
				}
				params = { ...params, operations: read.value };
			}
			const target = await resolveWorkflowTarget(this.deps.resolver, params);
			if (typeof target === 'string') {
				return toolError(target);
			}
			const { fileService } = this.deps;
			let file = await readCanvas(fileService, target.fileUri);
			if (file.unreadable) {
				return toolError(`The canvas file of ${target.ticketId} is not valid JSON; nothing was changed. Open the workflow on the canvas to repair it.`);
			}
			let lock = readCanvasLock(file.raw);
			// CI-203 (ANYAG-0879, D3 / D5): the AI host that called this tool can ask the user (permission request)
			const canAsk = canAskUser(params);
			if (lock.locked && canAsk) {
				const answer = takeToolApproval(params, 'unlock_canvas');
				if (answer === undefined) {
					return toolResultError(toolApprovalNeededResult({
						kind: 'unlock_canvas',
						action: `Unlock the canvas of workflow ${target.ticketId} and change it`,
						why: `Workflow ${target.ticketId} is locked${lock.lockedBy ? ` (locked by ${lock.lockedBy}${lock.lockedAt ? ` at ${lock.lockedAt}` : ''})` : ''}, so its canvas can only be changed after it is unlocked.`,
						needs: 'your OK to unlock the canvas',
						allowLabel: 'Unlock canvas'
					}, { locked: true, ticket_id: target.ticketId }));
				}
				if (answer === 'deny') {
					return toolError(`Not run: the user did not allow unlocking workflow ${target.ticketId}, so its canvas was not changed. Go on without this change and do not try it another way; at the end, say what you could not change.`, { locked: true, ticket_id: target.ticketId, user_answer: 'not allowed' });
				}
				// the user's OK: unlocked like the Lock button does it (logged in the work log), then the same call goes on
				await setCanvasLockFile(fileService, target.fileUri, false, 'User (allowed in a permission request)');
				file = await readCanvas(fileService, target.fileUri);
				lock = readCanvasLock(file.raw);
			}
			if (lock.locked) {
				await reportBlockedCanvasWrite(fileService, target.fileUri, { source: SOURCE, change: 'edit the canvas', notificationService: this.deps.notificationService });
				return toolError(`Workflow ${target.ticketId} is locked${lock.lockedBy ? ` (locked by ${lock.lockedBy}${lock.lockedAt ? ` at ${lock.lockedAt}` : ''})` : ''}, so its canvas cannot be changed; nothing was changed. Ask the user to unlock it with the Lock button on the canvas toolbar, then try again.`, { locked: true, ticket_id: target.ticketId });
			}
			let base: unknown = file.raw;
			if (target.kind === 'workflow' && !file.exists) {
				base = emptyWorkflowCanvas();
			}
			if (target.kind === 'sub_workflow' && Array.isArray(params?.operations) && params.operations.some(o => !!o && typeof o === 'object' && (o as { op?: unknown }).op === 'set_workflow_settings')) {
				return toolError(`${target.ticketId} is a Sub-Workflow: it has no workflow settings (it puts its results into the run folder of the workflow run that calls it), so nothing was changed. Change the setting on the workflow that calls it.`, { ticket_id: target.ticketId });
			}
			const canvasPart = target.kind === 'sub_workflow' ? { nodes: (base as { nodes?: unknown })?.nodes ?? [], links: (base as { links?: unknown })?.links ?? [] } : base;
			const plan = this.planEdits(canvasPart, params);
			if (!plan.ok) {
				return toolError(plan.error, { ticket_id: target.ticketId });
			}
			// CI-283: a user_said the user did not type is taken out
			params = { ...params, operations: provenUserSaid(plan.operations, userWordsOf(params)) };
			let ticketTypes: readonly ITicketTypeTemplate[] | undefined;
			try {
				ticketTypes = await this.deps.listTicketTypes?.(target.workspaceUri);
			} catch {
				ticketTypes = undefined; // the types are then stored as given; the card settings still read them
			}
			let result = this.finishEdits(applyWorkflowEdits(plan.base, params?.operations, { ticketTypes }));
			if (!result.ok || !result.data) {
				return toolError(this.editErrorText(result.error ?? 'The operations could not be applied; nothing was changed.'), { ticket_id: target.ticketId });
			}
			// CI-203 (ANYAG-0879, D5): high-risk AI Agent permissions without the user's words: ask in the chat first (nothing
			// is saved yet); Allow: the same call saves them ticked; Don't allow: it saves without them (as before)
			let permissionAnswer: 'allow' | 'deny' | undefined;
			if (canAsk && result.notGranted?.length) {
				permissionAnswer = takeToolApproval(params, 'card_permissions');
				if (permissionAnswer === undefined) {
					const list = result.notGranted.map(g => `"${g.label}" on card '${g.card}'${g.because ? ` (${g.because})` : ''}`);
					return toolResultError(toolApprovalNeededResult({
						kind: 'card_permissions',
						action: `Let AI Agent card${new Set(result.notGranted.map(g => g.card)).size > 1 ? 's' : ''} ${[...new Set(result.notGranted.map(g => `'${g.card}'`))].join(', ')} of workflow ${target.ticketId} ${result.notGranted.map(g => (g.label || g.permission).toLowerCase()).join(', ')}`,
						why: `These permissions are high-risk, so the AI may tick them only with your OK: ${list.join('; ')}.`,
						needs: `your OK for ${result.notGranted.map(g => `"${g.label}"`).join(', ')}`,
						allowLabel: 'Allow these permissions'
					}, { ticket_id: target.ticketId, permissions_needed: result.notGranted }));
				}
				if (permissionAnswer === 'allow') {
					result = this.finishEdits(applyWorkflowEdits(plan.base, params?.operations, { ticketTypes, approvedByUser: true }));
					if (!result.ok || !result.data) {
						return toolError(this.editErrorText(result.error ?? 'The operations could not be applied; nothing was changed.'), { ticket_id: target.ticketId });
					}
				}
			}
			const next = result.data;
			if (target.kind === 'workflow') {
				await guardCanvasWrite(fileService, target.fileUri, next, { source: SOURCE, notificationService: this.deps.notificationService });
				await fileService.writeFile(target.fileUri, VSBuffer.fromString(serializeFlowchart(next)));
			} else {
				await this._writeSubWorkflow(target, base, next);
			}
			await this._log(target, params?.worklog_record, result.done);
			const warnings = await canvasWarnings(this.deps, target, next);
			// CI-164: the tickets this workflow creates must run on their own; the workflow's own cards' unknown names are listed
			const templates = await this._completeCreatedTicketTemplates(target, next, params?.[AI_MAY_CHANGE_TEMPLATES_PARAM] !== false);
			const undefinedVariables = findWorkflowUndefinedVariables(next);
			// UI-153: a card of a component that is not installed (deleted in the Market) installs it
			const marketInstall = await ensureComponentsInstalled(addedCardTypesOfWorkflowOps(params?.operations));
			const installedNote = installedComponentsSentence(marketInstall.installed);
			const tellTheUser = [...templates.updated.map(t => t.message), ...templates.notUpdated.map(t => t.reason), installedNote].filter(x => !!x).join(' ');
			// CI-177: the AI cards this call added / changed / removed (Agent Central names them for the user)
			const modelCards = workflowModelCards(target.ticketId, canvasPart, next);
			// CI-273: what the thinking strength of these cards really uses
			const thinking = cardThinkingStates(canvasCards(next, (modelCards?.cards ?? []).map(c => c.id)));
			const summary = {
				success: true,
				ticket_id: target.ticketId,
				kind: target.kind,
				done: result.done,
				created: result.created,
				...(result.placed.length ? { placed_automatically: result.placed } : {}),
				...(result.moved.length ? { moved_down_to_avoid_overlap: result.moved } : {}),
				nodes: next.nodes.map(n => ({ id: String(n.id), title: String(n.label), shape: n.type === 'diamond' ? 'decision' : n.type === 'circle' ? String(n.label).trim().toLowerCase() === 'start' ? 'start' : 'end' : 'step', cards: Array.isArray(n.pipeline) ? n.pipeline.length : 0, size: { width: Math.round(Number(n.width)), height: Math.round(Number(n.height)) }, ...(typeof n.description === 'string' ? { description: n.description } : {}) })),
				links: next.links.map(l => ({ id: String(l.id), from: String(l.from), to: String(l.to), ...(typeof l.label === 'string' && l.label ? { condition: l.label } : {}) })),
				warnings,
				// CI-174: "go on" words written as a condition ("Proceed") were stored as "always"
				...(result.conditionsFixed?.length ? { conditions_fixed: result.conditionsFixed } : {}),
				// CI-169: what this call ticked on AI Agent cards, and the high-risk permissions it left to a person
				...(result.granted?.length ? { permissions_granted: result.granted } : {}),
				...(result.notGranted?.length ? { permissions_not_granted: result.notGranted } : {}),
				...(result.limitsSet?.length ? { limits_set: result.limitsSet } : {}),
				// CI-176: AI Agent limits asked below the defaults without the user's words: the defaults were kept
				...(result.limitsAdjusted?.length ? { limits_adjusted: result.limitsAdjusted } : {}),
				...(result.granted?.length || result.notGranted?.length || result.limitsSet?.length ? { permissions_tell_the_user: permissionsTellTheUser(result.granted ?? [], result.notGranted ?? [], result.limitsSet ?? [], result.limitsAdjusted ?? []) } : {}),
				...(permissionAnswer === 'deny' ? { user_answer: 'The user did not allow the high-risk permissions (permissions_not_granted); the canvas was saved without them. Do not tick them again in this chat and do not ask again; say at the end which cards lack them.' } : {}),
				...(result.notGranted?.some(g => g.askUserNow) && permissionAnswer !== 'deny' ? { stop_and_ask_the_user: `Stop building and ask the user in the chat: ${result.notGranted.filter(g => g.askUserNow).map(g => `may card '${g.card}' ${g.permission === 'workspaces.read' ? 'use other workspaces' : 'add workspaces'}${g.because ? ` (${g.because})` : ''}?`).join(' ')} When they confirm, go on right away: update_card with the permission and "user_said" (their words), then finish the workflow.` } : {}),
				...(templates.updated.length ? { templates_updated: templates.updated } : {}),
				...(templates.notUpdated.length ? { templates_not_updated: templates.notUpdated } : {}),
				...(undefinedVariables.length ? { undefined_variables: undefinedVariables, undefined_variables_suggestion: UNDEFINED_WORKFLOW_VARIABLES_SUGGESTION } : {}),
				...(marketInstall.installed.length ? { installed: marketInstall.installed } : {}),
				...(marketInstall.error ? { install_error: marketInstall.error } : {}),
				...(tellTheUser ? { tell_the_user: tellTheUser } : {}),
				...(modelCards ? { model_cards: modelCards } : {}),
				...(thinking.length ? { thinking_strength: thinking } : {})
			};
			return toolResult(summary, `Changed workflow ${target.ticketId}: ${result.done.length} operation(s), ${next.nodes.length} node(s), ${next.links.length} link(s)${warnings.length ? `, ${warnings.length} warning(s)` : ''}${templates.updated.length ? `, Inputs added to ${templates.updated.length} template(s)` : ''}`);
		} catch (err) {
			return toolError(`${errorText(err)} Nothing was changed.`);
		}
	}

	/**
	 * CI-164: every template a Create Tickets step of the saved canvas names gets the Inputs its runnable cards use but
	 * no Input or card defines (planTemplateInputs, the CI-159 rules), saved with an explicit save so the old version is
	 * kept in its Version History. Only templates this workflow uses are read; a template that is complete is not
	 * written. A template whose card reads a part of an undefined value ({x.y}) is not changed (reported). Never throws.
	 */
	private async _completeCreatedTicketTemplates(target: IWorkflowTarget, next: unknown, mayChange: boolean): Promise<{ updated: ITemplateUpdated[]; notUpdated: ITemplateNotUpdated[] }> {
		const updated: ITemplateUpdated[] = [];
		const notUpdated: ITemplateNotUpdated[] = [];
		const store = this.deps.templates;
		const uses = collectCreateTicketsUses(next);
		if (!store || !uses.length) {
			return { updated, notUpdated };
		}
		let modules: ICustomModule[];
		try {
			modules = await store.list(target.workspaceUri);
		} catch (err) {
			return { updated, notUpdated: [{ template: uses.map(u => u.ticketType).join(', '), reason: `The templates could not be read, so the Inputs of the tickets this workflow creates were not checked. Original error: ${errorText(err)}` }] };
		}
		const groups = new Map<ICustomModule, ICreateTicketsUse[]>();
		for (const use of uses) {
			const mod = findTicketTypeTemplate(modules, use.ticketType);
			if (mod && !isWorkflowTicketType(mod.id) && !isSubWorkflowTicketType(mod.id)) {
				groups.set(mod, [...(groups.get(mod) ?? []), use]);
			}
		}
		const { fileService } = this.deps;
		for (const [mod, group] of groups) {
			const plan = planTemplateInputs(mod.fields);
			if (plan.refused) {
				notUpdated.push({ template: mod.id, reason: `Template "${mod.name || mod.id}" was not changed: ${plan.refused} Fix the template with anyagent_generate_custom_module.` });
				continue;
			}
			if (!plan.fields) {
				continue;
			}
			if (!mayChange) {
				// CI-164: an AI Agent card without the "Change templates" permission (templates.change)
				notUpdated.push({ template: mod.id, reason: noTemplatePermissionReason(mod.name || mod.id, plan.inputsAdded.map(a => a.name)) });
				continue;
			}
			try {
				const loc = await store.location(mod, target.workspaceUri);
				const listHistory = async () => (await fileService.exists(loc.historyDir)) ? ((await fileService.resolve(loc.historyDir)).children ?? []).filter(c => !c.isDirectory && /^v\d+_.*\.ya?ml$/.test(c.name)).map(c => c.name) : [];
				const before = new Set(await listHistory());
				const oldContent = (await fileService.exists(loc.file)) ? (await fileService.readFile(loc.file)).value : undefined;
				const changed: ICustomModule = { ...JSON.parse(JSON.stringify(mod)), fields: plan.fields };
				const source = templateSourceOf(mod);
				if (source) {
					setTemplateSource(changed, source); // a workspace copy is saved back to that copy
				}
				const all = modules.map(m => m === mod ? changed : m);
				await store.save(all, target.workspaceUri);
				modules = all;
				let backup = (await listHistory()).find(n => !before.has(n));
				if (!backup && oldContent) {
					// the save kept no copy (e.g. the file had been changed by hand since its last version): keep one here
					backup = `v${typeof mod.version === 'number' ? mod.version : 1}_${stamp(new Date())}.yaml`;
					await fileService.writeFile(URI.joinPath(loc.historyDir, backup), oldContent);
				}
				const names = plan.inputsAdded.map(a => a.name);
				const fill = templateFillInfo(names, group.map(u => ({ runVariables: runVariablesBefore(next, u.nodeId, u.stepIndex), givenParams: u.givenParams })));
				updated.push({
					template: mod.id,
					name: mod.name || mod.id,
					inputs_added: plan.inputsAdded,
					created_inputs_card: plan.createdInputsCard,
					...(backup ? { backup: URI.joinPath(loc.historyDir, backup).fsPath } : {}),
					created_by: group.map(u => `${u.nodeTitle} / ${u.card}`),
					filled_from_workflow_variables: fill.fromRun,
					given_by_create_tickets_params: fill.fromParams,
					new_tickets_need_values: fill.needValues,
					message: templateUpdateSentence(mod.name || mod.id, names, fill, plan.createdInputsCard, !!backup)
				});
			} catch (err) {
				notUpdated.push({ template: mod.id, reason: `Template "${mod.name || mod.id}" needs Inputs for ${plan.inputsAdded.map(a => `{${a.name}}`).join(', ')}, but it could not be saved, so it was not changed. Original error: ${errorText(err)}` });
			}
		}
		return { updated, notUpdated };
	}

	/** A Sub-Workflow keeps its canvas in its definition: nodes, links and the inputs / outputs they give, plus the ticket.md summary. */
	private async _writeSubWorkflow(target: IWorkflowTarget, base: unknown, next: { nodes: unknown[]; links: unknown[] }): Promise<void> {
		const { fileService } = this.deps;
		const def = normalizeSubWorkflowDefinition(base ?? { nodes: [] }, target.ticketId) ?? normalizeSubWorkflowDefinition({ nodes: [] }, target.ticketId)!;
		def.nodes = next.nodes;
		def.links = next.links;
		def.nodeIds = next.nodes.map(n => String((n as { id?: unknown }).id));
		if (this.deps.resolveIOContract) {
			const io = this.deps.resolveIOContract({ nodes: next.nodes, links: next.links });
			def.inputs = io.inputs;
			def.outputs = io.outputs;
		}
		def.updatedAt = Date.now();
		const text = serializeSubWorkflowDefinition(def);
		await guardCanvasWrite(fileService, target.fileUri, JSON.parse(text), { source: SOURCE, notificationService: this.deps.notificationService });
		await fileService.writeFile(target.fileUri, VSBuffer.fromString(text));
		const ticketMd = URI.joinPath(target.folder, '.agents', 'ticket.md');
		try {
			const content = (await fileService.readFile(ticketMd)).value.toString();
			const updated = applySubWorkflowMetadataToTicketMd(content, buildSubWorkflowTicketMetadata(def));
			if (updated !== content) {
				await fileService.writeFile(ticketMd, VSBuffer.fromString(updated));
			}
		} catch {
			// the summary in ticket.md is refreshed by the next canvas save
		}
	}

	private async _log(target: IWorkflowTarget, record: unknown, done: readonly string[]): Promise<void> {
		const r = (record && typeof record === 'object' ? record : {}) as Record<string, unknown>;
		const text = (v: unknown) => Array.isArray(v) ? v.map(x => `- ${String(x)}`).join('\n') : typeof v === 'string' ? v : undefined;
		try {
			await new TicketWorklogStorage(this.deps.fileService).saveWorklog(target.folder, {
				...(text(r.user_request) ? { user_request: text(r.user_request) } : {}),
				update_summary: text(r.update_summary) ?? `AI changed the workflow canvas of ${target.ticketId}`,
				update_details: [text(r.update_details), ...done.map(d => `- ${d}`)].filter(Boolean).join('\n'),
				...(text(r.update_conclusion) ? { update_conclusion: text(r.update_conclusion) } : {}),
				update_by: 'AI Agent'
			});
		} catch {
			// the canvas is saved; the work log entry is best effort
		}
	}
}

// -------------------------------------------------------------
// anyagent_get_workflow_context
// -------------------------------------------------------------
export class GetWorkflowContextTool implements IToolImpl {

	constructor(private readonly deps: IWorkflowCanvasToolDeps) { }

	getToolData(): IToolData {
		return {
			id: GetWorkflowContextToolId,
			toolReferenceName: 'getWorkflowContext',
			displayName: localize('workflow.tool.getWorkflowContext.displayName', "Read Workflow Context"),
			userDescription: localize('workflow.tool.getWorkflowContext.userDescription', "Read what is around a workflow: its files, nearby tickets, sub-workflows, card types and credential names"),
			modelDescription: 'Read what you need to know BEFORE you plan or build a workflow (read-only): the files in the workflow ticket\'s folder (name, size, a short preview of small text files; files that usually hold secrets, such as .env or keys, are listed by name only and never read), its parent ticket, the tickets next to it (siblings) and its child tickets, the Sub-Workflows inside it with their inputs and outputs and how to call them, the card types a node can hold (card_types: type, name, what it is for, its settings; * = needed to run), the NAMES of the user\'s credentials with their {{credential:Title/item}} reference (never a value), and the rules of a run (rules: Start, link conditions, loops, variables, the Action Buttons card as the only place a run waits for a person, and whether the AI may press it), and build_guide: the full rules for building a workflow (tickets first, documents from templates, AI Agent permissions, limits, what to cover). Call it first, then anyagent_get_workflow, then plan, then anyagent_edit_workflow.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.compass,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_id: { type: 'string', description: WORKSPACE_ID_DESCRIPTION },
					ticket_id: { type: 'string', description: TICKET_ID_DESCRIPTION }
				},
				required: ['ticket_id']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const tid = String(context.parameters?.ticket_id ?? '');
		return {
			invocationMessage: localize('workflow.tool.getWorkflowContext.invoking', "Reading what is around workflow {0}...", tid),
			pastTenseMessage: localize('workflow.tool.getWorkflowContext.done', "Read what is around workflow {0}", tid)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const target = await resolveWorkflowTarget(this.deps.resolver, invocation.parameters);
			if (typeof target === 'string') {
				return toolError(target);
			}
			const context = await buildWorkflowContextForAi({ fileService: this.deps.fileService, listCredentialNames: this.deps.listCredentialNames }, {
				workspaceFolder: target.workspaceUri,
				ticketFolder: target.folder,
				ticketId: target.ticketId,
				ticketType: target.ticketType
			});
			const files = Array.isArray(context.files) ? context.files.length : 0;
			// CI-173: the full building rules come with the context (the always-sent prompt keeps only the short ones)
			return toolResult({ build_guide: WORKFLOW_BUILD_GUIDE, ...context }, `Context of workflow ${target.ticketId}: ${files} file(s)`);
		} catch (err) {
			return toolError(errorText(err));
		}
	}
}
