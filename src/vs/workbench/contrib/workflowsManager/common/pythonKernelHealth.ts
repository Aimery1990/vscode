/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-157: is a workflow's Python runtime (kernel.py, one per run) still alive, and what to say when it is not.
 *
 * The kernel works through files in its own folder (`anyagent_wf_kernel_<runId>` in the temp folder): `ready.flag`
 * (written once it listens, removed when it exits normally), `heartbeat.flag` (the time, rewritten about every second
 * by its main loop, even while a step runs in a worker thread), `kernel_stderr.log` (everything it writes to stderr,
 * Python tracebacks and fatal-signal dumps included) and `kernel_exit.json` (why it stopped, when it stopped on its own).
 *
 * Before CI-157 a step waited for its answer file forever: a kernel that died mid-step left the run "running" for good
 * (seen as a loop node that never finished). And every AnyAgent window (and every test instance) removed ALL kernel
 * folders of the temp folder when it started, so the kernels of runs in other windows died with it.
 */

export const KERNEL_DIR_PREFIX = 'anyagent_wf_kernel_';
export const KERNEL_READY_FILE = 'ready.flag';
export const KERNEL_HEARTBEAT_FILE = 'heartbeat.flag';
export const KERNEL_STDERR_FILE = 'kernel_stderr.log';
export const KERNEL_EXIT_FILE = 'kernel_exit.json';

/** How long the engine waits for a new kernel to say it is ready (the terminal's shell and Python start first). */
export const KERNEL_READY_TIMEOUT_MS = 30000;
/** A kernel whose heartbeat is older than this is treated as gone (it is rewritten about every second). */
export const KERNEL_HEARTBEAT_STALE_MS = 45000;
/** Startup clean-up: a kernel folder is removed only when its heartbeat is older than this (its kernel is gone). */
export const KERNEL_DIR_ABANDONED_MS = 10 * 60 * 1000;
/**
 * A folder without a heartbeat (a kernel of an older build, which may still serve a run waiting for a person in another
 * window) is removed only when the folder has not changed for this long.
 */
export const KERNEL_DIR_NO_HEARTBEAT_ABANDONED_MS = 24 * 60 * 60 * 1000;

/** The kernel folder of a run; a restart gets a new folder, so the old process can never touch the new one's files. */
export function kernelDirName(runId: string, restartCount: number): string {
	return restartCount > 0 ? `${KERNEL_DIR_PREFIX}${runId}_r${restartCount}` : `${KERNEL_DIR_PREFIX}${runId}`;
}

/** Parses heartbeat.flag (seconds since 1970, written by Python). Undefined when missing or unreadable. */
export function parseHeartbeatMs(text: string | undefined): number | undefined {
	if (!text) {
		return undefined;
	}
	const sec = Number(text.trim());
	return Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : undefined;
}

export interface IKernelProbe {
	/** ready.flag exists (the kernel removes it when it exits normally). */
	readonly readyExists: boolean;
	/** heartbeat.flag time, when there is one. */
	readonly heartbeatMs?: number;
	/** kernel_exit.json exists (the kernel wrote why it stopped). */
	readonly exitRecorded?: boolean;
	/** The terminal running the kernel reported that its process ended. */
	readonly processExited?: boolean;
	readonly now: number;
}

/**
 * `alive`: the kernel can take steps. `dead`: it stopped (exited, killed, its folder removed, or silent for longer than
 * KERNEL_HEARTBEAT_STALE_MS). A kernel that never wrote a heartbeat (an older kernel.py) counts as alive while its
 * ready.flag exists, as before CI-157.
 */
export function kernelLiveness(p: IKernelProbe): 'alive' | 'dead' {
	if (p.processExited || p.exitRecorded || !p.readyExists) {
		return 'dead';
	}
	if (p.heartbeatMs !== undefined && p.now - p.heartbeatMs > KERNEL_HEARTBEAT_STALE_MS) {
		return 'dead';
	}
	return 'alive';
}

/**
 * Startup clean-up of kernel folders left in the temp folder: true only for folders no running kernel uses any more.
 * A folder of a kernel that belongs to another AnyAgent window or instance keeps a fresh heartbeat and is kept.
 */
export function isAbandonedKernelDir(p: { readonly heartbeatMs?: number; readonly dirMtimeMs?: number; readonly now: number }): boolean {
	if (p.heartbeatMs !== undefined) {
		return p.now - p.heartbeatMs > KERNEL_DIR_ABANDONED_MS;
	}
	if (p.dirMtimeMs === undefined) {
		return false;
	}
	return p.now - p.dirMtimeMs > KERNEL_DIR_NO_HEARTBEAT_ABANDONED_MS;
}

export interface IKernelExitInfo {
	/** Why kernel.py stopped (its own words), e.g. "shutdown requested", "kernel folder removed", "uncaught exception". */
	readonly reason?: string;
	readonly exitCode?: number;
	readonly pid?: number;
}

/** Parses kernel_exit.json; undefined when missing or not JSON. */
export function parseKernelExitInfo(text: string | undefined): IKernelExitInfo | undefined {
	if (!text) {
		return undefined;
	}
	try {
		const o = JSON.parse(text);
		if (!o || typeof o !== 'object') {
			return undefined;
		}
		return {
			reason: typeof o.reason === 'string' ? o.reason : undefined,
			exitCode: typeof o.exitCode === 'number' ? o.exitCode : undefined,
			pid: typeof o.pid === 'number' ? o.pid : undefined
		};
	} catch {
		return undefined;
	}
}

/** The last `maxLines` non-empty lines of the kernel's stderr (most useful part of a traceback), at most `maxChars`. */
export function stderrTail(text: string | undefined, maxLines = 12, maxChars = 1500): string {
	const lines = (text || '').split(/\r?\n/).map(l => l.trimEnd()).filter(l => l.trim().length > 0);
	let tail = lines.slice(-maxLines).join('\n');
	if (tail.length > maxChars) {
		tail = tail.slice(tail.length - maxChars);
	}
	return tail;
}

/**
 * The raw diagnosis of a stopped kernel, one line per fact: exit reason / code from the kernel itself or its terminal,
 * the pid, how long it was silent, then the tail of its stderr. Never empty.
 */
export function describeKernelStop(d: {
	readonly exit?: IKernelExitInfo;
	readonly terminalExitCode?: number;
	/** The terminal reported that the process ended (with or without an exit code). */
	readonly processExited?: boolean;
	readonly readyExists?: boolean;
	readonly dirExists?: boolean;
	readonly heartbeatMs?: number;
	readonly now: number;
	readonly stderr?: string;
}): string {
	const parts: string[] = [];
	if (d.exit?.reason) {
		parts.push(`Python runtime exited: ${d.exit.reason}${d.exit.exitCode !== undefined ? ` (exit code ${d.exit.exitCode})` : ''}.`);
	} else if (d.terminalExitCode !== undefined && d.terminalExitCode !== 0) {
		parts.push(`Python process ended with exit code ${d.terminalExitCode}${d.terminalExitCode === 137 || d.terminalExitCode === 9 ? ' (killed: kill -9 or out of memory)' : ''}.`);
	} else if (d.processExited) {
		// a kernel that stops on its own always writes kernel_exit.json; without it the process was killed (the terminal
		// reports exit code 0 or none for a process ended by a signal)
		parts.push(`Python process was killed without an exit record (exit code ${d.terminalExitCode ?? 'none'}; killed by a signal, e.g. kill -9 or out of memory).`);
	} else if (d.dirExists === false) {
		parts.push('The Python runtime folder was removed while the run used it.');
	} else if (d.readyExists === false) {
		parts.push('The Python process ended without saying why (it may have been killed or run out of memory).');
	} else if (d.heartbeatMs !== undefined) {
		parts.push(`The Python process stopped responding ${Math.round((d.now - d.heartbeatMs) / 1000)} s ago.`);
	} else {
		parts.push('The Python process stopped responding.');
	}
	if (d.exit?.pid !== undefined) {
		parts.push(`pid ${d.exit.pid}.`);
	}
	const tail = stderrTail(d.stderr);
	if (tail) {
		parts.push(`stderr:\n${tail}`);
	}
	return parts.join(' ');
}

/** The error of a Python step whose kernel stopped while it ran: one plain sentence, then the raw diagnosis. */
export function kernelStoppedDuringStepMessage(raw: string): string {
	return `The Python runtime stopped while this step was running, so the step did not finish. Original error: ${raw}`;
}

/** The error when the kernel was gone before a step and could not be started again. */
export function kernelRestartFailedMessage(raw: string): string {
	return `The Python runtime stopped and could not be started again, so this step did not run. Original error: ${raw}`;
}

/** CI-276: the imports, functions and classes a Python step defines (a new kernel gets the variables, not these). */
export function definitionsOf(code: string): string {
	const out: string[] = [];
	let inside = false;
	let brackets = false;
	for (const line of code.split(/\r?\n/)) {
		if (brackets) {
			out.push(line);
			brackets = !line.includes(')');
		} else if (/^(import|from)\s/.test(line)) {
			inside = false;
			out.push(line);
			brackets = line.includes('(') && !line.includes(')');
		} else if (/^(async\s+def|def|class)\s|^@/.test(line)) {
			inside = true;
			out.push(line);
		} else if (inside && (/^\s/.test(line) || line === '' || /^[)\]}]/.test(line))) {
			out.push(line);
		} else {
			inside = false;
		}
	}
	return out.join('\n').trim();
}
