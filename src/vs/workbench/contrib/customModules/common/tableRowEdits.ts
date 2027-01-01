/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ServerDatabaseKind } from '../../../../platform/databases/common/databaseAddress.js';
import { columnValueKind, quoteServerIdent, quoteServerTable } from '../../../../platform/databases/common/sqlDialect.js';
import { CREDENTIAL_MASK } from './credentialVault.js';
import { looksLikeSecretVariableName } from './browserCredentials.js';
import { ISqlStatementRecord, ISqlTableColumn, normalizeTableColumnType, quoteSqlIdent } from './tableSqlLog.js';
import { serverCellInput, serverEmptyInsert, serverPlaceholder } from './serverTableSql.js';

/**
 * CI-133: rows of the Data Table card are edited by hand again. The edits are staged on the card; "Save changes" turns
 * them into parameterized INSERT / UPDATE / DELETE statements (this module, the pure part), shows them, and runs them in
 * one transaction that is rolled back on any failure. Every saved (or failed) change set is written to the ticket's
 * work log through the CI-54 logging.
 */

/** How a row of the table is told apart from the others. */
export type TableRowKeyKind = 'primary_key' | 'rowid' | 'none';

export interface ITableRowKey {
	readonly kind: TableRowKeyKind;
	/** `primary_key`: the primary key column(s), in key order. */
	readonly columns: readonly string[];
	/** `rowid`: the name that reaches the row id (`rowid`, `_rowid_` or `oid`, the first one no column uses). */
	readonly rowidName?: string;
	/** `none`: why the rows stay read-only, in plain words. */
	readonly reason?: string;
}

export const TABLE_ROW_KEY_UNKNOWN_REASON = 'Rows can not be told apart safely in this table, so they stay read-only here.';

/** The key info the SQLite runner reports, made safe (anything unexpected counts as `none`). */
export function parseTableRowKey(raw: unknown): ITableRowKey {
	const o = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
	const columns = Array.isArray(o.columns) ? o.columns.filter((c): c is string => typeof c === 'string' && c.trim() !== '') : [];
	if (o.kind === 'primary_key' && columns.length > 0) {
		return { kind: 'primary_key', columns };
	}
	if (o.kind === 'rowid' && typeof o.rowidName === 'string' && /^(rowid|_rowid_|oid)$/i.test(o.rowidName)) {
		return { kind: 'rowid', columns: [], rowidName: o.rowidName };
	}
	return { kind: 'none', columns: [], reason: typeof o.reason === 'string' && o.reason.trim() ? o.reason : TABLE_ROW_KEY_UNKNOWN_REASON };
}

/** One staged change of the card. */
export interface ITableRowChange {
	readonly kind: 'insert' | 'update' | 'delete';
	/** update / delete: the row as it was loaded from the database. */
	readonly original?: Readonly<Record<string, unknown>>;
	/** update / delete on a `rowid` table: the row id the runner reported for it. */
	readonly rowid?: number;
	/** insert: every cell typed in the new row; update: only the changed cells. The text the user typed. */
	readonly cells?: Readonly<Record<string, string>>;
	/** For messages, e.g. "Row 3" or "New row 1". */
	readonly label: string;
}

/** One statement of a row change set: parameterized, with how many rows it must change. */
export interface ITableRowStatement {
	readonly sql: string;
	readonly params: readonly unknown[];
	/** Column names of the parameters (masking secret-looking columns in the log). */
	readonly paramNames: readonly string[];
	/** CI-316, a database server: the column type of each parameter. */
	readonly paramTypes?: readonly (string | undefined)[];
	/** The statement must change exactly this many rows, else the whole change set is rolled back. */
	readonly expectRows: number;
	/** e.g. "Row 3" or "New row 1". */
	readonly label: string;
}

export interface ITableRowEditPlan {
	readonly statements: ITableRowStatement[];
	/** Problems found before saving (nothing runs while there is one). */
	readonly errors: string[];
	readonly inserts: number;
	readonly updates: number;
	readonly deletes: number;
}

/** The text a cell shows (and is edited as). */
export function tableCellText(value: unknown): string {
	if (value === undefined || value === null) {
		return '';
	}
	if (typeof value === 'object') {
		try {
			return JSON.stringify(value);
		} catch {
			return String(value);
		}
	}
	return String(value);
}

/** Cells of this type can not be edited on the card (binary data). */
export function isReadOnlyCellType(dataType?: string, server?: ServerDatabaseKind): boolean {
	return server ? columnValueKind(dataType, server) === 'binary' : normalizeTableColumnType(dataType) === 'BLOB';
}

/** The only INTEGER primary key of a rowid table: SQLite gives a new row its number when the cell is left empty. */
function isAutoIdColumn(col: ISqlTableColumn, key: ITableRowKey): boolean {
	return key.kind === 'primary_key' && key.columns.length === 1 && key.columns[0] === col.name && normalizeTableColumnType(col.dataType) === 'INTEGER';
}

function isKeyColumn(col: ISqlTableColumn, key: ITableRowKey): boolean {
	return Boolean(col.primaryKey) || (key.kind === 'primary_key' && key.columns.includes(col.name));
}

export type CellInputResult =
	| { readonly kind: 'value'; readonly value: unknown }
	/** insert only: leave the column out, so the database fills it (new id or its default). */
	| { readonly kind: 'omit' }
	| { readonly kind: 'error'; readonly error: string };

/**
 * The value to store for the text typed in a cell, by the column type. Empty text is NULL only when the column takes
 * NULL; in a new row it is left to the database when the column has a default or is the auto-numbered id.
 */
export function cellInputValue(text: string, col: ISqlTableColumn, key: ITableRowKey, mode: 'insert' | 'update', server?: ServerDatabaseKind): CellInputResult {
	if (server) {
		return serverCellInput(text, col, isKeyColumn(col, key), mode, server);
	}
	const name = col.name;
	const type = normalizeTableColumnType(col.dataType);
	if (type === 'BLOB') {
		return mode === 'insert' && text === '' ? { kind: 'omit' } : { kind: 'error', error: `"${name}" holds binary data (BLOB) and can not be edited here.` };
	}
	const isTextType = type === 'TEXT' || type === 'VARCHAR(255)';
	// an empty cell (for text columns only truly empty: spaces typed in a text cell are kept)
	if (text === '' || (!isTextType && text.trim() === '')) {
		if (mode === 'insert') {
			if (isAutoIdColumn(col, key)) {
				return { kind: 'omit' };
			}
			if (col.defaultValue !== undefined && col.defaultValue !== null && String(col.defaultValue) !== '') {
				return { kind: 'omit' };
			}
		}
		if (isKeyColumn(col, key)) {
			return { kind: 'error', error: `"${name}" is the primary key and can not be empty.` };
		}
		if (col.nullable === false) {
			return { kind: 'error', error: `"${name}" can not be empty (the column does not allow NULL).` };
		}
		return { kind: 'value', value: null };
	}
	const t = text.trim();
	switch (type) {
		case 'INTEGER': {
			if (!/^[+-]?\d+$/.test(t)) {
				return { kind: 'error', error: `"${name}" needs a whole number (INTEGER), not "${text}".` };
			}
			const n = Number(t);
			if (!Number.isSafeInteger(n)) {
				return { kind: 'error', error: `"${name}": ${t} is too large to store safely from here.` };
			}
			return { kind: 'value', value: n };
		}
		case 'REAL':
		case 'NUMERIC': {
			const n = Number(t);
			if (!Number.isFinite(n) || !/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) {
				return { kind: 'error', error: `"${name}" needs a number (${type}), not "${text}".` };
			}
			return { kind: 'value', value: n };
		}
		case 'BOOLEAN': {
			const low = t.toLowerCase();
			if (['1', 'true', 'yes', 'on'].includes(low)) {
				return { kind: 'value', value: 1 };
			}
			if (['0', 'false', 'no', 'off'].includes(low)) {
				return { kind: 'value', value: 0 };
			}
			return { kind: 'error', error: `"${name}" needs true or false (BOOLEAN; also 1 / 0, yes / no), not "${text}".` };
		}
		case 'JSON': {
			try {
				JSON.parse(t);
			} catch {
				return { kind: 'error', error: `"${name}" needs valid JSON, not "${text}".` };
			}
			return { kind: 'value', value: text };
		}
		default:
			// TEXT, VARCHAR, DATE, DATETIME: stored as typed
			return { kind: 'value', value: text };
	}
}

function whereByKey(change: ITableRowChange, key: ITableRowKey, quote: (name: string) => string, placeholder: (index: number, name: string) => string): { sql: string; params: unknown[]; names: string[] } | string {
	if (key.kind === 'rowid') {
		if (typeof change.rowid !== 'number' || !Number.isSafeInteger(change.rowid)) {
			return `${change.label}: its row id is unknown; click "Query Data" to load the rows again.`;
		}
		return { sql: `${key.rowidName} = ?`, params: [change.rowid], names: [key.rowidName!] };
	}
	if (key.kind === 'primary_key') {
		const parts: string[] = [];
		const params: unknown[] = [];
		const names: string[] = [];
		for (const k of key.columns) {
			const v = change.original?.[k];
			if (v === undefined || v === null) {
				parts.push(`${quote(k)} IS NULL`);
			} else if (typeof v === 'object') {
				return `${change.label}: the primary key "${k}" has a value that can not be matched safely.`;
			} else {
				parts.push(`${quote(k)} = ${placeholder(params.length, k)}`);
				params.push(v);
				names.push(k);
			}
		}
		return { sql: parts.join(' AND '), params, names };
	}
	return key.reason || TABLE_ROW_KEY_UNKNOWN_REASON;
}

/**
 * The statements of a change set: DELETEs first (they free key values), then UPDATEs, then INSERTs. Every UPDATE and
 * DELETE finds its row by the primary key (or the row id) as loaded, and must change exactly one row. `server` (CI-316):
 * in the SQL of that database server, with every value as text and its column type.
 */
export function planTableRowEdits(table: string, columns: readonly ISqlTableColumn[], key: ITableRowKey, changes: readonly ITableRowChange[], server?: ServerDatabaseKind): ITableRowEditPlan {
	const errors: string[] = [];
	const statements: ITableRowStatement[] = [];
	const counts = { inserts: 0, updates: 0, deletes: 0 };
	if (key.kind === 'none') {
		return { statements, errors: changes.length ? [key.reason || TABLE_ROW_KEY_UNKNOWN_REASON] : [], ...counts };
	}
	const quote = server ? (name: string) => quoteServerIdent(name, server) : quoteSqlIdent;
	const colByName = new Map(columns.map(c => [c.name, c]));
	const placeholder = server ? (index: number, name: string) => serverPlaceholder(index + 1, server, colByName.get(name)?.dataType) : () => '?';
	const tbl = server ? quoteServerTable(table, server) : quoteSqlIdent(table);
	const typed = (params: readonly unknown[], names: readonly string[]) => server
		? { params: params.map(v => v === null || v === undefined ? null : String(v)), paramNames: names, paramTypes: names.map(n => colByName.get(n)?.dataType) }
		: { params, paramNames: names };
	const ordered = [...changes.filter(c => c.kind === 'delete'), ...changes.filter(c => c.kind === 'update'), ...changes.filter(c => c.kind === 'insert')];
	for (const change of ordered) {
		if (change.kind === 'delete') {
			const where = whereByKey(change, key, quote, placeholder);
			if (typeof where === 'string') {
				errors.push(where);
				continue;
			}
			statements.push({ sql: `DELETE FROM ${tbl} WHERE ${where.sql}`, ...typed(where.params, where.names), expectRows: 1, label: change.label });
			counts.deletes++;
		} else if (change.kind === 'update') {
			const sets: string[] = [];
			const params: unknown[] = [];
			const names: string[] = [];
			for (const [name, text] of Object.entries(change.cells ?? {})) {
				const col = colByName.get(name);
				if (!col) {
					errors.push(`${change.label}: the column "${name}" is not in the table.`);
					continue;
				}
				const v = cellInputValue(text, col, key, 'update', server);
				if (v.kind === 'error') {
					errors.push(`${change.label}: ${v.error}`);
				} else if (v.kind === 'value') {
					sets.push(`${quote(name)} = ${placeholder(params.length, name)}`);
					params.push(v.value);
					names.push(name);
				}
			}
			if (!sets.length) {
				continue;
			}
			const where = whereByKey(change, key, quote, (i, name) => placeholder(params.length + i, name));
			if (typeof where === 'string') {
				errors.push(where);
				continue;
			}
			statements.push({ sql: `UPDATE ${tbl} SET ${sets.join(', ')} WHERE ${where.sql}`, ...typed([...params, ...where.params], [...names, ...where.names]), expectRows: 1, label: change.label });
			counts.updates++;
		} else {
			const cols: string[] = [];
			const params: unknown[] = [];
			for (const col of columns) {
				const v = cellInputValue(change.cells?.[col.name] ?? '', col, key, 'insert', server);
				if (v.kind === 'error') {
					errors.push(`${change.label}: ${v.error}`);
				} else if (v.kind === 'value') {
					cols.push(col.name);
					params.push(v.value);
				}
			}
			const sql = cols.length
				? `INSERT INTO ${tbl} (${cols.map(quote).join(', ')}) VALUES (${cols.map((name, i) => placeholder(i, name)).join(', ')})`
				: server ? serverEmptyInsert(table, columns, server) : `INSERT INTO ${tbl} DEFAULT VALUES`;
			statements.push({ sql, ...typed(params, cols), expectRows: 1, label: change.label });
			counts.inserts++;
		}
	}
	return { statements: errors.length ? [] : statements, errors, ...counts };
}

function dialogValue(v: unknown, name: string | undefined): string {
	if (name && looksLikeSecretVariableName(name) && v !== null && v !== undefined && v !== '') {
		return JSON.stringify(CREDENTIAL_MASK);
	}
	const s = v === undefined ? 'null' : JSON.stringify(v) ?? 'null';
	return s.length > 120 ? `${s.slice(0, 120)}...` : s;
}

/** The statements as the confirm dialog lists them: numbered SQL, each with its values (secret-looking columns masked). */
export function describeTableRowStatements(statements: readonly ITableRowStatement[]): string {
	return statements.map((st, i) => {
		const values = st.params.length ? `\n   values: [${st.params.map((p, j) => dialogValue(p, st.paramNames[j])).join(', ')}]` : '';
		return `${i + 1}. ${st.sql}${values}`;
	}).join('\n');
}

/** "2 new rows, 1 changed row, 1 deleted row" */
export function describeTableRowCounts(plan: Pick<ITableRowEditPlan, 'inserts' | 'updates' | 'deletes'>): string {
	const part = (n: number, one: string, many: string) => n > 0 ? `${n} ${n === 1 ? one : many}` : '';
	return [part(plan.inserts, 'new row', 'new rows'), part(plan.updates, 'changed row', 'changed rows'), part(plan.deletes, 'deleted row', 'deleted rows')].filter(Boolean).join(', ') || 'no changes';
}

/** Statements are only INSERT / UPDATE / DELETE on rows (anything else is refused by the runtime). */
export function isRowEditStatement(sql: string): boolean {
	return /^\s*(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s/i.test(sql) && !sql.includes(';');
}

/**
 * The statement records of a change set that failed before the runner reported any statement (e.g. the file could not
 * be opened): every statement is listed as not run, the first with the error, so the failed attempt is still logged.
 */
export function rowEditFailureRecords(statements: readonly ITableRowStatement[], error: string): ISqlStatementRecord[] {
	return statements.map((st, i) => ({ sql: st.sql, params: st.params, paramNames: st.paramNames, error: i === 0 ? error : 'Not run (the change set was stopped)' }));
}
