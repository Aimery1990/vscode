/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import {
	ICheckCriteria, INormalizedCheckCriteria, INormalizedNumberCriteria, INormalizedTextCriteria, isCheckCriteriaComplete, numberMatches, parseNumberValue,
	readCheckCriteriaOf, textConditionMatches
} from './checkCriteria.js';

/**
 * The Check component (CI-71): "Check (Assert)" asserts a value of the run, typically the output of an earlier card.
 *
 * ```yaml
 *   - id: check_nope
 *     label: Check Nope Error
 *     type: check
 *     checkValue: '{checkout_nope}'        # text with {variables}, resolved when the card runs
 *     checkMode: text                      # text (default) | number
 *     checkCriteria:                       # see checkCriteria.ts
 *       conditions:                        # text: passes when ANY condition matches
 *         - op: contains                   # equals | contains | like (* and ?)
 *           value: did not match
 *           ignoreCase: true
 *     # number: { equals: 3 } or { min: 0, minInclusive: true, max: 10, maxInclusive: false }
 * ```
 *
 * Running it (on its own or in a ticket run): the value is resolved, then judged. Pass: the card shows "Passed" with
 * the value. Fail: the card fails with "Expected <subject> <criterion>, got <value>", which fails a ticket run like any
 * failing card (unless the Check's own "Ignore error" is on). An empty value is judged like any other value (it passes
 * only a condition it meets).
 *
 * CI-72: a Check is the only thing that judges a value (a field value is never judged by itself), and like every
 * component it has one output: its {variable} is the boolean `true` (passed) or `false` (not passed). The reason is
 * shown on the card and kept in the run record, never as a separate variable. Results stored before CI-72 (with an
 * `output` text "Passed" / "Failed: ...") are read by their `passed` flag.
 *
 * A ticket may keep its own settings in its value (ticket.md, JSON like the git / shell cards); they win over the
 * template. The last result is stored there too (`checkLastResult`).
 *
 * Pure module: no I/O, no UI.
 */

export const CHECK_COMPONENT_TYPE = 'check';

export type CheckMode = 'text' | 'number';

/** The settings of a Check card. */
export interface ICheckComponentConfig {
	/** The value to check: text with {variables}. */
	checkValue?: string;
	/** `text` (default) or `number`. */
	checkMode?: CheckMode;
	/** Text `conditions`, or number `equals` / range (see checkCriteria.ts). */
	checkCriteria?: ICheckCriteria;
}

export const CHECK_CONFIG_KEYS = ['checkValue', 'checkMode', 'checkCriteria'] as const;

/** The result of one run of a Check. */
export interface ICheckRunResult {
	readonly passed: boolean;
	/** The resolved value that was checked. */
	readonly actual: string;
	/** The condition as text, e.g. `checkout_nope contains "did not match" (ignore case)`. */
	readonly expected: string;
	/** Failed: "Expected <criterion>, got <value>" (or what is missing). */
	readonly error?: string;
	/** ISO time of the run. */
	readonly at?: string;
	readonly durationMs?: number;
}

/** The ticket value of a Check card (ticket.md): the ticket's own settings and the last result. */
export interface ICheckTicketValue extends ICheckComponentConfig {
	checkLastResult?: ICheckRunResult;
}

/** At most this many characters of the checked value are stored with the result. */
export const CHECK_STORED_VALUE_MAX = 3000;

function isRecord(raw: unknown): raw is Record<string, unknown> {
	return !!raw && typeof raw === 'object' && !Array.isArray(raw);
}

/** `text` unless `number` is given. */
export function checkModeOf(config: ICheckComponentConfig | undefined): CheckMode {
	return String(config?.checkMode ?? '').trim().toLowerCase() === 'number' ? 'number' : 'text';
}

/** The criteria a new Check starts with (text: one "contains" condition, ignore case; number: at least 0). */
export function defaultCheckCriteria(mode: CheckMode = 'text'): ICheckCriteria {
	return mode === 'number' ? { min: 0, minInclusive: true } : { conditions: [{ op: 'contains', value: '', ignoreCase: true }] };
}

/** The criteria of a Check, normalized (text or number), or undefined when none is stored. */
export function readCheckCriteria(config: ICheckComponentConfig | undefined): INormalizedCheckCriteria | undefined {
	return readCheckCriteriaOf(checkModeOf(config), config?.checkCriteria);
}

/** The Check settings of a component (or of a ticket value): only the keys that are set. */
export function pickCheckConfig(source: Readonly<Record<string, unknown>> | ICheckComponentConfig | undefined): ICheckComponentConfig {
	const out: ICheckComponentConfig = {};
	if (!source) {
		return out;
	}
	const raw = source as Record<string, unknown>;
	if (typeof raw.checkValue === 'string' || typeof raw.checkValue === 'number') {
		out.checkValue = String(raw.checkValue);
	}
	if (typeof raw.checkMode === 'string' && raw.checkMode.trim()) {
		out.checkMode = raw.checkMode.trim().toLowerCase() === 'number' ? 'number' : 'text';
	}
	if (isRecord(raw.checkCriteria)) {
		out.checkCriteria = raw.checkCriteria as ICheckCriteria;
	}
	return out;
}

/** The ticket's own settings win over the template's (an empty ticket value keeps the template value). */
export function effectiveCheckConfig(template: ICheckComponentConfig, ticket: ICheckComponentConfig | undefined): ICheckComponentConfig {
	const out: ICheckComponentConfig = { ...template };
	if (!ticket) {
		return out;
	}
	if (ticket.checkValue !== undefined && ticket.checkValue.trim() !== '') {
		out.checkValue = ticket.checkValue;
	}
	if (ticket.checkMode) {
		out.checkMode = ticket.checkMode;
	}
	if (ticket.checkCriteria) {
		out.checkCriteria = ticket.checkCriteria;
	}
	return out;
}

/** Whether a parsed ticket value is the value of a Check card. */
export function isCheckTicketValue(raw: unknown): boolean {
	return isRecord(raw) && (raw.checkValue !== undefined || raw.checkCriteria !== undefined || raw.checkLastResult !== undefined);
}

function readStoredResult(raw: unknown): ICheckRunResult | undefined {
	if (!isRecord(raw) || typeof raw.passed !== 'boolean') {
		return undefined;
	}
	const str = (v: unknown) => typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v);
	return {
		passed: raw.passed,
		actual: str(raw.actual),
		expected: str(raw.expected),
		...(typeof raw.error === 'string' && raw.error ? { error: raw.error } : {}),
		...(typeof raw.at === 'string' && raw.at ? { at: raw.at } : {}),
		...(typeof raw.durationMs === 'number' ? { durationMs: raw.durationMs } : {})
	};
}

/** The ticket value of a Check card (JSON text or object), or undefined when it is not one. */
export function normalizeCheckTicketValue(raw: unknown): ICheckTicketValue | undefined {
	let value: unknown = raw;
	if (typeof raw === 'string') {
		const text = raw.trim();
		if (!text.startsWith('{')) {
			return undefined;
		}
		try {
			value = JSON.parse(text);
		} catch {
			return undefined;
		}
	}
	if (!isCheckTicketValue(value)) {
		return undefined;
	}
	const record = value as Record<string, unknown>;
	const out: ICheckTicketValue = pickCheckConfig(record);
	const last = readStoredResult(record.checkLastResult);
	if (last) {
		out.checkLastResult = last;
	}
	return out;
}

/** The ticket value to store: the ticket's own settings and the last result (the checked value cut to a few KB). */
export function buildCheckTicketValue(ticketConfig: ICheckComponentConfig | undefined, result: ICheckRunResult | undefined): ICheckTicketValue {
	const out: ICheckTicketValue = pickCheckConfig(ticketConfig);
	if (result) {
		out.checkLastResult = result.actual.length > CHECK_STORED_VALUE_MAX
			? { ...result, actual: `${result.actual.slice(0, CHECK_STORED_VALUE_MAX)}\n… [truncated: ${result.actual.length} characters in total]` }
			: { ...result };
	}
	return out;
}

/** The card's output (its {variable}, CI-72): `true` when the Check passed, `false` when it did not. */
export function checkMainOutput(result: Pick<ICheckRunResult, 'passed'>): boolean {
	return result.passed === true;
}

/** What the card's output is, for tooltips and docs. */
export const CHECK_OUTPUT_DESCRIPTION = 'true / false (true when the Check passed)';

// ---------------------------------------------------------------------------------------------------------------
// Plain-language text
// ---------------------------------------------------------------------------------------------------------------

/** The name used for the checked value: `checkout_nope` for exactly `{checkout_nope}`, else "the value". */
export function checkSubjectName(checkValue: string | undefined): string {
	const text = (checkValue ?? '').trim();
	const single = /^\{\{?\s*([^{}]+?)\s*\}?\}$/.exec(text);
	return single ? single[1] : 'the value';
}

function describeTextConditions(criteria: INormalizedTextCriteria): string | undefined {
	const parts = criteria.conditions.filter(c => c.value.trim() !== '').map(c => {
		const verb = c.op === 'equals' ? 'is' : c.op === 'contains' ? 'contains' : 'matches the pattern';
		return `${verb} "${c.value.trim()}" (${c.ignoreCase ? 'ignore case' : 'case-sensitive'})`;
	});
	if (!parts.length) {
		return undefined;
	}
	return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} or ${parts[parts.length - 1]}`;
}

function describeNumberCriteria(criteria: INormalizedNumberCriteria): string | undefined {
	if (criteria.mode === 'equals') {
		return `is ${criteria.equals}`;
	}
	const lo = criteria.min !== undefined ? `${criteria.minInclusive ? 'at least' : 'more than'} ${criteria.min}` : undefined;
	const hi = criteria.max !== undefined ? `${criteria.maxInclusive ? 'at most' : 'less than'} ${criteria.max}` : undefined;
	const range = [lo, hi].filter(Boolean).join(' and ');
	return range ? `is a number ${range}` : undefined;
}

/** The condition after the subject, e.g. `contains "did not match" (ignore case)`; undefined when incomplete. */
export function describeCheckCondition(config: ICheckComponentConfig | undefined): string | undefined {
	const criteria = readCheckCriteria(config);
	if (!criteria || !isCheckCriteriaComplete(criteria)) {
		return undefined;
	}
	return criteria.kind === 'text' ? describeTextConditions(criteria) : describeNumberCriteria(criteria);
}

/** What is missing before a Check can decide anything, or undefined when it is complete. */
export function checkConfigProblem(config: ICheckComponentConfig | undefined): string | undefined {
	if (!(config?.checkValue ?? '').trim()) {
		return 'Nothing to check: "Value to check" is empty';
	}
	if (!describeCheckCondition(config)) {
		return checkModeOf(config) === 'number' ? 'No condition: set a number or a bound' : 'No condition: type the text to compare with';
	}
	return undefined;
}

/**
 * The plain-language summary under a Check, e.g. `Passes when checkout_nope contains "did not match" (ignore case).
 * Otherwise this card fails, and so does the ticket run (unless Ignore error is on). Output: true / false.`
 */
export function describeCheckSummary(config: ICheckComponentConfig | undefined): string {
	const problem = checkConfigProblem(config);
	if (problem) {
		return `${problem}; until then this Check fails when it runs.`;
	}
	return `Passes when ${checkSubjectName(config?.checkValue)} ${describeCheckCondition(config)}. Otherwise this card fails, and so does the ticket run (unless Ignore error is on). Output: true when it passes, false when it does not.`;
}

// ---------------------------------------------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------------------------------------------

/** A resolved value as text (objects as JSON). */
export function checkValueText(value: unknown): string {
	if (value === undefined || value === null) {
		return '';
	}
	return typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function shownActual(actual: string): string {
	if (actual.trim() === '') {
		return 'an empty value';
	}
	const short = actual.length > 300 ? `${actual.slice(0, 299)}…` : actual;
	return JSON.stringify(short);
}

/**
 * Judges a resolved value (`actual`: the value of `checkValue` after its {variables} were replaced). Text conditions:
 * passes when any matches; number: the value must be a number meeting the criteria. Settings that cannot decide
 * anything (no value, no condition) fail with what is missing.
 */
export function evaluateCheck(config: ICheckComponentConfig | undefined, actualValue: unknown, at?: Date, durationMs?: number): ICheckRunResult {
	const actual = checkValueText(actualValue);
	const subject = checkSubjectName(config?.checkValue);
	const condition = describeCheckCondition(config);
	const expected = condition ? `${subject} ${condition}` : '';
	const stamp = { ...(at ? { at: at.toISOString() } : {}), ...(durationMs !== undefined ? { durationMs } : {}) };
	const fail = (error: string): ICheckRunResult => ({ passed: false, actual, expected, error, ...stamp });
	const problem = checkConfigProblem(config);
	if (problem) {
		return fail(problem);
	}
	const criteria = readCheckCriteria(config)!;
	let passed = false;
	if (criteria.kind === 'text') {
		passed = criteria.conditions.some(c => c.value.trim() !== '' && textConditionMatches(c, actual));
	} else if (criteria.kind === 'number') {
		const n = parseNumberValue(actual);
		passed = !isNaN(n) && numberMatches(criteria, n);
	}
	if (passed) {
		return { passed: true, actual, expected, ...stamp };
	}
	return fail(`Expected ${expected}, got ${shownActual(actual)}`);
}

/** Stored criteria after a mode change: the criteria stay when the mode does not change, else the mode's default. */
export function criteriaForMode(config: ICheckComponentConfig, mode: CheckMode): ICheckCriteria {
	return checkModeOf(config) === mode && config.checkCriteria ? config.checkCriteria : defaultCheckCriteria(mode);
}

/** What running a Check card gives (see {@link runCheckCard}). */
export interface ICheckCardRun {
	readonly result: ICheckRunResult;
	/** The card's output: true when it passed (CI-72). */
	readonly output: boolean;
	/** The step details (the result and the configured value); a failed Check is an error result only when it is complete (CI-71). */
	readonly details: Record<string, unknown>;
}

/**
 * Runs a Check card the same way in a ticket run and in a workflow node (CI-81): resolves `checkValue` with `resolve`
 * (the run's {variables}), judges it and returns the result, the output (true / false) and the step details. The
 * caller fails the step with `result.error` when `result.passed` is false.
 */
export function runCheckCard(config: ICheckComponentConfig, resolve: (text: string) => string, now: Date = new Date()): ICheckCardRun {
	const start = Date.now();
	const value = resolve(String(config.checkValue ?? ''));
	const result = evaluateCheck(config, value, now, Date.now() - start);
	return { result, output: checkMainOutput(result), details: { ...result, checkValue: config.checkValue } };
}
