/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { OracleConnection, OracleExecuteOptions, OracleMetaData } from 'oracledb';
import { DATABASE_EXACT_COUNT_ROWS, DATABASE_MAX_RESULT_ROWS, IDatabaseColumn, IDatabaseRows, IDatabaseTableInfo } from '../common/databases.js';
import { IDatabaseAddress } from '../common/databaseAddress.js';
import { joinTableName, quoteServerIdent, serverColumnType, splitTableName } from '../common/sqlDialect.js';
import { PlainDatabaseError } from './databaseErrors.js';
import { IDatabaseSession, IDatabaseSessionOptions, rowObjects, tooManyRowsText, uniqueColumnNames } from './databaseSession.js';
import { connectTcp, openOracleRelay } from './oracleRelay.js';
import { keepOracleMoments, oracleCell, oracleTrust } from './oracleValues.js';

const BATCH_ROWS = 1000;
/** How long a running statement gets to end after it was told to. */
const STOP_MS = 1000;
/** For about a second after a table was made Oracle does not read it in a read-only transaction. */
const NEW_TABLE_MS = 5000;

/** Dates, times and numbers in the user's own SQL are read and written as the card shows them, not as the country of the server does. */
const SESSION_SETTINGS = `ALTER SESSION SET NLS_DATE_FORMAT = 'YYYY-MM-DD HH24:MI:SS' NLS_TIMESTAMP_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF' NLS_TIMESTAMP_TZ_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF TZH:TZM' NLS_NUMERIC_CHARACTERS = '.,' NLS_LENGTH_SEMANTICS = 'BYTE'`;

interface IRelation {
	readonly schema: string;
	readonly table: string;
	readonly view: boolean;
	readonly estimate: number;
}

/** The address in the words of Oracle's network settings. Its parts have no brackets (see databaseAddressProblem). */
export function oracleConnectText(a: IDatabaseAddress): string {
	return `(DESCRIPTION=(ADDRESS=(PROTOCOL=${a.ssl === 'off' ? 'tcp' : 'tcps'})(HOST=${a.host})(PORT=${a.port}))(CONNECT_DATA=(${a.sid ? 'SID' : 'SERVICE_NAME'}=${a.database})))`;
}

const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

export async function openOracleSession(options: IDatabaseSessionOptions): Promise<IDatabaseSession> {
	const { address: a } = options;
	const oracledb = (await import('oracledb')).default;
	keepOracleMoments();
	oracledb.program = 'AnyAgent';
	const { openStream } = options;
	const relay = await openOracleRelay(openStream ? (host, port) => openStream(host, port) : connectTcp);
	let end: (err: Error) => void = () => { };
	const ended = new Promise<never>((_, reject) => { end = reject; });
	ended.catch(() => { });
	let stopping: Promise<void> = Promise.resolve();
	const destroy = () => {
		end(new Error('The connection was closed.'));
		// the server would go on with a statement it was not yet told to stop
		void stopping.then(() => relay.destroy());
	};
	options.onDestroyer(destroy);
	const timer = setTimeout(() => {
		end(new Error('connection timeout expired'));
		relay.destroy();
	}, options.connectTimeoutMs);
	let connection: OracleConnection;
	try {
		const connecting = oracledb.getConnection({
			user: a.user, password: options.password ?? '', connectString: oracleConnectText(a), sslServerDNMatch: true,
			socksProxy: { host: '127.0.0.1', port: relay.port, username: relay.username, password: relay.password },
			...(options.ca ? { walletContent: oracleTrust(options.ca) } : {})
		});
		connecting.catch(() => { });
		connection = await Promise.race([ended, connecting]);
		return await oracleSession(connection, options, {
			ended, destroy,
			fetchAsText: [oracledb.DB_TYPE_NUMBER, oracledb.DB_TYPE_CLOB, oracledb.DB_TYPE_NCLOB], text: oracledb.DB_TYPE_VARCHAR, arrays: oracledb.OUT_FORMAT_ARRAY,
			stop: work => { stopping = Promise.race([work.then(() => { }, () => { }), wait(STOP_MS)]); return stopping; }
		});
	} catch (err) {
		relay.destroy();
		throw relay.failure ?? err;
	} finally {
		clearTimeout(timer);
		relay.stopListening();
	}
}

export interface IOracleSessionParts {
	/** Rejects when the connection is closed from this side. */
	readonly ended: Promise<never>;
	destroy(): void;
	/** The column types that are fetched as `text`. */
	readonly fetchAsText: readonly unknown[];
	readonly text: unknown;
	readonly arrays: number;
	/** `destroy` waits a moment for `work`. */
	stop(work: Promise<unknown>): Promise<void>;
}

/** The type of a column of ALL_TAB_COLS, as Oracle writes it. */
function typeText(type: string, bytes: number, chars: number, unit: unknown, precision: unknown, scale: unknown): string {
	const has = (v: unknown) => v !== null && v !== undefined;
	return serverColumnType(/^(VARCHAR2|CHAR)$/.test(type) ? `${type}(${unit === 'C' ? `${chars} char` : bytes})`
		: /^(NVARCHAR2|NCHAR)$/.test(type) ? `${type}(${chars})`
			: type === 'RAW' ? `raw(${bytes})`
				: type === 'FLOAT' && has(precision) ? `float(${precision})`
					: type === 'NUMBER' && (has(precision) || has(scale)) ? `number(${has(precision) ? precision : 38}${Number(scale ?? 0) !== 0 ? `,${scale}` : ''})`
						: type, 'oracle');
}

export async function oracleSession(connection: OracleConnection, options: Pick<IDatabaseSessionOptions, 'maxRows' | 'exactCountRows'>, parts: IOracleSessionParts): Promise<IDatabaseSession> {
	const { ended } = parts;
	let inTransaction = false;
	let isReadOnly = false;
	let running: Promise<unknown> = Promise.resolve();
	const settings: OracleExecuteOptions = {
		resultSet: true, outFormat: parts.arrays, fetchArraySize: BATCH_ROWS,
		// exact numbers and long texts as text
		fetchTypeHandler: column => parts.fetchAsText.includes(column.dbType) ? { type: parts.text } : undefined
	};
	const guarded = <T>(work: Promise<T>): Promise<T> => {
		running = work.catch(() => { });
		return Promise.race([ended, work]);
	};
	const read = async (sql: string, binds: readonly (string | null | undefined)[] | undefined, max: number): Promise<{ readonly columns?: readonly OracleMetaData[]; readonly rows: unknown[][]; readonly changed?: number }> => {
		const res = await guarded(connection.execute(sql, (binds ?? []).map(b => b ?? null), { ...settings, autoCommit: !inTransaction }));
		if (res.warning) {
			throw new PlainDatabaseError('Oracle saved it, but it has errors and can not be used yet. SELECT line, text FROM user_errors shows them.', res.warning);
		}
		if (!res.resultSet) {
			return { rows: [], changed: res.rowsAffected };
		}
		const columns = res.resultSet.metaData;
		const rows: unknown[][] = [];
		for (; ;) {
			const batch = await guarded(res.resultSet.getRows(BATCH_ROWS));
			if (rows.length + batch.length > max) {
				await guarded(res.resultSet.close());
				throw new PlainDatabaseError(tooManyRowsText(max));
			}
			for (const row of batch) {
				rows.push(row.map((v, i) => oracleCell(v, columns[i])));
			}
			if (batch.length < BATCH_ROWS) {
				break;
			}
		}
		await guarded(res.resultSet.close());
		return { columns, rows };
	};
	const ask = async (sql: string, binds?: readonly string[]): Promise<unknown[][]> => (await read(sql, binds, Number.MAX_SAFE_INTEGER)).rows;
	const toRows = (columns: readonly OracleMetaData[], rows: unknown[][]): IDatabaseRows => {
		const names = uniqueColumnNames(columns.map(c => c.name));
		const typeOf = (c: OracleMetaData) => {
			const type = (c.dbTypeName ?? 'text').toLowerCase();
			return type === 'number' && c.precision ? `number(${c.precision}${c.scale ? `,${c.scale}` : ''})` : type;
		};
		return { columns: names.map((name, i) => ({ name, dataType: typeOf(columns[i]) })), rows: rowObjects(names, rows) };
	};

	await ask(SESSION_SETTINGS);
	const own = String((await ask(`SELECT SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') FROM DUAL`))[0][0]);

	const findRelation = async (name: string): Promise<IRelation | undefined> => {
		const { schema, table } = splitTableName(name);
		for (const fold of [false, true]) {
			for (const [s, t] of [[own, name], ...(schema ? [[schema, table]] : [])]) {
				const eq = (column: string, n: number) => fold ? `UPPER(${column}) = UPPER(:${n})` : `${column} = :${n}`;
				// a materialized view is also in the list as a table
				const rows = await ask(`SELECT o.owner, o.object_name, MAX(CASE WHEN o.object_type = 'TABLE' THEN 0 ELSE 1 END), NVL(MAX(t.num_rows), 0)
					FROM all_objects o LEFT JOIN all_tables t ON t.owner = o.owner AND t.table_name = o.object_name
					WHERE o.object_type IN ('TABLE', 'VIEW', 'MATERIALIZED VIEW') AND ${eq('o.owner', 1)} AND ${eq('o.object_name', 2)}
					GROUP BY o.owner, o.object_name`, [s, t]);
				if (rows.length === 1) {
					const r = rows[0];
					return { schema: String(r[0]), table: String(r[1]), view: Number(r[2]) === 1, estimate: Number(r[3]) };
				}
			}
		}
		return undefined;
	};
	const quoted = (r: IRelation) => `${quoteServerIdent(r.schema, 'oracle')}.${quoteServerIdent(r.table, 'oracle')}`;
	const keyColumnsOf = async (r: IRelation): Promise<string[]> => r.view ? [] : (await ask(`SELECT c.column_name FROM all_constraints k JOIN all_cons_columns c ON c.owner = k.owner AND c.constraint_name = k.constraint_name
		WHERE k.owner = :1 AND k.table_name = :2 AND k.constraint_type = 'P' AND k.status = 'ENABLED' ORDER BY c.position`, [r.schema, r.table])).map(x => String(x[0]));
	const columnsOf = (r: IRelation) => ask(`SELECT column_name, data_type, data_length, char_length, char_used, data_precision, data_scale, nullable, virtual_column, identity_column, data_default
		FROM all_tab_cols WHERE owner = :1 AND table_name = :2 AND hidden_column = 'NO' ORDER BY column_id`, [r.schema, r.table]);

	return {
		version: `Oracle ${connection.oracleServerVersionString}`,
		canUndoSchemaChanges: false,
		async tables() {
			const rows = await ask(`SELECT owner, object_name, MAX(CASE WHEN object_type = 'TABLE' THEN 0 ELSE 1 END) FROM all_objects
				WHERE object_type IN ('TABLE', 'VIEW', 'MATERIALIZED VIEW') AND secondary = 'N' AND generated = 'N' AND object_name NOT LIKE 'BIN$%'
				AND (owner = :1 OR owner IN (SELECT username FROM all_users WHERE oracle_maintained = 'N'))
				GROUP BY owner, object_name ORDER BY CASE WHEN owner = :2 THEN 0 ELSE 1 END, owner, object_name`, [own, own]);
			return rows.map(r => ({ name: joinTableName(String(r[0]), String(r[1]), own), kind: Number(r[2]) === 1 ? 'view' as const : 'table' as const }));
		},
		async describe(name): Promise<IDatabaseTableInfo> {
			const rel = await findRelation(name);
			if (!rel) {
				return { exists: false, name, columns: [], keyColumns: [], rowCount: 0 };
			}
			const keyColumns = await keyColumnsOf(rel);
			const alwaysNumbered = new Set(rel.view ? [] : (await ask(`SELECT column_name FROM all_tab_identity_cols WHERE owner = :1 AND table_name = :2 AND generation_type = 'ALWAYS'`, [rel.schema, rel.table])).map(r => String(r[0])));
			const columns = (await columnsOf(rel)).map((r): IDatabaseColumn => {
				const column = String(r[0]);
				const identity = r[9] === 'YES';
				const computed = r[8] === 'YES';
				const dflt = identity || computed || r[10] === null ? '' : String(r[10]).trim();
				return {
					name: column, dataType: typeText(String(r[1]), Number(r[2]), Number(r[3]), r[4], r[5], r[6]), primaryKey: keyColumns.includes(column), nullable: r[7] === 'Y',
					defaultValue: /^null$/i.test(dflt) ? '' : dflt,
					...(identity || /\.nextval$/i.test(dflt) ? { autoValue: true } : {}),
					...(computed || alwaysNumbered.has(column) ? { generated: true } : {})
				};
			});
			const cap = options.exactCountRows ?? DATABASE_EXACT_COUNT_ROWS;
			const counted = Number((await ask(`SELECT COUNT(*) FROM ${quoted(rel)} WHERE ROWNUM <= ${cap + 1}`))[0][0]);
			const over = counted > cap;
			return {
				exists: true, name: joinTableName(rel.schema, rel.table, own), kind: rel.view ? 'view' : 'table', columns, keyColumns,
				rowCount: over ? Math.max(rel.estimate, cap + 1) : counted, ...(over ? { rowCountEstimated: true } : {})
			};
		},
		async page(name, limit, offset) {
			const rel = await findRelation(name);
			if (!rel) {
				return undefined;
			}
			const id = (column: string) => quoteServerIdent(column, 'oracle');
			const key = await keyColumnsOf(rel);
			const columns = await columnsOf(rel);
			// the driver would round the numbers inside a JSON value
			const list = columns.some(c => c[1] === 'JSON') ? columns.map(c => c[1] === 'JSON' ? `JSON_SERIALIZE(${id(String(c[0]))} RETURNING CLOB) AS ${id(String(c[0]))}` : id(String(c[0]))).join(', ') : '*';
			const { columns: found, rows } = await read(`SELECT ${list} FROM ${quoted(rel)}${key.length > 0 ? ` ORDER BY ${key.map(id).join(', ')}` : ''} OFFSET ${Math.max(0, Math.floor(offset))} ROWS FETCH NEXT ${Math.max(1, Math.floor(limit))} ROWS ONLY`, undefined, Number.MAX_SAFE_INTEGER);
			return toRows(found ?? [], rows);
		},
		async begin(readOnly) {
			await guarded(connection.rollback());
			inTransaction = true;
			isReadOnly = readOnly;
			if (readOnly) {
				await ask('SET TRANSACTION READ ONLY');
			}
		},
		async commit() {
			await guarded(connection.commit());
			inTransaction = false;
		},
		async rollback() {
			await guarded(connection.rollback());
			inTransaction = false;
		},
		async execute(st) {
			const run = () => read(st.sql, st.params, options.maxRows ?? DATABASE_MAX_RESULT_ROWS);
			const until = Date.now() + NEW_TABLE_MS;
			let outcome: Awaited<ReturnType<typeof run>> | undefined;
			while (!outcome) {
				try {
					outcome = await run();
				} catch (err) {
					if (!isReadOnly || (err as { readonly code?: string }).code !== 'ORA-01466' || Date.now() > until) {
						throw err;
					}
					await guarded(wait(200));
					await guarded(connection.rollback());
					await ask('SET TRANSACTION READ ONLY');
				}
			}
			const { columns, rows, changed } = outcome;
			return columns ? { rows: toRows(columns, rows) } : { changed };
		},
		async close() {
			await Promise.race([ended, connection.close(), wait(2000)]);
		},
		destroy: parts.destroy,
		stopStatement() {
			return parts.stop(connection.breakExecution().then(() => running));
		}
	};
}
