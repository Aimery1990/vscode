/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * Time limit of a Python script run by a ticket (Python card, workflow Python node, schema editor test run).
 * When the limit is reached the runner stops waiting and disposes the script's terminal (which ends the script).
 * Such a run is a FAILURE with a clear error: before this, the runner kept the initial exit code 0 and reported the
 * script as successful with no output, so a slow script looked like one that set no OUTPUT.
 *
 * CI-77: the limit is a VISIBLE per-card setting "Time limit" (`pythonTimeoutSec`: seconds > 0, or 0 = no limit, no upper
 * bound — the user decides), stored like the
 * other python settings (`pythonPath`, `pythonEnvMode`): on the card's definition (template YAML / freestyle_schema.json
 * / workflow node) and, as an override, in the ticket's stored value of the card (the JSON with `code`, `pythonPath`, ...).
 * A non-empty ticket value wins over the template, the same way the ticket's stored `code` / `pythonPath` win.
 * Empty everywhere: the default, 120 s, or 600 s for scripts that call the app (CREATE_TICKETS / RUN_TICKETS / ...).
 * "No limit" (0): no timer at all; the run ends by itself or with the Stop button (which aborts it like any other run).
 */
export const PYTHON_SCRIPT_TIMEOUT_MS = 120_000;
/** Scripts calling the host (CREATE_TICKETS / RUN_TICKETS / GET_OUTPUTS / GET_TICKET) wait for other runs: longer limit. */
export const PYTHON_SCRIPT_HOST_RPC_TIMEOUT_MS = 600_000;

/** Exit code reported for a script stopped at the time limit (the `timeout` command's convention). */
export const PYTHON_SCRIPT_TIMEOUT_EXIT_CODE = 124;

/** Storage key of the "Time limit" setting, on the card definition and in the ticket's stored value. */
export const PYTHON_TIME_LIMIT_KEY = 'pythonTimeoutSec';
/** UI name of the setting; the timeout error names it. */
export const PYTHON_TIME_LIMIT_LABEL = 'Time limit';
/** The stored value meaning "No limit". */
export const PYTHON_TIME_LIMIT_NO_LIMIT = 0;
/** UI name of the "no limit" choice. */
export const PYTHON_TIME_LIMIT_NO_LIMIT_LABEL = 'No limit';

// CI-136: GET_TICKETS and GET_PRIMITIVES_CATALOG call the app too (ticket Python cards ask the app, never a local copy)
const HOST_RPC_CALL = /\b(?:CREATE_TICKETS|create_tickets|RUN_TICKETS|run_tickets|GET_OUTPUTS|get_outputs|GET_TICKETS?|get_tickets?|GET_PRIMITIVES_CATALOG|get_primitives_catalog)\s*\(/;

/** True when the script calls the app (and so waits for other runs): its default limit is 600 s instead of 120 s. */
export function pythonScriptNeedsHostRpc(code: string | undefined): boolean {
	return HOST_RPC_CALL.test(code || '');
}

export function pythonScriptTimeoutMs(needsHostRpc: boolean): number {
	return needsHostRpc ? PYTHON_SCRIPT_HOST_RPC_TIMEOUT_MS : PYTHON_SCRIPT_TIMEOUT_MS;
}

/** The default limit in seconds (used when "Time limit" is empty on the card and on the template). */
export function defaultPythonTimeLimitSec(needsHostRpc: boolean): number {
	return pythonScriptTimeoutMs(needsHostRpc) / 1000;
}

export function pythonScriptTimeoutError(limitMs: number): string {
	const s = Math.round(limitMs / 1000);
	return `Python script did not finish within ${s} s and was stopped. Change "${PYTHON_TIME_LIMIT_LABEL}" on this card to allow more time.`;
}

function isEmptySetting(raw: unknown): boolean {
	return raw === undefined || raw === null || String(raw).trim() === '';
}

/**
 * A "Time limit" value: empty (no seconds, no error), a positive number of seconds (no upper bound), 0 = no limit,
 * or an error (negative / not a number).
 */
export function parsePythonTimeLimitSec(raw: unknown): { seconds?: number; error?: string } {
	if (isEmptySetting(raw)) {
		return {};
	}
	const seconds = typeof raw === 'number' ? raw : Number(String(raw).trim());
	if (!Number.isFinite(seconds) || seconds < 0) {
		return { error: `"${PYTHON_TIME_LIMIT_LABEL}" must be a positive number of seconds, or 0 for "${PYTHON_TIME_LIMIT_NO_LIMIT_LABEL}" (got '${String(raw)}').` };
	}
	return { seconds };
}

/** The configured value that applies: the card's own (ticket) value when set, otherwise the template's. */
export function pickPythonTimeLimitSetting(own: unknown, template: unknown): unknown {
	return isEmptySetting(own) ? (isEmptySetting(template) ? undefined : template) : own;
}

export interface IPythonTimeLimit {
	/** The limit that applies in seconds; 0 = no limit (the default when the applicable value is invalid). */
	readonly seconds: number;
	/** Where it comes from: this card's own value, the template (ticket card without its own value), or the default. */
	readonly source: 'card' | 'template' | 'default';
	/** Set when the applicable value is out of range / not a number: the run fails with this text instead of running. */
	readonly error?: string;
}

/**
 * The effective "Time limit" of a Python card. `own` is the value stored on this card (the ticket's stored value, or the
 * definition when there is no ticket), `template` the template's value for a ticket card (undefined elsewhere).
 */
export function resolvePythonTimeLimit(own: unknown, template: unknown, needsHostRpc: boolean): IPythonTimeLimit {
	const source: IPythonTimeLimit['source'] = !isEmptySetting(own) ? 'card' : !isEmptySetting(template) ? 'template' : 'default';
	const parsed = parsePythonTimeLimitSec(pickPythonTimeLimitSetting(own, template));
	if (parsed.seconds !== undefined) {
		return { seconds: parsed.seconds, source };
	}
	if (parsed.error) {
		return { seconds: defaultPythonTimeLimitSec(needsHostRpc), source, error: parsed.error };
	}
	return { seconds: defaultPythonTimeLimitSec(needsHostRpc), source: 'default' };
}

/** The limit in ms for the runner, or undefined for "No limit" (no timer). */
export function pythonTimeLimitMs(limit: IPythonTimeLimit): number | undefined {
	return limit.seconds === PYTHON_TIME_LIMIT_NO_LIMIT ? undefined : limit.seconds * 1000;
}

/**
 * Text shown on the card, e.g. "Time limit: 120 s (default)", "Time limit: 300 s (template)", "Time limit: 300 s",
 * "Time limit: No limit; runs until it ends or you press Stop".
 */
export function describePythonTimeLimit(limit: IPythonTimeLimit): string {
	if (limit.error) {
		return `${PYTHON_TIME_LIMIT_LABEL}: invalid (use a positive number of seconds, or ${PYTHON_TIME_LIMIT_NO_LIMIT_LABEL})`;
	}
	const suffix = limit.source === 'default' ? ' (default)' : limit.source === 'template' ? ' (template)' : '';
	if (limit.seconds === PYTHON_TIME_LIMIT_NO_LIMIT) {
		return `${PYTHON_TIME_LIMIT_LABEL}: ${PYTHON_TIME_LIMIT_NO_LIMIT_LABEL}${suffix}; runs until it ends or you press Stop`;
	}
	return `${PYTHON_TIME_LIMIT_LABEL}: ${limit.seconds} s${suffix}`;
}

/** Tooltip of the setting: what it does and how the default is chosen. */
export function pythonTimeLimitTooltip(): string {
	return 'Seconds the script may run before it is stopped and the card fails (any positive number). '
		+ `Empty: ${PYTHON_SCRIPT_TIMEOUT_MS / 1000} s, or ${PYTHON_SCRIPT_HOST_RPC_TIMEOUT_MS / 1000} s for scripts that call CREATE_TICKETS / RUN_TICKETS / GET_OUTPUTS / GET_TICKET. `
		+ `"${PYTHON_TIME_LIMIT_NO_LIMIT_LABEL}": the script runs until it ends or you press Stop. A value set on a ticket wins over the template.`;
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
