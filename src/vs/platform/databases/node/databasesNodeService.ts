/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { DATABASE_CONNECT_TIMEOUT_MS, DATABASE_STATEMENT_TIMEOUT_MS, DatabaseTask, IDatabaseRequest, IDatabaseResponse, IDatabasesNodeService, IDatabaseStatement, IDatabaseStatementRecord, IDatabaseTaskResult } from '../common/databases.js';
import { parseDatabaseAddress, ServerDatabaseKind, withoutPassword } from '../common/databaseAddress.js';
import { classifyServerSql } from '../common/sqlDialect.js';
import { describeDatabaseError, PlainDatabaseError, rawDatabaseError } from './databaseErrors.js';
import { DatabaseLimits, IDatabaseSession, IDatabaseSessionOptions } from './databaseSession.js';
import { openMySqlSession } from './mysqlSession.js';
import { openOracleSession } from './oracleSession.js';
import { openPostgresSession } from './postgresSession.js';
import { ISshTunnel, openSshTunnel, SshTunnelError } from './sshTunnel.js';

/** CI-316: opens a connection per request, runs its tasks in order and closes it, whatever happens. */
export class DatabasesNodeService extends Disposable implements IDatabasesNodeService {

	declare readonly _serviceBrand: undefined;

	private readonly running = new Map<string, () => void>();
	private readonly stopping = new WeakMap<IDatabaseSession, Promise<void>>();

	constructor(private readonly limits: DatabaseLimits = {}) {
		super();
		this._register(toDisposable(() => {
			for (const stop of [...this.running.values()]) {
				stop();
			}
		}));
	}

	async cancel(id: string): Promise<void> {
		this.running.get(id)?.();
	}

	async run(request: IDatabaseRequest): Promise<IDatabaseResponse> {
		const started = Date.now();
		const results: IDatabaseTaskResult[] = [];
		let session: IDatabaseSession | undefined;
		let tunnel: ISshTunnel | undefined;
		let stopped = false;
		let statementsFailure: { readonly rolledBack: boolean } | undefined;
		const parsed = parseDatabaseAddress(request.address);
		if (!parsed) {
			return { ok: false, results, ms: 0, error: 'This is not the address of a database server AnyAgent knows.' };
		}
		const address = parsed.address;
		let destroy: () => void = () => { };
		let destroyTunnel: () => void = () => { };
		/** Stopping a statement needs a connection of its own through the tunnel, so the tunnel stays until that is done. */
		const closeTunnel = () => { void ((session && this.stopping.get(session)) ?? Promise.resolve()).then(() => destroyTunnel()); };
		const stop = () => {
			stopped = true;
			this.stopStatement(session);
			destroy();
			closeTunnel();
		};
		this.running.set(request.id, stop);
		let phase: 'connect' | 'work' = 'connect';
		try {
			if (address.ssh) {
				tunnel = await openSshTunnel({
					ssh: address.ssh, secret: request.sshSecret, hostKey: request.sshHostKey, timeoutMs: this.limits.connectTimeoutMs ?? DATABASE_CONNECT_TIMEOUT_MS,
					onDestroyer: d => {
						destroyTunnel = d;
						if (stopped) {
							d();
						}
					}
				});
			}
			const ca = address.ssl === 'verify' && address.caFile ? await this.readCaFile(address.caFile) : undefined;
			const through = tunnel;
			const options: IDatabaseSessionOptions = {
				address, password: request.password, ca,
				connectTimeoutMs: this.limits.connectTimeoutMs ?? DATABASE_CONNECT_TIMEOUT_MS,
				maxRows: this.limits.maxRows, exactCountRows: this.limits.exactCountRows,
				...(through ? { openStream: (host = address.host, port = address.port) => through.openStream(host, port) } : {}),
				onDestroyer: d => {
					destroy = d;
					if (stopped) {
						d();
					}
				}
			};
			session = await (address.kind === 'postgres' ? openPostgresSession(options) : address.kind === 'oracle' ? openOracleSession(options) : openMySqlSession(options));
			phase = 'work';
			for (const task of request.tasks) {
				if (stopped) {
					throw new Error('Stopped.');
				}
				if (task.type === 'statements') {
					const records: IDatabaseStatementRecord[] = [];
					try {
						results.push({ statements: records, result: await this.runStatements(session, task, records) });
					} catch (err) {
						results.push({ statements: records.map(r => r.error ? { ...r, error: withoutPassword(withoutPassword(r.error, request.password), request.sshSecret) } : r) });
						statementsFailure = { rolledBack: await this.undo(session, task, records, address.kind) };
						throw err;
					}
				} else {
					results.push(await this.timed(session, async s => {
						switch (task.type) {
							case 'tables': return { tables: await s.tables() };
							case 'describe': return { info: await s.describe(task.table) };
							case 'page': return { page: await s.page(task.table, task.limit, task.offset) };
						}
					}));
				}
			}
			return { ok: true, results, version: session.version, ms: Date.now() - started };
		} catch (err) {
			const ssh = err instanceof SshTunnelError ? err : tunnel?.lost;
			const problem = stopped ? { text: 'Stopped: the connection to the database was closed.' } : ssh ? { text: rawDatabaseError(ssh) } : describeDatabaseError(err, address, phase, Boolean(request.password));
			const clean = (text: string) => withoutPassword(withoutPassword(text, request.password), request.sshSecret);
			return {
				ok: false, results, version: session?.version, ms: Date.now() - started,
				error: clean(problem.text),
				...(address.ssh && !stopped && (ssh || phase === 'connect') ? { failedPart: ssh ? ssh.part : tunnel ? 'database' as const : 'ssh' as const } : {}),
				...(ssh?.signInFailed ? { sshSignInFailed: true } : {}),
				...(ssh?.hostKey ? { sshHostKey: ssh.hostKey } : {}),
				...(problem.signInFailed ? { signInFailed: true } : {}),
				...(statementsFailure?.rolledBack ? { rolledBack: true } : {})
			};
		} finally {
			this.running.delete(request.id);
			await session?.close().catch(() => { });
			destroy();
			closeTunnel();
		}
	}

	private async readCaFile(path: string): Promise<string> {
		try {
			return await fs.readFile(path, 'utf8');
		} catch (err) {
			throw new PlainDatabaseError(`The certificate file could not be read: ${path}`, err);
		}
	}

	/** Best effort: the user may have no right to do it, or the server is gone. */
	private stopStatement(session: IDatabaseSession | undefined): void {
		if (session) {
			this.stopping.set(session, session.stopStatement().catch(() => { }));
		}
	}

	/** Runs `work` with the time limit of one statement; when it is over, the connection is closed. */
	private async timed<T>(session: IDatabaseSession, work: (session: IDatabaseSession) => Promise<T>): Promise<T> {
		const limit = this.limits.statementTimeoutMs ?? DATABASE_STATEMENT_TIMEOUT_MS;
		let timer: Timeout | undefined;
		try {
			return await Promise.race([
				work(session),
				new Promise<never>((_, reject) => {
					timer = setTimeout(() => {
						reject(new PlainDatabaseError(`The database did not answer within ${Math.round(limit / 1000)} seconds, so the statement was stopped.`));
						this.stopStatement(session);
						session.destroy();
					}, limit);
				})
			]);
		} finally {
			clearTimeout(timer);
		}
	}

	private async runStatements(session: IDatabaseSession, task: Extract<DatabaseTask, { type: 'statements' }>, records: IDatabaseStatementRecord[]): Promise<IDatabaseTaskResult['result']> {
		if (task.mode !== 'single') {
			await session.begin(task.mode === 'readOnly');
		}
		let result: IDatabaseTaskResult['result'];
		for (const st of task.statements) {
			result = await this.runStatement(session, st, records);
		}
		if (task.mode === 'readOnly') {
			await session.rollback();
		} else if (task.mode === 'transaction') {
			await session.commit();
		}
		return result;
	}

	private async runStatement(session: IDatabaseSession, st: IDatabaseStatement, records: IDatabaseStatementRecord[]): Promise<IDatabaseTaskResult['result']> {
		const base = { sql: st.sql, ...(st.params ? { params: st.params } : {}), ...(st.paramNames ? { paramNames: st.paramNames } : {}) };
		try {
			const outcome = await this.timed(session, s => s.execute(st));
			const changed = outcome.changed ?? 0;
			if (st.expectRows !== undefined && changed !== st.expectRows) {
				throw new PlainDatabaseError(`${st.label || 'A row'}: the statement changed ${changed} row(s) instead of ${st.expectRows} (the row may have been changed or removed since it was loaded).`);
			}
			records.push({ ...base, ...(outcome.rows ? { resultRows: outcome.rows.rows.length } : outcome.changed !== undefined ? { rowCount: outcome.changed } : {}) });
			return outcome.rows;
		} catch (err) {
			records.push({ ...base, error: rawDatabaseError(err) });
			throw err;
		}
	}

	/** Undoes a failed statements task; false when something of it stays (MySQL and Oracle can not undo CREATE / ALTER / DROP). */
	private async undo(session: IDatabaseSession, task: Extract<DatabaseTask, { type: 'statements' }>, records: readonly IDatabaseStatementRecord[], kind: ServerDatabaseKind): Promise<boolean> {
		if (task.mode === 'single') {
			return false;
		}
		try {
			await session.rollback();
		} catch {
			// the connection is gone: the server undoes what was not committed
		}
		// such a statement also keeps everything before it, on Oracle even when it fails itself
		const kept = records.findLastIndex(r => (!r.error || kind === 'oracle') && classifyServerSql(r.sql, kind) === 'ddl');
		return session.canUndoSchemaChanges || !records.slice(0, kept + 1).some(r => !r.error);
	}
}
