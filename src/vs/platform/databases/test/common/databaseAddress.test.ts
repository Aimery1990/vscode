/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { databaseAddressProblem, databaseKindOf, databasePasswordKey, describeDatabaseAddress, formatDatabaseAddress, formatSshServer, IDatabaseAddress, isNetworkAddress, isServerDatabase, isWeakerSsl, ISshServer, parseDatabaseAddress, parseSshServer, safeDatabaseTarget, sshHostKeyKey, sshSecretKey, withoutPassword } from '../../common/databaseAddress.js';

suite('CI-316 database address', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const parse = (text: string) => parseDatabaseAddress(text)!;

	test('a file path is SQLite, a server address never is a file name', () => {
		for (const path of ['', 'data/shop.sqlite', '/tmp/a.db', 'C:\\data\\a.db', 'file:///tmp/a.db', ':memory:']) {
			assert.deepStrictEqual([databaseKindOf(path), isServerDatabase(path), isNetworkAddress(path), safeDatabaseTarget(path)], ['sqlite', false, false, path], path);
		}
		assert.deepStrictEqual(['postgres://h/d', 'postgresql://h/d', 'jdbc:postgresql://h/d', 'mysql://h/d', 'JDBC:MySQL://h/d', 'mariadb://h/d'].map(databaseKindOf), ['postgres', 'postgres', 'postgres', 'mysql', 'mysql', 'mariadb']);
		// a server of a kind that is not known: not connected to, but not a file either
		assert.deepStrictEqual([isServerDatabase('mongodb://h/d'), isNetworkAddress('mongodb://h/d')], [false, true]);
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

	const ops: ISshServer = { host: 'bastion.example.com', port: 22, user: 'ops', signIn: 'key', keyFile: '~/.ssh/a b&c' };
	const shop: IDatabaseAddress = { kind: 'postgres', host: 'localhost', port: 5432, database: 'shop', user: 'ann', ssl: 'off' };

	test('an SSH server in the address reads back as it was written, never with a password', () => {
		for (const ssh of [ops, { ...ops, keyFile: undefined, signIn: 'agent' }, { host: '::1', port: 2222, user: 'a@b', signIn: 'password' }] as ISshServer[]) {
			const { keyFile, ...rest } = ssh;
			const clean = keyFile ? ssh : rest;
			assert.deepStrictEqual(parse(formatDatabaseAddress({ ...shop, ssl: 'on', ssh })).address, { ...shop, ssl: 'on', ssh: clean });
			assert.deepStrictEqual(parseSshServer(formatSshServer(ssh)), clean);
		}
		assert.strictEqual(safeDatabaseTarget('postgres://ann@h/shop?ssh=ops:s3cret@bastion'), 'postgres://ann@h:5432/shop?ssh=ops%40bastion%3A22&sshauth=key');
		assert.strictEqual(describeDatabaseAddress({ ...shop, ssh: ops }), 'ann@localhost:5432/shop via ops@bastion.example.com:22');
		assert.strictEqual(parseSshServer(undefined), undefined);
	});

	test('behind another SSH server it is another database server; without one the saved password stays valid', () => {
		assert.strictEqual(databasePasswordKey(shop), 'anyagent.database.password:postgres://ann@localhost:5432/shop');
		const key = (ssh?: ISshServer) => databasePasswordKey({ ...shop, ssh });
		assert.strictEqual(key({ ...ops, user: 'bob', signIn: 'agent' }), key(ops));
		assert.ok(new Set([key(), key(ops), key({ ...ops, host: 'other' }), key({ ...ops, port: 2222 })]).size === 4);
		assert.ok(new Set([ops, { ...ops, host: 'other' }, { ...ops, user: 'bob' }, { ...ops, keyFile: '/k' }, { ...ops, signIn: 'password' as const }].map(sshSecretKey)).size === 5);
		assert.strictEqual(sshHostKeyKey({ ...ops, host: 'Bastion.example.com', user: 'bob' }), sshHostKeyKey(ops));
	});

	test('what is missing of the SSH server is said', () => {
		const problem = (ssh: Partial<ISshServer>) => databaseAddressProblem({ ...shop, ssh: { ...ops, ...ssh } });
		assert.deepStrictEqual([problem({}), problem({ host: '', user: '' }), problem({ keyFile: undefined }), problem({ keyFile: undefined, signIn: 'agent' }), problem({ port: 0 })],
			[undefined, 'Fill in Host, User of the SSH server first.', 'Fill in Key file of the SSH server first.', undefined, 'The port of the SSH server must be a number from 1 to 65535.']);
		// switched on with nothing filled in: still a tunnel, never a direct connection
		assert.ok(parse(formatDatabaseAddress({ ...shop, ssh: { host: '', port: 22, user: '', signIn: 'key' } })).address.ssh);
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

	test('Oracle: a service name or a SID, also as Oracle\'s tools write it; never with its password', () => {
		const form = (text: string) => { const p = parseDatabaseAddress(text); return p && [formatDatabaseAddress(p.address), p.password]; };
		assert.deepStrictEqual(form('oracle://ann:p%40ss@db.example.com/shop'), ['oracle://ann@db.example.com:1521/shop', 'p@ss']);
		assert.deepStrictEqual(form('jdbc:oracle:thin:@//db:1522/shop.example.com'), ['oracle://db:1522/shop.example.com', undefined]);
		assert.deepStrictEqual(form('jdbc:oracle:thin:ann/p/w@db:1521:ORCL'), ['oracle://ann@db:1521/ORCL?sid=true', 'p/w']);
		assert.deepStrictEqual(form('jdbc:oracle:thin:@tcps://db:2484/shop'), ['oracle://db:2484/shop?ssl=verify', undefined]);
		assert.deepStrictEqual(form('oracle://ann@db/shop?ssl=on'), ['oracle://ann@db:1521/shop?ssl=verify', undefined]);
		assert.strictEqual(form('jdbc:oracle:thin:@(DESCRIPTION=(ADDRESS=(HOST=db)))'), undefined);
		assert.ok(isNetworkAddress('jdbc:oracle:thin:@(DESCRIPTION=(ADDRESS=(HOST=db)))'), 'never a file name');
		assert.strictEqual(safeDatabaseTarget('jdbc:oracle:thin:ann/secret@db:1521:ORCL'), 'oracle://ann@db:1521/ORCL?sid=true');
		assert.ok(!withoutPassword('bad: jdbc:oracle:thin:ann/secret@db:1521:ORCL', undefined).includes('secret'));
		const a = parseDatabaseAddress('oracle://ann@db/ORCL')!.address;
		assert.notStrictEqual(databasePasswordKey(a), databasePasswordKey({ ...a, sid: true }));
		assert.strictEqual(databaseAddressProblem({ ...a, database: '' }), 'Fill in Service name first.');
		assert.ok(databaseAddressProblem({ ...a, database: 'x)(SECURITY=(SSL_SERVER_DN_MATCH=no)' }));
	});
});
