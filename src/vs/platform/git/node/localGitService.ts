/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'child_process';
import { CancellationError } from '../../../base/common/errors.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { ICommandOutputSoFar, ICommandRunEnd, IGitExecOptions, IGitExecResult, IGitPullOptions, ILocalGitService, IProgramNews, IRunningProgram, IShellExecRequest } from '../common/localGitService.js';
import { IBlockedAction, IWriteLimit } from '../common/writeLimit.js';
import { createCommandOutputFolder } from './commandOutputFolder.js';
import { IRunningGitCommand, startGitCommand } from './gitCommandRunner.js';
import { ILimitedProgram, LimitedPrograms } from './limitedPrograms.js';
import { processReader } from './processSnapshot.js';
import { startShellCommand } from './shellCommandRunner.js';
import { IFollowedCommand, StartedProcesses } from './startedProcesses.js';
import { ILogService } from '../../log/common/log.js';

export class LocalGitService implements ILocalGitService {
	declare readonly _serviceBrand: undefined;

	private _runningProcesses = new Map<string, cp.ChildProcess>();
	private _runningCommands = new Map<string, IRunningGitCommand>();
	/** CI-276: those with a limit. */
	private readonly _limitedCommands = new Map<string, ILimitedProgram>();
	private readonly _followedCommands = new Map<string, IFollowedCommand>();
	/** CI-189: operations cancelled before they started (the cancel overtook the start): killed as soon as they start. */
	private _cancelledEarly = new Set<string>();

	constructor(
		@ILogService private readonly _logService: ILogService,
		private readonly _execFile: typeof cp.execFile = cp.execFile,
		/** CI-276: the write limits of AI runs (macOS). */
		private _limited?: LimitedPrograms,
	) {
		const reader = processReader();
		this._started = reader ? new StartedProcesses(reader, { onError: m => this._logService.warn(`[LocalGitService] ${m}`) }) : undefined;
	}

	private _limitFor(limit: IWriteLimit | undefined, cwd: string | undefined): ILimitedProgram | undefined {
		if (!limit || process.platform !== 'darwin') {
			return undefined;
		}
		this._limited ??= new LimitedPrograms(m => this._logService.warn(`[LocalGitService] ${m}`));
		return this._limited.limit(limit, cwd);
	}

	/** CI-257: what the followed commands started (undefined on Windows). */
	private readonly _started: StartedProcesses | undefined;
	/** CI-257: the commands of each run that are running now. */
	private readonly _runOperations = new Map<string, Map<string, Promise<unknown>>>();
	/** CI-257: runs that ended: a command that arrives late is not started. */
	private readonly _endedRuns = new Set<string>();

	private _exec(operationId: string, args: string[], cwd?: string): Promise<string> {
		return new Promise((resolve, reject) => {
			this._logService.trace(`[LocalGitService] git ${args.join(' ')}${cwd ? ` (cwd: ${cwd})` : ''}`);
			const proc = this._execFile('git', args, { cwd, encoding: 'utf8' }, (err, stdout, stderr) => {
				if (!this._runningProcesses.delete(operationId)) {
					reject(new CancellationError());
					return;
				}
				if (err) {
					this._logService.error(`[LocalGitService] git ${args[0]} failed:`, err.message, stderr);
					reject(err);
					return;
				}
				resolve(stdout);
			});

			this._runningProcesses.set(operationId, proc);
		});
	}

	async clone(operationId: string, cloneUrl: string, targetPath: string, ref?: string): Promise<void> {
		const args = ['clone'];
		if (ref) {
			args.push('--branch', ref);
		}
		args.push('--', cloneUrl, targetPath);
		await this._exec(operationId, args);
	}

	async pull(operationId: string, repoPath: string, options?: IGitPullOptions): Promise<boolean> {
		const before = (await this._exec(operationId, ['rev-parse', 'HEAD'], repoPath)).trim();

		try {
			await this._exec(operationId, ['pull', '--ff-only'], repoPath);
		} catch (err) {
			if (!this._isFastForwardPullFailure(err)) {
				throw err;
			}

			const error = err as { message?: string };
			this._logService.warn(`[LocalGitService] Fast-forward pull failed for ${repoPath}: ${error?.message ?? String(err)}. Retrying after fetch.`);
			await this._exec(operationId, ['fetch', '--prune'], repoPath);

			try {
				await this._exec(operationId, ['pull', '--ff-only'], repoPath);
			} catch (retryErr) {
				if (!this._isFastForwardPullFailure(retryErr)) {
					throw retryErr;
				}

				if (!options?.allowHardResetOnDivergence) {
					throw retryErr;
				}

				const upstream = await this._getSafeHardResetTarget(operationId, repoPath);
				if (!upstream) {
					throw retryErr;
				}

				this._logService.warn(`[LocalGitService] Pull retries exhausted for ${repoPath}. Performing hard reset to ${upstream}.`);
				await this._exec(operationId, ['reset', '--hard', upstream], repoPath);
			}
		}

		const after = (await this._exec(operationId, ['rev-parse', 'HEAD'], repoPath)).trim();
		return before !== after;
	}

	private _isFastForwardPullFailure(err: unknown): err is cp.ExecFileException & { stderr?: string } {
		const error = err as (cp.ExecFileException & { stderr?: string; message?: string }) | undefined;
		if (error?.code !== 128) {
			return false;
		}

		const details = `${error.stderr ?? ''}\n${error.message ?? ''}`;
		return /not possible to fast-forward|non-fast-forward/i.test(details);
	}

	private async _getSafeHardResetTarget(operationId: string, repoPath: string): Promise<string | undefined> {
		const status = (await this._exec(operationId, ['status', '--porcelain'], repoPath)).trim();
		if (status.length > 0) {
			return undefined;
		}

		let upstream: string;
		try {
			upstream = (await this._exec(operationId, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], repoPath)).trim();
		} catch {
			return undefined;
		}

		const behind = await this._revListCount(operationId, repoPath, 'HEAD', '@{u}');
		const ahead = await this._revListCount(operationId, repoPath, '@{u}', 'HEAD');
		if (ahead === undefined || behind === undefined || ahead <= 0 || behind <= 0) {
			return undefined;
		}

		return upstream;
	}

	private async _revListCount(operationId: string, repoPath: string, fromRef: string, toRef: string): Promise<number | undefined> {
		const result = await this._exec(operationId, ['rev-list', '--count', `${fromRef}..${toRef}`], repoPath);
		const parsed = Number(result.trim());
		if (!Number.isFinite(parsed)) {
			this._logService.warn(`[LocalGitService] Failed to parse rev-list count for ${fromRef}..${toRef} in ${repoPath}: ${result}`);
			return undefined;
		}

		return parsed;
	}

	async checkout(operationId: string, repoPath: string, treeish: string, detached?: boolean): Promise<void> {
		const args = detached
			? ['checkout', '--detach', treeish]
			: ['checkout', treeish];
		await this._exec(operationId, args, repoPath);
	}

	async revParse(repoPath: string, ref: string): Promise<string> {
		return (await this._exec(generateUuid(), ['rev-parse', ref], repoPath)).trim();
	}

	async fetch(operationId: string, repoPath: string): Promise<void> {
		await this._exec(operationId, ['fetch'], repoPath);
	}

	async revListCount(repoPath: string, fromRef: string, toRef: string): Promise<number> {
		const result = await this._exec(generateUuid(), ['rev-list', '--count', `${fromRef}..${toRef}`], repoPath);
		return Number(result.trim()) || 0;
	}

	async exec(operationId: string, args: readonly string[], options?: IGitExecOptions): Promise<IGitExecResult> {
		this._logService.trace(`[LocalGitService] exec git ${args.join(' ')}${options?.cwd ? ` (cwd: ${options.cwd})` : ''}`);
		const limited = this._limitFor(options?.limit, options?.cwd);
		const running = startGitCommand(args, options, undefined, limited);
		this._runningCommands.set(operationId, running);
		if (this._cancelledEarly.delete(operationId)) {
			running.kill();
		}
		try {
			const result = await running.result;
			return limited ? await limited.ended(result) : result;
		} finally {
			this._runningCommands.delete(operationId);
		}
	}

	async execShell(operationId: string, request: IShellExecRequest): Promise<IGitExecResult> {
		this._logService.trace(`[LocalGitService] exec ${request.shell} -c <script ${request.script.length} chars>${request.cwd ? ` (cwd: ${request.cwd})` : ''}`);
		const runId = request.follow?.runId;
		if (runId && this._endedRuns.has(runId)) {
			return { exitCode: -1, stdout: '', stderr: '', durationMs: 0, timedOut: false, cancelled: true, error: 'Cancelled' };
		}
		// CI-257: the AI Agent's commands are followed: what they start is known, also when it left the process group
		// (keepId, CI-265: remembered as started by the same agent, never closed)
		const followId = runId ?? request.follow?.keepId ?? generateUuid();
		const limited = this._limitFor(request.limit, request.cwd);
		const followed = request.follow ? this._started?.follow(followId, generateUuid(), request.script, { cwd: request.cwd, stop: () => running.kill() }) : undefined;
		const running = startShellCommand(followed ? { ...request, env: { ...request.env, ...followed.env } } : request, followed, limited);
		this._runningCommands.set(operationId, running);
		if (followed) {
			this._followedCommands.set(operationId, followed);
		}
		if (limited) {
			this._limitedCommands.set(operationId, limited);
		}
		if (this._cancelledEarly.delete(operationId)) {
			running.kill();
		}
		const done = (async (): Promise<IGitExecResult> => {
			try {
				const raw = await running.result;
				const result = limited ? await limited.ended(raw) : raw;
				if (!followed) {
					return result;
				}
				const { stillRunning, closed, use, stoppedFor } = await followed.ended();
				return {
					...result, ...(stillRunning.length ? { stillRunning } : {}), ...(closed.length ? { closedProcesses: closed } : {}), ...(use ? { use } : {}),
					// CI-263: a stop to protect this computer is not a stop by the user
					...(stoppedFor ? { stoppedFor, cancelled: undefined, error: undefined } : {})
				};
			} finally {
				this._runningCommands.delete(operationId);
				this._limitedCommands.delete(operationId);
				this._followedCommands.delete(operationId);
				if (followed && !runId && !request.follow?.keepId) {
					this._started?.forget(followId);
				}
			}
		})();
		if (!runId) {
			return done;
		}
		const operations = this._runOperations.get(runId) ?? new Map<string, Promise<unknown>>();
		this._runOperations.set(runId, operations.set(operationId, done));
		try {
			return await done;
		} finally {
			operations.delete(operationId);
		}
	}

	async commandOutput(operationId: string): Promise<ICommandOutputSoFar | undefined> {
		const output = this._runningCommands.get(operationId)?.output?.();
		const idle = output && this._followedCommands.get(operationId)?.idle();
		return idle ? { ...output, idle } : output;
	}

	async commandBlocked(operationId: string): Promise<readonly IBlockedAction[]> {
		return await this._limitedCommands.get(operationId)?.stoppedSoFar() ?? [];
	}

	createCommandOutputFolder(): Promise<string> {
		return createCommandOutputFolder(message => this._logService.warn(`[LocalGitService] ${message}`));
	}

	async endCommandRun(runId: string): Promise<ICommandRunEnd> {
		this._endedRuns.add(runId);
		const operations = this._runOperations.get(runId);
		this._runOperations.delete(runId);
		if (operations?.size) {
			const all = Promise.allSettled(operations.values());
			await Promise.all([...operations.keys()].map(id => this.cancel(id)));
			await all;
		}
		const end = await this._started?.endRun(runId) ?? { closed: [], stillRunning: [] };
		if (end.closed.length || end.stillRunning.length) {
			this._logService.info(`[LocalGitService] The commands of a run left processes behind. Closed: ${end.closed.map(p => `${p.name} (${p.pid})`).join(', ') || 'none'}. Left open: ${end.stillRunning.map(p => `${p.name} (${p.pid})`).join(', ') || 'none'}.`);
		}
		return end;
	}

	async programNews(id: string): Promise<IProgramNews | undefined> {
		return this._started?.news(id);
	}

	async runningPrograms(id: string): Promise<readonly IRunningProgram[] | undefined> {
		return this._started?.programs(id);
	}

	async closePrograms(id: string, programs: readonly Pick<IRunningProgram, 'pid' | 'start'>[], signal: string): Promise<readonly number[]> {
		return await this._started?.closeByNumber(id, programs, signal) ?? [];
	}

	async cancel(operationId: string): Promise<void> {
		const command = this._runningCommands.get(operationId);
		if (command) {
			this._runningCommands.delete(operationId);
			command.kill();
		} else if (!this._runningProcesses.has(operationId)) {
			// CI-189: not started yet: kill it when it starts (kept briefly, so an unknown id does not stay forever)
			this._cancelledEarly.add(operationId);
			setTimeout(() => this._cancelledEarly.delete(operationId), 60000);
		}
		const proc = this._runningProcesses.get(operationId);
		if (proc) {
			this._runningProcesses.delete(operationId);
			proc.kill();
		}
	}
}
