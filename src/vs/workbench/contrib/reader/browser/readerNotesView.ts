/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService, IFileStatWithMetadata, IFileContent } from '../../../../platform/files/common/files.js';
import { readTicketReadmeDescription } from '../../workspacesExplorer/common/ticketDescription.js';
import { readTopLevelMetadata } from '../../workspacesExplorer/common/workspaceLifecycle.js';
import { readTicketFileResolvedIfExists } from '../../workspacesExplorer/browser/ticketFieldFiles.js';
import { makeNoteTitle } from '../common/reader.js';
import { IReaderSelectionContext } from './readerDocumentView.js';

/**
 * UI-178 Reader: the right column's upper half — the reading notes of this ticket. A note is a
 * Note child ticket of the current ticket (stored in its own ticket folder, saved with the ticket).
 * The list shows title + excerpt; a click shows the full text of the note (read from its real
 * ticket files) and can jump the document back to the source page. A selection in the note detail
 * keeps the Reader right-click menu (B8).
 *
 * A child folder is a note when its real ticket file carries `- **Ticket Type**: note` — read with
 * the project's own ticket readers (`readTopLevelMetadata`, `readTicketReadmeDescription`,
 * `readTicketFileResolvedIfExists`). The workspace ticket code is never assumed (A2: any workspace
 * works, `ABC-0007` as well as `DEMOW-0063`); the title comes from the real `- **Title**: ...`
 * field of the README and the body from the real `- **Description**: ...` field (its `<br>` tokens
 * decoded, `@file(.agents/fields/...)` references resolved).
 */

/** One note row: a Note child ticket of the current ticket. */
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
}

export interface IReaderNotesViewOptions {
	readonly ticketFolder: URI;
	readonly fileService: IFileService;
	/** A note was opened: jump the document to its page when it has one. */
	readonly onSelect?: (note: IReaderNoteEntry, page?: number) => void;
	/** A right-click in the note detail with the selection context (B8: the same Reader menu). */
	readonly onContextMenu?: (context: IReaderSelectionContext, x: number, y: number) => void;
}

/** The ticket file names a ticket folder may use (the Workspaces engine's own candidate order). */
const TICKET_FILE_CANDIDATES = ['ticket.md', 'note.md', 'agent.md', 'task.md', 'workspace.md'];

export class ReaderNotesView extends Disposable {



	private readonly element: HTMLElement;
	private readonly listHost: HTMLElement;
	private readonly detailHost: HTMLElement;
	private readonly options: IReaderNotesViewOptions;
	private readonly refreshBtn: HTMLButtonElement;
	private notes: IReaderNoteEntry[] = [];

	constructor(parent: HTMLElement, options: IReaderNotesViewOptions) {
		super();
		this.options = options;
		this.element = append(parent, $('div.reader-notes-view'));
		this.element.style.display = 'flex';
		this.element.style.flexDirection = 'column';
		// fixed height: the list scrolls inside it instead of stretching the card (A5)
		this.element.style.height = '100%';
		this.element.style.minHeight = '0';
		this.element.style.padding = '8px';
		this.element.style.boxSizing = 'border-box';
		this.element.style.gap = '6px';

		const header = append(this.element, $('div.reader-notes-header'));
		header.style.display = 'flex';
		header.style.alignItems = 'center';
		header.style.gap = '6px';
		header.style.flexShrink = '0';
		const icon = append(header, $('span'));
		icon.className = ThemeIcon.asClassName(Codicon.book);
		icon.style.fontSize = '13px';
		append(header, $('span.reader-notes-title', undefined, 'Notes'));
		this.refreshBtn = append(header, $('button.reader-notes-refresh', { type: 'button', title: 'Refresh the notes list' }));
		this.refreshBtn.style.marginLeft = 'auto';
		// B9: theme colours so the refresh button (codicon glyph) is visible in dark AND light; the
		// browser default button was white with a light glyph in the dark theme
		this.refreshBtn.style.background = 'var(--vscode-button-secondaryBackground)';
		this.refreshBtn.style.color = 'var(--vscode-button-secondaryForeground)';
		this.refreshBtn.style.border = 'none';
		this.refreshBtn.style.borderRadius = '2px';
		this.refreshBtn.style.padding = '3px 6px';
		this.refreshBtn.style.cursor = 'pointer';
		const refreshIcon = append(this.refreshBtn, $('span'));
		refreshIcon.className = ThemeIcon.asClassName(Codicon.sync);
		this._register(addDisposableListener(this.refreshBtn, EventType.CLICK, () => { void this.refresh(); }));

		this.listHost = append(this.element, $('div.reader-notes-list'));
		this.listHost.style.overflow = 'auto';
		this.listHost.style.flex = '1';
		this.listHost.style.minHeight = '0';

		this.detailHost = append(this.element, $('div.reader-notes-detail'));
		this.detailHost.style.borderTop = '1px solid rgba(148, 163, 184, 0.25)';
		this.detailHost.style.paddingTop = '6px';
		this.detailHost.style.maxHeight = '45%';
		this.detailHost.style.overflow = 'auto';
		this.detailHost.style.display = 'none';
		this.detailHost.style.flexShrink = '0';

		// B8: a selection in the note detail opens the same Reader right-click menu. Registered once
		// (not per shown note) so opening notes again does not stack listeners (B10).
		this._register(addDisposableListener(this.detailHost, EventType.CONTEXT_MENU, e => {
			const selection = selectionTextIn(this.detailHost);
			if (!selection) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			this.options.onContextMenu?.({ place: 'note', text: selection }, e.clientX, e.clientY);
		}));
	}

	get domNode(): HTMLElement {
		return this.element;
	}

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
			const titleRow = append(row, $('div.reader-note-row-head'));
			titleRow.style.display = 'flex';
			titleRow.style.alignItems = 'baseline';
			titleRow.style.gap = '6px';
			append(titleRow, $('div.reader-note-row-title', undefined, note.title)).style.fontWeight = '600';
			if (note.page) {
				// the design: the list row also shows the source page
				const page = append(titleRow, $('div.reader-note-row-page', undefined, `page ${note.page}`));
				page.style.fontSize = '10px';
				page.style.opacity = '0.7';
				page.style.whiteSpace = 'nowrap';
			}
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
			const text = await readNoteBodyText(note, this.options.fileService);
			body.textContent = text || note.excerpt || '(empty note)';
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
		if (child.isDirectory && !child.name.startsWith('.')) {
			const meta = await readNoteMeta(child.resource, fileService);
			if (meta) {
				entries.push(meta);
			}
		}
	}
	return entries.sort((a, b) => a.id.localeCompare(b.id));
}

/** The note metadata of one child folder, or undefined when its real ticket file is not a Note. */
async function readNoteMeta(folder: URI, fileService: IFileService): Promise<IReaderNoteEntry | undefined> {
	const id = folder.path.split('/').pop() ?? folder.path;
	try {
		// the real ticket file: `- **Ticket Type**: note` says it is a note (any workspace code)
		const ticketText = await readFirstTicketFile(folder, fileService);
		if (!ticketText) {
			return undefined;
		}
		const type = readTopLevelMetadata(ticketText, 'Ticket Type') ?? readTopLevelMetadata(ticketText, 'Type');
		if (!type || type.trim().toLowerCase() !== 'note') {
			return undefined;
		}
		// the title and the body come from the real fields of the README
		const title = await readNoteTitle(folder, fileService) ?? headingTitleOf(ticketText) ?? makeNoteTitle(ticketText);
		const body = await readNoteBodyText({ uri: folder, id, title, excerpt: '' }, fileService).catch(() => '');
		const excerpt = firstExcerptLine(body) || firstNonEmptyLine(body) || '';
		const page = pageMentionIn(body);
		return { uri: folder, id, title, excerpt, page };
	} catch {
		// a child that cannot be read is not a note (or its files are half-written)
	}
	return undefined;
}

/** The first existing ticket file of a folder (`.agents/<name>` first, then the folder itself), field references resolved. */
async function readFirstTicketFile(folder: URI, fileService: IFileService): Promise<string | undefined> {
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

/** The Title field of a note ticket's README.md (`- **Title**: ...`), when it is there. */
async function readNoteTitle(folder: URI, fileService: IFileService): Promise<string | undefined> {
	const readme = await readTicketFileResolvedIfExists(fileService, URI.joinPath(folder, '.agents', 'README.md'));
	if (readme === undefined) {
		return undefined;
	}
	const title = readTopLevelMetadata(readme, 'Title');
	return title?.trim() || undefined;
}

/**
 * The note body text: the real `- **Description**: ...` field of the README, decoded to real line
 * breaks (`<br>` tokens) with its `@file(.agents/fields/...)` references resolved (the project's own
 * ticket readers). Empty when the note has no description.
 */
export async function readNoteBodyText(note: IReaderNoteEntry, fileService: IFileService): Promise<string> {
	try {
		const readme = await readTicketFileResolvedIfExists(fileService, URI.joinPath(note.uri, '.agents', 'README.md'));
		if (readme !== undefined) {
			const description = readTicketReadmeDescription(readme);
			if (description !== undefined && description.trim() && description !== 'None') {
				return description.trim();
			}
		}
	} catch {
		// fall through: the caller shows the excerpt
	}
	return note.excerpt || '';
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

/** Strips a leading front matter / metadata block from a ticket.md for display. */
export function stripTicketFrontMatter(text: string): string {
	const marker = text.indexOf('\n---\n');
	return marker >= 0 ? text.slice(marker + 5).trim() : text.trim();
}

/**
 * The real ticket meta fields of a ticket file: `- **Ticket Type**: <type>`, `- **Ticket ID**: <id>`
 * and `- **Title**: <title>` (the fields the ticket folder really stores, e.g. in README.md).
 */
export function parseTicketMetaFields(text: string): { type?: string; id?: string; title?: string } | undefined {
	const result: { type?: string; id?: string; title?: string } = {};
	for (const line of (text ?? '').split('\n')) {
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
	}
	return result.type || result.id || result.title ? result : undefined;
}

export interface IParsedNoteMeta {
	readonly title: string;
	readonly excerpt: string;
	readonly page?: number;
	readonly isNote?: boolean;
}

/**
 * Parses a ticket.md file: a note is one whose `- **Ticket Type**: note` field says so (the real
 * format of a ticket folder); the title falls back to the `# Heading` line and the excerpt to the
 * first quote line. No workspace ticket code is assumed anywhere.
 */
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
		const metaType = parseTicketMetaFields(trimmed);
		if (metaType?.type === 'note') {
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
	return { title, excerpt: excerpt || makeNoteTitle(text), page, isNote };
}

/** The `# Heading` line of a ticket file, or undefined (a fallback title when there is no Title field). */
function headingTitleOf(text: string): string | undefined {
	for (const line of (text ?? '').split('\n')) {
		const match = line.match(/^#\s+(.+)$/);
		if (match) {
			return match[1].trim();
		}
	}
	return undefined;
}

/** The selected text inside `root` (window.getSelection), trimmed; empty when nothing is selected. */
function selectionTextIn(root: HTMLElement): string {
	try {
		const selection = mainWindow.getSelection();
		if (!selection || selection.isCollapsed) {
			return '';
		}
		const text = selection.toString();
		if (!text || !text.trim()) {
			return '';
		}
		const anchor = selection.anchorNode;
		if (anchor && !root.contains(anchor.nodeType === 1 ? anchor : anchor.parentElement)) {
			return '';
		}
		return text.trim();
	} catch {
		return '';
	}
}

/** A tiny in-memory file for tests and quick checks: the only IFileService calls the notes view makes. */
export class InMemoryNoteFileService implements Pick<IFileService, 'exists' | 'readFile' | 'resolve'> {

	private readonly files = new Map<string, string>();

	constructor(files?: Record<string, string>) {
		for (const [path, content] of Object.entries(files ?? {})) {
			this.files.set(normalizePath(path), content);
		}
	}

	add(path: string, content: string): void {
		this.files.set(normalizePath(path), content);
	}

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