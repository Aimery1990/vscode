/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/** CI-316: the part of Oracle's driver (it has no types of its own) that platform/databases/node uses. */
declare module 'oracledb' {

	export interface OracleMetaData {
		readonly name: string;
		readonly dbType?: unknown;
		/** e.g. `VARCHAR2` */
		readonly dbTypeName?: string;
		readonly precision?: number;
		readonly scale?: number;
	}

	export interface OracleResultSet {
		readonly metaData: readonly OracleMetaData[];
		getRows(count: number): Promise<unknown[][]>;
		close(): Promise<void>;
	}

	export interface OracleResult {
		readonly metaData?: readonly OracleMetaData[];
		readonly resultSet?: OracleResultSet;
		readonly rowsAffected?: number;
		/** Something was created, with compilation errors. */
		readonly warning?: Error;
	}

	export interface OracleExecuteOptions {
		readonly resultSet?: boolean;
		readonly outFormat?: number;
		readonly fetchArraySize?: number;
		readonly autoCommit?: boolean;
		readonly fetchTypeHandler?: (column: OracleMetaData) => { readonly type: unknown } | undefined;
	}

	export interface OracleConnection {
		readonly oracleServerVersionString: string;
		execute(sql: string, binds: readonly (string | null)[], options: OracleExecuteOptions): Promise<OracleResult>;
		commit(): Promise<void>;
		rollback(): Promise<void>;
		breakExecution(): Promise<void>;
		close(): Promise<void>;
	}

	export interface OracleConnectionSettings {
		readonly user: string;
		readonly password: string;
		readonly connectString: string;
		readonly socksProxy: { readonly host: string; readonly port: number; readonly username: string; readonly password: string };
		readonly sslServerDNMatch?: boolean;
		readonly walletContent?: string;
	}

	const oracledb: {
		/** The name the server shows for the connection; else the whole path of this program. */
		program: string;
		readonly OUT_FORMAT_ARRAY: number;
		readonly DB_TYPE_VARCHAR: unknown;
		readonly DB_TYPE_NUMBER: unknown;
		readonly DB_TYPE_CLOB: unknown;
		readonly DB_TYPE_NCLOB: unknown;
		getConnection(settings: OracleConnectionSettings): Promise<OracleConnection>;
	};
	export default oracledb;
}
