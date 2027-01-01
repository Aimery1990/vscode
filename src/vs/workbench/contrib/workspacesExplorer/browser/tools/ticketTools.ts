/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { limitsOfToolCalls } from '../../../aiAgent/common/aiRunLimit.js';
import { COPY_VALUE_WORDS } from '../../../aiAgent/common/copyValue.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { localize } from '../../../../../nls.js';
import { IJSONSchema } from '../../../../../base/common/jsonSchema.js';
import { CountTokensCallback, IPreparedToolInvocation, IToolData, IToolImpl, IToolInvocation, IToolInvocationPreparationContext, IToolResult, ToolDataSource, ToolProgress } from '../../../chat/common/tools/languageModelToolsService.js';
import { compactToolData } from '../../../aiAgent/common/toolResultFit.js';
import { ITicketDeleteResult } from '../ticketRelationOps.js';
import { ITEM_LINES_RULE, normalizeWorklogRecordText } from '../../common/textItems.js';
import { runnableCardValuesToolText } from '../../../customModules/common/ticketCardValues.js';
import { removedParentPathError } from '../../common/ticketRelations.js';
import { TICKET_OVERVIEW_AT_CHARS, ticketReadForAi } from '../../common/ticketOverview.js';
import { ICreateTicketToolOptions, IDeleteTicketToolOptions, IGetTicketHistoryToolOptions, IManageAttachmentsToolOptions, IManageLinksToolOptions, IMoveTicketToolOptions, IOperateTicketTableToolOptions, IQueryWorkspaceTreeToolOptions, IUpdateTicketToolOptions, TicketDataEngine } from './ticketDataEngine.js';
import { provenUserSaid, userWordsOf } from '../../../aiAgent/common/userSaid.js';

export const GetTicketDataToolId = 'anyagent_get_ticket_data';
export const CreateTicketToolId = 'anyagent_create_ticket';
export const DeleteTicketToolId = 'anyagent_delete_ticket';
export const UpdateTicketToolId = 'anyagent_update_ticket';
export const ManageLinksToolId = 'anyagent_manage_links';
export const QueryWorkspaceTreeToolId = 'anyagent_query_workspace_tree';
export const OperateTicketTableToolId = 'anyagent_operate_ticket_table';
export const GetTicketHistoryToolId = 'anyagent_get_ticket_history';
export const MoveTicketToolId = 'anyagent_move_ticket';
export const CheckTicketRelationsToolId = 'anyagent_check_ticket_relations';
export const ManageAttachmentsToolId = 'anyagent_manage_attachments';

/** CI-136: what every ticket tool's workspace_id takes (doc 2.1). */
const WORKSPACE_ID_DESCRIPTION = 'The workspace: its root ticket ID (e.g. \'FNDJ1-0000\'), code (\'FNDJ1\'), name or absolute folder path. Optional: left out (or \'current\' / \'/\'), the workspace is found from the ticket ID\'s prefix, else the current workspace is used. A name that matches no workspace is an error listing the workspaces.';

function toolResult(data: unknown, message?: string): IToolResult {
	return {
		content: [{
			kind: 'text',
			value: typeof data === 'string' ? data : JSON.stringify(data, undefined, 2)
		}],
		toolResultMessage: message
	};
}

function errorText(err: unknown): string {
	const message = (err as { message?: unknown } | undefined)?.message;
	return message ? String(message) : String(err);
}

/** CI-118: a tool result that failed (or partly failed) but carries its full report. */
function toolFailure(data: unknown, errorMessage: string): IToolResult {
	return {
		content: [{
			kind: 'text',
			value: JSON.stringify({ error: errorMessage, ...(data && typeof data === 'object' ? data : { data }) }, undefined, 2)
		}],
		toolResultError: errorMessage,
		toolResultMessage: `Error: ${errorMessage}`
	};
}

function describeDeleteFailures(res: ITicketDeleteResult): string {
	const parts: string[] = [...res.errors];
	for (const f of res.references_failed) { parts.push(`${f.field} ${f.id} in ${f.ticket_id} not marked Invalid (${f.error})`); }
	for (const f of res.records_failed) { parts.push(`no change record on ${f.ticket_id} (${f.error})`); }
	for (const f of res.status_failed) { parts.push(`status of ${f.ticket_id} not set (${f.error})`); }
	return parts.join('; ') || 'unknown error';
}

/**
 * CI-121: the tool parameters with the prose of their worklog_record (user_request, update_summary, update_details,
 * update_conclusion) normalized to one list item per line; the changed fields are pushed to `changed`.
 */
function withNormalizedWorklog<T>(parameters: unknown, changed: string[]): T {
	const params = parameters as { worklog_record?: unknown } | undefined;
	if (!params || typeof params !== 'object' || !params.worklog_record) {
		return parameters as T;
	}
	const normalized: { worklog_record?: unknown } = { ...params, worklog_record: normalizeWorklogRecordText(params.worklog_record, changed) };
	return normalized as T;
}

/** CI-121: the result with the normalized inputs added to its `text_normalized` list (visible to the AI). */
function withTextNormalized<R extends object>(res: R, changed: readonly string[]): R {
	if (changed.length === 0) {
		return res;
	}
	return { ...res, text_normalized: [...((res as { text_normalized?: string[] }).text_normalized ?? []), ...changed] };
}

function toolError(errorMessage: string): IToolResult {
	return {
		content: [{
			kind: 'text',
			value: JSON.stringify({ error: errorMessage }, undefined, 2)
		}],
		toolResultError: errorMessage,
		toolResultMessage: `Error: ${errorMessage}`
	};
}

// -------------------------------------------------------------
// 1. anyagent_get_ticket_data
// -------------------------------------------------------------
export class GetTicketDataTool implements IToolImpl {

	constructor(
		private readonly ticketEngine: TicketDataEngine
	) { }

	getToolData(): IToolData {
		return {
			id: GetTicketDataToolId,
			toolReferenceName: 'getTicketData',
			displayName: localize('ticket.tool.get.displayName', "Get Ticket Data"),
			userDescription: localize('ticket.tool.get.userDescription', "Get ticket field values and schema metadata"),
			modelDescription: 'Retrieve actual values, field types, allowed scopes, and dynamically discovered direct children sub-tickets of a ticket. If field_path is omitted, returns the entire ticket values (including its labels; a ticket larger than ' + TICKET_OVERVIEW_AT_CHARS.toLocaleString('en-US') + ' characters comes as an overview instead: overview: true, its basics, summary, and \'fields\' with each field_path and its size; then read only the field you need, a card\'s whole value with field_path \'/Custom/<card>\' in one call, never its settings one by one) alongside its children list (the ticket folders directly inside this one), its parent (parent_ticket_path and parent_ticket_id: the ticket folder that contains this one, \'/\' and the workspace root ticket for a top-level ticket, both null for the workspace root ticket itself; parent and children always come from the folders, nothing stores them), complete YAML type schema definition, the ticket\'s status flow (status_flow: its template\'s statuses with their categories; a template without statuses uses the system default), and the workspace label definitions (workspace_labels). links has link_to, linked_by, depends_on (valid IDs only, comma separated, or \'None\'; depends_on: the IDs this ticket depends on), invalid_relations (entries marked \' (Invalid)\' because their ticket was deleted or removed, per field: {\'Link To\': [...], \'Linked By\': [...], \'Depends On\': [...]}, only fields that have any; they are no relations), run_after_dependencies (true / false: whether this ticket runs by itself once every ticket it depends on has a latest run that passed; false when it has no valid Depends On entry). run_after_children (top level, true / false: whether this ticket runs by itself once every child that counts has a latest run that passed; false when Follow Children is off). Depends On and Follow Children never change a ticket\'s status. An ID in these lists may name a ticket of another workspace. Secret values (an HTTP token, API key value, password, secret-looking header / query parameter / Shell environment value, browser variable value) typed as plain text in card values or card settings come back as \'••••\'; credential references {{credential:Title/item}} and {variables} are shown as they are. Values only show the current state: to learn what changed, when and by whom (User / AI Agent / Workflow), call anyagent_get_ticket_history (getTicketHistory). The whole-ticket read (no field_path) also has ticket_summary: the ticket\'s summary (.agents/summary.md: Goal, Current state, Key decisions, Open items, Recent changes; null when it has none yet), covers_until (the newest work log file it covers), updated, entries_after_summary (how many work log entries were written after it) and entries_after_summary_shown (the newest 20 of them, oldest first, each cut to 2000 characters); and related_ticket_summaries: the summaries of its parent, children and linked tickets (Link To, Linked By, Depends On; same workspace only) that have one (the summary only). A summary is made by itself after 10 new work log entries and when the status becomes Done / Removed, with the model set as Default Model in Settings > AI LLM Providers. refresh_summary: true makes the summary now (old summary + the entries after it) before reading; the result then has summary_refresh (status made / no-model / no-new-entries / failed and a message; failed keeps the original error).',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.search,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_id: {
						type: 'string',
						description: WORKSPACE_ID_DESCRIPTION
					},
					ticket_id: {
						type: 'string',
						description: 'The target ticket: its ID (e.g. \'FNDJ1-0001\'), its Ticket Path (e.g. \'FNDJ1-0006/FNDJ1-0001\'; use it when the same ID exists in more than one folder), or the root \'FNDJ1-0000\'.'
					},
					field_path: {
						type: 'string',
						description: 'Optional target path (e.g. \'/Status\', \'/Attributes/Priority\', \'/Ticket Path\', \'/Parent Ticket Path\', \'/Parent Ticket ID\', \'/Link To\', \'/Linked By\', \'/Depends On\', \'/Run After Dependencies\', \'/Run After Children\', \'/Custom/education/LU Edu/degree\', \'/Custom/education\'). A field the ticket does not have is an error listing the readable fields.'
					},
					refresh_summary: {
						type: 'boolean',
						description: 'Optional (default false). true: make the ticket\'s summary (.agents/summary.md) now from the old summary and the work log entries written after it, with the Default Model, and wait for it before reading. Not with field_path. The result has summary_refresh: status made, no-model (no AI model is set up), no-new-entries (nothing new since the last summary) or failed (with the original error).'
					}
				},
				required: ['ticket_id']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const ticketId = context.parameters?.ticket_id || '';
		return {
			invocationMessage: localize('ticket.tool.get.invoking', "Fetching ticket data for {0}...", ticketId),
			pastTenseMessage: localize('ticket.tool.get.done', "Fetched ticket data for {0}", ticketId)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const { workspace_id, ticket_id, field_path, refresh_summary } = invocation.parameters;
			const parentPathError = removedParentPathError(invocation.parameters);
			if (parentPathError) {
				return toolError(parentPathError);
			}
			if (!ticket_id) {
				return toolError('\'ticket_id\' is required: the ticket ID (e.g. \'DEMO-0003\') or Ticket Path (e.g. \'DEMO-0001/DEMO-0003\').');
			}
			// CI-53: the result names the exact ticket that answered (ticket_id + ticket_path), also for a field_path
			// CI-148: binary data (inline audio, images) and cached query rows of the template are left out
			const refresh = refresh_summary === true || refresh_summary === 'true';
			if (refresh && field_path) {
				return toolError('refresh_summary works only when the whole ticket is read: leave out field_path.');
			}
			// CI-163: refresh_summary makes the summary first (the read below then has it)
			const refreshed = refresh ? await this.ticketEngine.refreshTicketSummary(workspace_id, ticket_id) : undefined;
			const data = compactToolData(await this.ticketEngine.getTicketDataForTool(workspace_id, ticket_id, field_path));
			const withRefresh = refreshed ? { summary_refresh: { status: refreshed.status, message: refreshed.message, ...(refreshed.status === 'failed' ? { error: refreshed.error } : {}) }, ...data } : data;
			// UI-185: a very large whole ticket comes as an overview (basics, summary, fields with sizes and field_path)
			const out = field_path ? withRefresh : ticketReadForAi(withRefresh);
			return toolResult(out, `Retrieved ${field_path ? `${field_path} of ` : out.overview ? 'an overview of ' : 'data for '}ticket ${data.ticket_id} (${data.ticket_path})${refreshed ? ` (summary: ${refreshed.status})` : ''}`);
		} catch (err) {
			return toolError(errorText(err));
		}
	}
}

// -------------------------------------------------------------
// 2. anyagent_create_ticket
// -------------------------------------------------------------
export class CreateTicketTool implements IToolImpl {

	constructor(
		private readonly ticketEngine: TicketDataEngine
	) { }

	getToolData(): IToolData {
		return {
			id: CreateTicketToolId,
			toolReferenceName: 'createTicket',
			displayName: localize('ticket.tool.create.displayName', "Create Ticket"),
			userDescription: localize('ticket.tool.create.userDescription', "Create a new ticket and initialize its standard files"),
			modelDescription: 'Create a new ticket of any type (any template id in ticket_type, or \'freestyle\') as a CHILD of a given ticket (parent_ticket: the parent\'s ID or Ticket Path; the parent may be of any type too), or at the workspace root (parent_ticket \'/\'); the new ticket folder is created in the parent\'s folder, which is what makes it a child (nothing else records the relation). Automatically initializes all 4 MD files (.agents/README.md, ticket.md, instruction.md, worklog.md), sets status (defaulting to the initial status of the ticket type\'s template, e.g. Todo; a status not in the template is kept with a status_warning), and writes the mandatory initial record to worklog.md. A template deleted from the global templates: if this workspace still has its own copy, the ticket is created from that copy and the result has a template_warning saying so; if the workspace has no copy either, it is an error naming the deleted template and listing the available templates, and nothing is created.' + ' ' + COPY_VALUE_WORDS,
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.plus,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_id: {
						type: 'string',
						description: WORKSPACE_ID_DESCRIPTION
					},
					parent_ticket: {
						type: 'string',
						description: 'Where to create the ticket: the ID (e.g. \'FNDJ1-0001\') or Ticket Path (e.g. \'FNDJ1-0001/FNDJ1-0004\'; required when the same ID exists in more than one folder) of the ticket to create under, or \'/\' for the workspace root. Replaces the former parent_path (passing parent_path is an error).'
					},
					ticket_type: {
						type: 'string',
						description: 'Entity type matching an existing type definition (e.g. \'job\', \'task\', \'note\', \'resume\', \'education\'). \'freestyle\' (CI-189): a Freestyle ticket whose cards you give in \'cards\' (no template needed). \'sub_workflow\' creates a reusable sub-workflow: parent_ticket must be a workflow ticket (or inside one); pass its definition in sub_workflow_definition.'
					},
					title: {
						type: 'string',
						description: 'Mandatory business title for README.md.'
					},
					cards: {
						type: 'array',
						description: 'ticket_type \'freestyle\' only (CI-189): the cards of the new ticket, in run order: [{"type": "shell", "title": "Count", "settings": {"shellScript": "wc -l a.txt"}, "variable_name": "count"}, {"type": "python", "title": "Double", "settings": {"pythonCode": "OUTPUT = int(str(count).split()[0]) * 2"}}]. settings = the component\'s settings (anyagent_get_component_spec); a later card uses an earlier card\'s output as {variable_name}. Run it with anyagent_run_ticket.',
						items: { type: 'object' }
					},
					sub_workflow_definition: {
						type: 'object',
						description: 'Only for ticket_type \'sub_workflow\' (optional; an object or its JSON text): {name, nodes, links, inputs, outputs}. nodes: canvas nodes as in workflow_flowchart.json, each {id (unique, required), type: \'circle\' (start / end) | \'round-rect\' (a step) | \'rect\' | \'diamond\', label, x, y, width, height, pipeline?: [{id, type: \'component\', label, component: {id, type, label, outputVariableName, ...the component\'s settings, e.g. pythonCode for python, defaultUserPrompt for prompt}}]}. links: [{id, from, to}] between node ids. inputs: [{name (required), label, defaultValue}] (the values a Call Sub-Workflow step passes in). outputs: [{varName or label (one required), label, defaultFormat}] (what the sub-workflow returns). Only node ids, links, input names and output names are checked; other node content is stored as given. Omit it for an empty sub-workflow. The ticket ID it gets is what Call Sub-Workflow steps use. Example: {"name":"Greet","nodes":[{"id":"start","type":"circle","label":"Start","x":40,"y":200,"width":64,"height":64},{"id":"hello","type":"round-rect","label":"Hello","x":160,"y":190,"width":200,"height":90,"pipeline":[{"id":"step_hello","type":"component","label":"Hello","component":{"id":"comp_hello","type":"python","label":"Hello","outputVariableName":"greeting","pythonCode":"OUTPUT = \'Hello \' + str(TICKET_CONTEXT.get(\'name\'))"}}]},{"id":"end","type":"circle","label":"End","x":420,"y":200,"width":64,"height":64}],"links":[{"id":"l1","from":"start","to":"hello"},{"id":"l2","from":"hello","to":"end"}],"inputs":[{"name":"name","label":"Name","defaultValue":"World"}],"outputs":[{"varName":"greeting","label":"Greeting","defaultFormat":"text"}]}'
					},
					description: {
						type: 'string',
						description: `Optional detailed description text. ${ITEM_LINES_RULE}`
					},
					status: {
						type: 'string',
						description: 'Initial status name, one of the ticket type\'s template statuses. If omitted, defaults to the template\'s initial status (its first Todo-category status; a template without statuses uses the system default: Todo).'
					},
					priority: {
						type: 'string',
						enum: ['Very High', 'High', 'Medium', 'Low', 'Very Low'],
						default: 'Medium',
						description: 'Priority level. Defaults to \'Medium\'.'
					},
					labels: {
						type: 'array',
						items: { type: 'string' },
						description: 'Optional label names for the ticket (e.g. [\'bug\', \'urgent\']). Prefer the workspace labels (workspace_labels in getTicketData); other names are stored but shown in a neutral color. Names cannot contain commas.'
					},
					ticket_prompt: {
						type: 'string',
						description: `Optional custom prompt tailored specifically for this ticket instance. ${ITEM_LINES_RULE}`
					},
					link_to: {
						type: 'string',
						description: 'Optional comma-separated Ticket IDs to link to (e.g. \'FNDJ1-0002\').'
					},
					attachments: {
						type: 'array',
						items: { type: 'string' },
						description: 'Optional: absolute paths of files on this computer (e.g. \'/Users/me/Documents/cv.pdf\'; a file:// URI or ~/... also works) to copy into the new ticket\'s attachments/ folder, each a regular file of at most 100 MB (no folders, no symbolic links, no web addresses: nothing is downloaded); two files with the same name are an error. The files are put on the template\'s Attachment card when it has exactly one (several: name it in attachment_card; none: the files are only copied). A bad path is an error and nothing is created. The result lists attachments_added ({name, size, card}). When an AI (Agent Central, an AI Agent card) calls this, each file must be inside the folders it may use (Agent Central: its folders and the open workspaces; an AI Agent card: \'Folders the agent may use\'); for a file outside them AnyAgent asks the user (Allow once / Always allow: add the file\'s folder / Don\'t allow) and then runs this same call; files that likely hold secrets (.env, keys) are always refused.'
					},
					attachment_card: {
						type: 'string',
						description: 'Optional, only with attachments: the Attachment card (title or id, case-insensitive) that gets the files. Needed when the template has more than one Attachment card; a name that is not an Attachment card of the template is an error listing them, and nothing is created.'
					},
					custom_values: {
						type: 'object',
						description: `Initial card values: { "<card title or id>": value }. Each key must be a card of the ticket type's template (stored under the card title); an unknown key is an error listing the template's cards (title, id, type) and nothing is created. Exceptions: a type with no template found stores the keys as given, and a built-in type (job, task, note, ...) stores unknown keys as extra values; both are listed in new_custom_fields. Values per card type: text / textarea: string (${ITEM_LINES_RULE}); number: number or numeric text (template min / max / precision enforced); select: one option (text); multiselect: list of options, e.g. ["A", "B"] (stored as a JSON list); switch: true / false; date: 'YYYY-MM-DD'; time: 'HH:MM'; datetime: 'YYYY-MM-DDTHH:MM'; date_range / time_range / datetime_range: one text 'start ~ end' (an object {start, end} is an error). A wrong value is an error naming the accepted form. Runnable cards (prompt, python, shell, http_request, browser, check, git, ssh, tts, media_player, voice_note): their JSON is checked like anyagent_update_ticket's (its description lists each card's keys; an unknown key or wrong type is an error). Inputs (parameters): an object keyed by the card's parameter names. attachment: [{"name": "cv.pdf"}] or ["cv.pdf"]: only files passed in attachments (they are in the new ticket's attachments/ folder) go on the card; any other name is listed in missing_attachments and left out. Any other card (table, dynamic_list, ...): an object or list is stored as one-line JSON text, anything else as text, unchecked. A {variable} placeholder is accepted as it is. Not used for 'sub_workflow' (any key but 'definition' is an error).`
					},
					worklog_record: {
						type: 'object',
						description: `Mandatory initial execution log written to worklog.md. Its text fields: ${ITEM_LINES_RULE}`,
						properties: {
							user_request: { type: 'string', description: 'Polished and clear user requirement in fluent language.' },
							update_summary: { type: 'string', description: '1-sentence summary of ticket creation.' },
							update_details: { type: 'string', description: 'Detailed bullet points of initial parameters and assigned values.' },
							update_conclusion: { type: 'string', description: 'Evaluation confirming successful ticket initialization.' },
							commit: {
								type: 'object',
								description: 'Explicit git commit info if code was committed during this task, or omitted/null if no commit was performed.',
								properties: {
									repo: { type: 'string' },
									branch: { type: 'string' },
									commit_id: { type: 'string' },
									comment: { type: 'string' },
									committed_by: { type: 'string' }
								}
							}
						},
						required: ['user_request', 'update_summary', 'update_details', 'update_conclusion']
					}
				},
				required: ['parent_ticket', 'ticket_type', 'title', 'worklog_record']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const title = context.parameters?.title || 'new ticket';
		return {
			invocationMessage: localize('ticket.tool.create.invoking', "Creating ticket '{0}'...", title),
			pastTenseMessage: localize('ticket.tool.create.done', "Created ticket '{0}'", title)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const worklogNormalized: string[] = [];
			const res = withTextNormalized(await this.ticketEngine.createTicket(withNormalizedWorklog<ICreateTicketToolOptions>(provenUserSaid(invocation.parameters, userWordsOf(invocation.parameters)), worklogNormalized), { normalizeAiText: true }), worklogNormalized);
			return toolResult(res, `Ticket '${res.ticket_id}' (${res.title}) created successfully.`);
		} catch (err) {
			return toolError(errorText(err));
		}
	}
}

// -------------------------------------------------------------
// 3. anyagent_delete_ticket
// -------------------------------------------------------------
export class DeleteTicketTool implements IToolImpl {

	constructor(
		private readonly ticketEngine: TicketDataEngine
	) { }

	getToolData(): IToolData {
		return {
			id: DeleteTicketToolId,
			toolReferenceName: 'deleteTicket',
			displayName: localize('ticket.tool.delete.displayName', "Delete Ticket"),
			userDescription: localize('ticket.tool.delete.userDescription', "Remove a ticket (and its child tickets) or move it to the Trash, cleaning the references to them"),
			modelDescription: 'Remove a ticket from its workspace (default: it and all its child tickets get their template\'s Removed status) or, with move_to_trash true, move its folder (children included) to the OS Trash. Before that, the entries naming the ticket or any child ticket in Link To, Linked By and Depends On of all other tickets (of this workspace and of the other managed workspaces; in another workspace only an entry whose ID is no ticket of that workspace itself) are NOT removed but marked invalid: the ID stays with the marker \' (Invalid)\' (e.g. \'- **Depends On**: ANYAG-0002, ANYAG-0003 (Invalid)\'), so the relation and its type stay visible; without move_to_trash the deleted tickets\' own entries naming surviving tickets are marked too (their files stay). An invalid entry is no relation: it is not reported by the relation check and not used for the run order; entries already invalid stay as they are. The deletion is recorded in the change history of the ticket and of each child (the parent ticket is not changed). worklog_record is appended to the ticket\'s worklog.md first. ticket_id may be the ticket ID or its path (e.g. \'FNDJ1-0006/FNDJ1-0001\'). The result lists references_invalidated (each marked entry: ticket_id, ticket_path, field, id, and workspace_id when the ticket is in another workspace), references_failed (each entry not marked, same fields plus error), unresolved_references, records_written and status_failed; success is false (a tool error) when any step failed, partial true when some steps were done. The workspace root ticket cannot be deleted.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.trash,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_id: {
						type: 'string',
						description: WORKSPACE_ID_DESCRIPTION
					},
					ticket_id: {
						type: 'string',
						description: 'The ticket to remove: its ID (e.g. \'FNDJ1-0004\') or its Ticket Path (e.g. \'FNDJ1-0006/FNDJ1-0001\'; use it when the same ID exists in more than one folder).'
					},
					move_to_trash: {
						type: 'boolean',
						description: 'Optional. When true, moves the ticket folder (with its child tickets) to the OS Trash after the reference cleanup; a failure to trash is an error. Default false: mark the ticket and its children Removed.'
					},
					worklog_record: {
						type: 'object',
						description: `Mandatory execution log appended to worklog.md of the removed ticket (the children get an automatic change record). Its text fields: ${ITEM_LINES_RULE}`,
						properties: {
							user_request: { type: 'string', description: 'User requirement explaining why the ticket is being removed.' },
							update_summary: { type: 'string', description: '1-sentence summary of removal.' },
							update_details: { type: 'string', description: 'Details of removed entity, cascaded child tickets, and unlinked references.' },
							update_conclusion: { type: 'string', description: 'Confirmation of safe removal and link cleanup.' },
							commit: {
								type: 'object',
								description: 'Explicit git commit info if code was committed during this task, or omitted/null if no commit was performed.',
								properties: {
									repo: { type: 'string' },
									branch: { type: 'string' },
									commit_id: { type: 'string' },
									comment: { type: 'string' },
									committed_by: { type: 'string' }
								}
							}
						},
						required: ['user_request', 'update_summary', 'update_details', 'update_conclusion']
					}
				},
				required: ['ticket_id', 'worklog_record']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const ticketId = context.parameters?.ticket_id || '';
		return {
			invocationMessage: localize('ticket.tool.delete.invoking', "Removing ticket {0} from active workspace...", ticketId),
			pastTenseMessage: localize('ticket.tool.delete.done', "Removed ticket {0}", ticketId)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const worklogNormalized: string[] = [];
			const res = withTextNormalized(await this.ticketEngine.deleteTicket(withNormalizedWorklog<IDeleteTicketToolOptions>(invocation.parameters, worklogNormalized)), worklogNormalized);
			const children = res.cascaded_child_tickets.length > 0 ? ` with ${res.cascaded_child_tickets.length} child ticket(s)` : '';
			const markedIn = new Set(res.references_invalidated.map(r => r.ticket_path)).size;
			const refs = `${res.references_invalidated.length} relation entr${res.references_invalidated.length === 1 ? 'y' : 'ies'} marked Invalid on ${markedIn} ticket(s)`;
			if (!res.success) {
				// CI-118: a failed or partly failed delete is a tool error (with the full report), never a silent success
				return toolFailure(res, `Delete of '${res.ticket_id}' ${res.partial ? 'partly failed' : 'failed'}: ${describeDeleteFailures(res)}`);
			}
			const msg = res.moved_to_os_trash
				? `Ticket '${res.ticket_id}'${children} moved to the OS Trash; ${refs}.`
				: `Ticket '${res.ticket_id}'${children} marked as '${res.status_set_to}'; ${refs}.`;
			return toolResult(res, msg);
		} catch (err) {
			return toolError(errorText(err));
		}
	}
}

// -------------------------------------------------------------
// 4. anyagent_update_ticket
// -------------------------------------------------------------
export class UpdateTicketTool implements IToolImpl {

	constructor(
		private readonly ticketEngine: TicketDataEngine
	) { }

	getToolData(): IToolData {
		return {
			id: UpdateTicketToolId,
			toolReferenceName: 'updateTicket',
			displayName: localize('ticket.tool.update.displayName', "Update Ticket"),
			userDescription: localize('ticket.tool.update.userDescription', "Update standard fields, prompts, custom properties, or dynamic cards"),
			modelDescription: 'Update or clear standard attributes, prompts, custom fields, and dynamic list cards using exact field paths (e.g. /Custom/education/LU Edu/degree or /Custom/education/add), labels, and the "Independent from Parent" flag (independent_from_parent: true makes the ticket not count toward its parent\'s completion, e.g. test fixtures). Automatically appends structured execution details into worklog.md. A select field takes exactly one of its template\'s options. Field values carry no meaning of their own: setting a field (e.g. a select to "Error") never makes a run succeed or fail; only a component error or a Check (Assert) card that does not pass does. A Check (Assert) card (type check) keeps the ticket\'s own settings as a JSON value {"checkValue": "{checkout_nope}", "checkMode": "text", "checkCriteria": {"conditions": [{"op": "contains", "value": "did not match", "ignoreCase": true}]}} (number mode: {"equals": N} or {"min", "minInclusive", "max", "maxInclusive"}); they win over the template. "Ignore error" (ignoreError: true) is a setting of the card in the template / Freestyle structure (template tool config), not a ticket value. /Custom/<card> must name a card of the ticket (its title or id, case-insensitive): an unknown card is an error listing the ticket\'s cards (title, id, type) and nothing is written. Only a ticket without a template, or of a built-in type (job, task, note, ...; its page shows extra values as cards), stores an unknown key as a new value (listed in new_custom_fields). A Freestyle ticket\'s cards (add, move, remove, or an AI Agent card\'s goal, rules, tools, folders, model and limits) are changed with anyagent_edit_components. A /Custom/<list>/... path that finds no entry, sub-field or item to change is an error too. Writing /Custom/<card> replaces the card\'s whole stored value: to change one property of a JSON value, read it first (anyagent_get_ticket_data with field_path \'/Custom/<card>\'), change it, and write the whole object back.' + ' ' + COPY_VALUE_WORDS,
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.edit,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_id: {
						type: 'string',
						description: WORKSPACE_ID_DESCRIPTION
					},
					ticket_id: {
						type: 'string',
						description: 'The ticket to update: its ID (e.g. \'FNDJ1-0001\') or its Ticket Path (e.g. \'FNDJ1-0006/FNDJ1-0001\'; use it when the same ID exists in more than one folder).'
					},
					updates: {
						type: 'object',
						description: 'Path-to-value map. Set value to null to clear a field or delete a dynamic list card. Text of /Description, /Instructions/* and text / textarea cards: ' + ITEM_LINES_RULE + ' Path rules:\n- Standard fields: \'/Title\': \'New Title\', \'/Status\': \'In Dev\', \'/Priority\': \'High\', \'/Labels\': [\'bug\', \'urgent\']\n- Not writable: \'/Ticket Path\', \'/Parent Path\', \'/Sub Tickets\' (an error: the parent is the folder that contains the ticket; use anyagent_move_ticket to move it)\n- Instruction prompt: \'/Instructions/Ticket Prompt\': \'Specific rules...\'\n- Clear field: \'/Custom/expected_salary\': null\n- Dynamic list update item: \'/Custom/education/LU Edu/degree\': \'Master of Computer Science\'\n- Dynamic list delete card: \'/Custom/education/HNU Edu\': null\n- Dynamic list add new card: \'/Custom/education/add\': { \'key\': \'Stanford Edu\', \'school\': \'Stanford University\', \'degree\': \'PhD\', \'period\': \'2026-09 ~ 2030-06\' }\nValue of \'/Custom/<card>\' per card type (checked types give an error naming the accepted form):\n- text / textarea: a string (a value with line breaks or over 3 KB is kept in .agents/fields/<key>.txt; the ticket page shows it on one line)\n- number: a number (template min / max / precision enforced); select: one of its options; multiselect: a list of options [\'A\', \'B\']; switch: true / false\n- date: \'2026-12-05\'; time: \'09:30\'; datetime: \'2026-12-05T09:30\'; date_range / time_range / datetime_range: one text \'2026-12-01 ~ 2026-12-05\' (an object {start, end} is an error)\n- dynamic_list (Container): a JSON list of entries [{\'<sub-field title>\': value, ...}] (write the whole list), or one entry with \'/Custom/<list>/add\'\n- attachment: [{\'name\': \'cv.pdf\'}] (the size is read from the file); only files already in the ticket\'s attachments/ folder go on the card: a missing file is listed in missing_attachments and left out (not linked). To copy a file from this computer into the ticket use anyagent_manage_attachments. /remove takes an item off the card and its Attachments Links line (the file stays)\n- table (Data Table): use anyagent_operate_ticket_table; \'/Custom/<table>/add\': {row} or [rows] appends rows (an empty table gets {columns, rows}; the bound SQLite file is not touched)\n' + runnableCardValuesToolText() + '- parameters (Inputs): {\'<parameter name>\': value} (an object; every key must be a parameter of the card)\n- button_group, output, display, create_tickets, run_tickets, get_ticket, get_tickets, get_outputs, sub_workflow: the value is the last result, written by a click or a run; their settings are in the template, not in this value'
					},
					labels: {
						type: 'array',
						items: { type: 'string' },
						description: 'Optional: replaces the ticket\'s labels with these label names ([] removes all labels). Prefer the workspace labels (workspace_labels in getTicketData); other names are stored but shown in a neutral color. Pass `updates` and / or `labels`.'
					},
					independent_from_parent: {
						type: 'boolean',
						description: 'Optional: the ticket\'s "Independent from Parent" flag (default false). true: the ticket does not count as one of its parent\'s children for Follow Children, e.g. a test fixture under a test case. false: it counts again. Neither value changes any ticket\'s status (a ticket\'s status comes only from its own run). Stored in ticket.md as `- **Independent from Parent**: Yes` (line removed when false). Not for workspace root tickets. Can also be passed in `updates` as \'/Independent from Parent\': true / false.'
					},
					run_after_dependencies: {
						type: 'boolean',
						description: 'Optional: the ticket\'s "Run this ticket after the tickets above finish" switch (Run After Dependencies). true (the default when the ticket has Depends On entries): when every ticket it depends on has a latest run that passed, and one of those runs is newer than this ticket\'s last run, this ticket runs (a normal run, recorded as Workflow "after <ID> finished"). false: it never runs by itself. It never changes any status (the run\'s own result does). Stored in ticket.md as `- **Run After Dependencies**: On` / `Off`. Not for workspace root tickets. Can also be passed in `updates` as \'/Run After Dependencies\': true / false.'
					},
					run_after_children: {
						type: 'boolean',
						description: 'Optional: the ticket\'s "Run this ticket after its children finish" switch (Run After Children). true (the default when Follow Children is on): when every child that counts (not Independent from Parent, not Removed / Archived) has a latest run that passed, and one of those runs is newer than this ticket\'s last run, this ticket runs. false: it never runs by itself. It never changes any status. Stored in ticket.md as `- **Run After Children**: On` / `Off`. Not for workspace root tickets. Can also be passed in `updates` as \'/Run After Children\': true / false.'
					},
					worklog_record: {
						type: 'object',
						description: `Mandatory execution log to append to worklog.md. Its text fields: ${ITEM_LINES_RULE}`,
						properties: {
							user_request: { type: 'string', description: 'Polished, fluent user requirement in clean language.' },
							update_summary: { type: 'string', description: '1-sentence concise summary of modifications.' },
							update_details: { type: 'string', description: 'Detailed bullet points of modified fields and files.' },
							update_conclusion: { type: 'string', description: 'Evaluation comparing user request vs actual outcome.' },
							commit: {
								type: 'object',
								description: 'Explicit git commit info if code was committed during this task, or omitted/null if no commit was performed.',
								properties: {
									repo: { type: 'string' },
									branch: { type: 'string' },
									commit_id: { type: 'string' },
									comment: { type: 'string' },
									committed_by: { type: 'string' }
								}
							}
						},
						required: ['user_request', 'update_summary', 'update_details', 'update_conclusion']
					}
				},
				required: ['ticket_id', 'worklog_record']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const ticketId = context.parameters?.ticket_id || '';
		return {
			invocationMessage: localize('ticket.tool.update.invoking', "Updating ticket {0}...", ticketId),
			pastTenseMessage: localize('ticket.tool.update.done', "Updated ticket {0}", ticketId)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const worklogNormalized: string[] = [];
			const res = withTextNormalized(await this.ticketEngine.updateTicket(withNormalizedWorklog<IUpdateTicketToolOptions>(provenUserSaid(invocation.parameters, userWordsOf(invocation.parameters)), worklogNormalized), { normalizeAiText: true }), worklogNormalized);
			const missing = res.missing_attachments;
			// CI-53: the confirmation names the exact ticket that was changed and the status change
			const where = `Ticket '${res.ticket_id}' (${res.ticket_path})`;
			const status = res.status_change ? ` Status: ${res.status_change.from || '(none)'} -> ${res.status_change.to}.` : '';
			return toolResult(res, missing && missing.length > 0
				? `${where} updated, but attachment file(s) are missing: ${missing.join(', ')}.${status}`
				: `${where} updated successfully.${status}`);
		} catch (err) {
			return toolError(errorText(err));
		}
	}
}

// -------------------------------------------------------------
// 5. anyagent_manage_links
// -------------------------------------------------------------
export class ManageLinksTool implements IToolImpl {

	constructor(
		private readonly ticketEngine: TicketDataEngine
	) { }

	getToolData(): IToolData {
		return {
			id: ManageLinksToolId,
			toolReferenceName: 'manageLinks',
			displayName: localize('ticket.tool.links.displayName', "Manage Ticket Links"),
			userDescription: localize('ticket.tool.links.userDescription', "Add, remove or set Link To / Depends On between tickets (also of other workspaces)"),
			modelDescription: 'Edit the links of tickets: Link To / Linked By, or Depends On (1-to-N, N-to-1, N-to-M). The source tickets belong to the workspace workspace_id; the targets may be tickets of this workspace or of any other managed workspace. link_type \'link\' (default): the sources\' Link To list; both sides are kept consistent: an added target gets the source in its Linked By (also when the target is in another workspace: its own ticket.md is written), a target removed by remove_links or left out by set_links loses it. link_type \'depends_on\': the sources\' Depends On list only (one side). Depends On never changes any ticket\'s status (a ticket\'s status comes only from its own run); "Run Ticket and Its Children" runs a dependency before the ticket that depends on it. With "Run this ticket after the tickets above finish" on (run_after_dependencies; on by default), a ticket runs by itself once every ticket it depends on has a latest run that passed and one of those runs is newer than its own last run; run_after_dependencies: false turns that off for the sources (the result lists run_after_dependencies and run_after_dependencies_changed). How targets are named: a Ticket Path (e.g. \'FNDJ1-0001/FNDJ1-0004\') names a ticket of this workspace; a bare ticket ID names the ticket of this workspace with that ID, else the ticket with that ID in another managed workspace (IDs carry their workspace code, e.g. \'DEMO-0010\'). Link To / Linked By / Depends On store ticket IDs only, so an ID must name exactly one ticket: an ID used by more than one folder of this workspace must be given as its Ticket Path (the error lists the paths); an ID that is not in this workspace but is used by more than one ticket of the other workspaces cannot be linked (the error lists where it is). Everything is checked first: every source must exist; for add_links / set_links every target must exist, not be Removed, not be a workspace root and not be the source; on any problem NOTHING is written and the error lists the bad IDs. Two more rules for new entries (nothing is written either): tickets must never wait for each other: a new Depends On entry is refused when the target already waits for the source, directly or through other tickets (also across workspaces), and a parent that runs after its children (Follow Children and Run After Children on) waits for each child that counts, so a child cannot depend on such a parent (or grandparent); the error shows the whole loop, e.g. \'DEMO-0003 would depend on itself through DEMO-0003 → DEMO-0001 → DEMO-0003; nothing was changed.\' And two tickets link only one way: a new Link To is refused when the target already links to the source (the source\'s Linked By lists it), e.g. \'DEMO-0005 already links to DEMO-0003 (it is in DEMO-0003\'s Linked By); two tickets link only one way; nothing was changed.\' remove_links accepts targets that no longer exist (to clean dangling links) and also removes invalid entries (\'ID (Invalid)\', left by a delete). An invalid entry is no link: add_links / set_links of its ID makes it a valid link again only when that ticket exists and is not Removed (otherwise the usual error); set_links keeps the invalid entries it does not name. A ticket deleted by anyagent_delete_ticket stays in every list that names it (in any workspace), marked \' (Invalid)\'. Missing Link To / Linked By / Depends On lines are created. Each changed ticket gets a change record (Link To, Linked By and Depends On are in the ticket history) and the worklog_record (a ticket that did not change gets neither). The result lists every change (ticket, field, before, after: valid IDs only; invalid_before / invalid_after when the list has invalid entries; workspace_id on a change of a ticket of another workspace) and invalid_links (the invalid entries left in the edited lists, per ticket and field); success is false (a tool error with the full report) when a write failed, also when only a worklog_record could not be written (worklog_failed lists those tickets). The old parameter update_status_from_dependencies was removed: passing it is an error and nothing is changed.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.link,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_id: {
						type: 'string',
						description: WORKSPACE_ID_DESCRIPTION
					},
					source_ticket_ids: {
						type: 'array',
						items: { type: 'string' },
						description: 'Source ticket IDs or Ticket Paths whose Link To / Depends On is edited (e.g. [\'FNDJ1-0001\'] or [\'FNDJ1-0001/FNDJ1-0004\']). A ticket ID used by more than one folder must be given as its Ticket Path (the error lists the paths).'
					},
					link_type: {
						type: 'string',
						enum: ['link', 'depends_on'],
						description: '\'link\' (default): Link To / Linked By. \'depends_on\': the source tickets depend on the targets (their Depends On list; add / remove / set). Depends On never changes a status.'
					},
					run_after_dependencies: {
						type: 'boolean',
						description: 'Optional, link_type \'depends_on\' only: sets the sources\' "Run this ticket after the tickets above finish" switch in the same write. true: the source runs by itself once every ticket it depends on passed (the default when the line is missing). false: it never runs by itself. It never changes a status. With link_type \'link\' it is an error and nothing is changed.'
					},
					action: {
						type: 'string',
						enum: ['add_links', 'remove_links', 'set_links'],
						description: '\'add_links\': add the targets; \'remove_links\': remove the targets; \'set_links\': replace the whole list (Link To, or Depends On with link_type depends_on) with the targets ([] clears it).'
					},
					target_ticket_ids: {
						type: 'array',
						items: { type: 'string' },
						description: 'Target ticket IDs or Ticket Paths (e.g. [\'FNDJ1-0002\', \'FNDJ1-0003\']). A bare ID may name a ticket of another managed workspace (e.g. \'DEMO-0010\'); a Ticket Path names a ticket of this workspace. For add_links / set_links a ticket ID used by more than one folder of this workspace must be given as its Ticket Path; remove_links removes the ID itself, so a bare ID is enough.'
					},
					worklog_record: {
						type: 'object',
						description: `Mandatory transaction execution log broadcasted to worklog.md of all involved tickets. Its text fields: ${ITEM_LINES_RULE}`,
						properties: {
							user_request: { type: 'string', description: 'Polished, clear user requirement explaining why links are being modified.' },
							update_summary: { type: 'string', description: '1-sentence concise summary of link additions/removals.' },
							update_details: { type: 'string', description: 'Detailed bullet points of source tickets, target tickets, and action performed.' },
							update_conclusion: { type: 'string', description: 'Evaluation confirming successful link synchronization across all parties.' },
							commit: {
								type: 'object',
								description: 'Explicit git commit info if code was committed during this task, or omitted/null if no commit was performed.',
								properties: {
									repo: { type: 'string' },
									branch: { type: 'string' },
									commit_id: { type: 'string' },
									comment: { type: 'string' },
									committed_by: { type: 'string' }
								}
							}
						},
						required: ['user_request', 'update_summary', 'update_details', 'update_conclusion']
					}
				},
				required: ['source_ticket_ids', 'action', 'target_ticket_ids', 'worklog_record']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const action = context.parameters?.action || 'modify';
		return {
			invocationMessage: localize('ticket.tool.links.invoking', "Updating ticket links ({0})...", action),
			pastTenseMessage: localize('ticket.tool.links.done', "Updated ticket links ({0})", action)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const worklogNormalized: string[] = [];
			const res = withTextNormalized(await this.ticketEngine.manageLinks(withNormalizedWorklog<IManageLinksToolOptions>(invocation.parameters, worklogNormalized)), worklogNormalized);
			if (!res.success) {
				const parts = [...res.failed.map(f => `${f.ticket_id} (${f.error})`), ...(res.worklog_failed ?? []).map(w => `work log record not written on ${w}`)];
				return toolFailure(res, `${res.failed.length > 0 ? 'Links partly written' : 'Links written, but'}: ${parts.join('; ')}`);
			}
			const what = res.link_type === 'depends_on' ? 'Depends On' : 'Links';
			return toolResult(res, res.changes.length === 0
				? `${what} already as requested ('${res.action}'): nothing changed.`
				: `${what} updated ('${res.action}'): ${res.changes.length} change(s) on ${res.synchronized_tickets_count} ticket(s).`);
		} catch (err) {
			return toolError(errorText(err));
		}
	}
}

// -------------------------------------------------------------
// 6. anyagent_query_workspace_tree
// -------------------------------------------------------------
export class QueryWorkspaceTreeTool implements IToolImpl {

	constructor(
		private readonly ticketEngine: TicketDataEngine
	) { }

	getToolData(): IToolData {
		return {
			id: QueryWorkspaceTreeToolId,
			toolReferenceName: 'queryWorkspaceTree',
			displayName: localize('ticket.tool.tree.displayName', "Query Workspace Tree"),
			userDescription: localize('ticket.tool.tree.userDescription', "Explore and search hierarchical tickets and jobs under a workspace"),
			modelDescription: 'Explore and search the hierarchical ticket/job tree under a workspace. Use this tool when you need to inspect deep sub-tickets, find a ticket by keyword/type, or get an updated tree representation under a specific job or workspace. matching_tickets (at most 30; total_matching is the real count) searches every ticket below the base, up to 7 folder levels deep, and gives each ticket\'s ticket_path; tree_view is limited by max_depth.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.listTree,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_id: {
						type: 'string',
						description: WORKSPACE_ID_DESCRIPTION
					},
					parent_ticket_id: {
						type: 'string',
						description: 'Optional base of the search and tree: a ticket ID (e.g. \'NEOWO-0001\'), a Ticket Path (e.g. \'NEOWO-0001/NEOWO-0004\') or \'/\' (default) for the whole workspace. Only the tickets inside that ticket\'s folder are searched (a ticket\'s parent is the ticket folder that contains it; nothing else records parent / child relations). A ticket ID used by more than one folder is an error listing their Ticket Paths: pass the path then. The result names the base in base_ticket_path.'
					},
					query: {
						type: 'string',
						description: 'Optional keyword to search across ticket IDs, titles, or types (e.g. \'demo\', \'job\', \'0001\').'
					},
					label: {
						type: 'string',
						description: 'Optional label name: only tickets carrying this label (case-insensitive) are returned in matching_tickets. Given together with query, a ticket must match both.'
					},
					max_depth: {
						type: 'number',
						minimum: 1,
						maximum: 10,
						description: 'How many levels tree_view lists below the base (default 3): a whole number from 1 to 10; 1 lists only the direct children. A ticket on the last level that has children shows \'(N sub-items)\'. 0, negative, fractional or larger values are an error. It does not limit matching_tickets.'
					}
				},
				required: []
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const wsId = context.parameters?.workspace_id || '';
		return {
			invocationMessage: localize('ticket.tool.tree.invoking', "Querying workspace tree for {0}...", wsId),
			pastTenseMessage: localize('ticket.tool.tree.done', "Queried workspace tree for {0}", wsId)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const res = await this.ticketEngine.queryWorkspaceTree(invocation.parameters as IQueryWorkspaceTreeToolOptions);
			return toolResult(res, `Workspace tree retrieved for ${invocation.parameters?.workspace_id}`);
		} catch (err) {
			return toolError(errorText(err));
		}
	}
}

// -------------------------------------------------------------
// 7. anyagent_operate_ticket_table
// -------------------------------------------------------------
/** CI-148: the most rows one get_table call returns (a table of thousands of rows once filled the model's whole input). */
export const GET_TABLE_MAX_ROWS = 200;

/** CI-148: a get_table result with only the rows from `offset` (at most `limit`); row_count stays the total. */
export function pageTableRows<R extends object>(res: R, offset: unknown, limit: unknown): R {
	const rows = (res as { rows?: unknown }).rows;
	if (!Array.isArray(rows)) {
		return res;
	}
	const from = Math.max(0, Math.floor(Number(offset) || 0));
	const size = Math.min(GET_TABLE_MAX_ROWS, Math.max(1, Math.floor(Number(limit) || GET_TABLE_MAX_ROWS)));
	if (from === 0 && rows.length <= size) {
		return res;
	}
	const page = rows.slice(from, from + size);
	const rest = rows.length - from - page.length;
	return {
		...res,
		rows: page,
		rows_offset: from,
		rows_returned: page.length,
		...(rest > 0 ? { more_rows: `${rest} more row(s) after these: call get_table again with offset ${from + page.length}, or use sql_query with WHERE / LIMIT.` } : {})
	};
}

export class OperateTicketTableTool implements IToolImpl {

	constructor(
		private readonly ticketEngine: TicketDataEngine
	) { }

	getToolData(): IToolData {
		return {
			id: OperateTicketTableToolId,
			toolReferenceName: 'operateTicketTable',
			displayName: localize('ticket.tool.table.displayName', "Operate Ticket Data Table & Database"),
			userDescription: localize('ticket.tool.table.userDescription', "Inspect, define columns, insert/update/delete rows, and read, write or query the database (SQLite, PostgreSQL, MySQL, MariaDB, Oracle) of a ticket's Data Table"),
			modelDescription: 'Perform structured data and database operations on a ticket\'s Data Table (\'table\') primitive. The table is kept in the ticket, in a SQLite file, or on a PostgreSQL, MySQL, MariaDB or Oracle server the user connected the card to (get_table then returns db_engine and db_path, the address without a password). On a server every operation works the same (the names with sqlite mean the bound database), with these differences: write SQL in that server\'s dialect (Oracle reads names without quotes in capitals, so a table or column with small letters in its name needs double quotes; an empty text is NULL; a PL/SQL block ends with a line that has only /); only the user chooses or changes the server and its password, so never pass another address and never ask for the password; a missing password or a refused sign-in is for the user to fix in the connection settings of the card. A card can have several tables and views of one database (db_tables): the ticket\'s table is the first one, load_from_sqlite with db_table_name reads another one, and sql_query can join them. Supports reading table schema & rows (\'get_table\'), defining column headers & SQLite data types (\'define_columns\' with TEXT, VARCHAR(255), INTEGER, REAL, NUMERIC, BOOLEAN, DATE, DATETIME, JSON, BLOB), inserting rows (\'insert_rows\'), updating/upserting rows (\'update_rows\'), replacing all rows (\'set_rows\'), deleting rows (\'delete_rows\', \'clear_rows\'), binding a new or existing SQLite file (\'bind_sqlite\'), storing/updating/loading/deleting table data in SQLite (\'save_to_sqlite\', \'update_in_sqlite\', \'load_from_sqlite\', \'delete_from_sqlite\'), and running custom SQL queries (\'sql_query\'). A ticket can have several Data Table cards: \'table_field\' names the one to work on, by its card title or card id (case-insensitive). If no Data Table card of the ticket matches, every operation (\'get_table\' included) fails with an error listing the ticket\'s Data Tables (title and id) and nothing is written; two cards with the same title must be addressed by id. Picking rows (update_rows / delete_rows): one selector per call: row_indices (zero-based) OR match_column + match_value; giving both, only one of the pair, an unknown column, an index out of range, or a match with no row is an error and nothing is written. update_rows with neither matches by the primary key column(s): an existing key updates that row, a new key appends a row (upsert); a table without a primary key column then is an error. A relative db_path is relative to the ticket folder. sql_query on a table without a SQLite file runs on a temporary in-memory copy of the table\'s rows (named db_table_name) and changes nothing; its result is in sqlite_result (queryColumns, queryRows, rowCount, affectedRows, statements). Writing to the bound SQLite file follows the Data Table\'s checkbox "Write changes to the database automatically" (auto_write_db in the result; the user sets it on the card; unchecked by default): checked, every change is written at once: define_columns, insert_rows, update_rows, set_rows, delete_rows, clear_rows (delete_rows / clear_rows delete the same rows in the database), and the explicit save_to_sqlite, update_in_sqlite, delete_from_sqlite and a sql_query that changes data. Unchecked, none of these writes the database: the row operations change only the ticket\'s table, the explicit ones change nothing yet, and the write waits on the card for the user to click "Write to Database" or "Don\'t Write"; the result then says database_write: "pending_user_confirmation" with database_write_message. Do not retry it or work around it with another operation: tell the user it waits for their confirmation. Reads (get_table, load_from_sqlite, bind_sqlite, a sql_query that only reads) always run. database_write in the result: written, pending_user_confirmation, not_needed, not_bound (no SQLite file: only the ticket\'s table changed), sync_disabled or failed.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.table,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_id: {
						type: 'string',
						description: WORKSPACE_ID_DESCRIPTION
					},
					ticket_id: {
						type: 'string',
						description: 'The ticket holding the Data Table: its ID (e.g. \'FNDJ1-0001\') or its Ticket Path (e.g. \'FNDJ1-0006/FNDJ1-0001\'; use it when the same ID exists in more than one folder).'
					},
					table_field: {
						type: 'string',
						description: 'Which Data Table card of the ticket to operate on: its card title or card id, case-insensitive (e.g. \'Job Postings\' or \'table_1\'). Must be a Data Table card the ticket has; an unknown name is an error that lists the available Data Tables, and nothing is written. When two cards share a title, pass the card id.'
					},
					operation: {
						type: 'string',
						enum: [
							'get_table',
							'define_columns',
							'insert_rows',
							'update_rows',
							'set_rows',
							'delete_rows',
							'clear_rows',
							'bind_sqlite',
							'save_to_sqlite',
							'update_in_sqlite',
							'load_from_sqlite',
							'delete_from_sqlite',
							'sql_query'
						],
						description: 'Operation to perform on the table and/or bound SQLite database. Any other value is an error (listing the valid operations) and nothing is written.'
					},
					columns: {
						type: 'array',
						description: 'Column header definitions when operation is \'define_columns\' or \'set_rows\'.',
						items: {
							type: 'object',
							properties: {
								name: { type: 'string', description: 'Column header name (e.g. \'job_id\', \'company\', \'salary\').' },
								dataType: {
									type: 'string',
									description: 'Column data type: TEXT, VARCHAR(255), INTEGER, REAL, NUMERIC, BOOLEAN, DATE, DATETIME, JSON or BLOB; on a database server also its own types, e.g. varchar(40), decimal(12,2).'
								},
								primaryKey: { type: 'boolean', description: 'Whether this column is the Primary Key.' },
								nullable: { type: 'boolean', description: 'Whether NULL values are allowed.' },
								defaultValue: { type: 'string', description: 'Optional default value.' }
							},
							required: ['name']
						}
					},
					rows: {
						type: 'array',
						description: 'Row objects keyed by column name. Required (not empty) for \'insert_rows\' and \'set_rows\' (set_rows replaces every row; to remove every row use \'clear_rows\') and for \'update_rows\'; missing or empty is an error and nothing is changed.',
						items: {
							type: 'object'
						}
					},
					match_column: {
						type: 'string',
						description: 'update_rows / delete_rows: pick every row whose cell in this column equals match_value (compared as text, e.g. \'id\'). Must be an existing column; needs match_value; cannot be combined with row_indices. update_rows then takes exactly one object in rows (the cells to set on each matching row). No matching row is an error.'
					},
					match_value: {
						type: ['string', 'number', 'boolean'],
						description: 'The cell value match_column must have (compared as text: 2 matches \'2\'). Needs match_column.'
					},
					row_indices: {
						type: 'array',
						items: { type: 'number' },
						description: 'update_rows / delete_rows: zero-based row numbers (e.g. [0, 2]); each must exist (0 to row_count - 1). Cannot be combined with match_column. update_rows takes one object in rows (applied to every listed row) or one object per index, in the same order.'
					},
					db_path: {
						type: 'string',
						description: 'Leave out for a table connected to a database server. Optional SQLite database file (.sqlite / .db) to create or bind: an absolute path, a file:// URI, or a path relative to the TICKET folder (e.g. \'data/jobs.db\' -> <ticket folder>/data/jobs.db); missing folders are created. Stored in the table value as given. \'bind_sqlite\' needs it unless the table already has a SQLite file; without one it is an error and nothing is written.'
					},
					db_table_name: {
						type: 'string',
						description: 'Optional table name inside the database; with several tables or views on the card, the one to read (load_from_sqlite).'
					},
					sync_sqlite: {
						type: 'boolean',
						description: 'false: change only the ticket\'s table, never the bound SQLite database (no pending write either). Omitted / true: the Data Table\'s "Write changes to the database automatically" decides (written at once, or waits for the user\'s confirmation).'
					},
					offset: {
						type: 'number',
						description: 'get_table only: the first row to return (zero-based, default 0). get_table returns at most \'limit\' rows; row_count is the total.'
					},
					limit: {
						type: 'number',
						description: `get_table only: how many rows to return (default and most ${GET_TABLE_MAX_ROWS}). For more, call again with the next offset, or use sql_query with WHERE / LIMIT.`
					},
					sql_query: {
						type: 'string',
						description: 'Required for operation \'sql_query\' (empty is an error): the SQL to run (several statements separated by \';\' are allowed; a ```sql fence is stripped). Runs on the bound database (a SQLite file or the connected server, in its dialect); without one, on a temporary in-memory copy of the table. The ticket\'s table is not changed; read the result in sqlite_result.queryRows.'
					},
					worklog_record: {
						type: 'object',
						description: `Optional worklog entry to record in the ticket's worklog.md. Its text fields: ${ITEM_LINES_RULE}`,
						properties: {
							user_request: { type: 'string' },
							update_summary: { type: 'string' },
							update_details: { type: 'string' },
							update_conclusion: { type: 'string' }
						},
						required: ['user_request', 'update_summary', 'update_details', 'update_conclusion']
					}
				},
				required: ['ticket_id', 'table_field', 'operation']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const op = context.parameters?.operation || 'operate';
		const tbl = context.parameters?.table_field || 'table';
		const tId = context.parameters?.ticket_id || '';
		return {
			invocationMessage: localize('ticket.tool.table.invoking', "Executing '{0}' on table '{1}' in ticket {2}...", op, tbl, tId),
			pastTenseMessage: localize('ticket.tool.table.done', "Executed '{0}' on table '{1}' in ticket {2}", op, tbl, tId)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const worklogNormalized: string[] = [];
			const { offset, limit, ...parameters } = (invocation.parameters ?? {}) as { offset?: unknown; limit?: unknown;[key: string]: unknown };
			const res = withTextNormalized(await this.ticketEngine.operateTicketTable(withNormalizedWorklog<IOperateTicketTableToolOptions>(parameters, worklogNormalized), limitsOfToolCalls.get(invocation.callId)), worklogNormalized);
			return toolResult(parameters.operation === 'get_table' ? pageTableRows(res, offset, limit) : res, res.summary || `Table '${res.table_field}' operation '${res.operation}' completed.`);
		} catch (err) {
			return toolError(errorText(err));
		}
	}
}

// -------------------------------------------------------------
// 8. anyagent_get_ticket_history (CI-50)
// -------------------------------------------------------------
export class GetTicketHistoryTool implements IToolImpl {

	constructor(
		private readonly ticketEngine: TicketDataEngine
	) { }

	getToolData(): IToolData {
		return {
			id: GetTicketHistoryToolId,
			toolReferenceName: 'getTicketHistory',
			displayName: localize('ticket.tool.history.displayName', "Get Ticket History"),
			userDescription: localize('ticket.tool.history.userDescription', "Read the recorded field changes of a ticket"),
			modelDescription: 'Read the field change history of a ticket (newest first). Every change of a ticket field (Title, Description, Status, Priority, Labels, Link To, Linked By, Depends On, Run After Dependencies, Follow Children, Run After Children, Independent from Parent, Ticket Prompt, an agent\'s AI Model / AI Provider / Agent Role / System Prompt, template / Freestyle field values) is recorded automatically, as are deletions (ticket_deleted) and moves (ticket_moved) with time, actor (User / AI Agent / Workflow, plus name when known), field id + label and old -> new value. Use it to find out what a human or a workflow changed since you last worked on the ticket. Small values are returned inline; large texts come with stats, a truncated line diff and the stored versions (oldPath / newPath); pass field + include_full_text: true to get full old / new texts.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.history,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_id: {
						type: 'string',
						description: WORKSPACE_ID_DESCRIPTION
					},
					ticket_id: {
						type: 'string',
						description: 'The target ticket: its ID (e.g. \'FNDJ1-0001\') or its Ticket Path (e.g. \'FNDJ1-0006/FNDJ1-0001\'; use it when the same ID exists in more than one folder).'
					},
					since: {
						type: 'string',
						description: 'Optional: only changes at or after this time (ISO date or date time, e.g. \'2026-11-27\' or \'2026-11-27T10:00:00\').'
					},
					field: {
						type: 'string',
						description: 'Optional: only changes of this field, by id (\'status\', \'description\', \'custom:Notes\') or label (\'Status\', \'Notes\').'
					},
					limit: {
						type: 'number',
						description: 'Optional: maximum number of change records (default 50, max 500).'
					},
					include_full_text: {
						type: 'boolean',
						description: 'Optional (requires field): also return the full old / new texts of large values.'
					}
				},
				required: ['ticket_id']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const ticketId = context.parameters?.ticket_id || '';
		return {
			invocationMessage: localize('ticket.tool.history.invoking', "Reading change history of {0}...", ticketId),
			pastTenseMessage: localize('ticket.tool.history.done', "Read change history of {0}", ticketId)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const params = invocation.parameters as IGetTicketHistoryToolOptions;
			if (!params?.ticket_id) {
				return toolError('\'ticket_id\' is required: the ticket ID (e.g. \'DEMO-0003\') or Ticket Path (e.g. \'DEMO-0001/DEMO-0003\').');
			}
			const res = await this.ticketEngine.getTicketHistory(params);
			return toolResult(res, `Read ${res.returned} change record(s) of ticket ${res.ticket_id}`);
		} catch (err) {
			return toolError(errorText(err));
		}
	}
}

/** The worklog_record parameter schema of the ticket tools. */
function worklogRecordSchema(description: string): IJSONSchema {
	return {
		type: 'object',
		description: `${description} Its text fields: ${ITEM_LINES_RULE}`,
		properties: {
			user_request: { type: 'string', description: 'The user requirement behind this change.' },
			update_summary: { type: 'string', description: '1-sentence summary.' },
			update_details: { type: 'string', description: 'Details of what changed.' },
			update_conclusion: { type: 'string', description: 'The outcome.' }
		},
		required: ['user_request', 'update_summary', 'update_details', 'update_conclusion']
	};
}

// -------------------------------------------------------------
// anyagent_move_ticket (CI-118)
// -------------------------------------------------------------
export class MoveTicketTool implements IToolImpl {

	constructor(
		private readonly ticketEngine: TicketDataEngine
	) { }

	getToolData(): IToolData {
		return {
			id: MoveTicketToolId,
			toolReferenceName: 'moveTicket',
			displayName: localize('ticket.tool.move.displayName', "Move Ticket"),
			userDescription: localize('ticket.tool.move.userDescription', "Move a ticket (with its child tickets) under another ticket of the same workspace"),
			modelDescription: 'Move a ticket folder, with all its child tickets, under another ticket of the SAME workspace or to the workspace root (target_parent_id \'/\'). A ticket\'s parent is the ticket folder that contains it, so this is how a ticket gets a new parent. The ticket ID does not change; the Ticket Path of the moved ticket and of every descendant is rewritten and a move record (from -> to) is added to the moved ticket\'s history. Refused with an error (nothing moves): moving the workspace root, moving into the ticket itself or one of its descendants, a target in another workspace or missing, a folder of the same name already under the target, the ticket already directly under the target. Returns from / to Ticket Paths and every updated Ticket Path.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.move,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_id: { type: 'string', description: WORKSPACE_ID_DESCRIPTION },
					ticket_id: { type: 'string', description: 'The ticket to move: ticket ID (e.g. \'FNDJ1-0004\') or Ticket Path (e.g. \'FNDJ1-0001/FNDJ1-0004\').' },
					target_parent_id: { type: 'string', description: 'The new parent: a ticket ID or Ticket Path of the same workspace, or \'/\' for the workspace root. The ticket folder is moved into that ticket\'s folder (the containing folder is the parent).' },
					worklog_record: worklogRecordSchema('Optional execution log appended to worklog.md of the moved ticket.')
				},
				required: ['ticket_id', 'target_parent_id']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const ticketId = context.parameters?.ticket_id || '';
		const target = context.parameters?.target_parent_id || '';
		return {
			invocationMessage: localize('ticket.tool.move.invoking', "Moving ticket {0} under {1}...", ticketId, target),
			pastTenseMessage: localize('ticket.tool.move.done', "Moved ticket {0} under {1}", ticketId, target)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const worklogNormalized: string[] = [];
			const res = withTextNormalized(await this.ticketEngine.moveTicket(withNormalizedWorklog<IMoveTicketToolOptions>(invocation.parameters, worklogNormalized)), worklogNormalized);
			if (!res.success) {
				return toolFailure(res, `Ticket '${res.ticket_id}' moved to ${res.to}, but: ${res.failed.map(f => `${f.ticket_id} (${f.error})`).join('; ')}`);
			}
			return toolResult(res, `Ticket '${res.ticket_id}' moved: ${res.from} -> ${res.to} (${res.ticket_paths_updated.length} Ticket Path(s) updated).`);
		} catch (err) {
			return toolError(errorText(err));
		}
	}
}

// -------------------------------------------------------------
// anyagent_check_ticket_relations (CI-118)
// -------------------------------------------------------------
export class CheckTicketRelationsTool implements IToolImpl {

	constructor(
		private readonly ticketEngine: TicketDataEngine
	) { }

	getToolData(): IToolData {
		return {
			id: CheckTicketRelationsToolId,
			toolReferenceName: 'checkTicketRelations',
			displayName: localize('ticket.tool.checkRelations.displayName', "Check Ticket Relations"),
			userDescription: localize('ticket.tool.checkRelations.userDescription', "List broken links, dependencies and Ticket Paths of a workspace (read-only)"),
			modelDescription: 'Read-only check of all tickets of one workspace. Reports: Link To / Linked By / Depends On naming a ticket that exists in no managed workspace or is Removed (an entry may name a ticket of another workspace: that is no problem, and a link to it is checked on both sides) (entries marked \' (Invalid)\' by a delete are no relations and never reported); one-sided links (A Link To B while B\'s Linked By lacks A, or B Linked By A while A\'s Link To lacks B); a Ticket Path that is missing or does not match the ticket\'s folder; a ticket ID used by more than one folder; tickets that wait for each other (problem dependency_cycle: a loop of Depends On entries, also through a parent that runs after its children, also across workspaces; the message shows the whole loop; one issue per loop); two tickets that link to each other (problem mutual_link). Dependency loops and two-way links are not fixed automatically: ask the user which entry to remove. Each issue gives ticket_id, ticket_path, field, value, problem and message. It changes nothing; to repair, use anyagent_manage_links (remove_links also removes dangling IDs) or ask the user to run "Check Ticket Relations" on the workspace card, which offers a Fix after confirmation.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.checklist,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_id: { type: 'string', description: WORKSPACE_ID_DESCRIPTION }
				},
				required: []
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const ws = context.parameters?.workspace_id || '';
		return {
			invocationMessage: localize('ticket.tool.checkRelations.invoking', "Checking ticket relations of {0}...", ws),
			pastTenseMessage: localize('ticket.tool.checkRelations.done', "Checked ticket relations of {0}", ws)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const res = await this.ticketEngine.checkTicketRelations(invocation.parameters as { workspace_id: string });
			return toolResult(res, res.issue_count === 0
				? `No relation issues in ${res.tickets_checked} ticket(s).`
				: `${res.issue_count} relation issue(s) in ${res.tickets_checked} ticket(s).`);
		} catch (err) {
			return toolError(errorText(err));
		}
	}
}

// -------------------------------------------------------------
// anyagent_manage_attachments (CI-136)
// -------------------------------------------------------------
export class ManageAttachmentsTool implements IToolImpl {

	constructor(
		private readonly ticketEngine: TicketDataEngine
	) { }

	getToolData(): IToolData {
		return {
			id: ManageAttachmentsToolId,
			toolReferenceName: 'manageAttachments',
			displayName: localize('ticket.tool.attachments.displayName', "Manage Ticket Attachments"),
			userDescription: localize('ticket.tool.attachments.userDescription', "List, add or remove the files of a ticket's Attachment card"),
			modelDescription: 'Work with the files of a ticket\'s Attachment card. The files live in the ticket\'s attachments/ folder; the card lists the ones that belong to it. action \'list\': the items of the Attachment cards ({name, size, card, file_exists}) and files_not_on_any_card (files in attachments/ that no card lists); changes nothing. action \'add\': copies one file from this computer (source_path: its absolute path) into the ticket\'s attachments/ folder and puts it on the card; only regular files of at most 100 MB (no folders, no symbolic links, no web addresses: nothing is downloaded); file_name gives it another name; a file of the same name already in attachments/ is an error unless overwrite is true. action \'remove\': takes the item file_name off the card (and its Attachments Links line); the file stays in attachments/ unless delete_file is true. card: the Attachment card\'s title or id (case-insensitive); it may be left out when the ticket has exactly one Attachment card, otherwise it is an error listing the cards. add and remove are checked first (on an error nothing is changed), need worklog_record, and are recorded in the ticket history (who, when, which file with its SHA-256) and the work log. Returns success, ticket_id, ticket_path, action, card, item {name, size}, items (the card after the change), overwritten (add) or file_deleted (remove); success is false (a tool error with this report) when the change was made but the work log record could not be written (worklog_failed).',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.fileMedia,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_id: {
						type: 'string',
						description: WORKSPACE_ID_DESCRIPTION
					},
					ticket_id: {
						type: 'string',
						description: 'The ticket: its ID (e.g. \'DEMO-0003\') or Ticket Path (e.g. \'DEMO-0001/DEMO-0003\'; needed when the same ID is used by more than one folder: the error lists the paths).'
					},
					action: {
						type: 'string',
						enum: ['list', 'add', 'remove'],
						description: '\'list\': show the items and the files; \'add\': copy a local file in and put it on the card; \'remove\': take an item off the card.'
					},
					card: {
						type: 'string',
						description: 'The Attachment card: its title or id, case-insensitive (e.g. \'Receipts\'). Optional when the ticket has exactly one Attachment card. With list it shows only that card.'
					},
					source_path: {
						type: 'string',
						description: 'add: absolute path of the file on this computer to copy in (e.g. \'/Users/me/Documents/invoice.pdf\'; a file:// URI or ~/... also works). When an AI (Agent Central, an AI Agent card) calls this, each file must be inside the folders it may use (Agent Central: its folders and the open workspaces; an AI Agent card: \'Folders the agent may use\'); for a file outside them AnyAgent asks the user (Allow once / Always allow: add the file\'s folder / Don\'t allow) and then runs this same call; files that likely hold secrets (.env, keys) are always refused.'
					},
					file_name: {
						type: 'string',
						description: 'add (optional): the name the file gets in attachments/ (default: its own name); a plain file name, no folder. remove (required): the name of the item to take off the card.'
					},
					overwrite: {
						type: 'boolean',
						description: 'add (optional, default false): true replaces a file of the same name in attachments/; false makes that an error.'
					},
					delete_file: {
						type: 'boolean',
						description: 'remove (optional, default false): true also deletes the file from attachments/ (refused when another Attachment card still lists it).'
					},
					worklog_record: worklogRecordSchema('Required for add and remove: the work log entry written to the ticket\'s worklog.md.')
				},
				required: ['ticket_id', 'action']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const ticketId = context.parameters?.ticket_id || '';
		const action = context.parameters?.action || 'list';
		return {
			invocationMessage: localize('ticket.tool.attachments.invoking', "Attachments of {0} ({1})...", ticketId, action),
			pastTenseMessage: localize('ticket.tool.attachments.done', "Attachments of {0} ({1})", ticketId, action)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const worklogNormalized: string[] = [];
			const res = withTextNormalized(await this.ticketEngine.manageAttachments(withNormalizedWorklog<IManageAttachmentsToolOptions>(invocation.parameters, worklogNormalized)), worklogNormalized);
			const r = res as { success: boolean; action: string; ticket_id: string; card?: string; item?: { name: string }; items: unknown[]; files_not_on_any_card?: unknown[]; file_deleted?: boolean; worklog_failed?: string };
			if (!r.success) {
				return toolFailure(res, `Attachment ${r.action} done on ticket '${r.ticket_id}', but the work log record was not written: ${r.worklog_failed ?? 'unknown error'}`);
			}
			if (r.action === 'list') {
				return toolResult(res, `Ticket '${r.ticket_id}': ${r.items.length} attachment item(s), ${r.files_not_on_any_card?.length ?? 0} file(s) on no card.`);
			}
			return toolResult(res, r.action === 'add'
				? `'${r.item?.name}' copied into ticket '${r.ticket_id}' and put on card '${r.card}'.`
				: `'${r.item?.name}' taken off card '${r.card}' of ticket '${r.ticket_id}'${r.file_deleted ? ' and its file deleted' : ''}.`);
		} catch (err) {
			return toolError(errorText(err));
		}
	}
}
