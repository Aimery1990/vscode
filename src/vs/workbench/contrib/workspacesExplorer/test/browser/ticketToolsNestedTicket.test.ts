/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IAgentsManagerService } from '../../../agentsManager/common/agentsManager.js';
import { IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../common/templateStatuses.js';
import { readTicketStatus, setTicketLabelsLine, setTicketStatusLine } from '../../common/workspaceLifecycle.js';
import { isExactTicketIdRef, normalizeTicketUpdatePath, TicketDataEngine } from '../../browser/tools/ticketDataEngine.js';
import { GetTicketDataTool, UpdateTicketTool } from '../../browser/tools/ticketTools.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IToolInvocation } from '../../../chat/common/tools/languageModelToolsService.js';
import { flushTicketChangeRecorder, writeTicketFile } from '../../browser/ticketChangeRecorder.js';
import { TicketChangeActorInput } from '../../common/ticketChangeLog.js';

const IND = '  ';
/** A ticket.md shaped like the real ones; `customStatus` adds an indented custom field named Status before the ticket's own Status line. */
function ticketMd(id: string, status: string, parent: string, customStatus?: string): string {
	return `# ${id}

## Overview

- **Workspace ID**: ANYAG-0000
- **Ticket ID**: ${id}
- **Ticket Type**: task

### Profile Data
- **Created By**: User
- **Last Updated At**: 2026-11-27 18:20
- **Last Updated By**: User

### Self Defined Data (If any)
- **Self Defined Data Structure**: None
- **Self Defined Data Value**:
${IND}- **Output**: ${customStatus !== undefined ? `\n${IND}- **Status**: ${customStatus}` : ''}

- **Current AI Agent**: None
- **Status**: ${status}
- **Priority**: Medium
- **Labels**: None
- **Parent Path**: ${parent}

### Link
- **Link To**: None
- **Linked By**: None
`;
}

suite('AI ticket tools act on the exact nested ticket (CI-53)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let engine: TicketDataEngine;
	const ws = URI.file('/ws');
	const parent = URI.joinPath(ws, 'ANYAG-0001');
	const child = URI.joinPath(parent, 'ANYAG-0003');
	const md = (folder: URI) => URI.joinPath(folder, '.agents', 'ticket.md');
	const read = async (folder: URI) => (await fileService.readFile(md(folder))).value.toString();

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(md(ws), VSBuffer.fromString('# WS\n\n- **Workspace ID**: ANYAG-0000\n- **Ticket ID**: ANYAG-0000\n- **Ticket Type**: workspace\n- **Status**: Todo\n'));
		await fileService.writeFile(md(parent), VSBuffer.fromString(ticketMd('ANYAG-0001', 'In Progress', '/')));
		await fileService.writeFile(URI.joinPath(parent, '.agents', 'README.md'), VSBuffer.fromString('# ANYAG-0001\n\n- **Title**: Components Issues (see ANYAG-0099)\n'));
		await fileService.writeFile(md(child), VSBuffer.fromString(ticketMd('ANYAG-0003', 'Done', 'ANYAG-0001', 'customDone')));
		await fileService.writeFile(URI.joinPath(child, '.agents', 'README.md'), VSBuffer.fromString('# ANYAG-0003\n\n- **Title**: Review gate\n'));
		const wsService = {
			getWorkspaces: async () => [{ name: 'Any-Agent-Development', code: 'ANYAG', uri: ws, isCurrent: true }],
			resolveEntityCode: async () => 'ANYAG',
			scanWorkspaceChildren: async () => [],
			getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO,
			getWorkspaceLabels: async () => [],
			// what the real service does: rewrite the ticket's own Status line
			setEntityStatus: async (folder: URI, status: string, actor: TicketChangeActorInput) => {
				const text = await read(folder);
				await writeTicketFile(fileService, md(folder), setTicketStatusLine(text, status) ?? text, actor);
			}
		} as unknown as IWorkspacesExplorerService;
		engine = new TicketDataEngine(
			fileService, wsService, { getAgents: async () => [] } as unknown as IAgentsManagerService, {} as IInstantiationService,
			{ userHome: () => URI.file('/home/u') } as unknown as IPathService, { get: () => undefined } as unknown as IStorageService
		);
	});
	teardown(async () => {
		await flushTicketChangeRecorder();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	const worklog = { user_request: 'Set status to In Progress', update_summary: 'Status -> In Progress', update_details: '- /Status', update_conclusion: 'done' };

	test('get-ticket on the nested ticket reports its own id, path and status (also for field_path /Attributes/Status)', async () => {
		const full = await engine.getTicketDataForTool('ANYAG-0000', 'ANYAG-0003');
		// CI-126: the parent is derived from the folder (parent_ticket_path / parent_ticket_id), never a stored line
		assert.deepStrictEqual([full.ticket_id, full.ticket_path, full.status, full.parent_ticket_path, full.parent_ticket_id], ['ANYAG-0003', '/ANYAG-0001/ANYAG-0003', 'Done', '/ANYAG-0001', 'ANYAG-0001']);
		assert.strictEqual(full.parent_path, undefined);
		// '/Attributes/Status' is what the Status sparkle button sends as Target; it returned nothing before
		const field = await engine.getTicketDataForTool('ANYAG-0000', 'ANYAG-0003', '/Attributes/Status');
		assert.deepStrictEqual(field, { ticket_id: 'ANYAG-0003', ticket_path: '/ANYAG-0001/ANYAG-0003', field_path: '/Attributes/Status', value: 'Done' });
		assert.strictEqual(await engine.getTicketData('ANYAG-0000', 'ANYAG-0003', '/Current AI Agent'), 'None');
		assert.strictEqual(await engine.getTicketData('ANYAG-0000', 'ANYAG-0003', '/Custom/Status'), 'customDone');
	});

	test('CI-126: parent fields come from the folder: top-level ticket -> \'/\' + root ID, workspace root -> null; children from sub-folders', async () => {
		// the legacy Parent Path line of ANYAG-0001 says '/'; make it wrong to prove it is not read
		await fileService.writeFile(md(parent), VSBuffer.fromString(ticketMd('ANYAG-0001', 'In Progress', '/SOMEWHERE-ELSE')));
		const top = await engine.getTicketDataForTool('ANYAG-0000', 'ANYAG-0001');
		assert.deepStrictEqual([top.parent_ticket_path, top.parent_ticket_id], ['/', 'ANYAG-0000']);
		assert.deepStrictEqual((top.children as Array<Record<string, unknown>>).map(c => [c.ticket_id, c.full_path, c.parent_path]), [['ANYAG-0003', '/ANYAG-0001/ANYAG-0003', undefined]]);
		const root = await engine.getTicketDataForTool('ANYAG-0000', 'ANYAG-0000');
		assert.deepStrictEqual([root.ticket_path, root.parent_ticket_path, root.parent_ticket_id], ['/', null, null]);
		assert.deepStrictEqual(await engine.getTicketDataForTool('ANYAG-0000', 'ANYAG-0001/ANYAG-0003', '/Parent Ticket ID'), { ticket_id: 'ANYAG-0003', ticket_path: '/ANYAG-0001/ANYAG-0003', field_path: '/Parent Ticket ID', value: 'ANYAG-0001' });
	});

	test('CI-126: field_path /Parent Path is an error pointing to /Ticket Path; the tool rejects the removed parent_path parameter', async () => {
		await assert.rejects(engine.getTicketDataForTool('ANYAG-0000', 'ANYAG-0003', '/Parent Path'), /Field '\/Parent Path' was removed: .*'\/Ticket Path'/);
		await assert.rejects(engine.getTicketDataForTool('ANYAG-0000', 'ANYAG-0003', 'parent_path'), /was removed/);
		const tool = new GetTicketDataTool(engine);
		const res = await tool.invoke({ parameters: { workspace_id: 'ANYAG-0000', ticket_id: 'ANYAG-0003', parent_path: '/ANYAG-0001' } } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
		assert.strictEqual(res.toolResultError, 'parent_path was removed: pass the Ticket Path as ticket_id, e.g. \'DEMO-0001/DEMO-0003\' (a ticket\'s parent is the folder that contains it).');
		const schema = tool.getToolData().inputSchema as { properties: Record<string, unknown> };
		assert.strictEqual(schema.properties.parent_path, undefined);
	});

	test('a field that does not exist is an error naming the ticket, not an empty result', async () => {
		await assert.rejects(engine.getTicketDataForTool('ANYAG-0000', 'ANYAG-0003', '/Attributes/Nope'), /Field '\/Attributes\/Nope' does not exist on ticket ANYAG-0003 \(\/ANYAG-0001\/ANYAG-0003\)/);
	});

	test('update-ticket sets the nested ticket\'s status (template status, AI Agent) and leaves the parent untouched', async () => {
		const parentBefore = await read(parent);
		const res = await engine.updateTicket({ workspace_id: 'ANYAG-0000', ticket_id: 'ANYAG-0003', updates: { '/Attributes/Status': 'in progress' }, worklog_record: worklog });
		const text = await read(child);
		assert.strictEqual(readTicketStatus(text), 'In Progress', 'spelling normalized to the template status');
		assert.ok(text.includes(`${IND}- **Status**: customDone`), 'the indented custom field named Status is not touched');
		assert.ok(/^- \*\*Last Updated By\*\*: AI Agent$/m.test(text), 'Last Updated By: AI Agent');
		assert.strictEqual(await read(parent), parentBefore, 'ANYAG-0001 untouched');
		assert.deepStrictEqual([res.ticket_id, res.ticket_path, res.status_change], ['ANYAG-0003', '/ANYAG-0001/ANYAG-0003', { from: 'Done', to: 'In Progress' }]);
	});

	test('the same via the full path (with or without the leading slash); parent_path is an error (CI-126)', async () => {
		await engine.updateTicket({ workspace_id: 'ANYAG-0000', ticket_id: '/ANYAG-0001/ANYAG-0003', updates: { '/Status': 'Blocked' }, worklog_record: worklog });
		assert.strictEqual(readTicketStatus(await read(child)), 'Blocked');
		await engine.updateTicket({ workspace_id: 'ANYAG-0000', ticket_id: 'ANYAG-0001/ANYAG-0003', updates: { '/Status': 'Todo' }, worklog_record: worklog });
		assert.strictEqual(readTicketStatus(await read(child)), 'Todo');
		await assert.rejects(engine.updateTicket({ workspace_id: 'ANYAG-0000', ticket_id: 'ANYAG-0003', parent_path: '/ANYAG-0001', updates: { '/Status': 'Done' }, worklog_record: worklog } as Parameters<TicketDataEngine['updateTicket']>[0]), /^Error: parent_path was removed: pass the Ticket Path as ticket_id/);
		assert.strictEqual(readTicketStatus(await read(child)), 'Todo');
		assert.strictEqual(readTicketStatus(await read(parent)), 'In Progress');
	});

	test('an unknown update path is an error and nothing is written', async () => {
		const before = await read(child);
		await assert.rejects(
			engine.updateTicket({ workspace_id: 'ANYAG-0000', ticket_id: 'ANYAG-0003', updates: { '/Ticket/Status': 'In Progress' }, worklog_record: worklog }),
			/Nothing was changed on ticket ANYAG-0003: unknown field path\(s\) '\/Ticket\/Status'/
		);
		assert.strictEqual(await read(child), before);
		assert.strictEqual(normalizeTicketUpdatePath('/attributes/status'), '/Attributes/Status');
		assert.strictEqual(normalizeTicketUpdatePath('/Ticket/Status'), undefined);
	});

	test('an exact ticket ID never resolves to another ticket by title (ANYAG-0001\'s title mentions ANYAG-0099)', async () => {
		assert.ok(isExactTicketIdRef('ANYAG-0003') && isExactTicketIdRef('/ANYAG-0001/ANYAG-0003') && isExactTicketIdRef('FNDJ1-0001'));
		assert.ok(!isExactTicketIdRef('job 1') && !isExactTicketIdRef('Components'));
		assert.strictEqual(await engine.resolveTicketPaths(ws, 'ANYAG-0099'), undefined);
		assert.strictEqual((await engine.resolveTicketPaths(ws, 'ANYAG-0003'))?.folderUri.toString(), child.toString());
		assert.strictEqual((await engine.resolveTicketPaths(ws, 'Components Issues'))?.ticketId, 'ANYAG-0001', 'a title still finds a ticket');
	});

	test('tools: the confirmation names the exact ticket and the status change; errors are tool errors', async () => {
		const update = new UpdateTicketTool(engine);
		const ok = await update.invoke({ parameters: { workspace_id: 'ANYAG-0000', ticket_id: 'ANYAG-0003', updates: { '/Attributes/Status': 'In Progress' }, worklog_record: worklog } } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
		assert.strictEqual(ok.toolResultMessage, 'Ticket \'ANYAG-0003\' (/ANYAG-0001/ANYAG-0003) updated successfully. Status: Done -> In Progress.');
		const bad = await update.invoke({ parameters: { workspace_id: 'ANYAG-0000', ticket_id: 'ANYAG-0003', updates: { '/Nope': 1 }, worklog_record: worklog } } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
		assert.ok(typeof bad.toolResultError === 'string' && bad.toolResultError.includes('unknown field path'));
		const get = new GetTicketDataTool(engine);
		const field = await get.invoke({ parameters: { workspace_id: 'ANYAG-0000', ticket_id: 'ANYAG-0003', field_path: '/Attributes/Status' } } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
		assert.strictEqual(field.toolResultMessage, 'Retrieved /Attributes/Status of ticket ANYAG-0003 (/ANYAG-0001/ANYAG-0003)');
		assert.strictEqual(JSON.parse(String(field.content[0].value)).value, 'In Progress');
	});
	test('ANYAG-0342: queryWorkspaceTree with query and label applies both filters (AND)', async () => {
		await fileService.writeFile(md(child), VSBuffer.fromString(setTicketLabelsLine(await read(child), ['bug'])));
		const ids = (res: { matching_tickets: { ticket_id: string }[] }) => res.matching_tickets.map(t => t.ticket_id).sort();
		assert.deepStrictEqual(ids(await engine.queryWorkspaceTree({ workspace_id: 'ANYAG-0000', query: 'anyag' })), ['ANYAG-0001', 'ANYAG-0003']);
		assert.deepStrictEqual(ids(await engine.queryWorkspaceTree({ workspace_id: 'ANYAG-0000', label: 'bug' })), ['ANYAG-0003']);
		const both = await engine.queryWorkspaceTree({ workspace_id: 'ANYAG-0000', query: 'anyag', label: 'BUG' });
		assert.deepStrictEqual(ids(both), ['ANYAG-0003'], 'the label filter is kept when query is given');
		assert.strictEqual(both.total_matching, 1);
		assert.deepStrictEqual(ids(await engine.queryWorkspaceTree({ workspace_id: 'ANYAG-0000', query: '0001', label: 'bug' })), [], 'ANYAG-0001 matches the query but not the label');
	});
});
