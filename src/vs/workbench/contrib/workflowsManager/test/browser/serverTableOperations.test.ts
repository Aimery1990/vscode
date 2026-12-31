/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { DatabaseTask } from '../../../../../platform/databases/common/databases.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import type { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import type { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { IDatabaseConnectionsService, IDatabaseRunResult } from '../../../customModules/common/databaseConnections.js';
import type { IEntityPersistenceService } from '../../../entityPersistence/common/entityPersistence.js';
import type { ITerminalService } from '../../../terminal/browser/terminal.js';
import type { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { runServerTableOperation } from '../../browser/serverTableOperations.js';
import { ISqliteTableOperationOptions, TicketWorkflowRuntime } from '../../browser/ticketWorkflowRuntime.js';

const ADDRESS = 'postgres://ann@h:5432/shop';

suite('CI-316 Data Table operations on a database server', () => {
	const disposables = new DisposableStore();
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	const answer = (over: Partial<IDatabaseRunResult> = {}): IDatabaseRunResult => ({ ok: true, results: [], ms: 1, version: 'PostgreSQL 14', ...over });
	const operate = async (options: Partial<ISqliteTableOperationOptions>, result: IDatabaseRunResult) => {
		const tasks: DatabaseTask[] = [];
		const res = await runServerTableOperation({ dbPath: ADDRESS, tableName: '', action: 'query', ...options }, async t => { tasks.push(...t); return result; });
		return { res, tasks };
	};

	test('reading SQL runs read-only, changing SQL in one transaction', async () => {
		const rows = { columns: [{ name: 'n', dataType: 'integer' }], rows: [{ n: 1 }] };
		const read = await operate({ sqlQuery: 'SELECT 1 AS n' }, answer({ results: [{ statements: [{ sql: 'SELECT 1 AS n', resultRows: 1 }], result: rows }] }));
		assert.deepStrictEqual(read.tasks.map(t => t.type === 'statements' ? t.mode : t.type), ['readOnly']);
		assert.deepStrictEqual([read.res.isSelectQuery, read.res.queryRows], [true, [{ n: 1 }]]);
		const write = await operate({ sqlQuery: 'DELETE FROM a; SELECT 1' }, answer({ results: [{ statements: [{ sql: 'DELETE FROM a', rowCount: 2 }, { sql: 'SELECT 1', resultRows: 1 }], result: rows }] }));
		assert.deepStrictEqual(write.tasks.map(t => t.type === 'statements' ? t.mode : t.type), ['transaction']);
		assert.strictEqual(write.res.affectedRows, 2);
	});

	test('a failed statement is an error with its text, never rows of a table', async () => {
		const { res } = await operate({ sqlQuery: 'SELECT x' }, answer({ ok: false, error: 'no column x', results: [{ statements: [{ sql: 'SELECT x', error: 'no column x' }] }] }));
		assert.deepStrictEqual([res.success, res.error, res.rows, res.queryRows], [false, 'no column x', undefined, undefined]);
	});

	test('a password in the address is not handed on', async () => {
		const { res } = await operate({ dbPath: 'postgres://ann:s3cret@h:5432/shop', action: 'list_tables' }, answer({ results: [{ tables: [{ name: 'a', kind: 'table' }, { name: 'v', kind: 'view' }] }] }));
		assert.strictEqual(res.dbPath, ADDRESS);
		assert.ok(!JSON.stringify(res).includes('s3cret'));
		assert.deepStrictEqual([res.tables, res.tableList?.length], [['a'], 2]);
	});

	test('a view and a table without a key: rows are read-only, with the reason', async () => {
		const info = { exists: true, name: 'v', columns: [{ name: 'n', dataType: 'integer', primaryKey: false, nullable: true, defaultValue: '' }], keyColumns: [], rowCount: 1 };
		const view = await operate({ action: 'load', tableName: 'v' }, answer({ results: [{ info: { ...info, kind: 'view' } }, { page: { columns: [], rows: [{ n: 1 }] } }] }));
		assert.strictEqual(view.res.rowKey?.kind, 'none');
		assert.ok(/view/.test(view.res.rowKey?.reason ?? ''));
		const table = await operate({ action: 'load', tableName: 'v' }, answer({ results: [{ info: { ...info, kind: 'table' } }, { page: { columns: [], rows: [{ n: 1 }] } }] }));
		assert.ok(/no primary key/.test(table.res.rowKey?.reason ?? ''));
	});

	test('a server address never becomes a file or a folder, and never reaches the SQLite runner', async () => {
		const files = disposables.add(new FileService(new NullLogService()));
		const provider = disposables.add(new InMemoryFileSystemProvider());
		disposables.add(files.registerProvider(Schemas.file, provider));
		const ws = URI.file('/ws');
		await files.createFolder(ws);
		const asked: string[] = [];
		const connections = { run: async (address: string) => { asked.push(address); return answer({ results: [{ tables: [] }] }); } };
		// any other service (terminal, Python ...) asked for here would be the SQLite way
		const accessor = { get: (id: unknown) => { assert.strictEqual(id, IDatabaseConnectionsService); return connections; } } as unknown as ServicesAccessor;
		const inst = { invokeFunction: <R>(fn: (a: ServicesAccessor) => R) => fn(accessor) } as unknown as IInstantiationService;
		const rt = new TicketWorkflowRuntime({} as IEntityPersistenceService, {} as ICustomModulesService, files, inst, new NullLogService(), {} as IWorkspacesExplorerService, {} as ITerminalService);
		const changes: string[] = [];
		disposables.add(provider.onDidChangeFile(e => changes.push(...e.map(c => c.resource.path).filter(p => p !== '/' && p !== ws.path))));
		for (const dbPath of [ADDRESS, ' mysql://ann@h/shop', 'jdbc:mariadb://ann@h/shop']) {
			assert.strictEqual((await rt.executeSqliteTableOperation({ workspaceUri: ws, dbPath, tableName: '', action: 'list_tables' })).success, true, dbPath);
		}
		assert.strictEqual(asked.length, 3);
		for (const dbPath of ['oracle://ann@h/shop', 'mongodb://h/shop', 'https://h/a.sqlite']) {
			const res = await rt.executeSqliteTableOperation({ workspaceUri: ws, dbPath, tableName: 't', action: 'load' });
			assert.ok(!res.success && /address of a server/.test(res.error ?? ''), dbPath);
		}
		assert.strictEqual(asked.length, 3);
		assert.deepStrictEqual((await files.resolve(ws)).children ?? [], []);
		await new Promise(r => setTimeout(r, 20));
		assert.deepStrictEqual(changes, []);
	});
});
