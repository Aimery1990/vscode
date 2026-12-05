/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getComponentProps } from '../../common/componentRegistry.js';
import {
	buildRowsWhereClause, buildRowWriteStatements, confirmedTableDbWriteOperation, createPendingTableDbWrite, sqlCellLiteral, decideTableDbWrite, effectiveTableAutoWriteDb, tableAutoWriteDbStateText, isTableDbWriteDecision, keptTableValueOf,
	parsePendingTableDbWrites, planOperateTableDbWrite, planSqlStatementDbWrite, rowsAfterConfirmedWrite, TABLE_DB_WRITE_BUTTONS
} from '../../common/tableDbWrite.js';

suite('Data Table: Write changes to the database automatically (CI-123)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const cols = [{ name: 'id', dataType: 'INTEGER', primaryKey: true }, { name: 'name', dataType: 'TEXT' }];
	const base = { columns: cols, rows: [{ id: 1, name: 'a' }], tableName: 'jobs', dbPath: '/tmp/x/jobs.db' };

	test('option: the ticket value wins, then the template, else off (CI-123b: every change asks first)', () => {
		assert.strictEqual(effectiveTableAutoWriteDb(undefined, undefined), false);
		assert.strictEqual(effectiveTableAutoWriteDb(true, undefined), true);
		assert.strictEqual(effectiveTableAutoWriteDb(undefined, true), true);
		assert.strictEqual(effectiveTableAutoWriteDb(false, undefined), false);
		assert.strictEqual(effectiveTableAutoWriteDb(false, true), true);
		assert.strictEqual(effectiveTableAutoWriteDb(true, false), false);
		assert.strictEqual(effectiveTableAutoWriteDb('no', 'yes'), false, 'non-boolean values are ignored');
		assert.strictEqual(tableAutoWriteDbStateText(false), 'Each change asks before writing to the database');
	});

	test('the option is an AI-writable (config) setting declared in the registry', () => {
		const prop = getComponentProps('table').find(p => p.name === 'tableAutoWriteDb');
		assert.ok(prop);
		assert.strictEqual(prop.role ?? 'config', 'config');
		assert.strictEqual(prop.kind, 'boolean');
		assert.strictEqual(prop.default, false);
	});

	test('which operations write: rows, columns, explicit SQLite ops, SQL that changes data; reads do not', () => {
		assert.strictEqual(planOperateTableDbWrite({ ...base, op: 'insert_rows', insertedRows: [{ id: 2, name: 'b' }] })?.action, 'insert');
		assert.strictEqual(planOperateTableDbWrite({ ...base, op: 'insert_rows', insertedRows: [] }), undefined);
		assert.strictEqual(planOperateTableDbWrite({ ...base, op: 'set_rows' })?.action, 'save');
		assert.strictEqual(planOperateTableDbWrite({ ...base, op: 'update_rows' })?.action, 'update');
		assert.strictEqual(planOperateTableDbWrite({ ...base, op: 'define_columns' })?.action, 'update_header');
		const del = planOperateTableDbWrite({ ...base, op: 'delete_rows', deletedRows: [{ id: 1, name: 'a' }] });
		assert.deepStrictEqual([del?.action, del?.whereClause, del?.summary], ['delete_data', '("id" = 1)', 'Delete 1 row(s) from table \'jobs\' (jobs.db)']);
		const clear = planOperateTableDbWrite({ ...base, op: 'clear_rows' });
		assert.deepStrictEqual([clear?.action, clear?.whereClause], ['delete_data', undefined]);
		assert.strictEqual(planOperateTableDbWrite({ ...base, op: 'delete_from_sqlite' })?.action, 'delete_data');
		assert.strictEqual(planOperateTableDbWrite({ ...base, op: 'sql_query', sqlQuery: 'SELECT * FROM jobs' }), undefined);
		assert.strictEqual(planOperateTableDbWrite({ ...base, op: 'sql_query', sqlQuery: 'SELECT 1; DELETE FROM jobs' })?.action, 'query');
		for (const op of ['get_table', 'bind_sqlite', 'load_from_sqlite']) {
			assert.strictEqual(planOperateTableDbWrite({ ...base, op }), undefined, op);
		}
	});

	test('decision: on -> write, off -> pending, unbound row ops only touch the ticket, sync_sqlite false keeps the DB out', () => {
		const plan = planOperateTableDbWrite({ ...base, op: 'clear_rows' });
		assert.deepStrictEqual(decideTableDbWrite({ op: 'clear_rows', plan, autoWriteDb: true, bound: true }), { mode: 'write', state: 'written' });
		assert.deepStrictEqual(decideTableDbWrite({ op: 'clear_rows', plan, autoWriteDb: false, bound: true }), { mode: 'pending', state: 'pending_user_confirmation' });
		assert.deepStrictEqual(decideTableDbWrite({ op: 'clear_rows', plan, autoWriteDb: false, bound: false }), { mode: 'none', state: 'not_bound' });
		assert.deepStrictEqual(decideTableDbWrite({ op: 'clear_rows', plan, autoWriteDb: true, bound: true, syncDisabled: true }), { mode: 'none', state: 'sync_disabled' });
		// explicit SQLite operations: unchecked waits too; sync_sqlite: false does not skip them
		const save = planOperateTableDbWrite({ ...base, op: 'save_to_sqlite' });
		assert.deepStrictEqual(decideTableDbWrite({ op: 'save_to_sqlite', plan: save, autoWriteDb: false, bound: true, syncDisabled: true }), { mode: 'pending', state: 'pending_user_confirmation' });
		// reads always run
		assert.strictEqual(decideTableDbWrite({ op: 'sql_query', plan: undefined, autoWriteDb: false, bound: true }).mode, 'write');
		assert.strictEqual(decideTableDbWrite({ op: 'load_from_sqlite', plan: undefined, autoWriteDb: false, bound: true }).mode, 'write');
		assert.strictEqual(decideTableDbWrite({ op: 'get_table', plan: undefined, autoWriteDb: false, bound: true }).mode, 'none');
		// a writing sql_query without a SQLite file runs on the in-memory copy (changes nothing persistent)
		const sq = planOperateTableDbWrite({ ...base, op: 'sql_query', sqlQuery: 'DELETE FROM jobs' });
		assert.deepStrictEqual(decideTableDbWrite({ op: 'sql_query', plan: sq, autoWriteDb: false, bound: false }), { mode: 'write', state: 'not_bound' });
	});

	test('WHERE clause of deleted rows: by primary key, else every column; literals escaped; NULL', () => {
		assert.strictEqual(buildRowsWhereClause([{ id: 1 }, { id: 1 }, { id: 3 }], cols), '("id" = 1) OR ("id" = 3)');
		assert.strictEqual(buildRowsWhereClause([{ a: 'O\'Brien', b: null, c: true }], [{ name: 'a' }, { name: 'b' }, { name: 'c' }]), '("a" = \'O\'\'Brien\' AND "b" IS NULL AND "c" = 1)');
		assert.strictEqual(buildRowsWhereClause([{ x: '1' }], []), '("x" = \'1\')');
		assert.strictEqual(buildRowsWhereClause([], cols), undefined);
	});

	test('statements shown to the user hold the values; a confirmed write runs exactly them', () => {
		const ins = planOperateTableDbWrite({ ...base, op: 'insert_rows', insertedRows: [{ id: '3', name: 'O\'Neil' }, { id: 4, name: null }] })!;
		assert.deepStrictEqual(ins.statements, [
			'INSERT INTO "jobs" ("id", "name") VALUES (3, \'O\'\'Neil\')',
			'INSERT INTO "jobs" ("id", "name") VALUES (4, NULL)'
		]);
		assert.deepStrictEqual(confirmedTableDbWriteOperation(ins), { action: 'query', sqlQuery: 'INSERT INTO "jobs" ("id", "name") VALUES (3, \'O\'\'Neil\');\nINSERT INTO "jobs" ("id", "name") VALUES (4, NULL);' });
		// a table that does not exist yet is created first
		const fresh = planOperateTableDbWrite({ ...base, op: 'insert_rows', insertedRows: [{ id: 1, name: 'a' }], databaseColumns: [] })!;
		assert.match(fresh.statements[0], /^CREATE TABLE "jobs"/);
		assert.strictEqual(fresh.statements.length, 2);
		assert.deepStrictEqual(planOperateTableDbWrite({ ...base, op: 'set_rows' })!.statements, ['INSERT OR REPLACE INTO "jobs" ("id", "name") VALUES (1, \'a\')']);
		assert.deepStrictEqual(planOperateTableDbWrite({ ...base, op: 'clear_rows' })!.statements, ['DELETE FROM "jobs"']);
		assert.deepStrictEqual(planOperateTableDbWrite({ ...base, op: 'delete_rows', deletedRows: [{ id: 2, name: 'b' }] })!.statements, ['DELETE FROM "jobs" WHERE ("id" = 2)']);
		assert.deepStrictEqual(buildRowWriteStatements('t', 'upsert', [{ name: 'a' }], [{ a: 'x' }]), ['INSERT INTO "t" ("a") SELECT \'x\' WHERE NOT EXISTS (SELECT 1 FROM "t" WHERE "a" IS \'x\')']);
		// column changes: the real ALTER statements, run as one transaction
		const cols = planOperateTableDbWrite({ ...base, op: 'define_columns', columns: [...base.columns, { name: 'city', dataType: 'TEXT' }], databaseColumns: base.columns })!;
		assert.deepStrictEqual(cols.statements, ['ALTER TABLE "jobs" ADD COLUMN "city" TEXT']);
		assert.deepStrictEqual(confirmedTableDbWriteOperation(cols), { action: 'update_header', ddlStatements: ['ALTER TABLE "jobs" ADD COLUMN "city" TEXT'] });
		assert.strictEqual(planOperateTableDbWrite({ ...base, op: 'define_columns', databaseColumns: base.columns }), undefined, 'same columns: nothing to write');
		assert.deepStrictEqual([sqlCellLiteral('', 'INTEGER'), sqlCellLiteral('2.5', 'REAL'), sqlCellLiteral('yes', 'BOOLEAN'), sqlCellLiteral({ a: 1 }, 'JSON'), sqlCellLiteral(7, 'TEXT')], ['NULL', '2.5', '1', '\'{"a":1}\'', '7']);
	});

	test('run SQL statements: only writing ones need the decision', () => {
		assert.strictEqual(planSqlStatementDbWrite('SELECT * FROM jobs', 'jobs', 'a.db'), undefined);
		const plan = planSqlStatementDbWrite('INSERT INTO jobs (id) VALUES (1); SELECT 1; UPDATE jobs SET name = \'x\'', 'jobs', '/d/a.db');
		assert.strictEqual(plan?.summary, 'Run 2 SQL statement(s) that change table \'jobs\' (a.db): INSERT, UPDATE');
		assert.deepStrictEqual(plan?.statements, ['INSERT INTO jobs (id) VALUES (1)', 'SELECT 1', 'UPDATE jobs SET name = \'x\''], 'every statement that runs is listed');
	});

	test('pending writes: stored, parsed back, malformed dropped; decision buttons recognized', () => {
		const plan = planOperateTableDbWrite({ ...base, op: 'insert_rows', insertedRows: [{ id: 2, name: 'b' }] })!;
		const pending = createPendingTableDbWrite(plan, { by: 'AI Agent', dbPath: base.dbPath, tableName: 'jobs', now: new Date('2026-12-05T10:00:00Z') });
		const round = parsePendingTableDbWrites(JSON.parse(JSON.stringify([pending, { id: 'x' }, null, 'y'])));
		assert.strictEqual(round.length, 1);
		assert.deepStrictEqual([round[0].action, round[0].rows, round[0].by, round[0].at], ['insert', [{ id: 2, name: 'b' }], 'AI Agent', '2026-12-05T10:00:00.000Z']);
		assert.deepStrictEqual(parsePendingTableDbWrites(undefined), []);
		assert.strictEqual(isTableDbWriteDecision(TABLE_DB_WRITE_BUTTONS), true);
		assert.strictEqual(isTableDbWriteDecision([{ id: 'btn_1' }, { id: 'btn_2' }]), false);
		assert.deepStrictEqual(TABLE_DB_WRITE_BUTTONS.map(b => b.label), ['Write to Database', 'Don\'t Write']);
	});

	test('after a confirmed write; values a run keeps', () => {
		assert.deepStrictEqual(rowsAfterConfirmedWrite('delete_from_sqlite', [{ id: 1 }], []), []);
		assert.deepStrictEqual(rowsAfterConfirmedWrite('save_to_sqlite', [{ id: 1 }], [{ id: 1 }, { id: 2 }]), [{ id: 1 }, { id: 2 }]);
		assert.deepStrictEqual(rowsAfterConfirmedWrite('insert_rows', [{ id: 1 }], [{ id: 9 }]), [{ id: 1 }], 'row operations keep the ticket rows');
		assert.deepStrictEqual(keptTableValueOf({ autoWriteDb: false, pendingDbWrites: [1], rows: [], pageSize: 5, output: 'x' }), { autoWriteDb: false, pendingDbWrites: [1], pageSize: 5 });
	});
});
