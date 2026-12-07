/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-100: hand edits of an Attachment card's file list (the AI sets it with `/Custom/<card>`: [{name, size}]).
 * "Add file" copies a file into the ticket's attachments/ folder and lists it; "Remove" takes a file off the card
 * (the file itself stays in attachments/, like a change of the list by the AI).
 */

export interface IAttachmentEntry {
	readonly name: string;
	readonly size?: number;
}

/** The file name a picked file gets in attachments/ (its base name, without path or control characters), or undefined. */
export function attachmentFileNameOf(rawName: string): string | undefined {
	const base = (rawName || '').split(/[\/\\]/).pop() || '';
	const clean = base.replace(/[\u0000-\u001f]/g, '').trim();
	return clean && clean !== '.' && clean !== '..' ? clean : undefined;
}

/** `name`, or `name (2).ext`, `name (3).ext` ... the first one `taken` does not report. */
export function uniqueAttachmentName(name: string, taken: (candidate: string) => boolean): string {
	if (!taken(name)) {
		return name;
	}
	const dot = name.lastIndexOf('.');
	const stem = dot > 0 ? name.slice(0, dot) : name;
	const ext = dot > 0 ? name.slice(dot) : '';
	for (let i = 2; ; i++) {
		const candidate = `${stem} (${i})${ext}`;
		if (!taken(candidate)) {
			return candidate;
		}
	}
}

/** The list with `added` appended (an entry with the same name is replaced in place). */
export function addAttachmentEntries(list: readonly IAttachmentEntry[], added: readonly IAttachmentEntry[]): IAttachmentEntry[] {
	const out = list.map(e => ({ ...e }));
	for (const a of added) {
		const i = out.findIndex(e => e.name === a.name);
		if (i !== -1) {
			out[i] = { ...a };
		} else {
			out.push({ ...a });
		}
	}
	return out;
}

/** The list without the entry named `name`. */
export function removeAttachmentEntry(list: readonly IAttachmentEntry[], name: string): IAttachmentEntry[] {
	return list.filter(e => e.name !== name).map(e => ({ ...e }));
}
