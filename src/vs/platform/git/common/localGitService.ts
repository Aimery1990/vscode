/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../instantiation/common/instantiation.js';

export const ILocalGitService = createDecorator<ILocalGitService>('localGitService');

export interface IGitPullOptions {
	readonly allowHardResetOnDivergence?: boolean;
}

/** Options of {@link ILocalGitService.exec} (AnyAgent git component, CI-24). */
export interface IGitExecOptions {
	/** Working directory (native path). Must exist. */
	readonly cwd?: string;
	/** Kills the process (and its children) after this many ms. */
	readonly timeoutMs?: number;
	/** Extra environment variables (merged over the process environment and the non-interactive defaults). */
	readonly env?: Readonly<Record<string, string>>;
	/** Bytes kept per stream (stdout / stderr); the rest is dropped and the stream marked truncated. */
	readonly maxOutputBytes?: number;
	/** CI-188: keep the start AND the end of a long output (half of maxOutputBytes each) instead of only the start. */
	readonly keepTail?: boolean;
	/** CI-188: remove inherited variables whose names look like secrets (secretEnv.ts), except the names in `keep`. */
	readonly removeSecretEnv?: { readonly keep?: readonly string[] };
}

/** Result of {@link ILocalGitService.exec}. Never rejects for a failing git command: the exit code tells. */
export interface IGitExecResult {
	/** Exit code; -1 when git could not be started, 124 on timeout (when the process reported no code). */
	readonly exitCode: number;
	readonly stdout: string;
	readonly stderr: string;
	readonly durationMs: number;
	readonly timedOut: boolean;
	readonly cancelled?: boolean;
	readonly stdoutTruncated?: boolean;
	readonly stderrTruncated?: boolean;
	/** CI-188: bytes each stream produced in all (also the ones not kept). */
	readonly stdoutBytes?: number;
	readonly stderrBytes?: number;
	/** CI-260: when it last printed something (ms after its start); undefined: it printed nothing. */
	readonly lastOutputMs?: number;
	/** Why git could not be started or was stopped. */
	readonly error?: string;
	/** CI-257 (IShellExecRequest.follow): what the command started and is still running. */
	readonly stillRunning?: readonly IStartedProcess[];
	/** CI-257: what the command had started outside its process group and was closed with it (time limit, cancel). */
	readonly closedProcesses?: readonly IClosedProcess[];
}

/** CI-260: a command that is still running: what it printed so far ({@link ILocalGitService.commandOutput}). */
export type ICommandOutputSoFar = Pick<IGitExecResult, 'stdout' | 'stderr' | 'stdoutBytes' | 'stderrBytes' | 'durationMs' | 'lastOutputMs'>;

/** CI-257: a process a command started (the topmost one of an app and its helpers). */
export interface IStartedProcess {
	readonly pid: number;
	/** The program's file name, e.g. "node". */
	readonly name: string;
	/** The command line as it is (not masked). */
	readonly command: string;
	/** ms since 1970. */
	readonly startedAt: number;
	/** Processes below it. */
	readonly children?: number;
	/** Never closed: an app opened for the user (`app`) or a background program others use too, like tmux (`shared`). */
	readonly kept?: 'app' | 'shared';
}

export interface IClosedProcess extends IStartedProcess {
	/** It did not end when asked and was ended by force. */
	readonly forced?: boolean;
}

/** CI-257: the end of a run of commands ({@link ILocalGitService.endCommandRun}). */
export interface ICommandRunEnd {
	readonly closed: readonly IClosedProcess[];
	/** Left open: see IStartedProcess.kept; without `kept` it could not be ended. */
	readonly stillRunning: readonly IStartedProcess[];
}

/** Shells the AnyAgent `shell` component can run (CI-55). */
export type LocalShellType = 'zsh' | 'bash' | 'sh';

/** Request of {@link ILocalGitService.execShell} (AnyAgent shell component, CI-55). */
export interface IShellExecRequest {
	readonly shell: LocalShellType;
	/** Script passed as ONE argv entry to `<shell> -c`; never concatenated with other text. */
	readonly script: string;
	/** Working directory (native path). Must exist. */
	readonly cwd?: string;
	/** Environment variables set over the process environment (user settings and the values of {variables}). */
	readonly env?: Readonly<Record<string, string>>;
	readonly timeoutMs?: number;
	readonly maxOutputBytes?: number;
	/** CI-188: see IGitExecOptions.keepTail. */
	readonly keepTail?: boolean;
	/** CI-188: see IGitExecOptions.removeSecretEnv. */
	readonly removeSecretEnv?: { readonly keep?: readonly string[] };
	/**
	 * CI-188: run with this computer's own shell: `shell` on macOS / Linux, cmd.exe on Windows (where `shell` is not
	 * used). Without it Windows is refused (the Shell card runs zsh / bash / sh only).
	 */
	readonly platformShell?: boolean;
	/**
	 * CI-257: follow the processes the command starts, also those that leave its process group (macOS and Linux; no
	 * effect on Windows). `runId`: the run it belongs to; {@link ILocalGitService.endCommandRun} closes what its commands
	 * left running. Without `runId` nothing is closed later (a stopped command's own processes are closed at once).
	 */
	readonly follow?: { readonly runId?: string };
}

/**
 * Low-level service for executing git commands on the local machine.
 * Used in the shared process where Node.js APIs are available.
 * All path arguments are native file-system paths.
 */
export interface ILocalGitService {
	readonly _serviceBrand: undefined;

	clone(operationId: string, cloneUrl: string, targetPath: string, ref?: string): Promise<void>;
	pull(operationId: string, repoPath: string, options?: IGitPullOptions): Promise<boolean>;
	checkout(operationId: string, repoPath: string, treeish: string, detached?: boolean): Promise<void>;
	revParse(repoPath: string, ref: string): Promise<string>;
	fetch(operationId: string, repoPath: string): Promise<void>;
	revListCount(repoPath: string, fromRef: string, toRef: string): Promise<number>;
	cancel(operationId: string): Promise<void>;
	/**
	 * Runs `git <args>` as an argv array (no shell), non-interactively (`GIT_TERMINAL_PROMPT=0`, no controlling
	 * terminal), capturing stdout, stderr, exit code and duration. Cancel it with {@link cancel}.
	 */
	exec(operationId: string, args: readonly string[], options?: IGitExecOptions): Promise<IGitExecResult>;
	/**
	 * Runs `<shell> -c <script>` (CI-55) non-interactively (stdin closed, no controlling terminal), capturing stdout,
	 * stderr, exit code and duration; the process group is killed on timeout and on {@link cancel}.
	 */
	execShell(operationId: string, request: IShellExecRequest): Promise<IGitExecResult>;
	/** CI-260: what a running {@link execShell} command printed so far; undefined: it is not running (any more). */
	commandOutput(operationId: string): Promise<ICommandOutputSoFar | undefined>;
	/**
	 * CI-260: a new folder of its own in the system's temporary folder, readable by this user only, for the output of a
	 * run's commands. Such folders that are older than a day are deleted here.
	 */
	createCommandOutputFolder(): Promise<string>;
	/**
	 * CI-257: the run is over: stops its running commands and closes what they left running (asked first, by force after
	 * a few seconds). Later commands of this run are not started. Nothing on Windows.
	 */
	endCommandRun(runId: string): Promise<ICommandRunEnd>;
}
