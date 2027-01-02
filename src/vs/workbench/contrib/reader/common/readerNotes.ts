/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
// the IFileService types the note readers use, typed here so this file stays independent of the whole platform
// file service module (whose other imports pull in the browser layer)
import type { IFileStatWithMetadata, IFileContent, IReadFileOptions, IResolveFileOptions } from '../../../../platform/files/common/files.js';
import { readTicketReadmeDescription, decodeTicketDescription, encodeTicketDescription } from '../../workspacesExplorer/common/ticketDescription.js';
import { decodeTicketFieldText } from '../../workspacesExplorer/common/ticketFieldStore.js';
import { readTopLevelMetadata } from '../../workspacesExplorer/common/workspaceLifecycle.js';
import { buildAskAiPrompt, makeNoteTitle, readerSourceLabel } from './reader.js';

/**
 * UI-178 Reader: reading a note back from its real ticket files (A2, B5, B6). A note is a Note child ticket of the
 * current ticket, stored in its own ticket folder.
 *
 * Everything here is plain data and the project's own ticket readers (`readTopLevelMetadata`,
 * `readTicketReadmeDescription`): no DOM, so the Node unit tests (`test/common/readerNotes.test.ts`) and the check
 * script in the temporary folder can drive it with real ticket file content. A child folder is a note when its real
 * ticket file carries `- **Ticket Type**: note`; the workspace ticket code is never assumed (`ABC-0007` works as well
 * as `DEMOW-0063`). The title comes from the real `- **Title**: ...` field, the body from the real
 * `- **Description**: ...` field (its `<br>` tokens decoded, its `@file(.agents/fields/<key>.txt)` references replaced
 * by the text of those field files). The list never looks for a `note.md` file.
 */

/** One note row of the list: a Note child ticket of the current ticket. */
export interface IReaderNoteEntry {

	/** Ticket folder URI of the note. */
	readonly uri: URI;
	/** Note id (folder name), for example `ABC-0117` (whatever the workspace code is). */
	readonly id: string;
	/** Title of the note ticket (the real Title field). */
	readonly title: string;
	/** First line of the description (the quote), for the list. */
	readonly excerpt: string;
	/** The source page, parsed from the note description (`From <file>, page N`), when present. */
	readonly page?: number;
	/**
	 * Where the note's quote came from, read from the note description (`(Source: <file>)` or `From <file>, page N`):
	 * the list row and the note detail show the source next to the quote (DEMOW-0128 item 1).
	 */
	readonly source?: string;
	/**
	 * DEMOW-0159 (Notes cards): when the note was made, read from the real `- **Created At**: ...` field of its
	 * ticket file (ms since the epoch; undefined when the field is missing or not a date). The Notes card list
	 * sorts by it, earliest first.
	 */
	readonly createdAt?: number;
	/** Card 10: the note was made of messages of the chat: its card shows their Markdown and has Edit. */
	readonly fromChat?: boolean;
}

/** Card 10: the first line of a note made of chat messages, with its source after it. */
const CHAT_NOTE_HEAD = 'Messages from the Reader chat';

/** Card 10: the text of a note made of chat messages, in the order given, each with who said it. */
export function chatNoteDescription(messages: readonly { readonly role: 'user' | 'assistant'; readonly text: string }[], fileName?: string, page?: number): string {
	const text = messages.map(m => `**${m.role === 'user' ? 'You' : 'AI'}**\n\n${m.text}`.trim()).join('\n\n---\n\n');
	return chatNoteWithText(`${CHAT_NOTE_HEAD} ${readerSourceLabel(fileName, page)}`.trim(), text);
}

/** Card 10: the title of a note made of chat messages: the first line of the first one, without its Markdown marks. */
export function chatNoteTitle(messages: readonly { readonly text: string }[]): string {
	return makeNoteTitle(firstNonEmptyLine(messages[0]?.text ?? '').replace(/^(?:#{1,6}\s+|>\s*|[-*]\s+)+/, '').replace(/\*\*(.+?)\*\*/g, '$1'));
}

/** Card 10: a note made of chat messages in its parts; undefined for every other note. */
export function readChatNote(description: string): { readonly head: string; readonly source?: string; readonly page?: number; readonly text: string } | undefined {
	const [head, ...rest] = (description ?? '').trim().split(/\r?\n/);
	if (!head.startsWith(CHAT_NOTE_HEAD)) {
		return undefined;
	}
	const source = head.slice(CHAT_NOTE_HEAD.length).trim().match(/^\(Source: (.+?)(?:, page (\d+))?\)$/);
	return { head, source: source?.[1], page: source?.[2] ? Number(source[2]) : undefined, text: rest.join('\n').trim() };
}

/** Card 10: the description with another text under the same first line. */
export function chatNoteWithText(head: string, text: string): string {
	return `${head}\n\n${text}`.trim();
}

/**
 * DEMOW-0159 (Notes cards): splits a note body into the part before its `## My notes` heading and the part under
 * it. `main` is everything up to the heading (trimmed); `myNotes` is the user's own text under the heading, and is
 * `undefined` when the body has no `## My notes` heading or nothing was written under it (the card then shows no
 * "My notes" title). Pure text, no DOM: the Node note tests can drive it.
 */
export function splitMyNotesSection(text: string): { main: string; myNotes?: string } {
	const lines = (text ?? '').split(/\r?\n/);
	const at = lines.findIndex(line => /^#{1,6}\s*My notes\s*$/i.test(line.trim()));
	if (at < 0) {
		return { main: (text ?? '').trim() };
	}
	const main = lines.slice(0, at).join('\n').trim();
	const myNotes = lines.slice(at + 1).join('\n').trim();
	return myNotes ? { main, myNotes } : { main };
}

/**
 * DEMOW-0159 (Notes cards, items 6 and 7): the note body as a card shows it. The `>` prefix of a quote line is
 * dropped — every level of it, so a nested quote (`>> deeper`) also starts at the left edge, the card being plain
 * text with no nesting to show — and a standalone `(Source: ...)` line is left out (the source lives in the Source
 * button's tooltip alone). Lines inside a code block (``` or ~~~ fences) stay exactly as written: a `>` there is the
 * user's own text, not a quote marker, and blank lines inside the block are not collapsed. The note FILE keeps its
 * text exactly as written; this is only what a card draws. Pure text, no DOM: the Node note tests drive it.
 */
export function noteCardText(text: string): string {
	const out: string[] = [];
	const inCode: boolean[] = []; // true: the line stands inside a code block (the fence markers themselves excluded)
	let inFence = false;
	for (const line of (text ?? '').split(/\r?\n/)) {
		if (/^\s*(```|~~~)/.test(line)) {
			inFence = !inFence;
			out.push(line);
			inCode.push(false);
			continue;
		}
		if (inFence) {
			out.push(line); // a code block: the user's words as written, no marker dropped
			inCode.push(true);
			continue;
		}
		const stripped = line.replace(/^\s*>+\s?/, '');
		// the source line: the Source button's tooltip says it instead. A line that STARTS with `(Source:` is that line,
		// whatever it ends with (an address with brackets ends with `)` too)
		if (/^\(Source:/i.test(stripped.trim())) {
			continue;
		}
		out.push(stripped);
		inCode.push(false);
	}
	// collapse runs of blank lines outside code blocks (inside a block they stay as written)
	const res: string[] = [];
	let prevBlank = false;
	for (let i = 0; i < out.length; i++) {
		const blank = out[i].trim() === '';
		if (!inCode[i] && blank) {
			if (prevBlank) {
				continue;
			}
			prevBlank = true;
		} else {
			prevBlank = false;
		}
		res.push(out[i]);
	}
	return res.join('\n').trim();
}

/** What a note card shows of a body besides its quote: the sections a card draws below the text. */
export interface INoteBodySections {
	/** The text under an `## Answer from the chat` heading (an "Add to note" answer), when the body has one. */
	readonly answer?: string;
	/** The user's own words under a `## My notes` heading, when the body has some. */
	readonly myNotes?: string;
}

/**
 * DEMOW-0159 (Notes cards, item 5): the sections of a note body a voice card shows below the spoken text — the
 * answer of the chat (`## Answer from the chat`, an "Add to note" answer) and the user's own words under
 * `## My notes`. A section that is missing or empty is not in the result (the card draws no title for it). The
 * section texts go through {@link noteCardText} (no `>` prefix, no source line). Pure text, no DOM.
 */
export function noteBodySections(text: string): INoteBodySections {
	const lines = (text ?? '').split(/\r?\n/);
	const parts: Record<'answer' | 'myNotes', string[]> = { answer: [], myNotes: [] };
	let current: 'answer' | 'myNotes' | undefined;
	for (const line of lines) {
		const heading = line.trim().match(/^#{1,6}\s*(Answer from the chat|My notes)\s*$/i);
		if (heading) {
			current = heading[1].toLowerCase() === 'my notes' ? 'myNotes' : 'answer';
			continue;
		}
		if (current) {
			// any other heading INSIDE a section (### Draft, ## More ...) belongs to that section: the card shows the
			// section as the file writes it, sub-headings and their words included, up to the next section heading
			parts[current].push(line);
		}
	}
	const result: { answer?: string; myNotes?: string } = {};
	const answer = noteCardText(parts.answer.join('\n'));
	const myNotes = noteCardText(parts.myNotes.join('\n'));
	if (answer) { result.answer = answer; }
	if (myNotes) { result.myNotes = myNotes; }
	return result;
}

/** The meta fields read from a ticket file's real `- **Key**: value` lines. */
export interface ITicketMetaFields {
	readonly type?: string;
	readonly id?: string;
	readonly title?: string;
	readonly description?: string;
}

/**
 * The ticket file names a ticket folder may use, in the order they are read: the README first (the file the app writes
 * the Title and Description fields into), then the type name of the ticket and the Overview file. A note folder the app
 * made holds `.agents/README.md` + `.agents/ticket.md` (read from a note ticket the real app created, see the docs
 * file); a folder whose only ticket file is `.agents/ticket.md` (the older layout, no README) is read the same way.
 * The list never looks for a `note.md` file: a note is a Note ticket whatever its file is called.
 */
export const TICKET_FILE_CANDIDATES = ['README.md', 'ticket.md', 'agent.md', 'task.md', 'workspace.md'];

/** The field file names tried when a reference path gives no readable file (the Description / Title of a note). */
export const FIELD_FILE_CANDIDATES = ['description.txt', 'title.txt'];

/**
 * Reads the direct children of a ticket folder and keeps the Note type ones (title + first description line), sorted
 * by id. When the folder holds no note child and is itself a note ticket, that note is the one row of the list.
 */
export async function readNoteChildren(ticketFolder: URI, fileService: IReaderNoteFileService): Promise<IReaderNoteEntry[]> {
	const entries: IReaderNoteEntry[] = [];
	let children: IFileStatWithMetadata['children'];
	try {
		// DEMOW-0159 (Notes cards): with the metadata resolved the children carry their own `mtime`, which is the
		// fallback creation time of a note whose ticket file has no `- **Created At` field (a note the app just made
		// then still sorts at the bottom). A resolve without it lists the children by name only.
		const resolved = await fileService.resolve(ticketFolder, { resolveMetadata: true });
		children = resolved.children ?? [];
	} catch {
		children = [];
	}
	for (const child of children) {
		if (child.isDirectory && !child.name.startsWith('.')) {
			// the child's own modification time, when it has one (a number in the project's file service, a Date
			// in another one); a child whose time cannot be read gets no fallback at all
			const mtime = child.mtime as number | Date | undefined;
			const fallback = mtime instanceof Date ? mtime.getTime() : typeof mtime === 'number' && Number.isFinite(mtime) ? mtime : undefined;
			const meta = await readNoteMeta(child.resource, fileService, fallback);
			if (meta) {
				entries.push(meta);
			}
		}
	}
	if (entries.length === 0) {
		// the folder given is itself one note ticket (its ticket file says `- **Ticket Type**: note`)
		const self = await readNoteMeta(ticketFolder, fileService);
		if (self) {
			entries.push(self);
		}
	}
	return entries.sort((a, b) => a.id.localeCompare(b.id));
}

/** The note metadata of one child folder, or undefined when its real ticket file is not a Note.
 *  `fallbackCreatedAt` stands in when the ticket file carries no readable `- **Created At` field. */
export async function readNoteMeta(folder: URI, fileService: IReaderNoteFileService, fallbackCreatedAt?: number): Promise<IReaderNoteEntry | undefined> {
	const id = folder.path.split('/').pop() ?? folder.path;
	try {
		// the real ticket file: `- **Ticket Type**: note` says it is a note (any workspace code, read with the
		// project's own reader readTopLevelMetadata, so the format is the one every other reader understands)
		const ticketText = await readFirstTicketFile(folder, fileService);
		if (!ticketText) {
			return undefined;
		}
		const type = readTopLevelMetadata(ticketText, 'Ticket Type');
		if (!type || type.trim().toLowerCase() !== 'note') {
			return undefined;
		}
		// the title comes from the real Title field (readTopLevelMetadata); the body from the real Description field
		// (readTicketReadmeDescription) resolved through readNoteBodyText — the same read path a listed child and a
		// note folder given on its own go through
		const title = readTopLevelMetadata(ticketText, 'Title')?.trim() || headingTitleOf(ticketText) || firstNonEmptyLine(ticketText);
		const body = await readNoteBodyText({ uri: folder, id, title, excerpt: '' }, fileService).catch(() => '');
		// the excerpt is the first quote line of that body, the page and the source from its `page N` / `(Source: f)` mention
		const chat = readChatNote(body); // (its messages may name pages and sources of their own)
		const excerpt = (chat ? firstNonEmptyLine(chat.text) : firstExcerptLine(body) || firstNonEmptyLine(body)) || '';
		const page = chat ? chat.page : pageMentionIn(body);
		const source = chat ? chat.source : sourceNameIn(body);
		// DEMOW-0159 (Notes cards): the note's own creation time, from the real `- **Created At**: ...` field; the
		// card list sorts by it. A missing field or a value that is not a date falls back to the folder's own
		// modification time (a note the app just made still sorts at the bottom); only a note whose folder cannot
		// be read either gets no time at all.
		const createdRaw = readTopLevelMetadata(ticketText, 'Created At');
		const parsed = createdRaw ? Date.parse(createdRaw) : Number.NaN;
		const createdAt = Number.isFinite(parsed) ? parsed : fallbackCreatedAt;
		return { uri: folder, id, title, excerpt, page, source, ...(chat ? { fromChat: true } : {}), ...(Number.isFinite(createdAt ?? Number.NaN) ? { createdAt } : {}) };
	} catch {
		// a child that cannot be read is not a note (or its files are half-written)
	}
	return undefined;
}

/**
 * The first existing ticket file of a folder (`.agents/<name>` first, then the folder itself), with its
 * `@file(.agents/fields/<key>.txt)` references resolved. `undefined` when the folder holds no ticket file.
 */
export async function readFirstTicketFile(folder: URI, fileService: IReaderNoteFileService): Promise<string | undefined> {
	for (const name of TICKET_FILE_CANDIDATES) {
		const inAgents = await readTicketFileResolvedIfExists(fileService, URI.joinPath(folder, '.agents', name));
		if (inAgents !== undefined) {
			return inAgents;
		}
		const inRoot = await readTicketFileResolvedIfExists(fileService, URI.joinPath(folder, name));
		if (inRoot !== undefined) {
			return inRoot;
		}
	}
	return undefined;
}

/**
 * Reads a ticket file with its `@file(.agents/fields/<key>.txt) sha256:... chars:N` field references replaced by the
 * text of those field files, or `undefined` when the file does not exist / cannot be read. The field file is looked up
 * at `<ticket>/.agents/fields/<key>.txt` (the key being the file name of the reference without `.txt`); when that name
 * does not read, `description.txt` and then `title.txt` are tried; a reference whose file cannot be read keeps its
 * reference text (the field file is the source of truth). The rest of the file keeps its exact line breaks, and a
 * `@text:"..."` value is decoded.
 */
export async function readTicketFileResolvedIfExists(fileService: IReaderNoteFileService, uri: URI, resolveRefs = true): Promise<string | undefined> {
	try {
		if (!await fileService.exists(uri)) {
			return undefined;
		}
		const raw = (await fileService.readFile(uri)).value.toString();
		return resolveRefs ? await resolveTicketFileContentOf(fileService, uri, raw) : raw;
	} catch {
		return undefined;
	}
}

/** The references of one ticket file: its tracked fields plus every `- **Key**: value` line of the file. */
function referencesOf(content: string): { field: string; value: string }[] {
	const result: { field: string; value: string }[] = [];
	const add = (field: string, value: string | undefined) => {
		if (value !== undefined && value.trim()) {
			result.push({ field, value });
		}
	};
	add('Title', readTopLevelMetadata(content, 'Title'));
	add('Description', readTicketReadmeDescription(content));
	for (const line of (content ?? '').split(/\r?\n/)) {
		const match = line.match(/^\s*-\s*\*\*([^*]+)\*\*:\s?(.*)$/);
		if (match) {
			add(match[1], match[2]);
		}
	}
	return result;
}

/** The field values of one ticket file read from its `fields/` folder (pure text in, text out). */
async function resolveTicketFileContentOf(fileService: IReaderNoteFileService, fileUri: URI, content: string): Promise<string> {
	if (!content.includes('@file(')) {
		return content; // no reference: the text stays as written
	}
	const folder = ticketFolderOfFile(fileUri);
	const values = new Map<string, string>();
	for (const { value } of referencesOf(content)) {
		const key = referenceKeyOf(value);
		if (!key || values.has(key)) {
			continue;
		}
		const names = key.endsWith('.txt') ? [key] : [`${key}.txt`, ...FIELD_FILE_CANDIDATES];
		for (const name of names) {
			try {
				values.set(key, (await fileService.readFile(URI.joinPath(folder, '.agents', 'fields', name))).value.toString());
				break;
			} catch {
				// the next candidate name; when none reads, the reference text stays in place
			}
		}
	}
	if (values.size === 0) {
		return content;
	}
	// every tracked field value whose reference has a field file takes that file's text; a `@text:"..."` value is decoded;
	// the value keeps its exact line breaks (the note body is shown as text)
	return replaceFieldValues(content, span => {
		const ref = parseFieldReference(span.value);
		const value = ref ? values.get(ref) : decodeTicketFieldText(span.value);
		return value === undefined ? undefined : value;
	});
}

/** The field key of a `@file(.agents/fields/<key>.txt) ...` value, or undefined for any other value. */
function referenceKeyOf(value: string | undefined): string | undefined {
	const match = (value ?? '').trim().match(/^@file\(([^)]+)\)/);
	return match ? match[1] : undefined;
}

/** A `@file(.agents/fields/<key>.txt) ...` value's field key, or undefined (the same reference format the engine writes). */
function parseFieldReference(value: string | undefined): string | undefined {
	const match = (value ?? '').trim().match(/^@file\(([^)]+)\)/);
	if (!match) {
		return undefined;
	}
	const path = match[1];
	return path.toLowerCase().endsWith('.txt') ? path.slice(0, -4) : path;
}

/** One field line of a ticket file: its key and the block of lines its value takes (line based, like every reader). */
interface IFieldSpan {
	readonly key: string;
	readonly value: string;
	readonly startLine: number;
	/** The first line after the value block (its continuation lines are `startLine + 1 .. endLine - 1`). */
	readonly endLine: number;
}

/**
 * The field blocks of one ticket file: the tracked fields (Title, Description) of the project's readers plus every
 * `- **Key**: value` line with the continuation lines that follow it.
 */
function fieldSpansOf(content: string): IFieldSpan[] {
	const lines = (content ?? '').split(/\r?\n/);
	const spans: IFieldSpan[] = [];
	const add = (key: string, value: string | undefined, startLine: number) => {
		if (value !== undefined && value.trim() && !spans.some(s => s.key.toLowerCase() === key.toLowerCase())) {
			let end = startLine + 1;
			while (end < lines.length && lines[end].trim() !== '' && !/^\s*-\s*\*\*[^*]+\*\*:/.test(lines[end]) && !/^#{1,6}\s/.test(lines[end]) && !lines[end].startsWith('---')) {
				end++;
			}
			spans.push({ key, value, startLine, endLine: end });
		}
	};
	add('Title', readTopLevelMetadata(content, 'Title'), 0);
	// the Description line of a real ticket file is a `- **Description**: ...` line; find its real line so
	// `replaceFieldValues` replaces that line and not the first line of the file (which is the heading)
	const descIndex = (content ?? '').split(/\r?\n/).findIndex(line => /^\s*-\s*\*\*Description\*\*:[ \t]?\S/i.test(line));
	add('Description', readTicketReadmeDescription(content), descIndex >= 0 ? descIndex : 0);
	for (let i = 0; i < lines.length; i++) {
		const match = lines[i].match(/^\s*-\s*\*\*([^*]+)\*\*:\s?(.*)$/);
		if (match) {
			add(match[1], match[2], i);
		}
	}
	return spans;
}

/** Replaces the values of the field spans by the given text (the file's own line endings and layout kept). */
function replaceFieldValues(content: string, valueOf: (span: IFieldSpan) => string | undefined): string {
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const lines = (content ?? '').split(/\r?\n/);
	const spans = fieldSpansOf(content)
		.map(span => ({ span, value: valueOf(span) }))
		.filter((edit): edit is { span: IFieldSpan; value: string } => edit.value !== undefined)
		.sort((a, b) => b.span.startLine - a.span.startLine);
	if (!spans.length) {
		return content;
	}
	const result: string[] = [];
	let next = 0;
	for (let i = 0; i < lines.length; i++) {
		if (i < next) {
			continue; // a continuation line of a field whose value was replaced
		}
		const edit = spans.find(s => s.span.startLine === i);
		if (edit) {
			result.push(...edit.value.split(/\r?\n/));
			next = edit.span.endLine;
		} else {
			result.push(lines[i]);
		}
	}
	return result.join(eol);
}

/**
 * The ticket folder of a ticket file: `<ticket>/.agents/README.md` -> `<ticket>` (two levels up, because the
 * `.agents` folder itself is a level), a legacy `<ticket>/ticket.md` -> `<ticket>` (one level up).
 */
function ticketFolderOfFile(fileUri: URI): URI {
	const segments = fileUri.path.split('/').filter(Boolean);
	// `<...>/.agents/<file>`: drop the file and the `.agents` folder
	if (segments.length >= 2 && segments[segments.length - 2] === '.agents') {
		return URI.file(segments.slice(0, -2).join('/'));
	}
	// any other file sits directly in its own folder
	return URI.file(segments.slice(0, -1).join('/'));
}

/** The Title field of a note ticket's ticket file (`- **Title**: ...`), when it is there. */
export async function readNoteTitle(folder: URI, fileService: IReaderNoteFileService): Promise<string | undefined> {
	const text = await readFirstTicketFile(folder, fileService);
	const title = text === undefined ? undefined : parseTicketMetaFields(text)?.title;
	return title?.trim() || undefined;
}

/**
 * The note body text: the real `- **Description**: ...` field of the note's ticket file (the README first, then the
 * other ticket file names), decoded to real line breaks (`<br>` tokens) with its `@file(.agents/fields/<key>.txt)`
 * references replaced by the text of those field files. Falls back to the excerpt when the note has no description.
 * The same path serves a note listed by {@link readNoteChildren} and a note folder given on its own.
 */
export async function readNoteBodyText(note: IReaderNoteEntry, fileService: IReaderNoteFileService): Promise<string> {
	try {
		for (const name of TICKET_FILE_CANDIDATES) {
			// the raw file first: a real ticket stores a long description as a one line
			// `@file(.agents/fields/<key>.txt) sha256:... chars:N` reference whose value file holds the
			// full text, so the Description line has to be read before the references are resolved.
			const raw = await readTicketFileResolvedIfExists(fileService, URI.joinPath(note.uri, '.agents', name), false);
			if (raw === undefined) {
				continue;
			}
			const rawLine = readDescriptionLine(raw);
			const rawStored = rawLine !== undefined
				? decodeTicketDescription(rawLine)
				: readTicketReadmeDescription(raw); // the `<br>` tokens already decoded
			const rawDescription = decodeTicketFieldText(rawStored ?? '') ?? rawStored; // an `@text:"..."` value decoded too
			if (rawDescription === undefined || !rawDescription.trim() || rawDescription === 'None') {
				continue; // this ticket file has no usable description: try the next one
			}
			// a Description stored as an `@file(.agents/fields/<key>.txt) ...` reference always goes through the
			// field files: the reference text is a pointer, not the body, so it is replaced by the text of the
			// field files even when the decoded reference itself reads as text. The sha256 and the chars count of
			// the reference are not a condition for reading it: a placeholder sha still reads the file.
			const referenced = rawStored !== undefined ? referenceKeyOf(rawStored) : undefined;
			if (referenced !== undefined) {
				const body = await readFieldFileBody(fileService, note.uri, referenced);
				if (body !== undefined && body.trim() && body.trim() !== 'None') {
					return body.trim(); // the field file content is the note body, exactly as stored
				}
				return rawDescription.trim(); // no field file could be read: the reference line stays as the body
			}
			// a plain Description (no reference): its decoded text is the body
			return rawDescription.trim();
		}
	} catch {
		// fall through: the caller shows the excerpt
	}
	return note.excerpt || '';
}

/**
 * The text of one `@file(.agents/fields/<key>.txt)` field file of a note, or undefined when it cannot be read. The path
 * of the reference is taken as it is written (relative to the note folder); a reference without an extension gets the
 * usual field file names tried (description.txt, then title.txt).
 */
async function readFieldFileBody(fileService: IReaderNoteFileService, noteUri: URI, reference: string): Promise<string | undefined> {
	const path = reference.trim();
	const names = path.toLowerCase().endsWith('.txt') ? [path] : [`${path}.txt`, ...FIELD_FILE_CANDIDATES];
	for (const name of names) {
		try {
			return (await fileService.readFile(URI.joinPath(noteUri, name))).value.toString();
		} catch {
			// the next candidate name; when none reads, undefined gives the caller the raw reference line
		}
	}
	return undefined;
}

/** The raw value of the first `- **Description**: ...` line of a ticket file, or undefined when there is none. */
function readDescriptionLine(text: string): string | undefined {
	const match = (text ?? '').split(/\r?\n/).find(line => /^\s*-\s*\*\*Description\*\*:[ \t]?\S/i.test(line))?.match(/^\s*-\s*\*\*Description\*\*:[ \t]?(.*)$/i);
	return match ? match[1] : undefined;
}

/** The first quote line (`> ...`) of a body text, without the `>`; empty when there is none. */
export function firstExcerptLine(text: string): string {
	for (const line of (text ?? '').split('\n')) {
		const trimmed = line.trim();
		if (trimmed.startsWith('> ')) {
			return trimmed.slice(2).trim();
		}
	}
	return '';
}

/** The first non-empty line of a body text (trimmed), for notes without a quote line. */
export function firstNonEmptyLine(text: string): string {
	for (const line of (text ?? '').split('\n')) {
		const trimmed = line.trim();
		if (trimmed) {
			return trimmed;
		}
	}
	return '';
}

/** The first `page N` mention of a body text, when present. */
export function pageMentionIn(text: string): number | undefined {
	const match = (text ?? '').match(/page\s+(\d+)/i);
	return match ? Number(match[1]) : undefined;
}

/**
 * The file name of the source a note quotes, from its body: `(Source: <file>)` (the line Make note writes) or
 * `From <file>, page N` (the line the design's description uses). `undefined` when the body names no source.
 */
export function sourceNameIn(text: string): string | undefined {
	// the name may hold brackets of its own (a website address like `http://x/Reader_(book)`): one level of nested
	// `( )` is allowed, so the closing bracket of the name is not cut off at the first `)` it meets
	const match = (text ?? '').match(/\(Source:\s*((?:[^()]|\([^()]*\))+)\)|From\s+([^\s,]+)\s*,\s*page\s+\d+/i);
	if (!match) {
		return undefined;
	}
	// DEMOW-0159: `(Source: b.md, page 1)` names the FILE only - the page is read by pageMentionIn on its own, so
	// the Source button's tooltip does not say the page twice ("Source: b.md, page 1, page 1")
	const name = (match[1] ?? match[2] ?? '').trim().replace(/,?\s*page\s+\d+\s*$/i, '');
	return name || undefined;
}

/** Strips a leading front matter / metadata block from a ticket file for display. */
export function stripTicketFrontMatter(text: string): string {
	const marker = text.indexOf('\n---\n');
	return marker >= 0 ? text.slice(marker + 5).trim() : text.trim();
}

/**
 * The note description: the quote with its source line, then an empty "My notes" section. Lives in
 * `common/readerNotes.ts` so the note tests do not pull the whole browser layer (and its CSS) in.
 */
export function noteDescription(text: string, fileName?: string, page?: number): string {
	const quote = buildAskAiPrompt(text, fileName, page).replace(/\n+$/, '');
	return `${quote}\n\n## My notes\n`;
}

/**
 * The answer section appended to a note by "Add to note" (B6): the question context as a quote, then the answer
 * under `## Answer from the chat`, then an empty `## My notes` section for the user's own words.
 */
export function answerSection(selectedText: string, answer: string, context: { fileName?: string; page?: number }): string {
	const quote = buildAskAiPrompt(selectedText, context.fileName, context.page).replace(/\n+$/, '');
	return `${quote}\n\n## Answer from the chat\n\n${(answer ?? '').trim()}\n\n## My notes\n`;
}

/**
 * Adds a `- **Description**: ...` line to a ticket file that has none: after its heading line when there is one,
 * otherwise at the top. The value uses the project's one-line `<br>` form ({@link encodeTicketDescription}).
 */
export function addDescriptionLine(content: string, description: string): string {
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const lines = (content ?? '').split(/\r?\n/);
	const heading = lines.findIndex(line => /^#{1,6}\s/.test(line.trim()));
	const at = heading >= 0 ? heading + 1 : 0;
	const line = `- **Description**: ${encodeTicketDescription(description)}`;
	return [...lines.slice(0, at), line, ...lines.slice(at)].join(eol);
}

/**
 * The real ticket meta fields of a ticket file: `- **Ticket Type**: <type>`, `- **Ticket ID**: <id>`,
 * `- **Title**: <title>` and `- **Description**: <description>` (the fields a ticket folder really stores, e.g. in
 * README.md). `undefined` when the file has none of them.
 */
export function parseTicketMetaFields(text: string): ITicketMetaFields | undefined {
	const result: { type?: string; id?: string; title?: string; description?: string } = {};
	for (const line of (text ?? '').split(/\r?\n/)) {
		const typeMatch = line.match(/\*\*Ticket Type\*\*:\s*(\S+)/);
		if (typeMatch && !result.type) {
			result.type = typeMatch[1].trim().toLowerCase();
		}
		const idMatch = line.match(/\*\*Ticket ID\*\*:\s*(\S+)/);
		if (idMatch && !result.id) {
			result.id = idMatch[1].trim();
		}
		const titleMatch = line.match(/\*\*Title\*\*:\s*(.+)$/);
		if (titleMatch && !result.title) {
			result.title = titleMatch[1].trim();
		}
		const descriptionMatch = line.match(/\*\*Description\*\*:\s*(.+)$/);
		if (descriptionMatch && !result.description) {
			result.description = descriptionMatch[1].trim();
		}
	}
	return result.type || result.id || result.title || result.description ? result : undefined;
}

export interface IParsedNoteMeta {
	readonly title: string;
	readonly excerpt: string;
	readonly page?: number;
	readonly isNote?: boolean;
}

/**
 * Parses a ticket file text: a note is one whose `- **Ticket Type**: note` field says so (the real format of a ticket
 * folder); the title comes from the `- **Title**:` field, falling back to the `# Heading` line; the excerpt is the
 * first quote line, falling back to the first description line. No workspace ticket code is assumed anywhere.
 */
export function parseNoteMeta(text: string): IParsedNoteMeta | undefined {
	const lines = (text ?? '').split(/\r?\n/);
	const fields = parseTicketMetaFields(text) ?? {};
	let heading = '';
	let excerpt = '';
	let page: number | undefined;
	let isNote = false;
	for (const line of lines) {
		const trimmed = line.trim();
		if (!heading && /^#\s+/.test(trimmed)) {
			heading = trimmed.replace(/^#\s+/, '').trim();
		}
		if (fields.type === 'note' || parseTicketMetaFields(trimmed)?.type === 'note') {
			isNote = true;
		}
		const pageMatch = trimmed.match(/page\s+(\d+)/i);
		if (pageMatch && page === undefined) {
			page = Number(pageMatch[1]);
		}
		if (trimmed.startsWith('> ') && !excerpt) {
			excerpt = trimmed.slice(2).trim();
		}
	}
	const title = fields.title?.trim() || heading;
	if (!title) {
		return undefined;
	}
	const description = fields.description?.trim();
	const descriptionLine = description && description !== 'None' ? firstNonEmptyLine(description) : '';
	return { title, excerpt: excerpt || descriptionLine || makeNoteTitle(text), page, isNote };
}

/** The `# Heading` line of a ticket file, or undefined (a fallback title when there is no Title field). */
export function headingTitleOf(text: string): string | undefined {
	for (const line of (text ?? '').split(/\r?\n/)) {
		const match = line.match(/^#\s+(.+)$/);
		if (match) {
			return match[1].trim();
		}
	}
	return undefined;
}

/** The three IFileService calls the note readers make (a real IFileService satisfies it). */
export interface IReaderNoteFileService {

	/** Finds out if a file or folder exists. */
	exists(resource: URI): Promise<boolean>;

	/** Reads the content of a file. */
	readFile(resource: URI, options?: IReadFileOptions, token?: CancellationToken): Promise<IFileContent>;

	/** Resolves a folder to its stat with the names of its children. */
	resolve(resource: URI, options?: IResolveFileOptions): Promise<IFileStatWithMetadata>;
}

/** A tiny in-memory file for tests and quick checks: the only IFileService calls the notes view makes. */
export class InMemoryNoteFileService implements IReaderNoteFileService {

	private readonly files = new Map<string, string>();

	constructor(files?: Record<string, string>) {
		for (const [path, content] of Object.entries(files ?? {})) {
			this.files.set(normalizePath(path), content);
		}
	}

	add(path: string, content: string): void {
		this.files.set(normalizePath(path), content);
	}

	// The rest of IFileService is not used by the notes view; these are the calls it and the menu make.

	async exists(uri: URI): Promise<boolean> {
		const path = normalizePath(uri.path);
		if (this.files.has(path)) {
			return true;
		}
		// a directory when some file is under it
		return [...this.files.keys()].some(p => p.startsWith(`${path}/`));
	}

	async readFile(uri: URI): Promise<IFileContent> {
		const path = normalizePath(uri.path);
		const content = this.files.get(path);
		if (content === undefined) {
			throw new Error(`File not found: ${uri.toString()}`);
		}
		const bytes = VSBuffer.fromString(content).byteLength;
		// the shape IFileService.readFile resolves to (IFileContent: the base stat fields with their
		// real values plus the buffer), so the in-memory stand-in type-checks against the real interface
		return {
			resource: uri,
			name: path.split('/').pop() ?? uri.path,
			size: bytes,
			mtime: 0,
			ctime: 0,
			etag: String(bytes),
			readonly: false,
			locked: false,
			executable: false,
			value: VSBuffer.fromString(content)
		};
	}

	/**
	 * Writes a file (the menu writes a note's Description back with it); parent folders are created on the fly.
	 * The content is the text itself (a string) or a buffer with a `toString()` / `value.toString()`, so both the
	 * real IFileService call shape and a plain string work.
	 */
	async writeFile(uri: URI, contents: string | { toString(): string } | { value: { toString(): string } }): Promise<void> {
		const text = typeof contents === 'string'
			? contents
			: typeof (contents as { value?: unknown }).value === 'object' && (contents as { value?: { toString(): string } }).value !== undefined
				? (contents as { value: { toString(): string } }).value.toString()
				: (contents as { toString(): string }).toString();
		this.files.set(normalizePath(uri.path), text);
	}

	async resolve(uri: URI): Promise<IFileStatWithMetadata> {
		const prefix = `${normalizePath(uri.path)}/`;
		const names = new Map<string, { isDirectory: boolean; rest: string }>();
		for (const [path] of this.files) {
			if (!path.startsWith(prefix)) {
				continue;
			}
			const rest = path.slice(prefix.length);
			const slash = rest.indexOf('/');
			const name = slash < 0 ? rest : rest.slice(0, slash);
			const isDirectory = slash >= 0;
			const known = names.get(name);
			if (!known || (isDirectory && !known.isDirectory)) {
				names.set(name, { isDirectory, rest });
			}
		}
		const children = [...names.entries()].map(([name, info]) => ({
			resource: URI.joinPath(uri, name),
			name,
			isFile: !info.isDirectory,
			isDirectory: info.isDirectory,
			isSymbolicLink: false,
			size: 0,
			mtime: 0,
			ctime: 0,
			etag: '',
			readonly: false,
			locked: false,
			executable: false,
			children: undefined
		}));
		return {
			resource: uri,
			name: normalizePath(uri.path).split('/').pop() ?? uri.path,
			isFile: false,
			isDirectory: true,
			isSymbolicLink: false,
			size: 0,
			mtime: 0,
			ctime: 0,
			etag: '',
			readonly: false,
			locked: false,
			executable: false,
			children
		};
	}
}

function normalizePath(path: string): string {
	return path.replace(/\\/g, '/').replace(/\/+$/, '');
}
