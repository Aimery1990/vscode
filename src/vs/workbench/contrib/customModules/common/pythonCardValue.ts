/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-238 (ANYAG-0998): a Python card's code in its ticket value has ONE key: `code` (what the page shows and saves,
 * and what a run runs). `pythonCode` is an older name of the same code: read only when there is no `code`, and turned
 * into `code` by the next save or run (never two copies that can differ).
 */

/** What a run writes into the card's value (its result); everything else stays as it is. */
export const PYTHON_RUN_VALUE_KEYS = ['output', 'result', 'exitCode', 'durationMs', 'lastExecuted', 'interpolatedCode'] as const;

function isRecord(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** The value of a Python card as an object (a JSON text or an object); a plain text is its code. */
export function pythonValueObject(value: unknown): Record<string, unknown> | undefined {
	if (isRecord(value)) {
		return value;
	}
	if (typeof value !== 'string' || !value.trim()) {
		return undefined;
	}
	const t = value.trim();
	if (t.startsWith('{') && t.endsWith('}')) {
		try {
			const parsed: unknown = JSON.parse(t);
			if (isRecord(parsed)) {
				return parsed;
			}
		} catch {
			// not JSON: the code itself
		}
	}
	return { code: t };
}

/** The code a Python card's value holds (`code`, else the older `pythonCode`); undefined: none (the template's runs). */
export function pythonCodeOfValue(value: Readonly<Record<string, unknown>> | undefined): string | undefined {
	if (!value) {
		return undefined;
	}
	if (value.code !== undefined && value.code !== null) {
		return String(value.code);
	}
	if (value.pythonCode !== undefined && value.pythonCode !== null) {
		return String(value.pythonCode);
	}
	return undefined;
}

/** The value with its code under `code` only (an older `pythonCode` moved there, never two copies). */
export function pythonValueWithOneCodeKey(value: Readonly<Record<string, unknown>>): Record<string, unknown> {
	const out: Record<string, unknown> = { ...value };
	const code = pythonCodeOfValue(value);
	delete out.pythonCode;
	if (code !== undefined) {
		out.code = code;
	}
	return out;
}

/**
 * CI-238: the value a run of a Python card writes: the card's value as it is (its code, interpreter, scripts, time limit
 * and lock untouched; one code key) with the run's result. A run never copies the template's code or settings into the
 * value.
 */
export function pythonValueAfterRun(current: unknown, result: Readonly<Record<string, unknown>>): Record<string, unknown> {
	const out = pythonValueWithOneCodeKey(pythonValueObject(current) ?? {});
	PYTHON_RUN_VALUE_KEYS.forEach(k => delete out[k]);
	for (const [k, v] of Object.entries(result)) {
		if (v !== undefined) {
			out[k] = v;
		}
	}
	return out;
}
