/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { databaseAddressProblem, databaseKindOf, databasePasswordKey, formatDatabaseAddress, IDatabaseAddress, isNetworkAddress, isServerDatabase, isWeakerSsl, parseDatabaseAddress, safeDatabaseTarget, withoutPassword } from '../../common/databaseAddress.js';

suite('CI-316 database address', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const parse = (text: string) => parseDatabaseAddress(text)!;

	test('a file path is SQLite, a server address never is a file name', () => {
		for (const path of ['', 'data/shop.sqlite', '/tmp/a.db', 'C:\\data\\a.db', 'file:///tmp/a.db', ':memory:']) {
			assert.deepStrictEqual([databaseKindOf(path), isServerDatabase(path), isNetworkAddress(path), safeDatabaseTarget(path)], ['sqlite', false, false, path], path);
		}
		assert.deepStrictEqual(['postgres://h/d', 'postgresql://h/d', 'jdbc:postgresql://h/d', 'mysql://h/d', 'JDBC:MySQL://h/d', 'mariadb://h/d'].map(databaseKindOf), ['postgres', 'postgres', 'postgres', 'mysql', 'mysql', 'mariadb']);
		// a server of a kind that is not known: not connected to, but not a file either
		assert.deepStrictEqual([isServerDatabase('oracle://h/d'), isNetworkAddress('oracle://h/d')], [false, true]);
	});

	test('the password is returned apart, wherever it was', () => {
		for (const text of ['postgres://ann:s3cret%21@h:5433/shop', 'postgres://ann@h:5433/shop?password=s3cret%21', 'postgres://h:5433/shop?user=ann&pwd=s3cret%21']) {
			const p = parse(text);
			assert.strictEqual(p.password, 's3cret!', text);
			assert.strictEqual(formatDatabaseAddress(p.address), 'postgres://ann@h:5433/shop', text);
			assert.strictEqual(safeDatabaseTarget(text), 'postgres://ann@h:5433/shop', text);
		}
	});

	test('a password pasted with special characters not encoded', () => {
		for (const password of ['a@b', 'a/b', 'a?b', 'a#b', 'p@ss/w?rd#1', 'a:b']) {
			const p = parse(`mysql://ann:${password}@db.example.com:3307/shop`);
			assert.deepStrictEqual([p.password, p.address.user, p.address.host, p.address.port, p.address.database], [password, 'ann', 'db.example.com', 3307, 'shop'], password);
		}
	});

	test('port, SSL, certificate file and settings that are not used', () => {
		assert.strictEqual(parse('mysql://ann@h/shop').address.port, 3306);
		assert.deepStrictEqual(['sslmode=disable', 'sslmode=require', 'sslmode=verify-full', 'ssl=true', 'ssl=true&sslmode=verify-ca', 'useSSL=false'].map(q => parse(`postgres://ann@h/shop?${q}`).address.ssl), ['off', 'on', 'verify', 'on', 'verify', 'off']);
		const p = parse('postgres://ann@h/shop?sslmode=verify-full&sslrootcert=/c/ca%20x.pem&options=token123');
		assert.strictEqual(p.address.caFile, '/c/ca x.pem');
		assert.deepStrictEqual(p.ignored, ['options']);
		assert.ok(isWeakerSsl('off', 'on') && isWeakerSsl('on', 'verify') && !isWeakerSsl('verify', 'on'));
	});

	test('an address reads back as it was written', () => {
		const addresses: IDatabaseAddress[] = [
			{ kind: 'postgres', host: 'h', port: 5432, database: 'shop', user: 'ann', ssl: 'off' },
			{ kind: 'mysql', host: '::1', port: 3307, database: '销售 1/2', user: 'a@b:c', ssl: 'verify', caFile: '/c/a&b=c.pem' },
			{ kind: 'mariadb', host: 'h', port: 3306, database: '', user: '', ssl: 'on' }
		];
		for (const a of addresses) {
			assert.deepStrictEqual(parse(formatDatabaseAddress(a)), { address: a, ignored: [] });
		}
	});

	test('a password belongs to one server, port, database and user', () => {
		const key = (text: string) => databasePasswordKey(parse(text).address);
		const own = key('postgres://ann@h:5432/shop');
		assert.strictEqual(key('postgresql://ann@H/shop?ssl=on'), own);
		for (const other of ['postgres://bob@h:5432/shop', 'postgres://ann@h2:5432/shop', 'postgres://ann@h:5433/shop', 'postgres://ann@h:5432/shop2', 'mysql://ann@h:5432/shop']) {
			assert.notStrictEqual(key(other), own, other);
		}
	});

	test('what is missing is said', () => {
		assert.strictEqual(databaseAddressProblem(parse('postgres://h').address), 'Fill in User, Database first.');
		assert.strictEqual(databaseAddressProblem(parse('mysql://ann@h').address), undefined);
	});

	test('an error text never shows the password, plain or encoded', () => {
		const out = withoutPassword('bad p@ss/1 and p%40ss%2F1 at postgres://ann:p@ss/1@h/d', 'p@ss/1');
		assert.ok(!out.includes('ss/1') && !out.includes('ss%2F1'), out);
		assert.strictEqual(withoutPassword('abc: password "ab" refused', 'ab'), 'abc: password "••••" refused');
	});
});
