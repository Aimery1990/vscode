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
import { stringifyYaml } from '../../../customModules/common/templateYaml.js';
import { ISqliteTableOperationOptions, ISqliteTableOperationResult } from '../../../workflowsManager/browser/ticketWorkflowRuntime.js';
import { IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../common/templateStatuses.js';
import { IOperateTicketTableToolOptions, TicketDataEngine } from '../../browser/tools/ticketDataEngine.js';
import { flushTicketChangeRecorder } from '../../browser/ticketChangeRecorder.js';

function ticketMd(id: string, type: string, values: Record<string, string>): string {
	return [
		`# ${id}`, '', '## Overview', '',
		'- **Workspace ID**: DBW-0000',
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

const COLUMNS = [{ id: 'c1', name: 'id', label: 'id', dataType: 'INTEGER', primaryKey: true }, { id: 'c2', name: 'name', label: 'name', dataType: 'TEXT' }];
const tableValue = (extra: Record<string, unknown> = {}) => JSON.stringify({ columns: COLUMNS, rows: [{ id: 1, name: 'a' }, { id: 2, name: 'b' }], dbEngine: 'sqlite', dbPath: 'data/jobs.db', tableName: 'jobs', autoSyncDb: false, lastSynced: '', ...extra });

suite('anyagent_operate_ticket_table: Write changes to the database automatically (CI-123)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let engine: TicketDataEngine;
	let calls: ISqliteTableOperationOptions[];
	const ws = URI.file('/ws');
	const md = (id: string) => URI.joinPath(ws, id, '.agents', 'ticket.md');
	const read = async (id: string) => (await fileService.readFile(md(id))).value.toString();
	const write = (uri: URI, text: string) => fileService.writeFile(uri, VSBuffer.fromString(text));
	const op = (ticket_id: string, operation: IOperateTicketTableToolOptions['operation'], extra: Partial<IOperateTicketTableToolOptions> = {}) =>
		engine.operateTicketTable({ workspace_id: 'DBW-0000', ticket_id, table_field: 'Jobs', operation, ...extra });
	const valueOf = async (id: string) => {
		const line = (await read(id)).split('\n').find(l => l.startsWith('  - **Jobs**:'));
		return line ? JSON.parse(line.slice('  - **Jobs**:'.length).trim()) : undefined;
	};
	const ticket = async (id: string, template: 'auto' | 'confirm' | 'unset', extra: Record<string, unknown> = {}) =>
		write(md(id), ticketMd(id, template, { Title: 'T', Jobs: tableValue(extra) }));

	setup(async () => {
		calls = [];
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await write(URI.joinPath(ws, '.agents', 'ticket.md'), '# WS\n\n## Overview\n\n- **Workspace ID**: DBW-0000\n- **Ticket ID**: DBW-0000\n- **Ticket Type**: workspace\n- **Status**: Todo\n');
		await write(URI.joinPath(ws, '.agents', 'entity_type', 'auto.yaml'), stringifyYaml({ id: 'auto', name: 'Auto', fields: [{ id: 'title', label: 'Title', type: 'text' }, { id: 'table_1', label: 'Jobs', type: 'table', tableAutoWriteDb: true }] }));
		await write(URI.joinPath(ws, '.agents', 'entity_type', 'unset.yaml'), stringifyYaml({ id: 'unset', name: 'Unset', fields: [{ id: 'title', label: 'Title', type: 'text' }, { id: 'table_1', label: 'Jobs', type: 'table' }] }));
		await write(URI.joinPath(ws, '.agents', 'entity_type', 'confirm.yaml'), stringifyYaml({ id: 'confirm', name: 'Confirm', fields: [{ id: 'title', label: 'Title', type: 'text' }, { id: 'table_1', label: 'Jobs', type: 'table', tableAutoWriteDb: false }] }));
		const wsService = {
			getWorkspaces: async () => [{ name: 'Dbw', code: 'DBW', uri: ws, isCurrent: true }],
			resolveEntityCode: async () => 'DBW',
			scanWorkspaceChildren: async () => [],
			getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO,
			getWorkspaceLabels: async () => [],
			refreshCaches: () => { }
		} as unknown as IWorkspacesExplorerService;
		const runtime = {
			executeSqliteTableOperation: async (o: ISqliteTableOperationOptions): Promise<ISqliteTableOperationResult> => {
				calls.push(o);
				if (o.action === 'inspect_schema') {
					return { success: true, dbPath: String(o.dbPath), tableName: o.tableName, action: o.action, tableExists: true, columns: COLUMNS as ISqliteTableOperationResult['columns'] };
				}
				return { success: true, dbPath: String(o.dbPath), tableName: o.tableName, action: o.action, rows: o.action === 'query' ? [] : (o.rows ?? []), message: `ran ${o.action}` };
			}
		};
		const instantiation = { invokeFunction: (fn: (accessor: { get: () => unknown }) => unknown) => fn({ get: () => runtime }) } as unknown as IInstantiationService;
		engine = new TicketDataEngine(
			fileService, wsService, { getAgents: async () => [] } as unknown as IAgentsManagerService, instantiation,
			{ userHome: () => URI.file('/home/u') } as unknown as IPathService, { get: () => undefined } as unknown as IStorageService
		);
	});
	teardown(async () => {
		await flushTicketChangeRecorder();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	test('CI-123b: neither the template nor the ticket sets it: unchecked, the write waits on the card', async () => {
		await ticket('DBW-0009', 'unset');
		const res = await op('DBW-0009', 'insert_rows', { rows: [{ id: 3, name: 'c' }] });
		assert.deepStrictEqual([res.database_write, res.auto_write_db, res.pending_database_writes], ['pending_user_confirmation', false, 1]);
		assert.deepStrictEqual(calls.map(c => c.action), ['inspect_schema'], 'nothing was written to the database');
		await ticket('DBW-0010', 'unset', { autoWriteDb: true });
		assert.strictEqual((await op('DBW-0010', 'clear_rows')).database_write, 'written', 'the ticket value still wins');
	});

	test('checked: every change is written, delete_rows and clear_rows included', async () => {
		await ticket('DBW-0001', 'auto');
		const ins = await op('DBW-0001', 'insert_rows', { rows: [{ id: 3, name: 'c' }] });
		assert.deepStrictEqual([ins.database_write, ins.auto_write_db], ['written', true]);
		const del = await op('DBW-0001', 'delete_rows', { match_column: 'id', match_value: 1 });
		assert.strictEqual(del.database_write, 'written');
		const clr = await op('DBW-0001', 'clear_rows');
		assert.strictEqual(clr.database_write, 'written');
		assert.deepStrictEqual(calls.map(c => [c.action, c.whereClause]), [['insert', undefined], ['delete_data', '("id" = 1)'], ['delete_data', undefined]]);
		assert.deepStrictEqual(calls[0].rows, [{ id: 3, name: 'c' }]);
		assert.strictEqual((await valueOf('DBW-0001')).pendingDbWrites, undefined);
	});

	test('unchecked on the template: only the ticket table changes; the write waits on the card', async () => {
		await ticket('DBW-0002', 'confirm', { sqlQuery: 'SELECT * FROM jobs', pageSize: 25 });
		const res = await op('DBW-0002', 'insert_rows', { rows: [{ id: 3, name: 'c' }] });
		assert.deepStrictEqual([res.database_write, res.auto_write_db, res.pending_database_writes], ['pending_user_confirmation', false, 1]);
		assert.match(String(res.database_write_message), /waits on the card for the user to click "Write to Database" or "Don't Write"/);
		assert.deepStrictEqual(res.database_write_statements, ['INSERT INTO "jobs" ("id", "name") VALUES (3, \'c\')']);
		const del = await op('DBW-0002', 'delete_rows', { row_indices: [0] });
		assert.strictEqual(del.database_write, 'pending_user_confirmation');
		assert.deepStrictEqual(del.database_write_statements, ['DELETE FROM "jobs" WHERE ("id" = 1)']);
		assert.deepStrictEqual(calls.map(c => c.action), ['inspect_schema', 'inspect_schema'], 'only read-only inspections ran against the database');
		const stored = await valueOf('DBW-0002');
		assert.deepStrictEqual(stored.rows, [{ id: 2, name: 'b' }, { id: 3, name: 'c' }]);
		assert.deepStrictEqual(stored.pendingDbWrites.map((p: { action: string; whereClause?: string; by: string }) => [p.action, p.whereClause, p.by]), [['insert', undefined, 'AI Agent'], ['delete_data', '("id" = 1)', 'AI Agent']]);
		assert.deepStrictEqual([stored.sqlQuery, stored.pageSize], ['SELECT * FROM jobs', 25], 'the rest of the stored value is kept');
		const got = await op('DBW-0002', 'get_table');
		assert.deepStrictEqual([got.auto_write_db, got.pending_database_writes], [false, 2]);
	});

	test('unchecked: explicit SQLite writes wait too; reads still run', async () => {
		await ticket('DBW-0003', 'confirm');
		for (const operation of ['save_to_sqlite', 'update_in_sqlite', 'delete_from_sqlite'] as const) {
			assert.strictEqual((await op('DBW-0003', operation)).database_write, 'pending_user_confirmation', operation);
		}
		assert.strictEqual((await op('DBW-0003', 'sql_query', { sql_query: 'UPDATE jobs SET name = \'x\'' })).database_write, 'pending_user_confirmation');
		assert.ok(calls.every(c => c.action === 'inspect_schema'));
		calls = [];
		assert.deepStrictEqual((await valueOf('DBW-0003')).rows, [{ id: 1, name: 'a' }, { id: 2, name: 'b' }], 'delete_from_sqlite did not empty the ticket table yet');
		await op('DBW-0003', 'sql_query', { sql_query: 'SELECT * FROM jobs' });
		await op('DBW-0003', 'load_from_sqlite');
		assert.deepStrictEqual(calls.map(c => c.action), ['query', 'load']);
	});

	test('the ticket\'s own value wins over the template\'s; sync_sqlite false neither writes nor waits', async () => {
		await ticket('DBW-0004', 'confirm', { autoWriteDb: true });
		assert.strictEqual((await op('DBW-0004', 'clear_rows')).database_write, 'written');
		await ticket('DBW-0005', 'auto', { autoWriteDb: false });
		assert.strictEqual((await op('DBW-0005', 'set_rows', { rows: [{ id: 9, name: 'z' }] })).database_write, 'pending_user_confirmation');
		assert.strictEqual((await valueOf('DBW-0005')).autoWriteDb, false, 'the ticket value is kept');
		const off = await op('DBW-0005', 'insert_rows', { rows: [{ id: 10, name: 'y' }], sync_sqlite: false });
		assert.deepStrictEqual([off.database_write, off.pending_database_writes], ['sync_disabled', 1]);
		assert.deepStrictEqual(calls.map(c => c.action), ['delete_data', 'inspect_schema']);
	});
});
