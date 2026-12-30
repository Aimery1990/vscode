/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { INativeEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { EntityPersistenceService } from '../../../entityPersistence/browser/entityPersistenceService.js';
import { ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { flushTicketChangeRecorder } from '../../../workspacesExplorer/browser/ticketChangeRecorder.js';
import { ITicketWriteMode, TicketDataEngine } from '../../../workspacesExplorer/browser/tools/ticketDataEngine.js';
import { CreateTicketTool } from '../../../workspacesExplorer/browser/tools/ticketTools.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../../workspacesExplorer/common/templateStatuses.js';
import { ticketChangeCoalescer } from '../../../workspacesExplorer/common/ticketChangeLog.js';
import { ICreateResourceOptions, IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { TicketWorkflowRuntime } from '../../browser/ticketWorkflowRuntime.js';
import { CreateTicketTool as WorkflowCreateTicketTool } from '../../browser/tools/workflowTools.js';

/*
 * CI-314 (ANYAG-1278): a new ticket's Created By, its first Last Updated By and its first work log entry name who made
 * it, by the names of the work log (`User`, `AI Agent`, `Workflow`). One case per way to create a ticket.
 */
suite('CI-314 Created By names who made the ticket', () => {
	const disposables = new DisposableStore();
	const WS = URI.file('/ws314');
	let fileService: FileService;
	let entity: EntityPersistenceService;
	let engine: TicketDataEngine;
	let runtime: TicketWorkflowRuntime;
	/** What the ways through the shared creation function (`createResourceUnderWorkspace`) handed to it. */
	let given: ICreateResourceOptions[];
	const worklog_record = { user_request: 'r', update_summary: 's', update_details: 'd', update_conclusion: 'c' };

	setup(async () => {
		ticketChangeCoalescer.clear();
		given = [];
		let seq = 0;
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(URI.joinPath(WS, '.agents', 'ticket.md'), VSBuffer.fromString('# WS\n\n## Overview\n\n- **Workspace ID**: CB-0000\n- **Ticket ID**: CB-0000\n- **Ticket Type**: workspace\n\n- **Status**: Todo\n'));
		const storage = { remove: () => { }, get: () => undefined, getBoolean: () => undefined, store: () => { }, onDidChangeValue: () => ({ dispose() { } }) } as unknown as IStorageService;
		entity = disposables.add(new EntityPersistenceService(storage, fileService, { identity: undefined, onDidChangeIdentity: Event.None } as unknown as IAnyAgentIdentityService, { userHome: URI.file('/home314') } as unknown as INativeEnvironmentService));
		const explorer = {
			getWorkspaces: async () => [{ name: 'Cb', code: 'CB', uri: WS, isCurrent: true }],
			findWorkspaceRootUri: async () => WS,
			resolveEntityCode: async () => 'CB',
			scanWorkspaceChildren: async () => [],
			getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO,
			getWorkspaceLabels: async () => [],
			refreshCaches: () => { },
			updateWorkspaceSequence: async () => { },
			generateNextSequentialName: async () => { seq++; return { name: `CB-${String(seq).padStart(4, '0')}`, code: 'CB' }; },
			createResourceUnderWorkspace: async (o: ICreateResourceOptions) => { given.push(o); return { uri: URI.joinPath(WS, o.name || 'CB-0009') }; }
		} as unknown as IWorkspacesExplorerService;
		engine = new TicketDataEngine(fileService, explorer, {} as IInstantiationService, { userHome: () => URI.file('/home314') } as unknown as IPathService, storage);
		const modules = { getCustomModules: async () => [{ id: 'note', name: 'Note', color: '#fff', fields: [] } as unknown as ICustomModule], getGlobalEntityTypeDir: () => URI.file('/home314/.anyagent/entity_type') } as unknown as ICustomModulesService;
		runtime = new TicketWorkflowRuntime(entity, modules, fileService, {} as IInstantiationService, new NullLogService(), explorer, {} as ITerminalService);
	});
	teardown(async () => {
		await flushTicketChangeRecorder();
		ticketChangeCoalescer.clear();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	/** The names a created ticket holds: Created By, Last Updated By, Update By of its first work log entry. */
	const names = async (folder: URI) => {
		await flushTicketChangeRecorder();
		const text = async (name: string) => (await fileService.readFile(URI.joinPath(folder, '.agents', name))).value.toString();
		const md = await text('ticket.md'), log = await text('worklog.md');
		return [md.match(/\*\*Created By\*\*: (.*)/)?.[1], md.match(/\*\*Last Updated By\*\*: (.*)/)?.[1], log.match(/\*\*Update By\*\*: (.*)/)?.[1]];
	};
	const call = (tool: { invoke: CreateTicketTool['invoke'] }, parameters: object): Promise<IToolResult> => tool.invoke({ parameters } as unknown as IToolInvocation, () => Promise.resolve(0), { report: () => { } }, CancellationToken.None);
	const viaEngine = (mode?: ITicketWriteMode) => engine.createTicket({ workspace_id: 'CB-0000', parent_ticket: '/', ticket_type: 'task', title: 'T', worklog_record }, mode);

	test('the writer: the given name in all three places; nobody given is the user', async () => {
		const seen: unknown[] = [];
		for (const [i, by] of ([undefined, 'User', 'AI Agent', 'Workflow'] as const).entries()) {
			const at = await entity.writeEntity4MDFiles({ entityUri: '', entityName: `W-${i}`, title: 'T', entityType: 'task', belongsToWorkspaceUri: WS.toString() }, WS, true, by);
			seen.push(await names(at.path.endsWith(`W-${i}`) ? at : URI.joinPath(WS, `W-${i}`)));
		}
		assert.deepStrictEqual(seen, ['User', 'User', 'AI Agent', 'Workflow'].map(n => [n, n, n]));
	});

	test('the tool of Agent Central, AI Agent cards and other AI apps: AI Agent', async () => {
		const res = await call(new CreateTicketTool(engine), { workspace_id: 'CB-0000', parent_ticket: '/', ticket_type: 'task', title: 'T', worklog_record });
		assert.strictEqual(res.toolResultError, undefined);
		assert.deepStrictEqual(given.map(o => o.createdBy), ['AI Agent']);
	});

	test('tickets for other problems of a card: AI Agent; a Quick Note or selected text made into a ticket: User', async () => {
		await viaEngine({ normalizeAiText: true });
		await viaEngine({ updateBy: 'User' });
		assert.deepStrictEqual(given.map(o => o.createdBy), ['AI Agent', 'User']);
	});

	test('a Create Tickets card or node and CREATE_TICKETS in Python: Workflow', async () => {
		const card = await runtime.createTicket({ workspaceUri: WS, targetPath: '.', ticketType: 'note', title: 'By a card' });
		const python = await runtime.createTicketForPython({ workspaceUri: WS, targetPath: '.', ticketType: 'note', title: 'By Python' });
		assert.deepStrictEqual([await names(URI.file(card.targetFolder)), await names(URI.file(python.targetFolder))], [['Workflow', 'Workflow', 'Workflow'], ['Workflow', 'Workflow', 'Workflow']]);
	});

	test('the workflow tool an AI calls: AI Agent', async () => {
		const res = await call(new WorkflowCreateTicketTool(runtime), { workspace_uri: WS.toString(), ticket_type: 'note', title: 'By an AI' });
		assert.strictEqual(res.toolResultError, undefined);
		assert.deepStrictEqual(await names(URI.joinPath(WS, 'CB-0001')), ['AI Agent', 'AI Agent', 'AI Agent']);
	});

	test('a sub-workflow ticket made by a run or by an AI: Workflow, AI Agent', async () => {
		for (const createdBy of [undefined, 'AI Agent'] as const) {
			await runtime.createTicket({ workspaceUri: WS, targetPath: '.', ticketType: 'sub_workflow', title: 'S', createdBy }).catch(() => undefined);
		}
		assert.deepStrictEqual(given.map(o => o.createdBy), ['Workflow', 'AI Agent']);
	});
});
