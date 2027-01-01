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

/** The most characters of one text in a statement of Oracle (it allows 4000 bytes). */
const ORACLE_TEXT_PART = 1000;

/** A text of any length as Oracle reads it. */
function oracleText(text: string): string {
	const quoted = (part: string) => serverStringLiteral(part, 'oracle');
	if (text.length <= ORACLE_TEXT_PART) {
		return quoted(text);
	}
	const parts: string[] = [];
	let part = '';
	for (const ch of text) {
		if (part.length + ch.length > ORACLE_TEXT_PART) {
			parts.push(part);
			part = '';
		}
		part += ch;
	}
	return `(${[...parts, part].map(t => `TO_CLOB(${quoted(t)})`).join(' || ')})`;
}

/** The function that reads the text of a date or time column, whatever formats the connection has; undefined for other types. */
function oracleMomentFunction(type: string): { readonly name: string; readonly format: string } | undefined {
	return type === 'date' ? { name: 'TO_DATE', format: 'YYYY-MM-DD HH24:MI:SS' }
		: /^timestamp\b.* time zone$/.test(type) ? { name: 'TO_TIMESTAMP_TZ', format: 'YYYY-MM-DD HH24:MI:SS.FF TZH:TZM' }
			: /^timestamp\b/.test(type) ? { name: 'TO_TIMESTAMP', format: 'YYYY-MM-DD HH24:MI:SS.FF' }
				: undefined;
}

/** `value` (a literal or a placeholder) as a value of the column type. */
export function serverTypedValue(value: string, type: string | undefined, kind: ServerDatabaseKind): string {
	const moment = kind === 'oracle' ? oracleMomentFunction(serverColumnType(type, kind)) : undefined;
	return moment ? `${moment.name}(${value}, '${moment.format}')` : value;
}

/** A typed date or time with all its parts, as `oracleMomentFunction` reads it; other text is left for the server to refuse. */
function oracleMoment(text: string, type: string): string {
	const m = /^(\d{4}-\d\d-\d\d)(?:[T ](\d\d:\d\d)(:\d\d)?(\.\d+)?)?\s*(Z|[+-]\d\d(?::?\d\d)?)?$/i.exec(text.trim());
	if (!m) {
		return text;
	}
	const [, day, minutes = '00:00', seconds = ':00', fraction = '', zone = ''] = m;
	const time = `${day} ${minutes}${seconds}`;
	if (type.endsWith(' time zone')) {
		let offset = /^z$/i.test(zone) ? '+00:00' : zone;
		if (!offset) {
			// without a zone: the time of this computer
			const behind = new Date(`${day}T${minutes}${seconds}`).getTimezoneOffset() || 0;
			const pad = (n: number) => String(Math.floor(n)).padStart(2, '0');
			offset = `${behind > 0 ? '-' : '+'}${pad(Math.abs(behind) / 60)}:${pad(Math.abs(behind) % 60)}`;
		} else if (/^[+-]\d\d$/.test(offset)) {
			offset += ':00';
		}
		return `${time}${fraction} ${offset.replace(/^([+-]\d\d)(\d\d)$/, '$1:$2')}`;
	}
	if ((zone && !/^z$/i.test(zone)) || (type === 'date' && /[1-9]/.test(fraction))) {
		// the column can not hold it: never dropped without a word
		return text;
	}
	return type === 'date' ? time : `${time}${fraction}`;
}

/** The types offered for a column (a column's own type is always offered too). */
export function serverColumnTypes(kind: ServerDatabaseKind): readonly string[] {
	if (kind === 'oracle') {
		return ['varchar2(255 char)', 'varchar2(4000)', 'clob', 'number(10)', 'number(19)', 'number', 'number(18,4)', 'binary_double', 'number(1)', 'date', 'timestamp(6)', 'timestamp(6) with time zone', 'nvarchar2(255)', 'raw(16)', 'blob'];
	}
	return isMySql(kind)
		? ['varchar(255)', 'text', 'int', 'bigint', 'decimal(18,4)', 'double', 'tinyint(1)', 'date', 'datetime', 'timestamp', 'time', 'json', 'char(36)', 'blob']
		: ['text', 'character varying(255)', 'integer', 'bigint', 'numeric', 'double precision', 'boolean', 'date', 'timestamp without time zone', 'timestamp with time zone', 'time without time zone', 'json', 'jsonb', 'uuid', 'bytea'];
}

/** The ten type names of the card for SQLite, written in capitals: what an AI or a new card uses. */
const GENERIC_TYPES: Readonly<Record<string, { readonly pg: string; readonly my: string; readonly ora: string }>> = {
	'TEXT': { pg: 'text', my: 'text', ora: 'varchar2(4000)' },
	'VARCHAR(255)': { pg: 'character varying(255)', my: 'varchar(255)', ora: 'varchar2(255 char)' },
	'INTEGER': { pg: 'bigint', my: 'bigint', ora: 'number(19)' },
	'REAL': { pg: 'double precision', my: 'double', ora: 'binary_double' },
	'NUMERIC': { pg: 'numeric', my: 'decimal(38,10)', ora: 'number' },
	'BOOLEAN': { pg: 'boolean', my: 'tinyint(1)', ora: 'number(1)' },
	'DATE': { pg: 'date', my: 'date', ora: 'date' },
	'DATETIME': { pg: 'timestamp without time zone', my: 'datetime', ora: 'timestamp(6)' },
	'JSON': { pg: 'json', my: 'json', ora: 'clob' },
	'BLOB': { pg: 'bytea', my: 'longblob', ora: 'blob' }
};

const PG_ALIASES: Readonly<Record<string, string>> = {
	int: 'integer', int4: 'integer', int8: 'bigint', int2: 'smallint', bool: 'boolean', float8: 'double precision', float4: 'real',
	decimal: 'numeric', varchar: 'character varying', char: 'character', bpchar: 'character', timestamp: 'timestamp without time zone', timestamptz: 'timestamp with time zone',
	datetime: 'timestamp without time zone', time: 'time without time zone', timetz: 'time with time zone', blob: 'bytea'
};
const MYSQL_ALIASES: Readonly<Record<string, string>> = { integer: 'int', bool: 'tinyint(1)', boolean: 'tinyint(1)', numeric: 'decimal', real: 'double', 'double precision': 'double' };

const ORACLE_ALIASES: Readonly<Record<string, string>> = {
	varchar: 'varchar2', 'character varying': 'varchar2', character: 'char', text: 'varchar2(4000)', decimal: 'number', numeric: 'number', integer: 'number(38)', int: 'number(38)', smallint: 'number(38)',
	bigint: 'number(19)', 'double precision': 'float(126)', float: 'float(126)', real: 'float(63)', double: 'binary_double', datetime: 'timestamp(6)', timestamp: 'timestamp(6)', bool: 'boolean', json: 'json'
};

/** As the card reads Oracle's own columns: small letters, `number(19)` for NUMBER(19,0), a length without a unit is in bytes. */
function oracleColumnType(text: string): string {
	const m = /^([a-z][a-z0-9_ ]*?)(\([^)]*\))?(?:(?<=\)) ?(.+))?$/.exec(text.replace(/ (byte|char)\)/, '_$1)'));
	if (!m) {
		return text;
	}
	const alias = ORACLE_ALIASES[m[1]] ?? m[1];
	const name = m[2] ? alias.replace(/\(.*$/, '') : alias;
	return `${name}${(m[2] ?? '').replace(/^\((\d+),0\)$/, '($1)').replace('_byte)', ')').replace('_char)', ' char)')}${m[3] ? ` ${m[3]}` : ''}`;
}

/** A column type as the database itself writes it. Values of an enum keep their capitals. */
export function serverColumnType(type: string | undefined, kind: ServerDatabaseKind): string {
	const raw = String(type ?? '').trim() || 'TEXT';
	const generic = GENERIC_TYPES[raw];
	if (generic) {
		return kind === 'oracle' ? generic.ora : isMySql(kind) ? generic.my : generic.pg;
	}
	if (/['"]/.test(raw)) {
		return raw;
	}
	const text = raw.toLowerCase().replace(/\s+/g, ' ').replace(/\s*([(),])\s*/g, '$1');
	if (kind === 'oracle') {
		return oracleColumnType(text);
	}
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
	if (kind === 'oracle') {
		if (/^number\(\d+\)$/.test(t)) { return 'integer'; }
		if (/^(number|float|binary_float|binary_double)\b/.test(t)) { return 'number'; }
		if (/^(raw|long raw|blob|bfile)\b/.test(t)) { return 'binary'; }
		return t === 'boolean' ? 'boolean' : t === 'json' ? 'json' : 'text';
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
	const ownType = serverColumnType(type, kind);
	if (kind === 'oracle' && oracleMomentFunction(ownType)) {
		return low ? oracleMoment(text, ownType) : undefined;
	}
	if ((ownType === 'tinyint(1)' || ownType === 'number(1)') && /^(yes|no|on|off)$/.test(low)) {
		// the BOOLEAN of the card on MySQL and Oracle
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
	return kind === 'oracle' ? serverTypedValue(oracleText(text), type, kind) : serverStringLiteral(text, kind);
}

/** True for text that can stand in a statement as a number, as it is. */
export function isSqlNumberText(text: string): boolean {
	return NUMBER.test(text);
}

/** `sql` at the same length with the inside of quotes as `x` and comments as spaces: what is left is SQL words. */
export function maskServerSql(sql: string, kind: ServerDatabaseKind): string {
	const my = isMySql(kind);
	const oracle = kind === 'oracle';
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
				} else if (!my && !oracle && sql[end] === '/' && sql[end + 1] === '*') {
					depth++;
					end += 2;
				} else {
					end++;
				}
			}
			put(Math.min(end, sql.length), runs ? 'x' : ' ');
		} else if (oracle && ch === '\'' && /(^|[^A-Za-z0-9_$#])n?q$/i.test(sql.slice(Math.max(0, i - 3), i)) && sql.length > i + 1) {
			// q'[it's]'
			const open = sql[i + 1];
			const close = sql.indexOf(`${{ '[': ']', '(': ')', '{': '}', '<': '>' }[open] ?? open}'`, i + 2);
			put(close < 0 ? sql.length : close + 2, 'x');
		} else if (ch === '\'' || ch === '"' || (my && ch === '`')) {
			const backslash = oracle ? false : my ? ch !== '`' : ch === '\'' && /(^|[^A-Za-z0-9_$])[eE]$/.test(sql.slice(Math.max(0, i - 2), i));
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
		} else if (!my && !oracle && ch === '$' && !/[A-Za-z0-9_$]/.test(sql[i - 1] ?? '') && /^\$([A-Za-z_]\w*)?\$/.test(sql.slice(i, i + 70))) {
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
	if (kind === 'oracle') {
		return splitOracleSql(sql, masked);
	}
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

/** A statement with `;` of its own inside (PL/SQL). */
const ORACLE_BLOCK = /^\s*(BEGIN|DECLARE|WITH\s+(FUNCTION|PROCEDURE)|CREATE\s+(OR\s+REPLACE\s+)?((NON)?EDITIONABLE\s+)?(FUNCTION|PROCEDURE|PACKAGE|TRIGGER|TYPE|LIBRARY))\b/i;

/** As Oracle's own tools do it: a PL/SQL block ends at a line with only `/`, or with the text. */
function splitOracleSql(sql: string, masked: string): string[] {
	const out: string[] = [];
	let start = 0;
	while (start < masked.length) {
		const rest = masked.slice(start);
		const block = ORACLE_BLOCK.test(rest);
		const slash = /^[ \t]*\/[ \t]*\r?$/m.exec(rest);
		const semicolon = block ? -1 : rest.indexOf(';');
		const bySlash = slash && (semicolon < 0 || slash.index < semicolon);
		const end = bySlash ? slash.index : semicolon < 0 ? rest.length : semicolon;
		if (rest.slice(0, end).trim()) {
			out.push(sql.slice(start, start + end).trim());
		}
		start += bySlash ? end + slash[0].length : end + 1;
	}
	return out;
}

/** Read, write or DDL. In doubt `write`: a read also runs in a read-only transaction, where the server itself refuses a change. */
export function classifyServerSql(sql: string, kind: ServerDatabaseKind): 'read' | 'write' | 'ddl' {
	const s = maskServerSql(sql, kind).replace(/^[\s(]+/, '');
	if (/^(CREATE|ALTER|DROP|TRUNCATE|RENAME)\b/i.test(s)) {
		return 'ddl';
	}
	if (kind === 'oracle' && /^(GRANT|REVOKE|COMMENT|PURGE|FLASHBACK|ANALYZE|AUDIT|NOAUDIT)\b/i.test(s)) {
		// they are committed at once, like CREATE
		return 'ddl';
	}
	if (/^(SELECT|WITH|VALUES|TABLE)\b/i.test(s)) {
		// `SELECT ... INTO` makes a table (PostgreSQL) or a file on the server (MySQL)
		return /\b(INSERT\s+INTO|UPDATE\s+(?!OF\b|SKIP\b|NOWAIT\b)[^\s;)]+[\s\S]*?\bSET|DELETE\s+FROM|MERGE\s+INTO|INTO)\b/i.test(s) ? 'write' : 'read';
	}
	if (kind === 'oracle' && /^EXPLAIN\b/i.test(s)) {
		// it writes the plan into a table
		return 'write';
	}
	if (/^(EXPLAIN|DESCRIBE|DESC)\b/i.test(s)) {
		return /\bANALY[SZ]E\b/i.test(s) && /\b(INSERT|UPDATE|DELETE|MERGE|REPLACE|CREATE)\b/i.test(s) ? 'write' : 'read';
	}
	return /^SHOW\b/i.test(s) ? 'read' : 'write';
}
