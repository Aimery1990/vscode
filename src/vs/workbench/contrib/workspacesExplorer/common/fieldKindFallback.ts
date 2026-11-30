/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-58: how a ticket field is shown (attachment, switch, multi-line text, a list item's date range) is decided by its
 * component type from the template / template snapshot / Freestyle structure, never by its name: a Text field named
 * "Red flags" is not a switch, a Text field named "Project" is not a textarea, a field named "Attachment notes" is not
 * an attachment list.
 * Only a field with no type information at all (an old ticket whose template is gone and which has no snapshot) still
 * gets its kind guessed from its name / value; such a card shows a "Type guessed" chip with TYPE_GUESSED_TOOLTIP.
 */

export const TYPE_GUESSED_LABEL = 'Type guessed';
export const TYPE_GUESSED_TOOLTIP = 'Type guessed from the field name and value: this ticket has no template type information for it';

/** A value shaped like stored attachments: `[{"name": ...}]` or `{"name": ...}`. */
export function looksLikeAttachmentValue(value: unknown): boolean {
	if (typeof value === 'string') {
		const t = value.trim();
		return t.startsWith('[{"name":') || t.startsWith('{"name":');
	}
	if (Array.isArray(value)) {
		const first: unknown = value[0];
		return typeof first === 'object' && first !== null && Object.prototype.hasOwnProperty.call(first, 'name');
	}
	return typeof value === 'object' && value !== null && Object.prototype.hasOwnProperty.call(value, 'name');
}

export interface IFieldKindDecision {
	readonly yes: boolean;
	/** True when the answer came from the name / value because there is no declared type. */
	readonly guessed: boolean;
}

/** Attachment: the declared type when there is one; with no type, guessed from the name or an attachment-shaped value. */
export function decideAttachment(declaredType: string | undefined, name: string, value: unknown): IFieldKindDecision {
	if (declaredType) {
		return { yes: declaredType === 'attachment', guessed: false };
	}
	const yes = name.toLowerCase().includes('attachment') || looksLikeAttachmentValue(value);
	return { yes, guessed: yes };
}

/** Switch: type `switch` / `boolean`; with no type info, a name containing "flag" (guessed). */
export function decideSwitch(declaredType: string | undefined, typeKnown: boolean, name: string): IFieldKindDecision {
	if (declaredType === 'switch' || declaredType === 'boolean') {
		return { yes: true, guessed: false };
	}
	if (typeKnown) {
		return { yes: false, guessed: false };
	}
	const yes = name.toLowerCase().includes('flag');
	return { yes, guessed: yes };
}

const MULTILINE_NAME_HINTS = ['experience', 'description', 'detail', 'content', 'notes', 'summary', 'project', 'background'];

/**
 * Multi-line text: type `textarea`, or a value that needs it (longer than 80 characters or with a line break). With no
 * type info, also a name that usually holds long text ("experience", "notes", ...; guessed).
 */
export function decideMultiline(declaredType: string | undefined, typeKnown: boolean, name: string, value: unknown): IFieldKindDecision {
	if (declaredType === 'textarea') {
		return { yes: true, guessed: false };
	}
	if (typeof value === 'string' && (value.length > 80 || value.includes('\n'))) {
		return { yes: true, guessed: false };
	}
	if (typeKnown || typeof value !== 'string') {
		return { yes: false, guessed: false };
	}
	const n = name.toLowerCase();
	const yes = MULTILINE_NAME_HINTS.some(s => n.includes(s));
	return { yes, guessed: yes };
}

/**
 * The kind of one sub-field of a Dynamic List item: the declared item field type when the list declares it; else
 * guessed: a date range for a value like `2020 ~ 2024` / `2024-01-02` or a name with "period" / "date", a textarea for
 * long text, else text.
 */
export function listSubFieldKind(declaredType: string | undefined, subKey: string, value: string): { kind: string; guessed: boolean } {
	if (declaredType) {
		return { kind: declaredType, guessed: false };
	}
	const k = subKey.toLowerCase();
	const isDateOrRange = value !== 'None' && (value.includes('~') || /^\d{4}-\d{2}-\d{2}/.test(value) || k.includes('period') || k.includes('date'));
	if (isDateOrRange) {
		return { kind: 'date_range', guessed: true };
	}
	return { kind: value.length > 80 || value.includes('\n') ? 'textarea' : 'text', guessed: true };
}

/**
 * A component type for a stored value of a ticket that has no structure at all (no template, no snapshot, no
 * Freestyle structure): guessed from the key and value. Used only by the runtime's last-resort fallback.
 */
export function guessComponentTypeFromName(key: string, value: string): string {
	const k = key.toLowerCase();
	if (k.includes('browser') || /^https?:\/\//i.test(value)) {
		return 'browser';
	}
	if (k.includes('python') || k.includes('script')) {
		return 'python';
	}
	if (k.includes('prompt')) {
		return 'prompt';
	}
	if (k.includes('output') || k.includes('result')) {
		return 'output';
	}
	return 'text';
}
