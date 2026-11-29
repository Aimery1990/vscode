/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * Bounded reads of a ticket's `ticket.md` for its metadata lines (UI-43).
 *
 * The Overview / Profile Data lines come first, but Status, Priority, Labels, Current AI Agent and the Link section
 * (Independent from Parent) follow the "Self Defined Data Value" block, which grows with the stored card results.
 * A fixed head read may therefore miss them: when the head was cut and a wanted top-level line is not in it, the
 * whole file is read (up to {@link TICKET_MD_MAX_BYTES}). Small files keep the single head read.
 */

import { escapeRegExpCharacters } from '../../../../base/common/strings.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';

/** Bytes of the first read of a ticket.md. */
export const TICKET_MD_HEAD_BYTES = 8192;

/** Upper bound of the full read of a ticket.md (long texts live in `.agents/fields/`, CI-51). */
export const TICKET_MD_MAX_BYTES = 1024 * 1024;

/** A wanted top-level metadata key, or alternatives of which one is enough (e.g. `Ticket Type` / `Entity Type`). */
export type TicketMdFieldKey = string | readonly string[];

/** The keys the Workspaces tree reads from a child ticket.md (type, status chip, labels, CI-64 flag). */
export const TICKET_MD_TREE_FIELDS: readonly TicketMdFieldKey[] = [['Ticket Type', 'Entity Type'], 'Status', 'Labels', 'Independent from Parent'];

/** Whether the text has a top-level `- **key**:` line (case-insensitive key). */
export function hasTopLevelTicketField(text: string, key: TicketMdFieldKey): boolean {
	const keys = typeof key === 'string' ? [key] : key;
	return keys.some(k => new RegExp(`^-\\s*\\*\\*${escapeRegExpCharacters(k)}\\*\\*:`, 'im').test(text));
}

/** The text up to its last line break (a cut read may end inside a line, or inside a UTF-8 sequence). */
export function trimToCompleteLines(text: string): string {
	const idx = text.lastIndexOf('\n');
	return idx === -1 ? '' : text.slice(0, idx + 1);
}

export interface ITicketMdRead {
	/** The parsed text (only complete lines when it is not the whole file). */
	readonly text: string;
	/** The text is a prefix of the file: the wanted lines were all in it, or the file exceeds {@link TICKET_MD_MAX_BYTES}. */
	readonly truncated: boolean;
}

/**
 * Reads a ticket.md for the given top-level keys: the first `headBytes`, then the whole file when the head was cut
 * and one of the keys is not in its complete lines. Throws like `readFile` when the file is missing.
 */
export async function readTicketMdForFields(fileService: IFileService, uri: URI, fields: readonly TicketMdFieldKey[], headBytes: number = TICKET_MD_HEAD_BYTES): Promise<ITicketMdRead> {
	const head = await fileService.readFile(uri, { length: headBytes });
	if (head.value.byteLength < headBytes) {
		return { text: head.value.toString(), truncated: false };
	}
	const headText = trimToCompleteLines(head.value.toString());
	if (fields.every(f => hasTopLevelTicketField(headText, f))) {
		return { text: headText, truncated: true };
	}
	const full = await fileService.readFile(uri, { length: TICKET_MD_MAX_BYTES });
	return full.value.byteLength < TICKET_MD_MAX_BYTES
		? { text: full.value.toString(), truncated: false }
		: { text: trimToCompleteLines(full.value.toString()), truncated: true };
}
