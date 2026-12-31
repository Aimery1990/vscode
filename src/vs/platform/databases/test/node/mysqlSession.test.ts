/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type * as net from 'net';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { DatabasesNodeService } from '../../node/databasesNodeService.js';

/** The server side of the driver, as far as it is used here. */
interface IServerConnection {
	/** The number of the next packet; every query starts a new count. */
	sequenceId: number;
	readonly stream: { destroy(): void };
	on(event: 'query', listener: (sql: string) => void): void;
	on(event: 'error', listener: () => void): void;
	serverHandshake(options: object): void;
	writeTextResult(rows: readonly object[], columns: readonly object[]): void;
	writeOk(result: object): void;
}

suite('CI-316 MySQL / MariaDB connection', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** A server that signs everybody in; its connection breaks at a `SELECT SLEEP`. */
	async function server(): Promise<{ readonly port: number; readonly seen: string[] }> {
		const mysql = await import('mysql2') as unknown as { createServer(listener: (c: IServerConnection) => void): { listen(port: number, host: string, done: () => void): void; close(): void; readonly _server: net.Server } };
		const seen: string[] = [];
		const s = mysql.createServer(c => {
			seen.push('connected');
			c.on('error', () => { });
			c.serverHandshake({ protocolVersion: 10, serverVersion: '8.4.0', connectionId: 1, statusFlags: 2, characterSet: 45, capabilityFlags: 0xffffff & ~0x800, authCallback: (_: unknown, done: (err: null, mysqlError: null) => void) => { done(null, null); c.sequenceId = 0; } });
			c.on('query', sql => {
				seen.push(sql);
				c.sequenceId = 1;
				if (/SLEEP/.test(sql)) {
					c.stream.destroy();
				} else if (/VERSION/.test(sql)) {
					const names = ['v', 'm', 'd'];
					c.writeTextResult([{ v: '8.4.0', m: '', d: 'shop' }], names.map(name => ({ catalog: 'def', schema: '', table: '', orgTable: '', name, orgName: name, characterSet: 45, columnLength: 80, columnType: 253, flags: 0, decimals: 0 })));
				} else {
					c.writeOk({ affectedRows: 0 });
				}
				c.sequenceId = 0;
			});
		});
		store.add({ dispose: () => s.close() });
		await new Promise<void>(done => s.listen(0, '127.0.0.1', done));
		return { port: (s._server.address() as net.AddressInfo).port, seen };
	}

	for (const kind of ['mysql', 'mariadb']) {
		test(`${kind}: a connection that breaks during a statement ends it at once, not at its time limit`, async () => {
			const s = await server();
			const service = store.add(new DatabasesNodeService({ statementTimeoutMs: 1500 }));
			const started = Date.now();
			const r = await service.run({ id: '1', address: `${kind}://ann@127.0.0.1:${s.port}/shop`, password: 'x', tasks: [{ type: 'statements', mode: 'readOnly', statements: [{ sql: 'SELECT SLEEP(20)' }] }] });
			assert.strictEqual(r.ok, false);
			assert.ok(s.seen.includes('SELECT SLEEP(20)'), s.seen.join());
			assert.ok(!/did not answer within/.test(r.error ?? ''), r.error);
			assert.ok(Date.now() - started < 1400, `took ${Date.now() - started} ms: ${r.error}`);
		});

		test(`${kind}: a certificate is not compared with another name when the host is an IP address`, async () => {
			const s = await server();
			const service = store.add(new DatabasesNodeService());
			const r = await service.run({ id: '1', address: `${kind}://ann@127.0.0.1:${s.port}/shop?ssl=verify`, password: 'x', tasks: [] });
			assert.strictEqual(r.ok, false);
			assert.ok(/can only be checked when the host is a name, not the IP address 127\.0\.0\.1/.test(r.error ?? ''), r.error);
			assert.deepStrictEqual(s.seen, [], 'nothing is sent to the server');
		});
	}
});
