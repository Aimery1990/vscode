/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CREDENTIAL_MASK } from '../../common/credentialVault.js';
import { buildTableSqlWorkLog, classifySqlStatement, describeTableHeaderPlan, formatSqlChangeLogEntry, hasWritingSqlStatements, ISqlStatementRecord, ITableSqlLogContext, planTableHeaderUpdate, splitSqlStatements, sqlStatementVerb, TABLE_SQL_ENTRY_KIND, writingSqlStatements } from '../../common/tableSqlLog.js';

const AT = new Date(2026, 11, 1, 9, 5, 7);
const ctx = (over: Partial<ITableSqlLogContext> = {}): ITableSqlLogContext => ({ actor: 'User', component: 'Items', action: 'Run SQL statement', dbPath: '/tmp/ci54/items.sqlite', table: 'items', at: AT, success: true, ...over });

const COLS = [
	{ id: 'col_1', name: 'id', dataType: 'INTEGER', primaryKey: true },
	{ id: 'col_2', name: 'name', dataType: 'TEXT' }
];

suite('CI-54 Data Table SQL log', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('statements are classified as read, write or DDL', () => {
		assert.strictEqual(classifySqlStatement('SELECT * FROM t'), 'read');
		assert.strictEqual(classifySqlStatement('  -- note\n  select 1'), 'read');
		assert.strictEqual(classifySqlStatement('PRAGMA table_info(t)'), 'read');
		assert.strictEqual(classifySqlStatement('PRAGMA foreign_keys = ON'), 'write');
		assert.strictEqual(classifySqlStatement('WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x'), 'write');
		assert.strictEqual(classifySqlStatement('/* c */ INSERT INTO t VALUES (1)'), 'write');
		assert.strictEqual(classifySqlStatement('DELETE FROM t'), 'write');
		assert.strictEqual(classifySqlStatement('ALTER TABLE t ADD COLUMN x TEXT'), 'ddl');
		assert.strictEqual(classifySqlStatement('drop table t'), 'ddl');
		assert.strictEqual(sqlStatementVerb('ALTER TABLE "t" ADD COLUMN "x" TEXT'), 'ALTER TABLE ADD COLUMN');
		assert.strictEqual(sqlStatementVerb('ALTER TABLE "my ""t""" RENAME COLUMN "a" TO "b"'), 'ALTER TABLE RENAME COLUMN');
		assert.strictEqual(sqlStatementVerb('alter table t drop c'), 'ALTER TABLE DROP COLUMN');
		assert.strictEqual(sqlStatementVerb('ALTER TABLE "t__rebuild" RENAME TO "t"'), 'ALTER TABLE RENAME TO');
		assert.strictEqual(sqlStatementVerb('CREATE TABLE t (a)'), 'CREATE TABLE');
		assert.strictEqual(sqlStatementVerb('INSERT OR REPLACE INTO t VALUES (1)'), 'INSERT OR REPLACE');
		assert.strictEqual(sqlStatementVerb('update t set a = 1'), 'UPDATE');
	});

	test('header plan: a missing table is created', () => {
		const plan = planTableHeaderUpdate('items', undefined, COLS);
		assert.strictEqual(plan.kind, 'create');
		assert.deepStrictEqual(plan.statements, ['CREATE TABLE "items" ("id" INTEGER PRIMARY KEY, "name" TEXT)']);
		assert.strictEqual(plan.destructive, false);
		const composite = planTableHeaderUpdate('t', [], [{ name: 'a', dataType: 'TEXT', primaryKey: true }, { name: 'b', dataType: 'int', primaryKey: true }]);
		assert.deepStrictEqual(composite.statements, ['CREATE TABLE "t" ("a" TEXT, "b" INTEGER, PRIMARY KEY ("a", "b"))']);
	});

	test('header plan: same columns -> nothing; no columns -> error', () => {
		const plan = planTableHeaderUpdate('items', COLS, [{ name: 'id', dataType: 'integer', primaryKey: true }, { name: 'name', dataType: 'text' }]);
		assert.strictEqual(plan.kind, 'none');
		assert.deepStrictEqual(plan.statements, []);
		const empty = planTableHeaderUpdate('items', COLS, [{ name: '  ' }]);
		assert.strictEqual(empty.kind, 'none');
		assert.ok(empty.error);
	});

	test('header plan: add, rename (recorded) and drop are ALTER TABLE statements', () => {
		const add = planTableHeaderUpdate('items', COLS, [...COLS, { name: 'note', dataType: 'TEXT' }]);
		assert.strictEqual(add.kind, 'alter');
		assert.deepStrictEqual(add.statements, ['ALTER TABLE "items" ADD COLUMN "note" TEXT']);
		assert.strictEqual(add.destructive, false);

		const renamed = planTableHeaderUpdate('items', COLS, [COLS[0], { id: 'col_2', name: 'title', dataType: 'TEXT' }], new Map([['title', 'name']]));
		assert.deepStrictEqual(renamed.statements, ['ALTER TABLE "items" RENAME COLUMN "name" TO "title"']);
		assert.deepStrictEqual(renamed.renamed, [{ from: 'name', to: 'title' }]);
		assert.strictEqual(renamed.destructive, true);

		// without the recorded rename it is a drop plus an add
		const dropAdd = planTableHeaderUpdate('items', COLS, [COLS[0], { name: 'title', dataType: 'TEXT' }]);
		assert.deepStrictEqual(dropAdd.statements, ['ALTER TABLE "items" DROP COLUMN "name"', 'ALTER TABLE "items" ADD COLUMN "title" TEXT']);
		assert.strictEqual(dropAdd.destructive, true);

		const quoted = planTableHeaderUpdate('my "t"', COLS, [...COLS, { name: 'a"b', dataType: 'REAL' }]);
		assert.deepStrictEqual(quoted.statements, ['ALTER TABLE "my ""t""" ADD COLUMN "a""b" REAL']);
	});

	test('header plan: a type, primary-key or order change rebuilds the table and keeps the rows', () => {
		const before = [...COLS, { id: 'col_3', name: 'qty', dataType: 'TEXT', nullable: false, defaultValue: '\'0\'' }];
		const retype = planTableHeaderUpdate('items', before, [COLS[0], COLS[1], { name: 'qty', dataType: 'INTEGER' }]);
		assert.strictEqual(retype.kind, 'rebuild');
		assert.deepStrictEqual(retype.retyped, ['qty']);
		assert.deepStrictEqual(retype.statements, [
			'CREATE TABLE "items__rebuild" ("id" INTEGER PRIMARY KEY, "name" TEXT, "qty" INTEGER NOT NULL DEFAULT \'0\')',
			'INSERT INTO "items__rebuild" ("id", "name", "qty") SELECT "id", "name", "qty" FROM "items"',
			'DROP TABLE "items"',
			'ALTER TABLE "items__rebuild" RENAME TO "items"'
		]);
		assert.strictEqual(retype.destructive, true);

		// rename + retype in one rebuild: the INSERT maps the old name
		const both = planTableHeaderUpdate('items', COLS, [COLS[0], { id: 'col_2', name: 'label', dataType: 'VARCHAR(255)' }], new Map([['label', 'name']]));
		assert.strictEqual(both.kind, 'rebuild');
		assert.ok(both.statements.includes('INSERT INTO "items__rebuild" ("id", "label") SELECT "id", "name" FROM "items"'));

		const pk = planTableHeaderUpdate('items', COLS, [{ ...COLS[0], primaryKey: false }, { ...COLS[1], primaryKey: true }]);
		assert.strictEqual(pk.kind, 'rebuild');
		assert.strictEqual(pk.primaryKeyChanged, true);

		const dropPk = planTableHeaderUpdate('items', COLS, [COLS[1]]);
		assert.strictEqual(dropPk.kind, 'rebuild');
		assert.deepStrictEqual(dropPk.dropped, ['id']);

		const reorder = planTableHeaderUpdate('items', COLS, [COLS[1], COLS[0]]);
		assert.strictEqual(reorder.kind, 'rebuild');
		assert.strictEqual(reorder.reordered, true);
	});

	test('the confirm text lists every statement to be executed', () => {
		const plan = planTableHeaderUpdate('items', COLS, [COLS[0], { id: 'col_2', name: 'title', dataType: 'TEXT' }], new Map([['title', 'name']]));
		const text = describeTableHeaderPlan('items', plan);
		assert.ok(text.includes('Rename column(s): name -> title'));
		assert.ok(text.includes('1. ALTER TABLE "items" RENAME COLUMN "name" TO "title";'));
	});

	test('read-only statements and in-memory databases are not logged', () => {
		assert.strictEqual(buildTableSqlWorkLog([{ sql: 'SELECT * FROM items', resultRows: 5000 }], ctx()), undefined);
		assert.strictEqual(buildTableSqlWorkLog([], ctx()), undefined);
		assert.strictEqual(buildTableSqlWorkLog(undefined, ctx()), undefined);
		assert.strictEqual(buildTableSqlWorkLog([{ sql: 'INSERT INTO items VALUES (1)', rowCount: 1 }], ctx({ dbPath: ':memory:' })), undefined);
	});

	test('a write logs the statement, who, where, the row count and the result', () => {
		const rec = buildTableSqlWorkLog([{ sql: 'UPDATE items SET name = \'x\' WHERE id = 2', rowCount: 1 }], ctx())!;
		assert.ok(rec);
		assert.strictEqual(rec.entry_kind, TABLE_SQL_ENTRY_KIND);
		assert.strictEqual(rec.update_by, 'User');
		assert.strictEqual(rec.update_summary, 'Data Table "Items": UPDATE on table "items" (1 row(s) affected)');
		assert.ok(rec.update_details.includes('- When: 2026-12-01 09:05:07'));
		assert.ok(rec.update_details.includes('- Who: User'));
		assert.ok(rec.update_details.includes('- Database: /tmp/ci54/items.sqlite'));
		assert.ok(rec.update_details.includes('- Table: items'));
		assert.ok(rec.update_details.includes('1. `UPDATE items SET name = \'x\' WHERE id = 2` → OK · 1 row(s) affected'));
	});

	test('many statements of one action are one entry; a large SELECT logs only its row count', () => {
		const statements: ISqlStatementRecord[] = [
			{ sql: 'DELETE FROM items WHERE id > 100', rowCount: 3 },
			{ sql: 'INSERT INTO "items" ("id", "name") VALUES (?, ?)', paramNames: ['id', 'name'], paramRows: [[1, 'a'], [2, 'b'], [3, 'c']], paramRowCount: 10, rowCount: 10 },
			{ sql: 'SELECT * FROM items', resultRows: 2500 }
		];
		const rec = buildTableSqlWorkLog(statements, ctx({ actor: 'Workflow', actorName: 'Nightly import', action: 'Workflow run (SQL statement)' }))!;
		assert.strictEqual(rec.update_summary, 'Data Table "Items": DELETE, INSERT on table "items" (13 row(s) affected)');
		assert.ok(rec.update_details.includes('- Who: Workflow (Nightly import)'));
		assert.ok(rec.update_details.includes('**Statements (3)**'));
		assert.ok(rec.update_details.includes('Parameters (10 row(s), first 3): `[1, "a"]`, `[2, "b"]`, `[3, "c"]` ... and 7 more'));
		assert.ok(rec.update_details.includes('3. `SELECT * FROM items` → OK · 2500 row(s) returned'));
		assert.strictEqual(rec.update_by, 'Workflow');
		assert.strictEqual(rec.actor_name, 'Nightly import');
	});

	test('credential values are masked (secret-looking columns and known secrets)', () => {
		const secret = 'sk-live-ci54-SECRET';
		const rec = buildTableSqlWorkLog([
			{ sql: 'INSERT INTO "accounts" ("user", "api_token") VALUES (?, ?)', paramNames: ['user', 'api_token'], params: ['bob', 'tok-123456'], rowCount: 1 },
			{ sql: `UPDATE accounts SET note = '${secret}'`, rowCount: 1 }
		], ctx({ table: 'accounts', secrets: [secret] }))!;
		assert.ok(rec.update_details.includes(`Parameters: \`["bob", "${CREDENTIAL_MASK}"]\``));
		assert.ok(!rec.update_details.includes('tok-123456'));
		assert.ok(!rec.update_details.includes(secret));
		assert.ok(rec.update_details.includes(CREDENTIAL_MASK));
	});

	test('a failed header update logs the DDL, the error, the rollback and before / after columns', () => {
		const plan = planTableHeaderUpdate('items', COLS, [...COLS, { name: 'note', dataType: 'TEXT' }]);
		const ok = buildTableSqlWorkLog(plan.statements.map(sql => ({ sql, rowCount: 0 })), ctx({ action: 'Apply columns to database', beforeColumns: COLS, afterColumns: [...COLS, { name: 'note', dataType: 'TEXT' }] }))!;
		assert.strictEqual(ok.update_summary, 'Data Table "Items": ALTER TABLE ADD COLUMN on table "items"');
		assert.ok(ok.update_details.includes('1. `ALTER TABLE "items" ADD COLUMN "note" TEXT` → OK'));
		assert.ok(ok.update_details.includes('- Columns before: id INTEGER PK, name TEXT'));
		assert.ok(ok.update_details.includes('- Columns after: id INTEGER PK, name TEXT, note TEXT'));

		const failed = buildTableSqlWorkLog([{ sql: 'ALTER TABLE "items" DROP COLUMN "name"', error: 'cannot drop UNIQUE column: "name"' }], ctx({ action: 'Apply columns to database', success: false, error: 'cannot drop UNIQUE column: "name"', rolledBack: true, beforeColumns: COLS, afterColumns: COLS }))!;
		assert.ok(failed.update_details.includes('- Result: Error: cannot drop UNIQUE column'));
		assert.ok(failed.update_summary.startsWith('Data Table "Items": SQL failed on table "items" (ALTER TABLE DROP COLUMN): cannot drop UNIQUE column'));
		assert.ok(failed.update_details.includes('rolled back: the database was not changed'));
		assert.ok(failed.update_details.includes('→ Error: cannot drop UNIQUE column'));
	});

	test('a multi-line statement is shown as a SQL block', () => {
		const rec = buildTableSqlWorkLog([{ sql: 'INSERT INTO items (id, name)\nVALUES (5, \'e\')', rowCount: 1 }], ctx())!;
		assert.ok(rec.update_details.includes('1. OK · 1 row(s) affected\n\n   ```sql\n   INSERT INTO items (id, name)\n   VALUES (5, \'e\')\n   ```'));
	});

	test('page SQL: statements are split outside quotes / comments and writes are found', () => {
		assert.deepStrictEqual(splitSqlStatements('SELECT \';\' FROM t; -- a; b\nSELECT "x;y" FROM t /* ; */;'), ['SELECT \';\' FROM t', '-- a; b\nSELECT "x;y" FROM t /* ; */']);
		assert.deepStrictEqual(writingSqlStatements('SELECT * FROM items; PRAGMA table_info(items)'), []);
		assert.deepStrictEqual(writingSqlStatements('SELECT 1; UPDATE items SET name = \'a;b\''), ['UPDATE items SET name = \'a;b\'']);
		assert.strictEqual(writingSqlStatements('DROP TABLE items').length, 1);
		assert.strictEqual(writingSqlStatements('  -- only a comment ;  ').length, 0);
	});

	test('CI-134: writing statements are told from read-only ones', () => {
		assert.strictEqual(hasWritingSqlStatements(undefined), false);
		assert.strictEqual(hasWritingSqlStatements([{ sql: 'SELECT 1' }, { sql: 'PRAGMA table_info(t)' }, { sql: '  ' }]), false);
		assert.strictEqual(hasWritingSqlStatements([{ sql: 'SELECT 1' }, { sql: 'DELETE FROM t' }]), true);
		assert.strictEqual(hasWritingSqlStatements([{ sql: 'CREATE TABLE t (a TEXT)' }]), true);
		assert.strictEqual(hasWritingSqlStatements([{ sql: 'PRAGMA user_version = 3' }]), true);
	});

	test('CI-134: the source line and the SQL Change Log entry', () => {
		const rec = buildTableSqlWorkLog([{ sql: 'ALTER TABLE items ADD COLUMN note TEXT' }], ctx({ source: 'Template designer, template "Job"', action: 'Apply columns to database' }))!;
		assert.ok(rec.update_details.includes('- Who: User\n- Source: Template designer, template "Job"\n- Action: Apply columns to database'), rec.update_details);
		const entry = formatSqlChangeLogEntry(rec, 'the change was not made for a ticket');
		assert.ok(entry.startsWith('\n---\n\n## Data Table "Items": ALTER TABLE ADD COLUMN on table "items"\n'), entry);
		assert.ok(entry.includes('- Logged here because: the change was not made for a ticket\n- When: 2026-12-01 09:05:07'), entry);
		assert.ok(!buildTableSqlWorkLog([{ sql: 'DELETE FROM items' }], ctx())!.update_details.includes('- Source:'), 'no source line without a source');
	});
});
