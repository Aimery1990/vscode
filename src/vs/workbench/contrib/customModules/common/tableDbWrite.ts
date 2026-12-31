/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { effectiveTableColumns, ISqlTableColumn, normalizeTableColumnType, planTableHeaderUpdate, quoteSqlIdent, serverKindOf, splitSqlStatements, sqlStatementVerb, writingSqlStatements } from './tableSqlLog.js';
import { serverRowsWhere, serverRowWriteStatements } from './serverTableSql.js';
import { describeDatabaseAddress, parseDatabaseAddress, ServerDatabaseKind } from '../../../../platform/databases/common/databaseAddress.js';
import { quoteServerTable } from '../../../../platform/databases/common/sqlDialect.js';

/*
 * CI-123: "Write changes to the database automatically" of the Data Table component. When it is on, every change of
 * the rows by a run or by AI (insert, update, delete, clear, set, SQL that changes data, new columns) is written to the
 * bound SQLite file at once. When it is off, nothing is written until a person decides: a run pauses at the card
 * (like an Action Buttons gate) with "Write to Database" / "Don't Write"; an AI change keeps the change on the ticket's
 * table and leaves a pending write on the card with the same two buttons.
 *
 * This file is the pure part (option value, the write an operation needs, what to do with it, texts).
 */

/** Value of the option when neither the template nor the ticket sets it: off, every change asks first (CI-123b). */
export const TABLE_AUTO_WRITE_DB_DEFAULT = false;

export const TABLE_AUTO_WRITE_DB_LABEL = 'Write changes to the database automatically';

export const TABLE_AUTO_WRITE_DB_HINT = 'On: every change of the rows by a run or by AI (insert, update, delete, clear, set rows, SQL that changes data, new columns) is written to the bound SQLite file at once. Off (the default): nothing is written until you decide. A run pauses at this card with "Write to Database" / "Don\'t Write"; a change by AI stays on this ticket\'s table and waits on this card with the same two buttons.';

/** Short state text shown next to the checkbox, so the unchecked state is obvious (CI-123b). */
export function tableAutoWriteDbStateText(autoWriteDb: boolean): string {
	return autoWriteDb ? 'Each change is written to the database at once' : 'Each change asks before writing to the database';
}

/** The option in effect: the ticket's own value wins, then the template's, else off (CI-123b). */
export function effectiveTableAutoWriteDb(templateValue: unknown, ticketValue?: unknown): boolean {
	if (typeof ticketValue === 'boolean') {
		return ticketValue;
	}
	if (typeof templateValue === 'boolean') {
		return templateValue;
	}
	return TABLE_AUTO_WRITE_DB_DEFAULT;
}

export interface ITableDbWriteButton {
	readonly id: string;
	readonly label: string;
	readonly color: string;
}

export const TABLE_DB_WRITE_BUTTON: ITableDbWriteButton = { id: 'table_db_write', label: 'Write to Database', color: '#10b981' };
export const TABLE_DB_SKIP_BUTTON: ITableDbWriteButton = { id: 'table_db_skip', label: 'Don\'t Write', color: '#94a3b8' };
export const TABLE_DB_WRITE_BUTTONS: readonly ITableDbWriteButton[] = [TABLE_DB_WRITE_BUTTON, TABLE_DB_SKIP_BUTTON];

/** Whether a pending decision is the database question of a Data Table (and not an Action Buttons gate). */
export function isTableDbWriteDecision(buttons: readonly { readonly id: string }[] | undefined): boolean {
	return Array.isArray(buttons) && buttons.length === 2 && buttons[0]?.id === TABLE_DB_WRITE_BUTTON.id && buttons[1]?.id === TABLE_DB_SKIP_BUTTON.id;
}

/**
 * What happened to the database for one change:
 * - `written`: written to the database;
 * - `pending_user_confirmation`: the option is off, the change waits on the card for Write to Database / Don't Write;
 * - `skipped_by_user`: a person chose Don't Write;
 * - `not_needed`: the operation does not change the database (reads, get_table, bind_sqlite, load);
 * - `not_bound`: the table has no SQLite file, only the ticket's table changed;
 * - `sync_disabled`: the caller passed sync_sqlite: false;
 * - `failed`: the write was tried and failed.
 */
export type TableDbWriteState = 'written' | 'pending_user_confirmation' | 'skipped_by_user' | 'not_needed' | 'not_bound' | 'sync_disabled' | 'failed';

/** SQLite runner action of a write. */
export type TableDbWriteAction = 'save' | 'update' | 'insert' | 'update_header' | 'delete_data' | 'query';

/** One write to the database (what the runner gets) and its one-line summary. */
export interface ITableDbWritePlan {
	/** The operation that asked for it (an operateTicketTable operation, or `run_sql` for a run's SQL statement). */
	readonly op: string;
	readonly action: TableDbWriteAction;
	readonly columns?: ISqlTableColumn[];
	readonly rows?: Record<string, unknown>[];
	readonly whereClause?: string;
	readonly sqlQuery?: string;
	/** Rows the write is about (inserted / saved / deleted), when known. */
	readonly rowCount?: number;
	readonly summary: string;
	/**
	 * The exact SQL statements (values written in) the write runs, in order. They are shown to the user before the
	 * write and are what a confirmed write executes (see {@link confirmedTableDbWriteOperation}).
	 */
	readonly statements: string[];
}

/** A write that waits on the card for a person (stored in the table value as `pendingDbWrites`). */
export interface IPendingTableDbWrite extends ITableDbWritePlan {
	readonly id: string;
	/** ISO time the change was made. */
	readonly at: string;
	/** Who made the change (e.g. 'AI Agent'). */
	readonly by: string;
	readonly dbPath: string;
	readonly tableName: string;
}

/** The operations of operateTicketTable that only read (never need a decision). */
const READ_OPERATIONS = new Set(['get_table', 'bind_sqlite', 'load_from_sqlite']);
/** The operations that name the database themselves. */
const EXPLICIT_DB_OPERATIONS = new Set(['save_to_sqlite', 'update_in_sqlite', 'load_from_sqlite', 'delete_from_sqlite', 'sql_query']);

export function isExplicitTableDbOperation(op: string): boolean {
	return EXPLICIT_DB_OPERATIONS.has(op);
}

/** A cell value as a SQL literal, converted like the SQLite runner converts it for the column type. */
export function sqlCellLiteral(value: unknown, dataType?: string): string {
	if (value === undefined || value === null) {
		return 'NULL';
	}
	const type = normalizeTableColumnType(dataType);
	if (typeof value === 'object') {
		return sqlLiteral(JSON.stringify(value));
	}
	const text = String(value);
	const numeric = type === 'INTEGER' || type === 'REAL' || type === 'NUMERIC';
	if (text === '' && (numeric || type === 'BOOLEAN')) {
		return 'NULL';
	}
	if (type === 'INTEGER' && /^\s*-?\d+(\.\d+)?\s*$/.test(text)) {
		return String(Math.trunc(Number(text)));
	}
	if ((type === 'REAL' || type === 'NUMERIC') && text.trim() !== '' && Number.isFinite(Number(text))) {
		return String(Number(text));
	}
	if (type === 'BOOLEAN') {
		const low = text.trim().toLowerCase();
		if (value === true || ['1', 'true', 'yes', 'on'].includes(low)) {
			return '1';
		}
		if (value === false || ['0', 'false', 'no', 'off'].includes(low)) {
			return '0';
		}
	}
	if (typeof value === 'number' && Number.isFinite(value)) {
		return String(value);
	}
	return sqlLiteral(text);
}

function sqlLiteral(value: unknown): string {
	if (typeof value === 'number' && Number.isFinite(value)) {
		return String(value);
	}
	if (typeof value === 'boolean') {
		return value ? '1' : '0';
	}
	const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
	return `'${text.replace(/'/g, '\'\'')}'`;
}

/**
 * WHERE clause matching exactly the given rows: by the primary key column(s) when the table has one, else by every
 * column. Undefined when no row gives a usable condition.
 */
export function buildRowsWhereClause(rows: readonly Record<string, unknown>[], columns: readonly ISqlTableColumn[]): string | undefined {
	const pk = columns.filter(c => c.primaryKey && String(c.name ?? '').trim()).map(c => c.name);
	const conditions = new Set<string>();
	for (const row of rows) {
		if (!row || typeof row !== 'object') {
			continue;
		}
		const keys = pk.length > 0 ? pk : (columns.length > 0 ? columns.map(c => c.name) : Object.keys(row));
		const parts: string[] = [];
		for (const key of keys) {
			if (!String(key ?? '').trim()) {
				continue;
			}
			const value = row[key];
			parts.push(value === undefined || value === null ? `${quoteSqlIdent(key)} IS NULL` : `${quoteSqlIdent(key)} = ${sqlLiteral(value)}`);
		}
		if (parts.length > 0) {
			conditions.add(`(${parts.join(' AND ')})`);
		}
	}
	return conditions.size > 0 ? Array.from(conditions).join(' OR ') : undefined;
}

function where(tableName: string, dbPath: string): string {
	const server = parseDatabaseAddress(dbPath)?.address;
	const file = server ? describeDatabaseAddress(server) : String(dbPath || '').split(/[/\\]/).pop();
	return `table '${tableName}'${file ? ` (${file})` : ''}`;
}

/** The statements of a SQL text that change the database, as their verbs (e.g. ['INSERT', 'UPDATE']). */
export function writingSqlVerbs(sql: string, server?: ServerDatabaseKind): string[] {
	return writingSqlStatements(sql, server).map(sqlStatementVerb);
}

/** A run's SQL statement as a write (undefined when it only reads). */
export function planSqlStatementDbWrite(sql: string, tableName: string, dbPath: string): ITableDbWritePlan | undefined {
	const server = serverKindOf(dbPath);
	const verbs = writingSqlVerbs(sql, server);
	if (verbs.length === 0) {
		return undefined;
	}
	return { op: 'run_sql', action: 'query', sqlQuery: sql, statements: splitSqlStatements(sql, server), summary: `Run ${verbs.length} SQL statement(s) that change ${where(tableName, dbPath)}: ${verbs.join(', ')}` };
}

/** Columns the rows are written with: the table's columns, else the keys of the rows. */
function writeColumns(columns: readonly ISqlTableColumn[], rows: readonly Record<string, unknown>[]): ISqlTableColumn[] {
	const cols = effectiveTableColumns(columns);
	if (cols.length > 0) {
		return cols;
	}
	const names: string[] = [];
	for (const r of rows) {
		for (const k of Object.keys(r ?? {})) {
			if (!names.includes(k)) {
				names.push(k);
			}
		}
	}
	return names.map(name => ({ name, dataType: 'TEXT' }));
}

/** One statement per row: `INSERT` (insert), `INSERT OR REPLACE` (save / update of a table with a primary key), or an `INSERT ... WHERE NOT EXISTS` of the same row (save / update without one). */
export function buildRowWriteStatements(tableName: string, kind: 'insert' | 'upsert', columns: readonly ISqlTableColumn[], rows: readonly Record<string, unknown>[]): string[] {
	const cols = writeColumns(columns, rows);
	if (cols.length === 0) {
		return [];
	}
	const table = quoteSqlIdent(tableName);
	const colList = cols.map(c => quoteSqlIdent(c.name)).join(', ');
	const hasPk = cols.some(c => c.primaryKey);
	const out: string[] = [];
	for (const row of rows) {
		if (!row || typeof row !== 'object') {
			continue;
		}
		const values = cols.map(c => sqlCellLiteral(row[c.name], c.dataType));
		if (kind === 'insert') {
			out.push(`INSERT INTO ${table} (${colList}) VALUES (${values.join(', ')})`);
		} else if (hasPk) {
			out.push(`INSERT OR REPLACE INTO ${table} (${colList}) VALUES (${values.join(', ')})`);
		} else {
			const same = cols.map((c, i) => `${quoteSqlIdent(c.name)} IS ${values[i]}`).join(' AND ');
			out.push(`INSERT INTO ${table} (${colList}) SELECT ${values.join(', ')} WHERE NOT EXISTS (SELECT 1 FROM ${table} WHERE ${same})`);
		}
	}
	return out;
}

/**
 * CI-316, a database server: the statements that write `rows` into a table with the columns `before` (empty: the table does
 * not exist and is made from the card's columns). A column the table does not have is added only when a row has a value for it.
 */
export function serverTableWriteStatements(table: string, mode: 'insert' | 'upsert', before: readonly ISqlTableColumn[], cardColumns: readonly ISqlTableColumn[], rows: readonly Record<string, unknown>[], server: ServerDatabaseKind): string[] {
	const wanted = writeColumns([...cardColumns, ...writeColumns([], rows)], rows);
	const added = before.length === 0 ? wanted : wanted
		.filter(c => !before.some(b => b.name.toLowerCase() === c.name.toLowerCase()) && rows.some(r => r?.[c.name] !== undefined && r[c.name] !== null && r[c.name] !== ''))
		.map(c => ({ ...c, primaryKey: false }));
	const columns = [...before, ...added];
	return [
		...(added.length > 0 ? planTableHeaderUpdate(table, before, columns, undefined, server).statements : []),
		...serverRowWriteStatements(table, mode, columns, rows, server)
	];
}

export interface IOperateTableDbWriteInput {
	readonly op: string;
	readonly columns: readonly ISqlTableColumn[];
	/** The table's rows after the operation. */
	readonly rows: readonly Record<string, unknown>[];
	/** insert_rows: the new rows. */
	readonly insertedRows?: readonly Record<string, unknown>[];
	/** delete_rows: the rows removed. */
	readonly deletedRows?: readonly Record<string, unknown>[];
	readonly sqlQuery?: string;
	readonly tableName: string;
	readonly dbPath: string;
	/**
	 * The table's columns in the database now (from an inspection): `undefined` = not inspected, `[]` = no table yet.
	 * The statements then also create the table (rows) or hold the exact column changes (define_columns).
	 */
	readonly databaseColumns?: readonly ISqlTableColumn[];
	/** update_rows: the rows it changed or added. On a database server only these are written: the ticket's other rows may be older than the server's. */
	readonly updatedRows?: readonly Record<string, unknown>[];
}

/** The database write an operateTicketTable operation needs; undefined when it does not change the database. */
export function planOperateTableDbWrite(input: IOperateTableDbWriteInput): ITableDbWritePlan | undefined {
	const { op, tableName, dbPath } = input;
	const columns = input.columns.map(c => ({ ...c }));
	const rows = input.rows.map(r => ({ ...r }));
	const at = where(tableName, dbPath);
	const server = serverKindOf(dbPath);
	const table = server ? quoteServerTable(tableName, server) : quoteSqlIdent(tableName);
	// CI-316: a server knows its own columns (types, key, numbered columns) better than the card
	const known = input.databaseColumns?.length ? input.databaseColumns : columns;
	// rows into a table that does not exist yet: create it first (as the runner does)
	const rowStatements = (kind: 'insert' | 'upsert', rowsToWrite: readonly Record<string, unknown>[]): string[] => server
		? serverTableWriteStatements(tableName, kind, input.databaseColumns ?? columns, columns, rowsToWrite, server)
		: [
			...(input.databaseColumns && input.databaseColumns.length === 0 ? planTableHeaderUpdate(tableName, [], writeColumns(columns, rowsToWrite)).statements : []),
			...buildRowWriteStatements(tableName, kind, columns, rowsToWrite)
		];
	switch (op) {
		case 'define_columns': {
			const plan = planTableHeaderUpdate(tableName, input.databaseColumns ?? [], columns, undefined, server);
			return plan.statements.length > 0 || input.databaseColumns === undefined
				? { op, action: 'update_header', columns, rows: [], statements: plan.statements, summary: `Set the columns of ${at} (${columns.length} column(s))` }
				: undefined;
		}
		case 'insert_rows': {
			const inserted = (input.insertedRows ?? []).filter(r => r && typeof r === 'object').map(r => ({ ...r }));
			return inserted.length > 0
				? { op, action: 'insert', columns, rows: inserted, rowCount: inserted.length, statements: rowStatements('insert', inserted), summary: `Insert ${inserted.length} row(s) into ${at}` }
				: undefined;
		}
		case 'set_rows':
		case 'save_to_sqlite':
			return { op, action: 'save', columns, rows, rowCount: rows.length, statements: rowStatements('upsert', rows), summary: `Save ${rows.length} row(s) to ${at} (rows with the same key are replaced)` };
		case 'update_rows':
		case 'update_in_sqlite': {
			const changed = server && op === 'update_rows' && input.updatedRows ? input.updatedRows.map(r => ({ ...r })) : rows;
			return { op, action: 'update', columns, rows: changed, rowCount: changed.length, statements: rowStatements('upsert', changed), summary: `Update ${at} with ${changed.length} row(s) (matched by the primary key)` };
		}
		case 'delete_rows': {
			const deleted = (input.deletedRows ?? []).filter(r => r && typeof r === 'object');
			const whereClause = server ? serverRowsWhere(deleted, known, server) : buildRowsWhereClause(deleted, columns);
			if (server && deleted.length > 0 && !whereClause) {
				throw new Error(`Rows of table '${tableName}' can not be deleted one by one: it has no primary key, so other rows could be deleted too.`);
			}
			return whereClause ? { op, action: 'delete_data', whereClause, rowCount: deleted.length, statements: [`DELETE FROM ${table} WHERE ${whereClause}`], summary: `Delete ${deleted.length} row(s) from ${at}` } : undefined;
		}
		case 'clear_rows':
		case 'delete_from_sqlite':
			return { op, action: 'delete_data', statements: [`DELETE FROM ${table}`], summary: `Delete all rows from ${at}` };
		case 'sql_query': {
			const plan = planSqlStatementDbWrite(String(input.sqlQuery ?? ''), tableName, dbPath);
			return plan ? { ...plan, op } : undefined;
		}
		default:
			return undefined;
	}
}

/**
 * How a confirmed write runs: exactly the statements that were shown. Column changes run as one transaction
 * (`update_header` with those statements), everything else as a SQL script (`query`).
 */
export function confirmedTableDbWriteOperation(write: ITableDbWritePlan): { readonly action: 'update_header' | 'query'; readonly ddlStatements?: string[]; readonly sqlQuery?: string } {
	if (write.action === 'update_header') {
		return { action: 'update_header', ddlStatements: [...write.statements] };
	}
	return { action: 'query', sqlQuery: write.statements.map(st => /;\s*$/.test(st) ? st : `${st};`).join('\n') };
}

/** The statement list as shown: a count line and one statement per line. */
export function describeTableDbWriteStatements(statements: readonly string[]): string {
	return [`${statements.length} SQL statement(s):`, ...statements.map(st => st.replace(/\s*\n\s*/g, ' ').replace(/;\s*$/, '') + ';')].join('\n');
}

export interface ITableDbWriteDecisionInput {
	readonly op: string;
	readonly plan: ITableDbWritePlan | undefined;
	readonly autoWriteDb: boolean;
	/** The table is bound to a SQLite file (engine sqlite and a file path). */
	readonly bound: boolean;
	/** The caller passed sync_sqlite: false. */
	readonly syncDisabled?: boolean;
}

export interface ITableDbWriteDecision {
	/** `write`: write now; `pending`: keep it for a person; `none`: do not touch the database. */
	readonly mode: 'write' | 'pending' | 'none';
	readonly state: TableDbWriteState;
}

/**
 * What to do with the database for one operateTicketTable operation:
 * - reads (get_table, bind_sqlite, load_from_sqlite, a read-only sql_query) run as before;
 * - a table without a SQLite file: row operations change only the ticket's table; explicit SQLite operations run as
 *   before (sql_query then works on a temporary in-memory copy, the others report the missing file);
 * - sync_sqlite: false keeps row operations off the database;
 * - otherwise the option decides: on -> write now, off -> pending (Write to Database / Don't Write on the card).
 */
export function decideTableDbWrite(input: ITableDbWriteDecisionInput): ITableDbWriteDecision {
	const explicit = isExplicitTableDbOperation(input.op);
	if (READ_OPERATIONS.has(input.op)) {
		return { mode: input.op === 'get_table' ? 'none' : 'write', state: 'not_needed' };
	}
	if (!input.plan) {
		// a read-only sql_query still runs (it changes nothing)
		return input.op === 'sql_query' ? { mode: 'write', state: 'not_needed' } : { mode: 'none', state: 'not_needed' };
	}
	if (!input.bound) {
		return explicit ? { mode: 'write', state: 'not_bound' } : { mode: 'none', state: 'not_bound' };
	}
	if (input.syncDisabled && !explicit) {
		return { mode: 'none', state: 'sync_disabled' };
	}
	return input.autoWriteDb ? { mode: 'write', state: 'written' } : { mode: 'pending', state: 'pending_user_confirmation' };
}

/** Message for the AI when a change waits for the person. */
export function pendingTableDbWriteMessage(tableField: string, summary: string, statementCount: number): string {
	return `The change was made on the ticket's table '${tableField}' only. "${TABLE_AUTO_WRITE_DB_LABEL}" is off for this Data Table, so the database is not written: the write "${summary}" (${statementCount} SQL statement(s), listed in database_write_statements) waits on the card for the user to click "${TABLE_DB_WRITE_BUTTON.label}" or "${TABLE_DB_SKIP_BUTTON.label}". Do not retry it; tell the user it waits for their confirmation.`;
}

/** The pending writes stored in a table value (anything malformed is dropped). */
export function parsePendingTableDbWrites(raw: unknown): IPendingTableDbWrite[] {
	if (!Array.isArray(raw)) {
		return [];
	}
	const actions = new Set<string>(['save', 'update', 'insert', 'update_header', 'delete_data', 'query']);
	return raw.filter((p): p is IPendingTableDbWrite => !!p && typeof p === 'object'
		&& typeof (p as IPendingTableDbWrite).id === 'string'
		&& actions.has(String((p as IPendingTableDbWrite).action))
		&& typeof (p as IPendingTableDbWrite).summary === 'string'
		&& Array.isArray((p as IPendingTableDbWrite).statements));
}

let pendingCounter = 0;

export function createPendingTableDbWrite(plan: ITableDbWritePlan, ctx: { readonly by: string; readonly dbPath: string; readonly tableName: string; readonly now?: Date }): IPendingTableDbWrite {
	const now = ctx.now ?? new Date();
	return { ...plan, id: `dbw_${now.getTime()}_${++pendingCounter}`, at: now.toISOString(), by: ctx.by, dbPath: ctx.dbPath, tableName: ctx.tableName };
}

/** The ticket table's rows after a confirmed explicit write (delete_from_sqlite empties it, save / update take the DB rows). */
export function rowsAfterConfirmedWrite(op: string, rows: Record<string, unknown>[], resultRows: unknown): Record<string, unknown>[] {
	if (op === 'delete_from_sqlite') {
		return [];
	}
	if ((op === 'save_to_sqlite' || op === 'update_in_sqlite') && Array.isArray(resultRows)) {
		return resultRows as Record<string, unknown>[];
	}
	return rows;
}

/** One-line record of a person's choice (kept in the table value and the run record). */
export interface ITableDbWriteChoice {
	readonly choice: 'written' | 'skipped_by_user' | 'failed';
	readonly by: string;
	readonly at: string;
	readonly summary: string;
	/** The SQL statements that were confirmed (or skipped). */
	readonly statements?: readonly string[];
	readonly error?: string;
}

/** The parts of a stored table value a run keeps as they are (the ticket's option, waiting writes, page size, last choice). */
export function keptTableValueOf(value: Record<string, unknown>): Record<string, unknown> {
	const kept: Record<string, unknown> = {};
	for (const key of ['autoWriteDb', 'pendingDbWrites', 'pageSize', 'lastDbWrite', 'dbDrafts']) {
		if (value[key] !== undefined) {
			kept[key] = value[key];
		}
	}
	return kept;
}

/** Waiting text of a run paused at a Data Table. */
export function tableDbWriteWaitingPrompt(summary: string): string {
	return `Write to the database? ${summary}`;
}
