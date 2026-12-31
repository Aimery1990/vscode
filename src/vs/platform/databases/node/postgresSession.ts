/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { checkServerIdentity, type PeerCertificate } from 'tls';
import type { Client, QueryArrayConfig, QueryArrayResult } from 'pg';
import { DATABASE_EXACT_COUNT_ROWS, DATABASE_MAX_RESULT_ROWS, IDatabaseColumn, IDatabaseRows, IDatabaseTableInfo } from '../common/databases.js';
import { joinTableName, quoteServerIdent, splitTableName } from '../common/sqlDialect.js';
import { PlainDatabaseError } from './databaseErrors.js';
import { binaryText, exactInteger, IDatabaseSession, IDatabaseSessionOptions, rowObjects, tooManyRowsText, uniqueColumnNames } from './databaseSession.js';

/** The text the server sends -> the value of a cell. Everything not listed stays the text it is (no digit is lost). */
function readCell(oid: number, text: string): unknown {
	switch (oid) {
		case 16: return text === 't';
		case 20: case 21: case 23: case 26: return exactInteger(text);
		case 700: case 701: return Number.isFinite(Number(text)) ? Number(text) : text;
		case 17: return binaryText(text.startsWith('\\x') ? (text.length - 2) / 2 : text.length);
		default: return text;
	}
}

const cellTypes = { getTypeParser: (oid: number) => (text: string) => readCell(oid, text) };

interface IRelation {
	readonly oid: number;
	readonly schema: string;
	readonly table: string;
	readonly view: boolean;
	readonly estimate: number;
}

export async function openPostgresSession(options: IDatabaseSessionOptions): Promise<IDatabaseSession> {
	const { address: a, password } = options;
	const pg = await import('pg');
	const overTunnel = async () => {
		const stream = await options.openStream?.();
		return stream ? { stream: () => stream } : {};
	};
	const connection = {
		host: a.host, port: a.port, database: a.database, user: a.user,
		// a function: the driver must not look for another password (PGPASSWORD, ~/.pgpass) when there is none
		password: () => password ?? '',
		ssl: a.ssl === 'off' ? false : {
			rejectUnauthorized: a.ssl === 'verify', ...(options.ca ? { ca: options.ca } : {}),
			// a tunnel has no host name of its own to compare the certificate with
			...(options.openStream ? { checkServerIdentity: (_: string, cert: PeerCertificate) => checkServerIdentity(a.host, cert) } : {})
		},
		connectionTimeoutMillis: options.connectTimeoutMs,
		application_name: 'AnyAgent',
		types: cellTypes as never
	};
	const client: Client = new pg.Client({ ...connection, ...await overTunnel() });
	const socket = () => (client as unknown as { connection?: { stream?: { destroy?(): void } } }).connection?.stream;
	let lost: Error | undefined;
	client.on('error', err => { lost = err; });
	options.onDestroyer(() => { try { socket()?.destroy?.(); } catch { } });
	await client.connect();

	const ask = async (sql: string, values: unknown[] = []): Promise<unknown[][]> => {
		const config: QueryArrayConfig = { text: sql, values, rowMode: 'array' };
		return (await client.query(config)).rows as unknown[][];
	};
	const [[version, ownSchema]] = await ask(`SELECT current_setting('server_version'), current_schema()`);
	const own = ownSchema === null ? undefined : String(ownSchema);

	const findRelation = async (name: string): Promise<IRelation | undefined> => {
		const { schema, table } = splitTableName(name);
		const wanted: [string | undefined, string][] = [[own, name], ...(schema ? [[schema, table] as [string, string]] : [])];
		for (const fold of [false, true]) {
			for (const [s, t] of wanted) {
				if (s === undefined) {
					continue;
				}
				const eq = (col: string, n: number) => fold ? `lower(${col}) = lower($${n})` : `${col} = $${n}`;
				const rows = await ask(`SELECT c.oid::text, n.nspname::text, c.relname::text, c.relkind IN ('v', 'm'), greatest(c.reltuples, 0)::bigint::text
					FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
					WHERE c.relkind IN ('r', 'p', 'f', 'v', 'm') AND ${eq('n.nspname', 1)} AND ${eq('c.relname', 2)} LIMIT 2`, [s, t]);
				if (rows.length === 1) {
					const r = rows[0];
					return { oid: Number(r[0]), schema: String(r[1]), table: String(r[2]), view: r[3] === true, estimate: Number(r[4]) };
				}
			}
		}
		return undefined;
	};
	const quoted = (r: IRelation) => `${quoteServerIdent(r.schema, 'postgres')}.${quoteServerIdent(r.table, 'postgres')}`;
	const keyColumnsOf = async (oid: number): Promise<{ name: string | undefined; columns: string[] }> => {
		const rows = await ask(`SELECT a.attname::text, con.conname::text
			FROM pg_catalog.pg_index i
			CROSS JOIN LATERAL unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, pos)
			JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
			LEFT JOIN pg_catalog.pg_constraint con ON con.conrelid = i.indrelid AND con.contype = 'p'
			WHERE i.indrelid = $1::oid AND i.indisprimary ORDER BY k.pos`, [oid]);
		return { name: rows[0]?.[1] === null || rows[0]?.[1] === undefined ? undefined : String(rows[0][1]), columns: rows.map(r => String(r[0])) };
	};
	const typeNames = async (oids: readonly { oid: number; mod: number }[]): Promise<string[]> =>
		oids.length === 0 ? [] : (await ask(`SELECT pg_catalog.format_type(t.o, t.m) FROM unnest($1::oid[], $2::int4[]) WITH ORDINALITY AS t(o, m, pos) ORDER BY t.pos`, [oids.map(o => o.oid), oids.map(o => o.mod)])).map(r => String(r[0]));

	/** Reads the rows one by one, so that a query without a LIMIT on a large table can be stopped. */
	const read = (sql: string, params: readonly (string | null | undefined)[] | undefined): Promise<{ result: QueryArrayResult; rows: unknown[][] }> => new Promise((resolve, reject) => {
		const max = options.maxRows ?? DATABASE_MAX_RESULT_ROWS;
		const rows: unknown[][] = [];
		let failed = false;
		// `extended`: the server takes exactly one statement
		const config = { text: sql, values: params?.map(p => p ?? null) ?? [], rowMode: 'array', queryMode: 'extended', types: cellTypes };
		const query = new pg.Query(config as never) as unknown as {
			on(event: 'row', cb: (row: unknown[]) => void): void;
			on(event: 'end', cb: (result: QueryArrayResult) => void): void;
			on(event: 'error', cb: (err: Error) => void): void;
		};
		query.on('row', row => {
			if (failed) {
				return;
			}
			if (rows.length >= max) {
				failed = true;
				reject(new PlainDatabaseError(tooManyRowsText(max)));
				socket()?.destroy?.();
				return;
			}
			rows.push(row);
		});
		query.on('end', result => resolve({ result, rows }));
		query.on('error', err => reject(err));
		client.query(query as never);
	});
	const toRows = async (result: QueryArrayResult, rows: unknown[][]): Promise<IDatabaseRows> => {
		const names = uniqueColumnNames(result.fields.map(f => f.name));
		const types = await typeNames(result.fields.map(f => ({ oid: f.dataTypeID, mod: f.dataTypeModifier }))).catch(() => [] as string[]);
		return { columns: names.map((name, i) => ({ name, dataType: types[i] ?? 'text' })), rows: rowObjects(names, rows) };
	};

	return {
		version: `PostgreSQL ${String(version).split(' ')[0]}`,
		canUndoSchemaChanges: true,
		async tables() {
			const rows = await ask(`SELECT n.nspname::text, c.relname::text, c.relkind IN ('v', 'm')
				FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
				WHERE c.relkind IN ('r', 'p', 'f', 'v', 'm') AND NOT c.relispartition
				AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' AND has_schema_privilege(n.oid, 'USAGE')
				ORDER BY (n.nspname = current_schema()) DESC, n.nspname, c.relname`);
			return rows.map(r => ({ name: joinTableName(String(r[0]), String(r[1]), own), kind: r[2] === true ? 'view' as const : 'table' as const }));
		},
		async describe(name): Promise<IDatabaseTableInfo> {
			const rel = await findRelation(name);
			if (!rel) {
				return { exists: false, name, columns: [], keyColumns: [], rowCount: 0 };
			}
			const key = await keyColumnsOf(rel.oid);
			const cols = await ask(`SELECT a.attname::text, pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_catalog.pg_get_expr(d.adbin, d.adrelid), a.attidentity::text, a.attgenerated::text
				FROM pg_catalog.pg_attribute a LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
				WHERE a.attrelid = $1::oid AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [rel.oid]);
			const columns = cols.map((r): IDatabaseColumn => {
				const generated = String(r[5] ?? '') !== '';
				const dflt = generated || r[3] === null ? '' : String(r[3]);
				const primaryKey = key.columns.includes(String(r[0]));
				return {
					name: String(r[0]), dataType: String(r[1]), primaryKey, nullable: r[2] !== true, defaultValue: dflt,
					...(String(r[4] ?? '') !== '' || /^nextval\(/.test(dflt) ? { autoValue: true } : {}),
					...(generated || String(r[4]) === 'a' ? { generated: true } : {}),
					...(primaryKey && key.name ? { primaryKeyName: key.name } : {})
				};
			});
			const cap = options.exactCountRows ?? DATABASE_EXACT_COUNT_ROWS;
			const [[counted]] = await ask(`SELECT count(*) FROM (SELECT 1 FROM ${quoted(rel)} LIMIT ${cap + 1}) AS counted_rows`);
			const over = Number(counted) > cap;
			return {
				exists: true, name: joinTableName(rel.schema, rel.table, own), kind: rel.view ? 'view' : 'table', columns, keyColumns: key.columns,
				rowCount: over ? Math.max(rel.estimate, cap + 1) : Number(counted), ...(over ? { rowCountEstimated: true } : {})
			};
		},
		async page(name, limit, offset) {
			const rel = await findRelation(name);
			if (!rel) {
				return undefined;
			}
			const key = !rel.view ? (await keyColumnsOf(rel.oid)).columns : [];
			const order = key.length > 0 ? ` ORDER BY ${key.map(k => quoteServerIdent(k, 'postgres')).join(', ')}` : '';
			const { result, rows } = await read(`SELECT * FROM ${quoted(rel)}${order} LIMIT ${Math.max(1, Math.floor(limit))} OFFSET ${Math.max(0, Math.floor(offset))}`, undefined);
			return toRows(result, rows);
		},
		async begin(readOnly) { await client.query(readOnly ? 'BEGIN TRANSACTION READ ONLY' : 'BEGIN'); },
		async commit() { await client.query('COMMIT'); },
		async rollback() { await client.query('ROLLBACK'); },
		async execute(st) {
			const { result, rows } = await read(st.sql, st.params);
			if (lost) {
				throw lost;
			}
			if (result.fields.length > 0 && !(result.command === 'INSERT' || result.command === 'UPDATE' || result.command === 'DELETE') || rows.length > 0) {
				return { rows: await toRows(result, rows), changed: result.rowCount ?? undefined };
			}
			return { changed: result.rowCount ?? undefined };
		},
		async close() { await client.end(); },
		destroy() { socket()?.destroy?.(); },
		async stopStatement() {
			const other: Client = new pg.Client({ ...connection, ...await overTunnel() });
			other.on('error', () => { });
			await other.connect();
			try {
				await other.query('SELECT pg_cancel_backend($1)', [(client as unknown as { processID: number }).processID]);
			} finally {
				await other.end();
			}
		}
	};
}
