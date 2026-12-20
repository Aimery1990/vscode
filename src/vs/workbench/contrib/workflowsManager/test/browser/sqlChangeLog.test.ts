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
import type { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import type { ICustomModulesService } from '../../../customModules/common/customModules.js';
import type { IEntityPersistenceService } from '../../../entityPersistence/common/entityPersistence.js';
import type { ITerminalService } from '../../../terminal/browser/terminal.js';
import type { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { SQL_CHANGE_LOG_FILE, SQL_CHANGE_LOG_FOLDER } from '../../../customModules/common/tableSqlLog.js';
import { ISqliteTableOperationOptions, ISqliteTableOperationResult, TicketWorkflowRuntime } from '../../browser/ticketWorkflowRuntime.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';

/**
 * CI-134: `executeSqliteTableOperation` is the one place every database change of AnyAgent passes. A statement that
 * changes the database is always logged (into the ticket's work log, else into the SQL Change Log), also when the
 * caller gave no log details; read-only statements are never logged. The Python runner is replaced by a stub that
 * reports the statements it "ran".
 */
suite('CI-134 every database change is logged (executeSqliteTableOperation)', () => {
	// CI-186: AnyAgent global data lives in the signed-in account's folder (accounts/<key>)
	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => resetCurrentAnyAgentAccountForTests());
	const disposables = new DisposableStore();
	let fileService: FileService;
	let rt: TicketWorkflowRuntime;
	let ran: ISqliteTableOperationOptions[];
	let next: Partial<ISqliteTableOperationResult>;
	const home = URI.file('/home/u');
	const changeLog = URI.joinPath(home, '.anyagent', 'accounts', 'aaaaaaaaaaaaaaaa', SQL_CHANGE_LOG_FOLDER, SQL_CHANGE_LOG_FILE);
	const ticket = URI.file('/ws/T-0001');
	const wfTicket = URI.file('/ws/FLOW-0001');
	const plainFolder = URI.file('/ws/not_a_ticket');

	const write = (uri: URI, text: string) => fileService.writeFile(uri, VSBuffer.fromString(text));
	const exists = (uri: URI) => fileService.exists(uri);
	/** All text under a ticket's Worklogs folder. */
	async function worklogText(folder: URI): Promise<string> {
		const dir = URI.joinPath(folder, '.agents', 'Worklogs');
		if (!(await exists(dir))) {
			return '';
		}
		const out: string[] = [];
		const walk = async (u: URI) => {
			const st = await fileService.resolve(u);
			for (const c of st.children ?? []) {
				if (c.isDirectory) {
					await walk(c.resource);
				} else {
					out.push((await fileService.readFile(c.resource)).value.toString());
				}
			}
		};
		await walk(dir);
		return out.join('\n');
	}
	const changeLogText = async () => (await exists(changeLog)) ? (await fileService.readFile(changeLog)).value.toString() : '';

	const insertResult = (): Partial<ISqliteTableOperationResult> => ({
		success: true, dbPath: '/data/jobs.db', tableName: 'jobs',
		statements: [{ sql: 'INSERT INTO "jobs" ("id", "api_key") VALUES (?, ?)', params: [1, 'sk-very-secret'], paramNames: ['id', 'api_key'], rowCount: 1 }]
	});
	const selectResult = (): Partial<ISqliteTableOperationResult> => ({
		success: true, dbPath: '/data/jobs.db', tableName: 'jobs', isSelectQuery: true,
		statements: [{ sql: 'SELECT * FROM "jobs"', resultRows: 2 }]
	});

	setup(async () => {
		ran = [];
		next = insertResult();
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await write(URI.joinPath(ticket, '.agents', 'ticket.md'), '# T-0001\n');
		await write(URI.joinPath(wfTicket, '.agents', 'ticket.md'), '# FLOW-0001\n');
		await write(URI.joinPath(wfTicket, '.agents', 'workflow.json'), '{}');
		await write(URI.joinPath(plainFolder, 'readme.txt'), 'x');
		const services = new Map<unknown, unknown>([
			[IStorageService, { get: () => undefined }],
			[IPathService, { userHome: () => home }]
		]);
		const inst = { invokeFunction: <R>(fn: (accessor: ServicesAccessor) => R) => fn({ get: (id: unknown) => services.get(id) } as unknown as ServicesAccessor) } as unknown as IInstantiationService;
		rt = new TicketWorkflowRuntime({} as IEntityPersistenceService, {} as ICustomModulesService, fileService, inst, new NullLogService(), {} as IWorkspacesExplorerService, {} as ITerminalService);
		(rt as unknown as Record<string, unknown>)._runSqliteTableOperation = async (o: ISqliteTableOperationOptions): Promise<ISqliteTableOperationResult> => {
			ran.push(o);
			return { action: o.action, dbPath: '', tableName: o.tableName, success: true, ...next } as ISqliteTableOperationResult;
		};
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a write without log details, for a ticket: logged in that ticket\'s work log', async () => {
		const res = await rt.executeSqliteTableOperation({ ticketUri: ticket, dbPath: '/data/jobs.db', tableName: 'jobs', action: 'query', sqlQuery: 'INSERT ...' });
		assert.strictEqual(res.sqlLoggedTo?.kind, 'ticket');
		assert.strictEqual(res.sqlLoggedTo?.uri.path, ticket.path);
		const log = await worklogText(ticket);
		assert.ok(log.includes('INSERT INTO "jobs"'), log);
		assert.ok(log.includes('- Action: SQLite query'), log);
		assert.ok(!log.includes('sk-very-secret'), 'the secret-looking column is masked');
		assert.strictEqual(await changeLogText(), '');
	});

	test('a write without log details and without a ticket: logged in the SQL Change Log', async () => {
		const res = await rt.executeSqliteTableOperation({ workspaceUri: URI.file('/ws'), dbPath: '/data/jobs.db', tableName: 'jobs', action: 'save', rows: [{ id: 1 }] });
		assert.strictEqual(res.sqlLoggedTo?.kind, 'sql_change_log');
		assert.strictEqual(res.sqlLoggedTo?.uri.path, changeLog.path);
		const text = await changeLogText();
		assert.ok(text.startsWith('# SQL Change Log'), text);
		assert.ok(text.includes('INSERT INTO "jobs"'), text);
		assert.ok(text.includes('- Action: SQLite save'), text);
		assert.ok(!text.includes('sk-very-secret'));
	});

	test('read-only statements are not logged anywhere', async () => {
		next = selectResult();
		const res = await rt.executeSqliteTableOperation({ ticketUri: ticket, dbPath: '/data/jobs.db', tableName: 'jobs', action: 'query', sqlQuery: 'SELECT * FROM jobs' });
		assert.strictEqual(res.sqlLoggedTo, undefined);
		assert.strictEqual(await worklogText(ticket), '');
		const res2 = await rt.executeSqliteTableOperation({ dbPath: '/data/jobs.db', tableName: 'jobs', action: 'load' });
		assert.strictEqual(res2.sqlLoggedTo, undefined);
		assert.strictEqual(await exists(changeLog), false);
	});

	test('a workflow node run (target: the workflow file) is logged in the workflow ticket\'s work log', async () => {
		const wfFile = URI.joinPath(wfTicket, '.agents', 'workflow.json');
		const res = await rt.executeSqliteTableOperation({ ticketUri: wfFile, dbPath: '/data/jobs.db', tableName: 'jobs', action: 'query', sqlQuery: 'INSERT ...', sqlLog: { ticketUri: wfFile, actor: 'Workflow', component: 'Jobs', action: 'Workflow node run (SQL statement)' } });
		assert.strictEqual(res.sqlLoggedTo?.kind, 'ticket');
		assert.strictEqual(res.sqlLoggedTo?.uri.path, wfTicket.path);
		const log = await worklogText(wfTicket);
		assert.ok(log.includes('Workflow node run (SQL statement)'), log);
		assert.ok(log.includes('- Who: Workflow'), log);
		assert.strictEqual(await changeLogText(), '');
	});

	test('the template designer (no ticket): the SQL Change Log, with the source; entries are appended in order', async () => {
		next = { success: true, dbPath: '/data/jobs.db', tableName: 'jobs', statements: [{ sql: 'ALTER TABLE "jobs" ADD COLUMN "note" TEXT' }] };
		const sqlLog = { actor: 'User' as const, component: 'Jobs', action: 'Apply columns to database', source: 'Template designer, template "Job"' };
		const first = await rt.executeSqliteTableOperation({ workspaceUri: URI.file('/ws'), dbPath: '/data/jobs.db', tableName: 'jobs', action: 'update_header', ddlStatements: ['ALTER TABLE "jobs" ADD COLUMN "note" TEXT'], sqlLog });
		next = { success: true, dbPath: '/data/jobs.db', tableName: 'jobs', statements: [{ sql: 'ALTER TABLE "jobs" DROP COLUMN "note"' }] };
		await rt.executeSqliteTableOperation({ workspaceUri: URI.file('/ws'), dbPath: '/data/jobs.db', tableName: 'jobs', action: 'update_header', ddlStatements: ['ALTER TABLE "jobs" DROP COLUMN "note"'], sqlLog });
		assert.strictEqual(first.sqlLoggedTo?.kind, 'sql_change_log');
		const text = await changeLogText();
		assert.ok(text.includes('- Source: Template designer, template "Job"'), text);
		assert.ok(text.includes('- Action: Apply columns to database'), text);
		const add = text.indexOf('ADD COLUMN "note"');
		const drop = text.indexOf('DROP COLUMN "note"');
		assert.ok(add > 0 && drop > add, 'both entries, in order');
		assert.strictEqual((text.match(/^# SQL Change Log/gm) ?? []).length, 1, 'one header');
	});

	test('a log target that is not a ticket falls back to the SQL Change Log (with the reason)', async () => {
		const res = await rt.executeSqliteTableOperation({ dbPath: '/data/jobs.db', tableName: 'jobs', action: 'delete_data', sqlLog: { ticketUri: plainFolder, actor: 'User', action: 'Delete rows' } });
		assert.strictEqual(res.sqlLoggedTo?.kind, 'sql_change_log');
		const text = await changeLogText();
		assert.ok(text.includes('Logged here because: the change was not made for a ticket (its folder has no ticket)'), text);
	});

	test('a failed write is logged too (the attempt and its error)', async () => {
		next = { success: false, error: 'no such table: jobs', dbPath: '/data/jobs.db', tableName: 'jobs', statements: [{ sql: 'UPDATE "jobs" SET "name" = ? WHERE "id" = ?', params: ['x', 1], error: 'no such table: jobs' }] };
		const res = await rt.executeSqliteTableOperation({ ticketUri: ticket, dbPath: '/data/jobs.db', tableName: 'jobs', action: 'query', sqlQuery: 'UPDATE ...' });
		assert.strictEqual(res.sqlLoggedTo?.kind, 'ticket');
		const log = await worklogText(ticket);
		assert.ok(log.includes('no such table: jobs'), log);
		assert.strictEqual(ran.length, 1);
	});
});
