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
import { IWorklogRecord, TicketDataEngine } from '../../browser/tools/ticketDataEngine.js';
import { CreateTicketTool, DeleteTicketTool, ManageLinksTool, MoveTicketTool, OperateTicketTableTool, UpdateTicketTool } from '../../browser/tools/ticketTools.js';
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
		const agents = URI.joinPath(folder('TXT-0001'), '.agents');
		await write(URI.joinPath(agents, 'ticket.md'), [
			'# TXT-0001', '', '## Overview', '', '- **Workspace ID**: TXT-0000', '- **Ticket ID**: TXT-0001', '- **Ticket Type**: txt', '',
			'### Self Defined Data (If any)', '- **Self Defined Data Value**:', '  - **Notes**: old', '  - **Code**: x = 1', '',
			'- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '', '### Link', '- **Link To**: None', '- **Linked By**: None', ''
		].join('\n'));
		await write(URI.joinPath(agents, 'README.md'), '# TXT-0001\n\n- **Workspace ID**: TXT-0000\n- **Ticket ID**: TXT-0001\n- **Title**: One\n- **Description**: None\n- **Parent Path**: .\n');
		await write(URI.joinPath(agents, 'instruction.md'), '# Instruction - TXT-0001\n\n## Overview\n\n- **Ticket Type Prompt**: None\n- **Ticket Prompt**: None\n\n---\n\nnotes\n');
		await write(URI.joinPath(agents, 'worklog.md'), '# Worklog\n');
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
			workspace_id: 'TXT-0000', parent_ticket: '/', ticket_type: 'txt', title: 'T',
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
			workspace_id: 'TXT-0000', parent_ticket: '/', ticket_type: 'txt', title: 'T', description: 'Line 1\nLine 2', worklog_record: worklog
		}), () => Promise.resolve(0), { report: () => { } }, CancellationToken.None));
		assert.strictEqual(clean.text_normalized, undefined);
		assert.strictEqual(created[0].description, 'Line 1\nLine 2');
		const res = await engine.createTicket({ workspace_id: 'TXT-0000', parent_ticket: '/', ticket_type: 'txt', title: 'Q', description: 'a<br>b 1. x 2. y', worklog_record: worklog });
		assert.strictEqual(created[1].description, 'a<br>b 1. x 2. y');
		assert.strictEqual((res as { text_normalized?: unknown }).text_normalized, undefined);
	});

	// ---------------- ANYAG-0380 updateTicket ----------------

	const updateTool = () => new UpdateTicketTool(engine);
	const runUpdate = async (updates: Record<string, unknown>) => resultJson(await updateTool().invoke(invocation({
		workspace_id: 'TXT-0000', ticket_id: 'TXT-0001', updates, worklog_record: worklog
	}), () => Promise.resolve(0), { report: () => { } }, CancellationToken.None));
	const agentsFile = async (name: string) => (await fileService.readFile(URI.joinPath(folder('TXT-0001'), '.agents', name))).value.toString();

	test('ANYAG-0380: the updates schema states the rule', () => {
		assert.match(String(updateTool().getToolData().inputSchema!.properties!.updates.description), /\/Description, \/Instructions\/\* and text \/ textarea cards: Multi-item text: one item per line/);
	});

	test('ANYAG-0380: /Description gets real line breaks (stored as the <br> token, not the escaped literal)', async () => {
		const res = await runUpdate({ '/Description': '需求：1. 打开 2. 保存<br>备注' });
		assert.deepStrictEqual(res.text_normalized, ['/Description']);
		assert.ok((await agentsFile('README.md')).includes('- **Description**: 需求：<br>1. 打开<br>2. 保存<br>备注'));
		const read = await engine.getTicketDataForTool('TXT-0000', 'TXT-0001', '/Description');
		assert.strictEqual(read.value, '需求：\n1. 打开\n2. 保存\n备注');
	});

	test('ANYAG-0380: /Instructions/* prompts and a textarea card are normalized; a code card is not', async () => {
		const res = await runUpdate({
			'/Instructions/Ticket Prompt': 'Rules: 1) short 2) exact',
			'/Instructions/Instruction Notes': 'a<br>b',
			'/Custom/notes': '1. x 2. y',
			'/Custom/Code': 'print("1. a 2. b<br>")'
		});
		assert.deepStrictEqual(res.text_normalized, ['/Instructions/Ticket Prompt', '/Instructions/Instruction Notes', '/Custom/notes']);
		const applied = res.applied_updates as Record<string, unknown>;
		assert.strictEqual(applied['/Instructions/Ticket Prompt'], 'Rules:\n1) short\n2) exact');
		assert.strictEqual(applied['/Instructions/Instruction Notes'], 'a\nb');
		assert.strictEqual(applied['/Custom/notes'], '1. x\n2. y');
		assert.strictEqual(applied['/Custom/Code'], 'print("1. a 2. b<br>")');
		assert.ok((await agentsFile('instruction.md')).includes('\na\nb'));
		const full = await engine.getTicketDataForTool('TXT-0000', 'TXT-0001') as { prompts?: { ticket_prompt?: string } };
		assert.strictEqual(full.prompts?.ticket_prompt, 'Rules:\n1) short\n2) exact', await agentsFile('instruction.md'));
	});

	test('ANYAG-0380: clean values report nothing; a non-AI caller of the engine is never normalized', async () => {
		const clean = await runUpdate({ '/Description': 'Line 1\nLine 2', '/Title': '1. a 2. b' });
		assert.strictEqual(clean.text_normalized, undefined);
		const res = await engine.updateTicket({ workspace_id: 'TXT-0000', ticket_id: 'TXT-0001', updates: { '/Description': 'a<br>b' }, worklog_record: worklog });
		assert.strictEqual((res as { text_normalized?: unknown }).text_normalized, undefined);
		assert.ok((await agentsFile('README.md')).includes('- **Description**: a<br\\>b'), 'a typed <br> stays text');
	});

	test('ANYAG-0380: a multi-line Ticket Prompt is kept as continuation lines, read back whole and replaced whole', async () => {
		await runUpdate({ '/Instructions/Ticket Prompt': '1. a 2. b 3. c' });
		const read = async () => ((await engine.getTicketDataForTool('TXT-0000', 'TXT-0001')) as { prompts?: { ticket_prompt?: string } }).prompts?.ticket_prompt;
		assert.strictEqual(await read(), '1. a\n2. b\n3. c');
		await runUpdate({ '/Instructions/Ticket Prompt': 'short' });
		assert.strictEqual(await read(), 'short');
		const text = await agentsFile('instruction.md');
		assert.ok(text.includes('- **Ticket Prompt**: short\n\n---') && !text.includes('3. c'), text);
	});

	// ---------------- ANYAG-0382 worklog_record ----------------

	const messyWorklog = { user_request: '需求：1. 改描述 2. 改提示', update_summary: 'One sentence.', update_details: '- a<br>- b', update_conclusion: 'Done', commit: { repo: 'r', commit_id: 'abc' } };
	const normalizedWorklog = { user_request: '需求：\n1. 改描述\n2. 改提示', update_summary: 'One sentence.', update_details: '- a\n- b', update_conclusion: 'Done', commit: { repo: 'r', commit_id: 'abc' } };
	const worklogNotes = ['worklog_record.user_request', 'worklog_record.update_details'];

	test('ANYAG-0382: every worklog_record schema states the rule', () => {
		const stub = {} as TicketDataEngine;
		for (const tool of [new CreateTicketTool(stub), new UpdateTicketTool(stub), new DeleteTicketTool(stub), new ManageLinksTool(stub), new MoveTicketTool(stub), new OperateTicketTableTool(stub)]) {
			const data = tool.getToolData();
			assert.match(String(data.inputSchema!.properties!.worklog_record.description), /Its text fields: Multi-item text: one item per line/, data.id);
		}
	});

	test('ANYAG-0382: createTicket / updateTicket write the normalized record and report it after their own fields', async () => {
		const records: IWorklogRecord[] = [];
		engine.appendWorklog = async (_uri: URI, record: IWorklogRecord) => { records.push(record); };
		const res = resultJson(await updateTool().invoke(invocation({
			workspace_id: 'TXT-0000', ticket_id: 'TXT-0001', updates: { '/Description': 'a<br>b' }, worklog_record: messyWorklog
		}), () => Promise.resolve(0), { report: () => { } }, CancellationToken.None));
		assert.deepStrictEqual(records, [normalizedWorklog]);
		assert.deepStrictEqual(res.text_normalized, ['/Description', ...worklogNotes]);
		const created = resultJson(await new CreateTicketTool(engine).invoke(invocation({
			workspace_id: 'TXT-0000', parent_ticket: '/', ticket_type: 'txt', title: 'T', worklog_record: messyWorklog
		}), () => Promise.resolve(0), { report: () => { } }, CancellationToken.None));
		assert.deepStrictEqual(created.text_normalized, worklogNotes);
	});

	test('ANYAG-0382: deleteTicket / manageLinks / moveTicket / operateTicketTable pass the normalized record on', async () => {
		const got: Record<string, { worklog_record?: unknown }> = {};
		const stub = {
			deleteTicket: async (o: { worklog_record?: unknown }) => { got.delete = o; return { success: true, ticket_id: 'TXT-0001', cascaded_child_tickets: [], references_invalidated: [], references_failed: [], status_set_to: 'Removed' }; },
			manageLinks: async (o: { worklog_record?: unknown }) => { got.links = o; return { success: true, link_type: 'link', action: 'add_links', changes: [], synchronized_tickets_count: 0 }; },
			moveTicket: async (o: { worklog_record?: unknown }) => { got.move = o; return { success: true, ticket_id: 'TXT-0001', from: '/a', to: '/b', ticket_paths_updated: [], failed: [] }; },
			operateTicketTable: async (o: { worklog_record?: unknown }) => { got.table = o; return { summary: 'ok' }; }
		} as unknown as TicketDataEngine;
		const run = async (tool: { invoke: CreateTicketTool['invoke'] }, params: Record<string, unknown>) =>
			resultJson(await tool.invoke(invocation({ ...params, worklog_record: messyWorklog }), () => Promise.resolve(0), { report: () => { } }, CancellationToken.None));
		const results = [
			await run(new DeleteTicketTool(stub), { workspace_id: 'TXT-0000', ticket_id: 'TXT-0001' }),
			await run(new ManageLinksTool(stub), { workspace_id: 'TXT-0000', source_ticket_ids: ['TXT-0001'], action: 'add_links', target_ticket_ids: ['TXT-0002'] }),
			await run(new MoveTicketTool(stub), { workspace_id: 'TXT-0000', ticket_id: 'TXT-0001', target_parent_id: '/' }),
			await run(new OperateTicketTableTool(stub), { workspace_id: 'TXT-0000', ticket_id: 'TXT-0001', table_field: 't', operation: 'query' })
		];
		for (const key of ['delete', 'links', 'move', 'table']) {
			assert.deepStrictEqual(got[key].worklog_record, normalizedWorklog, key);
		}
		for (const res of results) {
			assert.deepStrictEqual(res.text_normalized, worklogNotes);
		}
		assert.strictEqual(messyWorklog.update_details, '- a<br>- b', 'the caller\'s object is not changed');
	});

	test('ANYAG-0382: a clean worklog_record adds no text_normalized', async () => {
		const stub = { moveTicket: async () => ({ success: true, ticket_id: 'X', from: '/a', to: '/b', ticket_paths_updated: [], failed: [] }) } as unknown as TicketDataEngine;
		const res = resultJson(await new MoveTicketTool(stub).invoke(invocation({ workspace_id: 'W', ticket_id: 'X', target_parent_id: '/', worklog_record: worklog }), () => Promise.resolve(0), { report: () => { } }, CancellationToken.None));
		assert.strictEqual(res.text_normalized, undefined);
	});
});
