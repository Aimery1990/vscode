/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { X509Certificate } from 'crypto';
import { createRequire } from 'module';
import * as net from 'net';
import * as tls from 'tls';
import type { OracleConnection, OracleExecuteOptions, OracleMetaData, OracleResult } from 'oracledb';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { parseDatabaseAddress } from '../../common/databaseAddress.js';
import { describeDatabaseError } from '../../node/databaseErrors.js';
import { DatabasesNodeService } from '../../node/databasesNodeService.js';
import { connectTcp, openOracleRelay } from '../../node/oracleRelay.js';
import { openOracleSession, oracleConnectText, oracleSession } from '../../node/oracleSession.js';
import { keepOracleMoments, oracleCell, OracleMoment, oracleMomentText, oracleTrust } from '../../node/oracleValues.js';

interface IAnswer {
	readonly columns?: readonly OracleMetaData[];
	readonly rows?: unknown[][];
	readonly changed?: number;
}

/** There is no Oracle server here: only what this side makes of the driver, and what the driver is told, is tested. */
suite('CI-316 Oracle connection (without a server)', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function listen(server: net.Server): Promise<number> {
		store.add({ dispose: () => server.close() });
		await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
		return (server.address() as net.AddressInfo).port;
	}

	/** A connection of the driver that answers from a list. */
	function fake(answer: (sql: string) => IAnswer): { readonly connection: OracleConnection; readonly seen: string[] } {
		const seen: string[] = [];
		const connection: OracleConnection = {
			oracleServerVersionString: '19.3.0.0.0',
			async execute(sql: string, binds: readonly (string | null)[], options: OracleExecuteOptions): Promise<OracleResult> {
				seen.push(`${sql}${binds.length ? ` ${JSON.stringify(binds)}` : ''}${options.autoCommit ? ' +commit' : ''}`);
				const a = /CURRENT_SCHEMA/.test(sql) ? { columns: [{ name: 'S' }], rows: [['ANN']] } : answer(sql);
				if (!a.columns) {
					return { rowsAffected: a.changed };
				}
				const rows = [...a.rows ?? []];
				return { resultSet: { metaData: a.columns, getRows: async n => rows.splice(0, n), close: async () => { } } };
			},
			async commit() { seen.push('commit'); },
			async rollback() { seen.push('rollback'); },
			async breakExecution() { seen.push('break'); },
			async close() { seen.push('close'); }
		};
		return { connection, seen };
	}

	const open = (connection: OracleConnection, maxRows?: number) => {
		const ended = new Promise<never>(() => { });
		return oracleSession(connection, { maxRows, exactCountRows: undefined }, { ended, destroy: () => { }, fetchAsText: [], text: undefined, arrays: 1, stop: async () => { } });
	};

	test('dates and times keep every digit and their zone', () => {
		const at = (...b: number[]) => oracleMomentText(Buffer.from(b));
		const day = [120, 126, 3, 29, 3, 31, 1];
		// 02:30 on the day the clocks change in Europe: a time a JavaScript Date can not hold there
		assert.strictEqual(at(...day), '2026-03-29 02:30:00');
		const micro = [...day, 0x07, 0x5b, 0xca, 0x00];
		assert.strictEqual(at(...micro), '2026-03-29 02:30:00.123456');
		assert.strictEqual(at(...micro, 25, 90), '2026-03-29 08:00:00.123456 +05:30');
		assert.strictEqual(at(...micro, 14, 30), '2026-03-28 20:00:00.123456 -06:30');
		assert.strictEqual(at(...micro, 0x80 | 5, 9), '2026-03-29 02:30:00.123456 +00:00');
		assert.strictEqual(oracleMomentText(Buffer.from(day), { dbTzOffset: -210 }), '2026-03-29 02:30:00 -03:30');
		assert.strictEqual(oracleMomentText(Buffer.from(day), { dbTzOffset: null, dbTzRegion: 'Europe/Berlin' }), '2026-03-29 02:30:00 Europe/Berlin');
	});

	test('the driver itself gives them so', () => {
		keepOracleMoments();
		const { BaseBuffer }: { readonly BaseBuffer: new (bytes: Buffer, zone: object) => { readOracleDate(local: boolean, dbTz: boolean): unknown } } = createRequire(import.meta.url)('oracledb/lib/impl/datahandlers/buffer.js');
		const bytes = Buffer.from([11, 120, 126, 3, 29, 3, 31, 1, 0x07, 0x5b, 0xca, 0x00]);
		assert.strictEqual(String(new BaseBuffer(bytes, {}).readOracleDate(true, false)), '2026-03-29 02:30:00.123456');
		assert.strictEqual(String(new BaseBuffer(bytes, { dbTzOffset: 60 }).readOracleDate(false, true)), '2026-03-29 02:30:00.123456 +01:00');
	});

	test('cells: exact numbers, JSON, intervals; binary data only by its size', () => {
		const cell = (value: unknown, dbTypeName: string, more: object = {}) => oracleCell(value, { name: 'C', dbTypeName, ...more });
		assert.strictEqual(cell('12345678901234567890.123456789', 'NUMBER'), '12345678901234567890.123456789');
		assert.strictEqual(cell('9007199254740993', 'NUMBER', { precision: 19, scale: 0 }), '9007199254740993');
		assert.deepStrictEqual(['.1', '-.25', '0', '10.5'].map(v => cell(v, 'NUMBER')), ['0.1', '-0.25', '0', '10.5']);
		assert.strictEqual(cell('.txt', 'VARCHAR2'), '.txt');
		assert.strictEqual(cell('42', 'NUMBER', { precision: 19, scale: 0 }), 42);
		assert.strictEqual(cell(Math.fround(0.1), 'BINARY_FLOAT'), 0.1);
		assert.strictEqual(cell({ a: [1], at: new OracleMoment('2026-01-02 00:00:00') }, 'JSON'), '{"a":[1],"at":"2026-01-02 00:00:00"}');
		assert.strictEqual(cell({ days: -3, hours: -4, minutes: 0, seconds: -5, fseconds: -500000000 }, 'INTERVAL DAY TO SECOND'), '-03 04:00:05.5');
		assert.strictEqual(cell({ years: 2, months: 3 }, 'INTERVAL YEAR TO MONTH'), '+02-03');
		assert.strictEqual(cell(Buffer.alloc(16), 'RAW'), '(binary, 16 bytes)');
		assert.strictEqual(cell({ length: 2048 }, 'BLOB'), '(binary, 2,048 bytes)');
		assert.strictEqual(cell(null, 'CLOB'), null);
	});

	test('a read is read-only at the server, a single change is kept, a transaction only at its end', async () => {
		const { connection, seen } = fake(sql => /^SELECT/.test(sql) ? { columns: [{ name: 'A', dbTypeName: 'VARCHAR2' }], rows: [['x']] } : { changed: 1 });
		const s = await open(connection);
		assert.ok(/^ALTER SESSION SET NLS_DATE_FORMAT/.test(seen[0]), seen[0]);
		seen.length = 0;
		await s.begin(true);
		assert.deepStrictEqual((await s.execute({ sql: 'SELECT a FROM t' })).rows?.rows, [{ A: 'x' }]);
		await s.rollback();
		assert.deepStrictEqual(seen.splice(0), ['rollback', 'SET TRANSACTION READ ONLY', 'SELECT a FROM t', 'rollback']);
		assert.strictEqual((await s.execute({ sql: 'DELETE FROM t WHERE a = :1', params: ['1'] })).changed, 1);
		await s.begin(false);
		await s.execute({ sql: 'DELETE FROM t' });
		await s.commit();
		assert.deepStrictEqual(seen, ['DELETE FROM t WHERE a = :1 ["1"] +commit', 'rollback', 'DELETE FROM t', 'commit']);
	});

	test('a table that was made a moment ago: a read-only statement is tried again, a change never', async () => {
		let left = 2;
		const { connection, seen } = fake(sql => {
			if (/NEW_TABLE/.test(sql) && left-- > 0) {
				throw Object.assign(new Error('ORA-01466: unable to read data - table definition has changed'), { code: 'ORA-01466' });
			}
			return { columns: [{ name: 'A', dbTypeName: 'VARCHAR2' }], rows: [['x']] };
		});
		const session = await open(connection);
		await session.begin(true);
		seen.length = 0;
		assert.deepStrictEqual((await session.execute({ sql: 'SELECT A FROM NEW_TABLE' })).rows?.rows, [{ A: 'x' }]);
		const again = ['SELECT A FROM NEW_TABLE', 'rollback', 'SET TRANSACTION READ ONLY'];
		assert.deepStrictEqual(seen, [...again, ...again, again[0]]);
		await session.rollback();
		await session.begin(false);
		left = 1;
		seen.length = 0;
		await assert.rejects(session.execute({ sql: 'DELETE FROM NEW_TABLE' }), /ORA-01466/);
		assert.deepStrictEqual(seen, ['DELETE FROM NEW_TABLE']);
	});

	test('a result that is too large is an error, never cut', async () => {
		const { connection } = fake(() => ({ columns: [{ name: 'A' }], rows: Array.from({ length: 2500 }, () => ['x']) }));
		assert.strictEqual((await (await open(connection, 2500)).execute({ sql: 'SELECT 1' })).rows?.rows.length, 2500);
		await assert.rejects(async () => (await open(connection, 2499)).execute({ sql: 'SELECT 1' }), /more than 2,499 rows/);
	});

	test('the columns of a table as Oracle writes them', async () => {
		const c = (name: string, type: string, more: { bytes?: number; chars?: number; unit?: string; precision?: number; scale?: number; identity?: string; computed?: string; dflt?: string } = {}) =>
			[name, type, more.bytes ?? 22, more.chars ?? 0, more.unit ?? null, more.precision ?? null, more.scale ?? null, 'Y', more.computed ?? 'NO', more.identity ?? 'NO', more.dflt ?? null];
		const { connection } = fake(sql => {
			const rows = /all_tab_cols/.test(sql) ? [c('ID', 'NUMBER', { precision: 19, scale: 0, identity: 'YES', dflt: '"ANN"."ISEQ$$_1".nextval' }), c('N', 'NUMBER'), c('I', 'NUMBER', { scale: 0 }), c('P', 'NUMBER', { precision: 10, scale: 2, dflt: '0 ' }),
			c('B', 'VARCHAR2', { bytes: 40, chars: 40, unit: 'B' }), c('C', 'VARCHAR2', { bytes: 160, chars: 40, unit: 'C' }), c('T', 'TIMESTAMP(6) WITH TIME ZONE'), c('V', 'DATE', { computed: 'YES', dflt: 'SYSDATE' })]
				: /all_constraints/.test(sql) ? [['ID']] : /identity_cols/.test(sql) ? [['ID']] : /COUNT/.test(sql) ? [['3']] : [['ANN', 'ORDERS', '0', '0']];
			return { columns: Array.from({ length: 11 }, (_, i) => ({ name: `C${i}` })), rows };
		});
		const info = await (await open(connection)).describe('orders');
		assert.deepStrictEqual([info.name, info.kind, info.rowCount, info.keyColumns], ['ORDERS', 'table', 3, ['ID']]);
		assert.deepStrictEqual(info.columns.map(x => x.dataType), ['number(19)', 'number', 'number(38)', 'number(10,2)', 'varchar2(40)', 'varchar2(40 char)', 'timestamp(6) with time zone', 'date']);
		assert.deepStrictEqual(info.columns.filter(x => x.generated).map(x => x.name), ['ID', 'V']);
		assert.deepStrictEqual([info.columns[0].autoValue, info.columns[0].defaultValue, info.columns[3].defaultValue], [true, '', '0']);
	});

	test('the connection goes through this program: the original network error is shown, nothing hangs', async () => {
		const closed = net.createServer();
		const port = await listen(closed);
		await new Promise(done => closed.close(done));
		const service = store.add(new DatabasesNodeService({ connectTimeoutMs: 400 }));
		const refused = await service.run({ id: '1', address: `oracle://ann@127.0.0.1:${port}/shop`, password: 'secret-1', tasks: [] });
		assert.ok(/Nothing answers at 127\.0\.0\.1/.test(refused.error ?? '') && /ECONNREFUSED/.test(refused.error ?? ''), refused.error);

		const seen: string[] = [];
		const silent = await listen(net.createServer(c => { c.on('error', () => { }); c.on('data', d => seen.push(d.toString('latin1'))); }));
		const started = Date.now();
		const late = await service.run({ id: '2', address: `oracle://ann@127.0.0.1:${silent}/OLD?sid=true`, password: 'secret-1', tasks: [] });
		assert.ok(/did not answer in time/.test(late.error ?? ''), late.error);
		assert.ok(Date.now() - started < 3000);
		assert.ok(seen.join('').includes('(SID=OLD)') && !seen.join('').includes('secret-1'), seen.join(''));
	});

	test('encrypted: only a server with a certificate that is trusted and has its name gets the connection', async () => {
		const own = oracleTrust('');
		const ca = /-----BEGIN CERTIFICATE[\s\S]*?END CERTIFICATE-----/.exec(own)![0];
		const name = new X509Certificate(ca).subject.replace('CN=', '');
		let got = '';
		const port = await listen(tls.createServer({ key: own, cert: ca }, c => {
			c.on('error', () => { });
			c.on('data', d => { got += d.toString('latin1'); c.end(); });
		}).on('tlsClientError', () => { }));
		const connect = async (host: string, trust: string | undefined) => {
			got = '';
			const address = parseDatabaseAddress(`oracle://ann@${host}/shop?ssl=verify`)!.address;
			const err = await openOracleSession({
				address, password: 'x', ca: trust, connectTimeoutMs: 3000, maxRows: undefined, exactCountRows: undefined, onDestroyer: () => { },
				openStream: async (h = '', p = 0) => { assert.deepStrictEqual([h, p], [host, 1521]); return connectTcp('127.0.0.1', port); }
			}).then(() => undefined, e => e);
			return describeDatabaseError(err, address, 'connect', true).text;
		};
		const reached = await connect(name, ca);
		assert.ok(got.includes('(SERVICE_NAME=shop)') && got.includes('(PROGRAM=AnyAgent)') && /closed the connection/.test(reached), reached);
		for (const [host, trust] of [['other', ca], [name, undefined], [name, /-----BEGIN CERTIFICATE[\s\S]*?END CERTIFICATE-----/.exec(oracleTrust(''))![0]]] as const) {
			const refused = await connect(host, trust);
			assert.ok(/certificate of the server could not be confirmed/.test(refused), refused);
			assert.strictEqual(got, '', 'nothing is sent');
		}
	});

	test('only this session can use the way through this program', async () => {
		const target = await listen(net.createServer(c => { c.on('error', () => { }); c.end('hello'); }));
		const relay = await openOracleRelay(connectTcp);
		store.add({ dispose: () => relay.destroy() });
		const ask = (password: string) => new Promise<string>(done => {
			let got = '';
			const c = net.connect(relay.port, '127.0.0.1');
			c.on('error', () => { });
			c.on('data', d => { got += d.toString('latin1'); });
			c.on('close', () => done(got));
			const text = (t: string) => [t.length, ...Buffer.from(t)];
			const all = Buffer.from([5, 1, 2, 1, ...text(relay.username), ...text(password), 5, 1, 0, 1, 127, 0, 0, 1, target >> 8, target & 0xff]);
			// in two pieces, cut in the middle of the password
			c.write(all.subarray(0, 50));
			setTimeout(() => c.write(all.subarray(50)), 20);
		});
		assert.ok((await ask(relay.password)).endsWith('hello'));
		assert.ok(!(await ask('x'.repeat(relay.password.length))).includes('hello'));
	});

	test('a chosen certificate file is given to the driver in the only form it reads', () => {
		const own = oracleTrust('');
		// the made certificate is a real one for its own key
		assert.doesNotThrow(() => tls.createSecureContext({ cert: own, key: own }));
		const ca = /-----BEGIN CERTIFICATE[\s\S]*?END CERTIFICATE-----/.exec(own)![0];
		const file = `some text\n${ca}\n-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n`;
		const given = oracleTrust(file);
		assert.ok(given.includes(ca) && !given.includes('AAAA'), 'a private key in the file is not used');
		assert.doesNotThrow(() => tls.createSecureContext({ cert: given, key: given, ca: given }));
	});

	test('errors in plain words, with the original', () => {
		const a = parseDatabaseAddress('oracle://ann@db:1521/shop')!.address;
		assert.strictEqual(oracleConnectText(a), '(DESCRIPTION=(ADDRESS=(PROTOCOL=tcp)(HOST=db)(PORT=1521))(CONNECT_DATA=(SERVICE_NAME=shop)))');
		const text = (code: string, message = code) => describeDatabaseError(Object.assign(new Error(message), { code }), a, 'connect', true);
		assert.strictEqual(text('ORA-01017').signInFailed, true);
		assert.ok(/no service name "shop"[\s\S]*Original error: NJS-518/.test(text('NJS-518').text));
		assert.ok(/capitals/.test(text('ORA-00942').text));
		assert.ok(/read-only/.test(text('ORA-01456').text));
	});
});
