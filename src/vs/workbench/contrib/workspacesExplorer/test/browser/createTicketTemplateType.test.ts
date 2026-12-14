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
import { IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { getAnyAgentGlobalFolders } from '../../../customModules/common/anyagentGlobalPaths.js';
import { stringifyYaml } from '../../../customModules/common/templateYaml.js';
import { IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../common/templateStatuses.js';
import { TicketDataEngine } from '../../browser/tools/ticketDataEngine.js';
import { CreateTicketTool } from '../../browser/tools/ticketTools.js';
import { flushTicketChangeRecorder } from '../../browser/ticketChangeRecorder.js';

/*
 * CI-154 (ANYAG-0662): anyagent_create_ticket refuses a type no template has (id, name or spelling) with the same plain
 * sentence as the workflow card, creates nothing, and stores a name / other spelling as the template id. Built-in types
 * (Task, Workflow, ...) keep working without their template file.
 */
suite('CI-154 createTicket and the ticket type', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let engine: TicketDataEngine;
	let created: unknown[];
	const ws = URI.file('/ws');
	const globalDir = getAnyAgentGlobalFolders({ get: () => undefined } as unknown as IStorageService, URI.file('/home/u')).entityType;
	const write = (uri: URI, text: string) => fileService.writeFile(uri, VSBuffer.fromString(text));
	const invoke = async (ticketType: string): Promise<IToolResult> => new CreateTicketTool(engine).invoke({ parameters: { workspace_id: 'CTT-0000', parent_ticket: '/', ticket_type: ticketType, title: 'T', worklog_record: { user_request: 'r', update_summary: 's', update_details: 'd', update_conclusion: 'c' } } } as unknown as IToolInvocation, () => Promise.resolve(0), { report: () => { } }, CancellationToken.None);

	setup(async () => {
		created = [];
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await write(URI.joinPath(ws, '.agents', 'ticket.md'), '# WS\n\n## Overview\n\n- **Workspace ID**: CTT-0000\n- **Ticket ID**: CTT-0000\n- **Ticket Type**: workspace\n- **Status**: Todo\n');
		await write(URI.joinPath(globalDir, 'vmodel-spec.yaml'), stringifyYaml({ id: 'vmodel-spec', name: 'V-Model Spec Document', fields: [] }));
		await write(URI.joinPath(ws, '.agents', 'entity_type', 'local.yaml'), stringifyYaml({ id: 'local', name: 'Local Thing', fields: [] }));
		const wsService = {
			getWorkspaces: async () => [{ name: 'Ctt', code: 'CTT', uri: ws, isCurrent: true }],
			resolveEntityCode: async () => 'CTT',
			scanWorkspaceChildren: async () => [],
			getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO,
			getWorkspaceLabels: async () => [],
			refreshCaches: () => { },
			generateNextSequentialName: async () => ({ name: 'CTT-0001', code: 'CTT' }),
			createResourceUnderWorkspace: async (o: unknown) => { created.push(o); return { uri: URI.joinPath(ws, 'CTT-0001') }; }
		} as unknown as IWorkspacesExplorerService;
		engine = new TicketDataEngine(
			fileService, wsService, {} as IInstantiationService,
			{ userHome: () => URI.file('/home/u') } as unknown as IPathService, { get: () => undefined } as unknown as IStorageService
		);
	});
	teardown(async () => {
		await flushTicketChangeRecorder();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();
	const typeOf = (i: number) => (created[i] as { type?: string }).type;

	test('a type no template has: refused with the plain sentence listing the template ids; nothing created', async () => {
		const res = await invoke('ghost-type');
		assert.match(String(res.toolResultError), /Ticket type "ghost-type" was not found: no template in this workspace or in the global templates has this id or name, so no ticket was created\. Choose an existing Ticket Type \(.*vmodel-spec.*local.*task.*workflow.*\)/);
		assert.strictEqual(created.length, 0);
	});

	test('a name or other spelling is stored as the template id', async () => {
		for (const t of ['V-Model Spec Document', 'vmodel_spec', 'VMODEL-SPEC', 'Local Thing']) {
			const res = await invoke(t);
			assert.strictEqual(res.toolResultError, undefined, t);
		}
		assert.deepStrictEqual(created.map((_, i) => typeOf(i)), ['vmodel-spec', 'vmodel-spec', 'vmodel-spec', 'local']);
	});

	test('built-in types work without their template file (task, Task, workflow)', async () => {
		for (const t of ['task', 'Task', 'workflow']) {
			const res = await invoke(t);
			assert.strictEqual(res.toolResultError, undefined, t);
		}
		assert.deepStrictEqual(created.map((_, i) => typeOf(i)), ['task', 'task', 'workflow']);
	});
});
