/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../instantiation/common/instantiation.js';

/*
 * CI-316 (ANYAG-1287): work on a database server. It runs in the shared process (Node), never in a window. One request is
 * one connection: opened, used for its tasks in order, and closed. Nothing stays open.
 */

export const IDatabasesNodeService = createDecorator<IDatabasesNodeService>('anyagentDatabasesNodeService');

/** The name of the channel the windows reach the service by. */
export const DATABASES_CHANNEL = 'anyagentDatabases';

/** A query that returns more rows is stopped with an error (never cut without a word). */
export const DATABASE_MAX_RESULT_ROWS = 50000;
/** Up to this many rows are counted exactly; a larger table shows the database's own estimate. */
export const DATABASE_EXACT_COUNT_ROWS = 100000;
export const DATABASE_CONNECT_TIMEOUT_MS = 15000;
export const DATABASE_STATEMENT_TIMEOUT_MS = 5 * 60 * 1000;

export interface IDatabaseTableName {
	/** `orders`, or `sales.orders` outside the connection's own schema. */
	readonly name: string;
	readonly kind: 'table' | 'view';
}

export interface IDatabaseColumn {
	readonly name: string;
	/** The type as the database writes it, e.g. `character varying(40)`. */
	readonly dataType: string;
	readonly primaryKey: boolean;
	readonly nullable: boolean;
	readonly defaultValue: string;
	/** The database gives the value of a new row (identity, auto_increment, serial). */
	readonly autoValue?: boolean;
	/** The database always computes the value; it can not be written. */
	readonly generated?: boolean;
	/** MySQL / MariaDB: the rest of the column definition after its type; a changed column must repeat it. */
	readonly definitionRest?: string;
	/** PostgreSQL: the name of the primary key constraint (on the key columns). */
	readonly primaryKeyName?: string;
}

export interface IDatabaseTableInfo {
	readonly exists: boolean;
	/** The name as the database has it. */
	readonly name: string;
	readonly kind?: 'table' | 'view';
	readonly columns: readonly IDatabaseColumn[];
	/** Primary key columns in key order. */
	readonly keyColumns: readonly string[];
	readonly rowCount: number;
	/** `rowCount` is the database's estimate (a very large table). */
	readonly rowCountEstimated?: boolean;
}

export interface IDatabaseStatement {
	readonly sql: string;
	/** Values as text (undefined / null: NULL). */
	readonly params?: readonly (string | null | undefined)[];
	/** The column type of each value. */
	readonly paramTypes?: readonly (string | undefined)[];
	readonly paramNames?: readonly string[];
	/** The statement must change exactly this many rows, else everything is undone. */
	readonly expectRows?: number;
	/** For the message, e.g. "Row 3". */
	readonly label?: string;
}

export type DatabaseTask =
	| { readonly type: 'tables' }
	| { readonly type: 'describe'; readonly table: string }
	| { readonly type: 'page'; readonly table: string; readonly limit: number; readonly offset: number }
	/**
	 * `readOnly`: in a read-only transaction, so that the database itself refuses a change. `transaction`: all or nothing
	 * (MySQL / MariaDB can not undo CREATE / ALTER / DROP).
	 */
	| { readonly type: 'statements'; readonly statements: readonly IDatabaseStatement[]; readonly mode: 'readOnly' | 'transaction' | 'single' };

export interface IDatabaseStatementRecord {
	readonly sql: string;
	readonly params?: readonly unknown[];
	readonly paramNames?: readonly string[];
	readonly rowCount?: number;
	readonly resultRows?: number;
	readonly error?: string;
}

export interface IDatabaseRows {
	readonly columns: readonly { readonly name: string; readonly dataType: string }[];
	readonly rows: Record<string, unknown>[];
}

export interface IDatabaseTaskResult {
	readonly tables?: readonly IDatabaseTableName[];
	readonly info?: IDatabaseTableInfo;
	/** Absent: there is no such table or view. */
	readonly page?: IDatabaseRows;
	readonly statements?: readonly IDatabaseStatementRecord[];
	/** The rows of the last statement that returned rows (absent: the last statement returned none). */
	readonly result?: IDatabaseRows;
}

export interface IDatabaseRequest {
	/** For `cancel`. */
	readonly id: string;
	/** An address without a password (see databaseAddress.ts). */
	readonly address: string;
	readonly password?: string;
	/** The password of the SSH server, or the passphrase of the key file. */
	readonly sshSecret?: string;
	/** The identity of the SSH server a person confirmed; without it the connection stops before anything is sent. */
	readonly sshHostKey?: ISshHostKey;
	readonly tasks: readonly DatabaseTask[];
}

/** What an SSH server identifies itself with. */
export interface ISshHostKey {
	/** e.g. `ssh-ed25519` */
	readonly type: string;
	/** `SHA256:...`, as `ssh` shows it. */
	readonly fingerprint: string;
}

export interface IDatabaseResponse {
	readonly ok: boolean;
	/** One result per finished task; a failed statements task has its records here too. */
	readonly results: readonly IDatabaseTaskResult[];
	/** e.g. `PostgreSQL 14.15` */
	readonly version?: string;
	readonly ms: number;
	/** What went wrong in plain words, then the original error. Never contains the password. */
	readonly error?: string;
	/** The failed statements were undone. */
	readonly rolledBack?: boolean;
	/** The server refused the user or the password. */
	readonly signInFailed?: boolean;
	/** With an SSH server: which of the two did not connect. */
	readonly failedPart?: 'ssh' | 'database';
	/** The SSH server refused the user, password or key, or the key file needs its passphrase. */
	readonly sshSignInFailed?: boolean;
	/** The SSH server is not known yet, or identifies itself with another key than the confirmed one. Nothing was sent to it. */
	readonly sshHostKey?: ISshHostKey & { readonly state: 'new' | 'changed' };
}

export interface IDatabasesNodeService {
	readonly _serviceBrand: undefined;
	/** Never rejects. */
	run(request: IDatabaseRequest): Promise<IDatabaseResponse>;
	/** Closes the connection of a running request; what it did not commit is undone by the server. */
	cancel(id: string): Promise<void>;
}
