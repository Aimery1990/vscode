/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * The condition of a Check component (CI-71, CI-72): how the checked value is compared.
 *
 * ```yaml
 *   checkCriteria:              # text: passes when ANY condition matches
 *     conditions:
 *       - op: contains          # equals | contains | like (* = any characters, ? = one character)
 *         value: OK
 *         ignoreCase: true      # default true
 *   checkCriteria:              # number: either `equals`, or a range with optional bounds
 *     min: 0
 *     minInclusive: true        # [0 ...   (false: (0 ...)
 *     max: 100
 *     maxInclusive: false       # ... 100)
 * ```
 *
 * Only the Check component judges values (CI-72): a field value is never judged by itself.
 *
 * Pure module: no I/O, no UI.
 */

/** How a text condition compares. `like`: `*` = any characters (also none), `?` = exactly one character. */
export type TextConditionOp = 'equals' | 'contains' | 'like';

export const TEXT_CONDITION_OPS: readonly { readonly op: TextConditionOp; readonly label: string; readonly description: string }[] = [
	{ op: 'equals', label: 'equals', description: 'The whole value equals the text.' },
	{ op: 'contains', label: 'contains', description: 'The value contains the text somewhere.' },
	{ op: 'like', label: 'matches pattern', description: 'The whole value matches a pattern: * stands for any characters (also none), ? for exactly one character. Example: "OK*" matches "OK", "OK - 3 passed".' },
];

export interface ITextCondition {
	op: TextConditionOp;
	value: string;
	/** Default true. */
	ignoreCase?: boolean;
}

/** The stored `checkCriteria` of a Check (only the keys of its mode are used). */
export interface ICheckCriteria {
	/** Text: passes when any condition matches. */
	conditions?: ITextCondition[];
	/** Number: passes when the value equals this. */
	equals?: number;
	/** Number: lower bound (optional). */
	min?: number;
	/** Default true: `[min` (false: `(min`). */
	minInclusive?: boolean;
	/** Number: upper bound (optional). */
	max?: number;
	/** Default true: `max]` (false: `max)`). */
	maxInclusive?: boolean;
}

export type CheckCriteriaKind = 'text' | 'number';

export interface INormalizedTextCriteria { readonly kind: 'text'; readonly conditions: { op: TextConditionOp; value: string; ignoreCase: boolean }[] }
export type INormalizedNumberCriteria =
	| { readonly kind: 'number'; readonly mode: 'equals'; readonly equals: number }
	| { readonly kind: 'number'; readonly mode: 'range'; readonly min?: number; readonly minInclusive: boolean; readonly max?: number; readonly maxInclusive: boolean };
export type INormalizedCheckCriteria = INormalizedTextCriteria | INormalizedNumberCriteria;

// ---------------------------------------------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------------------------------------------

/** A number from a stored criterion value (number or numeric string), else undefined. */
function criterionNumber(raw: unknown): number | undefined {
	if (typeof raw === 'number') {
		return isFinite(raw) ? raw : undefined;
	}
	if (typeof raw === 'string' && raw.trim()) {
		const n = Number(raw.trim());
		return isFinite(n) ? n : undefined;
	}
	return undefined;
}

function bool(raw: unknown, fallback: boolean): boolean {
	if (typeof raw === 'boolean') {
		return raw;
	}
	if (typeof raw === 'string') {
		const v = raw.trim().toLowerCase();
		if (v === 'true' || v === 'yes') {
			return true;
		}
		if (v === 'false' || v === 'no') {
			return false;
		}
	}
	return fallback;
}

function isRecord(raw: unknown): raw is Record<string, unknown> {
	return !!raw && typeof raw === 'object' && !Array.isArray(raw);
}

function isTextOp(op: unknown): op is TextConditionOp {
	return op === 'equals' || op === 'contains' || op === 'like';
}

/**
 * The stored criteria of a Check in `kind` (text / number), normalized, or undefined when none is stored. Incomplete
 * criteria (no condition text, no number) are returned too; see {@link isCheckCriteriaComplete}.
 */
export function readCheckCriteriaOf(kind: CheckCriteriaKind, raw: unknown): INormalizedCheckCriteria | undefined {
	if (!isRecord(raw)) {
		return undefined;
	}
	if (kind === 'text') {
		const list = Array.isArray(raw.conditions) ? raw.conditions : [];
		const conditions = list.filter(isRecord).map(c => ({
			op: isTextOp(c.op) ? c.op : 'equals' as TextConditionOp,
			value: typeof c.value === 'string' || typeof c.value === 'number' ? String(c.value) : '',
			ignoreCase: bool(c.ignoreCase, true)
		}));
		return { kind, conditions };
	}
	const equals = criterionNumber(raw.equals);
	if (equals !== undefined) {
		return { kind, mode: 'equals', equals };
	}
	return { kind, mode: 'range', min: criterionNumber(raw.min), minInclusive: bool(raw.minInclusive, true), max: criterionNumber(raw.max), maxInclusive: bool(raw.maxInclusive, true) };
}

/** Whether the criteria can decide anything: a condition with text / a number or a bound. */
export function isCheckCriteriaComplete(criteria: INormalizedCheckCriteria | undefined): boolean {
	if (!criteria) {
		return false;
	}
	return criteria.kind === 'text'
		? criteria.conditions.some(c => c.value.trim() !== '')
		: criteria.mode === 'equals' || criteria.min !== undefined || criteria.max !== undefined;
}

/** The stored (YAML / JSON) shape of normalized criteria. */
export function toStoredCheckCriteria(criteria: INormalizedCheckCriteria): ICheckCriteria {
	if (criteria.kind === 'text') {
		return { conditions: criteria.conditions.map(c => ({ op: c.op, value: c.value, ignoreCase: c.ignoreCase })) };
	}
	if (criteria.mode === 'equals') {
		return { equals: criteria.equals };
	}
	const out: ICheckCriteria = {};
	if (criteria.min !== undefined) {
		out.min = criteria.min;
		out.minInclusive = criteria.minInclusive;
	}
	if (criteria.max !== undefined) {
		out.max = criteria.max;
		out.maxInclusive = criteria.maxInclusive;
	}
	return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------------------------------------------

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The pattern of a `like` condition (`*`, `?` wildcards; everything else literal) as an anchored RegExp. */
export function likePatternToRegExp(pattern: string, ignoreCase: boolean): RegExp {
	let source = '';
	for (const ch of pattern) {
		source += ch === '*' ? '[\\s\\S]*' : ch === '?' ? '[\\s\\S]' : escapeRegExp(ch);
	}
	return new RegExp(`^${source}$`, ignoreCase ? 'i' : '');
}

/** Whether a text value matches one condition (an empty condition text never matches). */
export function textConditionMatches(condition: { op: TextConditionOp; value: string; ignoreCase?: boolean }, value: string): boolean {
	const expected = condition.value.trim();
	if (!expected) {
		return false;
	}
	const ignoreCase = condition.ignoreCase !== false;
	const actual = value.trim();
	switch (condition.op) {
		case 'equals':
			return ignoreCase ? actual.toLowerCase() === expected.toLowerCase() : actual === expected;
		case 'contains':
			return ignoreCase ? actual.toLowerCase().includes(expected.toLowerCase()) : actual.includes(expected);
		case 'like':
			return likePatternToRegExp(expected, ignoreCase).test(actual);
	}
}

/** A value ("1,250.5", " 3 ") as a number, or NaN. */
export function parseNumberValue(value: string): number {
	const cleaned = value.trim().replace(/,/g, '');
	return cleaned ? Number(cleaned) : NaN;
}

/** Whether a number meets number criteria (equals, or within the range and its bounds). */
export function numberMatches(criteria: INormalizedNumberCriteria, n: number): boolean {
	if (criteria.mode === 'equals') {
		return n === criteria.equals;
	}
	if (criteria.min !== undefined && (criteria.minInclusive ? n < criteria.min : n <= criteria.min)) {
		return false;
	}
	if (criteria.max !== undefined && (criteria.maxInclusive ? n > criteria.max : n >= criteria.max)) {
		return false;
	}
	return true;
}

/** "[0, 100)", "[0, inf)", "(-inf, 5]" (inf: the infinity sign). */
export function describeNumberRange(criteria: { min?: number; minInclusive: boolean; max?: number; maxInclusive: boolean }): string {
	const lo = criteria.min !== undefined ? `${criteria.minInclusive ? '[' : '('}${criteria.min}` : '(-\u221E';
	const hi = criteria.max !== undefined ? `${criteria.max}${criteria.maxInclusive ? ']' : ')'}` : '\u221E)';
	return `${lo}, ${hi}`;
}
