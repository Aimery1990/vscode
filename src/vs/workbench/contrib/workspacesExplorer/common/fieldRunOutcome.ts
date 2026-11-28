/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { evaluateSuccessCriteria, firstValueWithVerdict, ISuccessCriteriaFieldLike, describeUnsuccessfulValue, successCriteriaFields } from './fieldSuccessCriteria.js';

/**
 * Run outcomes of template fields (UI-38, criteria since UI-39).
 *
 * A field of a template (entity type) can declare success criteria (`successCriteria`, see fieldSuccessCriteria.ts;
 * the UI-38 `runOutcome` of a select field is still read). When such a field's value changes, the ticket gets that
 * run outcome: success → its "on successful run" status, unsuccessful → its "on unsuccessful run" status (the normal
 * After-run settings: ticket > template / workflow > default, "Don't change" honored). An empty value (or a select
 * value declared not judged) has no outcome. The same outcome feeds Follow Children, Depends On, the failure marker
 * and the tree / board icons, and the end of a ticket run checks every such field.
 *
 * Nothing in the source code knows any particular template, field label or value: without criteria a field has no
 * effect on the status. The criteria are shown and edited in the template editor and shown next to the field on the
 * ticket page.
 */

/** The run outcome a value stands for. */
export type FieldRunOutcome = 'success' | 'unsuccessful';

/** What this module needs of a template field (structurally an `ICustomField`). */
export type IRunOutcomeFieldLike = ISuccessCriteriaFieldLike;

/** Whether a field has complete success criteria. */
export function hasRunOutcome(field: IRunOutcomeFieldLike | undefined): boolean {
	return successCriteriaFields(field ? [field] : []).length > 0;
}

/** The fields of a template that have success criteria, in template order. */
export function runOutcomeFields<T extends IRunOutcomeFieldLike>(fields: readonly T[] | undefined): T[] {
	return successCriteriaFields(fields);
}

/** The outcome a value of the field stands for, or undefined (not judged / no criteria). */
export function optionRunOutcome(field: IRunOutcomeFieldLike | undefined, value: string | undefined): FieldRunOutcome | undefined {
	return evaluateSuccessCriteria(field, value);
}

/** "successful run" / "unsuccessful run" / "not judged". */
export function runOutcomeLabel(outcome: FieldRunOutcome | undefined): string {
	return outcome === 'success' ? 'successful run' : outcome === 'unsuccessful' ? 'unsuccessful run' : 'not judged';
}

/**
 * The value a following parent writes into its own select field for `outcome` (UI-38): success → the first value of
 * its criteria, unsuccessful → the first option that is neither successful nor "not judged". Undefined for other
 * field types or when there is none.
 */
export function firstOptionWithOutcome(field: IRunOutcomeFieldLike, outcome: FieldRunOutcome): string | undefined {
	return firstValueWithVerdict(field, outcome);
}

function norm(value: unknown): string {
	return String(value ?? '').trim().replace(/^[`'"]+|[`'"]+$/g, '').trim().toLowerCase();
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
	/** Undefined: the value is not judged (empty, or a select value declared not judged). */
	readonly outcome?: FieldRunOutcome;
	/** Unsuccessful: "Result is Error; a run succeeds when Result is Pass". */
	readonly reason?: string;
}

/** Short `label`/`value` entries of the "Self Defined Data Value" list (for the tree scan, see {@link fieldOutcomesFromEntries}). */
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
				const label = field.label || key;
				const reason = outcome === 'unsuccessful' ? describeUnsuccessfulValue(field, value) : undefined;
				out.push(reason ? { label, value, outcome, reason } : outcome ? { label, value, outcome } : { label, value });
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

/** "Result: Pass — successful run", "Result: Not Run — not judged", "Result is Error; a run succeeds when Result is Pass". */
export function describeTicketFieldOutcome(o: ITicketFieldOutcome): string {
	return o.reason ?? `${o.label}: ${o.value || '(empty)'} — ${runOutcomeLabel(o.outcome)}`;
}
