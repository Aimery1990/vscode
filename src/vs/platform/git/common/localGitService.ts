/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../instantiation/common/instantiation.js';
import { IBlockedAction, IWriteLimit } from './writeLimit.js';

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
	/** CI-276: an AI run started it: where it may write (macOS; elsewhere without effect). Not put on: it does not run. */
	readonly limit?: IWriteLimit;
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
	/** CI-263: the signal that ended the command's own process (a crash, or somebody else stopped it); never a stop by AnyAgent. */
	readonly signal?: string;
	/** CI-263 (follow): how much memory and CPU its programs used. */
	readonly use?: ICommandUse;
	/** CI-263 (follow): AnyAgent stopped the command to protect this computer. */
	readonly stoppedFor?: IComputerStop;
	/** CI-276 (limit): what the system stopped it, and what it started, from doing. */
	readonly blocked?: readonly IBlockedAction[];
	/** CI-276: the limit could not be put on, so the program did not run: the words of the system. */
	readonly limitFailed?: string;
	/** CI-281: git locks a command that the limit stopped left behind: AnyAgent took it away, or it is still there. */
	readonly gitLocks?: readonly IGitLockLeft[];
}

/** CI-281: an `index.lock` a stopped git command left. `removed`: certain that it was its own, so it is gone. */
export interface IGitLockLeft {
	readonly path: string;
	readonly removed: boolean;
}

/** CI-263: what one program used, as far as it was seen (a look every few seconds). Memory: what is in RAM (RSS). */
export interface IProgramUse {
	readonly pid: number;
	readonly name: string;
	/** The command line as it is (not masked). */
	readonly command: string;
	readonly peakBytes: number;
	/** At the last look. */
	readonly bytes: number;
	/** Over the last looks (about 20 s), when it was seen long enough. */
	readonly growthPerSec?: number;
	/** 100: one processor core. Over the last 30 s at most. */
	readonly cpuPercent: number;
	/** The longest time it kept two or more cores busy without a break, and how much it used then. */
	readonly busySeconds?: number;
	readonly busyPercent?: number;
	/** From its start to the last look. */
	readonly seconds: number;
	/** It ended while the program that started it went on. */
	readonly gone?: boolean;
	/** It holds more than a quarter of the memory, or kept several cores busy for over a minute. */
	readonly heavy?: boolean;
}

export interface ICommandUse {
	/** The memory of this computer. */
	readonly computerBytes: number;
	/** The programs that used the most memory or CPU (at most 3). */
	readonly programs: readonly IProgramUse[];
}

/** CI-263: programs that were stopped because memory or disk space of this computer was nearly gone. */
export interface IComputerStop {
	readonly why: 'memory' | 'disk';
	/** Together, when they were stopped. */
	readonly usedBytes: number;
	readonly growthPerSec?: number;
	/** Memory of this computer, and what was still available of it. */
	readonly computerBytes: number;
	readonly availableBytes: number;
	/** disk: free space when the command started and when it was stopped. */
	readonly diskBefore?: number;
	readonly diskFree?: number;
	/** The biggest ones. */
	readonly programs: readonly IProgramUse[];
}

/** CI-263: what happened with programs of a run that no command waits for ({@link ILocalGitService.programNews}). */
export interface IProgramNews {
	/** Stopped to protect this computer. */
	readonly stopped: readonly IComputerStop[];
	/** IProgramUse.heavy, each told once. */
	readonly heavy: readonly IProgramUse[];
	readonly computerBytes: number;
}

/** CI-260: a command that is still running: what it printed so far ({@link ILocalGitService.commandOutput}). */
export type ICommandOutputSoFar = Pick<IGitExecResult, 'stdout' | 'stderr' | 'stdoutBytes' | 'stderrBytes' | 'durationMs' | 'lastOutputMs'> & {
	/** AI-60 (follow): its programs used almost no CPU for the last minute: the ones that run now (at most 3). Undefined: they work, or it is not known. */
	readonly idle?: readonly IProgramUse[];
};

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
	/** CI-263: not told yet. */
	readonly news?: IProgramNews;
}

/** CI-265: a program that runs now ({@link ILocalGitService.runningPrograms}). */
export interface IRunningProgram {
	readonly pid: number;
	readonly ppid: number;
	readonly pgid: number;
	/** With the pid it identifies the program (a pid can be given to another one later). */
	readonly start: string;
	readonly name: string;
	/** The command line as it is (not masked). */
	readonly command: string;
	/**
	 * run: proven to be started by the asked run; anyagent: AnyAgent itself (also another one that runs), its helpers, its
	 * terminals and what runs above it; other: everything else.
	 */
	readonly of: 'run' | 'anyagent' | 'other';
	/** A helper of the app that is its parent (a renderer ...): it ends with it. */
	readonly helper?: boolean;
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
	 * `keepId` (CI-265, instead of `runId`): what these commands start stays open, but is remembered as theirs.
	 */
	readonly follow?: { readonly runId?: string; readonly keepId?: string };
	/** CI-276: an AI run started it: where it may write (macOS; elsewhere without effect). Not put on: it does not run. */
	readonly limit?: IWriteLimit;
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
	/** CI-276: what the limit of a running {@link execShell} command stopped since the last call. */
	commandBlocked(operationId: string): Promise<readonly IBlockedAction[]>;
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
	/** CI-265: the programs that run now, and whose they are for the run (or keepId) `id`; undefined: not known (Windows). */
	runningPrograms(id: string): Promise<readonly IRunningProgram[] | undefined>;
	/** CI-263: what happened with the programs of `id` since the last time this was asked; undefined: nothing. */
	programNews(id: string): Promise<IProgramNews | undefined>;
	/**
	 * CI-265: sends `signal` to those of the programs that are still the same ones (pid and start) and proven to be of `id`
	 * right now, each by its number. The pids that ended within 2 s.
	 */
	closePrograms(id: string, programs: readonly Pick<IRunningProgram, 'pid' | 'start'>[], signal: string): Promise<readonly number[]>;
}
