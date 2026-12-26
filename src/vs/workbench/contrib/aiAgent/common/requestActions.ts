/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { permissionsOfTool } from './aiAgentToolGroups.js';
import { refNames } from './realPlaces.js';

/*
 * CI-281 (ANYAG-1115): what a call of a ticket, workflow, template, workspace or memory tool wants, in everyday words and
 * with what it acts on: "Read the ticket ABC-0012". A request never shows only the name of a tool.
 */

type Args = Readonly<Record<string, unknown>>;

function str(v: unknown): string {
	return typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
}

function list(v: unknown): string {
	return (Array.isArray(v) ? v.map(str) : [str(v)]).filter(Boolean).slice(0, 5).join(', ');
}

/** "DEMO-0007" of a Ticket Path, a folder or a file:// address; other texts as they are, on one line. */
function named(v: unknown): string {
	const t = list(v).replace(/\s+/g, ' ');
	const last = t.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
	const one = !t.includes(', ') && /^[A-Za-z][A-Za-z0-9]*-\d{3,}$/.test(last) ? last : t;
	return one.length > 160 ? `${one.slice(0, 157)}...` : one;
}

/** Tools that only look, besides those whose permission says so. */
const ONLY_LOOKS = new Set(['anyagent_list_workspaces', 'anyagent_list_credentials', 'anyagent_memory_list', 'anyagent_memory_read', 'anyagent_search_chat_history', 'anyagent_explore', 'anyagent_list_components', 'anyagent_get_component_spec', 'anyagent_validate_component_config']);

/** Whether a tool changes nothing. */
export function onlyReads(tool: string): boolean {
	const needs = permissionsOfTool(tool);
	return ONLY_LOOKS.has(tool) || (needs.length > 0 && needs.every(p => !p.changes));
}

/** The ticket a call is about ("" when it names none). */
export function ticketOfCall(args: Args): string {
	const ticket = args.ticket && typeof args.ticket === 'object' ? refNames(args.ticket)[0] : args.ticket;
	return named(args.ticket_id) || named(args.ticket_id_or_path) || named(ticket);
}

/** The workspace a call names, as given. */
export function workspaceOfCall(args: Args): string {
	return str(args.workspace_id) || str(args.workspace_uri).replace(/^file:\/\//, '');
}

const FILTERS: readonly (readonly [string, string])[] = [['ticket_type', 'type'], ['status', 'status'], ['title', 'title'], ['path', 'folder']];

/**
 * The words for a tool ("Read the ticket ABC-0012 in the workspace Shop (/w/shop)"), or undefined for a tool that is not
 * known here. `where`: the workspace in words when it is known better than the call names it.
 */
export function toolActionText(tool: string, args: Args, where?: string): string | undefined {
	const ws = workspaceOfCall(args);
	const at = where ? ` in ${where}` : ws ? ` in the workspace ${ws}` : '';
	const ticket = ticketOfCall(args) || 'without a name';
	const template = str(args.module_id) || str(args.template_id) || str(args.module_name) || 'without a name';
	const memory = str(args.name) ? `the memory "${str(args.name)}"` : 'a memory';
	const act = str(args.action).toLowerCase();
	switch (tool) {
		case 'GET_TICKET': case 'anyagent_get_ticket_data': return `Read the ticket ${ticket}${at}`;
		case 'GET_TICKETS': {
			const by = FILTERS.filter(([k]) => str(args[k])).map(([k, w]) => `${w} "${named(args[k])}"`);
			return `Look up tickets${by.length ? ` (${by.join(', ')})` : ''}${at}`;
		}
		case 'GET_OUTPUTS': return `Read the results of the ticket ${ticket}${at}`;
		case 'GET_PRIMITIVES_CATALOG': return `See which kinds of tickets and templates there are${at}`;
		case 'CREATE_TICKETS': return `Create the ticket "${str(args.title) || '(no title)'}"${str(args.target_path) ? ` under ${named(args.target_path)}` : ''}${at}`;
		case 'anyagent_get_ticket_history': return `Read the history of the ticket ${ticket}${at}`;
		case 'anyagent_query_workspace_tree': return `See the list of tickets${named(args.parent_ticket_id) ? ` under ${named(args.parent_ticket_id)}` : ''}${str(args.query) ? ` with "${str(args.query).slice(0, 80)}"` : ''}${at}`;
		case 'anyagent_check_ticket_relations': return `Check the links between the tickets${at}`;
		case 'anyagent_move_ticket': return `Move the ticket ${ticket} ${str(args.target_parent_id) && str(args.target_parent_id) !== '/' ? `under the ticket ${named(args.target_parent_id)}` : 'to the top of the workspace'}${at}`;
		case 'anyagent_manage_links': return `${act === 'remove_links' ? 'Remove' : act === 'add_links' ? 'Add' : 'Set'} links from ${named(args.source_ticket_ids) || 'a ticket'} to ${named(args.target_ticket_ids) || 'a ticket'}${at}`;
		case 'anyagent_operate_ticket_table': return `${str(args.operation) === 'get_table' ? 'Read' : str(args.operation) === 'sql_query' ? 'Run a query on' : 'Change'} the table "${str(args.table_field) || '(no name)'}" of the ticket ${ticket}${at}`;
		case 'anyagent_edit_components': return str(args.template_id) ? `Change the cards of the template "${str(args.template_id)}"${at}` : `Change the cards of the ticket ${ticket}${at}`;
		case 'anyagent_read_run_log': return `Read the run log of the ticket ${ticket}${at}`;
		case 'anyagent_list_custom_modules': return `${str(args.module_id) ? `Look at the template "${str(args.module_id)}"` : 'See the list of templates'}${at}`;
		case 'anyagent_generate_custom_module': return `Create or change the template "${str(args.module_name) || template}"${at}`;
		case 'anyagent_toggle_custom_module_status': return `Turn the template "${template}" ${act === 'disable' ? 'off' : act === 'enable' ? 'on' : 'on or off'}${at}`;
		case 'anyagent_delete_custom_module': return `Delete the template "${template}"${at}`;
		case 'anyagent_get_workflow': case 'anyagent_get_workflow_context': return `Look at the workflow ${ticket}${at}`;
		case 'anyagent_workflow_code': return `${act === 'write' ? 'Change' : 'Look at'} the workflow ${ticket} as code${at}`;
		case 'anyagent_execute_workflow': return `Run the workflow ${named(args.workflow_uri) || '(no workflow)'}${at}`;
		case 'anyagent_get_workflow_state': return `See how far the workflow run ${str(args.run_id) || named(args.workflow_uri)} is${at}`;
		case 'anyagent_resume_workflow_step': return `Go on with the workflow run ${str(args.run_id)}${at}`;
		case 'anyagent_stop_workflow': return `Stop the workflow run ${str(args.run_id)}${at}`;
		case 'anyagent_list_workspaces': return 'See the list of all your workspaces';
		case 'anyagent_create_workspace': return `Create the workspace "${str(args.name) || '(no name)'}"${str(args.parent_folder) ? ` in the folder ${str(args.parent_folder)}` : ''}`;
		case 'anyagent_add_existing_workspace': return `Add the folder ${str(args.folder_path) || '(no folder)'} to your workspaces`;
		case 'anyagent_list_credentials': return 'See the names of your saved accounts and keys (not the keys themselves)';
		case 'anyagent_memory_list': return 'See the list of memories';
		case 'anyagent_memory_read': return `Read ${memory}`;
		case 'anyagent_memory_write': return `${act === 'delete' ? 'Delete' : 'Save'} ${memory}`;
		case 'anyagent_search_chat_history': return `Search your earlier chats${str(args.query) ? ` for "${str(args.query).slice(0, 80)}"` : ''}`;
		case 'anyagent_explore': return `Look through files${list(args.folders) ? ` in ${list(args.folders)}` : ''} to answer: ${str(args.question).replace(/\s+/g, ' ').slice(0, 120) || 'a question'}`;
		case 'anyagent_project_map': return `Look at the map of the project${str(args.path) || str(args.folder) ? ` ${str(args.path) || str(args.folder)}` : ''}`;
		case 'anyagent_find_symbol': return `Find where "${str(args.name)}" is in the code${str(args.folder) ? ` of ${str(args.folder)}` : ''}`;
		case 'anyagent_file_outline': return `Look at the parts of the file ${str(args.path) || '(no path)'}`;
		case 'anyagent_save_project_note': return `${args.delete === true ? 'Delete' : 'Save'} the project note "${str(args.title) || str(args.name) || '(no title)'}"${str(args.folder) ? ` in ${str(args.folder)}` : ''}`;
		case 'anyagent_list_components': return 'See the list of components';
		case 'anyagent_get_component_spec': return `Read how the component "${str(args.type)}" works`;
		case 'anyagent_validate_component_config': return `Check the settings of the component "${str(args.type)}"`;
		default: return undefined;
	}
}
