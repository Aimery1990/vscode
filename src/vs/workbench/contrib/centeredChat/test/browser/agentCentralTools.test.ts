/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IToolData, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { AGENT_CENTRAL_TOOL_IDS, describeAgentCentralToolsForPrompt, getAgentCentralToolIds, IAgentCentralToolSource } from '../../common/agentCentralTools.js';
import { CenteredChatWidget } from '../../browser/centeredChatWidget.js';

/*
 * CI-136: Agent Central gets every AnyAgent AI tool from ONE list (the same for Anthropic, OpenAI and Gemini); a
 * listed tool that is not registered is skipped, a new registered anyagent_* tool is picked up automatically.
 */
suite('CI-136 Agent Central tool list', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const EXPECTED = [
		'anyagent_list_workspaces', 'anyagent_create_workspace', 'anyagent_add_existing_workspace',
		'anyagent_get_ticket_data', 'anyagent_get_ticket_history', 'anyagent_query_workspace_tree', 'anyagent_create_ticket',
		'anyagent_update_ticket', 'anyagent_delete_ticket', 'anyagent_move_ticket', 'anyagent_manage_links',
		'anyagent_check_ticket_relations', 'anyagent_run_ticket', 'anyagent_operate_ticket_table', 'anyagent_manage_attachments',
		'anyagent_list_custom_modules', 'anyagent_generate_custom_module', 'anyagent_toggle_custom_module_status',
		'anyagent_delete_custom_module', 'anyagent_list_credentials',
		'anyagent_get_workflow_context', 'anyagent_get_workflow', 'anyagent_edit_workflow',
		'anyagent_execute_workflow', 'anyagent_get_workflow_state', 'anyagent_resume_workflow_step', 'anyagent_stop_workflow', 'anyagent_read_run_log',
		'CREATE_TICKETS', 'GET_TICKET', 'GET_TICKETS', 'GET_OUTPUTS', 'GET_PRIMITIVES_CATALOG',
		'anyagent_memory_list', 'anyagent_memory_read', 'anyagent_memory_write', 'anyagent_search_chat_history',
		// CI-188: files and commands (given only when "Agent Central: Files and Commands" allows them)
		'anyagent_list_files', 'anyagent_read_file', 'anyagent_search_files', 'anyagent_write_file', 'anyagent_edit_file', 'anyagent_delete_file', 'anyagent_run_command',
		// CI-193: the look-up helper on the Fast model (given only when the model is chosen automatically and files may be read)
		'anyagent_explore',
		// CI-192: the project map and the project notes (with the file tools)
		'anyagent_project_map', 'anyagent_find_symbol', 'anyagent_file_outline', 'anyagent_save_project_note',
		// CI-189: components as tools
		'anyagent_list_components', 'anyagent_get_component_spec', 'anyagent_run_component'
	];
	/** CI-188: described by their own block of the system prompt (only when the setting gives them), not in the tool lines. */
	const CODING = ['anyagent_list_files', 'anyagent_read_file', 'anyagent_search_files', 'anyagent_write_file', 'anyagent_edit_file', 'anyagent_delete_file', 'anyagent_run_command', 'anyagent_explore', 'anyagent_project_map', 'anyagent_find_symbol', 'anyagent_file_outline', 'anyagent_save_project_note'];

	const toolData = (id: string): IToolData => ({ id, displayName: id, modelDescription: id, source: ToolDataSource.Internal });
	const source = (ids: string[]): IAgentCentralToolSource => {
		const map = new Map(ids.map(id => [id, toolData(id)]));
		return { getTool: id => map.get(id), getAllToolsIncludingDisabled: () => map.values() };
	};

	test('the list has all 52 AnyAgent tools, each once', () => {
		assert.deepStrictEqual([...AGENT_CENTRAL_TOOL_IDS].sort(), [...EXPECTED].sort());
		assert.strictEqual(new Set(AGENT_CENTRAL_TOOL_IDS).size, 52);
	});

	test('every registered listed tool is given; an unregistered one is skipped; another anyagent_* tool is added; other tools are not', () => {
		const registered = EXPECTED.filter(id => id !== 'anyagent_manage_attachments').concat(['anyagent_future_tool', 'vscode_editFile', 'manage_todo_list']);
		const ids = getAgentCentralToolIds(source(registered));
		assert.deepStrictEqual(ids, AGENT_CENTRAL_TOOL_IDS.filter(id => id !== 'anyagent_manage_attachments').concat(['anyagent_future_tool']));
		assert.deepStrictEqual(getAgentCentralToolIds(source([])), []);
	});

	test('the system prompt names every tool and says when to use the table, attachment and workflow tools', () => {
		const prompt = (CenteredChatWidget as unknown as { readonly ANYAGENT_SYSTEM_PROMPT: string }).ANYAGENT_SYSTEM_PROMPT;
		for (const id of EXPECTED.filter(id => !CODING.includes(id))) {
			assert.ok(prompt.includes(`- ${id}: `), id);
		}
		for (const id of CODING) {
			assert.ok(!prompt.includes(`- ${id}: `), id);
		}
		assert.ok(prompt.includes(describeAgentCentralToolsForPrompt()));
		assert.match(prompt, /Rows of a Data Table card: anyagent_operate_ticket_table/);
		assert.match(prompt, /Files in a ticket's Attachment card: anyagent_manage_attachments/);
		assert.match(prompt, /Workflow runs: anyagent_execute_workflow to start, anyagent_get_workflow_state to watch, anyagent_resume_workflow_step .*anyagent_stop_workflow to stop/);
		assert.match(prompt, /They need no running workflow, but they take workspace_uri = the absolute workspace folder path/);
		// CI-144: building a workflow from a description
		assert.match(prompt, /Workflow canvases: anyagent_get_workflow_context .* anyagent_edit_workflow to build or change/);
		assert.match(prompt, /BUILDING A WORKFLOW FROM A DESCRIPTION/);
		assert.match(prompt, /What I added that you didn't mention/);
	});
});
