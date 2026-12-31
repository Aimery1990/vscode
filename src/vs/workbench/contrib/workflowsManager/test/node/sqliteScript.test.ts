/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spawnSync } from 'child_process';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { SQLITE_SCRIPT_PYTHON } from '../../common/sqliteScript.js';

interface IOutcome {
	readonly statements: string[];
	readonly several: boolean;
	readonly error?: string;
	readonly rolledBack: boolean;
	/** The rows of `t` afterwards, and the names of all tables, read over a connection of its own. */
	readonly rows: number[];
	readonly tables: string[];
}

/** Runs `sql` the way the SQLite runner does, with the real Python and SQLite, on a new database with `t` = 1, 2. */
function run(sql: string): IOutcome {
	const python = [
		'import json, os, re, sqlite3, sys, tempfile',
		...SQLITE_SCRIPT_PYTHON,
		'with tempfile.TemporaryDirectory() as d:',
		'    db = os.path.join(d, "t.db")',
		'    c = sqlite3.connect(db); c.executescript("CREATE TABLE t (id INTEGER PRIMARY KEY); INSERT INTO t VALUES (1), (2);"); c.close()',
		'    conn = sqlite3.connect(db); cur = conn.cursor(); res = {}; error = None',
		'    script = SqliteScript(conn, sys.stdin.read(), res)',
		'    try:',
		'        for i, st in enumerate(script.statements):',
		'            script.run(i, lambda: cur.execute(st).fetchall())',
		'        conn.commit()',
		'    except Exception as ex:',
		'        error = str(ex)',
		'    look = sqlite3.connect(db)',
		'    print(json.dumps({"statements": script.statements, "several": script.several, "error": error, "rolledBack": bool(res.get("rolledBack")),',
		'        "rows": [r[0] for r in look.execute("SELECT id FROM t ORDER BY id")], "tables": [r[0] for r in look.execute("SELECT name FROM sqlite_master WHERE type=\'table\' ORDER BY name")]}))',
		'    look.close(); conn.close()'
	].join('\n');
	const out = spawnSync('python3', ['-c', python], { input: sql, encoding: 'utf8', timeout: 20000 });
	assert.strictEqual(out.status, 0, out.stderr);
	return JSON.parse(out.stdout);
}

suite('CI-319 several SQL statements in one SQLite card', function () {
	ensureNoDisposablesAreLeakedInTestSuite();

	suiteSetup(function () {
		if (spawnSync('python3', ['-c', 'import sqlite3']).status !== 0) {
			this.skip();
		}
	});

	test('on one line or on several: run in order', () => {
		for (const between of [' ', '\n', '']) {
			const r = run(`INSERT INTO t VALUES (3);${between}DELETE FROM t WHERE id = 1;${between}UPDATE t SET id = 9 WHERE id = 3`);
			assert.deepStrictEqual([r.error, r.statements.length, r.rows], [null, 3, [2, 9]]);
		}
	});

	test('one fails: all are undone, also a new table; which one, and the original error', () => {
		const r = run('CREATE TABLE made (a); INSERT INTO t VALUES (3); INSERT INTO nowhere VALUES (1); DELETE FROM t');
		assert.deepStrictEqual([r.rows, r.tables, r.rolledBack], [[1, 2], ['t'], true]);
		assert.strictEqual(r.error, 'Statement 3 of 4 failed. All statements were undone, so the database is unchanged.\nStatement 3: INSERT INTO nowhere VALUES (1);\nOriginal error: no such table: nowhere');
	});

	test('a ";" in quotes, comments and a trigger does not end a statement', () => {
		const trigger = 'CREATE TRIGGER g AFTER INSERT ON t BEGIN DELETE FROM t WHERE id = 1; DELETE FROM t WHERE id = 2; END;';
		const r = run(`SELECT 'a;b', "id;" FROM t; /* one; two */ ${trigger} -- x; y\nINSERT INTO t VALUES (3);; -- the end;`);
		assert.deepStrictEqual([r.error, r.statements.length, r.rows], [null, 3, [3]]);
		assert.ok(r.statements[1].endsWith(trigger));
	});

	test('one statement is left alone', () => {
		for (const sql of ['DELETE FROM t WHERE id = 1', 'DELETE FROM t WHERE id = 1;', '-- why;\nDELETE FROM t WHERE id = 1; -- done;']) {
			const r = run(sql);
			assert.deepStrictEqual([r.error, r.several, r.rows], [null, false, [2]]);
		}
		assert.strictEqual(run('DELETE FROM nowhere').error, 'no such table: nowhere');
	});

	test('PRAGMA before and VACUUM after the others run outside the transaction', () => {
		const strict = 'PRAGMA foreign_keys = ON; CREATE TABLE child (t_id REFERENCES t(id)); INSERT INTO child VALUES (77);';
		assert.deepStrictEqual([run(strict).tables, /Statement 3 of 3 failed.*FOREIGN KEY/s.test(run(strict).error ?? '')], [['t'], true]);
		assert.deepStrictEqual([run('DELETE FROM t WHERE id = 1; VACUUM;').error, run('DELETE FROM t WHERE id = 1; VACUUM;').rows], [null, [2]]);
		const after = run('DELETE FROM t WHERE id = 1; ATTACH \'/no/such/folder/x.db\' AS x;');
		assert.deepStrictEqual([after.rows, after.rolledBack, /The statements before it are saved/.test(after.error ?? '')], [[2], false, true]);
	});

	test('an error found only when saving undoes all as well', () => {
		const r = run('PRAGMA foreign_keys = ON; CREATE TABLE child (t_id REFERENCES t(id) DEFERRABLE INITIALLY DEFERRED); INSERT INTO child VALUES (77);');
		assert.deepStrictEqual([r.tables, r.rolledBack], [['t'], true]);
		assert.ok(/^The statements could not be saved\. .*unchanged\.\nOriginal error: FOREIGN KEY/.test(r.error ?? ''), r.error);
	});

	test('a script with its own transactions keeps them', () => {
		assert.deepStrictEqual(run('BEGIN; INSERT INTO t VALUES (3); COMMIT;').rows, [1, 2, 3]);
		const r = run('BEGIN; INSERT INTO t VALUES (3); COMMIT; BEGIN; INSERT INTO t VALUES (4); INSERT INTO nowhere VALUES (1); COMMIT;');
		assert.deepStrictEqual([r.rows, r.rolledBack, /Statement 6 of 7 failed.*its own BEGIN/.test(r.error ?? '')], [[1, 2, 3], false, true]);
	});
});
