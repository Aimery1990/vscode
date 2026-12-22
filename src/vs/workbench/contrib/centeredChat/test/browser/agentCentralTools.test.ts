/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IToolData, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { AGENT_CENTRAL_TOOL_IDS, describeAgentCentralToolsForPrompt, getAgentCentralToolIds, IAgentCentralToolSource } from '../../common/agentCentralTools.js';
import { CenteredChatWidget } from '../../browser/centeredChatWidget.js';
import { AGENT_TOOLS } from '../../../aiAgent/common/agentToolRegistry.js';
import { AI_AGENT_PERMISSIONS, DEFAULT_AI_AGENT_PERMISSIONS } from '../../../aiAgent/common/aiAgentToolGroups.js';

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
		'anyagent_check_ticket_relations', 'anyagent_run_ticket', 'anyagent_operate_ticket_table', 'anyagent_edit_components', 'anyagent_manage_attachments',
		'anyagent_list_custom_modules', 'anyagent_generate_custom_module', 'anyagent_toggle_custom_module_status',
		'anyagent_delete_custom_module', 'anyagent_list_credentials',
		'anyagent_get_workflow_context', 'anyagent_get_workflow', 'anyagent_edit_workflow',
		// CI-219: the flow as code (offered and described only when "Build workflows by" is Code)
		'anyagent_workflow_code',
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
		'anyagent_list_components', 'anyagent_get_component_spec', 'anyagent_validate_component_config', 'anyagent_run_component'
	];
	/** CI-188: described by their own block of the system prompt (only when the setting gives them), not in the tool lines. */
	const CODING = ['anyagent_workflow_code', 'anyagent_list_files', 'anyagent_read_file', 'anyagent_search_files', 'anyagent_write_file', 'anyagent_edit_file', 'anyagent_delete_file', 'anyagent_run_command', 'anyagent_explore', 'anyagent_project_map', 'anyagent_find_symbol', 'anyagent_file_outline', 'anyagent_save_project_note'];

	const toolData = (id: string): IToolData => ({ id, displayName: id, modelDescription: id, source: ToolDataSource.Internal });
	const source = (ids: string[]): IAgentCentralToolSource => {
		const map = new Map(ids.map(id => [id, toolData(id)]));
		return { getTool: id => map.get(id), getAllToolsIncludingDisabled: () => map.values() };
	};

	test('the list has all 55 AnyAgent tools, each once', () => {
		assert.deepStrictEqual([...AGENT_CENTRAL_TOOL_IDS].sort(), [...EXPECTED].sort());
		assert.strictEqual(new Set(AGENT_CENTRAL_TOOL_IDS).size, 55);
	});

	test('every registered listed tool is given; an unregistered one is skipped; another anyagent_* tool is added; other tools are not', () => {
		const registered = EXPECTED.filter(id => id !== 'anyagent_manage_attachments').concat(['anyagent_future_tool', 'vscode_editFile', 'manage_todo_list']);
		const ids = getAgentCentralToolIds(source(registered));
		assert.deepStrictEqual(ids, AGENT_CENTRAL_TOOL_IDS.filter(id => id !== 'anyagent_manage_attachments').concat(['anyagent_future_tool']));
		assert.deepStrictEqual(getAgentCentralToolIds(source([])), []);
	});

	test('CI-22: the system prompt names every tool once, with the registry\'s words only (no hand-written tool or permission lists)', () => {
		const prompt = (CenteredChatWidget as unknown as { readonly ANYAGENT_SYSTEM_PROMPT: string }).ANYAGENT_SYSTEM_PROMPT;
		for (const id of EXPECTED.filter(id => !CODING.includes(id))) {
			assert.ok(prompt.includes(`- ${id}: `), id);
		}
		for (const id of CODING) {
			assert.ok(!prompt.includes(`- ${id}: `), id);
		}
		assert.ok(prompt.includes(describeAgentCentralToolsForPrompt()));
		// each tool line is the registry's `use`, and no other line describes the same tool by hand
		for (const t of AGENT_TOOLS.filter(t => !CODING.includes(t.id))) {
			assert.ok(prompt.includes(`- ${t.id}: ${t.use}`), t.id);
		}
		assert.ok(!/WHICH TOOL FOR WHAT/.test(prompt));
		assert.ok(!/Rows of a Data Table card: anyagent_operate_ticket_table/.test(prompt));
		assert.ok(!/text, textarea, select \/ multiselect with options/.test(prompt), 'no hand-written component list');
		// the permissions of an AI Agent card come from the permission list
		assert.ok(prompt.includes(AI_AGENT_PERMISSIONS.map(p => p.id).join(', ')));
		assert.ok(prompt.includes(`a new card has ${DEFAULT_AI_AGENT_PERMISSIONS.join(', ')}`));
		// CI-144: building a workflow from a description
		assert.match(prompt, /BUILDING A WORKFLOW FROM A DESCRIPTION/);
		assert.match(prompt, /What I added that you didn't mention/);
		// shorter than before CI-22 (about 22 900 characters then, 21 626 after); UI-185 added the answer rules (about 800)
		// CI-215: + the evidence, estimate and earlier-messages answer rules
		assert.ok(prompt.length < 23400, `${prompt.length}`);
	});
});
