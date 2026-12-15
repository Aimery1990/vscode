/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AGENT_CENTRAL_WEB_PROMPT, AGENT_CENTRAL_WEB_TOOL_IDS, isAgentCentralWebTool, IWebChatMessage, webChatMessagesAfter, webToolRefusal } from '../../common/agentCentralWebChat.js';
import { AGENT_CENTRAL_TOOL_IDS } from '../../common/agentCentralTools.js';

suite('Agent Central conversations from AnyAgent Web (ANYAG-0573)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('only the read tools (CI-162: with the chat history search) and the three memory tools (CI-161), all of them Agent Central tools', () => {
		assert.deepStrictEqual([...AGENT_CENTRAL_WEB_TOOL_IDS].sort(), ['anyagent_get_ticket_data', 'anyagent_get_ticket_history', 'anyagent_list_workspaces', 'anyagent_memory_list', 'anyagent_memory_read', 'anyagent_memory_write', 'anyagent_query_workspace_tree', 'anyagent_search_chat_history']);
		for (const id of AGENT_CENTRAL_WEB_TOOL_IDS) {
			assert.ok(AGENT_CENTRAL_TOOL_IDS.includes(id), id);
		}
		for (const id of ['anyagent_update_ticket', 'anyagent_delete_ticket', 'anyagent_run_ticket', 'anyagent_create_ticket', 'anyagent_execute_workflow', 'CREATE_TICKETS']) {
			assert.strictEqual(isAgentCentralWebTool(id), false, id);
		}
		assert.ok(webToolRefusal('anyagent_update_ticket').startsWith('Not run: anyagent_update_ticket'));
		assert.ok(AGENT_CENTRAL_WEB_PROMPT.includes('only READ'));
		assert.ok(AGENT_CENTRAL_WEB_PROMPT.includes('The one exception is long-term memory: anyagent_memory_list, anyagent_memory_read, anyagent_memory_write'));
	});

	test('poll returns the messages after the last finished one; a reply being written comes again', () => {
		const m: IWebChatMessage[] = [
			{ id: 'u1', role: 'user', text: 'hi', done: true },
			{ id: 'a1', role: 'assistant', text: 'hello', done: true },
			{ id: 'u2', role: 'user', text: 'more', done: true },
			{ id: 'a2', role: 'assistant', text: 'wri', done: false },
		];
		assert.deepStrictEqual(webChatMessagesAfter(m, undefined).map(x => x.id), ['u1', 'a1', 'u2', 'a2']);
		assert.deepStrictEqual(webChatMessagesAfter(m, 'a1').map(x => x.id), ['u2', 'a2']);
		assert.deepStrictEqual(webChatMessagesAfter(m, 'a2').map(x => x.id), ['a2']);
		assert.deepStrictEqual(webChatMessagesAfter(m, 'unknown').map(x => x.id), ['u1', 'a1', 'u2', 'a2']);
	});
});
