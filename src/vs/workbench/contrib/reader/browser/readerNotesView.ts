/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { makeNoteTitle } from '../common/reader.js';

/**
 * UI-178 Reader: the right column's upper half — the reading notes of this ticket. A note is a
 * Note child ticket of the current ticket (stored in its own ticket folder, saved with the ticket).
 * The list shows title + excerpt; a click shows the full text of the note (read from its ticket.md)
 * and can jump the document back to the source page.
 */

/** One note row: a Note child ticket of the current ticket. */
export interface IReaderNoteEntry {
	/** Ticket folder URI of the note. */
	readonly uri: URI;
	/** Note id (folder name), e.g. `DEMOW-0117`. */
	readonly id: string;
	/** Title of the note ticket. */
	readonly title: string;
	/** First line of the description (the quote), for the list. */
	readonly excerpt: string;
	/** The source page, parsed from the note description (`From <file>, page N`), when present. */
	readonly page?: number;
}

export interface IReaderNotesViewOptions {
	readonly ticketFolder: URI;
	readonly fileService: IFileService;
	/** A note was opened: jump the document to its page when it has one. */
	readonly onSelect?: (note: IReaderNoteEntry, page?: number) => void;
}

export class ReaderNotesView extends Disposable {

	private readonly element: HTMLElement;
	private readonly listHost: HTMLElement;
	private readonly detailHost: HTMLElement;
	private readonly options: IReaderNotesViewOptions;
	private notes: IReaderNoteEntry[] = [];

	constructor(parent: HTMLElement, options: IReaderNotesViewOptions) {
		super();
		this.options = options;
		this.element = append(parent, $('div.reader-notes-view'));
		this.element.style.display = 'flex';
		this.element.style.flexDirection = 'column';
		this.element.style.height = '100%';
		this.element.style.padding = '8px';
		this.element.style.boxSizing = 'border-box';
		this.element.style.gap = '6px';

		const header = append(this.element, $('div.reader-notes-header'));
		header.style.display = 'flex';
		header.style.alignItems = 'center';
		header.style.gap = '6px';
		const icon = append(header, $('span'));
		icon.className = ThemeIcon.asClassName(Codicon.book);
		icon.style.fontSize = '13px';
		append(header, $('span.reader-notes-title', undefined, 'Notes'));
		this.refreshBtn = append(header, $('button.reader-notes-refresh', { type: 'button', title: 'Refresh the notes list' }));
		this.refreshBtn.style.marginLeft = 'auto';
		const refreshIcon = append(this.refreshBtn, $('span'));
		refreshIcon.className = ThemeIcon.asClassName(Codicon.sync);
		this._register(addDisposableListener(this.refreshBtn, EventType.CLICK, () => { void this.refresh(); }));

		this.listHost = append(this.element, $('div.reader-notes-list'));
		this.listHost.style.overflow = 'auto';
		this.listHost.style.flex = '1';

		this.detailHost = append(this.element, $('div.reader-notes-detail'));
		this.detailHost.style.borderTop = '1px solid rgba(148, 163, 184, 0.25)';
		this.detailHost.style.paddingTop = '6px';
		this.detailHost.style.maxHeight = '45%';
		this.detailHost.style.overflow = 'auto';
		this.detailHost.style.display = 'none';
	}

	get domNode(): HTMLElement {
		return this.element;
	}

	private readonly refreshBtn: HTMLButtonElement;

	/** Re-reads the Note children of the ticket and redraws the list. */
	async refresh(): Promise<void> {
		try {
			this.notes = await readNoteChildren(this.options.ticketFolder, this.options.fileService);
		} catch {
			this.notes = [];
		}
		this.renderList();
	}

	private renderList(): void {
		clearNode(this.listHost);
		if (this.notes.length === 0) {
			append(this.listHost, $('div.reader-notes-empty', undefined, 'No notes yet. Select text in the document and choose Make note.')).style.fontSize = '11px';
			return;
		}
		for (const note of this.notes) {
			const row = append(this.listHost, $('div.reader-note-row'));
			row.style.padding = '5px 6px';
			row.style.borderRadius = '4px';
			row.style.cursor = 'pointer';
			row.style.border = '1px solid transparent';
			append(row, $('div.reader-note-row-title', undefined, note.title)).style.fontWeight = '600';
			if (note.excerpt) {
				const excerpt = append(row, $('div.reader-note-row-excerpt', undefined, note.excerpt));
				excerpt.style.fontSize = '11px';
				excerpt.style.opacity = '0.75';
				excerpt.style.whiteSpace = 'nowrap';
				excerpt.style.overflow = 'hidden';
				excerpt.style.textOverflow = 'ellipsis';
			}
			this._register(addDisposableListener(row, EventType.CLICK, () => { void this.showNote(note); }));
		}
	}

	private async showNote(note: IReaderNoteEntry): Promise<void> {
		this.detailHost.style.display = 'block';
		clearNode(this.detailHost);
		const titleEl = document.createElement('div');
		titleEl.className = 'reader-note-detail-title';
		titleEl.textContent = note.title;
		titleEl.style.fontWeight = '700';
		this.detailHost.appendChild(titleEl);
		const body = document.createElement('div');
		body.className = 'reader-note-detail-body';
		body.style.whiteSpace = 'pre-wrap';
		body.style.fontSize = '12px';
		body.textContent = 'Loading...';
		this.detailHost.appendChild(body);
		if (note.page) {
			const jump = document.createElement('button');
			jump.type = 'button';
			jump.className = 'reader-note-goto';
			jump.textContent = `Go to page ${note.page}`;
			this.detailHost.appendChild(jump);
			this._register(addDisposableListener(jump, EventType.CLICK, () => this.options.onSelect?.(note, note.page)));
		}
		try {
			const readme = URI.joinPath(note.uri, '.agents', 'ticket.md');
			const data = await this.options.fileService.readFile(readme);
			const text = data.value.toString();
			body.textContent = stripTicketFrontMatter(text) || note.excerpt || '(empty note)';
		} catch {
			body.textContent = note.excerpt || '(note text could not be read)';
		}
		this.options.onSelect?.(note, note.page);
	}
}

/** Reads the direct children of a ticket folder and keeps the Note type ones (title + first description line). */
export async function readNoteChildren(ticketFolder: URI, fileService: IFileService): Promise<IReaderNoteEntry[]> {
	const entries: IReaderNoteEntry[] = [];
	let children;
	try {
		const resolved = await fileService.resolve(ticketFolder);
		children = resolved.children ?? [];
	} catch {
		return entries;
	}
	for (const child of children) {
		if (child.isDirectory && /^DEMOW-\d+/.test(child.name)) {
			const meta = await readNoteMeta(child.resource, fileService);
			if (meta) {
				entries.push(meta);
			}
		}
	}
	return entries.sort((a, b) => a.id.localeCompare(b.id));
}

/** The note metadata of one child folder, or undefined when it is not a Note ticket. */
async function readNoteMeta(folder: URI, fileService: IFileService): Promise<IReaderNoteEntry | undefined> {
	try {
		const metaUri = URI.joinPath(folder, '.agents', 'note.md');
		if (await fileService.exists(metaUri)) {
			const data = await fileService.readFile(metaUri);
			const parsed = parseNoteMeta(data.value.toString());
			if (parsed) {
				return { uri: folder, id: folder.path.split('/').pop() ?? folder.path, title: parsed.title, excerpt: parsed.excerpt, page: parsed.page };
			}
		}
		// fallback: a `ticket.md` whose first heading says it is a Note
		const readmeUri = URI.joinPath(folder, '.agents', 'ticket.md');
		if (await fileService.exists(readmeUri)) {
			const data = await fileService.readFile(readmeUri);
			const text = data.value.toString();
			const parsed = parseNoteMeta(text);
			if (parsed && parsed.isNote) {
				return { uri: folder, id: folder.path.split('/').pop() ?? folder.path, title: parsed.title, excerpt: parsed.excerpt, page: parsed.page };
			}
		}
	} catch {
		// a child that cannot be read is not a note (or its files are half-written)
	}
	return undefined;
}

interface IParsedNoteMeta {
	readonly title: string;
	readonly excerpt: string;
	readonly page?: number;
	readonly isNote?: boolean;
}

/** Parses the note meta written by Reader (a simple `Title:` / `Body:` block) or a ticket.md heading. */
export function parseNoteMeta(text: string): IParsedNoteMeta | undefined {
	const lines = text.split('\n');
	let title = '';
	let excerpt = '';
	let page: number | undefined;
	let isNote = false;
	for (const line of lines) {
		const trimmed = line.trim();
		if (!title && /^#\s+/.test(trimmed)) {
			title = trimmed.replace(/^#\s+/, '').trim();
		}
		const titleMatch = trimmed.match(/^Title:\s*(.+)$/);
		if (titleMatch) {
			title = titleMatch[1].trim();
		}
		const kindMatch = trimmed.match(/^Type:\s*(.+)$/i);
		if (kindMatch && kindMatch[1].trim().toLowerCase() === 'note') {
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
	if (!title) {
		return undefined;
	}
	return { title, excerpt: excerpt || makeNoteTitle(text), page, isNote: isNote || !!excerpt };
}

/** Strips a leading front matter / metadata block from a ticket.md for display. */
export function stripTicketFrontMatter(text: string): string {
	const marker = text.indexOf('\n---\n');
	return marker >= 0 ? text.slice(marker + 5).trim() : text.trim();
}