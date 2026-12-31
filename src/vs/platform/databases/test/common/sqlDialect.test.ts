/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { classifyServerSql, quoteServerTable, serverCellLiteral, serverColumnType, serverColumnTypes, splitServerSql } from '../../common/sqlDialect.js';

suite('CI-316 SQL of the database servers', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('names and values are quoted as the server reads them', () => {
		assert.strictEqual(quoteServerTable('sales.my "t"', 'postgres'), '"sales"."my ""t"""');
		assert.strictEqual(quoteServerTable('a`b', 'mysql'), '`a``b`');
		assert.strictEqual(serverCellLiteral('O\'Neil \\', 'text', 'postgres'), '\'O\'\'Neil \\\'');
		assert.strictEqual(serverCellLiteral('O\'Neil \\', 'text', 'mysql'), '\'O\'\'Neil \\\\\'');
		// no digit of a large number is lost, text in a number column is never SQL
		assert.strictEqual(serverCellLiteral('9007199254740993', 'bigint', 'postgres'), '9007199254740993');
		assert.strictEqual(serverCellLiteral('1; DROP TABLE t', 'bigint', 'mysql'), '\'1; DROP TABLE t\'');
		assert.strictEqual(serverCellLiteral('', 'integer', 'postgres'), 'NULL');
		assert.strictEqual(serverCellLiteral('yes', 'boolean', 'postgres'), 'TRUE');
		assert.strictEqual(serverCellLiteral('yes', 'BOOLEAN', 'mariadb'), '1');
	});

	test('column types are written as the database writes them', () => {
		assert.deepStrictEqual(['INTEGER', 'DATETIME', 'varchar(40)', 'timestamptz', 'int4'].map(t => serverColumnType(t, 'postgres')), ['bigint', 'timestamp without time zone', 'character varying(40)', 'timestamp with time zone', 'integer']);
		assert.deepStrictEqual(['INTEGER', 'BOOLEAN', 'varchar(40)', 'int unsigned', 'enum(\'A\',\'b\')'].map(t => serverColumnType(t, 'mysql')), ['bigint', 'tinyint(1)', 'varchar(40)', 'int unsigned', 'enum(\'A\',\'b\')']);
	});

	test('a script is split only at real ends of statements', () => {
		assert.deepStrictEqual(splitServerSql('SELECT \';\'; -- a; b\nSELECT 2 /* ; */;;', 'postgres'), ['SELECT \';\'', '-- a; b\nSELECT 2 /* ; */']);
		assert.deepStrictEqual(splitServerSql('DO $x$ BEGIN; END $x$; SELECT 1', 'postgres'), ['DO $x$ BEGIN; END $x$', 'SELECT 1']);
		assert.deepStrictEqual(splitServerSql('SELECT \'a\\\';b\'; SELECT `;` # x;y', 'mysql'), ['SELECT \'a\\\';b\'', 'SELECT `;` # x;y']);
		assert.deepStrictEqual(splitServerSql(' ; -- only a note', 'mysql'), []);
	});

	test('what changes the database is never taken for a read', () => {
		const pg = (sql: string) => classifyServerSql(sql, 'postgres');
		assert.deepStrictEqual(['SELECT 1', '(SELECT 1)', '-- x\nWITH a AS (SELECT 1) SELECT * FROM a', 'SELECT * FROM t FOR UPDATE', 'SELECT \'DELETE FROM t\'', 'EXPLAIN DELETE FROM t', 'SHOW search_path'].map(pg), Array(7).fill('read'));
		assert.deepStrictEqual(['WITH a AS (DELETE FROM t RETURNING *) SELECT * FROM a', 'SELECT * INTO n FROM t', 'EXPLAIN ANALYZE DELETE FROM t', 'CALL p()', 'SET x = 1'].map(pg), Array(5).fill('write'));
		assert.deepStrictEqual(['drop table t', 'TRUNCATE t', '/* c */ ALTER TABLE t ADD x int'].map(pg), Array(3).fill('ddl'));
		assert.strictEqual(classifyServerSql('/*!50000 DELETE FROM t */', 'mysql'), 'write');
	});

	test('Oracle: types, values, scripts', () => {
		assert.deepStrictEqual(['INTEGER', 'TEXT', 'BOOLEAN', 'DATETIME', 'bigint', 'VARCHAR2(40 BYTE)', 'varchar2 ( 40 CHAR )', 'NUMBER(19,0)', 'number(10, 2)', 'numeric(8,3)', 'timestamp', 'TIMESTAMP(3) WITH TIME ZONE'].map(t => serverColumnType(t, 'oracle')),
			['number(19)', 'varchar2(4000)', 'number(1)', 'timestamp(6)', 'number(19)', 'varchar2(40)', 'varchar2(40 char)', 'number(19)', 'number(10,2)', 'number(8,3)', 'timestamp(6)', 'timestamp(3) with time zone']);
		for (const t of serverColumnTypes('oracle')) {
			assert.strictEqual(serverColumnType(t, 'oracle'), t, 'an offered type is written as it is read back');
		}
		const lit = (v: unknown, t: string) => serverCellLiteral(v, t, 'oracle');
		assert.strictEqual(lit('O\'Neil \\', 'varchar2(40)'), '\'O\'\'Neil \\\'');
		assert.strictEqual(lit('9007199254740993', 'number(19)'), '9007199254740993');
		assert.strictEqual(lit('yes', 'BOOLEAN'), '1');
		assert.strictEqual(lit('2026-01-02', 'date'), 'TO_DATE(\'2026-01-02 00:00:00\', \'YYYY-MM-DD HH24:MI:SS\')');
		assert.strictEqual(lit('2026-01-02T03:04:05.120Z', 'timestamp(6)'), 'TO_TIMESTAMP(\'2026-01-02 03:04:05.120\', \'YYYY-MM-DD HH24:MI:SS.FF\')');
		assert.strictEqual(lit('2026-01-02 03:04 +0530', 'timestamp(6) with time zone'), 'TO_TIMESTAMP_TZ(\'2026-01-02 03:04:00 +05:30\', \'YYYY-MM-DD HH24:MI:SS.FF TZH:TZM\')');
		assert.ok(/^TO_TIMESTAMP_TZ\('2026-01-02 03:04:00 [+-]\d\d:\d\d'/.test(lit('2026-01-02 03:04', 'timestamp(6) with time zone')));
		// what the column can not hold is refused by the server, not dropped here
		assert.ok(lit('2026-01-02 03:04:05.5', 'date').includes('05.5') && lit('2026-01-02 03:04:05 +02:00', 'timestamp(6)').includes('+02:00'));
		const long = lit(`${'a'.repeat(999)}\u{1F600}'${'b'.repeat(1500)}`, 'clob');
		assert.strictEqual(long.split(' || ').length, 3);
		assert.ok(long.includes('TO_CLOB(\'\u{1F600}\'\'b'), 'no character is cut in two');

		assert.deepStrictEqual(splitServerSql('SELECT q\'[it\'s; ]\' FROM dual; SELECT 2 FROM dual;', 'oracle'), ['SELECT q\'[it\'s; ]\' FROM dual', 'SELECT 2 FROM dual']);
		assert.deepStrictEqual(splitServerSql('INSERT INTO t VALUES (1);\nBEGIN\n  x := 4 / 2;\nEND;\n/\nSELECT 1 FROM dual\n/\n', 'oracle'), ['INSERT INTO t VALUES (1)', 'BEGIN\n  x := 4 / 2;\nEND;', 'SELECT 1 FROM dual']);
		assert.deepStrictEqual(splitServerSql('create or replace trigger r before insert on t begin null; end;', 'oracle').length, 1);
		assert.deepStrictEqual(['SELECT 1 FROM dual', 'WITH a AS (SELECT 1 x FROM dual) SELECT * FROM a'].map(q => classifyServerSql(q, 'oracle')), ['read', 'read']);
		assert.deepStrictEqual(['BEGIN DELETE FROM t; END;', 'MERGE INTO t USING dual ON (1=1) WHEN MATCHED THEN UPDATE SET a=1', 'EXPLAIN PLAN FOR SELECT 1 FROM dual', 'SELECT q\'!\'!\' FROM dual; DELETE FROM t'].map(q => classifyServerSql(q, 'oracle')), Array(4).fill('write'));
		assert.deepStrictEqual(['GRANT SELECT ON t TO bob', 'COMMENT ON TABLE t IS \'x\'', 'drop table t'].map(q => classifyServerSql(q, 'oracle')), Array(3).fill('ddl'));
	});
});
