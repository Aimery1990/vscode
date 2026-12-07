/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CREDENTIAL_MASK } from '../../common/credentialVault.js';
import { cellInputValue, describeTableRowCounts, describeTableRowStatements, isRowEditStatement, ITableRowKey, parseTableRowKey, planTableRowEdits, rowEditFailureRecords, TABLE_ROW_KEY_UNKNOWN_REASON, tableCellText } from '../../common/tableRowEdits.js';
import { buildTableSqlWorkLog, ISqlStatementRecord } from '../../common/tableSqlLog.js';

const PK: ITableRowKey = { kind: 'primary_key', columns: ['id'] };
const ROWID: ITableRowKey = { kind: 'rowid', columns: [], rowidName: 'rowid' };
const COLS = [
	{ name: 'id', dataType: 'INTEGER', primaryKey: true, nullable: true },
	{ name: 'name', dataType: 'TEXT', nullable: false },
	{ name: 'qty', dataType: 'INTEGER', nullable: true },
	{ name: 'price', dataType: 'REAL', nullable: true },
	{ name: 'active', dataType: 'BOOLEAN', nullable: true },
	{ name: 'status', dataType: 'TEXT', nullable: false, defaultValue: '\'open\'' }
];

suite('CI-133 Data Table rows edited by hand', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('row key from the runner is made safe', () => {
		assert.deepStrictEqual(parseTableRowKey({ kind: 'primary_key', columns: ['a', 'b'] }), { kind: 'primary_key', columns: ['a', 'b'] });
		assert.deepStrictEqual(parseTableRowKey({ kind: 'rowid', rowidName: '_rowid_' }), { kind: 'rowid', columns: [], rowidName: '_rowid_' });
		// a row id name that is not one of SQLite's three is refused (it would go into the SQL text)
		assert.strictEqual(parseTableRowKey({ kind: 'rowid', rowidName: 'x; DROP TABLE t' }).kind, 'none');
		assert.strictEqual(parseTableRowKey({ kind: 'primary_key', columns: [] }).kind, 'none');
		assert.deepStrictEqual(parseTableRowKey({ kind: 'none', reason: 'It is a view.' }), { kind: 'none', columns: [], reason: 'It is a view.' });
		assert.strictEqual(parseTableRowKey(undefined).reason, TABLE_ROW_KEY_UNKNOWN_REASON);
	});

	test('cell text is converted by the column type', () => {
		const col = (name: string) => COLS.find(c => c.name === name)!;
		assert.deepStrictEqual(cellInputValue('42', col('qty'), PK, 'update'), { kind: 'value', value: 42 });
		assert.strictEqual(cellInputValue('4.5', col('qty'), PK, 'update').kind, 'error');
		assert.strictEqual(cellInputValue('abc', col('qty'), PK, 'update').kind, 'error');
		assert.strictEqual(cellInputValue('99999999999999999999', col('qty'), PK, 'update').kind, 'error');
		assert.deepStrictEqual(cellInputValue(' 2.50 ', col('price'), PK, 'update'), { kind: 'value', value: 2.5 });
		assert.strictEqual(cellInputValue('1,5', col('price'), PK, 'update').kind, 'error');
		assert.deepStrictEqual(cellInputValue('Yes', col('active'), PK, 'update'), { kind: 'value', value: 1 });
		assert.deepStrictEqual(cellInputValue('false', col('active'), PK, 'update'), { kind: 'value', value: 0 });
		assert.strictEqual(cellInputValue('maybe', col('active'), PK, 'update').kind, 'error');
		assert.deepStrictEqual(cellInputValue(' a b ', col('name'), PK, 'update'), { kind: 'value', value: ' a b ' });
		assert.deepStrictEqual(cellInputValue('{"a":1}', { name: 'j', dataType: 'JSON' }, PK, 'update'), { kind: 'value', value: '{"a":1}' });
		assert.strictEqual(cellInputValue('{a:1}', { name: 'j', dataType: 'JSON' }, PK, 'update').kind, 'error');
		assert.strictEqual(cellInputValue('x', { name: 'b', dataType: 'BLOB' }, PK, 'update').kind, 'error');
	});

	test('an empty cell is NULL only when the column takes NULL', () => {
		const col = (name: string) => COLS.find(c => c.name === name)!;
		assert.deepStrictEqual(cellInputValue('', col('qty'), PK, 'update'), { kind: 'value', value: null });
		assert.deepStrictEqual(cellInputValue('  ', col('qty'), PK, 'update'), { kind: 'value', value: null });
		const notNull = cellInputValue('', col('name'), PK, 'update');
		assert.strictEqual(notNull.kind, 'error');
		assert.match((notNull as { error: string }).error, /"name" can not be empty/);
		assert.strictEqual(cellInputValue('', col('id'), PK, 'update').kind, 'error', 'a primary key is never emptied');
		// new row: the INTEGER primary key and a column with a default are left to the database
		assert.deepStrictEqual(cellInputValue('', col('id'), PK, 'insert'), { kind: 'omit' });
		assert.deepStrictEqual(cellInputValue('', col('status'), PK, 'insert'), { kind: 'omit' });
		assert.strictEqual(cellInputValue('', col('name'), PK, 'insert').kind, 'error');
		assert.deepStrictEqual(cellInputValue('', col('price'), PK, 'insert'), { kind: 'value', value: null });
		// a TEXT primary key is not numbered by SQLite
		assert.strictEqual(cellInputValue('', { name: 'code', dataType: 'TEXT', primaryKey: true }, { kind: 'primary_key', columns: ['code'] }, 'insert').kind, 'error');
	});

	test('plan: DELETE, UPDATE, INSERT with the primary key in WHERE and values as parameters', () => {
		const plan = planTableRowEdits('items', COLS, PK, [
			{ kind: 'insert', cells: { name: 'new one', qty: '3' }, label: 'New row 1' },
			{ kind: 'update', original: { id: 2, name: 'b' }, cells: { name: 'B\'s "name"', qty: '' }, label: 'Row 2' },
			{ kind: 'delete', original: { id: 3, name: 'c' }, label: 'Row 3' }
		]);
		assert.deepStrictEqual(plan.errors, []);
		assert.deepStrictEqual(plan.statements.map(s => s.sql), [
			'DELETE FROM "items" WHERE "id" = ?',
			'UPDATE "items" SET "name" = ?, "qty" = ? WHERE "id" = ?',
			'INSERT INTO "items" ("name", "qty", "price", "active") VALUES (?, ?, ?, ?)'
		]);
		assert.deepStrictEqual(plan.statements.map(s => s.params), [[3], ['B\'s "name"', null, 2], ['new one', 3, null, null]]);
		assert.deepStrictEqual(plan.statements[1].paramNames, ['name', 'qty', 'id']);
		assert.ok(plan.statements.every(s => s.expectRows === 1));
		assert.deepStrictEqual([plan.inserts, plan.updates, plan.deletes], [1, 1, 1]);
		assert.strictEqual(describeTableRowCounts(plan), '1 new row, 1 changed row, 1 deleted row');
		assert.ok(plan.statements.every(s => isRowEditStatement(s.sql)));
	});

	test('plan: a composite key, a NULL key value, and an edited key column', () => {
		const key: ITableRowKey = { kind: 'primary_key', columns: ['a', 'b'] };
		const cols = [{ name: 'a', dataType: 'TEXT', primaryKey: true }, { name: 'b', dataType: 'INTEGER', primaryKey: true }, { name: 'v', dataType: 'TEXT' }];
		const plan = planTableRowEdits('t', cols, key, [
			{ kind: 'update', original: { a: 'x', b: null, v: 'old' }, cells: { v: 'new' }, label: 'Row 1' },
			{ kind: 'update', original: { a: 'y', b: 1, v: 'old' }, cells: { a: 'z' }, label: 'Row 2' }
		]);
		assert.deepStrictEqual(plan.statements.map(s => [s.sql, s.params]), [
			['UPDATE "t" SET "v" = ? WHERE "a" = ? AND "b" IS NULL', ['new', 'x']],
			['UPDATE "t" SET "a" = ? WHERE "a" = ? AND "b" = ?', ['z', 'y', 1]]
		]);
	});

	test('plan: a table without a primary key uses the row id', () => {
		const cols = [{ name: 'body', dataType: 'TEXT' }];
		const plan = planTableRowEdits('notes', cols, ROWID, [
			{ kind: 'update', original: { body: 'x' }, rowid: 7, cells: { body: 'y' }, label: 'Row 1' },
			{ kind: 'delete', original: { body: 'z' }, rowid: 9, label: 'Row 2' },
			{ kind: 'insert', cells: {}, label: 'New row 1' }
		]);
		assert.deepStrictEqual(plan.statements.map(s => [s.sql, s.params]), [
			['DELETE FROM "notes" WHERE rowid = ?', [9]],
			['UPDATE "notes" SET "body" = ? WHERE rowid = ?', ['y', 7]],
			['INSERT INTO "notes" ("body") VALUES (?)', [null]]
		]);
		const noId = planTableRowEdits('notes', cols, ROWID, [{ kind: 'delete', original: { body: 'z' }, label: 'Row 4' }]);
		assert.deepStrictEqual(noId.statements, []);
		assert.match(noId.errors[0], /Row 4: its row id is unknown/);
	});

	test('plan: nothing runs while a cell is wrong, or when rows can not be told apart', () => {
		const bad = planTableRowEdits('items', COLS, PK, [
			{ kind: 'update', original: { id: 1 }, cells: { qty: 'many' }, label: 'Row 1' },
			{ kind: 'update', original: { id: 2 }, cells: { name: 'ok' }, label: 'Row 2' },
			{ kind: 'insert', cells: { qty: '1' }, label: 'New row 1' }
		]);
		assert.deepStrictEqual(bad.statements, []);
		assert.strictEqual(bad.errors.length, 2);
		assert.match(bad.errors[0], /^Row 1: "qty" needs a whole number/);
		assert.match(bad.errors[1], /^New row 1: "name" can not be empty/);
		const view = planTableRowEdits('v', COLS, { kind: 'none', columns: [], reason: '\'v\' is a view.' }, [{ kind: 'delete', original: { id: 1 }, label: 'Row 1' }]);
		assert.deepStrictEqual(view.statements, []);
		assert.deepStrictEqual(view.errors, ['\'v\' is a view.']);
	});

	test('the confirm dialog lists each statement with its values, secret-looking columns masked', () => {
		const plan = planTableRowEdits('acc', [{ name: 'id', dataType: 'INTEGER', primaryKey: true }, { name: 'api_key', dataType: 'TEXT' }], { kind: 'primary_key', columns: ['id'] }, [
			{ kind: 'update', original: { id: 5 }, cells: { api_key: 'sk-very-secret' }, label: 'Row 1' }
		]);
		const text = describeTableRowStatements(plan.statements);
		assert.strictEqual(text, `1. UPDATE "acc" SET "api_key" = ? WHERE "id" = ?\n   values: [${JSON.stringify(CREDENTIAL_MASK)}, 5]`);
		assert.ok(!text.includes('sk-very-secret'));
	});

	test('only row INSERT / UPDATE / DELETE statements are accepted by the runtime', () => {
		assert.ok(isRowEditStatement('INSERT INTO "t" ("a") VALUES (?)'));
		assert.ok(isRowEditStatement('DELETE FROM "t" WHERE rowid = ?'));
		assert.ok(!isRowEditStatement('DROP TABLE t'));
		assert.ok(!isRowEditStatement('DELETE FROM t; DROP TABLE t'));
		assert.ok(!isRowEditStatement('SELECT 1'));
	});

	test('work log of a saved change set: who, statements, parameters, affected rows; secrets masked', () => {
		const plan = planTableRowEdits('items', [{ name: 'id', dataType: 'INTEGER', primaryKey: true }, { name: 'name', dataType: 'TEXT' }, { name: 'password', dataType: 'TEXT' }], PK, [
			{ kind: 'update', original: { id: 2 }, cells: { name: 'beta2', password: 'hunter2' }, label: 'Row 2' },
			{ kind: 'insert', cells: { id: '7', name: 'delta' }, label: 'New row 1' }
		]);
		// what the runner reports back
		const ran: ISqlStatementRecord[] = plan.statements.map(s => ({ sql: s.sql, params: s.params, paramNames: s.paramNames, rowCount: 1 }));
		const rec = buildTableSqlWorkLog(ran, { actor: 'User', component: 'Items', action: 'Save row changes (edited by hand)', dbPath: '/tmp/ci133/items.sqlite', table: 'items', at: new Date(2026, 11, 6, 10, 0, 1), success: true })!;
		assert.strictEqual(rec.update_summary, 'Data Table "Items": UPDATE, INSERT on table "items" (2 row(s) affected)');
		assert.strictEqual(rec.update_by, 'User');
		assert.ok(rec.update_details.includes('- When: 2026-12-06 10:00:01'));
		assert.ok(rec.update_details.includes('- Action: Save row changes (edited by hand) (Data Table "Items")'));
		assert.ok(rec.update_details.includes('1. `UPDATE "items" SET "name" = ?, "password" = ? WHERE "id" = ?` → OK · 1 row(s) affected'));
		assert.ok(rec.update_details.includes(`   - Parameters: \`["beta2", ${JSON.stringify(CREDENTIAL_MASK)}, 2]\``));
		assert.ok(rec.update_details.includes('2. `INSERT INTO "items" ("id", "name", "password") VALUES (?, ?, ?)` → OK · 1 row(s) affected'));
		assert.ok(!rec.update_details.includes('hunter2'));
	});

	test('work log of a failed change set: rolled back, the failing statement and its error', () => {
		const plan = planTableRowEdits('items', [{ name: 'id', dataType: 'INTEGER', primaryKey: true }, { name: 'code', dataType: 'TEXT' }], PK, [
			{ kind: 'update', original: { id: 1 }, cells: { code: 'X' }, label: 'Row 1' },
			{ kind: 'insert', cells: { code: 'X' }, label: 'New row 1' }
		]);
		const ran: ISqlStatementRecord[] = [
			{ sql: plan.statements[0].sql, params: plan.statements[0].params, paramNames: plan.statements[0].paramNames, rowCount: 1 },
			{ sql: plan.statements[1].sql, params: plan.statements[1].params, paramNames: plan.statements[1].paramNames, error: 'UNIQUE constraint failed: items.code' }
		];
		const rec = buildTableSqlWorkLog(ran, { actor: 'User', component: 'Items', action: 'Save row changes (edited by hand)', dbPath: '/tmp/ci133/items.sqlite', table: 'items', at: new Date(), success: false, error: 'UNIQUE constraint failed: items.code', rolledBack: true })!;
		assert.strictEqual(rec.update_summary, 'Data Table "Items": SQL failed on table "items" (UPDATE, INSERT): UNIQUE constraint failed: items.code');
		assert.ok(rec.update_details.includes('- Result: Error: UNIQUE constraint failed: items.code (rolled back: the database was not changed)'));
		assert.ok(rec.update_details.includes('2. `INSERT INTO "items" ("code") VALUES (?)` → Error: UNIQUE constraint failed: items.code'));
		assert.ok(rec.update_details.includes('1. `UPDATE "items" SET "code" = ? WHERE "id" = ?` → OK, then rolled back · 1 row(s) affected'));
	});

	test('a change set that failed before any statement ran is still logged as a failure', () => {
		const plan = planTableRowEdits('notes', [{ name: 'body', dataType: 'TEXT' }], ROWID, [
			{ kind: 'delete', original: { body: 'a' }, rowid: 1, label: 'Row 1' },
			{ kind: 'delete', original: { body: 'b' }, rowid: 2, label: 'Row 2' }
		]);
		const records = rowEditFailureRecords(plan.statements, 'unable to open database file');
		assert.deepStrictEqual(records.map(r => r.error), ['unable to open database file', 'Not run (the change set was stopped)']);
		const rec = buildTableSqlWorkLog(records, { actor: 'User', action: 'Save row changes (edited by hand)', dbPath: '/tmp/x.sqlite', table: 'notes', at: new Date(), success: false, error: 'unable to open database file' })!;
		assert.ok(rec.update_summary.includes('SQL failed on table "notes" (DELETE ×2): unable to open database file'));
	});

	test('cell text', () => {
		assert.strictEqual(tableCellText(null), '');
		assert.strictEqual(tableCellText(0), '0');
		assert.strictEqual(tableCellText({ a: 1 }), '{"a":1}');
	});
});
