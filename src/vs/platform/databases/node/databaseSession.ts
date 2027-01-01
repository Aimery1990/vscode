/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { Duplex } from 'stream';
import { IDatabaseRows, IDatabaseStatement, IDatabaseTableInfo, IDatabaseTableName } from '../common/databases.js';
import { IDatabaseAddress } from '../common/databaseAddress.js';

/** Smaller limits for tests; absent: the usual ones. */
export interface DatabaseLimits {
	readonly connectTimeoutMs?: number;
	readonly statementTimeoutMs?: number;
	readonly maxRows?: number;
	readonly exactCountRows?: number;
}

export interface IDatabaseSessionOptions {
	readonly address: IDatabaseAddress;
	readonly password: string | undefined;
	/** The text of the certificate file to trust. */
	readonly ca: string | undefined;
	readonly connectTimeoutMs: number;
	readonly maxRows: number | undefined;
	readonly exactCountRows: number | undefined;
	/** Gets, before connecting, what closes the connection at once. */
	readonly onDestroyer: (destroy: () => void) => void;
	/** Set: the database is reached over this instead of a network connection of its own (an SSH tunnel). Without a host: the one of the address. */
	readonly openStream?: (host?: string, port?: number) => Promise<Duplex>;
}

export interface IStatementOutcome {
	/** Set when the statement returns rows (also when there are none). */
	readonly rows?: IDatabaseRows;
	/** Rows changed, when the server says so. */
	readonly changed?: number;
}

/** One open connection to a database server. */
export interface IDatabaseSession {
	readonly version: string;
	/** CREATE / ALTER / DROP are undone with their transaction. */
	readonly canUndoSchemaChanges: boolean;
	tables(): Promise<IDatabaseTableName[]>;
	describe(table: string): Promise<IDatabaseTableInfo>;
	/** Undefined: there is no such table or view. */
	page(table: string, limit: number, offset: number): Promise<IDatabaseRows | undefined>;
	begin(readOnly: boolean): Promise<void>;
	commit(): Promise<void>;
	rollback(): Promise<void>;
	execute(statement: IDatabaseStatement): Promise<IStatementOutcome>;
	close(): Promise<void>;
	destroy(): void;
	/** Asks the server, over a second connection, to stop the statement that is running (it would go on after `destroy`). */
	stopStatement(): Promise<void>;
}

/** Result columns with a name of their own: a join of two tables with `id` gives `id` and `id_2`. */
export function uniqueColumnNames(names: readonly string[]): string[] {
	const used = new Set<string>();
	const all = new Set(names);
	return names.map(name => {
		const base = name || 'column';
		let out = base;
		for (let n = 2; used.has(out) || (out !== name && all.has(out)); n++) {
			out = `${base}_${n}`;
		}
		used.add(out);
		return out;
	});
}

export function rowObjects(names: readonly string[], rows: readonly (readonly unknown[])[]): Record<string, unknown>[] {
	return rows.map(r => Object.fromEntries(names.map((n, i) => [n, r[i]])));
}

export function tooManyRowsText(max: number): string {
	return `The query returns more than ${max.toLocaleString('en-US')} rows, so it was stopped. Add a LIMIT or a WHERE condition.`;
}

export function binaryText(bytes: number): string {
	return `(binary, ${bytes.toLocaleString('en-US')} bytes)`;
}

/** A whole number as a number when no digit is lost, else as its text. */
export function exactInteger(text: string): number | string {
	const n = Number(text);
	return Number.isSafeInteger(n) ? n : text;
}
