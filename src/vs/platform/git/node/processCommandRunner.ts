/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'child_process';
import { promises as fs } from 'fs';
import { ICommandOutputSoFar, IGitExecOptions, IGitExecResult } from '../common/localGitService.js';
import { secretEnvNamesToRemove } from '../common/secretEnv.js';
import { ILimitedProgram } from './limitedPrograms.js';

/*
 * Runs one local process for the AnyAgent `git` (CI-24) and `shell` (CI-55) components. The process never waits for a
 * person: stdin is closed, and on POSIX it runs in its own session (no controlling terminal); the whole process group
 * is killed on timeout / cancel (SIGTERM, then SIGKILL after 2 s). stdout / stderr are captured up to a byte limit
 * each. The result promise never rejects: the exit code (or `error`) tells what happened.
 */

/** Default timeout of a command. */
export const PROCESS_EXEC_DEFAULT_TIMEOUT_MS = 120_000;
/** Default bytes kept per output stream. */
export const PROCESS_EXEC_DEFAULT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/** CI-189: after a stopped command's own process ended, the rest of its process group gets this long, then SIGKILL. */
const STOPPED_GROUP_GRACE_MS = 300;

export interface IRunningProcessCommand {
	readonly result: Promise<IGitExecResult>;
	/** Stops the command (and its child processes). */
	kill(): void;
	/** CI-260: what it printed so far. */
	output?(): ICommandOutputSoFar;
}

export interface IProcessCommandSpec {
	/** Executable (a name looked up on PATH, or an absolute path). */
	readonly executable: string;
	/** argv after the executable; passed to spawn without a shell. */
	readonly args: readonly string[];
	/** Name used in messages, e.g. `git` or `zsh`. */
	readonly label: string;
	/** Environment set over the process environment and under `options.env`. */
	readonly baseEnv?: Readonly<Record<string, string>>;
	/** Variables removed from the inherited process environment. */
	readonly removeEnv?: readonly string[];
	/** Message when the executable does not exist. */
	readonly notFoundMessage?: string;
	/** CI-257: told what happens to the process (startedProcesses.ts). */
	readonly observer?: IProcessObserver;
	/** CI-276: puts the program inside a limit; with an error it does not run. */
	readonly limited?: ILimitedProgram;
}

/** CI-257 */
export interface IProcessObserver {
	started(pid: number): void;
	/** The process itself ended (its output may still be held open by others). */
	exited(): void;
	/** Awaited before a stopped command is killed (never rejects, never takes long). */
	beforeKill(): Promise<void>;
	killed(): void;
}

/** CI-257: a stopped command answers after this long, also when something outside its group still holds its output. */
const STOPPED_OUTPUT_MAX_WAIT_MS = 9000;
/** CI-288: the same without an observer: nobody looks for such programs, so there is only the SIGKILL after 2 s to wait for. */
const UNWATCHED_OUTPUT_MAX_WAIT_MS = 3000;

class StreamBuffer {
	private readonly _chunks: Buffer[] = [];
	private _size = 0;
	/** CI-188: bytes the stream produced in all. */
	total = 0;
	/** CI-188: with keepTail, the last bytes of the stream (at most half of the limit). */
	private _tail: Buffer[] = [];
	private _tailSize = 0;
	truncated = false;

	constructor(private readonly _max: number, private readonly _keepTail = false) { }

	push(chunk: Buffer): void {
		this.total += chunk.length;
		if (this._keepTail) {
			this._pushKeepTail(chunk);
			return;
		}
		if (this._size >= this._max) {
			this.truncated = true;
			return;
		}
		const room = this._max - this._size;
		const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
		if (part.length < chunk.length) {
			this.truncated = true;
		}
		this._chunks.push(part);
		this._size += part.length;
	}

	/** CI-188: the first half of the limit is kept, then always the newest bytes (up to the other half). */
	private _pushKeepTail(chunk: Buffer): void {
		const half = Math.floor(this._max / 2);
		if (this._size < half) {
			const part = chunk.subarray(0, half - this._size);
			this._chunks.push(part);
			this._size += part.length;
			chunk = chunk.subarray(part.length);
		}
		if (chunk.length === 0) {
			return;
		}
		this._tail.push(chunk);
		this._tailSize += chunk.length;
		while (this._tailSize > half && this._tail.length > 0) {
			const extra = this._tailSize - half;
			const first = this._tail[0];
			this.truncated = true;
			if (first.length <= extra) {
				this._tail.shift();
				this._tailSize -= first.length;
			} else {
				this._tail[0] = first.subarray(extra);
				this._tailSize -= extra;
			}
		}
	}

	text(): string {
		if (this._keepTail) {
			const head = Buffer.concat(this._chunks).toString('utf8');
			const tail = Buffer.concat(this._tail).toString('utf8');
			return this.truncated ? `${head}\n… [${this.total - this._size - this._tailSize} bytes of output left out here] …\n${tail}` : `${head}${tail}`;
		}
		const text = Buffer.concat(this._chunks).toString('utf8');
		return this.truncated ? `${text}\n… [output truncated after ${this._max} bytes]` : text;
	}
}

/** Starts the process; the result promise never rejects. */
export function startProcessCommand(spec: IProcessCommandSpec, options: IGitExecOptions = {}): IRunningProcessCommand {
	const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : PROCESS_EXEC_DEFAULT_TIMEOUT_MS;
	const maxBytes = options.maxOutputBytes && options.maxOutputBytes > 0 ? options.maxOutputBytes : PROCESS_EXEC_DEFAULT_MAX_OUTPUT_BYTES;
	const isWindows = process.platform === 'win32';
	const start = Date.now();
	let proc: cp.ChildProcess | undefined;
	let killRequested: 'timeout' | 'cancel' | undefined;
	let settled = false;
	const stdout = new StreamBuffer(maxBytes, !!options.keepTail);
	const stderr = new StreamBuffer(maxBytes, !!options.keepTail);
	let lastOutputMs: number | undefined;
	const output = (): ICommandOutputSoFar => ({ stdout: stdout.text(), stderr: stderr.text(), stdoutBytes: stdout.total, stderrBytes: stderr.total, durationMs: Date.now() - start, lastOutputMs });

	const killTree = (signal: NodeJS.Signals) => {
		if (!proc?.pid) {
			// CI-189: not spawned yet: the spawn below sees killRequested and kills it at once
			return;
		}
		if (!isWindows) {
			// CI-189: the whole process group, also when the shell itself already ended (its children may live on)
			try {
				process.kill(-proc.pid, signal);
				return;
			} catch {
				// no such group (already gone, or the child has not made its own group yet): the process itself below
			}
		}
		if (proc.exitCode !== null || proc.signalCode !== null) {
			return;
		}
		try {
			if (!isWindows && proc.pid) {
				process.kill(proc.pid, signal);
			} else if (isWindows && proc.pid) {
				// CI-188: the whole tree (a shell's children too), not only the shell
				cp.spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => { try { proc?.kill(signal); } catch { /* already gone */ } });
			} else {
				proc.kill(signal);
			}
		} catch {
			try { proc.kill(signal); } catch { /* already gone */ }
		}
	};
	const stop = (reason: 'timeout' | 'cancel') => {
		if (killRequested) {
			return;
		}
		killRequested = reason;
		if (spec.observer && proc?.pid) {
			spec.observer.beforeKill().then(killNow, killNow);
		} else if (proc) {
			killNow();
		}
	};
	const killNow = () => {
		killTree('SIGTERM');
		setTimeout(() => killTree('SIGKILL'), 2000);
		spec.observer?.killed();
		// CI-288: also without an observer: a program that left the process group can hold the output open for ever
		setTimeout(() => {
			if (!settled) {
				proc?.stdout?.destroy();
				proc?.stderr?.destroy();
			}
		}, spec.observer ? STOPPED_OUTPUT_MAX_WAIT_MS : UNWATCHED_OUTPUT_MAX_WAIT_MS);
	};

	const result = (async (): Promise<IGitExecResult> => {
		const fail = (error: string): IGitExecResult => ({ exitCode: -1, stdout: '', stderr: '', durationMs: Date.now() - start, timedOut: false, error });
		if (options.cwd) {
			try {
				const stat = await fs.stat(options.cwd);
				if (!stat.isDirectory()) {
					return fail(`Not a directory: ${options.cwd}`);
				}
			} catch {
				return fail(`Directory does not exist: ${options.cwd}`);
			}
		}
		let command: { readonly executable: string; readonly args: readonly string[] } = spec;
		if (spec.limited) {
			const wrapped = await spec.limited.wrap(spec.executable, spec.args);
			if (wrapped.error !== undefined) {
				return { ...fail(wrapped.error), limitFailed: wrapped.error };
			}
			command = wrapped;
		}
		if (killRequested) {
			return { ...fail('Cancelled'), cancelled: true };
		}
		const env: Record<string, string | undefined> = { ...process.env };
		for (const key of spec.removeEnv ?? []) {
			delete env[key];
		}
		if (options.removeSecretEnv) {
			// CI-188: variables whose names look like secrets are not passed on (unless the user listed them)
			for (const key of secretEnvNamesToRemove(env, options.removeSecretEnv.keep)) {
				delete env[key];
			}
		}
		Object.assign(env, spec.baseEnv ?? {}, options.env ?? {}, spec.limited?.env ?? {});
		return new Promise<IGitExecResult>(resolve => {
			let spawnError: string | undefined;
			try {
				proc = cp.spawn(command.executable, [...command.args], {
					cwd: options.cwd,
					env,
					stdio: ['ignore', 'pipe', 'pipe'],
					detached: !isWindows,
					windowsHide: true,
					shell: false
				});
			} catch (err) {
				const code = (err as NodeJS.ErrnoException)?.code;
				resolve(fail(code === 'E2BIG'
					? `Could not start ${spec.label}: the environment / arguments are too large (E2BIG).`
					: `Could not start ${spec.label}: ${(err as Error)?.message ?? String(err)}`));
				return;
			}
			if (proc.pid) {
				spec.observer?.started(proc.pid);
			}
			// CI-189: stopped while it was being started: kill it as soon as it exists
			if (killRequested) {
				killNow();
			}
			const timer = setTimeout(() => stop('timeout'), timeoutMs);
			proc.stdout?.on('data', (chunk: Buffer) => { lastOutputMs = Date.now() - start; stdout.push(chunk); });
			proc.stderr?.on('data', (chunk: Buffer) => { lastOutputMs = Date.now() - start; stderr.push(chunk); });
			proc.on('error', (err: NodeJS.ErrnoException) => {
				spawnError = err.code === 'ENOENT'
					? (spec.notFoundMessage ?? `${spec.label} executable not found ('${spec.executable}').`)
					: err.code === 'E2BIG' ? `Could not start ${spec.label}: the environment / arguments are too large (E2BIG).` : (err.message || String(err));
				// 'close' normally follows; make sure the promise settles even if it does not
				setTimeout(() => {
					if (!settled) {
						settled = true;
						clearTimeout(timer);
						resolve(fail(spawnError!));
					}
				}, 200);
			});
			proc.on('exit', () => {
				spec.observer?.exited();
				// CI-189: a stopped command whose own process has ended: a child that ignored SIGTERM still holds stdout /
				// stderr open, so 'close' (and the result) would wait for the SIGKILL 2 s later. What is left of the group
				// gets a short grace for its own clean-up, then is killed: Stop answers quickly and leaves nothing behind.
				if (killRequested && !isWindows && proc?.pid) {
					const pid = proc.pid;
					setTimeout(() => { try { process.kill(-pid, 'SIGKILL'); } catch { /* the group is gone */ } }, STOPPED_GROUP_GRACE_MS);
				}
			});
			proc.on('close', (code, signal) => {
				if (settled) {
					return;
				}
				settled = true;
				clearTimeout(timer);
				const timedOut = killRequested === 'timeout';
				const cancelled = killRequested === 'cancel';
				if (killRequested && !isWindows && proc?.pid) {
					// CI-189: a stopped command leaves nothing behind: whatever is left of its process group is killed
					try { process.kill(-proc.pid, 'SIGKILL'); } catch { /* the group is gone */ }
				}
				let exitCode = typeof code === 'number' ? code : (timedOut ? 124 : (signal ? 128 : -1));
				let error: string | undefined;
				if (spawnError) {
					exitCode = -1;
					error = spawnError;
				} else if (timedOut) {
					error = `${spec.label} timed out after ${Math.round(timeoutMs / 1000)}s and was stopped`;
				} else if (cancelled) {
					error = 'Cancelled';
				}
				resolve({
					...output(),
					exitCode,
					timedOut,
					cancelled: cancelled || undefined,
					signal: !killRequested && signal ? signal : undefined, // CI-263
					stdoutTruncated: stdout.truncated || undefined,
					stderrTruncated: stderr.truncated || undefined,
					error
				});
			});
		});
	})();

	return { result, kill: () => stop('cancel'), output };
}
