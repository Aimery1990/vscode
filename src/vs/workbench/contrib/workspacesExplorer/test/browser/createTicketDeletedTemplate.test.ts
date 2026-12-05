/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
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
import { IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { getAnyAgentGlobalFolders } from '../../../customModules/common/anyagentGlobalPaths.js';
import { recordDeletedGlobalTemplates } from '../../../customModules/common/deletedTemplates.js';
import { stringifyYaml } from '../../../customModules/common/templateYaml.js';
import { IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../common/templateStatuses.js';
import { TicketDataEngine } from '../../browser/tools/ticketDataEngine.js';
import { CreateTicketTool } from '../../browser/tools/ticketTools.js';
import { flushTicketChangeRecorder } from '../../browser/ticketChangeRecorder.js';

/*
 * CI-124-T (ANYAG-0390): createTicket with a template deleted from the global templates. The workspace still has its own
 * copy: created, with a template_warning. No copy either: an error naming the template and listing the available ones.
 */
suite('CI-124-T createTicket and deleted templates', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let engine: TicketDataEngine;
	let created: unknown[];
	const ws = URI.file('/ws');
	const globalDir = getAnyAgentGlobalFolders({ get: () => undefined } as unknown as IStorageService, URI.file('/home/u')).entityType;
	const write = (uri: URI, text: string) => fileService.writeFile(uri, VSBuffer.fromString(text));
	const invoke = async (ticketType: string): Promise<IToolResult> => new CreateTicketTool(engine).invoke({ parameters: { workspace_id: 'DEL-0000', parent_ticket: '/', ticket_type: ticketType, title: 'T', worklog_record: { user_request: 'r', update_summary: 's', update_details: 'd', update_conclusion: 'c' } } } as unknown as IToolInvocation, () => Promise.resolve(0), { report: () => { } }, CancellationToken.None);
	const json = (res: IToolResult) => JSON.parse(String((res.content[0] as { value: string }).value));

	setup(async () => {
		created = [];
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await write(URI.joinPath(ws, '.agents', 'ticket.md'), '# WS\n\n## Overview\n\n- **Workspace ID**: DEL-0000\n- **Ticket ID**: DEL-0000\n- **Ticket Type**: workspace\n- **Status**: Todo\n');
		// expense: deleted from global, this workspace keeps its copy; gone: deleted from global, no copy; local: workspace-only
		await write(URI.joinPath(ws, '.agents', 'entity_type', 'expense.yaml'), stringifyYaml({ id: 'expense', name: 'Expense', fields: [] }));
		await write(URI.joinPath(ws, '.agents', 'entity_type', 'local.yaml'), stringifyYaml({ id: 'local', name: 'Local', fields: [] }));
		await write(URI.joinPath(globalDir, 'kept.yaml'), stringifyYaml({ id: 'kept', name: 'Kept', fields: [] }));
		await recordDeletedGlobalTemplates(fileService, globalDir, [{ id: 'expense', name: 'Expense' }, { id: 'gone', name: 'Gone Type' }], new Date('2026-12-05T10:00:00Z'));
		const wsService = {
			getWorkspaces: async () => [{ name: 'Del', code: 'DEL', uri: ws, isCurrent: true }],
			resolveEntityCode: async () => 'DEL',
			scanWorkspaceChildren: async () => [],
			getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO,
			getWorkspaceLabels: async () => [],
			refreshCaches: () => { },
			generateNextSequentialName: async () => ({ name: 'DEL-0001', code: 'DEL' }),
			createResourceUnderWorkspace: async (o: unknown) => { created.push(o); return { uri: URI.joinPath(ws, 'DEL-0001') }; }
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

	test('deleted from global, the workspace copy exists: created, with a template_warning', async () => {
		const res = await invoke('expense');
		assert.strictEqual(res.toolResultError, undefined);
		const out = json(res);
		assert.strictEqual(created.length, 1);
		assert.match(String(out.template_warning), /Template 'Expense' was deleted from the global templates \(2026-12-05T10:00:00\.000Z\); this ticket was created from this workspace's copy \(.*expense\.yaml\)/);
	});

	test('deleted and no workspace copy: an error naming it and listing the available templates; nothing created', async () => {
		for (const type of ['gone', 'Gone Type']) {
			const res = await invoke(type);
			assert.match(String(res.toolResultError), /Nothing was created: template 'Gone Type' \(id 'gone'\) was deleted from the global templates .* and workspace 'DEL-0000' has no copy of it\. Available templates: .*Expense \(expense\).*Kept \(kept\).*Local \(local\)/, type);
		}
		assert.strictEqual(created.length, 0);
	});

	test('a workspace-only template and a template created again globally get no warning', async () => {
		const local = json(await invoke('local'));
		assert.strictEqual(local.template_warning, undefined);
		await write(URI.joinPath(globalDir, 'gone.yaml'), stringifyYaml({ id: 'gone', name: 'Gone Type', fields: [] }));
		const again = await invoke('gone');
		assert.strictEqual(again.toolResultError, undefined);
		assert.strictEqual(json(again).template_warning, undefined);
		assert.strictEqual(created.length, 2);
	});

	test('the tool description states the rule', () => {
		assert.match(new CreateTicketTool(engine).getToolData().modelDescription, /template_warning.*nothing is created/);
	});
});
