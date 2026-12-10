/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NOT_ALLOWED_FROM_WEB, planAnyAgentWebRequest, toolTextToResult, treeResultForWeb, treeViewToNodes } from '../../common/anyagentWebRequests.js';

suite('AnyAgent Web: only read requests and chat are answered (ANYAG-0573)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the four read methods map to the read tools with only their known parameters', () => {
		assert.deepStrictEqual(planAnyAgentWebRequest('listWorkspaces', { anything: 1 }), { kind: 'tool', toolId: 'anyagent_list_workspaces', parameters: {} });
		assert.deepStrictEqual(planAnyAgentWebRequest('getTree', { workspace_id: 'W-0000', ticket_id: 'W-0001', depth: 2, updates: { '/Status': 'Done' } }),
			{ kind: 'tool', toolId: 'anyagent_query_workspace_tree', parameters: { workspace_id: 'W-0000', parent_ticket_id: 'W-0001', max_depth: 2 } });
		assert.deepStrictEqual(planAnyAgentWebRequest('getTicket', { ticket_id: 'W-0001', field_path: '/Custom/api', updates: {} }),
			{ kind: 'tool', toolId: 'anyagent_get_ticket_data', parameters: { ticket_id: 'W-0001' } });
		assert.deepStrictEqual(planAnyAgentWebRequest('getHistory', { workspace_id: 'W', ticket_id: 'W-0001', limit: 9999, worklog_record: {} }),
			{ kind: 'tool', toolId: 'anyagent_get_ticket_history', parameters: { workspace_id: 'W', ticket_id: 'W-0001', limit: 500 } });
	});

	test('missing or bad parameters are errors', () => {
		assert.strictEqual(planAnyAgentWebRequest('getTree', {}).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('getTree', { workspace_id: 'W', depth: 0 }).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('getTree', { workspace_id: 'W', depth: 1.5 }).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('getTicket', { ticket_id: '  ' }).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('getHistory', null).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('chat.send', { text: '   ' }).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('chat.poll', {}).kind, 'error');
	});

	test('every other method, including the write tools and prototype names, is not allowed', () => {
		for (const m of ['updateTicket', 'runTicketWithChildren', 'RUNTICKET', 'run', 'stopRun', 'deleteTicket', 'createTicket', 'anyagent_update_ticket', 'openTerminal', 'executeCommand', 'toString', '__proto__', 'constructor', '', 'chat.delete', 'GETTICKET']) {
			assert.deepStrictEqual(planAnyAgentWebRequest(m, {}), { kind: 'error', error: NOT_ALLOWED_FROM_WEB }, m);
		}
	});

	test('chat', () => {
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.send', { text: ' hi ', session_id: 's1', role: 'system' }), { kind: 'chatSend', text: 'hi', sessionId: 's1' });
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.send', { text: 'hi' }), { kind: 'chatSend', text: 'hi', sessionId: undefined });
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.poll', { session_id: 's1', after: 'm1' }), { kind: 'chatPoll', sessionId: 's1', after: 'm1' });
	});

	test('tool text becomes data', () => {
		assert.deepStrictEqual(toolTextToResult('{"a":1}'), { a: 1 });
		assert.deepStrictEqual(toolTextToResult('plain'), { text: 'plain' });
	});

	test('the text tree of queryWorkspaceTree becomes nested nodes for the website', () => {
		const tree = [
			'  \u251c\u2500\u2500 [task] W-0001 [task] First (one) (Status: Todo)',
			'  \u251c\u2500\u2500 [task] W-0002 [task] Parent (Status: In Progress)',
			'  \u2502   \u251c\u2500\u2500 [task] W-0003 [task] Child (Status: Done)',
			'  \u2502   \u2514\u2500\u2500 [job] W-0004 [job] Deep (Status: Todo, 3 sub-items)',
			'  \u2514\u2500\u2500 [note] W-0005 [note] Last (Status: Blocked) [CURRENT FOCUS]',
			'  (not a ticket line)'
		].join('\n');
		const nodes = treeViewToNodes(tree, '/');
		assert.deepStrictEqual(nodes.map(n => [n.ticket_id, n.title, n.status, n.child_count, n.ticket_path]), [
			['W-0001', 'First (one)', 'Todo', 0, '/W-0001'],
			['W-0002', 'Parent', 'In Progress', 2, '/W-0002'],
			['W-0005', 'Last', 'Blocked', 0, '/W-0005']
		]);
		assert.deepStrictEqual(nodes[1].children.map(n => [n.ticket_id, n.ticket_type, n.child_count, n.children.length, n.ticket_path]), [
			['W-0003', 'task', 0, 0, '/W-0002/W-0003'],
			['W-0004', 'job', 3, 0, '/W-0002/W-0004']
		]);
		assert.deepStrictEqual(treeViewToNodes('  \u2514\u2500\u2500 [task] W-0009 [task] Below (Status: Todo)', '/W-0002/W-0004')[0].ticket_path, '/W-0002/W-0004/W-0009');
		const web = treeResultForWeb({ workspace_id: 'W', base_ticket_path: '/', max_depth: 2, tree_view: tree, matching_tickets: [{ folder_path: '/Users/x' }] }) as Record<string, unknown>;
		assert.deepStrictEqual(Object.keys(web).sort(), ['base_ticket_path', 'max_depth', 'nodes', 'tree_view', 'workspace_id']);
	});
});
