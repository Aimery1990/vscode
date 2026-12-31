/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { DatabaseTask, IDatabaseResponse } from '../../../../platform/databases/common/databases.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

export const IDatabaseConnectionsService = createDecorator<IDatabaseConnectionsService>('databaseConnectionsService');

export interface IDatabaseRunResult extends IDatabaseResponse {
	/** The person has to type the password: it is not on this computer, was refused, or was saved for a better protected connection. */
	readonly needsPassword?: boolean;
}

/**
 * CI-316 (ANYAG-1287): the connections of the Data Table cards to database servers. A card holds the address without the
 * password; the password is only in the encrypted storage of this computer, per signed-in account, server, port,
 * database and user. It is never handed out: callers get rows, never a password.
 */
export interface IDatabaseConnectionsService {
	readonly _serviceBrand: undefined;
	/** One connection for `tasks`, with the saved password. Never rejects. */
	run(address: string, tasks: readonly DatabaseTask[], token?: CancellationToken): Promise<IDatabaseRunResult>;
	/** Connects, reads the version and disconnects. `password`: the one just typed (absent: the saved one). */
	test(address: string, password?: string): Promise<IDatabaseRunResult>;
	/** Whether a password is saved for this address and may be used with its SSL setting. */
	hasPassword(address: string): Promise<boolean>;
	/** Saves a typed password ('' removes it). */
	savePassword(address: string, password: string): Promise<void>;
}
