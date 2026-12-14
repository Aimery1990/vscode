/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ITicketFieldSpan, locateTicketFieldSpans, replaceTicketFieldValues, TicketFieldSource } from './ticketChangeLog.js';
import { decodeTicketFieldText, encodeTicketFieldText, isExternalizableTicketField, isLongTicketText, ITicketFieldReference, mayContainTicketFieldReference, parseTicketFieldReference, sanitizeTicketFieldKey, shouldExternalizeTicketField, TICKET_FIELD_TEXT_PREFIX } from './ticketFieldStore.js';

/*
 * CI-51: field references inside ticket.md / README.md / instruction.md (pure logic). The reference format and the
 * long-text threshold are defined in `ticketFieldStore.ts`.
 */

/** A field value that refers to its current value file. */
export interface ITicketFieldReferenceUse {
	readonly fieldId: string;
	readonly label: string;
	readonly ref: ITicketFieldReference;
}

/** The references among the field values of one ticket file (raw, unresolved content). */
export function collectTicketFieldReferences(source: TicketFieldSource, content: string): ITicketFieldReferenceUse[] {
	if (!mayContainTicketFieldReference(content)) {
		return [];
	}
	const result: ITicketFieldReferenceUse[] = [];
	for (const span of locateTicketFieldSpans(source, content)) {
		const ref = parseTicketFieldReference(span.value);
		if (ref) {
			result.push({ fieldId: span.id, label: span.label, ref });
		}
	}
	return result;
}

// ------------------------------------------------------------------------------------------------
// CI-106: structure safe values
// ------------------------------------------------------------------------------------------------

const ANY_KEY_LINE_RE = /^\s*-\s*\*\*[^*]+\*\*:/;
const SECTION_BREAK_RE = /^(#{1,6}\s|---)/;

/**
 * CI-106: whether a value can stand inline in its file without changing the file's structure, i.e. it reads back
 * as exactly this value and no line of it is taken for another key or a heading:
 * - ticket.md values (the Self Defined Data entries and the top level lines) are ONE line: every reader of ticket.md is
 *   line based (a multi-line value loses its other lines, and a `## ...` / `- **Key**:` line inside it ends the
 *   section / starts another field: CI-106, the Status of the ticket was lost);
 * - a README.md / instruction.md block value (Title, Description, Ticket Prompt) may have continuation lines, but
 *   none that is a `- **Key**:` line, a heading or `---`.
 */
export function isInlineSafeTicketFieldValue(source: TicketFieldSource, value: string): boolean {
	if (!/[\r\n]/.test(value)) {
		return true;
	}
	if (source === 'ticket.md') {
		return false;
	}
	return value.split(/\r?\n/).slice(1).every(line => !ANY_KEY_LINE_RE.test(line) && !SECTION_BREAK_RE.test(line));
}

/** One line form of a value: its line breaks become spaces (what the ticket.md writers of the app store inline). */
export function flattenTicketFieldValue(value: string): string {
	return value.replace(/\r?\n/g, ' ');
}

/**
 * The text a value takes when it is put inline: the value itself, or its one line form when it is not
 * {@link isInlineSafeTicketFieldValue structure safe}.
 */
export function inlineFormOfTicketFieldValue(source: TicketFieldSource, value: string): string {
	return isInlineSafeTicketFieldValue(source, value) ? value : flattenTicketFieldValue(value);
}

/**
 * CI-158: the text a WRITER puts after `- **Key**: ` for a value, so the file reads back exactly this value and keeps
 * its structure: the value itself when it can stand inline ({@link isInlineSafeTicketFieldValue}), else its exact one
 * line form (`@text:"..."`, see `TICKET_FIELD_TEXT_PREFIX`). The write path (`writeTicketFiles`) decodes that form and
 * keeps the value in `fields/<key>.txt` (a field that is never externalized gets its one line form). Every writer of
 * a ticket.md value (Self Defined Data entries) goes through this instead of putting raw lines (the value was cut at
 * its first `---` and the rest became sections of ticket.md) or replacing line breaks by spaces (lossy).
 * A one line value is written as is (surrounding whitespace is not kept, as before).
 */
export function ticketFieldValueForFile(source: TicketFieldSource, value: string): string {
	const v = value ?? '';
	if (v.trimStart().startsWith(TICKET_FIELD_TEXT_PREFIX) && decodeTicketFieldText(v) !== undefined) {
		return encodeTicketFieldText(v); // a literal text that looks like the exact form stays that text
	}
	return isInlineSafeTicketFieldValue(source, v) ? v : encodeTicketFieldText(v);
}

/**
 * Whether `inlineValue` (a value found inline in a file a writer gives) is the current value file content `fileValue`
 * as a reader got it from {@link resolveTicketFieldReferencesInContent} (the value itself, or its one line form) and
 * wrote it back unchanged: the reference is kept then (CI-106).
 */
export function isResolvedFormOfTicketFieldValue(inlineValue: string, fileValue: string): boolean {
	const v = inlineValue.trim();
	// CI-158: the exact one line form of the value
	if (decodeTicketFieldText(v) === fileValue) {
		return true;
	}
	return v === fileValue.trim() || v === flattenTicketFieldValue(fileValue).trim() || v === flattenTicketFieldValue(fileValue.trim()).trim();
}

/**
 * Replaces every reference whose file content is known (`values` by relative path) by that content. CI-106: a value
 * that cannot stand inline (see {@link isInlineSafeTicketFieldValue}) is put in its one line form, so the resolved
 * text keeps the structure of the file for every line based reader; a writer that writes it back unchanged keeps
 * the reference (see {@link isResolvedFormOfTicketFieldValue}). Readers that need the full value of a field resolve
 * that value alone (`resolveTicketFieldValue`).
 */
export function resolveTicketFieldReferencesInContent(source: TicketFieldSource, content: string, values: ReadonlyMap<string, string>, form: TicketFieldResolvedForm = 'flatten'): string {
	if (!mayContainTicketFieldReference(content)) {
		return content;
	}
	return replaceTicketFieldValues(source, content, span => {
		const ref = parseTicketFieldReference(span.value);
		const value = ref ? values.get(ref.path) : undefined;
		if (value === undefined) {
			return undefined;
		}
		return form === 'exact' ? ticketFieldValueForFile(source, value) : inlineFormOfTicketFieldValue(source, value);
	});
}

/**
 * CI-158: how a resolved read puts a value that cannot stand inline: `flatten` its one line form (line breaks become
 * spaces: what line based readers of the text expect), `exact` its exact one line form (`@text:"..."`, decoded by
 * the readers that show or return full values: the ticket page, the ticket data tools / AnyAgent Web).
 */
export type TicketFieldResolvedForm = 'flatten' | 'exact';

/** CI-106: a field value of a file as written (raw), with its reference resolved. */
export interface ITicketFieldSlot {
	readonly span: ITicketFieldSpan;
	/** The full value: the content of the referenced file, else the inline value (a missing file: the reference text). */
	readonly value: string;
	/** The value is a reference (`missing`: its file could not be read). */
	readonly ref?: ITicketFieldReference;
	readonly missing?: boolean;
	/** CI-158: the value was written in its exact one line form (`@text:"..."`): `value` is the decoded value. */
	readonly encoded?: boolean;
}

/** The field values of a raw file content, references resolved with `values` (by relative path). */
export function ticketFieldSlotsOf(source: TicketFieldSource, rawContent: string, values: ReadonlyMap<string, string>): ITicketFieldSlot[] {
	return locateTicketFieldSpans(source, rawContent).map(span => {
		const ref = parseTicketFieldReference(span.value);
		if (!ref) {
			const decoded = decodeTicketFieldText(span.value);
			return decoded === undefined ? { span, value: span.value } : { span, value: decoded, encoded: true };
		}
		const value = values.get(ref.path);
		return value === undefined ? { span, value: span.value, ref, missing: true } : { span, value, ref };
	});
}

/**
 * CI-106: puts back the references of `oldSlots` (the file before the write) whose value a writer wrote back
 * unchanged in its resolved form (a reader resolved the file, changed something else and wrote the text back).
 * Returns the content unchanged (same string) when there is nothing to put back.
 */
export function restoreUnchangedTicketFieldReferences(source: TicketFieldSource, content: string, oldSlots: readonly ITicketFieldSlot[]): string {
	const refs = new Map<string, ITicketFieldSlot>();
	for (const s of oldSlots) {
		if (s.ref && !s.missing) {
			refs.set(s.span.id, s);
		}
	}
	if (refs.size === 0) {
		return content;
	}
	return replaceTicketFieldValues(source, content, span => {
		const old = refs.get(span.id);
		if (!old || parseTicketFieldReference(span.value) || !isResolvedFormOfTicketFieldValue(span.value, old.value)) {
			return undefined;
		}
		return old.span.value;
	});
}

/**
 * CI-106: what a write stores for each field value of `slots` (the written content, references resolved):
 * - `externalize`: values kept in / moved to `fields/<key>.txt` (an externalizable field whose value is long, or that
 *   cannot stand inline), with the file key: the key of its current reference, else the key it used before
 *   (`previousKeys`, by field id), else {@link sanitizeTicketFieldKey}; a key claimed by another field (`claimed`)
 *   gets a `_2`, `_3`, ... suffix;
 * - `inline`: values written inline, by field id: a short reference value put back inline, or the one line form of
 *   a value that cannot stand inline and is not externalizable.
 * A reference whose file is missing is left as it is.
 */
export function planTicketFieldSlots(source: TicketFieldSource, slots: readonly ITicketFieldSlot[], claimed: Map<string, string>, previousKeys?: ReadonlyMap<string, string>): { externalize: ITicketFieldExternalization[]; inline: Map<string, string> } {
	const externalize: ITicketFieldExternalization[] = [];
	const inline = new Map<string, string>();
	for (const slot of slots) {
		if (slot.missing) {
			continue;
		}
		const { id, label } = slot.span;
		const safe = isInlineSafeTicketFieldValue(source, slot.value);
		// CI-158: a value a writer gave in its exact one line form is kept exactly: in its field file
		if (isExternalizableTicketField(id) && (isLongTicketText(slot.value) || !safe || slot.encoded)) {
			const owner = `${source}:${id}`;
			const base = slot.ref?.fieldKey ?? previousKeys?.get(id) ?? sanitizeTicketFieldKey(id, label);
			let key = base;
			for (let n = 2; claimed.has(key) && claimed.get(key) !== owner; n++) {
				key = `${base}_${n}`;
			}
			claimed.set(key, owner);
			externalize.push({ fieldId: id, label, fieldKey: key, value: slot.value });
		} else if (slot.ref || !safe || slot.encoded) {
			inline.set(id, inlineFormOfTicketFieldValue(source, slot.value));
		}
	}
	return { externalize, inline };
}

export interface ITicketFieldExternalization {
	readonly fieldId: string;
	readonly label: string;
	readonly fieldKey: string;
	/** The full value (the content of `fields/<fieldKey>.txt`). */
	readonly value: string;
}

/**
 * The values of a resolved ticket file that must be stored in their own file, with the file key of each:
 * the key the field used before (`previousKeys`, by field id), else {@link sanitizeTicketFieldKey}; a key claimed by
 * another field of the ticket (`claimed`: key → `<source>:<field id>`) gets a `_2`, `_3`, ... suffix. Claims are added
 * to `claimed`.
 */
export function planTicketFieldExternalization(source: TicketFieldSource, resolvedContent: string, claimed: Map<string, string>, previousKeys?: ReadonlyMap<string, string>): ITicketFieldExternalization[] {
	const result: ITicketFieldExternalization[] = [];
	for (const span of locateTicketFieldSpans(source, resolvedContent)) {
		if (!shouldExternalizeTicketField(span.id, span.value)) {
			continue;
		}
		const owner = `${source}:${span.id}`;
		const base = previousKeys?.get(span.id) ?? sanitizeTicketFieldKey(span.id, span.label);
		let key = base;
		for (let n = 2; claimed.has(key) && claimed.get(key) !== owner; n++) {
			key = `${base}_${n}`;
		}
		claimed.set(key, owner);
		result.push({ fieldId: span.id, label: span.label, fieldKey: key, value: span.value });
	}
	return result;
}

/** Replaces the values of the given fields (`references` by field id) by their reference line. */
export function applyTicketFieldReferences(source: TicketFieldSource, resolvedContent: string, references: ReadonlyMap<string, string>): string {
	if (references.size === 0) {
		return resolvedContent;
	}
	return replaceTicketFieldValues(source, resolvedContent, span => references.get(span.id));
}
