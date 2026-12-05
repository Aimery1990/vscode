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
import { ICustomField } from '../../../entityPersistence/common/entityPersistence.js';
import { stringifyYaml } from '../../../customModules/common/templateYaml.js';
import { IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../common/templateStatuses.js';
import { IOperateTicketTableToolOptions, TicketDataEngine } from '../../browser/tools/ticketDataEngine.js';
import { flushTicketChangeRecorder } from '../../browser/ticketChangeRecorder.js';

const table = (rows: Record<string, unknown>[]) => JSON.stringify({ columns: [{ id: 'c1', name: 'name', label: 'name', dataType: 'TEXT' }], rows, dbEngine: 'none', dbPath: '', tableName: 't', autoSyncDb: false, lastSynced: '' });

function ticketMd(id: string, type: string, values: Record<string, string>): string {
	return [
		`# ${id}`, '', '## Overview', '',
		'- **Workspace ID**: TBL-0000',
		`- **Ticket ID**: ${id}`,
		`- **Ticket Type**: ${type}`, '',
		'### Profile Data', '- **Created By**: User', '',
		'### Self Defined Data (If any)',
		'- **Self Defined Data Value**:',
		...Object.entries(values).map(([k, v]) => `  - **${k}**: ${v}`),
		'',
		'- **Status**: Todo',
		'- **Priority**: Medium', ''
	].join('\n');
}

const TWO_TABLES: ICustomField[] = [
	{ id: 'title', label: 'Title', type: 'text' },
	{ id: 'table_1', label: 'Jobs', type: 'table' },
	{ id: 'table_2', label: 'Notes', type: 'table' }
];

suite('anyagent_operate_ticket_table: table_field picks a real Data Table card (CI-119)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let engine: TicketDataEngine;
	const ws = URI.file('/ws');
	const md = (id: string) => URI.joinPath(ws, id, '.agents', 'ticket.md');
	const read = async (id: string) => (await fileService.readFile(md(id))).value.toString();
	const write = (uri: URI, text: string) => fileService.writeFile(uri, VSBuffer.fromString(text));
	const op = (ticket_id: string, table_field: string, operation: IOperateTicketTableToolOptions['operation'], extra: Partial<IOperateTicketTableToolOptions> = {}) =>
		engine.operateTicketTable({ workspace_id: 'TBL-0000', ticket_id, table_field, operation, ...extra });
	const rowsOf = async (id: string, key: string) => {
		const line = (await read(id)).split('\n').find(l => l.startsWith(`  - **${key}**:`));
		return line ? JSON.parse(line.slice(`  - **${key}**:`.length).trim()).rows : undefined;
	};
	const rejects = async (p: Promise<unknown>, re: RegExp) => {
		await assert.rejects(p, (e: Error) => { assert.match(e.message, re); return true; });
	};

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await write(URI.joinPath(ws, '.agents', 'ticket.md'), '# WS\n\n## Overview\n\n- **Workspace ID**: TBL-0000\n- **Ticket ID**: TBL-0000\n- **Ticket Type**: workspace\n- **Status**: Todo\n');
		// TBL-0001: template with two Data Table cards
		await write(URI.joinPath(ws, '.agents', 'entity_type', 'twotables.yaml'), stringifyYaml({ id: 'twotables', name: 'Two Tables', fields: TWO_TABLES }));
		await write(md('TBL-0001'), ticketMd('TBL-0001', 'twotables', { Title: 'T', Jobs: table([{ name: 'job-a' }]), Notes: table([{ name: 'note-a' }]) }));
		// TBL-0002: template without any Data Table card
		await write(URI.joinPath(ws, '.agents', 'entity_type', 'plain.yaml'), stringifyYaml({ id: 'plain', name: 'Plain', fields: [{ id: 'title', label: 'Title', type: 'text' }] }));
		await write(md('TBL-0002'), ticketMd('TBL-0002', 'plain', { Title: 'T' }));
		// TBL-0003: Freestyle ticket, its structure has one Data Table card
		await write(URI.joinPath(ws, 'TBL-0003', '.agents', 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', fields: [{ id: 'title', label: 'Title', type: 'text' }, { id: 'table_9', label: 'Budget', type: 'table' }] }));
		await write(md('TBL-0003'), ticketMd('TBL-0003', 'freestyle', { Title: 'T', Budget: table([{ name: 'b1' }]) }));
		// TBL-0004: no template at all; one stored table value
		await write(md('TBL-0004'), ticketMd('TBL-0004', 'missingtype', { Title: 'T', Leads: table([{ name: 'l1' }]) }));
		// TBL-0005: template with two cards titled the same
		await write(URI.joinPath(ws, '.agents', 'entity_type', 'dup.yaml'), stringifyYaml({ id: 'dup', name: 'Dup', fields: [{ id: 'tab_a', label: 'Data', type: 'table' }, { id: 'tab_b', label: 'Data', type: 'table' }] }));
		await write(md('TBL-0005'), ticketMd('TBL-0005', 'dup', { Title: 'T' }));
		const wsService = {
			getWorkspaces: async () => [{ name: 'Tbl', code: 'TBL', uri: ws, isCurrent: true }],
			resolveEntityCode: async () => 'TBL',
			scanWorkspaceChildren: async () => [],
			getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO,
			getWorkspaceLabels: async () => [],
			refreshCaches: () => { }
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

	test('by card title, by card id, case-insensitive', async () => {
		assert.deepStrictEqual((await op('TBL-0001', 'Jobs', 'get_table')).rows, [{ name: 'job-a' }]);
		const byId = await op('TBL-0001', 'table_2', 'get_table');
		assert.strictEqual(byId.table_field, 'Notes', 'an id resolves to the card stored under its title');
		assert.deepStrictEqual(byId.rows, [{ name: 'note-a' }]);
		assert.deepStrictEqual((await op('TBL-0001', '  jOBs ', 'get_table')).rows, [{ name: 'job-a' }]);
		assert.deepStrictEqual((await op('TBL-0001', 'TABLE_2', 'get_table')).rows, [{ name: 'note-a' }]);
	});

	test('two tables in one ticket are each written to the right card', async () => {
		await op('TBL-0001', 'jobs', 'insert_rows', { rows: [{ name: 'job-b' }] });
		await op('TBL-0001', 'table_2', 'set_rows', { rows: [{ name: 'note-z' }] });
		assert.deepStrictEqual(await rowsOf('TBL-0001', 'Jobs'), [{ name: 'job-a' }, { name: 'job-b' }]);
		assert.deepStrictEqual(await rowsOf('TBL-0001', 'Notes'), [{ name: 'note-z' }]);
		assert.ok(!/\*\*jobs\*\*|\*\*table_2\*\*/.test(await read('TBL-0001')), 'no new key under the typed name');
	});

	test('unknown name: every operation fails, lists the tables, writes nothing', async () => {
		const before = await read('TBL-0001');
		for (const operation of ['get_table', 'insert_rows', 'set_rows', 'clear_rows', 'define_columns', 'sql_query'] as const) {
			await rejects(op('TBL-0001', 'Job', operation, { rows: [{ name: 'x' }], columns: [{ name: 'x' }], sql_query: 'SELECT 1' }),
				/^Data Table 'Job' not found in ticket TBL-0001\. Available Data Tables: 'Jobs' \(id table_1\), 'Notes' \(id table_2\)\.$/);
		}
		assert.strictEqual(await read('TBL-0001'), before);
	});

	test('ticket without a Data Table card: error, nothing written', async () => {
		const before = await read('TBL-0002');
		await rejects(op('TBL-0002', 'Jobs', 'insert_rows', { rows: [{ name: 'x' }] }), /ticket TBL-0002 has no Data Table card/);
		await rejects(op('TBL-0002', 'Jobs', 'get_table'), /has no Data Table card/);
		assert.strictEqual(await read('TBL-0002'), before);
		const noTemplateNoTable = ticketMd('TBL-0006', 'missingtype', { Title: 'T' });
		await write(md('TBL-0006'), noTemplateNoTable);
		await rejects(op('TBL-0006', 'Jobs', 'insert_rows', { rows: [{ name: 'x' }] }), /has no Data Table card/);
		assert.strictEqual(await read('TBL-0006'), noTemplateNoTable);
	});

	test('Freestyle ticket uses its own structure; a ticket without a template uses its stored tables', async () => {
		assert.deepStrictEqual((await op('TBL-0003', 'table_9', 'get_table')).rows, [{ name: 'b1' }]);
		await rejects(op('TBL-0003', 'Jobs', 'get_table'), /Available Data Tables: 'Budget' \(id table_9\)\.$/);
		await op('TBL-0004', 'leads', 'insert_rows', { rows: [{ name: 'l2' }] });
		assert.deepStrictEqual(await rowsOf('TBL-0004', 'Leads'), [{ name: 'l1' }, { name: 'l2' }]);
		const before = await read('TBL-0004');
		await rejects(op('TBL-0004', 'Title', 'get_table'), /^Data Table 'Title' not found in ticket TBL-0004\. Available Data Tables: 'Leads'\.$/);
		assert.strictEqual(await read('TBL-0004'), before);
	});

	test('unknown or missing operation: error listing the valid operations, nothing written', async () => {
		const before = await read('TBL-0001');
		await rejects(op('TBL-0001', 'Jobs', 'drop_table' as IOperateTicketTableToolOptions['operation']),
			/^Unknown operation 'drop_table'\. Valid operations: 'get_table', 'define_columns', .*'sql_query'\.$/);
		await rejects(op('TBL-0001', 'Jobs', undefined as unknown as IOperateTicketTableToolOptions['operation']), /^'operation' is required\. Valid operations: 'get_table'/);
		assert.strictEqual(await read('TBL-0001'), before);
	});

	test('bind_sqlite without a SQLite file: error, nothing written', async () => {
		const before = await read('TBL-0001');
		await rejects(op('TBL-0001', 'Jobs', 'bind_sqlite'), /'db_path' is required for operation 'bind_sqlite': table 'Jobs' has no SQLite file yet/);
		await rejects(op('TBL-0001', 'Jobs', 'bind_sqlite', { db_path: '   ' }), /'db_path' is required/);
		assert.strictEqual(await read('TBL-0001'), before);
	});

	test('two cards with the same title: the title is ambiguous, the id works', async () => {
		await rejects(op('TBL-0005', 'Data', 'get_table'), /ambiguous.*'Data' \(id tab_a\), 'Data' \(id tab_b\).*card id/);
		assert.strictEqual((await op('TBL-0005', 'tab_b', 'get_table')).table_field, 'Data');
	});
});
