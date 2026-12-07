/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { IBaseEntitySnapshot, IEntityPersistenceService } from '../../../entityPersistence/common/entityPersistence.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { ITicketWorkflowRuntimeService, TicketWorkflowRuntime } from '../../browser/ticketWorkflowRuntime.js';
import { GetOutputsTool, GetOutputsToolId, GetTicketTool, GetTicketToolId, GetTicketsTool, GetTicketsToolId, pickTicketField } from '../../browser/tools/workflowTools.js';

/*
 * ANYAG-0375 GET_TICKET field and same-ID tickets, ANYAG-0376 GET_TICKETS field keeps each ticket's identity,
 * ANYAG-0377 GET_OUTPUTS: conflicting ticket arguments and a ticket that is not found are errors.
 */

type Tool = GetTicketTool | GetTicketsTool | GetOutputsTool;
function call(tool: Tool, toolId: string, parameters: Record<string, unknown>): Promise<IToolResult> {
	return tool.invoke({ callId: 'c', toolId, parameters, context: undefined } as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
}
function json(result: IToolResult) {
	const part = result.content[0];
	return JSON.parse(part && part.kind === 'text' ? part.value : '{}');
}

const TICKET = {
	success: true, ticketId: 'DEMO-0003', ticketName: 'DEMO-0003', ticketType: 'expense', entityUri: 'file:///tmp/ws/DEMO-0001/DEMO-0003',
	title: 'Taxi', description: '', status: 'Todo', priority: 'Medium', customMetadata: { 'Amount': '42' }, outputs: { total: 42 }
};

suite('ANYAG-0375 / 0376 / 0377 ticket read tools', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('pickTicketField: top-level, then Output item, then card label; exact first, then any case', () => {
		assert.deepStrictEqual(pickTicketField(TICKET, 'status'), { found: true, key: 'status', value: 'Todo' });
		assert.deepStrictEqual(pickTicketField(TICKET, 'total'), { found: true, key: 'total', value: 42 });
		assert.deepStrictEqual(pickTicketField(TICKET, 'amount'), { found: true, key: 'Amount', value: '42' });
		const missing = pickTicketField(TICKET, 'Reviewer');
		assert.strictEqual(missing.found, false);
		assert.ok(!missing.found && missing.available.includes('Amount') && missing.available.includes('status'));
	});

	test('GET_TICKET field: the value with the ticket identity; an unknown field is an error listing the fields', async () => {
		const runtime = { getTicket: async () => TICKET } as unknown as ITicketWorkflowRuntimeService;
		const tool = new GetTicketTool(runtime);
		assert.deepStrictEqual(json(await call(tool, GetTicketToolId, { workspace_uri: '/tmp/ws', ticket_id_or_path: 'DEMO-0003', field: 'Amount' })),
			{ ticketId: 'DEMO-0003', entityUri: 'file:///tmp/ws/DEMO-0001/DEMO-0003', field: 'Amount', value: '42' });
		const bad = await call(tool, GetTicketToolId, { workspace_uri: '/tmp/ws', ticket_id_or_path: 'DEMO-0003', field: 'Reviewer' });
		assert.match(String(bad.toolResultError), /Ticket 'DEMO-0003' has no field 'Reviewer'\. Its fields: .*status.*Amount/);
		assert.ok(tool.getToolData().inputSchema?.properties?.field);
	});

	test('GET_TICKETS field: one {ticketId, entityUri, field, value, found} per ticket; missing is null + found false', async () => {
		const runtime = {
			getTickets: async () => [
				{ ticketId: 'DEMO-0003', entityUri: 'file:///tmp/ws/DEMO-0003', status: 'Todo', customMetadata: { 'Amount': '42' } },
				{ ticketId: 'DEMO-0004', entityUri: 'file:///tmp/ws/DEMO-0004', status: 'Done', customMetadata: {} }
			]
		} as unknown as ITicketWorkflowRuntimeService;
		const res = await call(new GetTicketsTool(runtime), GetTicketsToolId, { workspace_uri: '/tmp/ws', status: 'todo', field: 'amount' });
		assert.deepStrictEqual(json(res), [
			{ ticketId: 'DEMO-0003', entityUri: 'file:///tmp/ws/DEMO-0003', field: 'Amount', value: '42', found: true },
			{ ticketId: 'DEMO-0004', entityUri: 'file:///tmp/ws/DEMO-0004', field: 'amount', value: null, found: false }
		]);
		assert.match(String(res.toolResultMessage), /1 of them have no field 'amount'/);
	});

	test('GET_OUTPUTS: arguments naming different tickets are an error; the same ticket twice is fine', async () => {
		const asked: unknown[] = [];
		const OTHER = { ...TICKET, ticketId: 'DEMO-0004', entityUri: 'file:///tmp/ws/DEMO-0004' };
		const runtime = {
			getTicket: async (_ws: string, t: unknown) => {
				asked.push(t);
				const id = typeof t === 'object' ? (t as { ticketId: string }).ticketId : String(t);
				return /0004/.test(id) ? OTHER : /0003/.test(id) ? TICKET : { success: false, error: `Ticket '${id}' not found in workspace '/tmp/ws'.` };
			},
			getOutputs: async (_ws: string, t: unknown) => { asked.push(t); return { total: 42 }; }
		} as unknown as ITicketWorkflowRuntimeService;
		const tool = new GetOutputsTool(runtime);
		const conflict = await call(tool, GetOutputsToolId, { ticket_id: 'DEMO-0003', ticket: { ticketId: 'DEMO-0004' } });
		assert.strictEqual(conflict.toolResultError, 'The ticket arguments name different tickets: ticket_id \'demo-0003\' -> file:///tmp/ws/DEMO-0001/DEMO-0003, ticket \'demo-0004\' -> file:///tmp/ws/DEMO-0004. Give only one of ticket_id / ticket.');
		assert.ok(!asked.includes(TICKET.entityUri), 'no outputs read');
		asked.length = 0;
		const handle = { ticketId: 'DEMO-0003', entityUri: TICKET.entityUri };
		const ok = await call(tool, GetOutputsToolId, { workspace_uri: '/tmp/ws', ticket_id: 'demo-0003', ticket: handle, ticket_id_or_path: 'DEMO-0003' });
		assert.deepStrictEqual(json(ok), { total: 42 });
		// same text: resolved once, the ticket object is used, the outputs are read from exactly the folder that was found
		assert.deepStrictEqual(asked, [handle, TICKET.entityUri]);
	});

	test('ANYAG-0385 GET_OUTPUTS: a string ticket and ticket_id with different texts agree when they find the same folder', async () => {
		const asked: unknown[] = [];
		const runtime = {
			getTicket: async (_ws: string, t: unknown) => {
				asked.push(t);
				return t === 'NOPE-1' ? { success: false, error: 'Ticket \'NOPE-1\' not found in workspace \'/tmp/ws\'.' } : TICKET;
			},
			getOutputs: async (_ws: string, t: unknown) => { asked.push(t); return { total: 42 }; }
		} as unknown as ITicketWorkflowRuntimeService;
		const tool = new GetOutputsTool(runtime);
		// an ID and a path of the same ticket
		const ok = await call(tool, GetOutputsToolId, { workspace_uri: '/tmp/ws', ticket_id: 'DEMO-0003', ticket: ' DEMO-0001/DEMO-0003 ' });
		assert.deepStrictEqual(json(ok), { total: 42 });
		assert.deepStrictEqual(asked, ['DEMO-0003', ' DEMO-0001/DEMO-0003 ', TICKET.entityUri], 'each resolved once, outputs read from the folder found');
		// one of them is not found
		const bad = await call(tool, GetOutputsToolId, { workspace_uri: '/tmp/ws', ticket_id: 'DEMO-0003', ticket: 'NOPE-1' });
		assert.strictEqual(bad.toolResultError, 'The ticket arguments name different tickets: ticket_id \'demo-0003\' -> file:///tmp/ws/DEMO-0001/DEMO-0003, ticket \'nope-1\' -> not found (Ticket \'NOPE-1\' not found in workspace \'/tmp/ws\'.). Give only one of ticket_id / ticket.');
		assert.match(String(tool.getToolData().modelDescription), /must find the same folder/);
	});

	test('GET_OUTPUTS: a ticket that is not found is an error, not null', async () => {
		const runtime = {
			getTicket: async () => ({ success: false, error: 'Ticket \'NOPE-1\' not found in workspace \'/tmp/ws\'.' }),
			getOutputs: async () => null
		} as unknown as ITicketWorkflowRuntimeService;
		const res = await call(new GetOutputsTool(runtime), GetOutputsToolId, { workspace_uri: '/tmp/ws', ticket_id: 'NOPE-1' });
		assert.match(String(res.toolResultError), /Ticket 'NOPE-1' not found/);
	});
});

suite('ANYAG-0375 getTicket: a ticket ID held by several tickets', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let snapshots: IBaseEntitySnapshot[];
	let runtime: TicketWorkflowRuntime;
	let scanned: string[];
	let indexEntries: { resource: URI; ticketId: string; title: string; type?: string; status?: string }[];
	const WS_A = URI.file('/tmp/ws-a');
	const WS_B = URI.file('/tmp/ws-b');

	async function ticket(folder: URI, id: string, title: string): Promise<void> {
		await fileService.writeFile(URI.joinPath(folder, '.agents', 'ticket.md'), VSBuffer.fromString(`# ${id}\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: task\n- **Title**: ${title}\n- **Status**: Todo\n`));
		snapshots.push({ entityUri: folder.toString(), entityName: id, ticketId: id, title, entityType: 'task', belongsToWorkspaceUri: (folder.path.startsWith(WS_A.path) ? WS_A : WS_B).toString() } as IBaseEntitySnapshot);
	}

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		snapshots = [];
		scanned = [];
		indexEntries = [];
		const entity = { getAllSnapshots: () => snapshots, getSnapshot: () => undefined } as unknown as IEntityPersistenceService;
		const customModules = { getCustomModules: async () => [] } as unknown as ICustomModulesService;
		const explorer = {
			findWorkspaceRootUri: async (u: URI) => u.path.startsWith(WS_A.path) ? WS_A : WS_B,
			getWorkspaces: async () => [{ uri: WS_A }, { uri: WS_B }],
			scanWorkspaceChildren: async (u: URI) => { scanned.push(u.path); return []; },
			getMetadataSnapshot: () => undefined,
			getTicketSearchIndex: async () => ({ entries: indexEntries, truncated: false })
		} as unknown as IWorkspacesExplorerService;
		runtime = new TicketWorkflowRuntime(entity, customModules, fileService, {} as IInstantiationService, new NullLogService(), explorer, {} as ITerminalService);
		await ticket(URI.joinPath(WS_A, 'X-0001'), 'X-0001', 'In A');
		await ticket(URI.joinPath(WS_B, 'X-0001'), 'X-0001', 'In B');
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the one inside workspace_uri wins', async () => {
		const a = await runtime.getTicket(WS_A, 'X-0001');
		assert.strictEqual(a.success, true, a.error);
		assert.strictEqual(a.entityUri, URI.joinPath(WS_A, 'X-0001').toString());
		const b = await runtime.getTicket(WS_B.fsPath, 'x-0001');
		assert.strictEqual(b.entityUri, URI.joinPath(WS_B, 'X-0001').toString());
	});

	test('outside both workspaces (or without a workspace) it is an error listing both folders; an absolute path picks one', async () => {
		const res = await runtime.getTicket('', 'X-0001');
		assert.strictEqual(res.success, false);
		assert.match(String(res.error), /Ambiguous ticket: 2 tickets have the ID 'X-0001' \(\/tmp\/ws-a\/X-0001, \/tmp\/ws-b\/X-0001\)\. Pass the absolute folder path/);
		const exact = await runtime.getTicket('', '/tmp/ws-b/X-0001');
		assert.strictEqual(exact.success, true, exact.error);
		assert.strictEqual(exact.entityUri, URI.joinPath(WS_B, 'X-0001').toString());
	});

	test('CI-136: without a workspace only the open workspaces are searched (never "/"), and not found says so', async () => {
		const res = await runtime.getTicket('', 'NOPE-0009');
		assert.strictEqual(res.success, false);
		assert.strictEqual(res.error, 'Ticket \'NOPE-0009\' not found in any open workspace.');
		assert.deepStrictEqual(scanned, ['/tmp/ws-a', '/tmp/ws-b']);
	});

	test('CI-136 Python GET_TICKET / GET_TICKETS / GET_OUTPUTS / CREATE_TICKETS raise the documented errors', async () => {
		const raises = async (p: Promise<unknown>, re: RegExp) => assert.match(await p.then(() => 'no error', (e: Error) => e.message), re);
		// GET_TICKET
		await raises(runtime.getTicketForPython(WS_A, ''), /^GET_TICKET: give the ticket: its ID, name or path/);
		await raises(runtime.getTicketForPython(WS_A, 'NOPE-0009'), /^Ticket 'NOPE-0009' not found in workspace '\/tmp\/ws-a'\.$/);
		await raises(runtime.getTicketForPython('', 'X-0001'), /^Ambiguous ticket: 2 tickets have the ID 'X-0001'/);
		await raises(runtime.getTicketForPython(WS_A, 'X-0001', 'Reviewer'), /^Ticket 'X-0001' has no field 'Reviewer'\. Its fields: ticketId, .*status/);
		assert.strictEqual(await runtime.getTicketForPython(WS_A, 'X-0001', 'STATUS'), 'Todo', 'a field in any case gives its value');
		const whole = await runtime.getTicketForPython(WS_A, 'X-0001') as Record<string, unknown>;
		assert.strictEqual(whole.entityUri, URI.joinPath(WS_A, 'X-0001').toString());
		// GET_TICKETS
		await raises(runtime.getTicketsForPython(WS_A, { field: 'status', limit: 5 }), /^GET_TICKETS: Give at least one filter \(ticket_type, status, title, or path\); limit and field alone are not filters\.$/);
		await raises(runtime.getTicketsForPython(WS_A, { status: 'Todo', limit: 'abc' }), /'limit' must be a number of 1 or more, got 'abc'/);
		const items = await runtime.getTicketsForPython(WS_A, { ticket_type: 'task', field: 'Reviewer' });
		assert.deepStrictEqual(items, [
			{ ticketId: 'X-0001', entityUri: URI.joinPath(WS_A, 'X-0001').toString(), field: 'Reviewer', value: null, found: false },
			{ ticketId: 'X-0001', entityUri: URI.joinPath(WS_B, 'X-0001').toString(), field: 'Reviewer', value: null, found: false }
		]);
		const titles = await runtime.getTicketsForPython(WS_A, { path: '/tmp/ws-b', field: 'title' });
		assert.deepStrictEqual(titles, [{ ticketId: 'X-0001', entityUri: URI.joinPath(WS_B, 'X-0001').toString(), field: 'title', value: 'In B', found: true }]);
		assert.strictEqual((await runtime.getTicketsForPython(WS_A, { ticket_type: 'task', limit: 1 })).length, 1);
		// GET_OUTPUTS
		await raises(runtime.getOutputsForPython(WS_A, undefined), /^GET_OUTPUTS: give the ticket/);
		await raises(runtime.getOutputsForPython(WS_A, 'NOPE-0009'), /^Ticket 'NOPE-0009' not found in workspace '\/tmp\/ws-a'\.$/);
		assert.strictEqual(await runtime.getOutputsForPython(WS_A, 'X-0001'), null, 'a template without Output: None');
		// CREATE_TICKETS
		await raises(runtime.createTicketForPython({ workspaceUri: WS_A, ticketType: '', title: '' }), /^CREATE_TICKETS: 'ticket_type' and 'title' are required.*Nothing was created\.$/);
		await raises(runtime.createTicketForPython({ workspaceUri: WS_A, ticketType: 'task', title: ' ' }), /^CREATE_TICKETS: 'title' is required/);
	});

	test('CI-136 GET_OUTPUTS declares ticket_id_or_path', () => {
		const schema = new GetOutputsTool({} as ITicketWorkflowRuntimeService).getToolData().inputSchema as { properties: Record<string, unknown> };
		assert.deepStrictEqual(Object.keys(schema.properties), ['workspace_uri', 'ticket_id', 'ticket', 'ticket_id_or_path']);
	});

	test('CI-136 GET_TICKETS also finds tickets the app has not loaded yet (workspace ticket index), like GET_TICKET', async () => {
		const folder = URI.joinPath(WS_A, 'Y-0002');
		await fileService.writeFile(URI.joinPath(folder, '.agents', 'ticket.md'), VSBuffer.fromString('# Alpha one\n\n- **Ticket ID**: Y-0002\n- **Ticket Type**: task\n- **Title**: Alpha one\n- **Status**: Todo\n'));
		indexEntries.push({ resource: folder, ticketId: 'Y-0002', title: 'Alpha one', type: 'task', status: 'Todo' }, { resource: URI.joinPath(WS_A, 'X-0001'), ticketId: 'X-0001', title: 'In A' });
		const found = await runtime.getTicketsForPython(WS_A, { title: 'Alpha one' }) as Record<string, unknown>[];
		assert.deepStrictEqual(found.map(t => [t.ticketId, t.title, t.status, t.entityUri]), [['Y-0002', 'Alpha one', 'Todo', folder.toString()]]);
		const all = await runtime.getTicketsForPython(WS_A, { ticket_type: 'task' }) as Record<string, unknown>[];
		assert.deepStrictEqual(all.map(t => t.ticketId), ['X-0001', 'X-0001', 'Y-0002'], 'a ticket that is in the cache and the index is listed once');
		assert.deepStrictEqual(await runtime.getTicketsForPython(WS_A, { status: 'Done' }), []);
		const tool = new GetTicketsTool(runtime);
		assert.strictEqual(json(await call(tool, GetTicketsToolId, { workspace_uri: WS_A.fsPath, title: 'alpha ONE' }))[0]?.ticketId, 'Y-0002');
	});

	test('CI-136 GET_OUTPUTS: a ticket whose template has no Output card gives null (not its card values)', async () => {
		assert.strictEqual(await runtime.getOutputs(WS_A, 'X-0001'), null);
	});

	test('CI-136 GET_TICKET finds a ticket the app has not loaded yet by title or ID (workspace ticket index)', async () => {
		const folder = URI.joinPath(WS_B, 'Z-0001', 'Z-0002');
		await fileService.writeFile(URI.joinPath(folder, '.agents', 'ticket.md'), VSBuffer.fromString('# Deep one\n\n- **Ticket ID**: Z-0002\n- **Ticket Type**: task\n- **Title**: Deep one\n- **Status**: Todo\n'));
		indexEntries.push({ resource: folder, ticketId: 'Z-0002', title: 'Deep one', type: 'task', status: 'Todo' });
		for (const name of ['Deep one', 'z-0002', 'Z-0001/Z-0002']) {
			const res = await runtime.getTicket(WS_A, name);
			assert.strictEqual(res.success, true, `${name}: ${res.error}`);
			assert.strictEqual(res.entityUri, folder.toString(), name);
		}
		indexEntries.push({ resource: URI.joinPath(WS_A, 'Deep'), ticketId: 'D-0001', title: 'Deep one' });
		assert.match(String((await runtime.getTicket('', 'Deep one')).error), /^Ambiguous ticket: found 2 tickets matching name 'Deep one' \(Z-0002, D-0001\)/);
	});
});
