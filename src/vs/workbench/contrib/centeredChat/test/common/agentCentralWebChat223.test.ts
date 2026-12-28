/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AI_AGENT_PERMISSION_IDS, CODING_PERMISSIONS } from '../../../aiAgent/common/aiAgentToolGroups.js';
import { agentCentralChatTools } from '../../common/agentCentralBuildMode.js';
import { AGENT_CENTRAL_TOOL_IDS } from '../../common/agentCentralTools.js';
import * as webChat from '../../common/agentCentralWebChat.js';
import { AGENT_CENTRAL_PERMISSION_WAIT_TEXT, AgentCentralProgress } from '../../common/agentCentralProgress.js';
import { ANYAGENT_WEB_METHODS, planAnyAgentWebRequest } from '../../../anyagentWeb/common/anyagentWebRequests.js';

/** Agent Central's settings by default ("Files and Commands": read files; no SSH, no web requests). */
const DEFAULT_PERMISSIONS: readonly string[] = AI_AGENT_PERMISSION_IDS.filter(id => CODING_PERMISSIONS.includes(id) ? id === 'files.read' : id !== 'ssh.run' && id !== 'web.request');

suite('CI-223 (ANYAG-0960): a chat from AnyAgent Web runs like a chat on the computer', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the web has no tool list of its own any more (no read-only list, no refusal)', () => {
		const names = Object.keys(webChat);
		for (const old of ['AGENT_CENTRAL_WEB_TOOL_IDS', 'AGENT_CENTRAL_WEB_READ_TOOL_IDS', 'AGENT_CENTRAL_WEB_MEMORY_TOOL_IDS', 'isAgentCentralWebTool', 'webToolRefusal']) {
			assert.ok(!names.includes(old), old);
		}
	});

	test('every chat gets the full tool set its settings allow: creating a ticket and editing its cards included', () => {
		const tools = AGENT_CENTRAL_TOOL_IDS.map(id => ({ id }));
		const ids = agentCentralChatTools(tools, DEFAULT_PERMISSIONS, 'canvas').map(t => t.id);
		for (const id of ['anyagent_create_ticket', 'anyagent_edit_components', 'anyagent_update_ticket', 'anyagent_run_ticket', 'anyagent_list_workspaces', 'anyagent_memory_write', 'anyagent_run_command']) {
			assert.ok(ids.includes(id), id);
		}
		// a setting turned off takes the tools away for every chat (the web included)
		const noTicketChanges = agentCentralChatTools(tools, DEFAULT_PERMISSIONS.filter(p => !p.startsWith('tickets.')), 'canvas').map(t => t.id);
		assert.ok(!noTicketChanges.includes('anyagent_create_ticket'));
		// the file and command tools are always given: a call the settings do not allow asks the user (CI-202)
		assert.ok(noTicketChanges.includes('anyagent_run_command'));
	});

	test('a waiting permission request: "Waiting for your permission…" (answered on the computer or the phone)', () => {
		assert.strictEqual(AGENT_CENTRAL_PERMISSION_WAIT_TEXT, 'Waiting for your permission…');
		const p = new AgentCentralProgress(40, () => 1000, 0);
		p.handle({ kind: 'step_start', step: 1 });
		p.waitingForPermission = true;
		assert.strictEqual(p.activityText(), 'Waiting for your permission…');
		assert.strictEqual(p.toWeb().activity, 'Waiting for your permission…');
	});

	test('chat.stop: the website\'s Stop of a chat\'s running answer', () => {
		assert.ok(ANYAGENT_WEB_METHODS.includes('chat.stop'));
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.stop', { session_id: 's1' }), { kind: 'chatStop', sessionId: 's1' });
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.stop', {}), { kind: 'error', error: 'session_id is missing.' });
	});
});
