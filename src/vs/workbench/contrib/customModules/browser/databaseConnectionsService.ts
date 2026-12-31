/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { databaseAddressProblem, databasePasswordKey, DatabaseSsl, describeDatabaseAddress, formatDatabaseAddress, IDatabaseAddress, isWeakerSsl, parseDatabaseAddress } from '../../../../platform/databases/common/databaseAddress.js';
import { DatabaseTask, IDatabasesNodeService } from '../../../../platform/databases/common/databases.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IAnyAgentIdentityService } from '../../accountManagement/common/anyagentIdentity.js';
import { accountSecretKey } from '../common/anyagentAccountData.js';
import { IDatabaseConnectionsService, IDatabaseRunResult } from '../common/databaseConnections.js';

interface ISavedPassword {
	readonly password: string;
	/** How the connection was protected when the password was given or last used: it is not sent with less. */
	readonly ssl: DatabaseSsl;
}

export class DatabaseConnectionsService extends Disposable implements IDatabaseConnectionsService {
	declare readonly _serviceBrand: undefined;

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ISecretStorageService private readonly secretStorageService: ISecretStorageService,
		@IStorageService private readonly storageService: IStorageService,
		@IAnyAgentIdentityService private readonly identityService: IAnyAgentIdentityService
	) {
		super();
	}

	private async key(address: IDatabaseAddress): Promise<string> {
		// the account part of the key is known once the sign-in is confirmed
		await this.identityService.whenIdentityResolved().catch(() => undefined);
		return `${accountSecretKey('anyagent.database', this.storageService)}:${databasePasswordKey(address)}`;
	}

	private async saved(address: IDatabaseAddress): Promise<ISavedPassword | undefined> {
		try {
			const raw = await this.secretStorageService.get(await this.key(address));
			const parsed: Partial<ISavedPassword> | undefined = raw ? JSON.parse(raw) : undefined;
			return typeof parsed?.password === 'string' && parsed.password ? { password: parsed.password, ssl: parsed.ssl === 'verify' || parsed.ssl === 'on' ? parsed.ssl : 'off' } : undefined;
		} catch {
			return undefined;
		}
	}

	async hasPassword(address: string): Promise<boolean> {
		const a = parseDatabaseAddress(address)?.address;
		const saved = a && await this.saved(a);
		return Boolean(saved && !isWeakerSsl(a.ssl, saved.ssl));
	}

	async savePassword(address: string, password: string): Promise<void> {
		const a = parseDatabaseAddress(address)?.address;
		if (!a) {
			return;
		}
		if (!password) {
			await this.secretStorageService.delete(await this.key(a));
			return;
		}
		await this.secretStorageService.set(await this.key(a), JSON.stringify({ password, ssl: a.ssl } satisfies ISavedPassword));
	}

	test(address: string, password?: string): Promise<IDatabaseRunResult> {
		return this.connect(address, [], CancellationToken.None, password);
	}

	run(address: string, tasks: readonly DatabaseTask[], token = CancellationToken.None): Promise<IDatabaseRunResult> {
		return this.connect(address, tasks, token);
	}

	private async connect(address: string, tasks: readonly DatabaseTask[], token: CancellationToken, typed?: string): Promise<IDatabaseRunResult> {
		const failed = (error: string, needsPassword?: boolean): IDatabaseRunResult => ({ ok: false, results: [], ms: 0, error, ...(needsPassword ? { needsPassword } : {}) });
		const a = parseDatabaseAddress(address)?.address;
		if (!a) {
			return failed('This is not the address of a database server AnyAgent knows.');
		}
		const problem = databaseAddressProblem(a);
		if (problem) {
			return failed(problem);
		}
		const node = this.instantiationService.invokeFunction(accessor => {
			try { return accessor.get(IDatabasesNodeService); } catch { return undefined; }
		});
		if (!node) {
			return failed('A database server can only be reached from the AnyAgent desktop app.');
		}
		const saved = typed ? undefined : await this.saved(a);
		if (saved && isWeakerSsl(a.ssl, saved.ssl)) {
			return failed(`The SSL setting now protects this connection less than when the password of ${describeDatabaseAddress(a)} was saved, so the password was not sent. Type it again in the connection settings of the card to use it with this setting.`, true);
		}
		if (token.isCancellationRequested) {
			return failed('Stopped.');
		}
		const password = typed || saved?.password;
		const id = generateUuid();
		const listener = token.onCancellationRequested(() => { node.cancel(id).catch(() => { }); });
		try {
			const res = await node.run({ id, address: formatDatabaseAddress(a), ...(password ? { password } : {}), tasks });
			if (res.ok && saved && isWeakerSsl(saved.ssl, a.ssl)) {
				await this.savePassword(address, saved.password);
			}
			if (res.signInFailed && !password) {
				return { ...res, needsPassword: true, error: `The password of ${describeDatabaseAddress(a)} is not saved on this computer. Type it in the connection settings of the card.\n${res.error ?? ''}`.trim() };
			}
			return res.signInFailed ? { ...res, needsPassword: true } : res;
		} catch (err) {
			return failed(`The database connection could not be started. Original error: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			listener.dispose();
		}
	}
}
