/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { DatabaseTask, IDatabaseResponse, ISshHostKey } from '../../../../platform/databases/common/databases.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

export const IDatabaseConnectionsService = createDecorator<IDatabaseConnectionsService>('databaseConnectionsService');

export interface IDatabaseRunResult extends IDatabaseResponse {
	/** The person has to type the password: it is not on this computer, was refused, or was saved for a better protected connection. */
	readonly needsPassword?: boolean;
}

/** What was just typed in the connection window (absent: the saved ones are used). */
export interface ITypedSecrets {
	readonly password?: string;
	/** The password of the SSH server, or the passphrase of the key file. */
	readonly sshSecret?: string;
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
	/** Connects, reads the version and disconnects. */
	test(address: string, typed?: ITypedSecrets): Promise<IDatabaseRunResult>;
	/** Whether a password is saved for this address and may be used with its SSL setting. */
	hasPassword(address: string): Promise<boolean>;
	/** Saves a typed password ('' removes it). */
	savePassword(address: string, password: string): Promise<void>;
	/** The same for the password or passphrase of the SSH server in the address. */
	hasSshSecret(address: string): Promise<boolean>;
	saveSshSecret(address: string, secret: string): Promise<void>;
	/** The identity of the SSH server in the address a person confirmed on this computer. */
	knownSshHostKey(address: string): Promise<ISshHostKey | undefined>;
	/** Only from a person's click. Undefined: forget it. */
	setKnownSshHostKey(address: string, key: ISshHostKey | undefined): Promise<void>;
}
