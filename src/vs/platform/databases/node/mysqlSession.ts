/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isIP } from 'net';
import type { Connection, FieldPacket, QueryOptions } from 'mysql2';
import { databaseLabel } from '../common/databaseAddress.js';
import { DATABASE_EXACT_COUNT_ROWS, DATABASE_MAX_RESULT_ROWS, IDatabaseColumn, IDatabaseRows, IDatabaseStatement, IDatabaseTableInfo } from '../common/databases.js';
import { columnValueKind, isSqlNumberText, joinTableName, quoteServerIdent, splitTableName } from '../common/sqlDialect.js';
import { PlainDatabaseError } from './databaseErrors.js';
import { binaryText, IDatabaseSession, IDatabaseSessionOptions, IStatementOutcome, rowObjects, tooManyRowsText, uniqueColumnNames } from './databaseSession.js';

/** Column types of a result (the numbers of the MySQL protocol). */
const RESULT_TYPES: Readonly<Record<number, string>> = {
	0: 'decimal', 1: 'tinyint', 2: 'smallint', 3: 'int', 4: 'float', 5: 'double', 7: 'timestamp', 8: 'bigint', 9: 'mediumint', 10: 'date', 11: 'time', 12: 'datetime', 13: 'year',
	15: 'varchar', 16: 'bit', 245: 'json', 246: 'decimal', 247: 'enum', 248: 'set', 249: 'tinyblob', 250: 'mediumblob', 251: 'longblob', 252: 'blob', 253: 'varchar', 254: 'char', 255: 'geometry'
};
const BIT = 16;
const BINARY_CHARSET = 63;

interface IRelation {
	readonly schema: string;
	readonly table: string;
	readonly view: boolean;
	readonly estimate: number;
}

export async function openMySqlSession(options: IDatabaseSessionOptions): Promise<IDatabaseSession> {
	const { address: a } = options;
	const kind = a.kind === 'mariadb' ? 'mariadb' as const : 'mysql' as const;
	if (a.ssl === 'verify' && isIP(a.host)) {
		// mysql2 would compare the certificate with the name "localhost" then
		throw new PlainDatabaseError(`The certificate of a ${databaseLabel(kind)} server can only be checked when the host is a name, not the IP address ${a.host}. Fill in the host name the certificate was made for, or set SSL to "On" (encrypted, without checking the certificate).`);
	}
	const mysql = await import('mysql2');
	const settings = {
		host: a.host, port: a.port, user: a.user, password: options.password ?? '', ...(a.database ? { database: a.database } : {}),
		...(a.ssl === 'off' ? {} : { ssl: { rejectUnauthorized: a.ssl === 'verify', verifyIdentity: a.ssl === 'verify', ...(options.ca ? { ca: options.ca } : {}) } }),
		connectTimeout: options.connectTimeoutMs,
		charset: 'utf8mb4',
		// values stay what the database has: dates as text, large and exact numbers as text
		dateStrings: true, supportBigNumbers: true, jsonStrings: true,
		multipleStatements: false, disableEval: true,
		// without SSL the server's key is asked for only on this computer: on a network somebody could send another key and read the password
		allowPublicKeyRetrieval: a.ssl === 'off' && /^(localhost|127(\.\d+){3}|::1)$/i.test(a.host)
	};
	const overTunnel = async () => options.openStream ? { stream: await options.openStream() } : {};
	const connection: Connection = mysql.createConnection({ ...settings, ...await overTunnel() });
	let lost: Error | undefined;
	// mysql2 leaves a waiting query without an answer when its connection is destroyed or breaks
	let end: (err: Error) => void = () => { };
	connection.on('error', err => { lost = err; end(err); });
	const ended = new Promise<never>((_, reject) => { end = reject; });
	ended.catch(() => { });
	const destroy = () => {
		lost = lost ?? new Error('The connection was closed.');
		connection.destroy();
		end(lost);
	};
	options.onDestroyer(destroy);
	await Promise.race([ended, new Promise<void>((resolve, reject) => connection.connect(err => err ? reject(err) : resolve()))]);

	const read = (sql: string, values: unknown[] | undefined, max: number): Promise<{ fields?: FieldPacket[]; rows: unknown[][]; changed?: number }> => Promise.race([ended, new Promise<{ fields?: FieldPacket[]; rows: unknown[][]; changed?: number }>((resolve, reject) => {
		if (lost) {
			reject(lost);
			return;
		}
		let fields: FieldPacket[] | undefined;
		let rows: unknown[][] = [];
		let changed: number | undefined;
		let failed = false;
		const request: QueryOptions = { sql, rowsAsArray: true, ...(values ? { values } : {}) };
		const query = connection.query(request);
		query.on('fields', (f: FieldPacket[] | undefined) => {
			// a CALL can return several results: the last one with rows counts
			if (f) {
				fields = f;
				rows = [];
			}
		});
		query.on('result', (row: unknown) => {
			if (failed) {
				return;
			}
			if (!Array.isArray(row)) {
				const affected = (row as { affectedRows?: number }).affectedRows;
				changed = typeof affected === 'number' ? affected : changed;
				return;
			}
			if (rows.length >= max) {
				failed = true;
				reject(new PlainDatabaseError(tooManyRowsText(max)));
				lost = new Error('The connection was closed.');
				connection.destroy();
				return;
			}
			rows.push(row);
		});
		query.on('error', err => reject(err));
		query.on('end', () => resolve({ fields, rows, changed }));
	})]);
	const ask = async (sql: string, values?: unknown[]): Promise<unknown[][]> => (await read(sql, values, Number.MAX_SAFE_INTEGER)).rows;
	const cell = (value: unknown, field: FieldPacket): unknown => {
		if (Buffer.isBuffer(value)) {
			if (field.columnType === BIT) {
				const n = value.length === 0 ? 0n : BigInt(`0x${value.toString('hex')}`);
				return n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n.toString();
			}
			return binaryText(value.length);
		}
		return typeof value === 'bigint' ? value.toString() : value instanceof Date ? value.toISOString() : value !== null && typeof value === 'object' ? JSON.stringify(value) : value;
	};
	const toRows = (fields: readonly FieldPacket[], rows: unknown[][]): IDatabaseRows => {
		const names = uniqueColumnNames(fields.map(f => f.name));
		return {
			columns: names.map((name, i) => {
				const type = RESULT_TYPES[fields[i].columnType ?? -1] ?? 'text';
				return { name, dataType: type.endsWith('blob') && fields[i].characterSet !== BINARY_CHARSET ? type.replace('blob', 'text') : type };
			}),
			rows: rowObjects(names, rows.map(r => r.map((v, i) => cell(v, fields[i]))))
		};
	};

	const [[version, modes, own]] = await ask('SELECT VERSION(), @@SESSION.sql_mode, DATABASE()');
	if (String(modes).includes('NO_BACKSLASH_ESCAPES')) {
		// values are written with `\\` for a backslash
		await ask(`SET SESSION sql_mode = ${mysql.escape(String(modes).split(',').filter(m => m !== 'NO_BACKSLASH_ESCAPES').join(','))}`);
	}
	const ownSchema = own === null ? undefined : String(own);

	const findRelation = async (name: string): Promise<IRelation | undefined> => {
		const { schema, table } = splitTableName(name);
		for (const [s, t] of [[ownSchema, name], ...(schema ? [[schema, table]] : [])]) {
			if (!s || !t) {
				continue;
			}
			for (const compare of ['BINARY table_name = ?', 'LOWER(table_name) = LOWER(?)']) {
				const rows = await ask(`SELECT table_schema, table_name, table_type, COALESCE(table_rows, 0) FROM information_schema.tables WHERE table_schema = ? AND ${compare} LIMIT 2`, [s, t]);
				if (rows.length === 1) {
					const r = rows[0];
					return { schema: String(r[0]), table: String(r[1]), view: /VIEW/.test(String(r[2])), estimate: Number(r[3]) };
				}
			}
		}
		return undefined;
	};
	const quoted = (r: IRelation) => `${quoteServerIdent(r.schema, kind)}.${quoteServerIdent(r.table, kind)}`;
	const keyColumnsOf = async (r: IRelation): Promise<string[]> =>
		(await ask(`SELECT column_name FROM information_schema.key_column_usage WHERE table_schema = ? AND table_name = ? AND constraint_name = 'PRIMARY' ORDER BY ordinal_position`, [r.schema, r.table])).map(x => String(x[0]));
	/** The definition of every column after its name, exactly as the server writes it (SHOW CREATE TABLE). */
	const definitionsOf = async (r: IRelation): Promise<Map<string, string>> => {
		const out = new Map<string, string>();
		const text = String((await ask(`SHOW CREATE TABLE ${quoted(r)}`))[0]?.[1] ?? '');
		for (const line of text.split('\n')) {
			const m = /^\s*`((?:[^`]|``)+)`\s+(.*?),?\s*$/.exec(line);
			if (m) {
				out.set(m[1].replace(/``/g, '`'), m[2]);
			}
		}
		return out;
	};
	/** Numbers go into the statement as numbers: a text compared with a BIGINT column would be compared as a rounded number. */
	const valueOf = (st: IDatabaseStatement, i: number): unknown => {
		const text = st.params![i];
		if (text === undefined || text === null) {
			return null;
		}
		const valueKind = columnValueKind(st.paramTypes?.[i], kind);
		return (valueKind === 'integer' || valueKind === 'number') && isSqlNumberText(text) ? { toSqlString: () => text } : text;
	};

	return {
		version: `${/mariadb/i.test(String(version)) ? 'MariaDB' : 'MySQL'} ${String(version).split('-')[0]}`,
		canUndoSchemaChanges: false,
		async tables() {
			const rows = await ask(`SELECT table_schema, table_name, table_type FROM information_schema.tables
				WHERE ${ownSchema ? 'table_schema = ?' : `table_schema NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')`}
				ORDER BY table_schema, table_name`, ownSchema ? [ownSchema] : undefined);
			return rows.filter(r => String(r[2]) !== 'SEQUENCE').map(r => ({ name: joinTableName(String(r[0]), String(r[1]), ownSchema), kind: /VIEW/.test(String(r[2])) ? 'view' as const : 'table' as const }));
		},
		async describe(name): Promise<IDatabaseTableInfo> {
			const rel = await findRelation(name);
			if (!rel) {
				return { exists: false, name, columns: [], keyColumns: [], rowCount: 0 };
			}
			const keyColumns = rel.view ? [] : await keyColumnsOf(rel);
			const definitions = rel.view ? new Map<string, string>() : await definitionsOf(rel).catch(() => new Map<string, string>());
			const cols = await ask(`SELECT column_name, column_type, is_nullable, column_default, extra FROM information_schema.columns WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position`, [rel.schema, rel.table]);
			const columns = cols.map((r): IDatabaseColumn => {
				const column = String(r[0]);
				const type = String(r[1]);
				const extra = String(r[4] ?? '');
				const definition = definitions.get(column);
				const dflt = r[3] === null || String(r[3]) === 'NULL' ? '' : String(r[3]);
				return {
					name: column, dataType: type, primaryKey: keyColumns.includes(column), nullable: String(r[2]) === 'YES', defaultValue: dflt,
					...(/auto_increment/i.test(extra) ? { autoValue: true } : {}),
					...(/(VIRTUAL|STORED|PERSISTENT) GENERATED|^(VIRTUAL|PERSISTENT|STORED)\b/i.test(extra) ? { generated: true } : {}),
					...(definition !== undefined && definition.toLowerCase().startsWith(type.toLowerCase()) ? { definitionRest: definition.slice(type.length) } : {})
				};
			});
			const cap = options.exactCountRows ?? DATABASE_EXACT_COUNT_ROWS;
			const counted = Number((await ask(`SELECT COUNT(*) FROM (SELECT 1 FROM ${quoted(rel)} LIMIT ${cap + 1}) AS counted_rows`))[0][0]);
			const over = counted > cap;
			return {
				exists: true, name: joinTableName(rel.schema, rel.table, ownSchema), kind: rel.view ? 'view' : 'table', columns, keyColumns,
				rowCount: over ? Math.max(rel.estimate, cap + 1) : counted, ...(over ? { rowCountEstimated: true } : {})
			};
		},
		async page(name, limit, offset) {
			const rel = await findRelation(name);
			if (!rel) {
				return undefined;
			}
			const key = !rel.view ? await keyColumnsOf(rel) : [];
			const order = key.length > 0 ? ` ORDER BY ${key.map(k => quoteServerIdent(k, kind)).join(', ')}` : '';
			const { fields, rows } = await read(`SELECT * FROM ${quoted(rel)}${order} LIMIT ${Math.max(1, Math.floor(limit))} OFFSET ${Math.max(0, Math.floor(offset))}`, undefined, Number.MAX_SAFE_INTEGER);
			return toRows(fields ?? [], rows);
		},
		async begin(readOnly) { await ask(readOnly ? 'START TRANSACTION READ ONLY' : 'START TRANSACTION'); },
		async commit() { await ask('COMMIT'); },
		async rollback() { await ask('ROLLBACK'); },
		async execute(st): Promise<IStatementOutcome> {
			const { fields, rows, changed } = await read(st.sql, st.params?.map((_, i) => valueOf(st, i)), options.maxRows ?? DATABASE_MAX_RESULT_ROWS);
			return fields ? { rows: toRows(fields, rows), changed } : { changed };
		},
		async close() {
			if (lost) {
				return;
			}
			await new Promise<void>(resolve => {
				const timer = setTimeout(() => { connection.destroy(); resolve(); }, 2000);
				connection.end(() => { clearTimeout(timer); resolve(); });
			});
		},
		destroy,
		async stopStatement() {
			const other = mysql.createConnection({ ...settings, ...await overTunnel() });
			other.on('error', () => { });
			await new Promise<void>((resolve, reject) => other.query(`KILL QUERY ${Number(connection.threadId)}`, err => err ? reject(err) : resolve())).finally(() => other.destroy());
		}
	};
}
