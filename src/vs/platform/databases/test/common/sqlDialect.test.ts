/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { classifyServerSql, quoteServerTable, serverCellLiteral, serverColumnType, splitServerSql } from '../../common/sqlDialect.js';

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
});
