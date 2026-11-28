/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * Template-declared run outcomes of select fields (UI-38).
 *
 * A select field of a template (entity type) can declare which of its options mean a run outcome of the ticket:
 *
 * ```yaml
 *   - id: result
 *     label: Result
 *     type: select
 *     options: [Not Run, Pass, Fail, Error, Inconc]
 *     runOutcome:
 *       success:
 *         - Pass
 *       unsuccessful:
 *         - Fail
 *         - Error
 *         - Inconc
 * ```
 *
 * Options not listed have no outcome. When the field's value changes to an option with an outcome, the ticket gets
 * that run outcome: success → its "on successful run" status, unsuccessful → its "on unsuccessful run" status (the
 * normal After-run settings: ticket > template / workflow > default, "Don't change" honored). The same outcome feeds
 * Follow Children, Depends On, the failure marker and the tree / board icons.
 *
 * Nothing in the source code knows any particular template, field label or option name: without a declaration a
 * select field has no effect on the status. The declaration is shown and edited in the template editor and shown as a
 * hint next to the field on the ticket page.
 */

/** The run outcome an option stands for. */
export type FieldRunOutcome = 'success' | 'unsuccessful';

/** The `runOutcome` property of a select field: the options (by name) per outcome. */
export interface IFieldRunOutcomeDeclaration {
	success?: string[];
	unsuccessful?: string[];
}

/** What this module needs of a template field (structurally an `ICustomField`). */
export interface IRunOutcomeFieldLike {
	readonly id?: string;
	readonly label?: string;
	readonly type?: string;
	readonly options?: readonly unknown[];
	readonly runOutcome?: unknown;
}

/** The YAML key of the declaration on a field. */
export const RUN_OUTCOME_FIELD_KEY = 'runOutcome';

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

/**
 * The declaration of a stored `runOutcome` value (lists of option names, a comma separated string is accepted too),
 * or undefined when it declares nothing. An option listed under both outcomes counts as success only.
 */
export function normalizeRunOutcomeDeclaration(raw: unknown): { success: string[]; unsuccessful: string[] } | undefined {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		return undefined;
	}
	const r = raw as Record<string, unknown>;
	const success = stringList(r.success);
	const unsuccessful = stringList(r.unsuccessful).filter(o => !success.some(s => norm(s) === norm(o)));
	return success.length || unsuccessful.length ? { success, unsuccessful } : undefined;
}

function isSelectType(type: string | undefined): boolean {
	return type === 'select' || type === 'single_select';
}

/** Whether a field is a select field declaring at least one option outcome. */
export function hasRunOutcome(field: IRunOutcomeFieldLike | undefined): boolean {
	return !!field && isSelectType(field.type) && !!normalizeRunOutcomeDeclaration(field.runOutcome);
}

/** The select fields of a template that declare run outcomes, in template order. */
export function runOutcomeFields<T extends IRunOutcomeFieldLike>(fields: readonly T[] | undefined): T[] {
	return (fields ?? []).filter(f => !!f && typeof f === 'object' && hasRunOutcome(f));
}

/** The outcome an option (or a stored value) of the field stands for, or undefined (no outcome / not declared). */
export function optionRunOutcome(field: IRunOutcomeFieldLike | undefined, value: string | undefined): FieldRunOutcome | undefined {
	const decl = field && isSelectType(field.type) ? normalizeRunOutcomeDeclaration(field.runOutcome) : undefined;
	const v = norm(value);
	if (!decl || !v) {
		return undefined;
	}
	if (decl.success.some(o => norm(o) === v)) {
		return 'success';
	}
	if (decl.unsuccessful.some(o => norm(o) === v)) {
		return 'unsuccessful';
	}
	return undefined;
}

/**
 * The declaration after marking `option` with `outcome` (undefined: no outcome). Only names of the field's current
 * options are kept (removed options drop out). Returns undefined when nothing is declared any more (the property is
 * then removed from the template).
 */
export function setOptionRunOutcome(field: IRunOutcomeFieldLike, option: string, outcome: FieldRunOutcome | undefined): IFieldRunOutcomeDeclaration | undefined {
	return pruneRunOutcome(field, option, outcome);
}

/** The declaration with names that are no longer options of the field removed (undefined when empty). */
export function pruneRunOutcome(field: IRunOutcomeFieldLike, option?: string, outcome?: FieldRunOutcome): IFieldRunOutcomeDeclaration | undefined {
	const options = (field.options ?? []).map(o => String(o));
	const current = normalizeRunOutcomeDeclaration(field.runOutcome) ?? { success: [], unsuccessful: [] };
	const success: string[] = [];
	const unsuccessful: string[] = [];
	for (const o of options) {
		let state: FieldRunOutcome | undefined = current.success.some(s => norm(s) === norm(o)) ? 'success' : current.unsuccessful.some(s => norm(s) === norm(o)) ? 'unsuccessful' : undefined;
		if (option !== undefined && norm(o) === norm(option)) {
			state = outcome;
		}
		if (state === 'success') {
			success.push(o);
		} else if (state === 'unsuccessful') {
			unsuccessful.push(o);
		}
	}
	if (!success.length && !unsuccessful.length) {
		return undefined;
	}
	const decl: IFieldRunOutcomeDeclaration = {};
	if (success.length) {
		decl.success = success;
	}
	if (unsuccessful.length) {
		decl.unsuccessful = unsuccessful;
	}
	return decl;
}

/** The next outcome when the per-option button is clicked: none → success → unsuccessful → none. */
export function nextRunOutcome(outcome: FieldRunOutcome | undefined): FieldRunOutcome | undefined {
	return outcome === undefined ? 'success' : outcome === 'success' ? 'unsuccessful' : undefined;
}

/** "successful run" / "unsuccessful run" / "no run outcome". */
export function runOutcomeLabel(outcome: FieldRunOutcome | undefined): string {
	return outcome === 'success' ? 'successful run' : outcome === 'unsuccessful' ? 'unsuccessful run' : 'no run outcome';
}

/**
 * The hint of a field with declared outcomes, e.g. "Pass = successful run; Fail, Error, Inconc = unsuccessful run →
 * status per After-run settings", or undefined when it declares none.
 */
export function describeFieldRunOutcome(field: IRunOutcomeFieldLike | undefined): string | undefined {
	if (!hasRunOutcome(field)) {
		return undefined;
	}
	const decl = normalizeRunOutcomeDeclaration(field!.runOutcome)!;
	const parts: string[] = [];
	if (decl.success.length) {
		parts.push(`${decl.success.join(', ')} = successful run`);
	}
	if (decl.unsuccessful.length) {
		parts.push(`${decl.unsuccessful.join(', ')} = unsuccessful run`);
	}
	return `${parts.join('; ')} → status per After-run settings`;
}

/** The first option of the field declared with `outcome` (in option order), or undefined. */
export function firstOptionWithOutcome(field: IRunOutcomeFieldLike, outcome: FieldRunOutcome): string | undefined {
	const decl = normalizeRunOutcomeDeclaration(field.runOutcome);
	const listed = decl ? (outcome === 'success' ? decl.success : decl.unsuccessful) : [];
	const fromOptions = (field.options ?? []).map(o => String(o)).find(o => listed.some(l => norm(l) === norm(o)));
	return fromOptions ?? listed[0];
}

// ---------------------------------------------------------------------------------------------------------------
// ticket.md values
// ---------------------------------------------------------------------------------------------------------------

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function fieldLineRe(label: string): RegExp {
	return new RegExp(`^([ \\t]+-\\s+\\*\\*${escapeRegExp(label.trim())}\\*\\*:[ \\t]?)([^\\r\\n]*)$`, 'im');
}

function stripQuotes(value: string): string {
	return value.trim().replace(/^[`'"]+|[`'"]+$/g, '').trim();
}

/** The labels a field's value may be stored under in ticket.md (label first, then id). */
function storageKeysOf(field: IRunOutcomeFieldLike): string[] {
	return [field.label, field.id].filter((k): k is string => !!k && !!k.trim());
}

/**
 * The value of a custom field entry (`  - **Label**: value`, an indented entry of "Self Defined Data Value") of a
 * ticket.md text, or undefined when there is none. Top-level lines never match.
 */
export function readTicketFieldValue(ticketMd: string, label: string): string | undefined {
	if (!label.trim()) {
		return undefined;
	}
	const m = ticketMd.match(fieldLineRe(label));
	return m ? stripQuotes(m[2]) : undefined;
}

/** Sets a custom field entry's value (the first one); unchanged when the ticket has no such entry. */
export function setTicketFieldValue(ticketMd: string, label: string, value: string): string {
	const re = fieldLineRe(label);
	return re.test(ticketMd) ? ticketMd.replace(re, (_, prefix: string) => `${prefix}${value}`) : ticketMd;
}

/** A declared-outcome field of a ticket and its current value. */
export interface ITicketFieldOutcome {
	readonly label: string;
	readonly value: string;
	/** Undefined: the value has no outcome (e.g. Not Run, empty). */
	readonly outcome?: FieldRunOutcome;
}

/** Short `label`/`value` entries of the "Self Defined Data Value" list (for the tree scan, see {@link fieldOutcomeFromEntries}). */
export function readTicketFieldEntries(ticketMd: string, maxValueLength = 200): { label: string; value: string }[] {
	const out: { label: string; value: string }[] = [];
	const re = /^[ \t]+-\s+\*\*([^*\r\n]+)\*\*:[ \t]*([^\r\n]*)$/gm;
	let m: RegExpExecArray | null;
	while ((m = re.exec(ticketMd))) {
		if (m[2].length <= maxValueLength) {
			out.push({ label: m[1].trim(), value: stripQuotes(m[2]) });
		}
	}
	return out;
}

/** The outcome fields of a ticket that hold a value, one per declared field (template order). */
export function readTicketFieldOutcomes(ticketMd: string, fields: readonly IRunOutcomeFieldLike[] | undefined): ITicketFieldOutcome[] {
	return fieldOutcomesFromLookup(fields, key => readTicketFieldValue(ticketMd, key));
}

/** Like {@link readTicketFieldOutcomes} from entries read before ({@link readTicketFieldEntries}). */
export function fieldOutcomesFromEntries(entries: readonly { readonly label: string; readonly value: string }[] | undefined, fields: readonly IRunOutcomeFieldLike[] | undefined): ITicketFieldOutcome[] {
	return fieldOutcomesFromLookup(fields, key => entries?.find(e => norm(e.label) === norm(key))?.value);
}

function fieldOutcomesFromLookup(fields: readonly IRunOutcomeFieldLike[] | undefined, lookup: (key: string) => string | undefined): ITicketFieldOutcome[] {
	const out: ITicketFieldOutcome[] = [];
	for (const field of runOutcomeFields(fields)) {
		for (const key of storageKeysOf(field)) {
			const value = lookup(key);
			if (value !== undefined) {
				const outcome = optionRunOutcome(field, value);
				out.push(outcome ? { label: field.label || key, value, outcome } : { label: field.label || key, value });
				break;
			}
		}
	}
	return out;
}

/**
 * The deciding outcome field of a ticket: the first unsuccessful one, else the first successful one, else the first
 * (without outcome); undefined when the ticket has none of the declared fields.
 */
export function combineFieldOutcomes(list: readonly ITicketFieldOutcome[]): ITicketFieldOutcome | undefined {
	return list.find(o => o.outcome === 'unsuccessful') ?? list.find(o => o.outcome === 'success') ?? list[0];
}

/** The deciding outcome field of a ticket.md text ({@link combineFieldOutcomes}). */
export function readTicketFieldOutcome(ticketMd: string, fields: readonly IRunOutcomeFieldLike[] | undefined): ITicketFieldOutcome | undefined {
	return combineFieldOutcomes(readTicketFieldOutcomes(ticketMd, fields));
}

/** A comparable signature of a ticket's outcome field values ('' when it has none). */
export function fieldOutcomeSignature(list: readonly ITicketFieldOutcome[]): string {
	return list.map(o => `${norm(o.label)}=${norm(o.value)}`).join('\u0002');
}

/** "Result: Pass — successful run", "Result: Not Run — no run outcome". */
export function describeTicketFieldOutcome(o: ITicketFieldOutcome): string {
	return `${o.label}: ${o.value || '(empty)'} — ${runOutcomeLabel(o.outcome)}`;
}
