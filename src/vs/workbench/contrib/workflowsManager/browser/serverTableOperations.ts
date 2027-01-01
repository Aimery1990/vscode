/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { databaseLabel, describeDatabaseAddress, parseDatabaseAddress, safeDatabaseTarget, ServerDatabaseKind } from '../../../../platform/databases/common/databaseAddress.js';
import { DatabaseTask, IDatabaseColumn, IDatabaseStatement, IDatabaseTableInfo, IDatabaseTaskResult } from '../../../../platform/databases/common/databases.js';
import { classifyServerSql, columnValueKind, quoteServerTable, splitServerSql } from '../../../../platform/databases/common/sqlDialect.js';
import type { IDatabaseRunResult } from '../../customModules/common/databaseConnections.js';
import { serverTableWriteStatements } from '../../customModules/common/tableDbWrite.js';
import { ITableRowKey } from '../../customModules/common/tableRowEdits.js';
import { ISqlStatementRecord } from '../../customModules/common/tableSqlLog.js';
import type { ITableColumnDefinition } from '../../entityPersistence/common/entityPersistence.js';
import type { ISqliteTableOperationOptions, ISqliteTableOperationResult } from './ticketWorkflowRuntime.js';

/*
 * CI-316 (ANYAG-1287): the Data Table operations (load, save, edit rows, run SQL ...) on a database server, with the same
 * options and results as on a SQLite file.
 */

export type RunDatabaseTasks = (tasks: readonly DatabaseTask[]) => Promise<IDatabaseRunResult>;

/** A server column as the card's column definition. */
export function serverColumnDefinition(c: IDatabaseColumn, index: number): ITableColumnDefinition {
	return {
		id: `col_${index + 1}`, name: c.name, label: c.name, dataType: c.dataType, primaryKey: c.primaryKey, nullable: c.nullable, defaultValue: c.defaultValue,
		...(c.autoValue ? { autoValue: true } : {}),
		...(c.generated ? { generated: true } : {}),
		...(c.definitionRest !== undefined ? { definitionRest: c.definitionRest } : {}),
		...(c.primaryKeyName ? { primaryKeyName: c.primaryKeyName } : {})
	};
}

/** How a row of this table is told apart; only a primary key does it on a server. */
export function serverRowKey(info: IDatabaseTableInfo, kind: ServerDatabaseKind): ITableRowKey {
	if (info.kind === 'view') {
		return { kind: 'none', columns: [], reason: `'${info.name}' is a view (a saved query), not a table, so its rows can not be changed here.` };
	}
	if (info.keyColumns.length === 0) {
		return { kind: 'none', columns: [], reason: `The table '${info.name}' has no primary key, so one row can not be told apart from another safely. Its rows are read-only here.` };
	}
	if (info.columns.some(c => info.keyColumns.includes(c.name) && columnValueKind(c.dataType, kind) === 'binary')) {
		return { kind: 'none', columns: [], reason: `The primary key of '${info.name}' holds binary data, so its rows are read-only here.` };
	}
	return { kind: 'primary_key', columns: [...info.keyColumns] };
}

function withoutCodeFence(sql: string): string {
	return sql.trim().replace(/^```(?:\w+)?[ \t]*\n?/, '').replace(/\n?```\s*$/, '').trim();
}

export async function runServerTableOperation(options: ISqliteTableOperationOptions, run: RunDatabaseTasks): Promise<ISqliteTableOperationResult> {
	const target = safeDatabaseTarget(options.dbPath);
	const address = parseDatabaseAddress(target)!.address;
	const kind = address.kind;
	const at = `${databaseLabel(kind)} ${describeDatabaseAddress(address)}`;
	const { action } = options;
	const table = (options.tableName || '').trim();
	const limit = options.limit && options.limit > 0 ? options.limit : 1000;
	const offset = options.offset && options.offset > 0 ? options.offset : 0;
	const base = { dbPath: target, tableName: table, action };

	const stop = (error: string): ISqliteTableOperationResult => ({ success: false, ...base, error });
	const recordsOf = (res: IDatabaseRunResult): ISqlStatementRecord[] => res.results.flatMap(r => r.statements ?? []).map(r => ({ ...r }));
	const failed = (res: IDatabaseRunResult): ISqliteTableOperationResult => ({
		...stop(res.error || 'The database operation failed.'),
		statements: recordsOf(res),
		...(res.rolledBack ? { rolledBack: true } : {}),
		...(res.needsPassword ? { needsPassword: true } : {})
	});
	const described = (info: IDatabaseTableInfo): Partial<ISqliteTableOperationResult> => info.exists ? {
		tableName: info.name, tableExists: true, tableKind: info.kind, columns: info.columns.map(serverColumnDefinition), rowCount: info.rowCount,
		...(info.rowCountEstimated ? { rowCountEstimated: true } : {}), rowKey: serverRowKey(info, kind)
	} : { tableExists: false, columns: [], rowCount: 0 };
	const reread: readonly DatabaseTask[] = [{ type: 'describe', table }, { type: 'page', table, limit, offset }];

	/** Runs statements that change the database, then reads the table again on the same connection. */
	const change = async (statements: readonly IDatabaseStatement[], message: (changed: number, count: string) => string): Promise<ISqliteTableOperationResult> => {
		const res = await run([{ type: 'statements', statements, mode: 'transaction' }, ...reread]);
		const [done, info, page] = res.results as readonly (IDatabaseTaskResult | undefined)[];
		if (!res.ok && (!done || !info)) {
			const saved = res.results.length === 1 && !recordsOf(res).some(r => r.error) && recordsOf(res).length === statements.length;
			// written, only the reading back failed: never reported as a failed write
			return saved ? { ...failed(res), success: true, error: undefined, message: `The changes were made, but the table could not be read again: ${res.error}` } : failed(res);
		}
		const statementsRun = recordsOf(res);
		const changed = statementsRun.reduce((n, r) => n + (r.rowCount ?? 0), 0);
		const after = info?.info ? described(info.info) : {};
		return {
			success: true, ...base, ...after, rows: page?.page?.rows ?? [], affectedRows: changed, statements: statementsRun, serverVersion: res.version,
			message: message(changed, `${after.rowCount ?? 0} row(s), ${after.columns?.length ?? 0} column(s)`)
		};
	};

	switch (action) {
		case 'init_db':
		case 'list_tables': {
			const res = await run([{ type: 'tables' }]);
			if (!res.ok) {
				return failed(res);
			}
			const list = res.results[0].tables ?? [];
			return { success: true, ...base, serverVersion: res.version, tableList: [...list], tables: list.filter(t => t.kind === 'table').map(t => t.name), message: `Found ${list.length} table(s) and view(s) in ${at}.` };
		}
		case 'inspect_schema': {
			const res = await run([{ type: 'describe', table }]);
			const info = res.results[0]?.info;
			return res.ok && info ? { success: true, ...base, serverVersion: res.version, ...described(info), message: info.exists ? `'${info.name}' has ${info.columns.length} column(s) and ${info.rowCount} row(s).` : `Table '${table}' does not exist yet in ${at}.` } : failed(res);
		}
		case 'load':
		case 'load_schema': {
			const res = await run(action === 'load' ? reread : [reread[0]]);
			const info = res.results[0]?.info;
			if (!res.ok || !info) {
				return failed(res);
			}
			if (!info.exists) {
				return { ...stop(`Table '${table}' was not found in ${at}.`), tableExists: false };
			}
			const rows = res.results[1]?.page?.rows ?? [];
			return { success: true, ...base, serverVersion: res.version, ...described(info), ...(action === 'load' ? { rows } : {}), message: `Loaded ${rows.length} row(s) (offset ${offset}, total ${info.rowCountEstimated ? 'about ' : ''}${info.rowCount}) and ${info.columns.length} column(s) from '${info.name}'.` };
		}
		case 'update_header': {
			const statements = (options.ddlStatements ?? []).map(sql => ({ sql }));
			if (statements.length === 0) {
				const now = await runServerTableOperation({ ...options, action: 'load' }, run);
				return now.success ? { ...now, action, message: 'The table already has these columns.' } : now;
			}
			return change(statements, (_, count) => `The columns of '${table}' in ${at} are set (${count}).`);
		}
		case 'save':
		case 'insert':
		case 'update': {
			const look = await run([{ type: 'describe', table }]);
			const info = look.results[0]?.info;
			if (!look.ok || !info) {
				return failed(look);
			}
			if (info.kind === 'view') {
				return stop(`'${info.name}' is a view, so its rows can not be changed.`);
			}
			const rows = (options.rows ?? []).filter(r => r && typeof r === 'object');
			const before = info.columns.map(serverColumnDefinition);
			if (action === 'update' && !before.some(c => c.primaryKey)) {
				return { ...stop(`The rows of '${table}' can not be updated: the table has no primary key to find them by. Use an UPDATE ... WHERE statement instead.`), tableExists: info.exists, columns: before };
			}
			const name = info.exists ? info.name : table;
			const statements = serverTableWriteStatements(name, action === 'insert' ? 'insert' : 'upsert', before, options.columns ?? [], rows, kind).map(sql => ({ sql }));
			return statements.length > 0
				? change(statements, (_, count) => `${rows.length} row(s) written to '${name}' in ${at} (now ${count}).`)
				: { success: true, ...base, ...described(info), rows: [], statements: [], message: 'There was nothing to write.' };
		}
		case 'edit_rows':
			return change((options.rowStatements ?? []).map(st => ({
				sql: st.sql, params: st.params.map(v => v === null || v === undefined ? null : String(v)), paramNames: st.paramNames, paramTypes: st.paramTypes, expectRows: st.expectRows, label: st.label
			})), changed => `Saved ${changed} row change(s) in '${table}'.`);
		case 'delete_data':
			return change([{ sql: `DELETE FROM ${quoteServerTable(table, kind)}${options.whereClause ? ` WHERE ${options.whereClause}` : ''}` }], (changed, count) => `Deleted ${changed} row(s) from '${table}' (now ${count}).`);
		case 'drop_table':
			return change([{ sql: `DROP TABLE ${kind === 'oracle' ? '' : 'IF EXISTS '}${quoteServerTable(table, kind)}` }], () => `Dropped table '${table}'.`);
		case 'query': {
			const statements = splitServerSql(withoutCodeFence(options.sqlQuery || ''), kind).map(sql => ({ sql }));
			if (statements.length === 0) {
				return stop('There is no SQL statement to run.');
			}
			const reads = statements.every(st => classifyServerSql(st.sql, kind) === 'read');
			const mode = reads ? 'readOnly' as const : statements.length > 1 ? 'transaction' as const : 'single' as const;
			const res = await run([{ type: 'statements', statements, mode }, ...(reads || !table ? [] : reread)]);
			const records = recordsOf(res);
			const done = res.results[0];
			if (!done || records.length < statements.length || records.some(r => r.error)) {
				return failed(res);
			}
			const affected = records.reduce((n, r) => n + (r.rowCount ?? 0), 0);
			const info = res.results[1]?.info;
			const result: ISqliteTableOperationResult = {
				success: true, ...base, serverVersion: res.version, statements: records, affectedRows: affected,
				...(info?.exists ? { ...described(info), rows: res.results[2]?.page?.rows ?? [] } : {}),
				isSelectQuery: false, isPragmaQuery: false,
				message: `SQL statement executed (${affected} row(s) affected${info?.exists ? `, table '${info.name}' now has ${info.rowCount} row(s)` : ''}).`
			};
			return done.result ? {
				...result, isSelectQuery: true,
				queryColumns: done.result.columns.map((c, i) => ({ id: `col_${i + 1}`, name: c.name, label: c.name, dataType: c.dataType })),
				queryRows: done.result.rows,
				message: `Query returned ${done.result.rows.length} row(s).`
			} : result;
		}
	}
}
