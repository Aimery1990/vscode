/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { DatabaseKind, ServerDatabaseKind } from './databaseAddress.js';

/*
 * CI-316: what differs between the database servers: how names and values are written, and the column types. SQLite keeps
 * its own functions in customModules/common/tableSqlLog.ts.
 */

const isMySql = (kind: DatabaseKind) => kind === 'mysql' || kind === 'mariadb';

export function quoteServerIdent(name: string, kind: ServerDatabaseKind): string {
	const s = String(name ?? '');
	return isMySql(kind) ? `\`${s.replace(/`/g, '``')}\`` : `"${s.replace(/"/g, '""')}"`;
}

/** The parts of a table name of the card: `orders`, or `sales.orders` (the part before the first dot is the schema). */
export function splitTableName(name: string): { readonly schema?: string; readonly table: string } {
	const dot = name.indexOf('.');
	return dot > 0 && dot < name.length - 1 ? { schema: name.slice(0, dot), table: name.slice(dot + 1) } : { table: name };
}

/** The name the card uses: without the schema for the connection's own schema (unless the table name has a dot itself). */
export function joinTableName(schema: string, table: string, ownSchema: string | undefined): string {
	return schema === ownSchema && !table.includes('.') ? table : `${schema}.${table}`;
}

export function quoteServerTable(name: string, kind: ServerDatabaseKind): string {
	const { schema, table } = splitTableName(name);
	return schema ? `${quoteServerIdent(schema, kind)}.${quoteServerIdent(table, kind)}` : quoteServerIdent(table, kind);
}

export function serverStringLiteral(text: string, kind: ServerDatabaseKind): string {
	const doubled = text.replace(/'/g, '\'\'');
	return `'${isMySql(kind) ? doubled.replace(/\\/g, '\\\\') : doubled}'`;
}

/** The types offered for a column (a column's own type is always offered too). */
export function serverColumnTypes(kind: ServerDatabaseKind): readonly string[] {
	return isMySql(kind)
		? ['varchar(255)', 'text', 'int', 'bigint', 'decimal(18,4)', 'double', 'tinyint(1)', 'date', 'datetime', 'timestamp', 'time', 'json', 'char(36)', 'blob']
		: ['text', 'character varying(255)', 'integer', 'bigint', 'numeric', 'double precision', 'boolean', 'date', 'timestamp without time zone', 'timestamp with time zone', 'time without time zone', 'json', 'jsonb', 'uuid', 'bytea'];
}

/** The ten type names of the card for SQLite, written in capitals: what an AI or a new card uses. */
const GENERIC_TYPES: Readonly<Record<string, { readonly pg: string; readonly my: string }>> = {
	'TEXT': { pg: 'text', my: 'text' },
	'VARCHAR(255)': { pg: 'character varying(255)', my: 'varchar(255)' },
	'INTEGER': { pg: 'bigint', my: 'bigint' },
	'REAL': { pg: 'double precision', my: 'double' },
	'NUMERIC': { pg: 'numeric', my: 'decimal(38,10)' },
	'BOOLEAN': { pg: 'boolean', my: 'tinyint(1)' },
	'DATE': { pg: 'date', my: 'date' },
	'DATETIME': { pg: 'timestamp without time zone', my: 'datetime' },
	'JSON': { pg: 'json', my: 'json' },
	'BLOB': { pg: 'bytea', my: 'longblob' }
};

const PG_ALIASES: Readonly<Record<string, string>> = {
	int: 'integer', int4: 'integer', int8: 'bigint', int2: 'smallint', bool: 'boolean', float8: 'double precision', float4: 'real',
	decimal: 'numeric', varchar: 'character varying', char: 'character', bpchar: 'character', timestamp: 'timestamp without time zone', timestamptz: 'timestamp with time zone',
	datetime: 'timestamp without time zone', time: 'time without time zone', timetz: 'time with time zone', blob: 'bytea'
};
const MYSQL_ALIASES: Readonly<Record<string, string>> = { integer: 'int', bool: 'tinyint(1)', boolean: 'tinyint(1)', numeric: 'decimal', real: 'double', 'double precision': 'double' };

/** A column type as the database itself writes it. Values of an enum keep their capitals. */
export function serverColumnType(type: string | undefined, kind: ServerDatabaseKind): string {
	const raw = String(type ?? '').trim() || 'TEXT';
	const generic = GENERIC_TYPES[raw];
	if (generic) {
		return isMySql(kind) ? generic.my : generic.pg;
	}
	if (/['"]/.test(raw)) {
		return raw;
	}
	const text = raw.toLowerCase().replace(/\s+/g, ' ').replace(/\s*([(),])\s*/g, '$1');
	const m = /^([a-z][a-z0-9 ]*?)(\([^)]*\))?( .*)?$/.exec(text);
	const alias = m && (isMySql(kind) ? MYSQL_ALIASES : PG_ALIASES)[m[1]];
	if (!m || !alias || (m[3] && !isMySql(kind))) {
		return text;
	}
	if (!isMySql(kind) && m[2] && alias.includes(' time zone')) {
		return alias.replace(/^(time(?:stamp)?)/, `$1${m[2]}`);
	}
	return `${alias}${alias.includes('(') ? '' : m[2] ?? ''}${m[3] ?? ''}`;
}

/** What kind of value a column holds: decides how a typed cell is checked and written. */
export type ColumnValueKind = 'integer' | 'number' | 'boolean' | 'json' | 'binary' | 'text';

export function columnValueKind(type: string | undefined, kind: ServerDatabaseKind): ColumnValueKind {
	const t = serverColumnType(type, kind);
	if (t.endsWith('[]')) {
		return 'text';
	}
	if (isMySql(kind)) {
		if (/^(tinyint|smallint|mediumint|int|bigint|year|bit)\b/.test(t)) { return 'integer'; }
		if (/^(decimal|double|float)\b/.test(t)) { return 'number'; }
		if (/(blob|binary)\b/.test(t) || /^(geometry|point|linestring|polygon|multi\w+|geomcollection|geometrycollection|vector)\b/.test(t)) { return 'binary'; }
		return t === 'json' ? 'json' : 'text';
	}
	if (/^(smallint|integer|bigint|oid)$/.test(t)) { return 'integer'; }
	if (/^(numeric|double precision|real)\b/.test(t)) { return 'number'; }
	if (t === 'boolean') { return 'boolean'; }
	if (t === 'bytea') { return 'binary'; }
	return t === 'json' || t === 'jsonb' ? 'json' : 'text';
}

/** True for a type whose text has a character set (MySQL writes it into the column definition). */
export function isMySqlTextType(type: string): boolean {
	return /^(char|varchar|(tiny|medium|long)?text|enum|set)\b/i.test(type.trim());
}

const INTEGER = /^[+-]?\d+$/;
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/**
 * A value as the text the database reads for this column; undefined is NULL. Numbers stay the text they are, so that no
 * digit of a large or exact number is lost.
 */
export function serverCellText(value: unknown, type: string | undefined, kind: ServerDatabaseKind): string | undefined {
	if (value === undefined || value === null) {
		return undefined;
	}
	const valueKind = columnValueKind(type, kind);
	if (typeof value === 'object') {
		return JSON.stringify(value);
	}
	const text = String(value);
	if (text.trim() === '' && valueKind !== 'text') {
		return undefined;
	}
	const low = text.trim().toLowerCase();
	if (valueKind === 'boolean') {
		return ['1', 'true', 'yes', 'on', 't'].includes(low) ? 'true' : ['0', 'false', 'no', 'off', 'f'].includes(low) ? 'false' : text;
	}
	if (valueKind === 'integer' && (low === 'true' || low === 'false')) {
		return low === 'true' ? '1' : '0';
	}
	if (serverColumnType(type, kind) === 'tinyint(1)' && /^(yes|no|on|off)$/.test(low)) {
		// what MySQL calls BOOLEAN
		return low === 'yes' || low === 'on' ? '1' : '0';
	}
	if (valueKind === 'integer' && /^[+-]?\d+\.0+$/.test(low)) {
		return low.replace(/\.0+$/, '');
	}
	return valueKind === 'integer' || valueKind === 'number' ? text.trim() : text;
}

/** A value written into a statement. */
export function serverCellLiteral(value: unknown, type: string | undefined, kind: ServerDatabaseKind): string {
	const text = serverCellText(value, type, kind);
	if (text === undefined) {
		return 'NULL';
	}
	const valueKind = columnValueKind(type, kind);
	if ((valueKind === 'integer' && INTEGER.test(text)) || (valueKind === 'number' && NUMBER.test(text))) {
		return text;
	}
	if (valueKind === 'boolean' && (text === 'true' || text === 'false')) {
		return text.toUpperCase();
	}
	return serverStringLiteral(text, kind);
}

/** True for text that can stand in a statement as a number, as it is. */
export function isSqlNumberText(text: string): boolean {
	return NUMBER.test(text);
}

/** `sql` at the same length with the inside of quotes as `x` and comments as spaces: what is left is SQL words. */
export function maskServerSql(sql: string, kind: ServerDatabaseKind): string {
	const my = isMySql(kind);
	let out = '';
	let i = 0;
	const put = (end: number, ch: string) => {
		out += ch.repeat(end - i);
		i = end;
	};
	while (i < sql.length) {
		const ch = sql[i];
		if ((ch === '-' && sql[i + 1] === '-' && (!my || /^\s|^$/.test(sql.slice(i + 2, i + 3)))) || (my && ch === '#')) {
			const nl = sql.indexOf('\n', i);
			put(nl < 0 ? sql.length : nl, ' ');
		} else if (ch === '/' && sql[i + 1] === '*') {
			// `/*! ... */` is run by MySQL: not a comment
			const runs = my && /^\/\*M?!/.test(sql.slice(i, i + 4));
			let depth = 1;
			let end = i + 2;
			while (end < sql.length && depth > 0) {
				if (sql[end] === '*' && sql[end + 1] === '/') {
					depth--;
					end += 2;
				} else if (!my && sql[end] === '/' && sql[end + 1] === '*') {
					depth++;
					end += 2;
				} else {
					end++;
				}
			}
			put(Math.min(end, sql.length), runs ? 'x' : ' ');
		} else if (ch === '\'' || ch === '"' || (my && ch === '`')) {
			const backslash = my ? ch !== '`' : ch === '\'' && /(^|[^A-Za-z0-9_$])[eE]$/.test(sql.slice(Math.max(0, i - 2), i));
			let end = i + 1;
			while (end < sql.length) {
				if (backslash && sql[end] === '\\') {
					end += 2;
				} else if (sql[end] === ch) {
					end++;
					if (sql[end] !== ch) {
						break;
					}
					end++;
				} else {
					end++;
				}
			}
			put(Math.min(end, sql.length), 'x');
		} else if (!my && ch === '$' && !/[A-Za-z0-9_$]/.test(sql[i - 1] ?? '') && /^\$([A-Za-z_]\w*)?\$/.test(sql.slice(i, i + 70))) {
			const tag = /^\$([A-Za-z_]\w*)?\$/.exec(sql.slice(i, i + 70))![0];
			const close = sql.indexOf(tag, i + tag.length);
			put(close < 0 ? sql.length : close + tag.length, 'x');
		} else {
			out += ch;
			i++;
		}
	}
	return out;
}

/** Splits a script at `;` outside quotes, comments and (PostgreSQL) dollar quotes. */
export function splitServerSql(sql: string, kind: ServerDatabaseKind): string[] {
	const masked = maskServerSql(sql, kind);
	const out: string[] = [];
	let start = 0;
	for (let i = 0; i <= masked.length; i++) {
		if (i === masked.length || masked[i] === ';') {
			if (masked.slice(start, i).trim()) {
				out.push(sql.slice(start, i).trim());
			}
			start = i + 1;
		}
	}
	return out;
}

/** Read, write or DDL. In doubt `write`: a read also runs in a read-only transaction, where the server itself refuses a change. */
export function classifyServerSql(sql: string, kind: ServerDatabaseKind): 'read' | 'write' | 'ddl' {
	const s = maskServerSql(sql, kind).replace(/^[\s(]+/, '');
	if (/^(CREATE|ALTER|DROP|TRUNCATE|RENAME)\b/i.test(s)) {
		return 'ddl';
	}
	if (/^(SELECT|WITH|VALUES|TABLE)\b/i.test(s)) {
		// `SELECT ... INTO` makes a table (PostgreSQL) or a file on the server (MySQL)
		return /\b(INSERT\s+INTO|UPDATE\s+(?!OF\b|SKIP\b|NOWAIT\b)[^\s;)]+[\s\S]*?\bSET|DELETE\s+FROM|MERGE\s+INTO|INTO)\b/i.test(s) ? 'write' : 'read';
	}
	if (/^(EXPLAIN|DESCRIBE|DESC)\b/i.test(s)) {
		return /\bANALY[SZ]E\b/i.test(s) && /\b(INSERT|UPDATE|DELETE|MERGE|REPLACE|CREATE)\b/i.test(s) ? 'write' : 'read';
	}
	return /^SHOW\b/i.test(s) ? 'read' : 'write';
}
