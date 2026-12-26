/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { checkAiAgentToolCall, guardGrantsNeeded, IAiAgentGuardContext, otherWorkspaceNamed, PROTECTED_PLACE_TEXT, withOwnWorkspace, withRealWorkspace } from '../../common/aiAgentGuard.js';
import { IPlaceHost, placeOutsideAll } from '../../common/realPlaces.js';

/*
 * CI-282 (ANYAG-1128): the place a ticket or folder argument leads to counts, not how it is written. A stand-in for the
 * tools' look-up: an ID, a title or the end of a path in every open workspace, else a path below the workspace folder.
 */
suite('CI-282 where the places of a call really are', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const OWN = '/spaces/DEMOW';
	const links: Record<string, string> = { [`${OWN}/out`]: '/spaces/SHOP', [`${OWN}/in`]: `${OWN}/DEMOW-0116` };
	const titles: Record<string, string> = { 'Prices': '/spaces/SHOP/SHOP-0001', 'My notes': `${OWN}/DEMOW-0200` };
	const there = new Set(['/', '/spaces', OWN, `${OWN}/DEMOW-0116`, `${OWN}/DEMOW-0116/DEMOW-0123`, `${OWN}/DEMOW-0200`, `${OWN}/OLD-0009`, '/spaces/SHOP', '/spaces/SHOP/SHOP-0001', '/spaces/.ssh']);
	const norm = (p: string): string => {
		const out: string[] = [];
		for (const s of p.split('/').filter(Boolean)) { if (s === '..') { out.pop(); } else if (s !== '.') { out.push(s); } }
		return `/${out.join('/')}`;
	};
	const realpath = async (raw: string) => {
		const p = norm(raw);
		const link = Object.keys(links).find(l => p === l || p.startsWith(`${l}/`));
		const real = link ? links[link] + p.slice(link.length) : p;
		return there.has(real) ? real : undefined;
	};
	const findTicket = async (ref: string) => titles[ref] ?? [...there].find(t => t.endsWith(`/${ref}`) && /-\d/.test(t))
		?? await (async p => await realpath(p) && p)(ref.startsWith('file://') ? ref.slice(7) : ref.startsWith('/') ? ref : `${OWN}/${ref}`);
	const ctx = (o: Partial<IAiAgentGuardContext> = {}): IAiAgentGuardContext => ({
		permissions: ['tickets.read', 'tickets.create', 'tickets.change', 'tickets.delete', 'tickets.run'], scope: 'workspace', cardLabel: 'AI', ticketId: 'DEMOW-0116', ticketFolder: `${OWN}/DEMOW-0116`,
		workspaceFolder: OWN, workspaceCode: 'DEMOW', chainTicketIds: [], realpath, resolveTicketFolder: findTicket, ...o
	});
	const wide = ctx({ permissions: [...ctx().permissions, 'workspaces.read'] });

	const READS: [string, Record<string, unknown>][] = [
		['GET_TICKET', { workspace_uri: OWN, ticket_id_or_path: 'SHOP-0001' }], ['GET_TICKET', { workspace_uri: OWN, ticket_id_or_path: 'Prices' }],
		['GET_TICKET', { workspace_uri: OWN, ticket_id_or_path: `${OWN}/../SHOP/SHOP-0001` }], ['GET_TICKET', { workspace_uri: OWN, ticket_id_or_path: `file://${OWN}/%2e%2e/SHOP/SHOP-0001` }],
		['GET_TICKET', { workspace_uri: OWN, ticket_id_or_path: 'out/SHOP-0001' }], ['GET_OUTPUTS', { ticket: { ticketId: 'DEMOW-0123', entityUri: 'file:///spaces/SHOP/SHOP-0001' } }],
		['GET_OUTPUTS', { ticket: 'Prices' }], ['GET_TICKETS', { path: '../SHOP' }], ['GET_TICKETS', { path: `${OWN}/../SHOP` }], ['GET_TICKETS', { path: `${OWN}/out` }], ['GET_TICKETS', { path: '..' }],
		['anyagent_query_workspace_tree', { parent_ticket_id: '../SHOP' }], ['anyagent_get_ticket_data', { ticket_id: '../SHOP' }], ['anyagent_get_ticket_data', { ticket_id: '/../SHOP' }],
		['anyagent_read_run_log', { ticket_id: 'out' }], ['anyagent_get_workflow', { ticket_id: '../SHOP/SHOP-0001' }], ['anyagent_get_workflow_state', { workflow_uri: `${OWN}/../SHOP/SHOP-0001` }]
	];

	test('reading: every way into another workspace is asked for, none with "Use other workspaces"', async () => {
		for (const [tool, args] of READS) {
			const say = `${tool} ${JSON.stringify(args)}`;
			assert.match((await checkAiAgentToolCall(ctx(), tool, args)) ?? '', /in another workspace/, say);
			assert.deepStrictEqual(await guardGrantsNeeded(ctx(), tool, args), [{ kind: 'permission', permission: 'workspaces.read' }], say);
			assert.match((await otherWorkspaceNamed(ctx(), tool, args)) ?? '', /^\/spaces/, say);
			assert.strictEqual(await checkAiAgentToolCall(wide, tool, args), undefined, say);
		}
	});

	const CHANGES: [string, Record<string, unknown>][] = [
		['CREATE_TICKETS', { workspace_uri: OWN, target_path: '../SHOP', title: 't' }], ['CREATE_TICKETS', { workspace_uri: OWN, target_path: 'DEMOW-0116/../../SHOP', title: 't' }],
		['CREATE_TICKETS', { workspace_uri: OWN, target_path: '/spaces/SHOP', title: 't' }], ['CREATE_TICKETS', { target_path: 'out', title: 't' }],
		['anyagent_create_ticket', { parent_ticket: '../SHOP', title: 't' }], ['anyagent_update_ticket', { ticket_id: '../SHOP/SHOP-0001', updates: {} }], ['anyagent_delete_ticket', { ticket_id: 'out/SHOP-0001' }],
		['anyagent_move_ticket', { ticket_id: 'DEMOW-0123', target_parent_id: '../SHOP' }], ['anyagent_manage_links', { source_ticket_ids: 'DEMOW-0123', target_ticket_ids: 'DEMOW-0200, SHOP-0001', action: 'add_links' }],
		['anyagent_run_ticket', { ticket_id: '../SHOP/SHOP-0001' }], ['anyagent_execute_workflow', { workflow_uri: `${OWN}/../SHOP/SHOP-0001` }], ['anyagent_edit_workflow', { ticket_id: '../SHOP/SHOP-0001' }]
	];

	test('changing: every way into another workspace is asked for, this one call', async () => {
		for (const [tool, args] of CHANGES) {
			const say = `${tool} ${JSON.stringify(args)}`;
			for (const c of [ctx(), wide]) {
				assert.match((await checkAiAgentToolCall(c, tool, args)) ?? '', /only change tickets of its own workspace/, say);
				assert.deepStrictEqual(await guardGrantsNeeded(c, tool, args), [{ kind: 'otherWorkspace' }], say);
			}
			assert.ok(await checkAiAgentToolCall(ctx({ scope: 'children' }), tool, args), say);
		}
		// what the user is asked for is where the new ticket is made
		for (const target_path of ['../SHOP', 'DEMOW-0116/../../SHOP', '/spaces/SHOP', 'out']) {
			assert.deepStrictEqual(await withRealWorkspace(ctx(), 'CREATE_TICKETS', { workspace_uri: OWN, target_path, title: 't' }), { workspace_uri: '/spaces/SHOP', target_path: '', title: 't' }, target_path);
		}
	});

	test('nothing in the own workspace is asked for, however it is written', async () => {
		for (const [tool, args] of [
			['GET_TICKET', { ticket_id_or_path: 'DEMOW-0200' }], ['GET_TICKET', { ticket_id_or_path: 'My notes' }], ['GET_TICKET', { ticket_id_or_path: `${OWN}/../DEMOW/DEMOW-0200` }], ['GET_TICKET', { ticket_id_or_path: 'in' }],
			['GET_TICKET', { ticket_id_or_path: 'OLD-0009' }], ['GET_TICKET', { ticket_id_or_path: 'no such title' }], ['GET_OUTPUTS', { ticket: { entityUri: `file://${OWN}/DEMOW-0200` } }],
			['GET_TICKETS', { path: '.' }], ['GET_TICKETS', { path: '/' }], ['GET_TICKETS', { path: 'DEMOW-0116/../DEMOW-0200' }], ['anyagent_get_ticket_data', { ticket_id: '/DEMOW-0116/DEMOW-0123' }],
			['anyagent_get_ticket_data', { ticket_id: 'OLD-0009' }], ['anyagent_query_workspace_tree', { parent_ticket_id: '/' }], ['anyagent_update_ticket', { ticket_id: 'DEMOW-0116/../DEMOW-0200', updates: {} }],
			['CREATE_TICKETS', { target_path: 'tasks/new' }], ['CREATE_TICKETS', { target_path: '/DEMOW-0200' }], ['CREATE_TICKETS', { target_path: `${OWN}/DEMOW-0200` }], ['CREATE_TICKETS', { target_path: 'in' }], ['CREATE_TICKETS', {}],
			['anyagent_create_ticket', { parent_ticket: '/' }], ['anyagent_execute_workflow', { workflow_uri: `file://${OWN}/DEMOW-0200` }]
		] as [string, Record<string, unknown>][]) {
			assert.strictEqual(await checkAiAgentToolCall(ctx(), tool, args), undefined, `${tool} ${JSON.stringify(args)}`);
		}
	});

	test('the tool gets the plain place; "." does not search every workspace', async () => {
		const plain = async (tool: string, args: Record<string, unknown>) => withRealWorkspace(ctx(), tool, args);
		assert.deepStrictEqual(await plain('CREATE_TICKETS', { target_path: `${OWN}/DEMOW-0200` }), { workspace_uri: OWN, target_path: 'DEMOW-0200' });
		assert.deepStrictEqual(await plain('anyagent_get_ticket_data', { ticket_id: 'DEMOW-0116/../DEMOW-0200' }), { ticket_id: 'DEMOW-0200' });
		assert.deepStrictEqual(await plain('GET_TICKETS', { path: `${OWN}/../SHOP` }), { path: '/spaces/SHOP' });
		assert.deepStrictEqual(await plain('anyagent_get_ticket_data', { ticket_id: '../SHOP' }), { ticket_id: '../SHOP', workspace_id: OWN });
		const file = { path: '../x', folder: '..' };
		assert.strictEqual(await plain('anyagent_read_file', file), file, 'file tools have their own check');
		for (const path of ['.', '/', './', undefined]) {
			assert.strictEqual(withOwnWorkspace(ctx(), 'GET_TICKETS', { path }, ['path']).path, OWN);
		}
		assert.strictEqual(withOwnWorkspace(ctx(), 'anyagent_get_ticket_data', { workspace_id: 'current' }, ['workspace_id']).workspace_id, 'DEMOW');
		assert.strictEqual(withOwnWorkspace(wide, 'GET_TICKETS', { path: '.' }, ['path']).path, '.');
	});

	test('the change scope counts the real place too', async () => {
		const c = ctx({ scope: 'children' });
		assert.strictEqual(await checkAiAgentToolCall(c, 'CREATE_TICKETS', { target_path: 'DEMOW-0116/DEMOW-0123' }), undefined);
		for (const target_path of ['DEMOW-0200', 'DEMOW-0116/../DEMOW-0200']) {
			assert.match((await checkAiAgentToolCall(c, 'CREATE_TICKETS', { target_path }))!, /outside this AI Agent's change scope/, target_path);
		}
	});

	test('a protected place stays closed whatever was allowed, and nobody is asked', async () => {
		const protectedPlace = async (p: string) => p.startsWith('/spaces/.ssh') || p.startsWith('/spaces/SHOP');
		const workspaceFolderOf = async (code: string) => code.toUpperCase() === 'SHOP' ? '/spaces/SHOP' : undefined;
		for (const c of [ctx({ protectedPlace, workspaceFolderOf }), { ...wide, protectedPlace, workspaceFolderOf, otherWorkspaceAllowed: true }]) {
			for (const [tool, args] of [...READS.filter(([, a]) => a.path !== '..'), ...CHANGES, ['CREATE_TICKETS', { target_path: '../.ssh' }], ['anyagent_get_ticket_data', { workspace_id: 'SHOP', ticket_id: 'x' }], ['anyagent_get_ticket_data', { ticket_id: 'SHOP-0001' }]] as [string, Record<string, unknown>][]) {
				const say = `${tool} ${JSON.stringify(args)}`;
				assert.strictEqual(await checkAiAgentToolCall(c, tool, args), PROTECTED_PLACE_TEXT, say);
				assert.strictEqual(await guardGrantsNeeded(c, tool, args), undefined, say);
			}
			assert.strictEqual(await checkAiAgentToolCall(c, 'GET_TICKET', { ticket_id_or_path: 'DEMOW-0200' }), undefined);
		}
	});

	test('Agent Central: every open workspace is fine, a place outside of all of them is told', async () => {
		const host: IPlaceHost = { root: OWN, realpath, findTicket };
		const at = async (tool: string, args: Record<string, unknown>, all = [OWN, '/spaces/SHOP']) => (await placeOutsideAll(host, tool, args, all)).folder;
		for (const [tool, args] of [...READS, ...CHANGES]) {
			assert.strictEqual(await at(tool, args), undefined, `${tool} ${JSON.stringify(args)}`);
		}
		assert.strictEqual(await at('GET_TICKET', { ticket_id_or_path: 'SHOP-0001' }, [OWN]), '/spaces/SHOP/SHOP-0001');
		assert.strictEqual(await at('anyagent_update_ticket', { ticket_id: '../SHOP/SHOP-0001' }, [OWN]), '/spaces/SHOP/SHOP-0001');
		assert.strictEqual(await at('anyagent_get_ticket_data', { workspace_id: '/spaces/SHOP', ticket_id: 'x' }, [OWN]), '/spaces/SHOP');
		assert.strictEqual(await at('CREATE_TICKETS', { target_path: '../loose' }), '/spaces/loose');
		assert.strictEqual(await at('GET_TICKET', { ticket_id_or_path: '/spaces/not-there' }), undefined, 'nothing to read there');
	});
});
