/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * Success criteria of a template field (UI-39): "a run succeeds when <field> <criterion>".
 *
 * A field of a template (entity type) may say which of its values mean a successful run of the ticket. Only success is
 * defined; any other value means an unsuccessful run. An empty value (the field was never filled) is not judged.
 *
 * ```yaml
 *   - id: result
 *     label: Result
 *     type: select
 *     options: [Not Run, Pass, Fail, Error, Inconc]
 *     successCriteria:
 *       values: [Pass]          # select: successful when the value is one of these
 *       notJudged: [Not Run]    # select, optional: these values are not judged (like an empty value)
 *   - id: output
 *     type: text                # or textarea
 *     successCriteria:
 *       conditions:             # successful when ANY condition matches
 *         - op: contains        # equals | contains | like (* = any characters, ? = one character)
 *           value: OK
 *           ignoreCase: true    # default true
 *   - id: score
 *     type: number
 *     successCriteria:          # either `equals`, or a range with optional bounds
 *       min: 0
 *       minInclusive: true      # [0 ...   (false: (0 ...)
 *       max: 100
 *       maxInclusive: false     # ... 100)
 * ```
 *
 * The UI-38 shape `runOutcome: { success: [...], unsuccessful: [...] }` of a select field is still read: its success
 * list becomes `values`, options listed under neither outcome become `notJudged` (they had no outcome before), so the
 * behavior is unchanged. The editor writes the new shape.
 *
 * Supported fields: single select, single-line text, textarea and number. Every other type has no criteria (a Python
 * component decides its own result through its code).
 *
 * Pure module: no I/O, no UI.
 */

/** The verdict of a value: success / unsuccessful, or undefined (not judged). */
export type SuccessVerdict = 'success' | 'unsuccessful';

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

/** The stored `successCriteria` of a field (only the keys of its kind are used). */
export interface ISuccessCriteria {
	/** Select: the options meaning success. */
	values?: string[];
	/** Select: options that are not judged (like an empty value), e.g. "Not Run". */
	notJudged?: string[];
	/** Text / textarea: success when any condition matches. */
	conditions?: ITextCondition[];
	/** Number: success when the value equals this. */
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

/** The YAML key of the criteria on a field. */
export const SUCCESS_CRITERIA_FIELD_KEY = 'successCriteria';
/** The UI-38 key, still read. */
export const LEGACY_RUN_OUTCOME_FIELD_KEY = 'runOutcome';

/** What this module needs of a template field (structurally an `ICustomField`). */
export interface ISuccessCriteriaFieldLike {
	readonly id?: string;
	readonly label?: string;
	readonly type?: string;
	readonly options?: readonly unknown[];
	readonly successCriteria?: unknown;
	readonly runOutcome?: unknown;
}

/** The criteria editor a field type gets: select / text / number, or undefined (no success criteria). */
export type SuccessCriteriaKind = 'select' | 'text' | 'number';

export function successCriteriaKindOf(type: string | undefined): SuccessCriteriaKind | undefined {
	switch (type) {
		case 'select':
		case 'single_select':
			return 'select';
		case 'text':
		case 'textarea':
			return 'text';
		case 'number':
			return 'number';
		default:
			return undefined;
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------------------------------------------

function norm(value: unknown): string {
	return String(value ?? '').trim().replace(/^[`'"]+|[`'"]+$/g, '').trim().toLowerCase();
}

function stringList(raw: unknown): string[] {
	const items = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
	const out: string[] = [];
	for (const item of items) {
		if (typeof item !== 'string' && typeof item !== 'number') {
			continue;
		}
		const name = String(item).trim();
		if (name && !out.some(o => norm(o) === norm(name))) {
			out.push(name);
		}
	}
	return out;
}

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

/** The normalized criteria of a field, whatever is stored. */
export interface INormalizedSelectCriteria { readonly kind: 'select'; readonly values: string[]; readonly notJudged: string[] }
export interface INormalizedTextCriteria { readonly kind: 'text'; readonly conditions: { op: TextConditionOp; value: string; ignoreCase: boolean }[] }
export type INormalizedNumberCriteria =
	| { readonly kind: 'number'; readonly mode: 'equals'; readonly equals: number }
	| { readonly kind: 'number'; readonly mode: 'range'; readonly min?: number; readonly minInclusive: boolean; readonly max?: number; readonly maxInclusive: boolean };
export type INormalizedSuccessCriteria = INormalizedSelectCriteria | INormalizedTextCriteria | INormalizedNumberCriteria;

/**
 * The criteria a field stores (`successCriteria`, or the UI-38 `runOutcome` of a select field), normalized, or
 * undefined when the field has none or an unsupported type. Incomplete criteria (no value picked, no condition text,
 * no number) are returned too; see {@link isSuccessCriteriaComplete}.
 */
export function readSuccessCriteria(field: ISuccessCriteriaFieldLike | undefined): INormalizedSuccessCriteria | undefined {
	const kind = successCriteriaKindOf(field?.type);
	if (!field || !kind) {
		return undefined;
	}
	const raw = field.successCriteria;
	if (!isRecord(raw)) {
		return kind === 'select' ? legacySelectCriteria(field) : undefined;
	}
	switch (kind) {
		case 'select': {
			const values = stringList(raw.values);
			const notJudged = stringList(raw.notJudged).filter(o => !values.some(v => norm(v) === norm(o)));
			return { kind, values, notJudged };
		}
		case 'text': {
			const list = Array.isArray(raw.conditions) ? raw.conditions : [];
			const conditions = list.filter(isRecord).map(c => ({
				op: isTextOp(c.op) ? c.op : 'equals' as TextConditionOp,
				value: typeof c.value === 'string' || typeof c.value === 'number' ? String(c.value) : '',
				ignoreCase: bool(c.ignoreCase, true)
			}));
			return { kind, conditions };
		}
		case 'number': {
			const equals = criterionNumber(raw.equals);
			if (equals !== undefined) {
				return { kind, mode: 'equals', equals };
			}
			return { kind, mode: 'range', min: criterionNumber(raw.min), minInclusive: bool(raw.minInclusive, true), max: criterionNumber(raw.max), maxInclusive: bool(raw.maxInclusive, true) };
		}
	}
}

/** UI-38 `runOutcome: { success, unsuccessful }` → select criteria (options listed under neither: not judged). */
function legacySelectCriteria(field: ISuccessCriteriaFieldLike): INormalizedSelectCriteria | undefined {
	const raw = field.runOutcome;
	if (!isRecord(raw)) {
		return undefined;
	}
	const values = stringList(raw.success);
	const unsuccessful = stringList(raw.unsuccessful).filter(o => !values.some(v => norm(v) === norm(o)));
	if (!values.length && !unsuccessful.length) {
		return undefined;
	}
	const listed = (o: string) => values.some(v => norm(v) === norm(o)) || unsuccessful.some(u => norm(u) === norm(o));
	const notJudged = (field.options ?? []).map(o => String(o).trim()).filter(o => o && !listed(o));
	return { kind: 'select', values, notJudged };
}

/** Whether the criteria can decide anything: a picked value / a condition with text / a number or a bound. */
export function isSuccessCriteriaComplete(criteria: INormalizedSuccessCriteria | undefined): boolean {
	if (!criteria) {
		return false;
	}
	switch (criteria.kind) {
		case 'select': return criteria.values.length > 0;
		case 'text': return criteria.conditions.some(c => c.value.trim() !== '');
		case 'number': return criteria.mode === 'equals' || criteria.min !== undefined || criteria.max !== undefined;
	}
}

/** Whether a field has complete success criteria (it then decides whether a run succeeded). */
export function hasSuccessCriteria(field: ISuccessCriteriaFieldLike | undefined): boolean {
	return isSuccessCriteriaComplete(readSuccessCriteria(field));
}

/** The fields of a template with complete success criteria, in template order. */
export function successCriteriaFields<T extends ISuccessCriteriaFieldLike>(fields: readonly T[] | undefined): T[] {
	return (fields ?? []).filter(f => !!f && typeof f === 'object' && hasSuccessCriteria(f));
}

/** The stored (YAML) shape of normalized criteria. */
export function toStoredSuccessCriteria(criteria: INormalizedSuccessCriteria): ISuccessCriteria {
	switch (criteria.kind) {
		case 'select': {
			const out: ISuccessCriteria = { values: [...criteria.values] };
			if (criteria.notJudged.length) {
				out.notJudged = [...criteria.notJudged];
			}
			return out;
		}
		case 'text':
			return { conditions: criteria.conditions.map(c => ({ op: c.op, value: c.value, ignoreCase: c.ignoreCase })) };
		case 'number': {
			if (criteria.mode === 'equals') {
				return { equals: criteria.equals };
			}
			const out: ISuccessCriteria = {};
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
	}
}

/** The criteria a field starts with when "Use this field to decide whether a run succeeded" is turned on. */
export function defaultSuccessCriteria(field: ISuccessCriteriaFieldLike): ISuccessCriteria | undefined {
	switch (successCriteriaKindOf(field.type)) {
		case 'select': {
			const first = (field.options ?? []).map(o => String(o).trim()).find(Boolean);
			return { values: first ? [first] : [] };
		}
		case 'text': return { conditions: [{ op: 'equals', value: '', ignoreCase: true }] };
		case 'number': return { min: 0, minInclusive: true };
		default: return undefined;
	}
}

/**
 * Select criteria kept in sync with the field's options: names that are no longer options drop out, a renamed option
 * (`renamed`: old → new) is renamed, the order follows the options. Other kinds are returned unchanged.
 */
export function syncSelectCriteriaWithOptions(field: ISuccessCriteriaFieldLike, renamed?: { from: string; to: string }): ISuccessCriteria | undefined {
	const criteria = readSuccessCriteria(field);
	if (!criteria) {
		return undefined;
	}
	if (criteria.kind !== 'select') {
		return toStoredSuccessCriteria(criteria);
	}
	const rename = (name: string) => renamed && norm(name) === norm(renamed.from) ? renamed.to : name;
	const options = (field.options ?? []).map(o => String(o));
	const pick = (list: string[]) => {
		const names = list.map(rename);
		return options.filter(o => names.some(n => norm(n) === norm(o)));
	};
	return toStoredSuccessCriteria({ kind: 'select', values: pick(criteria.values), notJudged: pick(criteria.notJudged) });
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

/** A stored number value ("1,250.5", " 3 ") as a number, or NaN. */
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

/** Whether a stored value counts as empty (never filled). */
function isEmptyValue(value: unknown): boolean {
	if (value === undefined || value === null) {
		return true;
	}
	const v = String(value).trim().replace(/^[`'"]+|[`'"]+$/g, '').trim();
	return v === '' || v.toLowerCase() === 'none' || v.toLowerCase() === 'null' || v.toLowerCase() === 'undefined';
}

/**
 * The verdict of a field's value: success, unsuccessful, or undefined = not judged (no complete criteria, an empty
 * value, or a select value listed as not judged). Select values compare case-insensitively; an invalid number is
 * unsuccessful.
 */
export function evaluateSuccessCriteria(field: ISuccessCriteriaFieldLike | undefined, value: unknown): SuccessVerdict | undefined {
	const criteria = readSuccessCriteria(field);
	if (!criteria || !isSuccessCriteriaComplete(criteria) || isEmptyValue(value)) {
		return undefined;
	}
	const text = String(value).trim().replace(/^[`'"]+|[`'"]+$/g, '').trim();
	switch (criteria.kind) {
		case 'select':
			if (criteria.values.some(v => norm(v) === norm(text))) {
				return 'success';
			}
			return criteria.notJudged.some(v => norm(v) === norm(text)) ? undefined : 'unsuccessful';
		case 'text':
			return criteria.conditions.some(c => textConditionMatches(c, text)) ? 'success' : 'unsuccessful';
		case 'number': {
			const n = parseNumberValue(text);
			return !isNaN(n) && numberMatches(criteria, n) ? 'success' : 'unsuccessful';
		}
	}
}

/**
 * A select value standing for `verdict` (for a following parent that writes its own field): success → the first value
 * of the criteria (option order), unsuccessful → the first option that is neither successful nor not judged.
 * Undefined for other kinds or when there is none.
 */
export function firstValueWithVerdict(field: ISuccessCriteriaFieldLike, verdict: SuccessVerdict): string | undefined {
	const criteria = readSuccessCriteria(field);
	if (!criteria || criteria.kind !== 'select' || !isSuccessCriteriaComplete(criteria)) {
		return undefined;
	}
	const options = (field.options ?? []).map(o => String(o).trim()).filter(Boolean);
	if (verdict === 'success') {
		return options.find(o => criteria.values.some(v => norm(v) === norm(o))) ?? criteria.values[0];
	}
	return options.find(o => evaluateSuccessCriteria(field, o) === 'unsuccessful');
}

// ---------------------------------------------------------------------------------------------------------------
// Plain-language text
// ---------------------------------------------------------------------------------------------------------------

function fieldName(field: ISuccessCriteriaFieldLike): string {
	return (field.label || field.id || 'this field').trim();
}

function orList(items: readonly string[]): string {
	if (items.length <= 1) {
		return items[0] ?? '';
	}
	return `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;
}

function formatNumber(n: number): string {
	return String(n);
}

/** "[0, 100)", "[0, inf)", "(-inf, 5]" (inf: the infinity sign). */
export function describeNumberRange(criteria: { min?: number; minInclusive: boolean; max?: number; maxInclusive: boolean }): string {
	const lo = criteria.min !== undefined ? `${criteria.minInclusive ? '[' : '('}${formatNumber(criteria.min)}` : '(-\u221E';
	const hi = criteria.max !== undefined ? `${formatNumber(criteria.max)}${criteria.maxInclusive ? ']' : ')'}` : '\u221E)';
	return `${lo}, ${hi}`;
}

function describeTextCondition(c: { op: TextConditionOp; value: string; ignoreCase: boolean }): string {
	const verb = c.op === 'equals' ? 'is' : c.op === 'contains' ? 'contains' : 'matches the pattern';
	return `${verb} "${c.value.trim()}"${c.ignoreCase ? '' : ' (case-sensitive)'}`;
}

/**
 * The criterion as a phrase after the field name, e.g. "Result is Pass", "Result is Pass or Fail", "Output contains
 * "OK" or is "Done"", "Score is at least 0 and less than 100", "Score is 5"; undefined when incomplete.
 */
export function describeSuccessCriterion(field: ISuccessCriteriaFieldLike | undefined): string | undefined {
	const criteria = readSuccessCriteria(field);
	if (!field || !criteria || !isSuccessCriteriaComplete(criteria)) {
		return undefined;
	}
	const name = fieldName(field);
	switch (criteria.kind) {
		case 'select':
			return `${name} is ${orList(criteria.values)}`;
		case 'text':
			return `${name} ${orList(criteria.conditions.filter(c => c.value.trim()).map(describeTextCondition))}`;
		case 'number': {
			if (criteria.mode === 'equals') {
				return `${name} is ${formatNumber(criteria.equals)}`;
			}
			const lo = criteria.min !== undefined ? `${criteria.minInclusive ? 'at least' : 'more than'} ${formatNumber(criteria.min)}` : undefined;
			const hi = criteria.max !== undefined ? `${criteria.maxInclusive ? 'at most' : 'less than'} ${formatNumber(criteria.max)}` : undefined;
			return `${name} is ${[lo, hi].filter(Boolean).join(' and ')}`;
		}
	}
}

/** The wording of the After-run settings the summary points to. */
const AFTER_RUN_SENTENCE = 'What status the ticket then gets is set in the ticket\'s After a run settings.';

/**
 * The plain-language summary shown under the criteria row, e.g. "A run succeeds when Result is Pass. Not Run is not
 * judged. Any other value means an unsuccessful run. An empty Result is not judged. What status …". Incomplete
 * criteria explain what is missing.
 */
export function describeSuccessCriteriaSummary(field: ISuccessCriteriaFieldLike | undefined): string {
	const criteria = readSuccessCriteria(field);
	if (!field || !criteria) {
		return '';
	}
	const name = fieldName(field);
	if (!isSuccessCriteriaComplete(criteria)) {
		const what = criteria.kind === 'select' ? 'Pick at least one value' : criteria.kind === 'text' ? 'Type the text of a condition' : 'Set a number or a bound';
		return `${what}; until then ${name} does not decide whether a run succeeded.`;
	}
	const parts = [`A run succeeds when ${describeSuccessCriterion(field)}.`];
	if (criteria.kind === 'select' && criteria.notJudged.length) {
		parts.push(`${orList(criteria.notJudged)} ${criteria.notJudged.length > 1 ? 'are' : 'is'} not judged (like an empty value).`);
	}
	parts.push(criteria.kind === 'number' ? 'Any other value, or text that is not a number, means an unsuccessful run.' : 'Any other value means an unsuccessful run.');
	parts.push(`An empty ${name} is not judged.`);
	parts.push('This is checked when the value changes and at the end of a ticket run.');
	parts.push(AFTER_RUN_SENTENCE);
	return parts.join(' ');
}

/** "Result is Error; a run succeeds when Result is Pass" (or undefined when the value is not unsuccessful). */
export function describeUnsuccessfulValue(field: ISuccessCriteriaFieldLike | undefined, value: unknown): string | undefined {
	if (!field || evaluateSuccessCriteria(field, value) !== 'unsuccessful') {
		return undefined;
	}
	const shown = String(value).trim().replace(/^[`'"]+|[`'"]+$/g, '').trim();
	const short = shown.length > 80 ? `${shown.slice(0, 79)}…` : shown;
	return `${fieldName(field)} is ${short}; a run succeeds when ${describeSuccessCriterion(field)}`;
}

/** A field whose value made a run unsuccessful, as recorded at the end of a ticket run. */
export interface IUnsuccessfulField {
	readonly label: string;
	readonly value: string;
	readonly criterion: string;
	/** "Result is Error; a run succeeds when Result is Pass". */
	readonly reason: string;
}

/**
 * The end-of-run check: every field with success criteria is judged on its value (`valueOf`); returns the
 * unsuccessful ones (empty: the run stands as it is: all succeeded, not judged, or no criteria).
 */
export function evaluateRunSuccessCriteria<T extends ISuccessCriteriaFieldLike>(fields: readonly T[] | undefined, valueOf: (field: T) => unknown): IUnsuccessfulField[] {
	const out: IUnsuccessfulField[] = [];
	for (const field of successCriteriaFields(fields)) {
		const value = valueOf(field);
		const reason = describeUnsuccessfulValue(field, value);
		if (reason) {
			out.push({ label: fieldName(field), value: String(value).trim(), criterion: describeSuccessCriterion(field) ?? '', reason });
		}
	}
	return out;
}
