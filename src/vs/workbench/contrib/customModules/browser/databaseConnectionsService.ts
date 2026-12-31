/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { databaseAddressProblem, databasePasswordKey, DatabaseSsl, describeDatabaseAddress, formatDatabaseAddress, IDatabaseAddress, isWeakerSsl, parseDatabaseAddress, sshHostKeyKey, sshSecretKey } from '../../../../platform/databases/common/databaseAddress.js';
import { DatabaseTask, IDatabasesNodeService, ISshHostKey } from '../../../../platform/databases/common/databases.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IAnyAgentIdentityService } from '../../accountManagement/common/anyagentIdentity.js';
import { accountSecretKey } from '../common/anyagentAccountData.js';
import { IDatabaseConnectionsService, IDatabaseRunResult, ITypedSecrets } from '../common/databaseConnections.js';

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

	private async key(ofWhat: string): Promise<string> {
		// the account part of the key is known once the sign-in is confirmed
		await this.identityService.whenIdentityResolved().catch(() => undefined);
		return `${accountSecretKey('anyagent.database', this.storageService)}:${ofWhat}`;
	}

	private async saved(address: IDatabaseAddress): Promise<ISavedPassword | undefined> {
		try {
			const raw = await this.secretStorageService.get(await this.key(databasePasswordKey(address)));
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
			await this.secretStorageService.delete(await this.key(databasePasswordKey(a)));
			return;
		}
		await this.secretStorageService.set(await this.key(databasePasswordKey(a)), JSON.stringify({ password, ssl: a.ssl } satisfies ISavedPassword));
	}

	async hasSshSecret(address: string): Promise<boolean> {
		return Boolean(await this.sshSecret(parseDatabaseAddress(address)?.address));
	}

	private async sshSecret(address: IDatabaseAddress | undefined): Promise<string | undefined> {
		if (!address?.ssh || address.ssh.signIn === 'agent') {
			return undefined;
		}
		return (await this.secretStorageService.get(await this.key(sshSecretKey(address.ssh))).catch(() => undefined)) || undefined;
	}

	async saveSshSecret(address: string, secret: string): Promise<void> {
		const ssh = parseDatabaseAddress(address)?.address.ssh;
		if (ssh) {
			const key = await this.key(sshSecretKey(ssh));
			await (secret ? this.secretStorageService.set(key, secret) : this.secretStorageService.delete(key));
		}
	}

	async knownSshHostKey(address: string): Promise<ISshHostKey | undefined> {
		const ssh = parseDatabaseAddress(address)?.address.ssh;
		if (!ssh) {
			return undefined;
		}
		try {
			const raw = await this.secretStorageService.get(await this.key(sshHostKeyKey(ssh)));
			const parsed: Partial<ISshHostKey> | undefined = raw ? JSON.parse(raw) : undefined;
			return parsed?.type && parsed.fingerprint ? { type: parsed.type, fingerprint: parsed.fingerprint } : undefined;
		} catch {
			return undefined;
		}
	}

	async setKnownSshHostKey(address: string, hostKey: ISshHostKey | undefined): Promise<void> {
		const ssh = parseDatabaseAddress(address)?.address.ssh;
		if (ssh) {
			const key = await this.key(sshHostKeyKey(ssh));
			await (hostKey ? this.secretStorageService.set(key, JSON.stringify({ type: hostKey.type, fingerprint: hostKey.fingerprint } satisfies ISshHostKey)) : this.secretStorageService.delete(key));
		}
	}

	test(address: string, typed: ITypedSecrets = {}): Promise<IDatabaseRunResult> {
		return this.connect(address, [], CancellationToken.None, typed);
	}

	run(address: string, tasks: readonly DatabaseTask[], token = CancellationToken.None): Promise<IDatabaseRunResult> {
		return this.connect(address, tasks, token);
	}

	private async connect(address: string, tasks: readonly DatabaseTask[], token: CancellationToken, typed: ITypedSecrets = {}): Promise<IDatabaseRunResult> {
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
		const saved = typed.password ? undefined : await this.saved(a);
		if (saved && isWeakerSsl(a.ssl, saved.ssl)) {
			return failed(`The SSL setting now protects this connection less than when the password of ${describeDatabaseAddress(a)} was saved, so the password was not sent. Type it again in the connection settings of the card to use it with this setting.`, true);
		}
		const sshSecret = a.ssh ? typed.sshSecret || await this.sshSecret(a) : undefined;
		const sshHostKey = a.ssh ? await this.knownSshHostKey(address) : undefined;
		if (token.isCancellationRequested) {
			return failed('Stopped.');
		}
		const password = typed.password || saved?.password;
		const id = generateUuid();
		const listener = token.onCancellationRequested(() => { node.cancel(id).catch(() => { }); });
		try {
			const res = await node.run({ id, address: formatDatabaseAddress(a), ...(password ? { password } : {}), ...(sshSecret ? { sshSecret } : {}), ...(sshHostKey ? { sshHostKey } : {}), tasks });
			if (res.ok && saved && isWeakerSsl(saved.ssl, a.ssl)) {
				await this.savePassword(address, saved.password);
			}
			if (res.signInFailed && !password) {
				return { ...res, needsPassword: true, error: `The password of ${describeDatabaseAddress(a)} is not saved on this computer. Type it in the connection settings of the card.\n${res.error ?? ''}`.trim() };
			}
			return res.signInFailed || res.sshSignInFailed ? { ...res, needsPassword: true } : res;
		} catch (err) {
			return failed(`The database connection could not be started. Original error: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			listener.dispose();
		}
	}
}
