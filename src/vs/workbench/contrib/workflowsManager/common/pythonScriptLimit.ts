/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * Time limit of a Python script run by a ticket (Python card, workflow Python node, schema editor test run).
 * When the limit is reached the runner stops waiting and disposes the script's terminal (which ends the script).
 * Such a run is a FAILURE with a clear error: before this, the runner kept the initial exit code 0 and reported the
 * script as successful with no output, so a slow script looked like one that set no OUTPUT.
 */
export const PYTHON_SCRIPT_TIMEOUT_MS = 60_000;
/** Scripts calling the host (CREATE_TICKETS / RUN_TICKETS / GET_OUTPUTS / GET_TICKET) wait for other runs: longer limit. */
export const PYTHON_SCRIPT_HOST_RPC_TIMEOUT_MS = 600_000;

/** Exit code reported for a script stopped at the time limit (the `timeout` command's convention). */
export const PYTHON_SCRIPT_TIMEOUT_EXIT_CODE = 124;

export function pythonScriptTimeoutMs(needsHostRpc: boolean): number {
	return needsHostRpc ? PYTHON_SCRIPT_HOST_RPC_TIMEOUT_MS : PYTHON_SCRIPT_TIMEOUT_MS;
}

export function pythonScriptTimeoutError(limitMs: number): string {
	const s = Math.round(limitMs / 1000);
	return `Python script did not finish within ${s} s and was stopped (time limit ${s} s)`;
}

export interface IPythonScriptEnd {
	readonly success: boolean;
	readonly exitCode: number;
	/** Set only for an unsuccessful end that has no script error text of its own (the time limit). */
	readonly error?: string;
	/** The script's result counts only when it ended by itself. */
	readonly keepResult: boolean;
}

/**
 * How a script run ended: by itself with `exitCode`, or at the time limit (`timedOut`). A timed-out run is unsuccessful
 * whatever exit code was recorded, and its partial result file (if any) is not used.
 */
export function judgePythonScriptEnd(exitCode: number, timedOut: boolean, limitMs: number): IPythonScriptEnd {
	if (timedOut) {
		return { success: false, exitCode: PYTHON_SCRIPT_TIMEOUT_EXIT_CODE, error: pythonScriptTimeoutError(limitMs), keepResult: false };
	}
	return { success: exitCode === 0, exitCode, keepResult: true };
}
