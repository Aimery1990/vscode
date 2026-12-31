/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { databaseKindOf, databaseLabel, ServerDatabaseKind } from '../../../../platform/databases/common/databaseAddress.js';
import { classifyServerSql, serverColumnType, splitServerSql } from '../../../../platform/databases/common/sqlDialect.js';
import { CREDENTIAL_MASK, maskCredentialSecrets } from './credentialVault.js';
import { looksLikeSecretVariableName } from './browserCredentials.js';
import { serverHeaderStatements } from './serverTableSql.js';

/** CI-316: the kind of database server a card's database path names; undefined for a SQLite file. */
export function serverKindOf(dbPath: string | undefined): ServerDatabaseKind | undefined {
	const kind = databaseKindOf(dbPath);
	return kind === 'sqlite' ? undefined : kind;
}

/**
 * CI-54: the Data Table component writes every SQL statement it runs against its database into the ticket's work log
 * (not the data itself). This module is the pure part: the DDL plan of "Apply columns to database" and the work-log
 * entry of one action.
 */

// ---------------------------------------------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------------------------------------------

/** What a statement does: `read` (SELECT ...), `write` (INSERT / UPDATE / DELETE ...) or `ddl` (CREATE / ALTER / DROP). */
export type SqlStatementKind = 'read' | 'write' | 'ddl';

/** One statement the SQLite runner executed (reported back by the runner, in execution order). */
export interface ISqlStatementRecord {
	readonly sql: string;
	/** Parameters of a single execution. */
	readonly params?: readonly unknown[];
	/** executemany: the first parameter rows (a sample) ... */
	readonly paramRows?: readonly (readonly unknown[])[];
	/** ... and how many parameter rows there were in all. */
	readonly paramRowCount?: number;
	/** Column names of the parameters, in order (used to mask secret-looking columns). */
	readonly paramNames?: readonly string[];
	/** Rows changed (INSERT / UPDATE / DELETE); -1 or absent when SQLite does not say. */
	readonly rowCount?: number;
	/** Rows returned by a query (the rows themselves are never logged). */
	readonly resultRows?: number;
	/** Set when this statement failed. */
	readonly error?: string;
}

const READ_START = /^(SELECT|WITH|EXPLAIN|VALUES|PRAGMA)\b/i;
const DDL_START = /^(CREATE|ALTER|DROP)\b/i;

function stripLeadingComments(sql: string): string {
	let s = sql.trim();
	for (; ;) {
		if (s.startsWith('--')) {
			const nl = s.indexOf('\n');
			s = nl < 0 ? '' : s.slice(nl + 1).trim();
		} else if (s.startsWith('/*')) {
			const end = s.indexOf('*/');
			s = end < 0 ? '' : s.slice(end + 2).trim();
		} else {
			return s;
		}
	}
}

/** Read, write or DDL, from the statement text. A `PRAGMA x = y` or a CTE that writes counts as a write. */
export function classifySqlStatement(sql: string, server?: ServerDatabaseKind): SqlStatementKind {
	if (server) {
		return classifyServerSql(sql, server);
	}
	const s = stripLeadingComments(sql);
	if (DDL_START.test(s)) {
		return 'ddl';
	}
	if (READ_START.test(s)) {
		if (/^PRAGMA\b[^;]*=/i.test(s)) {
			return 'write';
		}
		if (/^WITH\b/i.test(s) && /\b(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(s)) {
			return 'write';
		}
		return 'read';
	}
	return 'write';
}

/** The leading verb(s), e.g. `INSERT`, `ALTER TABLE`, `CREATE TABLE`, `DELETE`. */
export function sqlStatementVerb(sql: string): string {
	const s = stripLeadingComments(sql);
	const m = /^(\w+)(?:\s+(?:OR\s+\w+\s+)?(\w+))?/i.exec(s);
	if (!m) {
		return 'SQL';
	}
	const first = m[1].toUpperCase();
	const second = (m[2] || '').toUpperCase();
	if (first === 'ALTER' && second === 'TABLE') {
		const op = /^ALTER\s+TABLE\s+(?:"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|\S+)\s+(ADD(?:\s+COLUMN)?|RENAME\s+(?:COLUMN|TO)|RENAME|DROP(?:\s+COLUMN)?)\b/i.exec(s);
		if (op) {
			const o = op[1].toUpperCase().replace(/\s+/g, ' ');
			return `ALTER TABLE ${o === 'ADD' ? 'ADD COLUMN' : o === 'DROP' ? 'DROP COLUMN' : o === 'RENAME' ? 'RENAME COLUMN' : o}`;
		}
	}
	if ((first === 'CREATE' || first === 'ALTER' || first === 'DROP') && second) {
		return `${first} ${second}`;
	}
	if (first === 'INSERT' && /^INSERT\s+OR\s+REPLACE\b/i.test(s)) {
		return 'INSERT OR REPLACE';
	}
	return first;
}

// ---------------------------------------------------------------------------------------------------------------
// Columns and the DDL plan of "Apply columns to database"
// ---------------------------------------------------------------------------------------------------------------

export interface ISqlTableColumn {
	readonly id?: string;
	readonly name: string;
	readonly dataType?: string;
	readonly primaryKey?: boolean;
	readonly nullable?: boolean;
	readonly defaultValue?: string;
	// CI-316: a column of a database server (see IDatabaseColumn)
	readonly autoValue?: boolean;
	readonly generated?: boolean;
	readonly definitionRest?: string;
	readonly primaryKeyName?: string;
}

/** The same normalization as the Data Table card (SQLite affinity names the card offers). */
export function normalizeTableColumnType(dt?: string): string {
	const raw = (dt || 'TEXT').trim().toUpperCase();
	if (raw.includes('INT')) { return 'INTEGER'; }
	if (raw.includes('CHAR') || raw.includes('CLOB') || raw.includes('TEXT')) {
		return raw.startsWith('VARCHAR') ? 'VARCHAR(255)' : 'TEXT';
	}
	if (raw.includes('BLOB')) { return 'BLOB'; }
	if (raw.includes('REAL') || raw.includes('FLOA') || raw.includes('DOUB')) { return 'REAL'; }
	if (raw.includes('BOOL')) { return 'BOOLEAN'; }
	if (raw.includes('DATETIME') || raw.includes('TIMESTAMP')) { return 'DATETIME'; }
	if (raw.includes('DATE')) { return 'DATE'; }
	if (raw.includes('JSON')) { return 'JSON'; }
	if (raw.includes('NUM') || raw.includes('DEC')) { return 'NUMERIC'; }
	return 'TEXT';
}

/** The type as the card's database writes it: one of the ten SQLite names, or the server's own type. */
export function tableColumnType(dt: string | undefined, server?: ServerDatabaseKind): string {
	return server ? serverColumnType(dt, server) : normalizeTableColumnType(dt);
}

/** SQLite identifier quoting: `"name"` with inner quotes doubled. */
export function quoteSqlIdent(name: string): string {
	const s = String(name ?? '').trim() || 'col';
	return `"${s.replace(/"/g, '""')}"`;
}

/** `name TYPE`, `name TYPE PK`, ... for the log and the confirm dialog. */
export function describeTableColumns(cols: readonly ISqlTableColumn[] | undefined, server?: ServerDatabaseKind): string {
	if (!cols || cols.length === 0) {
		return '(none)';
	}
	return cols.map(c => `${c.name} ${tableColumnType(c.dataType, server)}${c.primaryKey ? ' PK' : ''}`).join(', ');
}

/** Columns without empty or repeated (case-insensitive) names, as the runner treats them. */
export function effectiveTableColumns(cols: readonly ISqlTableColumn[]): ISqlTableColumn[] {
	const seen = new Set<string>();
	const out: ISqlTableColumn[] = [];
	for (const c of cols) {
		const name = String(c?.name ?? '').trim();
		if (!name || seen.has(name.toLowerCase())) {
			continue;
		}
		seen.add(name.toLowerCase());
		out.push({ ...c, name });
	}
	return out;
}

export type TableHeaderPlanKind = 'none' | 'create' | 'alter' | 'rebuild';

export interface ITableHeaderPlan {
	readonly kind: TableHeaderPlanKind;
	/** The exact statements to execute, in order (in one transaction). */
	readonly statements: string[];
	/** Drops, renames or rebuilds (retype / primary key / order): ask before running. */
	readonly destructive: boolean;
	readonly added: string[];
	readonly dropped: string[];
	readonly renamed: { from: string; to: string }[];
	readonly retyped: string[];
	readonly primaryKeyChanged: boolean;
	readonly reordered: boolean;
	/** Why nothing can be applied (e.g. no columns). */
	readonly error?: string;
}

/** The suffix of the temporary table of a rebuild. */
export const TABLE_REBUILD_SUFFIX = '__rebuild';

function columnDefinition(c: ISqlTableColumn, singlePk: boolean, keepConstraintsOf?: ISqlTableColumn): string {
	let part = `${quoteSqlIdent(c.name)} ${normalizeTableColumnType(c.dataType)}`;
	if (singlePk && c.primaryKey) {
		part += ' PRIMARY KEY';
	}
	if (keepConstraintsOf) {
		// a rebuild keeps the NOT NULL / DEFAULT the column had in the database
		if (keepConstraintsOf.nullable === false && !c.primaryKey) {
			part += ' NOT NULL';
		}
		const dflt = keepConstraintsOf.defaultValue;
		if (dflt !== undefined && dflt !== null && String(dflt).trim() !== '') {
			part += ` DEFAULT ${String(dflt).trim()}`;
		}
	}
	return part;
}

function createTableSql(table: string, cols: readonly ISqlTableColumn[], constraintsFrom?: ReadonlyMap<ISqlTableColumn, ISqlTableColumn>): string {
	const pkCols = cols.filter(c => c.primaryKey);
	const parts = cols.map(c => columnDefinition(c, pkCols.length === 1, constraintsFrom?.get(c)));
	if (pkCols.length > 1) {
		parts.push(`PRIMARY KEY (${pkCols.map(c => quoteSqlIdent(c.name)).join(', ')})`);
	}
	return `CREATE TABLE ${quoteSqlIdent(table)} (${parts.join(', ')})`;
}

/**
 * The statements that make table `table` (columns `before` in the database; `undefined` / empty: the table does not
 * exist) have the columns `after`:
 * - no table: `CREATE TABLE`;
 * - only added / renamed / dropped columns: `ALTER TABLE ... ADD COLUMN / RENAME COLUMN / DROP COLUMN`;
 * - a changed type or primary key, a dropped primary-key column or a new column order (SQLite can not alter these in
 *   place): a rebuild (`CREATE TABLE t__rebuild`, `INSERT INTO t__rebuild ... SELECT ... FROM t`, `DROP TABLE t`,
 *   `ALTER TABLE t__rebuild RENAME TO t`), which keeps the rows of every kept column.
 * `renames` maps an `after` column name (any case) to its name in the database (the card records it when a column is
 * renamed); without it a renamed column is a drop plus an add.
 * `server` (CI-316): the same for a table of a database server, in its own SQL (a new column order is not applied).
 */
export function planTableHeaderUpdate(table: string, before: readonly ISqlTableColumn[] | undefined, afterInput: readonly ISqlTableColumn[], renames?: ReadonlyMap<string, string>, server?: ServerDatabaseKind): ITableHeaderPlan {
	const after = effectiveTableColumns(afterInput);
	const none = (error?: string): ITableHeaderPlan => ({ kind: 'none', statements: [], destructive: false, added: [], dropped: [], renamed: [], retyped: [], primaryKeyChanged: false, reordered: false, error });
	if (after.length === 0) {
		return none('The table needs at least one column.');
	}
	const beforeCols = effectiveTableColumns(before ?? []);
	if (beforeCols.length === 0) {
		return { kind: 'create', statements: server ? serverHeaderStatements(table, server, [], after, []) : [createTableSql(table, after)], destructive: false, added: after.map(c => c.name), dropped: [], renamed: [], retyped: [], primaryKeyChanged: false, reordered: false };
	}

	// match every `after` column to a database column: same name first, then a recorded rename
	const beforeByLower = new Map(beforeCols.map((c, i) => [c.name.toLowerCase(), i] as const));
	const afterNamesLower = new Set(after.map(c => c.name.toLowerCase()));
	const matched: (number | undefined)[] = after.map(c => beforeByLower.get(c.name.toLowerCase()));
	const used = new Set(matched.filter((i): i is number => i !== undefined));
	after.forEach((c, ai) => {
		if (matched[ai] !== undefined || !renames) {
			return;
		}
		let from: string | undefined;
		for (const [k, v] of renames) {
			if (k.toLowerCase() === c.name.toLowerCase()) {
				from = v;
			}
		}
		const bi = from !== undefined ? beforeByLower.get(from.toLowerCase()) : undefined;
		if (bi !== undefined && !used.has(bi) && !afterNamesLower.has(beforeCols[bi].name.toLowerCase())) {
			matched[ai] = bi;
			used.add(bi);
		}
	});

	const added = after.filter((_, ai) => matched[ai] === undefined).map(c => c.name);
	const droppedCols = beforeCols.filter((_, bi) => !used.has(bi));
	const dropped = droppedCols.map(c => c.name);
	const renamed: { from: string; to: string }[] = [];
	const retyped: string[] = [];
	let primaryKeyChanged = droppedCols.some(c => c.primaryKey) || after.some((c, ai) => matched[ai] === undefined && c.primaryKey);
	after.forEach((c, ai) => {
		const bi = matched[ai];
		if (bi === undefined) {
			return;
		}
		const b = beforeCols[bi];
		if (b.name !== c.name) {
			renamed.push({ from: b.name, to: c.name });
		}
		if (tableColumnType(b.dataType, server) !== tableColumnType(c.dataType, server)) {
			retyped.push(c.name);
		}
		if (Boolean(b.primaryKey) !== Boolean(c.primaryKey)) {
			primaryKeyChanged = true;
		}
	});
	// order: kept columns keep their relative order and new ones come last (ADD COLUMN appends)
	let reordered = false;
	let lastBi = -1;
	let seenAdded = false;
	after.forEach((_, ai) => {
		const bi = matched[ai];
		if (bi === undefined) {
			seenAdded = true;
			return;
		}
		if (!server && (bi < lastBi || seenAdded)) {
			reordered = true;
		}
		lastBi = bi;
	});

	if (!added.length && !dropped.length && !renamed.length && !retyped.length && !primaryKeyChanged && !reordered) {
		return none();
	}
	if (server) {
		const statements = serverHeaderStatements(table, server, beforeCols, after, matched, { primaryKeyChanged, retyped });
		return { kind: 'alter', statements, destructive: dropped.length > 0 || renamed.length > 0 || retyped.length > 0 || primaryKeyChanged, added, dropped, renamed, retyped, primaryKeyChanged, reordered };
	}
	const t = quoteSqlIdent(table);
	if (retyped.length || primaryKeyChanged || reordered) {
		const tmp = `${table}${TABLE_REBUILD_SUFFIX}`;
		const constraintsFrom = new Map<ISqlTableColumn, ISqlTableColumn>();
		after.forEach((c, ai) => {
			const bi = matched[ai];
			if (bi !== undefined) {
				constraintsFrom.set(c, beforeCols[bi]);
			}
		});
		const statements = [createTableSql(tmp, after, constraintsFrom)];
		const kept = after.map((c, ai) => ({ c, bi: matched[ai] })).filter((x): x is { c: ISqlTableColumn; bi: number } => x.bi !== undefined);
		if (kept.length) {
			statements.push(`INSERT INTO ${quoteSqlIdent(tmp)} (${kept.map(k => quoteSqlIdent(k.c.name)).join(', ')}) SELECT ${kept.map(k => quoteSqlIdent(beforeCols[k.bi].name)).join(', ')} FROM ${t}`);
		}
		statements.push(`DROP TABLE ${t}`);
		statements.push(`ALTER TABLE ${quoteSqlIdent(tmp)} RENAME TO ${t}`);
		return { kind: 'rebuild', statements, destructive: true, added, dropped, renamed, retyped, primaryKeyChanged, reordered };
	}
	const statements: string[] = [];
	for (const d of dropped) {
		statements.push(`ALTER TABLE ${t} DROP COLUMN ${quoteSqlIdent(d)}`);
	}
	for (const r of renamed) {
		statements.push(`ALTER TABLE ${t} RENAME COLUMN ${quoteSqlIdent(r.from)} TO ${quoteSqlIdent(r.to)}`);
	}
	after.forEach((c, ai) => {
		if (matched[ai] === undefined) {
			statements.push(`ALTER TABLE ${t} ADD COLUMN ${quoteSqlIdent(c.name)} ${normalizeTableColumnType(c.dataType)}`);
		}
	});
	return { kind: 'alter', statements, destructive: dropped.length > 0 || renamed.length > 0, added, dropped, renamed, retyped, primaryKeyChanged, reordered };
}

/** The confirm-dialog text of a destructive plan: what changes, then the exact statements. */
export function describeTableHeaderPlan(table: string, plan: ITableHeaderPlan, server?: ServerDatabaseKind): string {
	const lines: string[] = [];
	if (plan.dropped.length) { lines.push(`Drop column(s): ${plan.dropped.join(', ')} (their data is deleted)`); }
	if (plan.renamed.length) { lines.push(`Rename column(s): ${plan.renamed.map(r => `${r.from} -> ${r.to}`).join(', ')}`); }
	if (plan.retyped.length) { lines.push(`Change type of: ${plan.retyped.join(', ')}`); }
	if (plan.primaryKeyChanged) { lines.push('Change the primary key'); }
	if (plan.reordered) { lines.push('Change the column order'); }
	if (plan.added.length) { lines.push(`Add column(s): ${plan.added.join(', ')}`); }
	if (plan.kind === 'rebuild') {
		lines.push('', `SQLite can not change this in place, so table '${table}' is rebuilt: its rows are copied into a new table. Indexes and triggers on the table are not kept.`);
	}
	if (server === 'mysql' || server === 'mariadb') {
		lines.push('', `${databaseLabel(server)} can not undo a change of a table's structure: once it has run, it stays.`);
	}
	lines.push('', 'Statements to execute:', ...plan.statements.map((s, i) => `${i + 1}. ${s};`));
	return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------
// The work-log entry
// ---------------------------------------------------------------------------------------------------------------

export type TableSqlActor = 'User' | 'AI Agent' | 'Workflow';

export interface ITableSqlLogContext {
	readonly actor: TableSqlActor;
	/** Agent / workflow name, when known. */
	readonly actorName?: string;
	/** The Data Table component (its label). */
	readonly component?: string;
	/** What ran the statements, e.g. "Apply columns to database", "Run SQL", "Workflow run". */
	readonly action: string;
	readonly dbPath: string;
	readonly table: string;
	readonly at: Date;
	readonly success: boolean;
	readonly error?: string;
	/** The statements were run in one transaction that was rolled back. */
	readonly rolledBack?: boolean;
	readonly beforeColumns?: readonly ISqlTableColumn[];
	readonly afterColumns?: readonly ISqlTableColumn[];
	/** Secret values to mask wherever they appear (CI-34). */
	readonly secrets?: readonly string[];
	/** CI-134: where the change was made when that is not a ticket, e.g. `Template designer, template "Job"`. */
	readonly source?: string;
}

/** The fields of an `IWorklogRecord` (ticketWorklogStorage) this entry fills. */
export interface ITableSqlWorkLogRecord {
	update_summary: string;
	update_details: string;
	update_by: string;
	actor_name?: string;
	entry_kind: string;
}

export const TABLE_SQL_ENTRY_KIND = 'table_sql';
/** Parameter rows of one executemany shown in the log. */
export const TABLE_SQL_LOG_PARAM_ROWS = 3;
/** Statements listed in one entry. */
export const TABLE_SQL_LOG_MAX_STATEMENTS = 50;
const MAX_STATEMENT_CHARS = 4000;
const MAX_PARAM_CHARS = 200;

function formatParamValue(v: unknown, name: string | undefined): string {
	if (name && looksLikeSecretVariableName(name) && v !== null && v !== undefined && v !== '') {
		return JSON.stringify(CREDENTIAL_MASK);
	}
	let s: string;
	if (v === undefined) {
		s = 'null';
	} else {
		try {
			s = JSON.stringify(v) ?? 'null';
		} catch {
			s = JSON.stringify(String(v));
		}
	}
	return s.length > MAX_PARAM_CHARS ? `${s.slice(0, MAX_PARAM_CHARS)}...` : s;
}

function formatParamRow(row: readonly unknown[], names: readonly string[] | undefined): string {
	return `[${row.map((v, i) => formatParamValue(v, names?.[i])).join(', ')}]`;
}

function inlineCode(text: string): string {
	const fence = text.includes('`') ? '``' : '`';
	const pad = fence.length > 1 ? ' ' : '';
	return `${fence}${pad}${text}${pad}${fence}`;
}

function statementOutcome(st: ISqlStatementRecord, kind: SqlStatementKind, rolledBack?: boolean): string {
	if (st.error) {
		return `Error: ${st.error}`;
	}
	// CI-133: a statement that ran before a later one failed was undone with the transaction
	const parts = [rolledBack ? 'OK, then rolled back' : 'OK'];
	if (kind === 'read' || st.resultRows !== undefined) {
		parts.push(`${st.resultRows ?? 0} row(s) returned`);
	} else if (kind === 'write' && typeof st.rowCount === 'number' && st.rowCount >= 0) {
		parts.push(`${st.rowCount} row(s) affected`);
	}
	return parts.join(' · ');
}

/**
 * The work-log entry of one action's statements, or `undefined` when there is nothing to log: no statement, only
 * read-only statements (SELECT / PRAGMA reads are not logged on their own), or an in-memory database.
 */
export function buildTableSqlWorkLog(statements: readonly ISqlStatementRecord[] | undefined, ctx: ITableSqlLogContext): ITableSqlWorkLogRecord | undefined {
	const all = (statements ?? []).filter(s => s && typeof s.sql === 'string' && s.sql.trim());
	if (!all.length || !ctx.dbPath || ctx.dbPath === ':memory:') {
		return undefined;
	}
	const server = serverKindOf(ctx.dbPath);
	const kinds = all.map(s => classifySqlStatement(s.sql, server));
	if (!kinds.some(k => k !== 'read')) {
		return undefined;
	}
	const mask = (text: string) => maskCredentialSecrets(text, ctx.secrets ?? []);
	const failed = !ctx.success || all.some(s => s.error);
	const affected = all.reduce((n, s, i) => n + (kinds[i] === 'write' && typeof s.rowCount === 'number' && s.rowCount > 0 ? s.rowCount : 0), 0);

	// summary: the verbs with counts, e.g. "ALTER TABLE ×2, INSERT"
	const verbCounts = new Map<string, number>();
	all.forEach((s, i) => {
		if (kinds[i] !== 'read') {
			const v = sqlStatementVerb(s.sql);
			verbCounts.set(v, (verbCounts.get(v) ?? 0) + 1);
		}
	});
	const verbs = [...verbCounts].map(([v, n]) => n > 1 ? `${v} ×${n}` : v).join(', ');
	const component = ctx.component ? `Data Table "${ctx.component}"` : 'Data Table';
	const errText = (ctx.error || all.find(s => s.error)?.error || 'failed').replace(/\s+/g, ' ').trim();
	const summary = failed
		? `${component}: SQL failed on table "${ctx.table}" (${verbs}): ${mask(errText).slice(0, 160)}`
		: `${component}: ${verbs} on table "${ctx.table}"${affected > 0 ? ` (${affected} row(s) affected)` : ''}`;

	const pad = (n: number) => String(n).padStart(2, '0');
	const d = ctx.at;
	const when = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
	const who = ctx.actorName ? `${ctx.actor} (${ctx.actorName})` : ctx.actor;
	const result = failed
		? `Error: ${errText}${ctx.rolledBack ? ' (rolled back: the database was not changed)' : ''}`
		: `Success${affected > 0 ? ` · ${affected} row(s) affected` : ''}`;
	const lines: string[] = [
		`- When: ${when}`,
		`- Who: ${who}`,
		...(ctx.source ? [`- Source: ${ctx.source}`] : []),
		`- Action: ${ctx.action}${ctx.component ? ` (${component})` : ''}`,
		`- Database: ${ctx.dbPath}`,
		`- Table: ${ctx.table}`,
		`- Result: ${result}`
	];
	if (ctx.beforeColumns !== undefined || ctx.afterColumns !== undefined) {
		lines.push(`- Columns before: ${describeTableColumns(ctx.beforeColumns, server)}`);
		lines.push(`- Columns after: ${describeTableColumns(ctx.afterColumns, server)}`);
	}
	lines.push('', `**Statements (${all.length})**`, '');
	all.slice(0, TABLE_SQL_LOG_MAX_STATEMENTS).forEach((st, i) => {
		let sqlText = st.sql.trim();
		if (sqlText.length > MAX_STATEMENT_CHARS) {
			sqlText = `${sqlText.slice(0, MAX_STATEMENT_CHARS)} ... [${sqlText.length - MAX_STATEMENT_CHARS} more characters]`;
		}
		const outcome = statementOutcome(st, kinds[i], failed && ctx.rolledBack);
		if (sqlText.includes('\n')) {
			lines.push(`${i + 1}. ${outcome}`, '', '   ```sql', ...sqlText.replace(/```/g, '\'\'\'').split('\n').map(l => `   ${l}`), '   ```');
		} else {
			lines.push(`${i + 1}. ${inlineCode(sqlText)} → ${outcome}`);
		}
		if (st.params && st.params.length) {
			lines.push(`   - Parameters: ${inlineCode(formatParamRow(st.params, st.paramNames))}`);
		}
		if (st.paramRows && st.paramRows.length) {
			const total = st.paramRowCount ?? st.paramRows.length;
			const shown = st.paramRows.slice(0, TABLE_SQL_LOG_PARAM_ROWS);
			const more = total - shown.length;
			lines.push(`   - Parameters (${total} row(s)${more > 0 ? `, first ${shown.length}` : ''}): ${shown.map(r => inlineCode(formatParamRow(r, st.paramNames))).join(', ')}${more > 0 ? ` ... and ${more} more` : ''}`);
		}
	});
	if (all.length > TABLE_SQL_LOG_MAX_STATEMENTS) {
		lines.push(`... and ${all.length - TABLE_SQL_LOG_MAX_STATEMENTS} more statement(s)`);
	}
	return {
		update_summary: mask(summary),
		update_details: mask(lines.join('\n')),
		update_by: ctx.actor,
		actor_name: ctx.actorName,
		entry_kind: TABLE_SQL_ENTRY_KIND
	};
}

// ---------------------------------------------------------------------------------------------------------------
// CI-134: the SQL Change Log (changes made outside any ticket)
// ---------------------------------------------------------------------------------------------------------------

/** True when at least one statement changes the database (INSERT / UPDATE / DELETE / CREATE / ALTER / DROP ...). */
export function hasWritingSqlStatements(statements: readonly ISqlStatementRecord[] | undefined, server?: ServerDatabaseKind): boolean {
	return (statements ?? []).some(s => s && typeof s.sql === 'string' && s.sql.trim() && classifySqlStatement(s.sql, server) !== 'read');
}

/** The SQL Change Log is `<AnyAgent global folder>/logs/sql_changes.md`. */
export const SQL_CHANGE_LOG_FOLDER = 'logs';
export const SQL_CHANGE_LOG_FILE = 'sql_changes.md';

/** The first lines of a new SQL Change Log file. */
export const SQL_CHANGE_LOG_HEADER = [
	'# SQL Change Log',
	'',
	'Every SQL statement that changed a database outside a ticket: the template designer, a template preview, a component',
	'run that does not belong to a ticket. Changes made for a ticket (its run, its workflow, its page, the AI tools) are in',
	'that ticket\'s work log instead. Read-only queries are not listed.',
	''
].join('\n');

/** One SQL Change Log entry (Markdown): `## <summary>` and the same lines as the ticket work-log entry. */
export function formatSqlChangeLogEntry(record: ITableSqlWorkLogRecord, reason?: string): string {
	const lines = ['', '---', '', `## ${record.update_summary}`, ''];
	if (reason) {
		lines.push(`- Logged here because: ${reason}`);
	}
	lines.push(record.update_details, '');
	return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------
// Page SQL is read-only
// ---------------------------------------------------------------------------------------------------------------

/** Splits a SQL script into statements at `;` outside quotes and comments. */
export function splitSqlStatements(sql: string, server?: ServerDatabaseKind): string[] {
	if (server) {
		return splitServerSql(sql, server);
	}
	const out: string[] = [];
	let buf = '';
	let i = 0;
	while (i < sql.length) {
		const ch = sql[i];
		const next = sql[i + 1];
		if (ch === '-' && next === '-') {
			const nl = sql.indexOf('\n', i);
			const end = nl < 0 ? sql.length : nl;
			buf += sql.slice(i, end);
			i = end;
		} else if (ch === '/' && next === '*') {
			const close = sql.indexOf('*/', i + 2);
			const end = close < 0 ? sql.length : close + 2;
			buf += sql.slice(i, end);
			i = end;
		} else if (ch === '\'' || ch === '"' || ch === '`') {
			let j = i + 1;
			while (j < sql.length) {
				if (sql[j] === ch) {
					if (sql[j + 1] === ch) { j += 2; continue; }
					break;
				}
				j++;
			}
			buf += sql.slice(i, j + 1);
			i = j + 1;
		} else if (ch === ';') {
			if (stripLeadingComments(buf)) { out.push(buf.trim()); }
			buf = '';
			i++;
		} else {
			buf += ch;
			i++;
		}
	}
	if (stripLeadingComments(buf)) { out.push(buf.trim()); }
	return out;
}

/** The statements of `sql` that would change the database (anything but a read). */
export function writingSqlStatements(sql: string, server?: ServerDatabaseKind): string[] {
	return splitSqlStatements(sql, server).filter(s => classifySqlStatement(s, server) !== 'read');
}

/** CI-54: shown when Run SQL / Test on a page is asked to run a statement that changes the database. */
export const PAGE_SQL_READ_ONLY_MESSAGE = 'Run SQL on this page only runs read-only statements (SELECT, PRAGMA reads). Rows can not be changed directly on the page: run the ticket or workflow to execute this statement (every statement is written to the work log). To change the columns, use "Apply columns to database" in Table Columns.';

/** CI-316: the same for a card with a database server or several tables. */
export const PAGE_SQL_READ_ONLY_TEXT = 'Run SQL on this page only reads (SELECT). To run a statement that changes the database, run the ticket or the workflow; it is then written to the work log. Rows and columns can be changed below.';
