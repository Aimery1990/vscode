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
import { ICustomField } from '../../../entityPersistence/common/entityPersistence.js';
import { stringifyYaml } from '../../../customModules/common/templateYaml.js';
import { IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../common/templateStatuses.js';
import { addAttachmentLinkLine, checkTableOperationInput, removeAttachmentLinkLine, TicketDataEngine } from '../../browser/tools/ticketDataEngine.js';
import { CreateTicketTool, GetTicketDataTool, GetTicketHistoryTool, ManageAttachmentsTool, ManageLinksTool, OperateTicketTableTool, QueryWorkspaceTreeTool } from '../../browser/tools/ticketTools.js';
import { flushTicketChangeRecorder } from '../../browser/ticketChangeRecorder.js';
import { TicketWorklogStorage } from '../../browser/ticketWorklogStorage.js';
import { maskCardValuesForAi } from '../../common/aiSecretMask.js';
import { IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';

/** A ticket.md shaped like the real ones. */
function ticketMd(id: string, type: string, values: Record<string, string>, extra: string[] = []): string {
	return [
		`# ${id}`, '', '## Overview', '',
		'- **Workspace ID**: CIX-0000',
		`- **Ticket ID**: ${id}`,
		`- **Ticket Type**: ${type}`, '',
		'### Profile Data', '- **Created By**: User', '- **Last Updated At**: 2026-12-01 09:00', '- **Last Updated By**: User', '',
		'### Self Defined Data (If any)',
		'- **Self Defined Data Value**:',
		...Object.entries(values).map(([k, v]) => `  - **${k}**: ${v}`),
		'',
		'- **Current AI Agent**: None',
		'- **Status**: Todo',
		'- **Priority**: Medium', '',
		'### Link', '- **Link To**: None', '- **Linked By**: None',
		...extra, ''
	].join('\n');
}

const FIELDS: ICustomField[] = [
	{ id: 'notes', label: 'Notes', type: 'textarea' },
	{ id: 'inputs', label: 'Inputs', type: 'parameters', parameters: [{ id: 'p1', name: 'city' }, { id: 'p2', name: 'env' }] },
	{ id: 'education', label: 'Education', type: 'dynamic_list' },
	{ id: 'ledger', label: 'Ledger', type: 'table', tableColumns: [{ id: 'c1', name: 'id', dataType: 'INTEGER', primaryKey: true }, { id: 'c2', name: 'amount', dataType: 'REAL' }] } as ICustomField,
	{ id: 'files', label: 'Files', type: 'attachment' },
	{ id: 'api', label: 'Api', type: 'http_request', httpAuthToken: 'template-plain-secret', httpUrl: 'https://example.com' } as ICustomField
];
const TWO_CARDS: ICustomField[] = [
	{ id: 'receipts', label: 'Receipts', type: 'attachment' },
	{ id: 'photos', label: 'Photos', type: 'attachment' }
];

const worklog = { user_request: 'r', update_summary: 's', update_details: 'd', update_conclusion: 'c' };

suite('CI-136 ticket tools: code does what the tool reference says (B1)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let engine: TicketDataEngine;
	let created: { attachments?: URI[]; customMetadata?: Record<string, string> }[];
	const ws = URI.file('/ws');
	const folder = (path: string) => URI.joinPath(ws, ...path.split('/'));
	const md = (path: string) => URI.joinPath(folder(path), '.agents', 'ticket.md');
	const read = async (path: string) => (await fileService.readFile(md(path))).value.toString();
	const write = (uri: URI, text: string) => fileService.writeFile(uri, VSBuffer.fromString(text));
	const exists = (uri: URI) => fileService.exists(uri);
	const rejects = async (p: Promise<unknown>, ...res: RegExp[]) => {
		await assert.rejects(p, (e: Error) => { for (const re of res) { assert.match(e.message, re); } return true; });
	};
	const invoke = async (tool: { invoke(i: IToolInvocation, c: never, p: never, t: CancellationToken): Promise<IToolResult> }, parameters: Record<string, unknown>) => {
		const r = await tool.invoke({ parameters } as unknown as IToolInvocation, undefined as never, undefined as never, CancellationToken.None);
		const text = r.content.map(c => c.kind === 'text' ? c.value : '').join('');
		return { error: r.toolResultError, data: JSON.parse(text) };
	};
	const worklogCount = async (path: string) => (await new TicketWorklogStorage(fileService).listWorklogMetas(folder(path))).length;

	setup(async () => {
		created = [];
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await write(URI.joinPath(ws, '.agents', 'ticket.md'), '# WS\n\n## Overview\n\n- **Workspace ID**: CIX-0000\n- **Ticket ID**: CIX-0000\n- **Ticket Type**: workspace\n- **Status**: Todo\n');
		await write(URI.joinPath(ws, '.agents', 'entity_type', 'cix.yaml'), stringifyYaml({ id: 'cix', name: 'Cix', fields: FIELDS }));
		await write(URI.joinPath(ws, '.agents', 'entity_type', 'two.yaml'), stringifyYaml({ id: 'two', name: 'Two', fields: TWO_CARDS }));
		await write(md('CIX-0001'), ticketMd('CIX-0001', 'cix', {
			Notes: 'first',
			Api: JSON.stringify({ httpAuthToken: 'ticket-plain-secret', httpApiKeyValue: '{{credential:Api/key}}', httpHeaders: [{ key: 'X-Api-Key', value: 'hdr-secret' }, { key: 'Accept', value: 'json' }] })
		}));
		await write(md('CIX-0002'), ticketMd('CIX-0002', 'cix', {}));
		await write(md('CIX-0003'), ticketMd('CIX-0003', 'two', {}));
		await write(md('CIX-0004'), ticketMd('CIX-0004', 'notemplate', {}));
		// one ticket ID in two folders
		await write(md('CIX-0010'), ticketMd('CIX-0010', 'notemplate', {}));
		await write(md('CIX-0010/CIX-0005'), ticketMd('CIX-0005', 'notemplate', {}));
		await write(md('CIX-0011'), ticketMd('CIX-0011', 'notemplate', {}));
		await write(md('CIX-0011/CIX-0005'), ticketMd('CIX-0005', 'notemplate', {}));
		await write(URI.joinPath(folder('CIX-0002'), 'attachments', 'cv.pdf'), 'pdf-bytes');
		await write(URI.file('/src/report.txt'), 'hello report');
		await write(URI.file('/src/other.txt'), 'other');
		await fileService.createFolder(URI.file('/src/folder'));
		const wsService = {
			getWorkspaces: async () => [{ name: 'Cix', code: 'CIX', uri: ws, isCurrent: true }],
			resolveEntityCode: async () => 'CIX',
			scanWorkspaceChildren: async () => [],
			getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO,
			getWorkspaceLabels: async () => [],
			refreshCaches: () => { },
			removeSnapshot: async () => { },
			generateNextSequentialName: async () => ({ name: 'CIX-0020', code: 'CIX' }),
			createResourceUnderWorkspace: async (o: { attachments?: URI[]; customMetadata?: Record<string, string> }) => {
				created.push(o);
				await write(md('CIX-0020'), ticketMd('CIX-0020', 'cix', o.customMetadata ?? {}));
				for (const a of o.attachments ?? []) {
					await fileService.copy(a, URI.joinPath(folder('CIX-0020'), 'attachments', a.path.split('/').pop()!), true);
				}
				return { uri: folder('CIX-0020') };
			},
			setEntityStatus: async () => { }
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

	// ---------------- 04 / 05 ----------------

	test('04: plain secrets in card values and card settings come back as ••••; references and the file stay', async () => {
		const before = await read('CIX-0001');
		const full = await engine.getTicketDataForTool('CIX-0000', 'CIX-0001');
		const api = JSON.parse(String((full.self_defined_data as Record<string, unknown>).Api));
		assert.strictEqual(api.httpAuthToken, '••••');
		assert.strictEqual(api.httpApiKeyValue, '{{credential:Api/key}}');
		assert.deepStrictEqual(api.httpHeaders, [{ key: 'X-Api-Key', value: '••••' }, { key: 'Accept', value: 'json' }]);
		const apiField = ((full.schema_definition as { fields: ICustomField[] }).fields).find(f => f.id === 'api') as ICustomField & { httpAuthToken?: string };
		assert.strictEqual(apiField.httpAuthToken, '••••');
		assert.ok(!JSON.stringify(full).includes('plain-secret') && !JSON.stringify(full).includes('hdr-secret'));
		const one = await engine.getTicketDataForTool('CIX-0000', 'CIX-0001', '/Custom/Api');
		assert.ok(!JSON.stringify(one).includes('ticket-plain-secret'), JSON.stringify(one));
		assert.strictEqual(await read('CIX-0001'), before, 'the ticket file is not changed');
		assert.deepStrictEqual(maskCardValuesForAi({ Shell: JSON.stringify({ shellEnv: 'API_TOKEN=abc\nMODE=fast' }) }), { Shell: JSON.stringify({ shellEnv: 'API_TOKEN=••••\nMODE=fast' }) });
	});

	test('04 / 05: workspace_id may be left out (found from the ticket ID prefix)', async () => {
		const get = await invoke(new GetTicketDataTool(engine), { ticket_id: 'CIX-0001', field_path: '/Custom/Notes' });
		assert.strictEqual(get.error, undefined, get.data.error);
		assert.strictEqual(get.data.value, 'first');
		const hist = await invoke(new GetTicketHistoryTool(engine), { ticket_id: 'CIX-0001' });
		assert.strictEqual(hist.error, undefined, hist.data.error);
		assert.strictEqual(hist.data.ticket_id, 'CIX-0001');
		assert.deepStrictEqual((new GetTicketDataTool(engine).getToolData().inputSchema as { required: string[] }).required, ['ticket_id']);
		assert.match((await invoke(new GetTicketDataTool(engine), {})).error as string, /'ticket_id' is required/);
	});

	// ---------------- 06 / 10 / 11 / 12: parent_path ----------------

	test('06 / 10 / 11 / 12: parent_path is an error and nothing changes', async () => {
		const before = await read('CIX-0002');
		await rejects(engine.queryWorkspaceTree({ workspace_id: 'CIX-0000', parent_path: '/x' } as never), /parent_path was removed/);
		await rejects(engine.moveTicket({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0002', target_parent_id: 'CIX-0001', parent_path: '/x' } as never), /parent_path was removed/);
		await rejects(engine.manageLinks({ workspace_id: 'CIX-0000', source_ticket_ids: ['CIX-0002'], target_ticket_ids: ['CIX-0001'], action: 'add_links', worklog_record: worklog, parent_path: '/x' } as never), /parent_path was removed/);
		await rejects(engine.checkTicketRelations({ workspace_id: 'CIX-0000', parent_path: '/x' } as never), /parent_path was removed/);
		assert.match((await invoke(new QueryWorkspaceTreeTool(engine), { workspace_id: 'CIX-0000', parent_path: '/' })).error as string, /parent_path was removed/);
		assert.strictEqual(await read('CIX-0002'), before);
		assert.ok(await exists(md('CIX-0002')) && !(await exists(md('CIX-0001/CIX-0002'))));
	});

	// ---------------- 10 ----------------

	test('10: a target ID used by two folders is an error listing both Ticket Paths; nothing moves', async () => {
		await rejects(engine.moveTicket({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0002', target_parent_id: 'CIX-0005' }), /Nothing was moved: target_parent_id 'CIX-0005' is ambiguous/, /'CIX-0010\/CIX-0005'/, /'CIX-0011\/CIX-0005'/);
		await rejects(engine.moveTicket({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0005', target_parent_id: 'CIX-0002' }), /ticket_id 'CIX-0005' is ambiguous/);
		assert.ok(await exists(md('CIX-0002')));
		const moved = await engine.moveTicket({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0002', target_parent_id: 'CIX-0011/CIX-0005' });
		assert.strictEqual(moved.success, true);
		assert.ok(await exists(md('CIX-0011/CIX-0005/CIX-0002')));
	});

	// ---------------- 11 ----------------

	test('11: no worklog on an unchanged source; a worklog that cannot be written is success false', async () => {
		await engine.manageLinks({ workspace_id: 'CIX-0000', source_ticket_ids: ['CIX-0002'], target_ticket_ids: ['CIX-0004'], action: 'add_links', link_type: 'depends_on', worklog_record: worklog });
		await flushTicketChangeRecorder();
		const n = await worklogCount('CIX-0002');
		assert.ok(n >= 1);
		const same = await engine.manageLinks({ workspace_id: 'CIX-0000', source_ticket_ids: ['CIX-0002'], target_ticket_ids: ['CIX-0004'], action: 'add_links', link_type: 'depends_on', worklog_record: worklog });
		assert.strictEqual(same.changes.length, 0);
		await flushTicketChangeRecorder();
		assert.strictEqual(await worklogCount('CIX-0002'), n, 'unchanged: no new worklog entry');
		engine.appendWorklogStrict = async () => { throw new Error('disk full'); };
		const res = await engine.manageLinks({ workspace_id: 'CIX-0000', source_ticket_ids: ['CIX-0002'], target_ticket_ids: ['CIX-0001'], action: 'add_links', link_type: 'depends_on', worklog_record: worklog });
		assert.strictEqual(res.success, false);
		assert.ok(res.worklog_failed?.[0].includes('disk full'), JSON.stringify(res));
		const tool = await invoke(new ManageLinksTool(engine), { workspace_id: 'CIX-0000', source_ticket_ids: ['CIX-0002'], target_ticket_ids: ['CIX-0004'], action: 'remove_links', link_type: 'depends_on', worklog_record: worklog });
		assert.match(tool.error as string, /Links written, but: work log record not written on \/?CIX-0002: disk full/);
	});

	// ---------------- 08 ----------------

	test('CI-249: an update that writes only what is already there says nothing_changed', async () => {
		const update = async (updates: Record<string, unknown>) => (await engine.updateTicket({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0001', updates, worklog_record: worklog }) as { nothing_changed?: boolean }).nothing_changed;
		assert.deepStrictEqual([
			await update({ '/Custom/Notes': 'first' }), await update({ '/Custom/Notes': 'second' }), await update({ '/Custom/Notes': 'second' }),
			await update({ '/Priority': 'Medium' }), await update({ '/Priority': 'High' })
		], [true, undefined, true, true, undefined]);
	});

	test('08: /Custom/<card> matches the card title or id in any case; stored under the title', async () => {
		await engine.updateTicket({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0002', updates: { '/Custom/NOTES': 'upper', '/custom/education/add': { School: 'MIT' } }, worklog_record: worklog });
		const text = await read('CIX-0002');
		assert.ok(text.includes('  - **Notes**: upper'), text);
		assert.ok(text.includes('  - **Education**: [{"School":"MIT"}]'), text);
		assert.ok(!/\*\*NOTES\*\*|\*\*education\*\*/.test(text), text);
	});

	test('08: Inputs values are checked (an object of the card\'s parameters)', async () => {
		await engine.updateTicket({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0002', updates: { '/Custom/Inputs': { City: 'Paris', env: 'prod' } }, worklog_record: worklog });
		assert.ok((await read('CIX-0002')).includes('  - **Inputs**: {"city":"Paris","env":"prod"}'));
		const before = await read('CIX-0002');
		await rejects(engine.updateTicket({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0002', updates: { '/Custom/Inputs': { town: 'x' } }, worklog_record: worklog }), /'town' is not a parameter of this card\. Parameters: 'city', 'env'/);
		await rejects(engine.updateTicket({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0002', updates: { '/Custom/Inputs': 'Paris' }, worklog_record: worklog }), /takes an object keyed by parameter name/);
		assert.strictEqual(await read('CIX-0002'), before);
	});

	test('08: /add on an empty Container writes a JSON list; on an empty Data Table {columns, rows}', async () => {
		await engine.updateTicket({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0002', updates: { '/Custom/Education/add': { School: 'Stanford', Degree: 'PhD' } }, worklog_record: worklog });
		await engine.updateTicket({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0002', updates: { '/Custom/Ledger/add': { id: 3, amount: 42.5, note: 'x' } }, worklog_record: worklog });
		const data = (await engine.getTicketDataForTool('CIX-0000', 'CIX-0002')).self_defined_data as Record<string, string>;
		assert.deepStrictEqual(JSON.parse(data.Education), [{ School: 'Stanford', Degree: 'PhD' }]);
		const ledger = JSON.parse(data.Ledger);
		assert.deepStrictEqual(ledger.rows, [{ id: 3, amount: 42.5, note: 'x' }]);
		assert.deepStrictEqual(ledger.columns.map((c: { name: string }) => c.name), ['id', 'amount', 'note']);
		await engine.updateTicket({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0002', updates: { '/Custom/Ledger/add': { id: 4, amount: 1 } }, worklog_record: worklog });
		assert.strictEqual(JSON.parse(((await engine.getTicketDataForTool('CIX-0000', 'CIX-0002')).self_defined_data as Record<string, string>).Ledger).rows.length, 2);
		assert.ok(!(await read('CIX-0002')).includes('Item '), 'no Markdown block');
	});

	test('CI-150: /add on a Data Table the ticket has no rows of yet keeps the template\'s rows (the ones the ticket shows) first', async () => {
		const tplUri = URI.joinPath(ws, '.agents', 'entity_type', 'cix.yaml');
		const ledgerOf = async () => JSON.parse(((await engine.getTicketDataForTool('CIX-0000', 'CIX-0002')).self_defined_data as Record<string, string>).Ledger);
		await write(tplUri, stringifyYaml({ id: 'cix', name: 'Cix', fields: FIELDS.map(f => f.id === 'ledger' ? { ...f, tableDbEngine: 'none', tableRows: [{ id: 1, amount: 10 }, { id: 2, amount: 20 }] } as ICustomField : f) }));
		const tplBefore = (await fileService.readFile(tplUri)).value.toString();
		await engine.updateTicket({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0002', updates: { '/Custom/Ledger/add': { id: 3, amount: 30 } }, worklog_record: worklog });
		assert.deepStrictEqual((await ledgerOf()).rows, [{ id: 1, amount: 10 }, { id: 2, amount: 20 }, { id: 3, amount: 30 }]);
		assert.strictEqual((await fileService.readFile(tplUri)).value.toString(), tplBefore, 'the template is not changed by the ticket\'s edit');
		// a table bound to a SQLite file keeps its rows in that file: only the new rows are written to the ticket
		await write(tplUri, stringifyYaml({ id: 'cix', name: 'Cix', fields: FIELDS.map(f => f.id === 'ledger' ? { ...f, tableDbPath: 'data/ledger.sqlite', tableRows: [{ id: 1, amount: 10 }] } as ICustomField : f) }));
		await write(md('CIX-0002'), ticketMd('CIX-0002', 'cix', {}));
		await engine.updateTicket({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0002', updates: { '/Custom/Ledger/add': { id: 3, amount: 30 } }, worklog_record: worklog });
		assert.deepStrictEqual((await ledgerOf()).rows, [{ id: 3, amount: 30 }]);
	});

	test('08: Attachment card: missing files are left out and listed; /remove drops the Links line; no attachments/ folder is created', async () => {
		const res = await engine.updateTicket({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0002', updates: { '/Custom/Files': [{ name: 'cv.pdf' }, { name: 'nope.pdf' }] }, worklog_record: worklog });
		assert.deepStrictEqual(res.missing_attachments, ['nope.pdf']);
		let text = await read('CIX-0002');
		assert.ok(text.includes('  - **Files**: [{"name":"cv.pdf","size":9}]'), text);
		assert.ok(text.includes('- [cv.pdf](attachments/cv.pdf)'), text);
		await engine.updateTicket({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0002', updates: { '/Custom/Files/remove': 'cv.pdf' }, worklog_record: worklog });
		text = await read('CIX-0002');
		assert.ok(text.includes('  - **Files**: []'), text);
		assert.ok(!text.includes('[cv.pdf]') && !text.includes('### Attachments Links'), text);
		assert.ok(await exists(URI.joinPath(folder('CIX-0002'), 'attachments', 'cv.pdf')), 'the file stays');
		// other array / object values never touch attachments/
		const other = await engine.updateTicket({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0001', updates: { '/Custom/Education': [{ name: 'Entry.pdf' }] }, worklog_record: worklog });
		assert.strictEqual(other.missing_attachments, undefined);
		assert.ok(!(await exists(URI.joinPath(folder('CIX-0001'), 'attachments'))));
		assert.strictEqual(addAttachmentLinkLine(removeAttachmentLinkLine('x\n\n### Attachments Links\n- [a b.txt](attachments/a%20b.txt)\n', 'a b.txt'), 'c.txt'), 'x\n\n### Attachments Links\n- [c.txt](attachments/c.txt)\n');
	});

	// ---------------- 07 ----------------

	test('07: attachments are copied and put on the only Attachment card; custom_values attachment items are checked', async () => {
		const res = await engine.createTicket({ workspace_id: 'CIX-0000', parent_ticket: '/', ticket_type: 'cix', title: 'T', attachments: ['/src/report.txt'], custom_values: { files: [{ name: 'report.txt' }, { name: 'ghost.pdf' }] }, worklog_record: worklog });
		assert.deepStrictEqual(res.attachments_added, [{ name: 'report.txt', size: 12, card: 'Files' }]);
		assert.deepStrictEqual(res.missing_attachments, ['ghost.pdf']);
		assert.deepStrictEqual(created[0].attachments?.map(u => u.path), ['/src/report.txt']);
		assert.strictEqual(created[0].customMetadata?.Files, '[{"name":"report.txt","size":12}]');
		assert.ok(await exists(URI.joinPath(folder('CIX-0020'), 'attachments', 'report.txt')));
	});

	test('07: bad attachments and attachment_card are errors before anything is created', async () => {
		const base = { workspace_id: 'CIX-0000', parent_ticket: '/', title: 'T', worklog_record: worklog };
		await rejects(engine.createTicket({ ...base, ticket_type: 'cix', attachments: ['/src/missing.txt'] }), /Nothing was created: attachments "\/src\/missing.txt": no such file/);
		await rejects(engine.createTicket({ ...base, ticket_type: 'cix', attachments: ['/src/folder'] }), /it is a folder, not a file/);
		await rejects(engine.createTicket({ ...base, ticket_type: 'cix', attachments: ['https://example.com/a.pdf'] }), /web addresses are not downloaded/);
		await rejects(engine.createTicket({ ...base, ticket_type: 'cix', attachments: ['src/report.txt'] }), /must be absolute/);
		await rejects(engine.createTicket({ ...base, ticket_type: 'cix', attachments: ['/src/report.txt', 'file:///src/report.txt'] }), /two files are named 'report.txt'/);
		await rejects(engine.createTicket({ ...base, ticket_type: 'two', attachments: ['/src/report.txt'] }), /has 2 Attachment cards \('Receipts' \(id receipts\), 'Photos' \(id photos\)\); pass attachment_card/);
		await rejects(engine.createTicket({ ...base, ticket_type: 'two', attachments: ['/src/report.txt'], attachment_card: 'Nope' }), /attachment_card 'Nope' is not an Attachment card/);
		assert.strictEqual(created.length, 0);
		const two = await engine.createTicket({ ...base, ticket_type: 'two', attachments: ['/src/report.txt'], attachment_card: 'photos' });
		assert.deepStrictEqual(two.attachments_added, [{ name: 'report.txt', size: 12, card: 'Photos' }]);
		const none = await engine.createTicket({ ...base, ticket_type: 'workflow', attachments: ['/src/other.txt'] }); // CI-154: a built-in type without its template file
		assert.deepStrictEqual(none.attachments_added, [{ name: 'other.txt', size: 5, card: null }]);
		assert.match(String(none.attachments_note), /no Attachment card/);
		const schema = new CreateTicketTool(engine).getToolData().inputSchema as { properties: Record<string, unknown>; required: string[] };
		assert.ok(schema.properties.attachment_card && !schema.required.includes('workspace_id'));
	});

	// ---------------- 14 ----------------

	test('14: set_rows / insert_rows without rows and sql_query without SQL are errors; nothing is cleared; get_table has success', async () => {
		await engine.updateTicket({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0002', updates: { '/Custom/Ledger/add': [{ id: 1, amount: 2 }] }, worklog_record: worklog });
		const before = await read('CIX-0002');
		await rejects(engine.operateTicketTable({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0002', table_field: 'Ledger', operation: 'set_rows' }), /'set_rows' needs 'rows'.*clear_rows/);
		await rejects(engine.operateTicketTable({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0002', table_field: 'Ledger', operation: 'set_rows', rows: [] }), /needs 'rows'/);
		await rejects(engine.operateTicketTable({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0002', table_field: 'Ledger', operation: 'insert_rows' }), /'insert_rows' needs 'rows'/);
		await rejects(engine.operateTicketTable({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0002', table_field: 'Ledger', operation: 'sql_query', sql_query: '  ' }), /needs 'sql_query'/);
		assert.strictEqual(await read('CIX-0002'), before);
		assert.throws(() => checkTableOperationInput({ operation: 'insert_rows', rows: [1 as never] }), /must be an object/);
		const none = await invoke(new OperateTicketTableTool(engine), {});
		assert.match(String(none.error), /missing required parameter\(s\): ticket_id, table_field, operation/);
		assert.ok(!/undefined/.test(String(none.error)));
		await rejects(engine.moveTicket({ ticket_id: 'CIX-0002' } as never), /missing required parameter\(s\): target_parent_id/);
		const got = await invoke(new OperateTicketTableTool(engine), { ticket_id: 'CIX-0002', table_field: 'ledger', operation: 'get_table' });
		assert.strictEqual(got.data.success, true);
		assert.strictEqual(got.data.row_count, 1);
	});

	// ---------------- manageAttachments ----------------

	test('manageAttachments: add copies a file in and puts it on the card; list; remove; errors change nothing', async () => {
		const tool = new ManageAttachmentsTool(engine);
		assert.strictEqual(tool.getToolData().id, 'anyagent_manage_attachments');
		let r = await invoke(tool, { ticket_id: 'CIX-0001', action: 'add', source_path: '/src/report.txt', worklog_record: worklog });
		assert.strictEqual(r.error, undefined, r.data.error);
		assert.deepStrictEqual(r.data.item, { name: 'report.txt', size: 12 });
		assert.strictEqual(r.data.card, 'Files');
		assert.ok(await exists(URI.joinPath(folder('CIX-0001'), 'attachments', 'report.txt')));
		assert.ok((await read('CIX-0001')).includes('  - **Files**: [{"name":"report.txt","size":12}]'));
		assert.ok((await read('CIX-0001')).includes('- [report.txt](attachments/report.txt)'));
		r = await invoke(tool, { ticket_id: 'CIX-0001', action: 'add', source_path: '/src/report.txt', worklog_record: worklog });
		assert.match(r.error as string, /already has a file named 'report.txt'.*overwrite: true/);
		r = await invoke(tool, { ticket_id: 'CIX-0001', action: 'add', source_path: '/src/other.txt', file_name: 'renamed.txt', worklog_record: worklog });
		assert.deepStrictEqual(r.data.items.map((i: { name: string }) => i.name), ['report.txt', 'renamed.txt']);
		await write(URI.joinPath(folder('CIX-0001'), 'attachments', 'loose.txt'), 'x');
		r = await invoke(tool, { ticket_id: 'CIX-0001', action: 'list' });
		assert.deepStrictEqual(r.data.items.map((i: { name: string; card: string; file_exists: boolean }) => `${i.card}:${i.name}:${i.file_exists}`), ['Files:report.txt:true', 'Files:renamed.txt:true']);
		assert.deepStrictEqual(r.data.files_not_on_any_card, [{ name: 'loose.txt', size: 1 }]);
		r = await invoke(tool, { ticket_id: 'CIX-0001', action: 'remove', file_name: 'report.txt', delete_file: true, worklog_record: worklog });
		assert.strictEqual(r.data.file_deleted, true);
		assert.ok(!(await exists(URI.joinPath(folder('CIX-0001'), 'attachments', 'report.txt'))));
		assert.ok(!(await read('CIX-0001')).includes('[report.txt]'));
		const before = await read('CIX-0001');
		for (const [params, re] of [
			[{ ticket_id: 'CIX-0001', action: 'remove', file_name: 'nope.txt', worklog_record: worklog }, /has no item 'nope.txt'. Its items: 'renamed.txt'/],
			[{ ticket_id: 'CIX-0001', action: 'add', source_path: '/src/report.txt' }, /worklog_record is required/],
			[{ ticket_id: 'CIX-0001', action: 'add', source_path: '/src/folder', worklog_record: worklog }, /it is a folder/],
			[{ ticket_id: 'CIX-0001', action: 'add', source_path: 'http://x/y.pdf', worklog_record: worklog }, /web addresses are not downloaded/],
			[{ ticket_id: 'CIX-0001', action: 'add', source_path: '/src/other.txt', file_name: '../x.txt', worklog_record: worklog }, /not a plain file name/],
			[{ ticket_id: 'CIX-0003', action: 'add', source_path: '/src/other.txt', worklog_record: worklog }, /has 2 Attachment cards .*pass 'card'/],
			[{ ticket_id: 'CIX-0004', action: 'add', source_path: '/src/other.txt', worklog_record: worklog }, /has no Attachment card/],
			[{ ticket_id: 'CIX-0001', action: 'add', card: 'Nope', source_path: '/src/other.txt', worklog_record: worklog }, /card 'Nope' is not an Attachment card.*'Files' \(id files\)/],
			[{ ticket_id: 'CIX-0001', action: 'zip' }, /Unknown action 'zip'/],
			[{ ticket_id: 'CIX-0005', action: 'list' }, /ticket_id 'CIX-0005' is ambiguous/],
			[{ ticket_id: 'CIX-0001', action: 'list', parent_path: '/' }, /parent_path was removed/]
		] as const) {
			const res = await invoke(tool, params);
			assert.match(String(res.error), re, JSON.stringify(params));
		}
		assert.strictEqual(await read('CIX-0001'), before, 'errors change nothing');
		r = await invoke(tool, { ticket_id: 'CIX-0003', action: 'add', card: 'RECEIPTS', source_path: '/src/other.txt', worklog_record: worklog });
		assert.strictEqual(r.data.card, 'Receipts');
		await flushTicketChangeRecorder();
		const history = await engine.getTicketHistory({ workspace_id: 'CIX-0000', ticket_id: 'CIX-0003' });
		assert.ok(history.changes.some(c => c.actor === 'AI Agent'), JSON.stringify(history.changes));
	});
});
