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
 *
 * UI-62: a big ticket.md (workflow tickets keep whole job pages: Find-Jobs averages ~5 MB) is not read whole: those
 * lines all sit in the trailing section (Current AI Agent, Status, Priority, Labels, ..., Link), so the last
 * {@link TICKET_MD_TAIL_BYTES} are read after the head. When that tail holds the trailing section (its top-level
 * `Current AI Agent` / `Status` line) the head + tail text is used; a wanted line in neither is absent from the file.
 * Otherwise the whole file is read as before. (Before, a file over 1 MB lost its Status: it is past the 1 MB read.)
 * The reads go through `readFileStream`, which reads only the asked range: `readFile` with a `length` loads the whole
 * file and cuts it afterwards (a 5 MB transfer for an 8 KB head).
 */

import { streamToBuffer, VSBuffer } from '../../../../base/common/buffer.js';
import { escapeRegExpCharacters } from '../../../../base/common/strings.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';

/** Bytes of the first read of a ticket.md. */
export const TICKET_MD_HEAD_BYTES = 8192;

/** Upper bound of the full read of a ticket.md (long texts live in `.agents/fields/`, CI-51). */
export const TICKET_MD_MAX_BYTES = 1024 * 1024;

/** A wanted top-level metadata key, or alternatives of which one is enough (e.g. `Ticket Type` / `Entity Type`). */
export type TicketMdFieldKey = string | readonly string[];

/** UI-62: bytes read from the end of a big ticket.md (its trailing section). */
export const TICKET_MD_TAIL_BYTES = 16384;

/** The top-level lines that open the trailing section of a ticket.md (after the "Self Defined Data Value" block). */
const TRAILING_SECTION_ANCHORS: TicketMdFieldKey = ['Current AI Agent', 'Status'];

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
	/**
	 * UI-62: the text is the head plus the trailing section of a big file (not a prefix): every top-level line is in it,
	 * so a wanted line that is not there is absent from the file.
	 */
	readonly headAndTail?: true;
}

/**
 * Reads a ticket.md for the given top-level keys: the first `headBytes`, then the whole file when the head was cut
 * and one of the keys is not in its complete lines. Throws like `readFile` when the file is missing.
 */
/**
 * UI-62: reads only `[position, position + length)` of a file (`readFile` with a `length` loads the whole file and cuts
 * it afterwards); `size` is the whole file's.
 */
export async function readFileRange(fileService: IFileService, uri: URI, options: { readonly position?: number; readonly length?: number }): Promise<{ value: VSBuffer; size: number }> {
	const stream = await fileService.readFileStream(uri, options);
	return { value: await streamToBuffer(stream.value), size: stream.size };
}

export async function readTicketMdForFields(fileService: IFileService, uri: URI, fields: readonly TicketMdFieldKey[], headBytes: number = TICKET_MD_HEAD_BYTES): Promise<ITicketMdRead> {
	const head = await readFileRange(fileService, uri, { length: headBytes });
	if (head.value.byteLength < headBytes) {
		return { text: head.value.toString(), truncated: false };
	}
	const headText = trimToCompleteLines(head.value.toString());
	if (fields.every(f => hasTopLevelTicketField(headText, f))) {
		return { text: headText, truncated: true };
	}
	// UI-62: a big file: its trailing section from the end instead of the whole file
	const size = head.size;
	if (size > headBytes + TICKET_MD_TAIL_BYTES) {
		const tail = await readFileRange(fileService, uri, { position: size - TICKET_MD_TAIL_BYTES });
		const raw = tail.value.toString();
		const tailText = raw.slice(raw.indexOf('\n') + 1); // the first line may be cut
		if (hasTopLevelTicketField(tailText, TRAILING_SECTION_ANCHORS)) {
			return { text: `${headText}${tailText}`, truncated: true, headAndTail: true };
		}
	}
	const full = await readFileRange(fileService, uri, { length: TICKET_MD_MAX_BYTES });
	return full.value.byteLength < TICKET_MD_MAX_BYTES
		? { text: full.value.toString(), truncated: false }
		: { text: trimToCompleteLines(full.value.toString()), truncated: true };
}

/**
 * UI-136: the text of a ticket.md with all its top-level metadata lines (Overview, Ticket Path, Status, the Link section
 * with Link To / Linked By / Depends On, Follow Children, ...), for the relation scans of every ticket of a workspace.
 * A small file is read whole. A big one (a workflow ticket keeping whole job pages: the Find-Jobs ticket.md files
 * average 5 MB, 6 GB in all) is read as its head plus its trailing section when the last
 * {@link TICKET_MD_TAIL_BYTES} hold that section; only otherwise is it read whole (nothing is ever cut).
 * Before, every relation scan read each ticket.md whole: deleting one ticket read all 6 GB and froze the window.
 * Throws like `readFile` when the file is missing.
 */
export async function readTicketMdMetadataText(fileService: IFileService, uri: URI): Promise<string> {
	const head = await readFileRange(fileService, uri, { length: TICKET_MD_HEAD_BYTES });
	if (head.value.byteLength >= head.size) {
		return head.value.toString();
	}
	if (head.size > TICKET_MD_HEAD_BYTES + TICKET_MD_TAIL_BYTES) {
		const tail = await readFileRange(fileService, uri, { position: head.size - TICKET_MD_TAIL_BYTES });
		const raw = tail.value.toString();
		const tailText = raw.slice(raw.indexOf('\n') + 1); // the first line may be cut
		if (hasTopLevelTicketField(tailText, TRAILING_SECTION_ANCHORS)) {
			return `${trimToCompleteLines(head.value.toString())}${tailText}`;
		}
	}
	return (await fileService.readFile(uri)).value.toString();
}
