/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { URI } from '../../../../../base/common/uri.js';
import { ITicketSubtreeFolder, ITicketSubtreeNode } from '../../../workspacesExplorer/common/ticketSubtreeCount.js';
import { addWebFolderNodes, NOT_ALLOWED_FROM_WEB, planAnyAgentWebRequest, toolTextToResult, treeResultForWeb, treeViewToNodes, webFolderNodes } from '../../common/anyagentWebRequests.js';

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
		for (const m of ['updateTicket', 'runTicketWithChildren', 'RUNTICKET', 'run', 'stopAll', 'STOPRUN', 'deleteTicket', 'createTicket', 'anyagent_update_ticket', 'openTerminal', 'executeCommand', 'toString', '__proto__', 'constructor', '', 'chat.delete', 'GETTICKET']) {
			assert.deepStrictEqual(planAnyAgentWebRequest(m, {}), { kind: 'error', error: NOT_ALLOWED_FROM_WEB }, m);
		}
	});

	test('chat', () => {
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.send', { text: ' hi ', session_id: 's1', role: 'system' }), { kind: 'chatSend', text: 'hi', sessionId: 's1' });
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.send', { text: 'hi' }), { kind: 'chatSend', text: 'hi', sessionId: undefined });
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.poll', { session_id: 's1', after: 'm1' }), { kind: 'chatPoll', sessionId: 's1', after: 'm1' });
	});

	test('UI-156: chat.list and chat.open read the computer\'s chats; only their own parameters pass', () => {
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.list', { anything: 1, session_id: 's1' }), { kind: 'chatList' });
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.open', { session_id: ' s1 ', text: 'x', role: 'system' }), { kind: 'chatOpen', sessionId: 's1', before: undefined, limit: undefined });
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.open', { session_id: 's1', before: 'm4', limit: '20' }), { kind: 'chatOpen', sessionId: 's1', before: 'm4', limit: 20 });
		assert.strictEqual(planAnyAgentWebRequest('chat.open', {}).kind, 'error');
		for (const limit of [0, 101, 2.5, -1]) {
			assert.strictEqual(planAnyAgentWebRequest('chat.open', { session_id: 's1', limit }).kind, 'error', String(limit));
		}
		for (const m of ['chat.rename', 'chat.remove', 'chat.clear', 'chat.write', 'CHAT.LIST']) {
			assert.deepStrictEqual(planAnyAgentWebRequest(m, { session_id: 's1' }), { kind: 'error', error: NOT_ALLOWED_FROM_WEB }, m);
		}
	});

	test('CI-162: the Memory list (read) and deleting one memory (scope + name only)', () => {
		assert.deepStrictEqual(planAnyAgentWebRequest('memory.list', { scope: 'user', anything: 1 }), { kind: 'memoryList' });
		// CI-222: the old "workspace" scope is the group "chat" (where the chat saves); "user" is "shared"
		assert.deepStrictEqual(planAnyAgentWebRequest('memory.delete', { scope: 'workspace', name: ' report-day ', body: 'x', action: 'add' }), { kind: 'memoryDelete', group: 'chat', name: 'report-day' });
		assert.strictEqual(planAnyAgentWebRequest('memory.delete', { scope: 'global', name: 'x' }).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('memory.delete', { scope: 'user' }).kind, 'error');
		assert.deepStrictEqual(planAnyAgentWebRequest('memory.undo', { session_id: 's1', message_id: 'm4', index: 1, body: 'x' }), { kind: 'memoryUndo', sessionId: 's1', messageId: 'm4', index: 1 });
		assert.strictEqual(planAnyAgentWebRequest('memory.undo', { session_id: 's1', message_id: 'm4', index: -1 }).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('memory.undo', { session_id: 's1', index: 0 }).kind, 'error');
		for (const m of ['memory.write', 'memory.update', 'memory.add', 'memory.edit']) {
			assert.deepStrictEqual(planAnyAgentWebRequest(m, { scope: 'user', name: 'x' }), { kind: 'error', error: NOT_ALLOWED_FROM_WEB }, m);
		}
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

	test('UI-138: a workflow\'s run folder and the tickets in it are tree nodes (the text tree lists ticket folders only)', () => {
		const ws = URI.file('/ws');
		const at = (...p: string[]) => URI.joinPath(ws, ...p);
		const pathOf = (r: URI) => r.path.startsWith('/ws/') ? r.path.slice(3) : undefined;
		const ticket = (id: string, parent: string[], extra: Partial<ITicketSubtreeNode> = {}): ITicketSubtreeNode => ({ removed: false, children: [], resource: at(...parent, id), ticketId: id, title: `T ${id}`, type: 'task', status: 'Done', ...extra });
		const runFolder: ITicketSubtreeFolder = {
			resource: at('W-0012', 'run-001_2026-12-14_1656'), name: 'run-001_2026-12-14_1656',
			children: [ticket('W-0025', ['W-0012', 'run-001_2026-12-14_1656']), ticket('W-0026', ['W-0012', 'run-001_2026-12-14_1656'], { removed: true })]
		};
		const folders = webFolderNodes([runFolder, { resource: URI.file('/elsewhere/x'), name: 'x', children: [] }], pathOf);
		assert.deepStrictEqual(folders.map(f => [f.ticket_id, f.title, f.node_kind, f.run_folder, f.child_count]), [
			['/W-0012/run-001_2026-12-14_1656', 'run-001_2026-12-14_1656', 'folder', 'Run 1, started 2026-12-14 16:56', 2]
		]);
		assert.deepStrictEqual(folders[0].children.map(c => [c.ticket_id, c.ticket_path, c.status, c.removed ?? false]), [
			['W-0025', '/W-0012/run-001_2026-12-14_1656/W-0025', 'Done', false],
			['W-0026', '/W-0012/run-001_2026-12-14_1656/W-0026', 'Done', true]
		]);
		assert.strictEqual(webFolderNodes([{ resource: at('plain'), name: 'plain', children: [] }], pathOf)[0].run_folder, undefined);

		// the workflow is the last row, its children were read (none): the run folder is added; a last-level ticket whose
		// children were not read yet (child_count 3, no children) gets its folders when the website loads that level
		const nodes = treeViewToNodes([
			'  \u251c\u2500\u2500 [task] W-0004 [task] Deep (Status: Todo, 3 sub-items)',
			'  \u2514\u2500\u2500 [workflow] W-0012 [workflow] Test AI Workflow (Status: Done)'
		].join('\n'), '/');
		addWebFolderNodes(nodes, p => p === '/W-0012' || p === '/W-0004' ? [runFolder] : undefined, pathOf);
		assert.deepStrictEqual(nodes.map(n => [n.ticket_id, n.child_count, n.children.map(c => c.ticket_id)]), [
			['W-0004', 3, []],
			['W-0012', 1, ['/W-0012/run-001_2026-12-14_1656']]
		]);
	});
});
