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
import { ICustomField } from '../../../entityPersistence/common/entityPersistence.js';
import { stringifyYaml } from '../../../customModules/common/templateYaml.js';
import { IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../common/templateStatuses.js';
import { TicketDataEngine } from '../../browser/tools/ticketDataEngine.js';
import { CreateTicketTool } from '../../browser/tools/ticketTools.js';
import { flushTicketChangeRecorder } from '../../browser/ticketChangeRecorder.js';

const FIELDS: ICustomField[] = [
	{ id: 'notes', label: 'Notes', type: 'textarea' },
	{ id: 'summary', label: 'Summary', type: 'text' },
	{ id: 'code', label: 'Code', type: 'python' },
	{ id: 'level', label: 'Level', type: 'select', options: ['1. a 2. b', 'Low'] }
];

const worklog = { user_request: 'r', update_summary: 's', update_details: 'd', update_conclusion: 'c' };

/** The JSON object of a tool result. */
function resultJson(res: IToolResult): Record<string, unknown> {
	const part = res.content[0];
	assert.ok(part.kind === 'text');
	return JSON.parse(part.value);
}

function invocation(parameters: Record<string, unknown>): IToolInvocation {
	return { parameters } as unknown as IToolInvocation;
}

suite('AI ticket tools: one list item per line in prose inputs (CI-121, ANYAG-0379..0382)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let engine: TicketDataEngine;
	let created: { description?: string; ticketPrompt?: string; customMetadata?: Record<string, string> }[];
	const ws = URI.file('/ws');
	const folder = (path: string) => URI.joinPath(ws, ...path.split('/'));
	const write = (uri: URI, text: string) => fileService.writeFile(uri, VSBuffer.fromString(text));

	setup(async () => {
		created = [];
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await write(URI.joinPath(ws, '.agents', 'ticket.md'), '# WS\n\n## Overview\n\n- **Workspace ID**: TXT-0000\n- **Ticket ID**: TXT-0000\n- **Ticket Type**: workspace\n- **Status**: Todo\n');
		await write(URI.joinPath(ws, '.agents', 'entity_type', 'txt.yaml'), stringifyYaml({ id: 'txt', name: 'Txt', fields: FIELDS }));
		const wsService = {
			getWorkspaces: async () => [{ name: 'Text', code: 'TXT', uri: ws, isCurrent: true }],
			resolveEntityCode: async () => 'TXT',
			scanWorkspaceChildren: async () => [],
			getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO,
			getWorkspaceLabels: async () => [],
			refreshCaches: () => { },
			generateNextSequentialName: async () => ({ name: 'TXT-0020', code: 'TXT' }),
			createResourceUnderWorkspace: async (o: { description?: string; ticketPrompt?: string; customMetadata?: Record<string, string> }) => { created.push(o); return { uri: folder('TXT-0020') }; }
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

	// ---------------- ANYAG-0379 createTicket ----------------

	test('ANYAG-0379: the schema states the rule for description, ticket_prompt and text / textarea custom_values', () => {
		const props = new CreateTicketTool(engine).getToolData().inputSchema!.properties!;
		for (const key of ['description', 'ticket_prompt', 'custom_values']) {
			assert.match(String(props[key].description), /one item per line using a real newline \(\\n\); never '<br>'/, key);
		}
	});

	test('ANYAG-0379: createTicket normalizes description, ticket_prompt and text / textarea values; reports them', async () => {
		const res = resultJson(await new CreateTicketTool(engine).invoke(invocation({
			workspace_id: 'TXT-0000', parent_path: '/', ticket_type: 'txt', title: 'T',
			description: 'Steps:<br>1. Open<br>2. Save',
			ticket_prompt: '要求：1. 简洁 2. 准确',
			custom_values: { notes: '1) a 2) b', Summary: '1、甲；2、乙', code: 'print("1. a 2. b<br>")', level: '1. a 2. b' },
			worklog_record: worklog
		}), () => Promise.resolve(0), { report: () => { } }, CancellationToken.None));
		assert.strictEqual(created.length, 1);
		assert.strictEqual(created[0].description, 'Steps:\n1. Open\n2. Save');
		assert.strictEqual(created[0].ticketPrompt, '要求：\n1. 简洁\n2. 准确');
		assert.strictEqual(created[0].customMetadata?.Notes, '1) a\n2) b');
		assert.strictEqual(created[0].customMetadata?.Summary, '1、甲\n2、乙');
		assert.strictEqual(created[0].customMetadata?.Code, 'print("1. a 2. b<br>")', 'code cards are never touched');
		assert.strictEqual(created[0].customMetadata?.Level, '1. a 2. b', 'select options are never touched');
		assert.deepStrictEqual(res.text_normalized, ['description', 'ticket_prompt', 'custom_values.notes', 'custom_values.Summary']);
	});

	test('ANYAG-0379: clean input reports nothing; a non-AI caller of the engine is never normalized', async () => {
		const clean = resultJson(await new CreateTicketTool(engine).invoke(invocation({
			workspace_id: 'TXT-0000', parent_path: '/', ticket_type: 'txt', title: 'T', description: 'Line 1\nLine 2', worklog_record: worklog
		}), () => Promise.resolve(0), { report: () => { } }, CancellationToken.None));
		assert.strictEqual(clean.text_normalized, undefined);
		assert.strictEqual(created[0].description, 'Line 1\nLine 2');
		const res = await engine.createTicket({ workspace_id: 'TXT-0000', parent_path: '/', ticket_type: 'txt', title: 'Q', description: 'a<br>b 1. x 2. y', worklog_record: worklog });
		assert.strictEqual(created[1].description, 'a<br>b 1. x 2. y');
		assert.strictEqual((res as { text_normalized?: unknown }).text_normalized, undefined);
	});
});
