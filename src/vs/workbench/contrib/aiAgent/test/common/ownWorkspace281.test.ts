/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AI_AGENT_PERMISSIONS } from '../../common/aiAgentToolGroups.js';
import { checkAiAgentToolCall, guardGrantsNeeded, IAiAgentGuardContext, otherWorkspaceNamed, withRealWorkspace } from '../../common/aiAgentGuard.js';
import { AGENT_TOOLS } from '../../common/agentToolRegistry.js';
import { buildOnceRequest, buildPermissionRequest, deniedResultText, permissionActionText } from '../../common/permissionRequest.js';
import { placeLine, plainRequest } from '../../common/plainRequest.js';

/*
 * CI-281 (ANYAG-1115): a folder in the agent's own workspace given as the workspace is its own workspace: no question, and
 * the call gets the real one. What really needs the user is said with the ticket and the workspace, never as a tool's name.
 */
suite('CI-281 its own workspace, and requests that say what they act on', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const links: Record<string, string> = { '/spaces/DEMOW/out': '/spaces/OTHER', '/spaces/DEMOW/in': '/spaces/DEMOW/DEMOW-0116', '/my': '/spaces/DEMOW' };
	const there = new Set(['/', '/spaces', '/spaces/DEMOW', '/spaces/DEMOW/DEMOW-0116', '/spaces/DEMOW/DEMOW-0116/DEMOW-0123', '/spaces/DEMOW/DEMOW-0200', '/spaces/OTHER', '/spaces/OTHER/OTHER-0001']);
	const realpath = async (p: string) => {
		const link = Object.keys(links).find(l => p === l || p.startsWith(`${l}/`));
		const real = link ? links[link] + p.slice(link.length) : p;
		return there.has(real) ? real : undefined;
	};
	const ctx = (o: Partial<IAiAgentGuardContext> = {}): IAiAgentGuardContext => ({
		permissions: ['tickets.read', 'tickets.create', 'tickets.change', 'tickets.run'], scope: 'children', cardLabel: 'AI', ticketId: 'DEMOW-0116', ticketFolder: '/spaces/DEMOW/DEMOW-0116',
		workspaceFolder: '/spaces/DEMOW', workspaceCode: 'DEMOW', chainTicketIds: [], realpath,
		resolveTicketFolder: async ref => [...there].find(t => t.endsWith(`/${ref}`)), ...o
	});

	test('a folder in the own workspace is the own workspace: every tool passes and gets the real one', async () => {
		const c = ctx();
		for (const raw of ['/spaces/DEMOW/DEMOW-0116', 'file:///spaces/DEMOW/DEMOW-0116/', '/spaces/DEMOW/DEMOW-0116/DEMOW-0123', '/spaces/OTHER/../DEMOW/DEMOW-0116', '/spaces/DEMOW/in', '/my/DEMOW-0116', '/spaces/DEMOW/not-there-yet', 'DEMOW-0116']) {
			for (const [tool, args, key] of [
				['GET_TICKET', { ticket_id_or_path: 'DEMOW-0123' }, 'workspace_uri'], ['GET_OUTPUTS', { ticket_id: 'DEMOW-0123' }, 'workspace_uri'], ['GET_PRIMITIVES_CATALOG', {}, 'workspace_uri'],
				['anyagent_get_ticket_data', { ticket_id: 'DEMOW-0123' }, 'workspace_id'], ['anyagent_get_workflow', { ticket_id: 'DEMOW-0123' }, 'workspace_id'], ['anyagent_list_custom_modules', {}, 'workspace_id']
			] as [string, Record<string, unknown>, string][]) {
				const permissions = [...c.permissions, 'templates.read' as const];
				assert.strictEqual(await checkAiAgentToolCall({ ...c, permissions }, tool, { ...args, [key]: raw }), undefined, `${tool} ${raw}`);
				assert.deepStrictEqual(await withRealWorkspace(c, tool, { ...args, [key]: raw }), { ...args, [key]: key === 'workspace_id' ? 'DEMOW' : '/spaces/DEMOW' }, `${tool} ${raw}`);
			}
		}
	});

	test('outside, or a link that leads outside: asked as before', async () => {
		for (const raw of ['/spaces/OTHER', '/spaces/DEMOW/out', '/spaces/DEMOW/out/OTHER-0001', '/spaces/DEMOW/../OTHER', '/spaces/DEMOW2', 'OTHER', 'OTHER-0001']) {
			const args = { workspace_uri: raw, ticket_id_or_path: 'DEMOW-0123' };
			assert.match((await checkAiAgentToolCall(ctx(), 'GET_TICKET', args))!, /another workspace/, raw);
			assert.strictEqual(await withRealWorkspace(ctx(), 'GET_TICKET', args), args, raw);
			assert.deepStrictEqual(await guardGrantsNeeded(ctx(), 'GET_TICKET', args), [{ kind: 'permission', permission: 'workspaces.read' }]);
		}
		// links cannot be looked at: as before
		assert.match((await checkAiAgentToolCall(ctx({ realpath: undefined }), 'GET_TICKET', { workspace_uri: '/spaces/DEMOW/DEMOW-0116' }))!, /another workspace/);
	});

	test('what the folder said about the place in the workspace is kept', async () => {
		const c = ctx();
		const inner = '/spaces/DEMOW/DEMOW-0116';
		assert.deepStrictEqual(await withRealWorkspace(c, 'CREATE_TICKETS', { workspace_uri: inner, target_path: 'DEMOW-0123', title: 't' }), { workspace_uri: '/spaces/DEMOW', target_path: 'DEMOW-0116/DEMOW-0123', title: 't' });
		assert.deepStrictEqual(await withRealWorkspace(c, 'CREATE_TICKETS', { workspace_uri: inner, title: 't' }), { workspace_uri: '/spaces/DEMOW', target_path: 'DEMOW-0116', title: 't' });
		assert.deepStrictEqual(await withRealWorkspace(c, 'GET_TICKETS', { workspace_uri: inner }), { workspace_uri: '/spaces/DEMOW', path: inner });
		assert.deepStrictEqual(await withRealWorkspace(c, 'anyagent_create_ticket', { workspace_id: inner, parent_ticket: '/', title: 't' }), { workspace_id: 'DEMOW', parent_ticket: 'DEMOW-0116', title: 't' });
		const up = { workspace_uri: inner, target_path: '../../OTHER' };
		assert.deepStrictEqual(await withRealWorkspace(c, 'CREATE_TICKETS', up), { workspace_uri: '/spaces/OTHER', target_path: '' }, 'out of the workspace: said so (CI-282)');
		assert.match((await checkAiAgentToolCall(c, 'CREATE_TICKETS', up))!, /own workspace/);
	});

	test('the rule for changing tickets stays', async () => {
		for (const workspace_id of [undefined, '/spaces/DEMOW/DEMOW-0116', '/spaces/DEMOW/DEMOW-0200']) {
			const at = workspace_id ? { workspace_id } : {};
			assert.strictEqual(await checkAiAgentToolCall(ctx(), 'anyagent_update_ticket', { ...at, ticket_id: 'DEMOW-0123', updates: {} }), undefined);
			assert.match((await checkAiAgentToolCall(ctx(), 'anyagent_update_ticket', { ...at, ticket_id: 'DEMOW-0200', updates: {} }))!, /outside this AI Agent's change scope/);
		}
		assert.strictEqual(await checkAiAgentToolCall(ctx(), 'CREATE_TICKETS', { workspace_uri: '/spaces/DEMOW/DEMOW-0116', title: 't' }), undefined);
		assert.match((await checkAiAgentToolCall(ctx(), 'CREATE_TICKETS', { workspace_uri: '/spaces/DEMOW/DEMOW-0200', title: 't' }))!, /outside this AI Agent's change scope/);
	});

	test('a ticket of another workspace: the ticket, the workspace and its folder; the model does not get those back', async () => {
		const args = { workspace_id: 'OTHER', ticket_id: 'OTHER-0001' };
		assert.strictEqual(await otherWorkspaceNamed(ctx(), 'anyagent_get_ticket_data', args), 'OTHER');
		assert.strictEqual(await otherWorkspaceNamed(ctx(), 'anyagent_get_ticket_data', { ticket_id: 'OTHER-0001' }), 'OTHER');
		assert.strictEqual(await otherWorkspaceNamed(ctx(), 'anyagent_get_ticket_data', { workspace_uri: 'file:///spaces/OTHER' }), '/spaces/OTHER');
		assert.strictEqual(await otherWorkspaceNamed(ctx(), 'anyagent_get_ticket_data', { ticket_id: 'DEMOW-0001' }), undefined);
		const base = { id: 'r', key: 'k', asker: 'card' as const, who: 'AI Agent "Reader"', args, workspace: 'the workspace Shop (/spaces/OTHER)' };
		const read = buildPermissionRequest({ ...base, tool: 'anyagent_get_ticket_data', refusal: { kind: 'permission', missing: 'workspaces.read', whereToAdd: 'w', error: 'e' } });
		const p = plainRequest(read);
		assert.deepStrictEqual([p.title, p.level, p.does, p.places.map(placeLine)], ['Wants to read the ticket OTHER-0001 in the workspace Shop (/spaces/OTHER)', 'safe', ['Only looks. Nothing is changed.'], ['Look at: ticket OTHER-0001 (workspace OTHER)']]);
		assert.match(p.covers, /covers: looking at the tickets and templates of all your other workspaces/);
		assert.ok(!/Shop|\/spaces/.test(deniedResultText(read)) && /OTHER-0001/.test(deniedResultText(read)));
		const change = buildOnceRequest({ ...base, tool: 'anyagent_update_ticket', why: 'w', needs: 'n' });
		assert.strictEqual(plainRequest(change).title, 'Wants to change the ticket OTHER-0001 in the workspace Shop (/spaces/OTHER)');
	});

	test('no request shows only the name of a tool', () => {
		const ids = [...new Set([...AGENT_TOOLS.map(t => t.id), ...AI_AGENT_PERMISSIONS.flatMap(p => p.tools)])];
		assert.ok(ids.length > 40);
		for (const tool of ids) {
			for (const args of [{}, { ticket_id: 'DEMO-0007', workspace_id: 'DEMO', module_id: 'bug', name: 'n', run_id: 'r1' }]) {
				const text = permissionActionText(tool, args);
				assert.ok(!/^Use |anyagent_|[a-z]_[a-z]|undefined/.test(text) && !text.includes(tool), `${tool}: ${text}`);
			}
		}
		assert.strictEqual(permissionActionText('GET_TICKET', { ticket_id_or_path: '/w/DEMO/DEMO-0012', workspace_uri: '/w/DEMO' }), 'Read the ticket DEMO-0012 in the workspace /w/DEMO');
		assert.strictEqual(permissionActionText('some_new_tool', {}), 'Use the tool "some new tool"');
	});
});
